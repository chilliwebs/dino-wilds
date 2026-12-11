// ============ Dino Wilds — WebRTC P2P networking via Firebase RTDB signaling ============
// Uses Firebase Realtime Database for signaling (room discovery + WebRTC offer/answer exchange).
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
  let dbListener = null;

  // peerId -> { pc, channel }
  const connections = new Map();
  // peerId -> { x, y, dinoId, name, lastUpdate }
  const remotePlayers = new Map();

  let onDataCallback = null;
  let onPlayerJoinCallback = null;
  let onPlayerLeaveCallback = null;

  function generatePeerId() {
    return Math.random().toString(36).substring(2, 10);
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

  // ---- Signaling: poll the room for new peers/signals ----
  function startPolling() {
    dbListener = setInterval(async () => {
      try {
        const room = await dbGet(`rooms/${roomCode}`);
        if (!room) return;

        // Keep our presence fresh so the room doesn't expire while we play
        dbPatch(`rooms/${roomCode}`, { updated: Date.now(), [`peers/${localPeerId}`]: { ts: Date.now() } });

        const peers = room.peers || {};
        for (const peerId of Object.keys(peers)) {
          if (peerId === localPeerId) continue;
          if (!connections.has(peerId)) {
            await connectToPeer(peerId);
          }
        }
      } catch (e) {
        console.warn('Poll error:', e);
      }
    }, 2000);
  }

  // ---- WebRTC connection to a specific peer ----
  async function connectToPeer(peerId) {
    const pc = new RTCPeerConnection(ICE_CONFIG);
    const channel = pc.createDataChannel('game');
    setupDataChannel(channel, peerId);

    pc.onicecandidate = async (event) => {
      if (event.candidate) {
        // Exchange ICE candidates via RTDB
        await dbPatch(`rooms/${roomCode}/signals/${peerId}/candidates`, {
          [Date.now().toString()]: event.candidate.toJSON()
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

    connections.set(peerId, { pc, channel });

    // Host creates the offer, guest waits for it
    if (isHost) {
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      await dbPatch(`rooms/${roomCode}/signals/${peerId}`, {
        offer: { type: offer.type, sdp: offer.sdp },
        from: localPeerId
      });
    }
  }

  // Listen for incoming offers (guest side)
  function listenForSignals() {
    setInterval(async () => {
      try {
        const signals = await dbGet(`rooms/${roomCode}/signals`);
        if (!signals) return;
        for (const peerId of Object.keys(signals)) {
          if (peerId === localPeerId) continue;
          const sig = signals[peerId];
          if (sig && sig.offer && !connections.has(peerId)) {
            await handleOffer(peerId, sig.offer);
          }
        }
      } catch (e) { /* ignore */ }
    }, 1500);
  }

  async function handleOffer(peerId, offer) {
    const pc = new RTCPeerConnection(ICE_CONFIG);
    pc.ondatachannel = (event) => setupDataChannel(event.channel, peerId);

    pc.onicecandidate = async (event) => {
      if (event.candidate) {
        await dbPatch(`rooms/${roomCode}/signals/${localPeerId}/candidates`, {
          [Date.now().toString()]: event.candidate.toJSON()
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

    connections.set(peerId, { pc, channel: null });
    await pc.setRemoteDescription(new RTCSessionDescription(offer));
    const answer = await pc.createAnswer();
    await pc.setLocalDescription(answer);
    await dbPatch(`rooms/${roomCode}/signals/${peerId}`, {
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
    // Remove peer from room registry
    dbDelete(`rooms/${roomCode}/peers/${peerId}`);
    dbDelete(`rooms/${roomCode}/signals/${peerId}`);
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

    // Kick off cleanup + polling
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
    if (dbListener) clearInterval(dbListener);
    for (const peerId of connections.keys()) {
      sendToPeer(peerId, { type: 'leave' });
      const conn = connections.get(peerId);
      if (conn && conn.pc) conn.pc.close();
    }
    connections.clear();
    remotePlayers.clear();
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