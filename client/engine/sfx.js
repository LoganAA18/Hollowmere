// Sound effects. Recorded effects (made with ElevenLabs, 2026-12-20) live in client/sfx/<name>.mp3
// and load on the first click or key press; until one has loaded (or if it fails) a small
// synthesized stand-in made with Web Audio plays instead. HMSfx.play('hit') etc. Silent until the first click or key press (browsers require it),
// and when the player turns sound off (saved in localStorage 'hm.sound').
(function (root) {
  let ctx = null, master = null, noiseBuf = null;
  const store = typeof localStorage !== 'undefined' ? localStorage : null;
  let on = !store || store.getItem('hm.sound') !== 'off';
  const VOLUME = 0.22;

  // recorded files and how loud each plays (files are peak-normalized; these balance them by ear)
  const FILES = { hit: 0.55, crit: 0.6, hurt: 0.5, miss: 0.4, heal: 0.4, skill: 0.4, victory: 0.5, defeat: 0.5,
    levelup: 0.55, coin: 0.45, bite: 0.5, clink: 0.45 };
  const BASE = (typeof document !== 'undefined' && document.currentScript && document.currentScript.src)
    ? new URL('../sfx/', document.currentScript.src).href : 'sfx/';
  const buffers = {};
  function load() {
    if (typeof fetch === 'undefined') return;
    for (const name of Object.keys(FILES)) {
      fetch(BASE + name + '.mp3').then(r => r.ok ? r.arrayBuffer() : Promise.reject(r.status))
        .then(a => ctx.decodeAudioData(a)).then(b => { buffers[name] = b; }).catch(() => { /* the synth stand-in stays */ });
    }
  }
  function playFile(name) {
    const b = buffers[name]; if (!b) return false;
    const s = ctx.createBufferSource(), g = ctx.createGain();
    s.buffer = b; g.gain.value = FILES[name] / VOLUME; // master already scales by VOLUME
    s.connect(g); g.connect(master); s.start();
    return true;
  }

  function wake() {
    if (ctx || typeof AudioContext === 'undefined') return;
    ctx = new AudioContext();
    master = ctx.createGain(); master.gain.value = VOLUME; master.connect(ctx.destination);
    noiseBuf = ctx.createBuffer(1, ctx.sampleRate * 0.5, ctx.sampleRate);
    const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    load();
  }
  if (typeof addEventListener !== 'undefined') {
    const first = () => { wake(); if (ctx && ctx.state === 'suspended') ctx.resume(); };
    addEventListener('pointerdown', first, { capture: true });
    addEventListener('keydown', first, { capture: true });
  }

  // one note: type, start/end pitch, length, loudness, delay
  function tone(type, f0, f1, len, vol, at = 0) {
    const t = ctx.currentTime + at, o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(f0, t); if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(f1, t + len);
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(vol, t + 0.008); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    o.connect(g); g.connect(master); o.start(t); o.stop(t + len + 0.02);
  }
  // a burst of filtered noise: swishes, thuds, splashes
  function noise(len, vol, filter, freq, at = 0, q = 1) {
    const t = ctx.currentTime + at, s = ctx.createBufferSource(), f = ctx.createBiquadFilter(), g = ctx.createGain();
    s.buffer = noiseBuf; f.type = filter; f.frequency.value = freq; f.Q.value = q;
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + len);
    s.connect(f); f.connect(g); g.connect(master); s.start(t); s.stop(t + len + 0.02);
  }
  const notes = (type, list, step, len, vol) => list.forEach((f, i) => tone(type, f, f, len, vol, i * step));

  const SOUNDS = {
    hit: () => { noise(0.09, 0.5, 'lowpass', 1400); tone('triangle', 180, 70, 0.12, 0.5); },
    crit: () => { noise(0.12, 0.6, 'lowpass', 2600); tone('square', 520, 260, 0.1, 0.18); tone('triangle', 200, 60, 0.18, 0.6); },
    hurt: () => { tone('sine', 140, 50, 0.2, 0.7); noise(0.08, 0.3, 'lowpass', 600); },
    miss: () => noise(0.18, 0.35, 'bandpass', 2400, 0, 0.8),
    heal: () => notes('sine', [523, 659, 784], 0.07, 0.25, 0.25),
    skill: () => { tone('triangle', 330, 660, 0.14, 0.25); noise(0.1, 0.2, 'highpass', 3000); },
    victory: () => notes('triangle', [523, 659, 784, 1047], 0.11, 0.32, 0.3),
    defeat: () => notes('sine', [392, 330, 262], 0.18, 0.45, 0.3),
    levelup: () => { notes('square', [523, 659, 784, 1047, 1319], 0.08, 0.22, 0.09); notes('triangle', [523, 659, 784, 1047, 1319], 0.08, 0.3, 0.25); },
    coin: () => { tone('square', 988, 988, 0.06, 0.08); tone('square', 1319, 1319, 0.16, 0.08, 0.06); },
    bite: () => { noise(0.25, 0.5, 'lowpass', 900); tone('sine', 300, 120, 0.2, 0.4); },
    clink: () => { tone('triangle', 1800, 1500, 0.12, 0.25); noise(0.05, 0.3, 'highpass', 4000); },
    step: () => noise(0.04, 0.12, 'lowpass', 500),
  };

  root.HMSfx = {
    play(name) {
      if (!on || !(SOUNDS[name] || FILES[name])) return;
      wake(); if (!ctx || ctx.state !== 'running') return;
      try { if (!playFile(name)) SOUNDS[name](); } catch (e) { /* never let a sound break the game */ }
    },
    get on() { return on; },
    set on(v) { on = !!v; if (store) store.setItem('hm.sound', on ? 'on' : 'off'); if (on) this.play('coin'); },
  };
})(typeof window !== 'undefined' ? window : globalThis);
