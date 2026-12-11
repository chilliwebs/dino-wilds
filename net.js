// ============ Dino Wilds — WebRTC P2P networking via Firebase RTDB signaling ============
// Uses Firebase Realtime Database for signaling (room discovery + WebRTC offer/answer/ICE exchange).
// Rooms auto-expire after 1 hour of inactivity (enforced by DB rules + client cleanup).

const Net = (() => {
  const DB_URL = 'https://dino-wilds-default-rtdb.firebaseio.com';
  const ROOM_TTL_MS = 60 * 60 * 1000; // 1 hour — matches DB rules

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
  let signalTimer = null;

  // peerId -> { pc, channel, polite }
  const connections = new Map();
  // peerId -> { x, y, dinoId, name, lastUpdate }
  const remotePlayers = new Map();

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

  // ---- Cleanup: remove rooms stale for > 1 hour ----
  async function cleanupStaleRooms() {
    try {
      const rooms = await dbGet('rooms');
      if (!rooms) return;
      const now = Date.now();
      for (const code of Object.keys(rooms)) {
        const updated = rooms[code] && rooms[code].updated;
        if (!updated || now - updated > ROOM_TTL_MS) {
          await dbDelete(`rooms/${code}`);
        }
      }
    } catch (e) {
      console.warn('Cleanup failed:', e);
    }
  }

  // ---- Signaling paths ----
  // We store, per ordered pair, the SDP + ICE under a canonical key so both sides
  // agree on where to read/write. Key = sorted pair joined by "_".
  function pairKey(a, b) {
    return a < b ? `${a}_${b}` : `${b}_${a}`;
  }
  function sigPath(peerId) {
    return `rooms/${roomCode}/sig/${pairKey(localPeerId, peerId)}`;
  }

  // ---- Poll room for new peers ----
  function startPolling() {
    pollTimer = setInterval(async () => {
      try {
        const room = await dbGet(`rooms/${roomCode}`);
        if (!room) return;

        // Keep our presence fresh so the room doesn't expire while we play
        dbPatch(`rooms/${roomCode}`, {
          updated: Date.now(),
          [`peers/${localPeerId}`]: { ts: Date.now() }
        });

        const peers = room.peers || {};
        for (const peerId of Object.keys(peers)) {
          if (peerId === localPeerId) continue;
          if (!connections.has(peerId)) {
            await ensureConnection(peerId);
          }
        }
      } catch (e) {
        console.warn('Poll error:', e);
      }
    }, 2000);
  }

  // ---- Create a peer connection (offerer side creates the offer) ----
  async function ensureConnection(peerId) {
    if (connections.has(peerId)) return;

    const pc = new RTCPeerConnection(ICE_CONFIG);
    const conn = { pc, channel: null };
    connections.set(peerId, conn);

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        dbPatch(`${sigPath(peerId)}/ice/${localPeerId}`, {
          candidate: event.candidate.toJSON()
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        isConnected = true;
        console.log('Connected to peer:', peerId);
      } else if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') {
        handlePeerDisconnect(peerId);
      }
    };

    // Offerer creates the data channel + offer
    if (amIOfferer(peerId)) {
      const channel = pc.createDataChannel('game');
      setupDataChannel(channel, peerId);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await dbPatch(sigPath(peerId), {
        offer: { type: offer.type, sdp: offer.sdp },
        from: localPeerId
      });
    }
  }

  // ---- Listen for incoming offers + ICE candidates ----
  function listenForSignals() {
    signalTimer = setInterval(async () => {
      try {
        const sigRoot = await dbGet(`rooms/${roomCode}/sig`);
        if (!sigRoot) return;

        for (const key of Object.keys(sigRoot)) {
          // Parse the pair key to find the remote peer id
          const parts = key.split('_');
          if (parts.length !== 2) continue;
          const peerId = parts[0] === localPeerId ? parts[1] : (parts[1] === localPeerId ? parts[0] : null);
          if (!peerId || peerId === localPeerId) continue;

          const sig = sigRoot[key];
          if (!sig) continue;

          // If there's an offer and we don't have a connection yet, answer it
          if (sig.offer && !connections.has(peerId)) {
            await handleOffer(peerId, sig.offer);
          }

          // Add any ICE candidates we haven't consumed yet
          if (sig.ice) {
            await consumeIceCandidates(peerId, sig.ice);
          }
        }
      } catch (e) { /* ignore */ }
    }, 1500);
  }

  // Track which ICE candidates we've already applied per peer
  const seenIce = new Map(); // peerId -> Set of candidate keys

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
        try {
          await conn.pc.addIceCandidate(new RTCIceCandidate(candidate));
        } catch (e) {
          console.warn('addIceCandidate failed:', e);
        }
      }
    }
  }

  async function handleOffer(peerId, offer) {
    const pc = new RTCPeerConnection(ICE_CONFIG);
    const conn = { pc, channel: null };
    connections.set(peerId, conn);

    pc.ondatachannel = (event) => setupDataChannel(event.channel, peerId);

    pc.onicecandidate = (event) => {
      if (event.candidate) {
        dbPatch(`${sigPath(peerId)}/ice/${localPeerId}`, {
          candidate: event.candidate.toJSON()
        });
      }
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        isConnected = true;
        console.log('Connected to peer:', peerId);
      } else if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') {
        handlePeerDisconnect(peerId);
      }
    };

    await pc.setRemoteDescription(new RTCSessionDescription(offer));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await dbPatch(sigPath(peerId), {
      answer: { type: answer.type, sdp: answer.sdp },
      from: localPeerId
    });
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
        if (remotePlayers.has(peerId)) {
          remotePlayers.get(peerId).x = data.x;
          remotePlayers.get(peerId).y = data.y;
          remotePlayers.get(peerId).lastUpdate = Date.now();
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
    // Remove peer from room registry + its signaling
    dbDelete(`rooms/${roomCode}/peers/${peerId}`);
    dbDelete(`rooms/${roomCode}/sig/${pairKey(localPeerId, peerId)}`);
  }

  function getLocalPlayerState() {
    return {
      id: localPeerId,
      x: window.gameDino ? window.gameDino.x : 0,
      y: window.gameDino ? window.gameDino.y : 0,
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

  function broadcastState(x, y) {
    for (const peerId of connections.keys()) {
      sendToPeer(peerId, { type: 'state', x, y });
    }
  }

  // ---- Public init ----
  async function init(code) {
    roomCode = code;
    localPeerId = generatePeerId();

    // Check if room already exists to determine host status
    const existing = await dbGet(`rooms/${code}`);
    isHost = !existing;

    // Register ourselves in the room
    await dbPatch(`rooms/${code}`, {
      updated: Date.now(),
      [`peers/${localPeerId}`]: { ts: Date.now(), host: isHost }
    });

    // Kick off cleanup + polling + signal listening
    cleanupStaleRooms();
    startPolling();
    listenForSignals();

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
    if (pollTimer) clearInterval(pollTimer);
    if (signalTimer) clearInterval(signalTimer);
    for (const peerId of connections.keys()) {
      sendToPeer(peerId, { type: 'leave' });
      const conn = connections.get(peerId);
      if (conn && conn.pc) conn.pc.close();
    }
    connections.clear();
    remotePlayers.clear();
    seenIce.clear();
    isConnected = false;
    // Remove ourselves from the room
    if (roomCode && localPeerId) {
      dbDelete(`rooms/${roomCode}/peers/${localPeerId}`);
    }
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