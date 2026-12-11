// ============ Dino Wilds — WebRTC P2P networking via Firebase RTDB signaling ============
// Uses Firebase Realtime Database for signaling (room discovery + WebRTC offer/answer/ICE exchange).
// Rooms auto-expire after 1 hour of inactivity (enforced by DB rules + client cleanup).

const Net = (() => {
  // Allow overriding the DB endpoint for local testing (e.g. Firebase emulator on :9000).
  // Set via ?db=http://localhost:9000 in the URL, or window.FIREBASE_DB_URL before load.
  const _qDb = new URLSearchParams(location.search).get('db');
  const DB_URL = (_qDb || (typeof window !== 'undefined' && window.FIREBASE_DB_URL) || 'https://dino-wilds-default-rtdb.firebaseio.com').replace(/\/+$/, '');
  const ROOM_TTL_MS = 60 * 60 * 1000; // 1 hour — peers older than this are pruned
  const HEARTBEAT_MS = 30000;        // refresh our own liveness timestamp every 30s
  const POLL_MS = 2000;              // read the room's peer list every 2s (one small GET)
  const MAX_OFFER_ATTEMPTS = 5;      // give up on a peer after this many failed handshakes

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
  let heartbeatTimer = null;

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

  // ---- Own-file signaling paths ----
  // Each peer stores ALL its signaling data in its own peer entry:
  //   rooms/${roomCode}/peers/${localPeerId} = {
  //     ts, host,
  //     offers:  { <targetPeerId>: {type, sdp} },
  //     answers: { <offererPeerId>: {type, sdp} },
  //     ice:     { <targetPeerId>: { <key>: {candidate} } }
  //   }
  // A peer ONLY writes to its own file. It reads everyone via the single room GET.
  function myPeerPath() {
    return `rooms/${roomCode}/peers/${localPeerId}`;
  }

  // ---- Single unified poll: discovery + signaling in one read ----
  // Every POLL_MS, GET rooms/${roomCode} (one small read). This gives us:
  //   - All peers' liveness (ts)
  //   - All peers' offers/answers/ice (stored in their own files)
  // We process everything from this single read. No separate sig/ subtree.
  function startPolling() {
    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(async () => {
      if (!roomCode || !localPeerId) {
        clearInterval(pollTimer);
        pollTimer = null;
        return;
      }
      try {
        const room = await dbGet(`rooms/${roomCode}`);
        if (!room) return;

        const peers = room.peers || {};
        const now = Date.now();

        // Prune peers whose ts is older than ROOM_TTL_MS (1 hour)
        for (const peerId of Object.keys(peers)) {
          if (peerId === localPeerId) continue;
          const p = peers[peerId];
          if (!p || !p.ts) continue;
          if (now - p.ts > ROOM_TTL_MS) {
            console.log('Pruning stale peer (>1hr):', peerId);
            dbDelete(`rooms/${roomCode}/peers/${peerId}`);
          }
        }

        // Process each live peer
        for (const peerId of Object.keys(peers)) {
          if (peerId === localPeerId) continue;
          const peerData = peers[peerId];
          if (!peerData || !peerData.ts) continue;
          const age = now - peerData.ts;
          if (age > ROOM_TTL_MS) continue; // will be pruned above

          // --- Handshake logic ---
          if (!connections.has(peerId)) {
            if (amIOfferer(peerId)) {
              // I'm the offerer: create connection + write offer to MY file
              const attempts = offerAttempts.get(peerId) || 0;
              if (attempts < MAX_OFFER_ATTEMPTS) {
                offerAttempts.set(peerId, attempts + 1);
                await ensureConnection(peerId);
              }
            } else {
              // I'm the responder: check if they wrote an offer for me
              const theirOffers = peerData.offers || {};
              const offer = theirOffers[localPeerId];
              if (offer && offer.sdp) {
                await handleOffer(peerId, offer);
              }
            }
          } else {
            // Connection exists — check for answer (if I'm the offerer)
            const conn = connections.get(peerId);
            if (conn && !conn.remoteDescSet) {
              const theirAnswers = peerData.answers || {};
              const answer = theirAnswers[localPeerId];
              if (answer && answer.sdp) {
                await setRemoteAndFlushIce(peerId, new RTCSessionDescription(answer));
              }
            }
          }

          // --- ICE trickle: consume candidates from their file addressed to me ---
          const theirIce = peerData.ice || {};
          const myIceFromThem = theirIce[localPeerId];
          if (myIceFromThem) {
            await consumeIceCandidates(peerId, myIceFromThem);
          }
        }

        // Clean up connections to peers that no longer exist in the room
        for (const peerId of Array.from(connections.keys())) {
          if (!peers[peerId]) {
            console.log('Peer no longer in room, cleaning up:', peerId);
            handlePeerDisconnect(peerId);
          }
        }
      } catch (e) {
        console.warn('Poll error:', e);
      }
    }, POLL_MS);
  }

  // ---- Heartbeat: refresh our own ts every 30s ----
  function startHeartbeat() {
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(() => {
      if (!roomCode || !localPeerId) {
        clearInterval(heartbeatTimer);
        heartbeatTimer = null;
        return;
      }
      dbPatch(myPeerPath(), { ts: Date.now() });
    }, HEARTBEAT_MS);
  }

  // ---- Create a peer connection (offerer side) ----
  // Writes the offer into MY OWN peer file at offers/<targetPeerId>.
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
        // Write to MY file: ice/<targetPeerId>/<key>
        dbPatch(`${myPeerPath()}/ice/${peerId}/${key}`, {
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

    // Create data channel + offer, write to my own file
    const channel = pc.createDataChannel('game');
    setupDataChannel(channel, peerId);
    const offer = await pc.createOffer();
    await pc.setLocalDescription(offer);
    await waitForIceGatheringComplete(pc);

    // Write offer to MY peer file: offers/<targetPeerId>
    await dbPatch(`${myPeerPath()}/offers/${peerId}`, {
      type: pc.localDescription.type,
      sdp: pc.localDescription.sdp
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
  // The offer was found in the OTHER peer's file at offers/<myPeerId>.
  // We write our answer into OUR OWN file at answers/<offererPeerId>.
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
        dbPatch(`${myPeerPath()}/ice/${peerId}/${key}`, {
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

      // Write answer to MY peer file: answers/<offererPeerId>
      await dbPatch(`${myPeerPath()}/answers/${peerId}`, {
        type: pc.localDescription.type,
        sdp: pc.localDescription.sdp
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
    // Delete their peer file (they own it, but we clean up on their behalf)
    if (roomCode) {
      dbDelete(`rooms/${roomCode}/peers/${peerId}`);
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
    if (pollTimer || heartbeatTimer) {
      console.log('Init called while already connected — forcing disconnect first');
      disconnect();
    }

    roomCode = code;
    localPeerId = generatePeerId();

    // Check if room already exists and has active peers
    const existing = await dbGet(`rooms/${code}`);

    if (!existing) {
      // Brand new room — we're the host
      isHost = true;
    } else {
      // Room exists — check if it has any active peers (within TTL)
      const peers = existing.peers || {};
      const now = Date.now();

      let hasActivePeers = false;
      for (const peerId of Object.keys(peers)) {
        const peerData = peers[peerId];
        if (peerData && peerData.ts && (now - peerData.ts) < ROOM_TTL_MS) {
          hasActivePeers = true;
          break;
        }
      }

      // If no active peers, we become the host (rejoining an abandoned room)
      isHost = !hasActivePeers;
    }

    // Register ourselves in the room (our own peer file)
    await dbPatch(`rooms/${code}/peers/${localPeerId}`, {
      ts: Date.now(),
      host: isHost
    });

    // Kick off the single poll + heartbeat
    startPolling();
    startHeartbeat();

    console.log('Initialized:', { peerId: localPeerId, isHost, room: code });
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
    if (heartbeatTimer) clearInterval(heartbeatTimer);
    pollTimer = null;
    heartbeatTimer = null;

    for (const peerId of connections.keys()) {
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
    isConnected = false;
    isHost = false;
    // Remove our own peer file (we own it)
    if (roomCode && localPeerId) {
      dbDelete(`rooms/${roomCode}/peers/${localPeerId}`);
    }
    // Reset state so we don't accidentally reconnect
    roomCode = null;
    localPeerId = null;
    console.log('Net.disconnect() complete — all timers cleared');
  }

  return {
    init,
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