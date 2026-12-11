// ============ Dino Wilds — WebRTC P2P networking via Firebase RTDB signaling ============
// Uses Firebase Realtime Database for signaling (room discovery + WebRTC offer/answer/ICE exchange).
// No liveness tracking: peers that crash leave ghost entries behind, but handshakes with
// them simply fail (bounded by MAX_OFFER_ATTEMPTS) and are ignored until their files
// are deleted (clean exit, or manual wipe).

const Net = (() => {
  // Allow overriding the DB endpoint for local testing (e.g. Firebase emulator on :9000).
  // Set via ?db=http://localhost:9000 in the URL, or window.FIREBASE_DB_URL before load.
  const _qDb = new URLSearchParams(location.search).get('db');
  const DB_URL = (_qDb || (typeof window !== 'undefined' && window.FIREBASE_DB_URL) || 'https://dino-wilds-default-rtdb.firebaseio.com').replace(/\/+$/, '');
  const POLL_MS = 4000;              // read the room INDEX every 4s (one tiny GET)
  const MAX_OFFER_ATTEMPTS = 5;      // give up on a peer after this many failed handshakes
  const PAIR_TRICKLE_MS = 8000;      // keep fetching a pair file this long after the remote
                                     // description is set, to catch late ICE candidates

  const ICE_CONFIG = {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' },
      { urls: 'stun:stun1.l.google.com:19302' }
    ]
  };

  let localPeerId = null;
  let roomCode = null;
  let isHost = false;
  let isConnected = false;
  let pollTimer = null;
  // Polling is DORMANT until the player actually enters the game map.
  // init() only registers presence; enterGame() starts pulling the index
  // (and handshaking). No Firebase traffic while on the room/select screens.
  let pollingActive = false;

  // peerId -> { pc, channel, remoteDescSet }
  const connections = new Map();
  // peerId -> { x, y, dinoId, name, lastUpdate }
  const remotePlayers = new Map();
  // peerId -> array of buffered ICE candidates (flushed once remote desc is set)
  const iceBuffer = new Map();
  // peerId -> Set of already-applied candidate keys
  const seenIce = new Map();
  // peerId -> number of ICE candidates we've written (used to build unique keys)
  const iceCounter = new Map();
  // peerId -> number of offer attempts (bounded so we stop trying on dead peers)
  const offerAttempts = new Map();
  // Track which peers we've successfully connected to
  const connectedPeers = new Set();
  // Peers whose PAIR file we are currently fetching (handshake in flight or
  // ICE still trickling). We stop fetching once the connection is stable.
  const activePeers = new Set();

  let onDataCallback = null;
  let onPlayerJoinCallback = null;
  let onPlayerLeaveCallback = null;

  function generatePeerId() {
    return Math.random().toString(36).substring(2, 10);
  }

  // Deterministic "polite" flag: the peer with the lexicographically smaller id is
  // the OFFERER (impolite). This prevents glare / simultaneous-offer collisions.
  function amIOfferer(peerId) {
    return localPeerId < peerId;
  }

  // ---- RTDB helpers (REST) ----
  async function dbGet(path) {
    const res = await fetch(`${DB_URL}/${path}.json`);
    return res.json();
  }

  async function dbPut(path, data) {
    const res = await fetch(`${DB_URL}/${path}.json`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    return res.json();
  }

  async function dbPatch(path, data) {
    const res = await fetch(`${DB_URL}/${path}.json`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(data)
    });
    return res.json();
  }

  async function dbDelete(path) {
    await fetch(`${DB_URL}/${path}.json`, { method: 'DELETE' });
  }

  // ---- Signaling paths (index + per-pair handshake files) ----
  // The ROOM INDEX is tiny and is the only thing polled constantly:
  //   rooms/${roomCode}/peers/${peerId} = true
  // (bare presence flag — no liveness tracking; dead peers just fail the
  // handshake and are ignored until their files are deleted)
  // Each PAIR of peers shares ONE handshake file, named with the offerer's
  // id first (offerer = lexicographically smaller id, so both sides compute
  // the same name):
  //   rooms/${roomCode}/pairs/${offererId}-${responderId} = {
  //     offer:  { type, sdp },              // written by the OFFERER
  //     answer: { type, sdp },              // written by the RESPONDER
  //     ice:    { ${offererId}: { <key>: {candidate} },
  //               ${responderId}: { <key>: {candidate} } }
  //   }
  // It is fetched ON DEMAND — only while the pair's handshake is in flight
  // or ICE is still trickling. No per-peer detail records, no heartbeats.
  function pairPath(a, b) {
    const [offerer, responder] = a < b ? [a, b] : [b, a];
    return `rooms/${roomCode}/pairs/${offerer}-${responder}`;
  }

  // ---- Index poll: discovery only (tiny read) ----
  // Every POLL_MS we GET rooms/${roomCode}/peers. Each entry is a bare
  // `true` flag (~1 byte each), so this stays tiny even with many players.
  // We do NOT read the big SDP/ICE blobs here — those live in per-pair
  // handshake files fetched on demand (see fetchPairFor).
  // One poll cycle: read the tiny index, clean up vanished peers, and fetch
  // pair files for any peer whose handshake/ICE is still in flight.
  async function pollOnce() {
    if (!roomCode || !localPeerId) return;
    try {
        // Read ONLY the tiny index (peers/ = true per peer). The big
        // SDP/ICE blobs live in per-pair files and are fetched on demand.
        const peers = await dbGet(`rooms/${roomCode}/peers`);
        if (!peers) return;

        const now = Date.now();

        // Clean up connections to peers that no longer exist in the room
        for (const peerId of Array.from(connections.keys())) {
          if (!peers[peerId]) {
            console.log('Peer no longer in room, cleaning up:', peerId);
            handlePeerDisconnect(peerId);
          }
        }

        // Decide which peers need their PAIR file fetched right now.
        // A peer is "active" while its handshake is in flight or ICE may
        // still be trickling. Once stable we stop fetching (steady state).
        for (const peerId of Object.keys(peers)) {
          if (peerId === localPeerId) continue;

          const conn = connections.get(peerId);
          let needsPair = false;
          if (!conn) {
            // No connection yet: offerer kicks off the handshake (writes its
            // offer to the pair file); responder watches the pair file for it.
            needsPair = true;
          } else if (!conn.remoteDescSet) {
            // Remote description not set yet — still exchanging SDP.
            needsPair = true;
          } else if (conn.pairUntil && now < conn.pairUntil) {
            // Recently connected — keep fetching briefly to catch late ICE.
            needsPair = true;
          }

          if (needsPair) {
            if (!activePeers.has(peerId)) activePeers.add(peerId);
            await fetchPairFor(peerId);
          } else if (activePeers.has(peerId)) {
            activePeers.delete(peerId);
          }
        }
      } catch (e) {
        console.warn('Poll error:', e);
      }
  }

  // Start the poll timer (no-op if already running). Does NOT poll immediately
  // — enterGame() triggers the first poll so we connect as soon as possible.
  function startPolling() {
    if (pollTimer) return;
    pollTimer = setInterval(() => {
      if (pollingActive) pollOnce();
    }, POLL_MS);
  }

  // Begin pulling the index + handshaking. Called when the player enters the
  // game map (after dino selection). Safe to call repeatedly.
  function enterGame() {
    if (!roomCode || !localPeerId) return;
    if (!pollingActive) {
      pollingActive = true;
      console.log('Net.enterGame() — starting index poll');
    }
    startPolling();
    pollOnce(); // don't wait up to 4s for the first tick
  }

  // Stop pulling the index + handshaking. Called when leaving the game map
  // (back to select/menu). Presence stays registered so the room is kept.
  function leaveGame() {
    if (pollingActive) {
      pollingActive = false;
      console.log('Net.leaveGame() — pausing index poll');
    }
  }

  // ---- On-demand pair fetch: pull the shared handshake file for one peer ----
  // Called for every "active" peer each poll. Reads ONLY the pair file shared
  // with that peer (not the whole room), then runs the handshake / ICE logic.
  async function fetchPairFor(peerId) {
    const conn = connections.get(peerId);

    // --- No connection yet: start the handshake ---
    if (!conn) {
      if (amIOfferer(peerId)) {
        // OFFERER: kick off the handshake NOW (writes my offer to the pair
        // file). Do NOT wait for the peer's side — it may be empty until they
        // respond, and waiting would deadlock the whole exchange.
        const attempts = offerAttempts.get(peerId) || 0;
        if (attempts < MAX_OFFER_ATTEMPTS) {
          offerAttempts.set(peerId, attempts + 1);
          await ensureConnection(peerId);
        }
      } else {
        // RESPONDER: read the pair file to find the offerer's offer.
        const pair = await dbGet(pairPath(localPeerId, peerId));
        const offer = pair && pair.offer;
        if (offer && offer.sdp) {
          await handleOffer(peerId, offer);
        }
      }
      return; // connection created this tick; next poll picks up the rest
    }

    // --- Connection exists: read the pair file for answer + ICE ---
    const pair = await dbGet(pairPath(localPeerId, peerId));
    if (!pair) return;

    // Answer (if I'm the offerer waiting on the responder)
    if (!conn.remoteDescSet) {
      const answer = pair.answer;
      if (answer && answer.sdp) {
        await setRemoteAndFlushIce(peerId, new RTCSessionDescription(answer));
        // Give late ICE candidates a short window to arrive after connecting.
        conn.pairUntil = Date.now() + PAIR_TRICKLE_MS;
      }
    }

    // ICE trickle: consume candidates from the pair file written by them
    const theirIce = (pair.ice || {})[peerId];
    if (theirIce) {
      await consumeIceCandidates(peerId, theirIce);
    }
  }

  // ---- Create a peer connection (offerer side) ----
  // Writes the offer into the shared PAIR file at offer.
  async function ensureConnection(peerId) {
    if (connections.has(peerId)) return;

    const pc = new RTCPeerConnection(ICE_CONFIG);
    const conn = { pc, channel: null, remoteDescSet: false };
    connections.set(peerId, conn);
    iceBuffer.set(peerId, []);
    seenIce.set(peerId, new Set());
    iceCounter.set(peerId, 0);

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        const key = String(iceCounter.get(peerId) || 0);
        iceCounter.set(peerId, (iceCounter.get(peerId) || 0) + 1);
        // Write to the PAIR file under MY id: ice/<myPeerId>/<key>
        dbPatch(`${pairPath(localPeerId, peerId)}/ice/${localPeerId}/${key}`, {
          candidate: event.candidate.toJSON()
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        isConnected = true;
        connectedPeers.add(peerId);
        console.log('Connected to peer:', peerId);
      } else if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') {
        connectedPeers.delete(peerId);
        handlePeerDisconnect(peerId);
      }
    };

    // Create data channel + offer, write to the shared PAIR file
    const channel = pc.createDataChannel('game');
    setupDataChannel(channel, peerId);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitForIceGatheringComplete(pc);

    // Write offer to the PAIR file: offer
    await dbPatch(pairPath(localPeerId, peerId), {
      offer: {
        type: pc.localDescription.type,
        sdp: pc.localDescription.sdp
      }
    });
  }

  // Helper: wait until ICE gathering is complete (or timeout after 3s)
  function waitForIceGatheringComplete(pc) {
    return new Promise((resolve) => {
      if (pc.iceGatheringState === 'complete') {
        resolve();
        return;
      }
      const timeout = setTimeout(() => {
        pc.removeEventListener('icegatheringstatechange', handler);
        resolve();
      }, 3000);
      const handler = () => {
        if (pc.iceGatheringState === 'complete') {
          clearTimeout(timeout);
          pc.removeEventListener('icegatheringstatechange', handler);
          resolve();
        }
      };
      pc.addEventListener('icegatheringstatechange', handler);
    });
  }

  // ---- Handle an incoming offer (responder side) ----
  // The offer was found in the shared PAIR file at offer.
  // We write our answer back into the same PAIR file at answer.
  async function handleOffer(peerId, offer) {
    if (connections.has(peerId)) return;

    const pc = new RTCPeerConnection(ICE_CONFIG);
    const conn = { pc, channel: null, remoteDescSet: false };
    connections.set(peerId, conn);
    iceBuffer.set(peerId, []);
    seenIce.set(peerId, new Set());
    iceCounter.set(peerId, 0);

    pc.ondatachannel = (event) => setupDataChannel(event.channel, peerId);

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        const key = String(iceCounter.get(peerId) || 0);
        iceCounter.set(peerId, (iceCounter.get(peerId) || 0) + 1);
        // Write to the PAIR file under MY id: ice/<myPeerId>/<key>
        dbPatch(`${pairPath(localPeerId, peerId)}/ice/${localPeerId}/${key}`, {
          candidate: event.candidate.toJSON()
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        isConnected = true;
        connectedPeers.add(peerId);
        console.log('Connected to peer:', peerId);
      } else if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') {
        connectedPeers.delete(peerId);
        handlePeerDisconnect(peerId);
      }
    };

    try {
      await pc.setRemoteDescription(new RTCSessionDescription(offer));
      conn.remoteDescSet = true;
      const answer = await pc.createAnswer();
      await pc.setLocalDescription(answer);
      await waitForIceGatheringComplete(pc);

      // Write answer to the PAIR file: answer
      await dbPatch(pairPath(localPeerId, peerId), {
        answer: {
          type: pc.localDescription.type,
          sdp: pc.localDescription.sdp
        }
      });
    } catch (e) {
      console.warn('Failed to handle offer from', peerId, ':', e);
      connections.delete(peerId);
      iceBuffer.delete(peerId);
      seenIce.delete(peerId);
      iceCounter.delete(peerId);
      if (pc) pc.close();
    }
  }

  // Set remote description then flush any buffered ICE candidates
  async function setRemoteAndFlushIce(peerId, desc) {
    const conn = connections.get(peerId);
    if (!conn || !conn.pc) return;
    try {
      await conn.pc.setRemoteDescription(desc);
      conn.remoteDescSet = true;
      const buffered = iceBuffer.get(peerId) || [];
      for (const candidate of buffered) {
        try {
          await conn.pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (e) {
          console.warn('Buffered addIceCandidate failed:', e);
        }
      }
      iceBuffer.set(peerId, []);
    } catch (e) {
      console.warn('setRemoteDescription failed:', e);
    }
  }

  // Consume ICE candidates from a peer's file (addressed to me)
  async function consumeIceCandidates(peerId, iceMap) {
    if (!seenIce.has(peerId)) seenIce.set(peerId, new Set());
    const seen = seenIce.get(peerId);
    const conn = connections.get(peerId);
    if (!conn || !conn.pc) return;

    for (const candKey of Object.keys(iceMap)) {
      if (seen.has(candKey)) continue;
      seen.add(candKey);
      const entry = iceMap[candKey];
      const candidate = entry && entry.candidate ? entry.candidate : entry;
      if (candidate && candidate.candidate) {
        if (conn.remoteDescSet) {
          try {
            await conn.pc.addIceCandidate(new RTCIceCandidate(candidate));
          } catch (e) {
            console.warn('addIceCandidate failed:', e);
          }
        } else {
          const buf = iceBuffer.get(peerId) || [];
          buf.push(candidate);
          iceBuffer.set(peerId, buf);
        }
      }
    }
  }

    function setupDataChannel(channel, peerId) {
    channel.onopen = () => {
      console.log('Data channel open with:', peerId);
      sendToPeer(peerId, { type: 'join', player: getLocalPlayerState() });
    };
    channel.onmessage = (event) => {
      const data = JSON.parse(event.data);
      handleRemoteMessage(peerId, data);
    };
    channel.onclose = () => handlePeerDisconnect(peerId);
    const conn = connections.get(peerId);
    if (conn) conn.channel = channel;
  }

  function handleRemoteMessage(peerId, data) {
    switch (data.type) {
      case 'join':
        remotePlayers.set(peerId, data.player);
        if (onPlayerJoinCallback) onPlayerJoinCallback(peerId, data.player);
        break;
      case 'state':
        // Always update or create the remote player entry (not just if it exists)
        if (!remotePlayers.has(peerId)) {
          remotePlayers.set(peerId, {
            id: peerId,
            x: data.x,
            y: data.y,
            faceX: data.faceX || 1,
            dinoId: data.dinoId || 'soury',
            name: data.name || 'Player',
            hunger: data.hunger || 1,
            thirst: data.thirst || 1,
            moving: false,
            lastUpdate: Date.now()
          });
          if (onPlayerJoinCallback) onPlayerJoinCallback(peerId, remotePlayers.get(peerId));
        } else {
          const rp = remotePlayers.get(peerId);
          // Detect movement by comparing position delta
          const dx = Math.abs(data.x - rp.x);
          const dy = Math.abs(data.y - rp.y);
          rp.moving = (dx > 0.5 || dy > 0.5);
          rp.x = data.x;
          rp.y = data.y;
          if (data.faceX !== undefined) rp.faceX = data.faceX;
          if (data.dinoId !== undefined) rp.dinoId = data.dinoId;
          if (data.hunger !== undefined) rp.hunger = data.hunger;
          if (data.thirst !== undefined) rp.thirst = data.thirst;
          rp.lastUpdate = Date.now();
        }
        break;
      case 'leave':
        handlePeerDisconnect(peerId);
        break;
    }
    if (onDataCallback) onDataCallback(peerId, data);
  }

  function handlePeerDisconnect(peerId) {
    if (remotePlayers.has(peerId)) {
      remotePlayers.delete(peerId);
      if (onPlayerLeaveCallback) onPlayerLeaveCallback(peerId);
    }
    const conn = connections.get(peerId);
    if (conn && conn.pc) conn.pc.close();
    connections.delete(peerId);
    seenIce.delete(peerId);
    iceBuffer.delete(peerId);
    iceCounter.delete(peerId);
    offerAttempts.delete(peerId);
    connectedPeers.delete(peerId);
    activePeers.delete(peerId);
    // Delete their index entry + the pair file shared with them (we clean up
    // on their behalf; a crashed peer can't do it itself)
    if (roomCode && localPeerId) {
      dbDelete(`rooms/${roomCode}/peers/${peerId}`);
      dbDelete(pairPath(localPeerId, peerId));
    }
  }

  function getLocalPlayerState() {
    return {
      id: localPeerId,
      x: window.gameDino ? window.gameDino.x : 0,
      y: window.gameDino ? window.gameDino.y : 0,
      faceX: window.gameDino ? window.gameDino.faceX : 1,
      dinoId: window.selectedDinoId || 'soury',
      name: 'Player'
    };
  }

  function sendToPeer(peerId, data) {
    const conn = connections.get(peerId);
    if (conn && conn.channel && conn.channel.readyState === 'open') {
      conn.channel.send(JSON.stringify(data));
    }
  }

  function broadcastState(x, y, faceX, dinoId, hunger, thirst) {
    for (const peerId of connections.keys()) {
      sendToPeer(peerId, { type: 'state', x, y, faceX, dinoId, hunger, thirst });
    }
  }

  // ---- Public init ----
  async function init(code) {
    // CRITICAL: Always disconnect first to clear any lingering timers from previous sessions
    if (pollTimer) {
      console.log('Init called while already connected — forcing disconnect first');
      disconnect();
    }

    roomCode = code;
    localPeerId = generatePeerId();

    // Check if room already exists and has other peers present
    const existing = await dbGet(`rooms/${code}`);

    if (!existing) {
      // Brand new room — we're the host
      isHost = true;
    } else {
      // Room exists — host if no other peer is present (ghost entries from
      // crashed tabs don't count against us; handshakes with them just fail)
      const peers = existing.peers || {};
      const hasOtherPeers = Object.keys(peers).some((id) => id !== localPeerId);
      isHost = !hasOtherPeers;
    }

    // Register ourselves in the room index (bare presence flag).
    // Use PUT — the RTDB REST API rejects a PATCH with a non-object (scalar) body.
    await dbPut(`rooms/${code}/peers/${localPeerId}`, true);

    // Stay DORMANT here — no index pulls or handshakes until the player
    // actually enters the game map (see enterGame()).
    pollingActive = false;

    console.log('Initialized (dormant):', { peerId: localPeerId, isHost, room: code });
    return { peerId: localPeerId, isHost };
  }

  function getRemotePlayers() {
    return Array.from(remotePlayers.values());
  }

  function onData(cb) { onDataCallback = cb; }
  function onPlayerJoin(cb) { onPlayerJoinCallback = cb; }
  function onPlayerLeave(cb) { onPlayerLeaveCallback = cb; }

  function disconnect() {
    console.log('Net.disconnect() called — clearing all timers and connections');
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = null;

    // Capture peer ids BEFORE clearing, so we can delete the shared pair files
    const peerIds = Array.from(connections.keys());
    for (const peerId of peerIds) {
      sendToPeer(peerId, { type: 'leave' });
      const conn = connections.get(peerId);
      if (conn && conn.pc) conn.pc.close();
    }
    connections.clear();
    remotePlayers.clear();
    seenIce.clear();
    iceBuffer.clear();
    iceCounter.clear();
    offerAttempts.clear();
    connectedPeers.clear();
    activePeers.clear();
    isConnected = false;
    isHost = false;
    // Remove our own index entry + every pair file we share with a peer
    if (roomCode && localPeerId) {
      dbDelete(`rooms/${roomCode}/peers/${localPeerId}`);
      for (const peerId of peerIds) {
        dbDelete(pairPath(localPeerId, peerId));
      }
    }
    // Reset state so we don't accidentally reconnect
    roomCode = null;
    localPeerId = null;
    console.log('Net.disconnect() complete — all timers cleared');
  }

  return {
    init,
    enterGame,
    leaveGame,
    broadcastState,
    getRemotePlayers,
    onData,
    onPlayerJoin,
    onPlayerLeave,
    disconnect,
    isConnected: () => isConnected,
    isHost: () => isHost,
    getRoomCode: () => roomCode,
    getPlayerCount: () => connections.size + 1
  };
})();