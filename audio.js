// ============ Dino Wilds — cute chiptune audio ============
// All sounds & music are generated with the Web Audio API (8-bit style),
// so there are no external files needed and everything stays free & clear.

const AudioSys = (() => {
  let ctx = null;
  let muted = false;
  let musicTimer = null;
  let musicGain = null;
  let sfxGain = null;

  function ensureCtx() {
    if (!ctx) {
      ctx = new (window.AudioContext || window.webkitAudioContext)();
      musicGain = ctx.createGain();
      musicGain.gain.value = 0.12; // gentle background level
      musicGain.connect(ctx.destination);
      sfxGain = ctx.createGain();
      sfxGain.gain.value = 0.25;
      sfxGain.connect(ctx.destination);
    }
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  }

  // ---- Simple synth helpers ----
  function playTone(freq, dur, type = 'square', gainNode = null, vol = 1, when = 0) {
    const c = ensureCtx();
    if (!gainNode) gainNode = sfxGain;
    const t = c.currentTime + when;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, t);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(g);
    g.connect(gainNode);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  function playSlide(from, to, dur, type = 'square', vol = 1) {
    const c = ensureCtx();
    const t = c.currentTime;
    const osc = c.createOscillator();
    const g = c.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(from, t);
    osc.frequency.exponentialRampToValueAtTime(to, t + dur);
    g.gain.setValueAtTime(vol, t);
    g.gain.exponentialRampToValueAtTime(0.001, t + dur);
    osc.connect(g);
    g.connect(sfxGain);
    osc.start(t);
    osc.stop(t + dur + 0.02);
  }

  // ---- Sound effects ----
  function sfxEat() {
    // Happy two-note "nom nom"
    playTone(660, 0.08, 'square', sfxGain, 0.9);
    playTone(880, 0.1, 'square', sfxGain, 0.9, 0.07);
  }

  function sfxDrink() {
    // Gentle bubbly sip — slower, lighter, higher pitched
    playSlide(520, 780, 0.22, 'sine', 0.45);
    playTone(900, 0.12, 'sine', sfxGain, 0.3, 0.18);
    playTone(1100, 0.1, 'triangle', sfxGain, 0.2, 0.32);
  }

  function sfxSelect() {
    // Cheerful UI blip
    playTone(523, 0.06, 'square', sfxGain, 0.8);
    playTone(784, 0.09, 'square', sfxGain, 0.8, 0.06);
  }

  // ---- Footsteps / waddle ----
  let stepFlip = false;
  function sfxStep(inWater) {
    stepFlip = !stepFlip;
    if (inWater) {
      // Wet plop-step with a little splash tail
      playSlide(stepFlip ? 180 : 160, 90, 0.09, 'sine', 0.7);
      playTone(stepFlip ? 900 : 820, 0.05, 'triangle', sfxGain, 0.35, 0.02);
    } else {
      // Soft alternating "tap-toe" waddle taps
      playTone(stepFlip ? 240 : 200, 0.05, 'triangle', sfxGain, 0.5);
      playTone(stepFlip ? 480 : 400, 0.03, 'square', sfxGain, 0.15, 0.01);
    }
  }

  // ---- Water splash ----
  function sfxSplash(big) {
    // Bubbly noise burst — quick descending sine slides + droplet ticks
    const base = big ? 140 : 200;
    playSlide(base, base * 0.4, big ? 0.25 : 0.15, 'sine', big ? 0.9 : 0.6);
    playTone(big ? 1200 : 1000, 0.04, 'triangle', sfxGain, 0.4, 0.03);
    playTone(big ? 1400 : 1150, 0.04, 'triangle', sfxGain, 0.3, 0.08);
    if (big) playTone(1600, 0.05, 'triangle', sfxGain, 0.25, 0.14);
  }

  function sfxGameOver() {
    // Sad descending wobble
    playSlide(440, 110, 0.8, 'sawtooth', 0.7);
    playTone(220, 0.3, 'triangle', sfxGain, 0.8, 0.5);
    playTone(165, 0.5, 'triangle', sfxGain, 0.8, 0.8);
  }

  // ---- Background music: a cute looping melody ----
  // Gentle pentatonic tune in C major, square lead + triangle bass.
  const MELODY = [
    // [note freq or 0 for rest, beats]
    [523, 1], [659, 1], [784, 1], [880, 1],
    [784, 1], [659, 1], [523, 2],
    [587, 1], [659, 1], [784, 1], [1047, 1],
    [880, 1], [784, 1], [659, 2],
    [523, 1], [659, 1], [784, 1], [880, 1],
    [1047, 1], [880, 1], [784, 1], [659, 1],
    [587, 1], [523, 1], [440, 1], [523, 1],
  ];
  const BASS = [
    [262, 2], [220, 2], [262, 2], [196, 2],
    [262, 2], [220, 2], [330, 2], [262, 2],
  ];

  let melodyIdx = 0;
  let bassIdx = 0;
  const BPM = 132;
  const beatLen = 60 / BPM;

  function scheduleBar() {
    if (muted || !ctx) return;
    // Lead melody note
    const [freq, beats] = MELODY[melodyIdx];
    if (freq > 0) playTone(freq, beats * beatLen * 0.9, 'square', musicGain, 0.5);
    melodyIdx = (melodyIdx + 1) % MELODY.length;

    // Bass every 2 beats
    if (melodyIdx % 2 === 0) {
      const [bfreq] = BASS[bassIdx % BASS.length];
      playTone(bfreq, beatLen * 1.8, 'triangle', musicGain, 0.6);
      bassIdx++;
    }
  }

  function startMusic() {
    ensureCtx();
    stopMusic();
    melodyIdx = 0;
    bassIdx = 0;
    musicTimer = setInterval(scheduleBar, beatLen * 1000);
  }

  function stopMusic() {
    if (musicTimer) {
      clearInterval(musicTimer);
      musicTimer = null;
    }
  }

  function toggleMute() {
    muted = !muted;
    if (muted) {
      stopMusic();
      stopMenuMusic();
    } else if (menuMusicWanted) {
      startMenuMusic();
    } else if (gameMusicWanted) {
      startMusic();
    }
    return muted;
  }

  // ---- Menu music: a calmer, slower tune for the main screen ----
  const MENU_MELODY = [
    [392, 2], [440, 1], [523, 1], [440, 2],
    [392, 1], [330, 1], [392, 2], [0, 2],
    [523, 2], [587, 1], [659, 1], [587, 2],
    [523, 1], [440, 1], [392, 2], [0, 2],
  ];
  const MENU_BASS = [
    [196, 2], [220, 2], [175, 2], [196, 2],
    [262, 2], [294, 2], [220, 2], [196, 2],
  ];
  const MENU_BPM = 96; // slower & gentler than the game tune
  let menuMelodyIdx = 0;
  let menuBassIdx = 0;
  let menuTimer = null;
  let menuMusicWanted = false;

  function scheduleMenuBar() {
    if (muted || !ctx) return;
    const beat = 60 / MENU_BPM;
    const [freq, beats] = MENU_MELODY[menuMelodyIdx];
    if (freq > 0) playTone(freq, beats * beat * 0.9, 'triangle', musicGain, 0.5);
    menuMelodyIdx = (menuMelodyIdx + 1) % MENU_MELODY.length;
    if (menuMelodyIdx % 2 === 0) {
      const [bfreq] = MENU_BASS[menuBassIdx % MENU_BASS.length];
      playTone(bfreq, beat * 1.8, 'sine', musicGain, 0.55);
      menuBassIdx++;
    }
  }

  function startMenuMusic() {
    ensureCtx();
    stopMenuMusic();
    menuMelodyIdx = 0;
    menuBassIdx = 0;
    menuTimer = setInterval(scheduleMenuBar, (60 / MENU_BPM) * 1000);
  }

  function stopMenuMusic() {
    if (menuTimer) {
      clearInterval(menuTimer);
      menuTimer = null;
    }
  }

  let gameMusicWanted = false;
  function musicOn() { gameMusicWanted = true; stopMenuMusic(); startMusic(); }
  function musicOff() { gameMusicWanted = false; stopMusic(); }
  function menuMusicOn() { menuMusicWanted = true; stopMusic(); startMenuMusic(); }
  function menuMusicOff() { menuMusicWanted = false; stopMenuMusic(); }

  return {
    sfxEat, sfxDrink, sfxSelect, sfxGameOver, sfxStep, sfxSplash,
    musicOn, musicOff, menuMusicOn, menuMusicOff, toggleMute,
    isMuted: () => muted,
  };
})();