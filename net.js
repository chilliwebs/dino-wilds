// ============ Dino Wilds — WebRTC P2P networking via Firebase RTDB signaling ============
// Uses Firebase Realtime Database for signaling (room discovery + WebRTC offer/answer/ICE exchange).
// No liveness tracking: peers that crash leave ghost entries behind, but handshakes with
// them simply fail (bounded by MAX_OFFER_ATTEMPTS) and are ignored until their files
// are deleted (clean exit, or manual wipe).

const Net = (() => {
  // ---- Firebase RTDB setup (done in index.html) ----
  // The Firebase JS SDK is loaded in index.html via a type="module" script
  // (the gstatic modular bundles are ES modules, not UMD — they expose no
  // global). That module initializes the app against the PRODUCTION firebaseio
  // URL and, when ?db=http://localhost:PORT is present, redirects all traffic
  // to the RTDB emulator via connectDatabaseEmulator(). It stashes the
  // Database instance on window.__firebaseDb for us to read lazily (see
  // _getDb below).
  //
  // WHY the emulator needs special handling: the RTDB WebSocket transport
  // requires a NAMESPACE (the `ns=` query param). A bare localhost URL yields
  // an EMPTY namespace, which the emulator rejects with 403 "Invalid Firebase
  // database name". Initializing against the production URL lets the SDK derive
  // the real namespace from the hostname; connectDatabaseEmulator() then
  // re-points the socket at localhost. That helper is modular-only (not in the
  // compat build).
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
  // Polling is DORMANT until the player actually enters the game map.
  // init() only registers presence; enterGame() starts pulling the index
  // (and handshaking). No Firebase traffic while on the room/select screens.
  let pollingActive = false;
  // Heartbeat timer: re-stamps the room's `updated` field every 10 min while
  // in-game so long sessions stay within the rules' 1h freshness window.
  let heartbeatTimer = null;
  const HEARTBEAT_MS = 10 * 60 * 1000;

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

  // ---- Firebase RTDB (WebSocket transport) ----
  // We use the Firebase JS SDK so the client holds ONE persistent socket and
  // receives pushed changes (listeners) instead of polling over REST.
  //
  // The SDK is loaded in index.html via a type="module" script (the gstatic
  // modular bundles are ES modules, not UMD — they expose no global). That
  // module is deferred and runs AFTER this classic script, so it stashes the
  // Database instance + the standalone functions on window.__firebase. We read
  // it LAZILY here: by the time any Firebase call happens (user has joined a
  // room) the module has long since run and window.__firebase is set.
  //
  // NOTE: this build uses the FUNCTION-style modular API — ref(db, path),
  // get(ref), set(ref, val), update(ref, val), remove(ref), onValue(ref, cb) —
  // NOT the method-style (db.ref(), ref.once()). The wrappers below keep the
  // rest of the file reading the same as before.
  function _fb() {
    if (!window.__firebase) {
      throw new Error('Firebase not ready (module script has not run yet)');
    }
    return window.__firebase;
  }

  // Thin wrappers so the rest of the file reads the same as before.
  function dbRef(path) { return _fb().ref(_fb().db, path); }
  function dbGet(path) {
    return _fb().get(dbRef(path)).then((snap) => snap.val());
  }
  function dbPut(path, data) { return _fb().set(dbRef(path), data); }
  function dbPatch(path, data) { return _fb().update(dbRef(path), data); }
  function dbDelete(path) { return _fb().remove(dbRef(path)); }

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

  // ---- Realtime listeners (WebSocket transport) ----
  // Instead of polling, we attach persistent Firebase listeners. The RTDB
  // client keeps ONE open socket and pushes changes to us, so steady-state
  // traffic is ~zero (bytes only flow when something actually changes).
  //   * The ROOM INDEX (rooms/<code>/peers) is watched with onChildAdded /
  //     onChildRemoved → we learn about joins/leaves near-instantly.
  //   * Each peer's PAIR file is watched with onValue → we react the moment
  //     an offer/answer/ICE candidate is written.
  // Listeners are DORMANT until enterGame(); leaveGame() detaches them (but
  // keeps our presence registered so the room persists across the select screen).

  // peerId -> unsubscribe fn for that peer's pair-file onValue listener
  const pairListeners = new Map();
  let peersUnsub = null; // unsubscribe fn for the room index listener

  // Attach the room-index listener. onChildAdded fires for every EXISTING peer
  // first (so we catch people already in the room), then for new ones.
  function attachIndexListener() {
    if (peersUnsub) return;
    const fb = _fb();
    const r = dbRef(`rooms/${roomCode}/peers`);
    const unsubAdd = fb.onChildAdded(r, (snap) => onPeerAdded(snap.key));
    const unsubRem = fb.onChildRemoved(r, (snap) => onPeerRemoved(snap.key));
    peersUnsub = () => { unsubAdd(); unsubRem(); };
  }

  function detachIndexListener() {
    if (peersUnsub) { peersUnsub(); peersUnsub = null; }
  }

  // A peer just appeared in the room index (or was already there on subscribe).
  function onPeerAdded(peerId) {
    if (peerId === localPeerId) return;
    subscribePair(peerId);
    if (amIOfferer(peerId)) {
      // OFFERER kicks off the handshake now (writes its offer to the pair file).
      const attempts = offerAttempts.get(peerId) || 0;
      if (attempts < MAX_OFFER_ATTEMPTS) {
        offerAttempts.set(peerId, attempts + 1);
        ensureConnection(peerId);
      }
    }
    // RESPONDER just waits — its pair-file onValue fires when the offer lands.
  }

  // A peer left the room index (clean exit or crash).
  function onPeerRemoved(peerId) {
    if (peerId === localPeerId) return;
    handlePeerDisconnect(peerId);
  }

  // Subscribe to one peer's shared pair file. onValue fires immediately with
  // the current value, then on every subsequent change.
  function subscribePair(peerId) {
    if (pairListeners.has(peerId)) return;
    const fb = _fb();
    const r = dbRef(pairPath(localPeerId, peerId));
    const unsub = fb.onValue(r, (snap) => processPairUpdate(peerId, snap.val()));
    pairListeners.set(peerId, unsub);
  }

  function unsubscribePair(peerId) {
    const unsub = pairListeners.get(peerId);
    if (unsub) { unsub(); pairListeners.delete(peerId); }
  }

  // React to a change in a peer's pair file (offer / answer / ICE).
  async function processPairUpdate(peerId, pair) {
    const conn = connections.get(peerId);
    if (!conn) {
      // No connection yet. Only the RESPONDER acts here — it waits for the
      // offerer's offer, then answers. (The offerer already created its
      // connection in onPeerAdded.)
      if (!amIOfferer(peerId) && pair && pair.offer && pair.offer.sdp) {
        await handleOffer(peerId, pair.offer);
      }
      return;
    }
    // Waiting on the responder's answer.
    if (!conn.remoteDescSet && pair && pair.answer && pair.answer.sdp) {
      await setRemoteAndFlushIce(peerId, new RTCSessionDescription(pair.answer));
    }
    // Consume any new ICE candidates they've written.
    const theirIce = pair && pair.ice ? pair.ice[peerId] : null;
    if (theirIce) {
      await consumeIceCandidates(peerId, theirIce);
    }
  }

  // Begin listening + handshaking. Called when the player enters the game map
  // (after dino selection). Safe to call repeatedly.
  // Re-stamp the room's `updated` field so it stays within the rules' 1h
  // freshness window during long sessions.
  function beatHeartbeat() {
    if (!roomCode) return;
    dbPatch(`rooms/${roomCode}`, { updated: Date.now() }).catch(() => {});
  }
  function startHeartbeat() {
    if (heartbeatTimer) return;
    heartbeatTimer = setInterval(beatHeartbeat, HEARTBEAT_MS);
  }
  function stopHeartbeat() {
    if (heartbeatTimer) { clearInterval(heartbeatTimer); heartbeatTimer = null; }
  }

  function enterGame() {
    if (!roomCode || !localPeerId) return;
    if (!pollingActive) {
      pollingActive = true;
      console.log('Net.enterGame() — attaching realtime listeners');
      startHeartbeat();
    }
    attachIndexListener();
  }

  // Stop listening + handshaking. Called when leaving the game map (back to
  // select/menu). Presence stays registered so the room is kept.
  function leaveGame() {
    if (pollingActive) {
      pollingActive = false;
      console.log('Net.leaveGame() — detaching realtime listeners');
      stopHeartbeat();
    }
    detachIndexListener();
    for (const peerId of Array.from(pairListeners.keys())) unsubscribePair(peerId);
  }

  // (Pair-file reads are now driven by the onValue listener in
  //  processPairUpdate — no on-demand polling fetch remains.)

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
    unsubscribePair(peerId);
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
    // CRITICAL: Always disconnect first to clear any lingering listeners from previous sessions
    if (localPeerId) {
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

    // Register ourselves in the room index (bare presence flag) AND stamp the
    // room's `updated` field. The RTDB rules require every room node to carry a
    // fresh `updated` timestamp (< 1h old) or the write is denied — this single
    // scalar leaf satisfies that gate and doubles as an "abandoned room" marker
    // (a room idle >1h can no longer be written to).
    await dbPatch(`rooms/${code}`, {
      updated: Date.now(),
      [`peers/${localPeerId}`]: true
    });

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
    console.log('Net.disconnect() called — clearing all listeners and connections');
    stopHeartbeat();
    detachIndexListener();
    for (const peerId of Array.from(pairListeners.keys())) unsubscribePair(peerId);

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