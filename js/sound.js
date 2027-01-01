/* Alle Sounds werden live erzeugt (keine Dateien, keine Lizenzen), Ansagen kommen von der Systemstimme. */
(function (root) {
  'use strict';
  let ctx = null, master = null, noiseBuf = null;
  const cfg = { sound: true, voice: true, lang: 'de', volume: 0.9 };

  function unlock() { // muss aus einem Tipp heraus aufgerufen werden
    if (!ctx) {
      const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return;
      ctx = new AC();
      const comp = ctx.createDynamicsCompressor(); comp.threshold.value = -12; comp.ratio.value = 5;
      master = ctx.createGain(); master.connect(comp); comp.connect(ctx.destination);
      noiseBuf = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
      const d = noiseBuf.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
      if ('speechSynthesis' in window) { const u = new SpeechSynthesisUtterance(' '); u.volume = 0; speechSynthesis.speak(u); }
    }
    if (ctx.state !== 'running') ctx.resume();
  }
  const env = (t, peak, dur, attack = 0.004) => { const g = ctx.createGain(); g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + attack); g.gain.exponentialRampToValueAtTime(0.0001, t + dur); g.connect(master); return g; };
  function tone(t, f, dur, peak = 0.3, type = 'triangle', to) { const o = ctx.createOscillator(); o.type = type; o.frequency.setValueAtTime(f, t); if (to) o.frequency.exponentialRampToValueAtTime(to, t + dur); o.connect(env(t, peak, dur)); o.start(t); o.stop(t + dur + 0.05); }
  function noise(t, dur, peak, freq, q = 1, type = 'bandpass', to) { const s = ctx.createBufferSource(); s.buffer = noiseBuf; s.loop = true; const f = ctx.createBiquadFilter(); f.type = type; f.frequency.setValueAtTime(freq, t); if (to) f.frequency.exponentialRampToValueAtTime(to, t + dur); f.Q.value = q; s.connect(f); f.connect(env(t, peak, dur)); s.start(t, Math.random() * 0.5); s.stop(t + dur + 0.05); }
  const chord = (t, fs, dur, peak, type) => fs.forEach(f => { tone(t, f, dur, peak, type); tone(t, f * 1.005, dur, peak * 0.6, type); });
  const crowd = (t, dur, peak) => { noise(t, dur, peak, 900, 0.6, 'bandpass', 1500); noise(t + 0.08, dur * 0.9, peak * 0.7, 2200, 0.8); };

  const S = {
    hit(t) { tone(t, 190, 0.11, 0.9, 'sine', 62); noise(t, 0.05, 0.55, 1700, 0.8); noise(t, 0.012, 0.5, 5200, 0.7); },
    miss(t) { tone(t, 120, 0.16, 0.5, 'sine', 48); noise(t, 0.09, 0.25, 420, 0.8); },
    double(t) { S.hit(t); tone(t + 0.07, 880, 0.18, 0.16); tone(t + 0.14, 1175, 0.26, 0.16); },
    triple(t) { S.hit(t); [523, 659, 784, 1047].forEach((f, i) => tone(t + 0.07 + i * 0.065, f, 0.24, 0.24, 'sawtooth')); noise(t + 0.06, 0.4, 0.12, 900, 2, 'bandpass', 6000); },
    bull(t) { S.hit(t); tone(t + 0.05, 70, 0.7, 0.8, 'sine', 38); chord(t + 0.1, [392, 494, 587], 0.22, 0.12, 'sawtooth'); chord(t + 0.3, [523, 659, 784, 1047], 0.8, 0.13, 'sawtooth'); crowd(t + 0.3, 1.2, 0.16); },
    big(t) { S.bull(t); [0, 0.16, 0.32].forEach((d, i) => chord(t + 0.9 + d, [[523, 659, 784], [587, 740, 880], [659, 831, 988]][i], 0.16, 0.12, 'sawtooth')); chord(t + 1.4, [784, 988, 1175, 1568], 1.3, 0.12, 'sawtooth'); crowd(t + 0.9, 3, 0.3); },
    high(t) { [659, 784, 988].forEach((f, i) => tone(t + i * 0.08, f, 0.3, 0.22)); crowd(t + 0.1, 0.9, 0.1); },
    next(t) { noise(t, 0.28, 0.2, 500, 1.2, 'bandpass', 3200); tone(t + 0.16, 659, 0.16, 0.22); tone(t + 0.28, 988, 0.34, 0.22); },
    bust(t) { [330, 294, 262, 196].forEach((f, i) => tone(t + 0.08 + i * 0.13, f, i === 3 ? 0.6 : 0.15, 0.2, 'sawtooth')); },
    leg(t) { [523, 659, 784].forEach((f, i) => chord(t + i * 0.13, [f, f * 1.5], 0.2, 0.13, 'sawtooth')); chord(t + 0.42, [523, 784, 1047, 1319], 1.1, 0.12, 'sawtooth'); crowd(t + 0.3, 1.8, 0.22); },
    win(t) { S.leg(t); chord(t + 1.3, [698, 880, 1047], 0.3, 0.12, 'sawtooth'); chord(t + 1.62, [784, 988, 1175], 0.3, 0.12, 'sawtooth'); chord(t + 1.95, [1047, 1319, 1568], 1.8, 0.12, 'sawtooth'); crowd(t + 1, 4, 0.32); },
    undo(t) { tone(t, 520, 0.1, 0.15, 'triangle', 330); },
    ready(t) { tone(t, 784, 0.12, 0.2); tone(t + 0.12, 1047, 0.22, 0.2); }
  };
  function play(name) {
    if (!cfg.sound || !ctx) return;
    if (ctx.state !== 'running') ctx.resume();
    master.gain.value = cfg.volume;
    try { S[name](ctx.currentTime + 0.01); } catch (e) { /* ein fehlender Ton darf nie das Spiel stoppen */ }
  }

  /* ---------- Stimme ---------- */
  let voices = [];
  const load = () => { voices = speechSynthesis.getVoices(); };
  if ('speechSynthesis' in window) { load(); speechSynthesis.addEventListener && speechSynthesis.addEventListener('voiceschanged', load); }
  function pick() {
    const want = cfg.lang === 'de' ? ['de-DE', 'de'] : ['en-GB', 'en'];
    for (const w of want) {
      const c = voices.filter(v => v.lang.replace('_', '-').startsWith(w));
      const best = c.find(v => /premium|enhanced|erweitert|natural|neural/i.test(v.name + v.voiceURI)) || c.find(v => /google|anna|daniel|helena|markus/i.test(v.name)) || c[0];
      if (best) return best;
    }
    return null;
  }
  let timer = 0;
  function say(text, { flush = false, delay = 0 } = {}) {
    if (!cfg.voice || !text || !('speechSynthesis' in window)) return;
    const go = () => {
      if (flush) speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text), v = pick();
      u.lang = cfg.lang === 'de' ? 'de-DE' : 'en-GB'; if (v) u.voice = v;
      u.rate = 1.05; u.volume = Math.min(1, cfg.volume + 0.1);
      speechSynthesis.speak(u);
    };
    if (flush) clearTimeout(timer);
    if (delay) timer = setTimeout(go, delay); else go();
  }
  const hush = () => { clearTimeout(timer); if ('speechSynthesis' in window) speechSynthesis.cancel(); };

  const W = {
    de: { d: 'Doppel', t: 'Triple', bull: 'Bullseye', sb: 'fünfundzwanzig', miss: 'Daneben', rest: r => `Rest ${r}.`, bust: 'Überworfen.', back: r => `Rest bleibt ${r}.`, turn: n => `${n}.`, need: r => `Du brauchst ${r}.`, left: r => `Noch ${r}.`, leg: n => `Leg für ${n}!`, match: n => `${n} gewinnt das Spiel!`, big: 'Einhundertachtzig!' },
    en: { d: 'double', t: 'treble', bull: 'bullseye', sb: 'twenty-five', miss: 'No score', rest: r => `${r} left.`, bust: 'No score.', back: r => `${r} left.`, turn: n => `${n}.`, need: r => `You require ${r}.`, left: r => `${r}.`, leg: n => `Game shot, and the leg, ${n}!`, match: n => `Game shot, and the match, ${n}!`, big: 'One hundred and eighty!' }
  };
  const words = () => W[cfg.lang];
  const field = d => { const w = words(); return !d.m || !d.s ? w.miss : d.s === 25 ? (d.m === 2 ? w.bull : w.sb) : (d.m === 3 ? w.t + ' ' : d.m === 2 ? w.d + ' ' : '') + d.s; };

  root.Sound = { cfg, unlock, play, say, hush, words, field };
})(globalThis);
