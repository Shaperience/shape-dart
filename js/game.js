/* Spiellogik: reine Funktionen, kein DOM. Ein Match ist eine Liste von Ereignissen,
   der Spielstand wird daraus immer neu berechnet. Dadurch sind Korrekturen und Undo trivial. */
(function (root) {
  'use strict';
  const ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
  const value = d => d.s * d.m;
  const label = d => {
    if (!d || !d.m || !d.s) return 'Miss';
    if (d.s === 25) return d.m === 2 ? 'Bull' : '25';
    return (d.m === 3 ? 'T' : d.m === 2 ? 'D' : '') + d.s;
  };

  /* ---------- Checkout-Hilfe ---------- */
  const ALL = [];
  for (let s = 20; s >= 1; s--) for (const m of [3, 1, 2]) ALL.push({ s, m });
  ALL.push({ s: 25, m: 1 }, { s: 25, m: 2 });

  const validOut = (d, out) =>
    out === 'single' ? d.m > 0 :
    out === 'double' ? d.m === 2 :
    out === 'triple' ? d.m === 3 :
    d.m === 2 || d.m === 3; // master

  // kleinster Rest, der noch nicht überworfen ist
  const minRest = out => out === 'single' ? 1 : out === 'triple' ? 3 : 2;

  const DOUBLE_COST = { 20: 20, 16: 20, 18: 22, 12: 22, 8: 22, 10: 22, 14: 23, 4: 23, 6: 24, 2: 25 };
  function cost(d, final) {
    if (d.s === 25) return d.m === 1 ? 16 : final ? 60 : 64;
    if (d.m === 1) return 10 + (20 - d.s) * 0.05;
    if (d.m === 3) return 20 + (20 - d.s) * 0.6;
    if (!final) return 34;
    return DOUBLE_COST[d.s] || (d.s % 2 ? 29 : 25);
  }
  const PER_DART = 25;

  const memo = {};
  function best(rest, n, out) {
    if (n <= 0 || rest <= 0 || rest > 60 * n) return null;
    const key = out + rest + '/' + n;
    if (key in memo) return memo[key];
    let b = null;
    for (const d of ALL) {
      const v = value(d);
      if (v === rest && validOut(d, out)) {
        const c = cost(d, true) + PER_DART;
        if (!b || c < b.cost) b = { cost: c, path: [d] };
      } else if (n > 1 && rest - v >= minRest(out)) {
        const sub = best(rest - v, n - 1, out);
        if (sub) {
          const c = cost(d, false) + PER_DART + sub.cost;
          if (!b || c < b.cost) b = { cost: c, path: [d].concat(sub.path) };
        }
      }
    }
    return (memo[key] = b);
  }
  const checkout = (rest, n, out) => { const b = best(rest, n, out); return b ? b.path : null; };

  // Stellwürfe: wenn in dieser Aufnahme kein Finish geht, möglichst gut für die nächste hinlegen
  const SETUP = ALL.filter(d => d.m === 1 || (d.m === 3 && d.s >= 15));
  const setupMemo = {};
  function setupBest(rest, n, out) {
    if (n === 0) {
      const c = best(rest, 3, out);
      return { cost: c ? c.cost : 200 + rest * 0.5, path: [] };
    }
    const key = out + rest + '/' + n;
    if (setupMemo[key]) return setupMemo[key];
    let b = null;
    for (const d of SETUP) {
      const r = rest - value(d);
      if (r < minRest(out)) continue;
      const sub = setupBest(r, n - 1, out);
      const c = (d.m === 3 ? 6 + (20 - d.s) * 0.4 : d.s === 25 ? 5 : 1 + (20 - d.s) * 0.02) + sub.cost;
      if (!b || c < b.cost) b = { cost: c, path: [d].concat(sub.path) };
    }
    return (setupMemo[key] = b || { cost: 999, path: [] });
  }
  /* -> {type:'finish'|'setup'|'score', path:[...]} */
  function advise(rest, n, out) {
    if (n <= 0 || rest <= 0) return null;
    const f = checkout(rest, n, out);
    if (f) return { type: 'finish', path: f };
    if (rest > 170 + 60 * n) return { type: 'score', path: Array(n).fill({ s: 20, m: 3 }) };
    return { type: 'setup', path: setupBest(rest, n, out).path };
  }

  /* ---------- Spielstand ---------- */
  function newMatch(cfg) {
    return { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), date: Date.now(), cfg, log: [] };
  }
  const freshStats = () => ({
    darts: 0, points: 0, f9d: 0, f9p: 0, high: 0, s60: 0, s100: 0, s140: 0, s180: 0,
    coTry: 0, coHit: 0, bestCo: 0, legs: 0, bestLeg: 0, t: 0, d: 0, bull: 0, t20: 0, thrown: 0
  });

  function compute(match) {
    const { cfg, log } = match;
    const n = cfg.players.length;
    const st = {
      leg: 0, legStarter: 0, current: 0, matchWinner: null, legWinner: null,
      players: cfg.players.map(p => ({
        name: p.name, rest: cfg.start, open: cfg.in !== 'double', legs: 0, turnsInLeg: 0, legDarts: 0,
        last: null, history: [], stats: freshStats()
      })),
      turn: null, lastTurn: null
    };
    const startTurn = () => {
      const p = st.players[st.current];
      st.turn = { player: st.current, darts: [], idx: [], startRest: p.rest, startOpen: p.open, score: 0, over: null };
    };
    const closeTurn = () => { // Aufnahme abrechnen
      const t = st.turn, p = st.players[t.player], s = p.stats;
      const used = t.over === 'win' ? t.darts.length : 3;
      const pts = t.over === 'bust' ? 0 : t.score;
      s.darts += used; s.points += pts; s.thrown += t.darts.length;
      if (p.turnsInLeg < 3) { s.f9d += used; s.f9p += pts; }
      p.turnsInLeg++; p.legDarts += used; p.last = pts; p.history.push(pts);
      s.high = Math.max(s.high, pts);
      if (pts === 180) s.s180++; else if (pts >= 140) s.s140++; else if (pts >= 100) s.s100++; else if (pts >= 60) s.s60++;
      if (t.over === 'win') {
        s.coHit++; s.legs++; p.legs++;
        s.bestCo = Math.max(s.bestCo, t.startRest);
        s.bestLeg = s.bestLeg ? Math.min(s.bestLeg, p.legDarts) : p.legDarts;
      }
      t.closed = true; st.lastTurn = t;
    };
    const nextTurn = () => {
      if (st.legWinner !== null) {
        st.leg++; st.legWinner = null;
        st.legStarter = (st.legStarter + 1) % n;
        st.current = st.legStarter;
        st.players.forEach(p => { p.rest = cfg.start; p.open = cfg.in !== 'double'; p.turnsInLeg = 0; p.legDarts = 0; p.last = null; p.history = []; });
      } else {
        if (!st.turn.closed) closeTurn();
        st.current = (st.current + 1) % n;
      }
      startTurn();
    };
    startTurn();
    log.forEach((e, i) => {
      if (st.matchWinner !== null) return;
      if (e.next) { nextTurn(); return; }
      if (st.turn.over) nextTurn();
      const t = st.turn, p = st.players[t.player], s = p.stats, v = value(e);
      t.darts.push(e); t.idx.push(i);
      if (e.m === 3) s.t++; if (e.m === 2 && e.s !== 25) s.d++;
      if (e.s === 25 && e.m) s.bull++; if (e.s === 20 && e.m === 3) s.t20++;
      if (!p.open && e.m === 2) p.open = true;
      if (p.open) {
        if (best(p.rest, 1, cfg.out)) s.coTry++;
        const r = p.rest - v;
        if (r === 0 && validOut(e, cfg.out)) { p.rest = 0; t.score += v; t.over = 'win'; }
        else if (r < minRest(cfg.out) && v > 0) { t.over = 'bust'; t.bustScore = t.score + v; p.rest = t.startRest; p.open = t.startOpen; }
        else { p.rest = r; t.score += v; }
      }
      if (!t.over && t.darts.length === 3) t.over = 'full';
      if (t.over) closeTurn();
      if (t.over === 'win') {
        st.legWinner = t.player;
        if (p.legs >= cfg.legs) st.matchWinner = t.player;
      }
    });
    const cur = st.players[st.current];
    st.advice = st.turn.over ? null :
      !cur.open ? { type: 'open', path: [{ s: 20, m: 2 }] } : advise(cur.rest, 3 - st.turn.darts.length, cfg.out);
    return st;
  }

  const addDart = (m, d) => { m.log.push({ s: d.s, m: d.m, ...(d.x !== undefined ? { x: Math.round(d.x), y: Math.round(d.y) } : {}), ...(d.unsure ? { unsure: 1 } : {}) }); };
  const next = m => { m.log.push({ next: 1 }); };
  const undo = m => m.log.pop();
  // Dart der aktuellen Aufnahme ändern; danach überzählige Darts (z.B. nach Bust) verwerfen
  function editDart(m, i, d) {
    const t = compute(m).turn, at = t.idx[i];
    if (at === undefined) return;
    const rest = m.log.splice(at);
    const queue = [{ s: d.s, m: d.m }].concat(rest.slice(1).filter(e => !e.next));
    for (const e of queue) { m.log.push(e); if (compute(m).turn.over) break; }
  }
  const removeDart = (m, i) => { const at = compute(m).turn.idx[i]; if (at !== undefined) m.log.splice(at, 1); };

  const avg = s => s.darts ? s.points / s.darts * 3 : 0;
  const avg9 = s => s.f9d ? s.f9p / s.f9d * 3 : 0;
  const coRate = s => s.coTry ? s.coHit / s.coTry * 100 : 0;
  function merge(list) {
    const r = freshStats();
    list.forEach(s => Object.keys(r).forEach(k => {
      if (k === 'high' || k === 'bestCo') r[k] = Math.max(r[k], s[k] || 0);
      else if (k === 'bestLeg') r[k] = r[k] && s[k] ? Math.min(r[k], s[k]) : (r[k] || s[k] || 0);
      else r[k] += s[k] || 0;
    }));
    return r;
  }

  root.Game = { ORDER, value, label, checkout, advise, newMatch, compute, addDart, next, undo, editDart, removeDart, avg, avg9, coRate, merge, validOut, minRest };
})(globalThis);
