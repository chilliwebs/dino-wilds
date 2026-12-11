// ============ Dino Wilds — top-down open world ============
const canvas = document.getElementById('gameCanvas');
const ctx = canvas.getContext('2d');

const landing = document.getElementById('landing');
const selectScreen = document.getElementById('selectScreen');
const gameScreen = document.getElementById('gameScreen');
const playBtn = document.getElementById('playBtn');
const backBtn = document.getElementById('backBtn');
const dinoGrid = document.getElementById('dinoGrid');
const restartBtn = document.getElementById('restartBtn');
const menuBtn = document.getElementById('menuBtn');
const gameOverEl = document.getElementById('gameOver');
const finalStats = document.getElementById('finalStats');
const scoreVal = document.getElementById('scoreVal');
const timeVal = document.getElementById('timeVal');
const hungerFill = document.getElementById('hungerFill');
const thirstFill = document.getElementById('thirstFill');

// ---- Playable dinos ----
// Each has its own palette, stats AND body shape ('shape' picks the sprite).
// 'soury' is the original chubby buddy — kept exactly as-is.
const PLAYABLE_DINOS = [
  {
    id: 'soury', name: 'Soury', desc: 'The classic chubby buddy. Balanced & friendly.',
    shape: 'chubby',
    body: '#a9e8a4', light: '#bdeeb8', dark: '#8fd68a', shade: '#6aa864',
    belly: '#f5d97a', bellyLine: '#e8c95f', spike: '#86d486', spikeTip: '#a8e6a3',
    cheek: '#f9b8c4', speed: 55,
  },
  {
    id: 'raptorix', name: 'Raptorix', desc: 'Sleek little raptor. Fast & feathery.',
    shape: 'raptor',
    body: '#c4a7f5', light: '#dbc7fa', dark: '#a583e0', shade: '#8465c2',
    belly: '#f3e8ff', bellyLine: '#e0ccf7', spike: '#a583e0', spikeTip: '#c4a7f5',
    cheek: '#f5b8d8', speed: 68,
  },
  {
    id: 'tricerops', name: 'Tricera-Bop', desc: 'Round tank with a bumpy frill.',
    shape: 'trike',
    body: '#f0b070', light: '#f7c994', dark: '#d99247', shade: '#b5762f',
    belly: '#fde8c8', bellyLine: '#f2d3a0', spike: '#e8985a', spikeTip: '#f5b880',
    cheek: '#f5a8b0', speed: 46,
  },
  {
    id: 'spinofin', name: 'Finny', desc: 'Swamp cutie with a wobbly sail fin.',
    shape: 'spino',
    body: '#6fc4b8', light: '#96d9cf', dark: '#4da89b', shade: '#35877c',
    belly: '#d8f5ef', bellyLine: '#b5e8df', spike: '#4da89b', spikeTip: '#77c9bd',
    cheek: '#f5b8c8', speed: 54,
  },
  {
    id: 'crestello', name: 'Crestello', desc: 'Beach baby with a curly head crest.',
    shape: 'crested',
    body: '#7ec8f0', light: '#a8dcf7', dark: '#57aad6', shade: '#3d8ab5',
    belly: '#e3f4ff', bellyLine: '#c2e4f7', spike: '#57aad6', spikeTip: '#84c4e8',
    cheek: '#f5b0c8', speed: 60,
  },
  {
    id: 'ankylo', name: 'Clubby', desc: 'Armored cutie with a swishy club tail.',
    shape: 'anky',
    body: '#c9b8a0', light: '#ded1bd', dark: '#a89478', shade: '#8a765a',
    belly: '#f2ead8', bellyLine: '#ddd0b5', spike: '#a89478', spikeTip: '#c9b8a0',
    cheek: '#e8b0a8', speed: 44,
  },
  {
    id: 'stego', name: 'Platy', desc: 'Stegosaurus sweetie with diamond back plates.',
    shape: 'stego',
    body: '#8fc98f', light: '#b0dcb0', dark: '#6dab6d', shade: '#528a52',
    belly: '#e8f5d0', bellyLine: '#d0e8b0', spike: '#e8a05a', spikeTip: '#f2bc80',
    cheek: '#f5b0b8', speed: 50,
  },
  {
    id: 'brachio', name: 'Neeko', desc: 'Brachiosaurus baby with a wobbly long neck.',
    shape: 'brachio',
    body: '#a8b8e8', light: '#c5d1f5', dark: '#8496d1', shade: '#6678b5',
    belly: '#e8ecfa', bellyLine: '#ccd5f0', spike: '#8496d1', spikeTip: '#a8b8e8',
    cheek: '#f0b8d0', speed: 42,
  },
  {
    id: 'dilo', name: 'Frida', desc: 'Dilophosaurus cutie with a flaring neck frill.',
    shape: 'dilo',
    body: '#d8a0d8', light: '#e8bfe8', dark: '#b878b8', shade: '#96589a',
    belly: '#f5e0f0', bellyLine: '#e5c5e0', spike: '#b878b8', spikeTip: '#d8a0d8',
    cheek: '#f5a8c0', speed: 58,
  },
];

let selectedDino = PLAYABLE_DINOS[0]; // default: Soury

// ---- Pixel rendering setup ----
// We render at low internal resolution and scale up for a chunky pixel look.
const PIXEL_SCALE = 3;
let viewW = 0, viewH = 0; // internal (pixelated) resolution

function resize() {
  viewW = Math.ceil(window.innerWidth / PIXEL_SCALE);
  viewH = Math.ceil(window.innerHeight / PIXEL_SCALE);
  canvas.width = window.innerWidth;
  canvas.height = window.innerHeight;
  canvas.style.width = window.innerWidth + 'px';
  canvas.style.height = window.innerHeight + 'px';
  ctx.imageSmoothingEnabled = false;
}
window.addEventListener('resize', resize);
resize();

// Offscreen buffer for pixelated rendering
const buf = document.createElement('canvas');
const bctx = buf.getContext('2d');

// ---- World generation ----
const WORLD_W = 320; // tiles
const WORLD_H = 320;
const TILE = 16;     // pixels per tile in buffer space

// Biomes: 0 grass, 1 forest, 2 desert, 3 snow, 4 water, 5 sand(shore),
//         6 swamp, 7 mountain, 8 beach
const BIOME_COLORS = {
  0: ['#3f7d3a', '#468a41', '#3a7335'], // grass variants
  1: ['#2c5e2e', '#336b34', '#285529'], // forest floor
  2: ['#c9a95c', '#d4b56a', '#bfa052'], // desert
  3: ['#dfe8ee', '#e8f0f5', '#d3dde5'], // snow
  4: ['#2563a8', '#2b6fb6', '#1f5899'], // water
  5: ['#d8c08a', '#e0ca94', '#cfb67e'], // shore sand
  6: ['#3d5a3f', '#46654a', '#35503a'], // swamp
  7: ['#6b7280', '#7d8590', '#5b6270'], // mountain rock
  8: ['#e6d5a3', '#eeddb0', '#dcc994'], // beach
};

let world = [];       // biome ids
let decorations = [];  // trees, cacti, rocks, flowers etc {x,y,type}
let foods = [];
let particles = [];
let ripples = [];
let npcs = [];        // biome-specific dinosaurs wandering the world

// NPC dinosaur definitions per biome (multiple species in some biomes)
const NPC_TYPES = {
  0: { name: 'Triceratops', color: '#b45309', accent: '#78350f', speed: 14 }, // grasslands
  1: { name: 'Raptor',      color: '#7c3aed', accent: '#4c1d95', speed: 26 }, // forest
  2: { name: 'Ankylosaur', color: '#a16207', accent: '#713f12', speed: 10 }, // desert
  3: { name: 'Ice Raptor',  color: '#93c5fd', accent: '#3b82f6', speed: 24 }, // snow
  6: { name: 'Spinosaurus', color: '#0d9488', accent: '#134e4a', speed: 16 }, // swamp
  7: { name: 'Mountain Rex',color: '#9f1239', accent: '#4c0519', speed: 20 }, // mountains
  8: { name: 'Parasaurolophus', color: '#0891b2', accent: '#155e75', speed: 18 }, // beach
};

// Biomes that host NPCs and how many of each
const NPC_BIOMES = [
  { biome: 0, count: 45 },
  { biome: 1, count: 45 },
  { biome: 2, count: 35 },
  { biome: 3, count: 35 },
  { biome: 6, count: 35 },
  { biome: 7, count: 30 },
  { biome: 8, count: 30 },
];

// ---- Seeded RNG for deterministic world generation ----
let worldSeed = 0; // derived from room code in multiplayer, random otherwise
let seededRngState = 0;

function initSeededRng(seed) {
  worldSeed = seed;
  seededRngState = seed | 0;
}

// Mulberry32 — fast, high-quality 32-bit PRNG
function seededRandom() {
  seededRngState |= 0;
  seededRngState = seededRngState + 0x6D2B79F5 | 0;
  let t = Math.imul(seededRngState ^ seededRngState >>> 15, 1 | seededRngState);
  t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
  return ((t ^ t >>> 14) >>> 0) / 4294967296;
}

// Deterministic per-NPC RNG: seeded from (worldSeed, npcIndex, timeTick).
// Both clients compute the same sequence because they share worldSeed and
// quantize time to fixed ticks. This makes NPC wandering identical across peers.
const NPC_TICK_MS = 100; // 100ms resolution — fine enough for smooth movement
let npcTimeBase = 0;    // set at game start from Date.now(), aligned to tick boundary

function initNpcTimeBase() {
  // Derive a shared epoch from worldSeed so all clients in the same room
  // compute identical NPC states regardless of when they joined.
  // We use a fixed reference point derived from the seed, not wall-clock start time.
  // The "tick" is just floor(Date.now() / TICK_MS), which is naturally synchronized
  // across all clients since Date.now() is UTC-based. No per-client offset needed.
  npcTimeBase = 0; // unused — we use absolute Date.now() ticks directly
}

// Create a deterministic RNG for a specific NPC at a specific time tick
function npcRng(npcIndex, tickOffset) {
  // Combine worldSeed + npcIndex + tick into a unique seed
  let seed = (worldSeed ^ (npcIndex * 2654435761) ^ (tickOffset * 2246822519)) | 0;
  // Return a closure that produces deterministic values for this NPC+tick
  return function() {
    seed |= 0;
    seed = seed + 0x6D2B79F5 | 0;
    let t = Math.imul(seed ^ seed >>> 15, 1 | seed);
    t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  };
}

// Convert a string (room code) to a numeric seed
function stringToSeed(str) {
  let hash = 0;
  for (let i = 0; i < str.length; i++) {
    const char = str.charCodeAt(i);
    hash = ((hash << 5) - hash) + char;
    hash = hash & hash; // Convert to 32-bit integer
  }
  return Math.abs(hash) || 12345; // ensure non-zero
}

// Simple seeded noise-ish value function (uses worldSeed offset so different rooms = different maps)
function hash2(x, y) {
  const sx = x + worldSeed * 0.001;
  const sy = y + worldSeed * 0.001;
  let h = Math.sin(sx * 127.1 + sy * 311.7) * 43758.5453;
  return h - Math.floor(h);
}

function smoothNoise(x, y, scale) {
  const xi = Math.floor(x / scale), yi = Math.floor(y / scale);
  const xf = (x / scale) - xi, yf = (y / scale) - yi;
  const a = hash2(xi, yi), b = hash2(xi + 1, yi);
  const c = hash2(xi, yi + 1), d = hash2(xi + 1, yi + 1);
  const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
  return a * (1 - u) * (1 - v) + b * u * (1 - v) + c * (1 - u) * v + d * u * v;
}

function generateWorld() {
  // Derive seed from room code in multiplayer, random otherwise
  if (isMultiplayerMode && currentRoomCode) {
    initSeededRng(stringToSeed(currentRoomCode));
  } else {
    initSeededRng(Math.floor(Math.random() * 2147483647));
  }

  world = [];
  decorations = [];
  foods = [];
  particles = [];
  ripples = [];

  for (let y = 0; y < WORLD_H; y++) {
    world[y] = [];
    for (let x = 0; x < WORLD_W; x++) {
      // Larger-scale temperature/moisture/elevation fields → bigger biomes
      const temp = smoothNoise(x + 500, y + 500, 48);
      const moist = smoothNoise(x - 300, y + 900, 40);
      const elev = smoothNoise(x + 2000, y - 1500, 36);
      const lakeN = smoothNoise(x + 100, y - 700, 26);

      let biome;
      if (lakeN > 0.74) {
        biome = 4; // water lakes
      } else if (lakeN > 0.68) {
        biome = 8; // beach around lakes/oceans
      } else if (elev > 0.72) {
        biome = 7; // mountains
      } else if (temp < 0.34) {
        biome = 3; // snow
      } else if (temp > 0.66 && moist < 0.42) {
        biome = 2; // desert
      } else if (moist > 0.62) {
        biome = 6; // swamp
      } else if (moist > 0.5) {
        biome = 1; // forest
      } else {
        biome = 0; // grass
      }
      world[y][x] = biome;
    }
  }

  // Decorations per tile
  for (let y = 0; y < WORLD_H; y++) {
    for (let x = 0; x < WORLD_W; x++) {
      const b = world[y][x];
      const r = hash2(x * 3.7, y * 9.1);
      const px = x * TILE + TILE / 2;
      const py = y * TILE + TILE / 2;
      if (b === 1 && r < 0.35) decorations.push({ x: px, y: py, type: 'tree' });
      else if (b === 0 && r < 0.05) decorations.push({ x: px, y: py, type: 'flower' });
      else if (b === 0 && r > 0.97) decorations.push({ x: px, y: py, type: 'rock' });
      else if (b === 2 && r < 0.08) decorations.push({ x: px, y: py, type: 'cactus' });
      else if (b === 3 && r < 0.07) decorations.push({ x: px, y: py, type: 'snowtree' });
      else if (b === 2 && r > 0.96) decorations.push({ x: px, y: py, type: 'rock' });
      else if (b === 6 && r < 0.12) decorations.push({ x: px, y: py, type: 'swumptree' });
      else if (b === 6 && r > 0.94) decorations.push({ x: px, y: py, type: 'lilypad' });
      else if (b === 7 && r < 0.1) decorations.push({ x: px, y: py, type: 'boulder' });
      else if (b === 7 && r > 0.95) decorations.push({ x: px, y: py, type: 'pine' });
      else if (b === 8 && r < 0.03) decorations.push({ x: px, y: py, type: 'palm' });
    }
  }

  // Food spawns across land biomes (seeded for consistency)
  for (let i = 0; i < 250; i++) spawnFoodSeeded();

  // Spawn NPC dinos in their biomes (seeded for consistency across peers)
  npcs = [];
  for (const { biome, count } of NPC_BIOMES) {
    let placed = 0, tries = 0;
    while (placed < count && tries < 8000) {
      tries++;
      const x = Math.floor(seededRandom() * WORLD_W);
      const y = Math.floor(seededRandom() * WORLD_H);
      if (world[y][x] === biome) {
        npcs.push({
          x: x * TILE + TILE / 2,
          y: y * TILE + TILE / 2,
          homeX: x * TILE, homeY: y * TILE,
          dir: seededRandom() * Math.PI * 2,
          turnTimer: 1 + seededRandom() * 3,
          moving: false,
          bob: seededRandom() * Math.PI * 2,
          type: NPC_TYPES[biome],
        });
        placed++;
      }
    }
  }
}

function randomLandTile() {
  for (let tries = 0; tries < 200; tries++) {
    const x = Math.floor(seededRandom() * WORLD_W);
    const y = Math.floor(seededRandom() * WORLD_H);
    const b = world[y][x];
    if (b !== 4 && b !== 5) return { x, y };
  }
  return { x: WORLD_W / 2, y: WORLD_H / 2 };
}

const FOOD_TYPES = [
  { emoji: '🍎', points: 10, hunger: 14 },
  { emoji: '🍖', points: 25, hunger: 26 },
  { emoji: '🌿', points: 5, hunger: 9 },
  { emoji: '🍉', points: 15, hunger: 18 },
  { emoji: '⭐', points: 50, hunger: 12 },
];

function spawnFoodSeeded() {
  const t = randomLandTile();
  const type = seededRandom() < 0.07 ? FOOD_TYPES[4] : FOOD_TYPES[Math.floor(seededRandom() * 4)];
  foods.push({
    x: t.x * TILE + seededRandom() * TILE,
    y: t.y * TILE + seededRandom() * TILE,
    ...type,
    wobble: seededRandom() * Math.PI * 2,
  });
}

// Keep original spawnFood for runtime respawning (uses Math.random, not seeded)
function spawnFood() {
  const t = randomLandTile();
  const type = Math.random() < 0.07 ? FOOD_TYPES[4] : FOOD_TYPES[Math.floor(Math.random() * 4)];
  foods.push({
    x: t.x * TILE + Math.random() * TILE,
    y: t.y * TILE + Math.random() * TILE,
    ...type,
    wobble: Math.random() * Math.PI * 2,
  });
}

// ---- Entities ----
const dino = {
  x: 0, y: 0,
  w: 12, h: 12, // buffer-space size
  speed: 55,    // buffer px/sec
  faceX: 1,     // horizontal facing: 1 right, -1 left
  bob: 0,
  moving: false,
};
window.gameDino = dino; // expose for net.js getLocalPlayerState()

let running = false;
let lastTime = 0;
let elapsed = 0;
let score = 0;
let hunger = 100;
let thirst = 100;
let foodTimer = 0;
let drinkSoundTimer = 0; // throttles the drink sfx to once per second
let camX = 0, camY = 0;
let keys = {};

window.addEventListener('keydown', e => {
  keys[e.key.toLowerCase()] = true;
  if (['arrowup', 'arrowdown', 'arrowleft', 'arrowright', ' '].includes(e.key.toLowerCase())) {
    e.preventDefault();
  }
});
window.addEventListener('keyup', e => keys[e.key.toLowerCase()] = false);

// ---- Mobile touch controls ----
const TOUCH_KEY_MAP = { up: 'arrowup', down: 'arrowdown', left: 'arrowleft', right: 'arrowright' };
document.querySelectorAll('.touch-btn').forEach(btn => {
  const key = TOUCH_KEY_MAP[btn.dataset.dir];
  const press = e => {
    e.preventDefault();
    keys[key] = true;
    btn.classList.add('pressed');
  };
  const release = e => {
    e.preventDefault();
    keys[key] = false;
    btn.classList.remove('pressed');
  };
  btn.addEventListener('touchstart', press, { passive: false });
  btn.addEventListener('touchend', release, { passive: false });
  btn.addEventListener('touchcancel', release, { passive: false });
  // Also support mouse for testing on desktop
  btn.addEventListener('mousedown', press);
  btn.addEventListener('mouseup', release);
  btn.addEventListener('mouseleave', release);
});

// ---- Screen switching ----
// Browsers block audio until the first user interaction, so we start the
// menu tune on the very first click/tap anywhere.
let menuMusicStarted = false;
function ensureMenuMusic() {
  if (!menuMusicStarted) {
    menuMusicStarted = true;
    AudioSys.menuMusicOn();
  }
}
window.addEventListener('pointerdown', ensureMenuMusic, { once: true });

// ---- Multiplayer room screen elements ----
const roomScreen = document.getElementById('roomScreen');
const multiplayerBtn = document.getElementById('multiplayerBtn');
const roomCodeInput = document.getElementById('roomCodeInput');
const joinOrCreateBtn = document.getElementById('joinOrCreateBtn');
const roomStatus = document.getElementById('roomStatus');
const roomStatusText = document.getElementById('roomStatusText');
const backFromRoomBtn = document.getElementById('backFromRoomBtn');

let currentRoomCode = null;
let isMultiplayerMode = false;
let isHost = false;
let lastRoomCode = null; // remembered so re-opening the room screen prefills it

playBtn.addEventListener('click', () => {
  ensureMenuMusic();
  // Disconnect from multiplayer if we were in it
  if (isMultiplayerMode) {
    Net.disconnect();
  }
  isMultiplayerMode = false;
  landing.classList.remove('active');
  selectScreen.classList.add('active');
});

multiplayerBtn.addEventListener('click', () => {
  ensureMenuMusic();
  // Prefill with the last room we were in so re-entering is one click
  if (lastRoomCode) {
    roomCodeInput.value = lastRoomCode;
  }
  roomStatus.classList.add('hidden'); // clear any stale status from a previous session
  landing.classList.remove('active');
  roomScreen.classList.add('active');
});

joinOrCreateBtn.addEventListener('click', async () => {
  // Lowercase: Firebase RTDB path tokens reject uppercase letters (would 400).
  let code = roomCodeInput.value.trim().toLowerCase();
  
  // If empty, generate a random code
  if (!code || code.length < 4) {
    code = Math.random().toString(36).substring(2, 10);
    roomCodeInput.value = code;
  }
  
  currentRoomCode = code;
  lastRoomCode = code; // remember for next time we open the room screen
  roomStatusText.textContent = `🔗 Connecting to room: ${code}...`;
  roomStatus.classList.remove('hidden');
  
  // Initialize networking (async — checks DB for existing room)
  try {
    const result = await Net.init(code);
    isHost = result.isHost;
    isMultiplayerMode = true;
    
    // Show status based on host status
    roomStatusText.textContent = isHost ? 
      `🏠 Hosting room: ${code} — Share this code with friends!` : 
      `🔗 Joined room: ${code}`;
  } catch (e) {
    roomStatusText.textContent = `❌ Connection failed: ${e.message}`;
    return;
  }
  
  // After a short delay, go to dino selection
  setTimeout(() => {
    roomScreen.classList.remove('active');
    selectScreen.classList.add('active');
  }, 2000);
});

backFromRoomBtn.addEventListener('click', () => {
  // Disconnect from multiplayer and reset state
  if (isMultiplayerMode) {
    Net.disconnect();
  }
  isMultiplayerMode = false;
  isHost = false;
  currentRoomCode = null;
  roomStatus.classList.add('hidden');
  roomCodeInput.value = '';
  
  roomScreen.classList.remove('active');
  landing.classList.add('active');
  AudioSys.menuMusicOn();
});

backBtn.addEventListener('click', () => {
  // Disconnect from multiplayer if we were in it
  if (isMultiplayerMode) {
    Net.disconnect();
  }
  isMultiplayerMode = false;
  isHost = false;
  currentRoomCode = null;
  
  selectScreen.classList.remove('active');
  landing.classList.add('active');
  AudioSys.menuMusicOn(); // back to menu → menu tune resumes
});
restartBtn.addEventListener('click', startGame);
menuBtn.addEventListener('click', () => {
  // Leaving the map → pause index pulls. Keep the room registered (do NOT
  // clear isMultiplayerMode/currentRoomCode) so re-entering the map from the
  // select screen resumes the network via Net.enterGame().
  if (isMultiplayerMode) {
    Net.leaveGame();
  }

  gameOverEl.classList.add('hidden');
  gameScreen.classList.remove('active');
  selectScreen.classList.add('active');
  AudioSys.menuMusicOn();
});

// ---- Build dino selection cards with live pixel previews ----
function buildSelectScreen() {
  dinoGrid.innerHTML = '';
  for (const d of PLAYABLE_DINOS) {
    const card = document.createElement('div');
    card.className = 'dino-card';
    card.dataset.id = d.id;

    const cv = document.createElement('canvas');
    cv.width = 48;
    cv.height = 48;
    drawDinoPreview(cv.getContext('2d'), d);

    const name = document.createElement('div');
    name.className = 'dino-name';
    name.textContent = d.name;

    const desc = document.createElement('div');
    desc.className = 'dino-desc';
    desc.textContent = d.desc;

    card.appendChild(cv);
    card.appendChild(name);
    card.appendChild(desc);
    card.addEventListener('click', () => {
      AudioSys.sfxSelect();
      selectedDino = d;
      window.selectedDinoId = d.id;
      startGame();
    });
    dinoGrid.appendChild(card);
  }
}

// Draw a static preview of a playable dino on its own small canvas.
// Temporarily swaps in the preview dino so drawDino renders its shape.
function drawDinoPreview(pctx, d) {
  pctx.imageSmoothingEnabled = false;
  pctx.clearRect(0, 0, 48, 48);

  const prevSelected = selectedDino;
  const prevBctx = bctx;
  selectedDino = d;
  // Point the shared buffer context at this card's canvas via a temp swap:
  // simplest approach — render into the offscreen buffer then copy scaled.
  buf.width = 48;
  buf.height = 48;
  const savedBob = dino.bob, savedMove = dino.moving, savedFace = dino.faceX;
  dino.bob = 0; dino.moving = false; dino.faceX = 1;
  drawDino(24, 26);
  dino.bob = savedBob; dino.moving = savedMove; dino.faceX = savedFace;
  selectedDino = prevSelected;

  pctx.drawImage(buf, 0, 0, 48, 48, 0, 0, 48, 48);
}

buildSelectScreen();

// ---- Mute button ----
const muteBtn = document.getElementById('muteBtn');
muteBtn.addEventListener('click', () => {
  const isMuted = AudioSys.toggleMute();
  muteBtn.textContent = isMuted ? '🔇' : '🔊';
});

// ---- Menu back button (next to mute) ----
const menuBackBtn = document.getElementById('menuBackBtn');
menuBackBtn.addEventListener('click', () => {
  // If in game, go to select screen; if on select screen, go to landing
  if (gameScreen.classList.contains('active')) {
    // Leaving the map → pause index pulls. Keep the room registered (do NOT
    // clear isMultiplayerMode/currentRoomCode) so re-entering the map from the
    // select screen resumes the network via Net.enterGame().
    if (isMultiplayerMode) {
      Net.leaveGame();
    }
    running = false;
    gameOverEl.classList.add('hidden');
    gameScreen.classList.remove('active');
    selectScreen.classList.add('active');
    AudioSys.menuMusicOn();
  } else if (selectScreen.classList.contains('active')) {
    // Leaving the select screen → stop multiplayer so the poll timer ceases
    if (isMultiplayerMode) {
      Net.disconnect();
    }
    isMultiplayerMode = false;
    isHost = false;
    currentRoomCode = null;
    selectScreen.classList.remove('active');
    landing.classList.add('active');
    AudioSys.menuMusicOn();
  }
});

function startGame() {
  landing.classList.remove('active');
  gameScreen.classList.add('active');
  gameOverEl.classList.add('hidden');

  initNpcTimeBase(); // align NPC deterministic time to tick boundary
  generateWorld();
  // Spawn dino on a non-water tile near center
  dino.x = WORLD_W * TILE / 2;
  dino.y = WORLD_H * TILE / 2;
  for (let i = 0; i < 100; i++) {
    const tx = Math.floor(dino.x / TILE), ty = Math.floor(dino.y / TILE);
    if (world[ty] && world[ty][tx] !== 4) break;
    dino.x += TILE;
  }
  score = 0;
  elapsed = 0;
  hunger = 100;
  thirst = 100;
  foodTimer = 0;
  drinkSoundTimer = 0;
  // Apply chosen dino's speed
  dino.speed = selectedDino.speed;
  selectScreen.classList.remove('active');
  menuMusicStarted = true; // game music takes over from menu music
  AudioSys.musicOn(); // start the cute background tune
  // Only now do we start pulling the index / handshaking — the player has
  // picked their dino and entered the map. Dormant on the room/select screens.
  if (isMultiplayerMode) {
    Net.enterGame();
  }
  running = true;
  lastTime = performance.now();
  requestAnimationFrame(loop);
}

// ---- Helpers ----
function tileAt(px, py) {
  const tx = Math.floor(px / TILE), ty = Math.floor(py / TILE);
  if (tx < 0 || ty < 0 || tx >= WORLD_W || ty >= WORLD_H) return 4; // out of bounds = water edge
  return world[ty][tx];
}

function isWaterAdjacent(px, py) {
  const r = 10;
  return tileAt(px - r, py) === 4 || tileAt(px + r, py) === 4 ||
         tileAt(px, py - r) === 4 || tileAt(px, py + r) === 4;
}

function burst(x, y, color, count = 10) {
  for (let i = 0; i < count; i++) {
    const a = Math.random() * Math.PI * 2;
    const s = 20 + Math.random() * 40;
    particles.push({
      x, y,
      vx: Math.cos(a) * s,
      vy: Math.sin(a) * s,
      life: 0.4 + Math.random() * 0.3,
      maxLife: 0.7,
      color,
    });
  }
}

// ---- Main loop ----
function loop(now) {
  if (!running) return;
  const dt = Math.min((now - lastTime) / 1000, 0.05);
  lastTime = now;
  elapsed += dt;

  update(dt);
  draw();
  requestAnimationFrame(loop);
}

function update(dt) {
  // Movement
  let dx = 0, dy = 0;
  if (keys['arrowleft'] || keys['a']) dx -= 1;
  if (keys['arrowright'] || keys['d']) dx += 1;
  if (keys['arrowup'] || keys['w']) dy -= 1;
  if (keys['arrowdown'] || keys['s']) dy += 1;

  dino.moving = !!(dx || dy);
  if (dino.moving) {
    const len = Math.hypot(dx, dy);
    // Water slows you down
    const inWater = tileAt(dino.x, dino.y) === 4;
    const spd = dino.speed * (inWater ? 0.45 : 1);
    dino.x += (dx / len) * spd * dt;
    dino.y += (dy / len) * spd * dt;
    // Flip sprite to face horizontal movement direction
    if (dx !== 0) dino.faceX = dx > 0 ? 1 : -1;

    // Waddle footsteps — one tap per leg cycle, wetter splashes in water
    const prevStep = Math.floor(dino.bob * 2 / Math.PI);
    dino.bob += dt * 10;
    const newStep = Math.floor(dino.bob * 2 / Math.PI);
    if (newStep !== prevStep) {
      AudioSys.sfxStep(inWater);
      // Big splash when first wading into water while moving
      if (inWater && !dino.wasInWater) AudioSys.sfxSplash(true);
    }
    dino.wasInWater = inWater;
  } else {
    dino.bob *= 0.9;
    dino.wasInWater = false;
  }

  // World bounds
  dino.x = Math.max(8, Math.min(WORLD_W * TILE - 8, dino.x));
  dino.y = Math.max(8, Math.min(WORLD_H * TILE - 8, dino.y));

  // Broadcast position + facing + dino type + stats to other players in multiplayer mode
  if (isMultiplayerMode && Net.isConnected()) {
    Net.broadcastState(dino.x, dino.y, dino.faceX, selectedDino.id, hunger, thirst);
  }

  // Hunger & thirst drain (gentle, so exploration is the focus)
  hunger -= (0.8 + elapsed * 0.005) * dt;
  thirst -= (1.1 + elapsed * 0.005) * dt;

  // Drinking: stand next to water
  drinkSoundTimer -= dt;
  if (isWaterAdjacent(dino.x, dino.y) && thirst < 100) {
    thirst = Math.min(100, thirst + 22 * dt);
    if (Math.random() < dt * 6) {
      ripples.push({ x: dino.x + (Math.random() - 0.5) * 10, y: dino.y + 6, r: 2, life: 0.8 });
    }
    // Play the drink sound at most once per second so it doesn't
    // drown out the splash/step sounds while wading
    if (drinkSoundTimer <= 0) {
      AudioSys.sfxDrink();
      drinkSoundTimer = 1;
    }
  }

  hunger = Math.max(0, Math.min(100, hunger));
  thirst = Math.max(0, Math.min(100, thirst));
  if (hunger <= 0 || thirst <= 0) { endGame(); return; }

  // Respawn food over time (keeps the world well stocked)
  foodTimer -= dt;
  if (foodTimer <= 0 && foods.length < 300) {
    // Spawn a small batch each tick so regrowth feels natural
    const batch = foods.length < 150 ? 5 : 2;
    for (let i = 0; i < batch && foods.length < 300; i++) spawnFood();
    foodTimer = 0.8 + Math.random() * 1.2;
  }

  // Eat food
  for (let i = foods.length - 1; i >= 0; i--) {
    const f = foods[i];
    f.wobble += dt * 3;
    const dist = Math.hypot(f.x - dino.x, f.y - dino.y);
    if (dist < 9) {
      foods.splice(i, 1);
      score += f.points;
      hunger = Math.min(100, hunger + f.hunger);
      burst(f.x, f.y, '#4ade80', 8);
      AudioSys.sfxEat();
    }
  }

  // NPC dinos wander near their home biome area — fully deterministic across clients.
  // Position is a CLOSED-FORM function of (worldSeed, npcIndex, absoluteTime).
  // Zero accumulation, zero dt dependency → identical on every client at any moment.
  const t = Date.now() / 1000; // seconds since Unix epoch (UTC-synchronized)
  for (let i = 0; i < npcs.length; i++) {
    const n = npcs[i];
    const npcSeed = (worldSeed ^ (i * 2654435761)) | 0;
    const phase = ((npcSeed & 0xFFFF) / 65535) * Math.PI * 2;

    // Multi-frequency sinusoidal wander — smooth, organic, fully deterministic
    const wx = Math.sin(t * 0.13 + phase) * 60
             + Math.sin(t * 0.31 + phase * 2.7) * 30
             + Math.sin(t * 0.07 + phase * 0.5) * 20;
    const wy = Math.cos(t * 0.11 + phase * 1.3) * 60
             + Math.cos(t * 0.29 + phase * 3.1) * 30
             + Math.cos(t * 0.05 + phase * 0.8) * 20;

    // Direct position assignment (no lerp, no accumulation)
    n.x = n.homeX + wx;
    n.y = n.homeY + wy;

    // Derive facing direction from velocity (finite difference of position)
    const dx = Math.cos(t * 0.13 + phase) * 0.13 * 60 + Math.cos(t * 0.31 + phase * 2.7) * 0.31 * 30;
    const dy = -Math.sin(t * 0.11 + phase * 1.3) * 0.11 * 60 - Math.sin(t * 0.29 + phase * 3.1) * 0.29 * 30;
    n.dir = Math.atan2(dy, dx);

    // Movement toggle: deterministic pause/resume based on time
    n.moving = Math.sin(t * 0.4 + phase * 1.7) > -0.5;

    // Bob animation tied to absolute time
    n.bob = t * 8 + phase;
  }

  // Particles & ripples
  for (let i = particles.length - 1; i >= 0; i--) {
    const p = particles[i];
    p.life -= dt;
    if (p.life <= 0) { particles.splice(i, 1); continue; }
    p.x += p.vx * dt;
    p.y += p.vy * dt;
  }
  for (let i = ripples.length - 1; i >= 0; i--) {
    const r = ripples[i];
    r.life -= dt;
    r.r += 14 * dt;
    if (r.life <= 0) ripples.splice(i, 1);
  }

  // Camera follows dino
  camX = dino.x - viewW / 2;
  camY = dino.y - viewH / 2;
  camX = Math.max(0, Math.min(WORLD_W * TILE - viewW, camX));
  camY = Math.max(0, Math.min(WORLD_H * TILE - viewH, camY));

  // HUD
  scoreVal.textContent = score;
  timeVal.textContent = Math.floor(elapsed) + 's';
  hungerFill.style.width = hunger + '%';
  thirstFill.style.width = thirst + '%';
  hungerFill.style.background = hunger < 25
    ? 'linear-gradient(90deg,#ef4444,#f97316)'
    : 'linear-gradient(90deg,#f97316,#4ade80)';
  thirstFill.style.background = thirst < 25
    ? 'linear-gradient(90deg,#ef4444,#f87171)'
    : 'linear-gradient(90deg,#0ea5e9,#38bdf8)';
}

// ---- Drawing ----
function draw() {
  buf.width = viewW;
  buf.height = viewH;

  const startTX = Math.floor(camX / TILE);
  const startTY = Math.floor(camY / TILE);
  const endTX = Math.ceil((camX + viewW) / TILE);
  const endTY = Math.ceil((camY + viewH) / TILE);

  // Terrain tiles
  for (let ty = startTY; ty <= endTY; ty++) {
    for (let tx = startTX; tx <= endTX; tx++) {
      if (tx < 0 || ty < 0 || tx >= WORLD_W || ty >= WORLD_H) continue;
      const b = world[ty][tx];
      const variant = Math.floor(hash2(tx * 5.3, ty * 7.7) * 3);
      bctx.fillStyle = BIOME_COLORS[b][variant];
      const sx = Math.floor(tx * TILE - camX);
      const sy = Math.floor(ty * TILE - camY);
      bctx.fillRect(sx, sy, TILE, TILE);

      // Water shimmer
      if (b === 4) {
        const shimmer = Math.sin(elapsed * 2 + tx * 1.3 + ty * 0.9);
        if (shimmer > 0.6) {
          bctx.fillStyle = 'rgba(255,255,255,0.15)';
          bctx.fillRect(sx + 4, sy + 6, 6, 2);
        }
      }
      // Snow sparkle
      if (b === 3 && hash2(tx * 11.1, ty * 13.3) > 0.93) {
        bctx.fillStyle = 'rgba(255,255,255,0.8)';
        bctx.fillRect(sx + 8, sy + 8, 2, 2);
      }
    }
  }

  // Decorations (sorted by y for depth)
  const visibleDecos = decorations.filter(d =>
    d.x > camX - 20 && d.x < camX + viewW + 20 &&
    d.y > camY - 20 && d.y < camY + viewH + 20
  );
  visibleDecos.sort((a, b) => a.y - b.y);

  for (const d of visibleDecos) {
    const sx = Math.floor(d.x - camX);
    const sy = Math.floor(d.y - camY);
    drawDecoration(d.type, sx, sy);
  }

  // Ripples
  for (const r of ripples) {
    bctx.strokeStyle = `rgba(255,255,255,${Math.max(0, r.life)})`;
    bctx.lineWidth = 1;
    bctx.strokeRect(Math.floor(r.x - camX - r.r), Math.floor(r.y - camY - r.r / 2), Math.floor(r.r * 2), Math.floor(r.r));
  }

  // Food
  bctx.textAlign = 'center';
  bctx.textBaseline = 'middle';
  for (const f of foods) {
    if (f.x < camX - 10 || f.x > camX + viewW + 10 || f.y < camY - 10 || f.y > camY + viewH + 10) continue;
    const wob = Math.sin(f.wobble) * 1.5;
    bctx.font = '10px serif';
    bctx.fillText(f.emoji, Math.floor(f.x - camX), Math.floor(f.y - camY + wob));
  }

  // NPC dinos (drawn with depth sorting alongside decorations would be ideal,
  // but simple pass after terrain is fine for this scale)
  for (const n of npcs) {
    if (n.x < camX - 20 || n.x > camX + viewW + 20 || n.y < camY - 20 || n.y > camY + viewH + 20) continue;
    drawNpc(n, Math.floor(n.x - camX), Math.floor(n.y - camY));
  }

  // Player dino — T-Rex seen from behind
  drawDino(Math.floor(dino.x - camX), Math.floor(dino.y - camY));

  // Remote players (multiplayer) — use their actual dino type + facing
  if (isMultiplayerMode && Net.isConnected()) {
    const remotePlayers = Net.getRemotePlayers();
    for (const player of remotePlayers) {
      // Look up the dino definition by id, fall back to first playable
      const dinoDef = PLAYABLE_DINOS.find(d => d.id === player.dinoId) || PLAYABLE_DINOS[0];
      // Animate bob when moving — use elapsed time for smooth cycling
      const isMoving = player.moving || false;
      const animBob = isMoving ? elapsed * 10 : 0;
      const remoteDino = {
        x: player.x,
        y: player.y,
        speed: dinoDef.speed || 55,
        moving: isMoving,
        bob: animBob,
        faceX: player.faceX || 1,
        shape: dinoDef.shape,
        body: dinoDef.body,
        light: dinoDef.light,
        dark: dinoDef.dark,
        shade: dinoDef.shade,
        belly: dinoDef.belly,
        bellyLine: dinoDef.bellyLine,
        spike: dinoDef.spike,
        spikeTip: dinoDef.spikeTip,
        cheek: dinoDef.cheek
      };
      drawDino(Math.floor(player.x - camX), Math.floor(player.y - camY), remoteDino);

      // Mini hunger + thirst bars above remote player's head
      const barX = Math.floor(player.x - camX) - 6;
      const barY = Math.floor(player.y - camY) - 18;
      const barW = 12;
      const hungerPct = (player.hunger !== undefined ? player.hunger : 100) / 100;
      const thirstPct = (player.thirst !== undefined ? player.thirst : 100) / 100;

      // Hunger bar (top) — orange/green gradient based on level
      bctx.fillStyle = 'rgba(0,0,0,0.5)';
      bctx.fillRect(barX, barY, barW, 2);
      bctx.fillStyle = hungerPct > 0.3 ? '#4ade80' : hungerPct > 0.15 ? '#f97316' : '#ef4444';
      bctx.fillRect(barX, barY, Math.round(barW * hungerPct), 2);

      // Thirst bar (bottom) — blue/cyan gradient based on level
      bctx.fillStyle = 'rgba(0,0,0,0.5)';
      bctx.fillRect(barX, barY + 3, barW, 2);
      bctx.fillStyle = thirstPct > 0.3 ? '#38bdf8' : thirstPct > 0.15 ? '#f97316' : '#ef4444';
      bctx.fillRect(barX, barY + 3, Math.round(barW * thirstPct), 2);

      // Off-screen indicator arrow when remote player is outside camera view
      const screenX = player.x - camX;
      const screenY = player.y - camY;
      const margin = 20; // pixels from edge before showing arrow
      if (screenX < -margin || screenX > viewW + margin || screenY < -margin || screenY > viewH + margin) {
        // Clamp position to screen edges
        const arrowX = Math.max(margin, Math.min(viewW - margin, screenX));
        const arrowY = Math.max(margin, Math.min(viewH - margin, screenY));

        // Direction from center of screen toward the player
        const cx = viewW / 2;
        const cy = viewH / 2;
        const dx = screenX - cx;
        const dy = screenY - cy;
        const angle = Math.atan2(dy, dx);

        // Draw a small triangle arrow colored to match the dino's body
        bctx.save();
        bctx.translate(arrowX, arrowY);
        bctx.rotate(angle);
        bctx.fillStyle = dinoDef.body;
        bctx.beginPath();
        bctx.moveTo(6, 0);   // tip
        bctx.lineTo(-4, -4); // top-left
        bctx.lineTo(-4, 4);  // bottom-left
        bctx.closePath();
        bctx.fill();
        // Dark outline for visibility
        bctx.strokeStyle = dinoDef.dark || '#000';
        bctx.lineWidth = 1;
        bctx.stroke();
        bctx.restore();
      }
    }
  }

  // Particles
  for (const p of particles) {
    bctx.globalAlpha = Math.max(0, p.life / p.maxLife);
    bctx.fillStyle = p.color;
    bctx.fillRect(Math.floor(p.x - camX), Math.floor(p.y - camY), 2, 2);
  }
  bctx.globalAlpha = 1;

  // Scale buffer up to canvas with nearest-neighbor
  ctx.imageSmoothingEnabled = false;
  ctx.drawImage(buf, 0, 0, viewW, viewH, 0, 0, canvas.width, canvas.height);
}

function drawDecoration(type, sx, sy) {
  switch (type) {
    case 'tree':
      bctx.fillStyle = '#5b3a1e';
      bctx.fillRect(sx - 1, sy - 2, 3, 6);
      bctx.fillStyle = '#1e4620';
      bctx.fillRect(sx - 5, sy - 10, 11, 9);
      bctx.fillStyle = '#2c5e2e';
      bctx.fillRect(sx - 4, sy - 12, 9, 4);
      break;
    case 'snowtree':
      bctx.fillStyle = '#5b3a1e';
      bctx.fillRect(sx - 1, sy - 2, 3, 6);
      bctx.fillStyle = '#2c5e2e';
      bctx.fillRect(sx - 5, sy - 10, 11, 9);
      bctx.fillStyle = '#ffffff';
      bctx.fillRect(sx - 5, sy - 12, 11, 3);
      bctx.fillRect(sx - 3, sy - 14, 7, 3);
      break;
    case 'cactus':
      bctx.fillStyle = '#3d8b3d';
      bctx.fillRect(sx - 1, sy - 8, 3, 10);
      bctx.fillRect(sx - 4, sy - 6, 3, 2);
      bctx.fillRect(sx + 2, sy - 4, 3, 2);
      bctx.fillRect(sx - 4, sy - 8, 2, 3);
      bctx.fillRect(sx + 3, sy - 7, 2, 4);
      break;
    case 'rock':
      bctx.fillStyle = '#6b7280';
      bctx.fillRect(sx - 3, sy - 2, 7, 4);
      bctx.fillStyle = '#9ca3af';
      bctx.fillRect(sx - 2, sy - 3, 4, 2);
      break;
    case 'flower':
      bctx.fillStyle = ['#f472b6', '#facc15', '#a78bfa'][Math.floor(hash2(sx, sy) * 3)];
      bctx.fillRect(sx - 1, sy - 1, 3, 3);
      bctx.fillStyle = '#166534';
      bctx.fillRect(sx, sy + 2, 1, 3);
      break;
    case 'swumptree':
      // Gnarly dark tree with hanging moss
      bctx.fillStyle = '#3f2d1d';
      bctx.fillRect(sx - 1, sy - 3, 3, 7);
      bctx.fillStyle = '#1a3a2a';
      bctx.fillRect(sx - 6, sy - 11, 13, 9);
      bctx.fillStyle = '#2d5a3f';
      bctx.fillRect(sx - 4, sy - 13, 9, 4);
      bctx.fillStyle = '#4ade80';
      bctx.fillRect(sx - 5, sy - 3, 1, 3);
      bctx.fillRect(sx + 5, sy - 2, 1, 3);
      break;
    case 'lilypad':
      bctx.fillStyle = '#16a34a';
      bctx.fillRect(sx - 3, sy - 2, 6, 4);
      bctx.fillStyle = '#22c55e';
      bctx.fillRect(sx - 2, sy - 1, 4, 2);
      if (hash2(sx * 2.1, sy * 3.3) > 0.6) {
        bctx.fillStyle = '#f9a8d4';
        bctx.fillRect(sx, sy - 2, 2, 2);
      }
      break;
    case 'boulder':
      bctx.fillStyle = '#4b5563';
      bctx.fillRect(sx - 4, sy - 3, 9, 6);
      bctx.fillStyle = '#6b7280';
      bctx.fillRect(sx - 3, sy - 5, 6, 3);
      bctx.fillStyle = '#9ca3af';
      bctx.fillRect(sx - 2, sy - 4, 3, 2);
      break;
    case 'pine':
      bctx.fillStyle = '#5b3a1e';
      bctx.fillRect(sx - 1, sy, 2, 4);
      bctx.fillStyle = '#14532d';
      bctx.fillRect(sx - 4, sy - 4, 9, 4);
      bctx.fillRect(sx - 3, sy - 8, 7, 4);
      bctx.fillRect(sx - 2, sy - 11, 5, 3);
      break;
    case 'palm':
      bctx.fillStyle = '#92613a';
      bctx.fillRect(sx - 1, sy - 6, 2, 10);
      bctx.fillStyle = '#16a34a';
      bctx.fillRect(sx - 6, sy - 9, 5, 2);
      bctx.fillRect(sx + 2, sy - 9, 5, 2);
      bctx.fillRect(sx - 4, sy - 11, 9, 2);
      bctx.fillStyle = '#fbbf24';
      bctx.fillRect(sx - 1, sy - 7, 2, 2);
      break;
  }
}

// Shared cute face (eye + snout + smile + cheek) used by most shapes.
// Drawn at the front (right) side; caller has already applied mirroring.
function drawCuteFace(p, fx, fy) {
  // Big shiny eye
  bctx.fillStyle = '#1a1a1a';
  bctx.fillRect(fx, fy, 3, 3);
  bctx.fillStyle = '#ffffff';
  bctx.fillRect(fx + 1, fy, 1, 1);   // highlight
  bctx.fillRect(fx, fy + 2, 1, 1);    // secondary glint

  // Snout sticking out with the mouth ON it
  bctx.fillStyle = p.light;
  bctx.fillRect(fx + 3, fy + 1, 3, 4);
  bctx.clearRect(fx + 5, fy + 1, 1, 1); // round the tip
  bctx.clearRect(fx + 5, fy + 4, 1, 1);
  // Nostril
  bctx.fillStyle = p.shade;
  bctx.fillRect(fx + 4, fy + 2, 1, 1);
  // Smile on the snout
  bctx.fillStyle = '#3f6b3c';
  bctx.fillRect(fx + 3, fy + 4, 3, 1);
  bctx.fillRect(fx + 2, fy + 3, 1, 1); // corner curving up

  // Rosy cheek
  bctx.fillStyle = p.cheek;
  bctx.fillRect(fx - 1, fy + 4, 2, 1);
}

// Player dino — dispatched by body shape. All shapes are cute, side-view,
// face right, and get mirrored when walking left.
function drawDino(sx, sy, customDino = null) {
  const d = customDino || dino;
  if (d.faceX === undefined) d.faceX = 1;
  const p = customDino ? customDino : selectedDino;

  const bob = Math.sin(d.bob) * 1;
  const y = sy + bob;
  const f = d.faceX;
  const sway = d.moving ? Math.round(Math.sin(d.bob) * 1) : 0;
  const legOff = d.moving ? (Math.floor(d.bob * 2) % 2) : 0;

  bctx.save();
  bctx.translate(sx, y);
  bctx.scale(f, 1); // mirror sprite when facing left

  // Ground shadow (all shapes)
  bctx.fillStyle = 'rgba(0,0,0,0.22)';
  bctx.fillRect(-6, 8, 12, 2);

  switch (p.shape) {

    case 'chubby': {
      // ---- SOURY: the original chubby buddy (unchanged) ----
      // Back spikes
      bctx.fillStyle = p.spike;
      bctx.fillRect(-6, -8, 2, 3);
      bctx.fillRect(-3, -10, 3, 5);
      bctx.fillRect(1, -9, 2, 4);
      bctx.fillStyle = p.spikeTip;
      bctx.fillRect(-6, -8, 2, 1);
      bctx.fillRect(-3, -10, 3, 1);
      bctx.fillRect(1, -9, 2, 1);
      // Tail nub
      bctx.fillStyle = p.light;
      bctx.fillRect(-9, 1 + sway, 3, 3);
      bctx.fillRect(-11, 2 + sway, 2, 2);
      // Legs + toes
      bctx.fillStyle = p.dark;
      bctx.fillRect(-5, 5 + legOff, 3, 3 - legOff);
      bctx.fillRect(2, 5 + (1 - legOff), 3, 3 - (1 - legOff));
      bctx.fillStyle = p.belly;
      bctx.fillRect(-5, 7, 1, 1);
      bctx.fillRect(-3, 7, 1, 1);
      bctx.fillRect(2, 7, 1, 1);
      bctx.fillRect(4, 7, 1, 1);
      // Round chubby body
      bctx.fillStyle = p.body;
      bctx.fillRect(-7, -6, 15, 12);
      bctx.clearRect(-7, -6, 1, 1);
      bctx.clearRect(7, -6, 1, 1);
      bctx.clearRect(-7, 5, 1, 1);
      bctx.clearRect(7, 5, 1, 1);
      bctx.fillRect(-8, -4, 1, 8);
      bctx.fillRect(8, -4, 1, 8);
      bctx.fillStyle = p.light;
      bctx.fillRect(-5, -6, 11, 2);
      // Low belly
      bctx.fillStyle = p.belly;
      bctx.fillRect(-4, 5, 9, 2);
      bctx.clearRect(-4, 5, 1, 1);
      bctx.clearRect(4, 5, 1, 1);
      bctx.fillStyle = p.bellyLine;
      bctx.fillRect(-3, 6, 7, 1);
      drawCuteFace(p, 4, -5);
      break;
    }

    case 'raptor': {
      // ---- Raptorix: sleek body, long neck, feather crest, long tail ----
      // Feather crest on head
      bctx.fillStyle = p.spikeTip;
      bctx.fillRect(3, -11, 3, 2);
      bctx.fillRect(2, -10, 2, 1);
      // Long thin tail with feather tip
      bctx.fillStyle = p.body;
      bctx.fillRect(-10, 0 + sway, 5, 2);
      bctx.fillRect(-13, 1 + sway, 3, 1);
      bctx.fillStyle = p.spikeTip;
      bctx.fillRect(-14, 0 + sway, 2, 2);
      // Slim legs
      bctx.fillStyle = p.dark;
      bctx.fillRect(-3, 4 + legOff, 2, 4 - legOff);
      bctx.fillRect(2, 4 + (1 - legOff), 2, 4 - (1 - legOff));
      // Sleek horizontal body
      bctx.fillStyle = p.body;
      bctx.fillRect(-6, -2, 10, 6);
      bctx.clearRect(-6, -2, 1, 1);
      bctx.clearRect(3, -2, 1, 1);
      // Belly stripe
      bctx.fillStyle = p.belly;
      bctx.fillRect(-4, 2, 7, 2);
      // Neck rising forward
      bctx.fillStyle = p.body;
      bctx.fillRect(3, -6, 3, 5);
      // Head
      bctx.fillStyle = p.light;
      bctx.fillRect(3, -9, 6, 4);
      bctx.clearRect(3, -9, 1, 1);
      drawCuteFace(p, 5, -8);
      break;
    }

    case 'trike': {
      // ---- Tricera-Bop: stocky body with frill + horns ----
      // Frill behind head
      bctx.fillStyle = p.spike;
      bctx.fillRect(2, -10, 6, 7);
      bctx.fillStyle = p.spikeTip;
      bctx.fillRect(3, -9, 4, 5);
      // Frill scallop dots
      bctx.fillStyle = p.shade;
      bctx.fillRect(3, -10, 1, 1);
      bctx.fillRect(5, -10, 1, 1);
      bctx.fillRect(7, -10, 1, 1);
      // Horns (bone colored)
      bctx.fillStyle = '#f5f0e0';
      bctx.fillRect(8, -9, 1, 2);
      bctx.fillRect(10, -7, 2, 1);
      // Stubby tail
      bctx.fillStyle = p.body;
      bctx.fillRect(-9, 1 + sway, 3, 3);
      // Short thick legs
      bctx.fillStyle = p.dark;
      bctx.fillRect(-5, 5 + legOff, 3, 3 - legOff);
      bctx.fillRect(2, 5 + (1 - legOff), 3, 3 - (1 - legOff));
      // Stocky round body
      bctx.fillStyle = p.body;
      bctx.fillRect(-7, -4, 12, 9);
      bctx.clearRect(-7, -4, 1, 1);
      bctx.clearRect(4, -4, 1, 1);
      bctx.fillStyle = p.light;
      bctx.fillRect(-5, -4, 9, 2);
      // Low belly
      bctx.fillStyle = p.belly;
      bctx.fillRect(-4, 3, 8, 2);
      bctx.fillStyle = p.bellyLine;
      bctx.fillRect(-3, 4, 6, 1);
      drawCuteFace(p, 5, -6);
      break;
    }

    case 'spino': {
      // ---- Finny: sail fin on the back ----
      // Sail fin
      bctx.fillStyle = p.spike;
      bctx.fillRect(-5, -12, 9, 7);
      bctx.clearRect(-5, -12, 1, 2);
      bctx.clearRect(3, -12, 1, 2);
      bctx.fillStyle = p.spikeTip;
      bctx.fillRect(-4, -11, 7, 5);
      // Sail spines
      bctx.fillStyle = p.shade;
      bctx.fillRect(-3, -12, 1, 7);
      bctx.fillRect(0, -12, 1, 7);
      bctx.fillRect(3, -12, 1, 7);
      // Tail
      bctx.fillStyle = p.body;
      bctx.fillRect(-10, 1 + sway, 4, 3);
      bctx.fillRect(-13, 2 + sway, 3, 2);
      // Legs
      bctx.fillStyle = p.dark;
      bctx.fillRect(-4, 5 + legOff, 3, 3 - legOff);
      bctx.fillRect(2, 5 + (1 - legOff), 3, 3 - (1 - legOff));
      // Body
      bctx.fillStyle = p.body;
      bctx.fillRect(-7, -5, 13, 10);
      bctx.clearRect(-7, -5, 1, 1);
      bctx.clearRect(5, -5, 1, 1);
      // Belly
      bctx.fillStyle = p.belly;
      bctx.fillRect(-4, 3, 9, 2);
      bctx.fillStyle = p.bellyLine;
      bctx.fillRect(-3, 4, 7, 1);
      drawCuteFace(p, 4, -4);
      break;
    }

    case 'crested': {
      // ---- Crestello: curly backward head crest ----
      // Curly crest tube sweeping back from the head
      bctx.fillStyle = p.spike;
      bctx.fillRect(1, -12, 2, 3);
      bctx.fillRect(-1, -13, 3, 2);
      bctx.fillRect(-3, -12, 2, 2);
      bctx.fillStyle = p.spikeTip;
      bctx.fillRect(-2, -13, 2, 1);
      // Small tail
      bctx.fillStyle = p.body;
      bctx.fillRect(-9, 1 + sway, 3, 3);
      // Legs
      bctx.fillStyle = p.dark;
      bctx.fillRect(-4, 5 + legOff, 3, 3 - legOff);
      bctx.fillRect(2, 5 + (1 - legOff), 3, 3 - (1 - legOff));
      // Round-ish body
      bctx.fillStyle = p.body;
      bctx.fillRect(-6, -5, 12, 10);
      bctx.clearRect(-6, -5, 1, 1);
      bctx.clearRect(5, -5, 1, 1);
      bctx.fillRect(-7, -3, 1, 6);
      bctx.fillRect(6, -3, 1, 6);
      bctx.fillStyle = p.light;
      bctx.fillRect(-4, -5, 9, 2);
      // Belly
      bctx.fillStyle = p.belly;
      bctx.fillRect(-4, 3, 9, 2);
      bctx.clearRect(-4, 3, 1, 1);
      bctx.clearRect(4, 3, 1, 1);
      bctx.fillStyle = p.bellyLine;
      bctx.fillRect(-3, 4, 7, 1);
      drawCuteFace(p, 4, -4);
      break;
    }

    case 'stego': {
      // ---- Platy: Stegosaurus — diamond back plates + spiked tail ----
      // Diamond plates along the back (orange, alternating heights)
      bctx.fillStyle = p.spike;
      bctx.fillRect(-6, -10, 3, 5);
      bctx.fillRect(-2, -12, 3, 7);
      bctx.fillRect(2, -10, 3, 5);
      bctx.fillStyle = p.spikeTip;
      bctx.fillRect(-6, -10, 3, 2);
      bctx.fillRect(-2, -12, 3, 2);
      bctx.fillRect(2, -10, 3, 2);
      // Plate outlines
      bctx.fillStyle = p.shade;
      bctx.fillRect(-5, -9, 1, 3);
      bctx.fillRect(-1, -11, 1, 5);
      bctx.fillRect(3, -9, 1, 3);
      // Tail with thagomer spikes
      bctx.fillStyle = p.body;
      bctx.fillRect(-10, 1 + sway, 4, 3);
      bctx.fillRect(-13, 2 + sway, 3, 2);
      bctx.fillStyle = '#f5f0e0';
      bctx.fillRect(-14, 0 + sway, 1, 2);
      bctx.fillRect(-12, 0 + sway, 1, 2);
      // Stubby legs
      bctx.fillStyle = p.dark;
      bctx.fillRect(-5, 5 + legOff, 3, 3 - legOff);
      bctx.fillRect(2, 5 + (1 - legOff), 3, 3 - (1 - legOff));
      // Round body
      bctx.fillStyle = p.body;
      bctx.fillRect(-7, -5, 13, 10);
      bctx.clearRect(-7, -5, 1, 1);
      bctx.clearRect(5, -5, 1, 1);
      bctx.fillRect(-8, -3, 1, 6);
      bctx.fillRect(6, -3, 1, 6);
      bctx.fillStyle = p.light;
      bctx.fillRect(-5, -5, 10, 2);
      // Low belly
      bctx.fillStyle = p.belly;
      bctx.fillRect(-4, 3, 9, 2);
      bctx.clearRect(-4, 3, 1, 1);
      bctx.clearRect(4, 3, 1, 1);
      bctx.fillStyle = p.bellyLine;
      bctx.fillRect(-3, 4, 7, 1);
      drawCuteFace(p, 4, -4);
      break;
    }

    case 'brachio': {
      // ---- Neeko: Brachiosaurus — tall wobbly neck held high ----
      // Long neck rising up and forward
      bctx.fillStyle = p.body;
      bctx.fillRect(3, -14, 4, 12);
      bctx.fillStyle = p.light;
      bctx.fillRect(3, -14, 2, 12);
      // Small head on top of the neck
      bctx.fillStyle = p.light;
      bctx.fillRect(2, -17, 7, 4);
      bctx.clearRect(2, -17, 1, 1);
      // Little nostril bump on top
      bctx.fillStyle = p.shade;
      bctx.fillRect(6, -18, 2, 1);
      // Long sweeping tail
      bctx.fillStyle = p.body;
      bctx.fillRect(-9, 0 + sway, 4, 3);
      bctx.fillRect(-12, 1 + sway, 3, 2);
      bctx.fillRect(-14, 2 + sway, 2, 1);
      // Chunky legs (front legs longer, like a real brachio)
      bctx.fillStyle = p.dark;
      bctx.fillRect(2, 4 + (1 - legOff), 3, 4 - (1 - legOff));
      bctx.fillRect(-5, 5 + legOff, 3, 3 - legOff);
      // Big barrel body
      bctx.fillStyle = p.body;
      bctx.fillRect(-7, -4, 13, 9);
      bctx.clearRect(-7, -4, 1, 1);
      bctx.clearRect(5, -4, 1, 1);
      bctx.fillRect(-8, -2, 1, 5);
      bctx.fillRect(6, -2, 1, 5);
      bctx.fillStyle = p.light;
      bctx.fillRect(-5, -4, 10, 2);
      // Belly
      bctx.fillStyle = p.belly;
      bctx.fillRect(-4, 3, 9, 2);
      bctx.fillStyle = p.bellyLine;
      bctx.fillRect(-3, 4, 7, 1);
      // Face on the head (eye + smile, no snout block — head is small)
      bctx.fillStyle = '#1a1a1a';
      bctx.fillRect(6, -16, 2, 2);
      bctx.fillStyle = '#ffffff';
      bctx.fillRect(7, -16, 1, 1);
      bctx.fillStyle = '#3f6b3c';
      bctx.fillRect(6, -14, 2, 1);
      bctx.fillStyle = p.cheek;
      bctx.fillRect(4, -14, 1, 1);
      break;
    }

    case 'dilo': {
      // ---- Frida: Dilophosaurus — twin head crests + flaring neck frill ----
      // Twin crests on the head
      bctx.fillStyle = p.spike;
      bctx.fillRect(4, -11, 2, 3);
      bctx.fillRect(7, -11, 2, 3);
      bctx.fillStyle = p.spikeTip;
      bctx.fillRect(4, -11, 2, 1);
      bctx.fillRect(7, -11, 2, 1);
      // Flaring frill behind the head
      bctx.fillStyle = p.spike;
      bctx.fillRect(1, -9, 3, 6);
      bctx.fillStyle = p.spikeTip;
      bctx.fillRect(1, -9, 2, 6);
      // Frill spots
      bctx.fillStyle = p.shade;
      bctx.fillRect(2, -8, 1, 1);
      bctx.fillRect(2, -5, 1, 1);
      // Tail
      bctx.fillStyle = p.body;
      bctx.fillRect(-9, 1 + sway, 3, 3);
      bctx.fillRect(-11, 2 + sway, 2, 2);
      // Slim legs
      bctx.fillStyle = p.dark;
      bctx.fillRect(-4, 5 + legOff, 3, 3 - legOff);
      bctx.fillRect(2, 5 + (1 - legOff), 3, 3 - (1 - legOff));
      // Body
      bctx.fillStyle = p.body;
      bctx.fillRect(-6, -5, 12, 10);
      bctx.clearRect(-6, -5, 1, 1);
      bctx.clearRect(5, -5, 1, 1);
      bctx.fillRect(-7, -3, 1, 6);
      bctx.fillRect(6, -3, 1, 6);
      bctx.fillStyle = p.light;
      bctx.fillRect(-4, -5, 9, 2);
      // Belly
      bctx.fillStyle = p.belly;
      bctx.fillRect(-4, 3, 9, 2);
      bctx.clearRect(-4, 3, 1, 1);
      bctx.clearRect(4, 3, 1, 1);
      bctx.fillStyle = p.bellyLine;
      bctx.fillRect(-3, 4, 7, 1);
      drawCuteFace(p, 4, -4);
      break;
    }

    case 'anky': {
      // ---- Clubby: armored plates + club tail ----
      // Armor studs along the back
      bctx.fillStyle = p.spike;
      for (let i = -6; i <= 3; i += 3) bctx.fillRect(i, -7, 2, 2);
      bctx.fillStyle = p.spikeTip;
      for (let i = -6; i <= 3; i += 3) bctx.fillRect(i, -7, 2, 1);
      // Club tail!
      bctx.fillStyle = p.body;
      bctx.fillRect(-10, 2 + sway, 4, 2);
      bctx.fillStyle = p.spike;
      bctx.fillRect(-13, 1 + sway, 3, 3);
      bctx.fillStyle = p.spikeTip;
      bctx.fillRect(-13, 1 + sway, 3, 1);
      // Short squat legs
      bctx.fillStyle = p.dark;
      bctx.fillRect(-4, 5 + legOff, 3, 3 - legOff);
      bctx.fillRect(2, 5 + (1 - legOff), 3, 3 - (1 - legOff));
      // Low wide armored body
      bctx.fillStyle = p.body;
      bctx.fillRect(-7, -4, 13, 9);
      bctx.clearRect(-7, -4, 1, 1);
      bctx.clearRect(5, -4, 1, 1);
      bctx.fillStyle = p.light;
      bctx.fillRect(-5, -4, 10, 2);
      // Belly
      bctx.fillStyle = p.belly;
      bctx.fillRect(-4, 3, 9, 2);
      bctx.fillStyle = p.bellyLine;
      bctx.fillRect(-3, 4, 7, 1);
      drawCuteFace(p, 4, -3);
      break;
    }
  }

  bctx.restore();
}

// NPC dinos — each species has its own distinct body shape
function drawNpc(n, sx, sy) {
  const bob = Math.sin(n.bob) * 1;
  const y = sy + bob;
  const c = n.type.color;
  const a = n.type.accent;
  const name = n.type.name;

  // Shadow
  bctx.fillStyle = 'rgba(0,0,0,0.2)';
  bctx.fillRect(sx - 4, sy + 4, 9, 2);

  // Head offset in travel direction
  const hx = Math.round(Math.cos(n.dir) * 4);
  const hy = Math.round(Math.sin(n.dir) * 3);
  // Leg animation
  const legOff = n.moving ? (Math.floor(n.bob * 2) % 2) : 0;

  switch (name) {
    case 'Triceratops': {
      // Wide bulky body + big frill and three horns
      bctx.fillStyle = c;
      bctx.fillRect(sx - 4, y - 2, 9, 6);           // wide body
      bctx.fillStyle = a;
      bctx.fillRect(sx - 5 + hx, y - 5 + hy, 11, 3); // frill (wide plate behind head)
      bctx.fillStyle = c;
      bctx.fillRect(sx - 2 + hx, y - 4 + hy, 5, 4);  // head
      bctx.fillStyle = '#e7e5e4';                     // horns (white/bone)
      bctx.fillRect(sx - 2 + hx, y - 6 + hy, 1, 2);
      bctx.fillRect(sx + 2 + hx, y - 6 + hy, 1, 2);
      bctx.fillRect(sx + hx, y - 3 + hy, 1, 1);       // nose horn
      bctx.fillStyle = a;                              // short thick tail
      bctx.fillRect(sx - 5, y, 2, 2);
      break;
    }
    case 'Ankylosaur': {
      // Low squat armored body with plate rows + club tail
      bctx.fillStyle = c;
      bctx.fillRect(sx - 5, y - 1, 10, 5);          // low wide body
      bctx.fillStyle = a;
      // Armor plate studs along the back
      for (let i = -4; i <= 4; i += 2) bctx.fillRect(sx + i, y - 2, 2, 2);
      bctx.fillRect(sx - 2 + hx, y - 3 + hy, 4, 3);  // small head
      bctx.fillStyle = c;
      bctx.fillRect(sx - 8, y + 1, 3, 1);            // long tail
      bctx.fillStyle = a;
      bctx.fillRect(sx - 10, y, 3, 3);               // club tail!
      break;
    }
    case 'Spinosaurus': {
      // Tall sail fin on the back + long croc-like snout
      bctx.fillStyle = c;
      bctx.fillRect(sx - 3, y - 1, 7, 5);            // body
      bctx.fillStyle = a;
      bctx.fillRect(sx - 3, y - 6, 7, 5);            // big sail fin
      bctx.fillStyle = c;
      bctx.fillRect(sx - 2, y - 5, 5, 3);            // sail highlight
      bctx.fillStyle = c;
      bctx.fillRect(sx - 2 + hx, y - 4 + hy, 6, 3);  // long snout head
      bctx.fillStyle = '#fef3c7';                    // sail spines
      bctx.fillRect(sx - 2, y - 7, 1, 2);
      bctx.fillRect(sx + 1, y - 7, 1, 2);
      bctx.fillRect(sx + 3, y - 7, 1, 2);
      bctx.fillStyle = a;                             // long tail
      bctx.fillRect(sx - 6, y + 1, 3, 2);
      break;
    }
    case 'Parasaurolophus': {
      // Slender body + long neck + backward-curving head crest
      bctx.fillStyle = c;
      bctx.fillRect(sx - 3, y, 7, 4);                // slim body
      bctx.fillRect(sx + hx - 1, y - 4 + hy, 2, 5);  // long neck reaching up-forward
      bctx.fillRect(sx - 2 + hx, y - 6 + hy, 4, 3);  // head
      bctx.fillStyle = a;
      bctx.fillRect(sx - 4 + hx, y - 8 + hy, 3, 2);  // backward crest tube!
      bctx.fillRect(sx - 6 + hx, y - 9 + hy, 2, 2);
      bctx.fillStyle = c;                             // tail
      bctx.fillRect(sx - 6, y + 1, 3, 2);
      break;
    }
    case 'Mountain Rex': {
      // Big bulky predator: massive body, huge head, powerful legs
      bctx.fillStyle = c;
      bctx.fillRect(sx - 4, y - 3, 9, 8);            // large body
      bctx.fillStyle = a;
      bctx.fillRect(sx - 3 + hx, y - 7 + hy, 7, 5);  // big heavy head
      bctx.fillStyle = '#fef2f2';                      // teeth glint
      bctx.fillRect(sx + 2 + hx, y - 3 + hy, 2, 1);
      bctx.fillStyle = a;                               // thick legs
      bctx.fillRect(sx - 4, y + 4 + legOff, 3, 3 - legOff);
      bctx.fillRect(sx + 2, y + 4 + (1 - legOff), 3, 3 - (1 - legOff));
      bctx.fillStyle = c;                               // heavy tail
      bctx.fillRect(sx - 7, y + 1, 3, 3);
      break;
    }
    default: {
      // Raptors (Raptor / Ice Raptor): sleek fast build, long tail, S-curve neck
      bctx.fillStyle = c;
      bctx.fillRect(sx - 3, y - 1, 6, 4);             // sleek body
      bctx.fillRect(sx - 1 + hx, y - 4 + hy, 4, 4);  // head forward
      bctx.fillStyle = a;
      bctx.fillRect(sx - 5, y + 1, 3, 1);             // long thin tail
      bctx.fillRect(sx - 7, y, 2, 1);
      bctx.fillStyle = '#fbbf24';                     // feather tuft on head
      bctx.fillRect(sx - 1 + hx, y - 5 + hy, 3, 1);
      break;
    }
  }

  // Eye (all species)
  bctx.fillStyle = '#0f172a';
  bctx.fillRect(sx + hx, y - 4 + hy, 1, 1);

  // Legs (except Mountain Rex which draws its own)
  if (name !== 'Mountain Rex') {
    bctx.fillStyle = a;
    bctx.fillRect(sx - 2, y + 3 + legOff, 2, 2 - legOff);
    bctx.fillRect(sx + 1, y + 3 + (1 - legOff), 2, 2 - (1 - legOff));
  }
}

function endGame() {
  running = false;
  // Game over → pause index pulls (room stays registered for re-entry)
  if (isMultiplayerMode) {
    Net.leaveGame();
  }
  AudioSys.musicOff();
  AudioSys.sfxGameOver();
  const cause = hunger <= 0 ? 'starved 🍖' : 'got too thirsty 💧';
  finalStats.innerHTML = `You survived <b>${Math.floor(elapsed)} seconds</b><br/>Final score: <b style="color:#4ade80">${score}</b><br/><span style="font-size:0.9rem">Cause of death: ${cause}</span>`;
  gameOverEl.classList.remove('hidden');
}