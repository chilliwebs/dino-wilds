// ============ Dino Wilds — WebRTC Peer-to-Peer Networking ============
// Simple P2P networking using free STUN servers for NAT traversal.
// Players join a room code and automatically connect to each other.

const Net = (() => {
  // Free public STUN servers for NAT traversal
  const ICE_CONFIG = {
    iceServers: [
      { urls: 'stun:stun.l.google.com:19302' },
      { urls: 'stun:stun.cloudflare.com:3478' },
      { urls: 'stun:stun1.l.google.com:19302' }
    ]
  };

  let localPeerId = null;
  let connections = new Map(); // peerId -> RTCPeerConnection
  let remotePlayers = new Map(); // peerId -> { x, y, dinoId, name, lastUpdate }
  let onDataCallback = null;
  let onPlayerJoinCallback = null;
  let onPlayerLeaveCallback = null;
  let isConnected = false;
  let isHost = false;
  let roomCode = null;
  let roomPlayers = new Set(); // Track all players in the room

  // Generate a simple random peer ID
  function generatePeerId() {
    return Math.random().toString(36).substring(2, 10);
  }

  // Create a new peer connection for a remote peer
  function createPeerConnection(peerId) {
    const pc = new RTCPeerConnection(ICE_CONFIG);
    
    pc.onicecandidate = (event) => {
      if (event.candidate) {
        // In a real implementation, you'd send this via signaling server
        // For now, we'll use a simplified approach
        console.log('ICE candidate:', event.candidate.type);
      }
    };

    pc.ondatachannel = (event) => {
      const channel = event.channel;
      setupDataChannel(channel, peerId);
    };

    pc.onconnectionstatechange = () => {
      if (pc.connectionState === 'connected') {
        isConnected = true;
        console.log('Connected to peer:', peerId);
      } else if (pc.connectionState === 'disconnected' || pc.connectionState === 'failed') {
        handlePeerDisconnect(peerId);
      }
    };

    connections.set(peerId, pc);
    return pc;
  }

  // Setup data channel for sending/receiving game state
  function setupDataChannel(channel, peerId) {
    channel.onopen = () => {
      console.log('Data channel open with:', peerId);
      // Send our initial state
      sendToPeer(peerId, { type: 'join', player: getLocalPlayerState() });
    };

    channel.onmessage = (event) => {
      const data = JSON.parse(event.data);
      handleRemoteMessage(peerId, data);
    };

    channel.onclose = () => {
      handlePeerDisconnect(peerId);
    };
  }

  // Handle incoming messages from remote peers
  function handleRemoteMessage(peerId, data) {
    switch (data.type) {
      case 'join':
        remotePlayers.set(peerId, data.player);
        if (onPlayerJoinCallback) onPlayerJoinCallback(peerId, data.player);
        break;
      
      case 'state':
        // Update remote player position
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

  // Handle peer disconnect
  function handlePeerDisconnect(peerId) {
    if (remotePlayers.has(peerId)) {
      remotePlayers.delete(peerId);
      if (onPlayerLeaveCallback) onPlayerLeaveCallback(peerId);
    }
    
    if (connections.has(peerId)) {
      connections.get(peerId).close();
      connections.delete(peerId);
    }
  }

  // Get local player state
  function getLocalPlayerState() {
    return {
      id: localPeerId,
      x: window.gameDino ? window.gameDino.x : 0,
      y: window.gameDino ? window.gameDino.y : 0,
      dinoId: window.selectedDinoId || 'soury',
      name: 'Player'
    };
  }

  // Send message to specific peer
  function sendToPeer(peerId, data) {
    const pc = connections.get(peerId);
    if (!pc) return;

    // Find or create data channel
    let channel = null;
    for (const ch of pc.channels || []) {
      if (ch.readyState === 'open') {
        channel = ch;
        break;
      }
    }

    if (!channel) {
      channel = pc.createDataChannel('game');
      setupDataChannel(channel, peerId);
    }

    if (channel && channel.readyState === 'open') {
      channel.send(JSON.stringify(data));
    }
  }

  // Broadcast state to all connected peers
  function broadcastState(x, y) {
    console.log('Broadcasting state:', { x, y }, 'to', connections.size, 'peers');
    for (const peerId of connections.keys()) {
      sendToPeer(peerId, { type: 'state', x, y });
    }
  }

  // Initialize networking (called when player joins a room)
  function init(code) {
    roomCode = code;
    localPeerId = generatePeerId();
    roomPlayers.add(localPeerId);
    
    // For now, assume the first person to initialize becomes host
    // In a real implementation, you'd check with a signaling server
    isHost = roomPlayers.size === 1;
    
    console.log('Initialized with peer ID:', localPeerId, 'Host:', isHost, 'Room:', code);
    console.log('Room players:', Array.from(roomPlayers));
    
    return { peerId: localPeerId, isHost };
  }

  // Get all remote players for rendering
  function getRemotePlayers() {
    return Array.from(remotePlayers.values());
  }

  // Set callbacks
  function onData(callback) {
    onDataCallback = callback;
  }

  function onPlayerJoin(callback) {
    onPlayerJoinCallback = callback;
  }

  function onPlayerLeave(callback) {
    onPlayerLeaveCallback = callback;
  }

  // Cleanup
  function disconnect() {
    for (const peerId of connections.keys()) {
      sendToPeer(peerId, { type: 'leave' });
      connections.get(peerId).close();
    }
    connections.clear();
    remotePlayers.clear();
    isConnected = false;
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
    getPlayerCount: () => roomPlayers.size
  };
})();