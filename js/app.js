/* Oberfläche und Spielablauf */
(function () {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s), app = $('#app'), sheet = $('#sheet'), cam = Camera;
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const num = (v, d = 1) => v.toFixed(d).replace('.', ',');
  const ø = s => s.darts ? num(Game.avg(s)) : '–';
  const store = {
    get(k, d) { try { const v = JSON.parse(localStorage.getItem('oche.' + k)); return v === null ? d : v; } catch (e) { return d; } },
    set(k, v) { try { v === null ? localStorage.removeItem('oche.' + k) : localStorage.setItem('oche.' + k, JSON.stringify(v)); } catch (e) { toast('Speicher voll, Statistik konnte nicht gesichert werden.'); } }
  };
  const OUTS = { double: 'Double Out', triple: 'Triple Out', master: 'Master Out', single: 'Single Out' };
  const OUT_HELP = { double: 'Letzter Dart muss ein Doppel sein.', triple: 'Letzter Dart muss ein Triple sein.', master: 'Letzter Dart muss Doppel oder Triple sein.', single: 'Letzter Dart darf überall hin.' };

  const setup = Object.assign({ start: 501, out: 'double', in: 'straight', legs: 1, players: ['Spieler 1', 'Spieler 2'], input: 'camera' }, store.get('setup', {}));
  const opts = Object.assign({ sound: true, voice: true, lang: 'de', volume: 0.9, eachDart: false, coach: true, sens: 1, facing: 'environment' }, store.get('settings', {}));
  let match = store.get('match', null), state = null, screen = 'home', pad = false, mult = 1, statPlayer = null, hits = [], advanceTimer = 0, camState = 'off', pts = null, installEvt = null, camFrom = 'home';
  const applyOpts = () => { Object.assign(Sound.cfg, { sound: opts.sound, voice: opts.voice, lang: opts.lang, volume: opts.volume }); cam.sens = opts.sens; cam.facing = opts.facing; if (cam.det) cam.det.sens = opts.sens; store.set('settings', opts); };
  applyOpts(); cam.video = $('#cam');

  let toastTimer = 0;
  function toast(t, ms = 3200) { const e = $('#toast'); e.textContent = t; e.classList.add('on'); clearTimeout(toastTimer); toastTimer = setTimeout(() => e.classList.remove('on'), ms); }

  /* ---------- Bildschirm wach halten ---------- */
  let lock = null;
  async function wake(on) { try { if (on && !lock && navigator.wakeLock) { lock = await navigator.wakeLock.request('screen'); lock.addEventListener('release', () => { lock = null; }); } else if (!on && lock) { await lock.release(); lock = null; } } catch (e) { /* nicht unterstützt */ } }
  document.addEventListener('visibilitychange', async () => {
    if (document.hidden) return;
    if (screen === 'game' || screen === 'camera') {
      wake(true);
      if (screen === 'game' && match && match.camera && !cam.live) resumeCamera(); else if (cam.video.paused && cam.live) cam.video.play().catch(() => {});
    }
  });

  /* ---------- Dartboard als SVG ---------- */
  const P = (r, a) => { const p = Vision.polar(r, a); return p[0].toFixed(2) + ' ' + p[1].toFixed(2); };
  const ringSeg = (r0, r1, a0, a1) => `M${P(r1, a0)}A${r1} ${r1} 0 0 1 ${P(r1, a1)}L${P(r0, a1)}A${r0} ${r0} 0 0 0 ${P(r0, a0)}Z`;
  function boardSVG() {
    let s = '<circle r="206" class="b-rim"/>';
    Vision.ORDER.forEach((n, i) => {
      const a0 = i * 18 - 9, a1 = a0 + 18, e = i % 2 === 0;
      s += `<path data-f="${n}/1" class="${e ? 'b-k' : 'b-c'}" d="${ringSeg(15.9, 99, a0, a1)}${ringSeg(107, 162, a0, a1)}"/>`;
      s += `<path data-f="${n}/3" class="${e ? 'b-r' : 'b-g'}" d="${ringSeg(97, 109, a0, a1)}"/><path data-f="${n}/2" class="${e ? 'b-r' : 'b-g'}" d="${ringSeg(160, 172, a0, a1)}"/>`;
      const t = Vision.polar(189, i * 18); s += `<text x="${t[0].toFixed(1)}" y="${t[1].toFixed(1)}" dy=".36em">${n}</text>`;
    });
    s += '<circle r="17" data-f="25/1" class="b-g"/><circle r="8" data-f="25/2" class="b-r"/><g id="hits"></g>';
    return `<svg class="board" viewBox="-207 -207 414 414" role="img" aria-label="Dartscheibe mit Treffern und empfohlenem Feld">${s}</svg>`;
  }
  const centerOf = d => { if (!d.m) return null; if (d.s === 25) return d.m === 2 ? [0, 0] : [11, 0]; return Vision.polar(d.m === 3 ? 103 : d.m === 2 ? 166 : 134, Vision.ORDER.indexOf(d.s) * 18); };

  /* ---------- Start ---------- */
  const seg = (name, items, val) => `<div class="seg" role="radiogroup">${items.map(([v, l]) => `<button role="radio" aria-checked="${v === val}" data-act="set" data-k="${name}" data-v="${v}">${l}</button>`).join('')}</div>`;
  function home() {
    screen = 'home'; clearTimeout(advanceTimer); cam.close(); wake(false); Sound.hush(); document.body.dataset.screen = 'home';
    const known = [...new Set(history().flatMap(m => m.players.map(p => p.name)))].filter(n => !setup.players.includes(n)).slice(0, 8);
    const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    app.innerHTML = `<div class="page">
      <header class="top"><h1 class="name">Shape Dart</h1><nav><button class="plain" data-act="stats">Statistik</button><button class="plain" data-act="settings">Einstellungen</button></nav></header>
      ${match ? `<button class="resume" data-act="resume"><b>Spiel fortsetzen</b><span>${match.cfg.start}, ${match.cfg.players.map(p => esc(p.name)).join(' gegen ')}</span></button>` : ''}
      <section><h2>Spiel</h2>
        <div class="starts" role="radiogroup">${[301, 501, 701, 1001].map(v => `<button role="radio" aria-checked="${v === setup.start}" data-act="set" data-k="start" data-v="${v}">${v}</button>`).join('')}</div>
        <label class="lbl">Ausmachen</label>${seg('out', [['double', 'Double'], ['triple', 'Triple'], ['master', 'Master'], ['single', 'Single']], setup.out)}
        <p class="hint">${OUT_HELP[setup.out]}</p>
        <div class="two"><div><label class="lbl">Reinkommen</label>${seg('in', [['straight', 'Direkt'], ['double', 'Double In']], setup.in)}</div>
        <div><label class="lbl">Gewonnene Legs</label><div class="step"><button data-act="legs" data-v="-1" aria-label="Weniger Legs">−</button><output>${setup.legs}</output><button data-act="legs" data-v="1" aria-label="Mehr Legs">+</button></div></div></div>
      </section>
      <section><div class="row"><h2>Spieler</h2><button class="plain" data-act="shuffle" ${setup.players.length < 2 ? 'hidden' : ''}>Reihenfolge mischen</button></div>
        <ol class="plist">${setup.players.map((n, i) => `<li><input value="${esc(n)}" data-i="${i}" maxlength="16" aria-label="Name von Spieler ${i + 1}" autocomplete="off" autocorrect="off" enterkeyhint="done">${setup.players.length > 1 ? `<button data-act="del" data-i="${i}" aria-label="${esc(n)} entfernen">✕</button>` : ''}</li>`).join('')}</ol>
        ${setup.players.length < 6 ? `<div class="add"><button data-act="add">Spieler hinzufügen</button>${known.map(n => `<button class="known" data-act="add" data-n="${esc(n)}">+ ${esc(n)}</button>`).join('')}</div>` : '<p class="hint">Mehr als sechs Spieler gehen nicht.</p>'}
      </section>
      <section><h2>Zählen</h2>${seg('input', [['camera', 'Kamera erkennt Würfe'], ['manual', 'Selbst antippen']], setup.input)}</section>
      ${standalone ? '' : `<section class="install"><h2>Als App aufs Handy</h2>${installEvt ? '<button class="ghost" data-act="install">Jetzt installieren</button>' : '<p>iPhone: in Safari auf Teilen tippen, dann „Zum Home-Bildschirm“. Android: im Chrome-Menü „App installieren“.</p>'}</section>`}
      </div><div class="cta"><button class="go" data-act="start">${setup.input === 'camera' ? 'Weiter zur Kamera' : 'Spiel starten'}</button></div>`;
  }
  const saveSetup = () => store.set('setup', setup);
  const history = () => store.get('history', []);

  /* ---------- Kamera einrichten ---------- */
  async function cameraScreen(from) {
    camFrom = from; screen = 'camera'; document.body.dataset.screen = 'camera'; cam.stop();
    app.innerHTML = `<div class="camui"><svg id="net" preserveAspectRatio="xMidYMid meet"></svg><canvas id="loupe" width="260" height="260" hidden></canvas>
      <div class="camtop"><button class="plain" data-act="cam-back">Zurück</button><button class="plain" data-act="cam-flip">Kamera wechseln</button></div>
      <div class="cambox"><p id="camtext">Kamera startet …</p><div class="cambtns"><button class="ghost" data-act="cam-find">Board suchen</button><button class="ghost" data-act="cam-snap">Einrasten</button><button class="go" data-act="cam-ok" disabled>Passt</button></div>
      <button class="plain small" data-act="cam-skip">Ohne Kamera spielen</button></div></div>`;
    wake(true);
    try { if (!cam.live) await cam.open(); } catch (e) {
      const t = e.name === 'NotAllowedError' ? 'Die Kamera ist nicht freigegeben. Erlaube sie in den Einstellungen des Browsers und öffne die App neu.' : e.message === 'unsupported' ? 'Hier gibt es keinen Kamerazugriff. Die App muss über eine https-Adresse geöffnet sein.' : 'Die Kamera lässt sich nicht öffnen. Nutzt sie gerade eine andere App?';
      if (screen === 'camera') $('#camtext').textContent = t; return;
    }
    if (screen !== 'camera') return;
    const [w, h] = cam.size; $('#net').setAttribute('viewBox', `0 0 ${w} ${h}`);
    const saved = store.get('calib', null);
    if (saved && saved.w === w && saved.h === h && saved.facing === opts.facing) { pts = saved.pts; drawNet(); camText('Letzte Einstellung geladen. Liegt das Netz genau auf den Drähten?'); }
    else { pts = defaultPts(); drawNet(); $('#camtext').textContent = 'Board wird gesucht …'; setTimeout(() => screen === 'camera' && findBoard(), 900); }
  }
  const defaultPts = () => { const [w, h] = cam.size, r = Math.min(w, h) * 0.36; return Vision.ANCHORS.map(p => [w / 2 + p[0] / 170 * r, h / 2 + p[1] / 170 * r]); };
  function findBoard() {
    $('#camtext').textContent = 'Board wird gesucht …';
    setTimeout(() => {
      if (screen !== 'camera') return;
      const r = cam.find();
      if (r) { pts = r.pts; drawNet(); camText(); } else camText('Board nicht erkannt. Zieh die vier Punkte auf den äußeren Draht des Doppelrings, an die genannten Grenzen. Dann „Einrasten“.');
    }, 60);
  }
  function camText(t) { const q = cam.quality(pts); $('#camtext').textContent = !q.ok && !t ? q.text : t || q.text; $('#camtext').classList.toggle('warn', !q.ok); $('[data-act=cam-ok]').disabled = !cam.view(pts); }
  const HN = ['20 | 1', '6 | 10', '3 | 19', '11 | 14'];
  function drawNet() {
    const v = cam.view(pts), svg = $('#net'); if (!svg) return;
    const k = Math.max(cam.size[0] / innerWidth, cam.size[1] / innerHeight), q = p => p[0].toFixed(1) + ',' + p[1].toFixed(1); let s = '';
    if (v) {
      for (const r of [6.35, 15.9, 99, 107, 162, 170]) { const L = []; for (let a = 0; a < 360; a += 5) L.push(q(v.toImage(...Vision.polar(r, a)))); s += `<polygon points="${L.join(' ')}"/>`; }
      for (let a = 9; a < 360; a += 18) s += `<line ${['x1', 'y1'].map((n, i) => `${n}="${v.toImage(...Vision.polar(15.9, a))[i].toFixed(1)}"`).join(' ')} ${['x2', 'y2'].map((n, i) => `${n}="${v.toImage(...Vision.polar(170, a))[i].toFixed(1)}"`).join(' ')}/>`;
      const c = v.toImage(0, -134); s += `<text x="${c[0]}" y="${c[1]}" dy=".35em" style="font-size:${22 * k}px">20</text>`;
    }
    pts.forEach((p, i) => { s += `<g class="h" data-h="${i}"><circle class="ht" cx="${p[0]}" cy="${p[1]}" r="${30 * k}"/><circle class="hd" cx="${p[0]}" cy="${p[1]}" r="${11 * k}"/><text x="${p[0]}" y="${p[1]}" dy="${-18 * k}" style="font-size:${15 * k}px">${HN[i]}</text></g>`; });
    svg.style.strokeWidth = 1.2 * k; svg.innerHTML = s;
  }
  let drag = null;
  app.addEventListener('pointerdown', e => {
    Sound.unlock();
    const h = e.target.closest && e.target.closest('.h'); if (!h || screen !== 'camera') return;
    e.preventDefault(); const k = Math.max(cam.size[0] / innerWidth, cam.size[1] / innerHeight), i = +h.dataset.h;
    drag = { i, k, x: e.clientX, y: e.clientY, p: pts[i].slice() }; loupe();
  });
  addEventListener('pointermove', e => { if (!drag) return; pts[drag.i] = [drag.p[0] + (e.clientX - drag.x) * drag.k, drag.p[1] + (e.clientY - drag.y) * drag.k]; drawNet(); loupe(); });
  const endDrag = () => { if (!drag) return; drag = null; const l = $('#loupe'); if (l) l.hidden = true; if (screen === 'camera') camText(); };
  addEventListener('pointerup', endDrag); addEventListener('pointercancel', endDrag);
  function loupe() {
    const l = $('#loupe'), p = pts[drag.i], r = 45 * drag.k, c = l.getContext('2d'); l.hidden = false;
    l.classList.toggle('right', p[0] < cam.size[0] / 2);
    c.fillStyle = '#000'; c.fillRect(0, 0, 260, 260); c.drawImage(cam.video, p[0] - r, p[1] - r, 2 * r, 2 * r, 0, 0, 260, 260);
    c.strokeStyle = '#ffe14a'; c.lineWidth = 2; c.beginPath(); c.moveTo(130, 96); c.lineTo(130, 164); c.moveTo(96, 130); c.lineTo(164, 130); c.stroke();
  }
  addEventListener('resize', () => { if (screen === 'camera' && cam.live && pts) { const w = cam.video.videoWidth, h = cam.video.videoHeight; if (w && (w !== cam.size[0] || h !== cam.size[1])) { cam.size = [w, h]; $('#net').setAttribute('viewBox', `0 0 ${w} ${h}`); pts = defaultPts(); findBoard(); } drawNet(); } });
  cam.video.addEventListener('resize', () => dispatchEvent(new Event('resize')));

  async function resumeCamera() {
    const saved = store.get('calib', null);
    try { if (!cam.live) await cam.open(); } catch (e) { camOff('Kamera nicht verfügbar. Du kannst die Würfe antippen.'); return; }
    if (screen !== 'game') return;
    if (!saved || saved.w !== cam.size[0] || saved.h !== cam.size[1]) return cameraScreen('game');
    cam.start(saved.pts); camState = 'init'; renderCam();
    if (state.turn.over) cam.det.wait();
  }
  function camOff(t) { cam.close(); camState = 'off'; if (match) match.camera = false; pad = true; if (t) toast(t, 5000); if (screen === 'game') render(); }

  cam.onEvent = e => {
    if (screen !== 'game') return;
    if (e.type === 'state') { camState = e.state; renderCam(); }
    else if (e.type === 'dart') throwDart(e, true);
    else if (e.type === 'fell') toast('Ein Dart ist herausgefallen. Der Wurf zählt weiter, korrigieren per Tipp auf das Feld.', 5000);
    else if (e.type === 'shifted') toast('Das Bild hat sich dauerhaft verändert. Falls das Handy verrutscht ist: oben auf Kamera tippen.', 6000);
    else if (e.type === 'cleared') {
      if (e.silent) return;
      if (state.matchWinner !== null) return;
      if (state.turn.over || state.turn.darts.length) nextPlayer(true);
    } else if (e.type === 'rotated') { toast('Handy gedreht. Board bitte neu einlesen.'); cameraScreen('game'); }
    else if (e.type === 'lost') resumeCamera();
  };

  /* ---------- Spielablauf ---------- */
  function startMatch(useCam = setup.input === 'camera') {
    clearTimeout(advanceTimer);
    match = Game.newMatch({ start: setup.start, out: setup.out, in: setup.in, legs: setup.legs, players: setup.players.map(name => ({ name })) });
    match.camera = useCam; begin();
  }
  function begin() {
    store.set('match', match); pad = !match.camera; mult = 1; state = Game.compute(match); hits = state.turn.darts.map(centerOfHit);
    gameScreen();
    if (match.camera) resumeCamera();
    announceTurn(600);
  }
  function commit() { store.set('match', match); state = Game.compute(match); }

  function throwDart(d, fromCam) {
    if (state.matchWinner !== null || state.legWinner !== null) return;
    if (state.turn.over) { if (fromCam) return; nextPlayer(false); if (state.matchWinner !== null) return; }
    clearTimeout(advanceTimer);
    Game.addDart(match, d); commit();
    const t = state.turn, v = Game.value(d), w = Sound.words(), p = state.players[t.player];
    const c = fromCam ? [d.x, d.y] : centerOf(d); hits.push(c);
    let fx = d.m === 0 || d.s === 0 ? 'miss' : d.s === 25 && d.m === 2 ? 'bull' : d.m === 3 && d.s >= 15 ? 'triple' : d.m === 2 ? 'double' : 'hit';
    if (t.over === 'bust') fx = 'bust';
    else if (t.over === 'win') fx = state.matchWinner !== null ? 'win' : 'leg';
    else if (t.over && t.score === 180) fx = 'big';
    Sound.play(fx);
    if (t.over === 'full' && t.score >= 100 && t.score < 180) setTimeout(() => Sound.play('high'), 350);
    flash(fx);
    const one = opts.eachDart ? Sound.field(d) + '. ' : '';
    if (t.over === 'win') { Sound.say((state.matchWinner !== null ? w.match : w.leg)(p.name), { flush: true, delay: 900 }); }
    else if (t.over === 'bust') Sound.say(`${w.bust} ${w.back(p.rest)}`, { flush: true, delay: 500 });
    else if (t.over) Sound.say(`${one}${t.score === 180 ? w.big : w.turn(t.score)} ${w.rest(p.rest)}`, { flush: true, delay: t.score === 180 ? 1300 : 350 });
    else {
      const a = state.advice, go = opts.coach && a && a.type === 'finish' ? `${w.left(p.rest)} ${a.path.map(Sound.field).join(', ')}.` : '';
      if (one || go) Sound.say(one + go, { flush: true, delay: 250 });
    }
    if (t.over && cam.det && match.camera) cam.det.wait();
    if (t.over && t.over !== 'win' && !match.camera) advanceTimer = setTimeout(() => nextPlayer(true), t.score === 180 ? 5200 : 3200);
    render();
    if (t.over === 'win') setTimeout(() => state.legWinner !== null && winSheet(), 900);
  }
  function announceTurn(delay = 500) {
    const p = state.players[state.current], w = Sound.words(), a = state.advice;
    const many = state.players.length > 1 ? p.name + '. ' : '';
    const need = a && a.type === 'finish' && opts.coach ? `${w.need(p.rest)} ${a.path.map(Sound.field).join(', ')}.` : '';
    if (many || need) Sound.say(many + need, { delay });
  }
  function nextPlayer(announce) {
    clearTimeout(advanceTimer);
    if (!match || screen !== 'game' || state.matchWinner !== null) return;
    const silentWait = cam.det && match.camera && cam.det.darts > 0;
    Game.next(match); commit(); hits = []; mult = 1; closeSheet(true);
    if (cam.det && match.camera) { if (silentWait) cam.det.wait(true); else cam.det.resume(); }
    Sound.play('next'); if (announce) announceTurn(450);
    render(true);
  }
  function undo() {
    clearTimeout(advanceTimer); if (!match.log.length) return;
    const wasOver = state.matchWinner !== null; Game.undo(match); commit();
    hits = state.turn.darts.map(centerOfHit);
    if (wasOver) dropHistory(match.id);
    if (cam.det && match.camera) state.turn.over ? cam.det.wait() : cam.det.resume();
    Sound.hush(); Sound.play('undo'); closeSheet(true); render();
  }
  const centerOfHit = d => d.x !== undefined ? [d.x, d.y] : centerOf(d);
  function afterEdit(wasOver) {
    $('#flash').className = '';
    commit(); hits = state.turn.darts.map(centerOfHit);
    if (wasOver && state.matchWinner === null) dropHistory(match.id);
    if (cam.det && match.camera) state.turn.over ? cam.det.wait() : cam.det.resume();
    clearTimeout(advanceTimer); closeSheet(true);
    const t = state.turn, p = state.players[t.player], w = Sound.words();
    if (t.over === 'win') { Sound.play(state.matchWinner !== null ? 'win' : 'leg'); setTimeout(winSheet, 700); }
    else { Sound.play('undo'); Sound.say(w.rest(p.rest), { flush: true, delay: 200 }); }
    if (t.over && t.over !== 'win' && !match.camera) advanceTimer = setTimeout(() => nextPlayer(true), 3200);
    render();
  }

  /* ---------- Spielansicht ---------- */
  function gameScreen() {
    screen = 'game'; document.body.dataset.screen = 'game'; wake(true);
    const c = match.cfg;
    app.innerHTML = `<div class="game"><header class="bar"><button class="plain" data-act="quit">Beenden</button><p>${c.start} ${OUTS[c.out]}${c.in === 'double' ? ', Double In' : ''}<span id="legno"></span></p><button class="plain" data-act="settings">Ton</button></header>
      <div id="players" class="players n${c.players.length}"></div>
      <div class="main"><div class="score"><div id="who"></div><div id="rest" aria-live="polite"></div><div id="sub"></div></div>
      <div id="chips" class="chips"></div><div id="advice"></div></div>
      <div class="side"><div id="boardwrap">${boardSVG()}</div><div id="pad" hidden></div></div>
      <footer class="foot"><button id="camstat" data-act="cam-open"></button><button data-act="toggle-pad" id="padbtn"></button><button data-act="undo">Rückgängig</button><button class="go" data-act="next" id="nextbtn">Weiter</button></footer>
      <div id="flash" aria-hidden="true"></div></div>`;
    render();
  }
  function render(swap) {
    if (screen !== 'game') return;
    const st = state, c = match.cfg, t = st.turn, cur = st.players[st.current], n = st.players.length;
    $('#legno').textContent = c.legs > 1 ? `, Leg ${st.leg + 1} (bis ${c.legs})` : '';
    $('#players').innerHTML = n === 1 ? '' : st.players.map((p, i) => `<div class="pl ${i === st.current ? 'on' : ''}"><span class="nm">${esc(p.name)}</span><b>${p.rest}</b><span class="mt">${c.legs > 1 ? `${p.legs} L, ` : ''}Ø ${ø(p.stats)}</span></div>`).join('');
    $('#who').textContent = cur.name;
    const r = $('#rest'); r.textContent = cur.rest; r.classList.toggle('bust', t.over === 'bust');
    if (swap) { r.parentNode.classList.remove('swap'); void r.offsetWidth; r.parentNode.classList.add('swap'); }
    const nd = cur.legDarts + (t.closed ? 0 : t.darts.length);
    $('#sub').textContent = `Schnitt ${ø(cur.stats)}${cur.last !== null && !t.over ? `, zuletzt ${cur.last}` : ''}, ${nd} ${nd === 1 ? 'Dart' : 'Darts'}`;
    $('#chips').innerHTML = [0, 1, 2].map(i => { const d = t.darts[i]; return d ? `<button class="chip m${d.m} ${d.unsure ? 'unsure' : ''} ${i === t.darts.length - 1 ? 'new' : ''}" data-act="edit" data-i="${i}" aria-label="Dart ${i + 1}: ${Game.label(d)}, tippen zum Ändern">${d.m ? Game.label(d) : '0'}</button>` : `<button class="chip empty" data-act="edit-empty" aria-label="Dart ${i + 1} eintragen"></button>`; }).join('') + `<output class="${t.over === 'bust' ? 'bust' : ''}">${t.over === 'bust' ? 'Bust' : t.score}</output>`;
    const a = st.advice; let h = '';
    if (t.over === 'bust') h = '<p>Überworfen</p>';
    else if (t.over === 'full') h = `<p>${match.camera && camState !== 'off' ? 'Darts ziehen, dann geht es weiter' : 'Aufnahme fertig'}</p>`;
    else if (a) h = `<p>${a.type === 'finish' ? 'Zum Ausmachen' : a.type === 'setup' ? 'Zum Stellen' : a.type === 'open' ? 'Erst ein Doppel treffen' : 'Empfehlung'}</p><div class="path ${a.type}">${a.type === 'open' ? '<b>Doppel</b>' : a.path.map(d => `<b>${Game.label(d)}</b>`).join('')}</div>`;
    $('#advice').innerHTML = h;
    // Board: empfohlenes Feld leuchtet, Rest tritt zurück
    const target = a && a.type !== 'open' && !t.over ? `${a.path[0].s}/${a.path[0].m}` : null, svg = $('.board');
    svg.classList.toggle('aim', !!target && a.type === 'finish');
    svg.querySelectorAll('.target').forEach(e => e.classList.remove('target'));
    if (target) { const e = svg.querySelector(`[data-f="${target}"]`); e && e.classList.add('target'); }
    $('#hits').innerHTML = hits.map((q, i) => q ? `<circle cx="${q[0].toFixed(1)}" cy="${q[1].toFixed(1)}" r="7.5" class="${i === hits.length - 1 ? 'last' : ''}"/>` : '').join('');
    $('#boardwrap').hidden = pad; $('#pad').hidden = !pad; $('#padbtn').textContent = pad ? 'Scheibe' : 'Tasten';
    if (pad) $('#pad').innerHTML = padHTML('pad');
    $('#nextbtn').classList.toggle('pulse', !!t.over && t.over !== 'win');
    renderCam();
  }
  const CAM = { off: 'Kamera aus', init: 'Kamera startet', ready: 'Kamera bereit', motion: 'Bewegung', hand: 'Jemand am Board', pull: 'Darts ziehen', blocked: 'Sicht verdeckt' };
  function renderCam() { const b = $('#camstat'); if (!b) return; b.textContent = CAM[match.camera ? camState : 'off']; b.dataset.s = match.camera ? camState : 'off'; }
  function padHTML(act) {
    return `<div class="mult">${[[1, 'Single'], [2, 'Double'], [3, 'Triple']].map(([v, l]) => `<button data-act="mult" data-v="${v}" aria-pressed="${mult === v}" class="x${v}">${l}</button>`).join('')}</div>
      <div class="keys m${mult}">${Array.from({ length: 20 }, (_, i) => `<button data-act="${act}" data-s="${i + 1}">${i + 1}</button>`).join('')}<button data-act="${act}" data-s="25" ${mult === 3 ? 'disabled' : ''}>${mult === 2 ? 'Bull' : '25'}</button><button class="wide" data-act="${act}" data-s="0">Daneben</button></div>`;
  }
  let flashTimer = 0;
  function flash(fx) {
    const f = $('#flash'); if (!f) return; const txt = { bull: 'Bullseye', big: '180', triple: Game.label(state.turn.darts[state.turn.darts.length - 1]), bust: 'Bust', leg: 'Leg', win: 'Sieg' }[fx]; if (!txt) return;
    f.textContent = txt; f.className = ''; void f.offsetWidth; f.className = 'on ' + fx; clearTimeout(flashTimer); flashTimer = setTimeout(() => { f.className = ''; }, fx === 'triple' ? 900 : 1600);
  }

  /* ---------- Fenster von unten ---------- */
  let sheetLock = false, editing = null;
  function openSheet(html, locked) { sheetLock = !!locked; $('.sheet-body').innerHTML = html; sheet.hidden = false; requestAnimationFrame(() => sheet.classList.add('on')); }
  function closeSheet(force) { if (sheetLock && !force) return; sheet.classList.remove('on'); sheet.hidden = true; editing = null; mult = 1; }
  function editSheet(i) {
    editing = i; const d = state.turn.darts[i]; if (!d) return;
    let alt = [];
    if (d.x !== undefined) alt = Vision.neighbours(d.x, d.y, 6).slice(0, 4);
    openSheet(`<h2>Dart ${i + 1}: ${Game.label(d)}</h2>${alt.length ? `<p class="hint">Lag er knapp daneben?</p><div class="alts">${alt.map(a => `<button data-act="alt" data-s="${a.s}" data-m="${a.m}">${a.m ? Game.label(a) : 'Daneben'}</button>`).join('')}</div>` : ''}<div id="editpad">${padHTML('editpad')}</div><div class="sheetbtns"><button class="ghost" data-act="remove">Dart löschen</button><button class="ghost" data-act="close-sheet">Abbrechen</button></div>`);
  }
  function statTable(players) {
    const R = [['3-Dart-Schnitt', s => num(Game.avg(s))], ['First 9', s => num(Game.avg9(s))], ['Höchste Aufnahme', s => s.high], ['180er', s => s.s180], ['140+', s => s.s140], ['100+', s => s.s100], ['Checkout-Quote', s => s.coTry ? num(Game.coRate(s), 0) + ' %' : '–'], ['Höchstes Finish', s => s.bestCo || '–'], ['Kürzestes Leg', s => s.bestLeg ? s.bestLeg + ' Darts' : '–']];
    return `<div class="scroll"><table><thead><tr><th></th>${players.map(p => `<th>${esc(p.name)}</th>`).join('')}</tr></thead><tbody>${R.map(([l, f]) => `<tr><th>${l}</th>${players.map(p => `<td>${f(p.stats)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`;
  }
  function winSheet() {
    if (screen !== 'game' || state.legWinner === null) return;
    const w = state.players[state.legWinner], over = state.matchWinner !== null;
    if (over) saveHistory();
    openSheet(`<h2 class="winner">${esc(w.name)} ${over ? 'gewinnt' : 'holt das Leg'}</h2><p class="hint">${state.turn.startRest} ausgemacht mit ${state.turn.darts.map(Game.label).join(', ')}.${match.cfg.legs > 1 ? ' Legs: ' + state.players.map(p => esc(p.name) + ' ' + p.legs).join(', ') + '.' : ''}</p>${statTable(state.players)}
      <div class="sheetbtns">${over ? '<button class="go" data-act="rematch">Revanche</button><button class="ghost" data-act="finish">Fertig</button>' : '<button class="go" data-act="next">Nächstes Leg</button>'}<button class="ghost" data-act="undo">Stimmt nicht, zurück</button></div>`, true);
  }
  function record(m, st) { return { id: m.id, date: m.date, start: m.cfg.start, out: m.cfg.out, legs: m.cfg.legs, winner: st.matchWinner === null ? null : st.players[st.matchWinner].name, players: st.players.map(p => ({ name: p.name, legs: p.legs, stats: p.stats })) }; }
  function saveHistory() { const h = history().filter(x => x.id !== match.id); h.unshift(record(match, state)); store.set('history', h.slice(0, 400)); }
  function dropHistory(id) { store.set('history', history().filter(x => x.id !== id)); }

  function settingsSheet() {
    const sw = (k, l, h) => `<button class="switch" role="switch" aria-checked="${!!opts[k]}" data-act="opt" data-k="${k}"><span>${l}${h ? `<small>${h}</small>` : ''}</span><i></i></button>`;
    openSheet(`<h2>Einstellungen</h2>${sw('sound', 'Sounds')}${sw('voice', 'Ansagen', 'Geworfene Punkte und Rest')}${sw('eachDart', 'Jeden Dart einzeln ansagen')}${sw('coach', 'Ausmach-Weg ansagen')}
      <label class="lbl" for="vol">Lautstärke</label><input id="vol" type="range" min="0.1" max="1" step="0.05" value="${opts.volume}">
      <label class="lbl">Sprache der Ansage</label>${seg('lang', [['de', 'Deutsch'], ['en', 'Englisch']], opts.lang)}
      <label class="lbl">Empfindlichkeit der Kamera</label>${seg('sens', [['0.75', 'Niedrig'], ['1', 'Normal'], ['1.4', 'Hoch']], String(opts.sens))}
      <p class="hint">Hoch, wenn Würfe übersehen werden. Niedrig, wenn Würfe gezählt werden, die es nicht gab.</p>
      <div class="sheetbtns"><button class="ghost" data-act="soundtest">Ton testen</button><button class="go" data-act="close-sheet">Fertig</button></div>`);
  }

  /* ---------- Statistik ---------- */
  function statsScreen() {
    screen = 'stats'; document.body.dataset.screen = 'stats';
    const h = history(), by = {};
    h.forEach(m => m.players.forEach(p => { const b = by[p.name] = by[p.name] || { name: p.name, games: 0, wins: 0, list: [], tl: [] }; b.games++; if (m.winner === p.name) b.wins++; b.list.push(p.stats); b.tl.push({ date: m.date, avg: Game.avg(p.stats) }); }));
    const all = Object.values(by).map(b => ({ ...b, stats: Game.merge(b.list) })).sort((a, b) => Game.avg(b.stats) - Game.avg(a.stats));
    if (!statPlayer || !by[statPlayer]) statPlayer = all.length ? all[0].name : null;
    const me = all.find(a => a.name === statPlayer);
    const body = !me ? '<section><p class="empty">Noch keine Spiele. Nach dem ersten beendeten Spiel stehen hier Schnitt, Checkout-Quote und Bestwerte.</p></section>' : `
      <section><h2>Rangliste nach Schnitt</h2><ol class="rank">${all.map(p => `<li><button data-act="stat-player" data-n="${esc(p.name)}" aria-pressed="${p.name === statPlayer}"><span>${esc(p.name)}</span><small>${p.wins} von ${p.games} gewonnen</small><b>${num(Game.avg(p.stats))}</b></button></li>`).join('')}</ol></section>
      <section><h2>${esc(me.name)}</h2><div class="figures"><div class="lead"><b>${num(Game.avg(me.stats))}</b><span>3-Dart-Schnitt</span></div><div><b>${num(Game.avg9(me.stats))}</b><span>First 9</span></div><div><b>${me.stats.coTry ? num(Game.coRate(me.stats), 0) + ' %' : '–'}</b><span>Checkouts</span></div></div>${chart(me.tl.slice(0, 20).reverse())}
      <dl class="facts">${[['180er', me.stats.s180], ['140 und mehr', me.stats.s140], ['100 und mehr', me.stats.s100], ['60 und mehr', me.stats.s60], ['Höchste Aufnahme', me.stats.high], ['Höchstes Finish', me.stats.bestCo || '–'], ['Kürzestes Leg', me.stats.bestLeg ? me.stats.bestLeg + ' Darts' : '–'], ['Gewonnene Legs', me.stats.legs], ['Triple 20', me.stats.t20], ['Triples gesamt', me.stats.t], ['Bulls', me.stats.bull], ['Geworfene Darts', me.stats.thrown]].map(([k, v]) => `<div><dt>${k}</dt><dd>${v}</dd></div>`).join('')}</dl></section>
      <section><h2>Letzte Spiele</h2><ul class="games">${h.slice(0, 15).map(m => `<li><span>${new Date(m.date).toLocaleDateString('de-DE', { day: 'numeric', month: 'short' })}, ${m.start} ${OUTS[m.out]}</span><p>${m.players.map(p => `<span class="${p.name === m.winner ? 'w' : ''}">${esc(p.name)} ${num(Game.avg(p.stats))}</span>`).join('')}</p></li>`).join('')}</ul><button class="plain danger" data-act="wipe">Statistik löschen</button></section>`;
    app.innerHTML = `<div class="page"><header class="top"><h1>Statistik</h1><nav><button class="plain" data-act="home">Zurück</button></nav></header>${body}</div>`;
  }
  function chart(tl) {
    if (tl.length < 2) return '<p class="hint">Ab zwei Spielen siehst du hier den Verlauf deines Schnitts.</p>';
    const W = 340, H = 130, v = tl.map(t => t.avg), lo = Math.max(0, Math.floor(Math.min(...v) / 10) * 10), hi = Math.max(lo + 10, Math.ceil(Math.max(...v) / 10) * 10);
    const X = i => 30 + i * (W - 44) / (tl.length - 1), Y = a => 10 + (hi - a) / (hi - lo) * (H - 24);
    return `<figure class="chart"><figcaption>Schnitt der letzten ${tl.length} Spiele</figcaption><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Schnitt von ${num(v[0])} auf ${num(v[v.length - 1])}">${[lo, (lo + hi) / 2, hi].map(g => `<line x1="30" x2="${W - 14}" y1="${Y(g)}" y2="${Y(g)}"/><text x="24" y="${Y(g) + 4}">${g}</text>`).join('')}<polyline points="${v.map((a, i) => X(i).toFixed(1) + ',' + Y(a).toFixed(1)).join(' ')}"/><circle cx="${X(v.length - 1)}" cy="${Y(v[v.length - 1])}" r="4.5"/></svg></figure>`;
  }

  /* ---------- Bedienung ---------- */
  const readNames = () => { app.querySelectorAll('.plist input').forEach(i => { setup.players[+i.dataset.i] = i.value.trim() || `Spieler ${+i.dataset.i + 1}`; }); };
  const A = {
    set(b) {
      const k = b.dataset.k, v = b.dataset.v;
      if (k === 'lang' || k === 'sens') { opts[k] = k === 'sens' ? +v : v; applyOpts(); return settingsSheet(); }
      readNames(); setup[k] = k === 'start' ? +v : v; saveSetup(); home();
    },
    legs(b) { readNames(); setup.legs = Math.max(1, Math.min(11, setup.legs + +b.dataset.v)); saveSetup(); home(); },
    add(b) { readNames(); if (setup.players.length < 6) { let n = b.dataset.n, i = setup.players.length + 1; if (!n) { do { n = `Spieler ${i++}`; } while (setup.players.includes(n)); } setup.players.push(n); } saveSetup(); home(); },
    del(b) { readNames(); setup.players.splice(+b.dataset.i, 1); saveSetup(); home(); },
    shuffle() { readNames(); for (let i = setup.players.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [setup.players[i], setup.players[j]] = [setup.players[j], setup.players[i]]; } saveSetup(); home(); },
    start() {
      readNames(); const seen = {}; setup.players = setup.players.map(n => { let m = n, k = 2; while (seen[m]) m = `${n} ${k++}`; seen[m] = 1; return m; }); saveSetup();
      if (match && match.log.length) return openSheet('<h2>Laufendes Spiel verwerfen?</h2><p class="hint">Es gibt noch ein angefangenes Spiel.</p><div class="sheetbtns"><button class="go" data-act="start-new">Neues Spiel</button><button class="ghost" data-act="resume">Altes fortsetzen</button></div>');
      A['start-new']();
    },
    'start-new'() { closeSheet(true); match = null; store.set('match', null); setup.input === 'camera' ? cameraScreen('home') : startMatch(); },
    resume() { closeSheet(true); begin(); if (state.legWinner !== null) winSheet(); },
    install() { installEvt && installEvt.prompt(); },
    home, stats() { statsScreen(); }, settings() { settingsSheet(); },
    'stat-player'(b) { const y = scrollY; statPlayer = b.dataset.n; statsScreen(); scrollTo(0, y); },
    wipe() { openSheet('<h2>Ganze Statistik löschen?</h2><p class="hint">Alle Spiele auf diesem Handy gehen verloren. Das lässt sich nicht rückgängig machen.</p><div class="sheetbtns"><button class="go danger" data-act="wipe-yes">Löschen</button><button class="ghost" data-act="close-sheet">Behalten</button></div>'); },
    'wipe-yes'() { store.set('history', null); closeSheet(true); statsScreen(); },
    'cam-back'() { camFrom === 'game' && match ? begin() : home(); },
    async 'cam-flip'() { opts.facing = opts.facing === 'environment' ? 'user' : 'environment'; applyOpts(); cam.close(); cameraScreen(camFrom); },
    'cam-find'() { cam.live && findBoard(); },
    'cam-snap'() { if (!cam.live) return; const r = cam.snap(pts); if (r.score > 15) { pts = r.pts; drawNet(); camText(); } else camText('Das Netz liegt noch zu weit daneben. Zieh die vier Punkte näher an ihre Stellen.'); },
    'cam-ok'() { store.set('calib', { pts, w: cam.size[0], h: cam.size[1], facing: opts.facing }); Sound.play('ready'); if (camFrom === 'game' && match) { match.camera = true; begin(); } else startMatch(); },
    'cam-skip'() { cam.close(); if (camFrom === 'game' && match) { match.camera = false; camState = 'off'; begin(); } else { camState = 'off'; startMatch(false); } },
    'cam-open'() { clearTimeout(advanceTimer); Sound.hush(); cameraScreen('game'); },
    'toggle-pad'() { pad = !pad; render(); },
    mult(b) { mult = mult === +b.dataset.v ? 1 : +b.dataset.v; if (editing !== null) $('#editpad').innerHTML = padHTML('editpad'); else render(); },
    pad(b) { const s = +b.dataset.s, m = s ? (s === 25 ? Math.min(mult, 2) : mult) : 0; mult = 1; throwDart({ s, m }, false); },
    editpad(b) { const s = +b.dataset.s, m = s ? (s === 25 ? Math.min(mult, 2) : mult) : 0, o = state.matchWinner !== null; Game.editDart(match, editing, { s, m }); afterEdit(o); },
    alt(b) { const o = state.matchWinner !== null; Game.editDart(match, editing, { s: +b.dataset.s, m: +b.dataset.m }); afterEdit(o); },
    remove() { const o = state.matchWinner !== null; Game.removeDart(match, editing); afterEdit(o); },
    edit(b) { clearTimeout(advanceTimer); editSheet(+b.dataset.i); },
    'edit-empty'() { if (!state.turn.over) { pad = true; render(); } },
    undo, next() { const won = state.legWinner !== null; closeSheet(true); nextPlayer(true); if (won) hits = []; },
    rematch() { closeSheet(true); const c = match.cfg, camOn = match.camera, pl = c.players.slice(1).concat(c.players[0]); const silent = cam.det && cam.det.darts > 0; match = Game.newMatch({ ...c, players: pl }); match.camera = camOn; store.set('match', match); hits = []; state = Game.compute(match); gameScreen(); if (camOn && cam.det) silent ? cam.det.wait(true) : cam.det.resume(); announceTurn(); },
    finish() { closeSheet(true); match = null; store.set('match', null); home(); },
    quit() { clearTimeout(advanceTimer); if (!match.log.length) return A.discard(); openSheet('<h2>Spiel beenden?</h2><p class="hint">Gespeichert taucht es in der Statistik auf, ohne Sieger.</p><div class="sheetbtns"><button class="go" data-act="later">Später weiterspielen</button><button class="ghost" data-act="save-quit">Beenden und speichern</button><button class="ghost" data-act="discard">Verwerfen</button></div>'); },
    later() { closeSheet(true); home(); },
    'save-quit'() { if (!state.turn.closed && state.turn.darts.length) { Game.next(match); commit(); } saveHistory(); A.finish(); },
    discard() { A.finish(); },
    opt(b) { opts[b.dataset.k] = !opts[b.dataset.k]; applyOpts(); if (!opts.voice) Sound.hush(); settingsSheet(); },
    soundtest() { Sound.play('triple'); Sound.say(`${Sound.words().turn(140)} ${Sound.words().rest(121)}`, { flush: true, delay: 600 }); },
    'close-sheet'() { closeSheet(); }
  };
  document.addEventListener('click', e => { const b = e.target.closest('[data-act]'); if (!b || b.disabled) return; Sound.unlock(); const f = A[b.dataset.act]; if (f) f(b); });
  document.addEventListener('change', e => { if (e.target.matches('.plist input')) { readNames(); saveSetup(); } if (e.target.id === 'vol') { opts.volume = +e.target.value; applyOpts(); Sound.play('hit'); } });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') closeSheet(); if (e.key === 'Enter' && e.target.matches('.plist input')) e.target.blur(); });
  addEventListener('beforeinstallprompt', e => { e.preventDefault(); installEvt = e; if (screen === 'home') { readNames(); home(); } });
  if ('serviceWorker' in navigator && isSecureContext) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  home();
})();
