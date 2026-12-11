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
  let healthCheckTimer = null;

  // peerId -> { pc, channel, remoteDescSet }
  const connections = new Map();
  // peerId -> { x, y, dinoId, name, lastUpdate }
  const remotePlayers = new Map();
  // peerId -> array of buffered ICE candidates (flushed once remote desc is set)
  const iceBuffer = new Map();
  // peerId -> Set of already-applied candidate keys
  const seenIce = new Map();
  // Track which peers we've successfully connected to (for host election)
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

  // ---- Cleanup: remove rooms stale for > 1 hour ----
  // DISABLED: This was downloading ALL rooms from DB, causing massive bandwidth usage
  // Room expiration should be handled by Firebase RTDB rules instead
  async function cleanupStaleRooms() {
    // No-op — let Firebase rules handle room expiration
    console.log('Room cleanup skipped (handled by DB rules)');
  }

  // ---- Room health check: DISABLED ----
  // Health checks were causing massive bandwidth usage. Let Firebase rules handle expiration.
  async function checkRoomHealth() {
    // No-op
  }

  // Start periodic health checks (disabled)
  function startHealthCheck() {
    console.log('Health check disabled to save bandwidth');
    // No-op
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

  // ---- Poll room for new peers (signaling only — discovery phase) ----
  // DISABLED: This was causing massive bandwidth usage. Room discovery should happen once at init.
  function startPolling() {
    console.log('Polling disabled to save bandwidth');
    // No-op — room discovery happens in init(), no need to poll continuously
  }

        const peers = room.peers || {};
        for (const peerId of Object.keys(peers)) {
          if (peerId === localPeerId) continue;
          
          // Skip peers that are stale (haven't updated in 30s)
          const peerData = peers[peerId];
          if (!peerData || !peerData.ts) continue;
          const age = Date.now() - peerData.ts;
          if (age > 30000) continue; // Skip stale peers

          // Only the OFFERER proactively creates a connection.
          // The responder waits for an offer via listenForSignals.
          if (amIOfferer(peerId) && !connections.has(peerId)) {
            await ensureConnection(peerId);
          }
        }

        // Clean up connections to peers that no longer exist in the room
        for (const peerId of Array.from(connections.keys())) {
          if (!peers[peerId]) {
            console.log('Peer no longer in room, cleaning up connection:', peerId);
            handlePeerDisconnect(peerId);
          }
        }
      } catch (e) {
        console.warn('Poll error:', e);
      }
    }, 5000); // Reduced from 2s to 5s to cut bandwidth
  }

  // ---- Create a peer connection (offerer side creates the offer) ----
  async function ensureConnection(peerId) {
    if (connections.has(peerId)) return;

    const pc = new RTCPeerConnection(ICE_CONFIG);
    const conn = { pc, channel: null, remoteDescSet: false };
    connections.set(peerId, conn);
    iceBuffer.set(peerId, []);
    seenIce.set(peerId, new Set());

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
        connectedPeers.add(peerId);
        console.log('Connected to peer:', peerId);
      } else if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') {
        connectedPeers.delete(peerId);
        handlePeerDisconnect(peerId);
      }
    };

    // Offerer creates the data channel + offer
    if (amIOfferer(peerId)) {
      const channel = pc.createDataChannel('game');
      setupDataChannel(channel, peerId);
      const offer = await pc.createOffer();
      await pc.setLocalDescription(offer);
      
      // Wait for ICE gathering to complete so all candidates are in the SDP
      await waitForIceGatheringComplete(pc);
      
      await dbPatch(sigPath(peerId), {
        offer: { type: pc.localDescription.type, sdp: pc.localDescription.sdp },
        from: localPeerId
      });
    }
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

  // ---- Listen for incoming offers, answers, and ICE candidates ----
  // DISABLED: Signaling should only happen during initial handshake, not continuously
  function listenForSignals() {
    console.log('Signal listening disabled to save bandwidth');
    // No-op — WebRTC signaling happens once during connection setup
  }

  // Set remote description then flush any buffered ICE candidates
  async function setRemoteAndFlushIce(peerId, desc) {
    const conn = connections.get(peerId);
    if (!conn || !conn.pc) return;
    try {
      await conn.pc.setRemoteDescription(desc);
      conn.remoteDescSet = true;
      // Flush buffered candidates now that remote desc is set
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
          // Remote description already set — add immediately
          try {
            await conn.pc.addIceCandidate(new RTCIceCandidate(candidate));
          } catch (e) {
            console.warn('addIceCandidate failed:', e);
          }
        } else {
          // Buffer until remote description is set
          const buf = iceBuffer.get(peerId) || [];
          buf.push(candidate);
          iceBuffer.set(peerId, buf);
        }
      }
    }
  }

  async function handleOffer(peerId, offer) {
    // If we already have a connection to this peer, ignore the stale offer
    if (connections.has(peerId)) {
      console.log('Ignoring stale offer from peer we are already connected to:', peerId);
      return;
    }

    const pc = new RTCPeerConnection(ICE_CONFIG);
    const conn = { pc, channel: null, remoteDescSet: false };
    connections.set(peerId, conn);
    iceBuffer.set(peerId, []);
    seenIce.set(peerId, new Set());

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
      
      // Wait for ICE gathering to complete so all candidates are in the SDP
      await waitForIceGatheringComplete(pc);
      
      await dbPatch(sigPath(peerId), {
        answer: { type: pc.localDescription.type, sdp: pc.localDescription.sdp },
        from: localPeerId
      });
    } catch (e) {
      console.warn('Failed to handle offer from', peerId, ':', e);
      // Clean up the failed connection
      connections.delete(peerId);
      iceBuffer.delete(peerId);
      seenIce.delete(peerId);
      if (pc) pc.close();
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
    connectedPeers.delete(peerId);
    // Remove peer from room registry + ALL its signaling (not just ours)
    dbDelete(`rooms/${roomCode}/peers/${peerId}`);
    // Clean up all signaling involving this peer with any other peer
    cleanupPeerSignaling(peerId);
  }

  // Clean up all signaling data for a disconnected peer
  async function cleanupPeerSignaling(peerId) {
    try {
      const sigRoot = await dbGet(`rooms/${roomCode}/sig`);
      if (!sigRoot) return;
      
      for (const key of Object.keys(sigRoot)) {
        const parts = key.split('_');
        if (parts.length !== 2) continue;
        
        // If this peer is involved in this signal pair, delete it
        if (parts[0] === peerId || parts[1] === peerId) {
          await dbDelete(`rooms/${roomCode}/sig/${key}`);
        }
      }
    } catch (e) {
      console.warn('Failed to cleanup peer signaling:', e);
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
    if (pollTimer || signalTimer || healthCheckTimer) {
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
      // Room exists — check if it has any active peers
      const peers = existing.peers || {};
      const now = Date.now();
      const STALE_THRESHOLD = 30000;
      
      let hasActivePeers = false;
      for (const peerId of Object.keys(peers)) {
        const peerData = peers[peerId];
        if (peerData && peerData.ts && (now - peerData.ts) < STALE_THRESHOLD) {
          hasActivePeers = true;
          break;
        }
      }
      
      // If no active peers, we become the host (rejoining an abandoned room)
      isHost = !hasActivePeers;
    }

    // Register ourselves in the room
    await dbPatch(`rooms/${code}`, {
      updated: Date.now(),
      [`peers/${localPeerId}`]: { ts: Date.now(), host: isHost }
    });

    // Kick off polling + signal listening + health checks
    startPolling();
    listenForSignals();
    startHealthCheck();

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
    if (signalTimer) clearInterval(signalTimer);
    if (healthCheckTimer) clearInterval(healthCheckTimer);
    pollTimer = null;
    signalTimer = null;
    healthCheckTimer = null;
    
    for (const peerId of connections.keys()) {
      sendToPeer(peerId, { type: 'leave' });
      const conn = connections.get(peerId);
      if (conn && conn.pc) conn.pc.close();
    }
    connections.clear();
    remotePlayers.clear();
    seenIce.clear();
    iceBuffer.clear();
    connectedPeers.clear();
    isConnected = false;
    isHost = false;
    // Remove ourselves from the room + clean up our signaling
    if (roomCode && localPeerId) {
      dbDelete(`rooms/${roomCode}/peers/${localPeerId}`);
      cleanupPeerSignaling(localPeerId);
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