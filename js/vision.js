/* Darterkennung mit einer Kamera.
   Prinzip: Board per Homographie entzerren, Bild vor/nach dem Wurf vergleichen,
   im Differenzbild den Dart als Linie finden und dessen board-seitiges Ende (die Spitze) werten.
   Board-Koordinaten in mm, Ursprung = Bull, x nach rechts, y nach unten. */
(function (root) {
  'use strict';
  const ORDER = [20, 1, 18, 4, 13, 6, 10, 15, 2, 17, 3, 19, 7, 16, 8, 11, 14, 9, 12, 5];
  const R = { bull: 6.35, outer: 15.9, t0: 99, t1: 107, d0: 162, d1: 170 };
  const rad = Math.PI / 180;
  const polar = (r, deg) => [r * Math.sin(deg * rad), -r * Math.cos(deg * rad)];
  // Kalibrierpunkte: äußerer Doppeldraht an den Grenzen 20|1, 6|10, 3|19, 11|14
  const ANCHORS = [9, 99, 189, 279].map(a => polar(R.d1, a));

  function scoreAt(x, y) {
    const r = Math.hypot(x, y);
    if (r <= R.bull) return { s: 25, m: 2 };
    if (r <= R.outer) return { s: 25, m: 1 };
    if (r > R.d1) return { s: 0, m: 0 };
    const a = (Math.atan2(x, -y) / rad + 369) % 360;
    return { s: ORDER[Math.floor(a / 18) % 20], m: r >= R.d0 ? 2 : r >= R.t0 && r <= R.t1 ? 3 : 1 };
  }

  /* ---------- Homographie ---------- */
  function homography(src, dst) { // 4 Punktpaare, h33 = 1
    const A = [];
    for (let i = 0; i < 4; i++) {
      const [x, y] = src[i], [u, v] = dst[i];
      A.push([x, y, 1, 0, 0, 0, -u * x, -u * y, u], [0, 0, 0, x, y, 1, -v * x, -v * y, v]);
    }
    for (let c = 0; c < 8; c++) {
      let p = c;
      for (let r = c + 1; r < 8; r++) if (Math.abs(A[r][c]) > Math.abs(A[p][c])) p = r;
      if (Math.abs(A[p][c]) < 1e-9) return null;
      [A[c], A[p]] = [A[p], A[c]];
      for (let r = 0; r < 8; r++) if (r !== c) {
        const f = A[r][c] / A[c][c];
        if (f) for (let k = c; k < 9; k++) A[r][k] -= f * A[c][k];
      }
    }
    const h = A.map((row, i) => row[8] / row[i]);
    h.push(1);
    return h;
  }
  const apply = (h, x, y) => { const w = h[6] * x + h[7] * y + h[8]; return [(h[0] * x + h[1] * y + h[2]) / w, (h[3] * x + h[4] * y + h[5]) / w]; };
  function invert(m) {
    const [a, b, c, d, e, f, g, h, i] = m;
    const A = e * i - f * h, B = f * g - d * i, C = d * h - e * g, det = a * A + b * B + c * C;
    return [A, c * h - b * i, b * f - c * e, B, a * i - c * g, c * d - a * f, C, b * g - a * h, a * e - b * d].map(v => v / det);
  }

  /* Kamerapose: liefert, wohin ein senkrecht steckender Dart im Bild zeigt */
  function makeView(pts, cam) { // pts: 4 Ankerpunkte in Bildpixeln; cam: {f,cx,cy}
    const H = homography(ANCHORS, pts);
    if (!H) return null;
    const Hi = invert(H), { f, cx, cy } = cam;
    const col = k => [(H[k] - cx * H[6 + k]) / f, (H[3 + k] - cy * H[6 + k]) / f, H[6 + k]];
    let r1 = col(0), r2 = col(1), t = col(2);
    const len = v => Math.hypot(v[0], v[1], v[2]);
    const k = 2 / (len(r1) + len(r2)) * (t[2] < 0 ? -1 : 1);
    r1 = r1.map(v => v * k); r2 = r2.map(v => v * k); t = t.map(v => v * k);
    const n = [r1[1] * r2[2] - r1[2] * r2[1], r1[2] * r2[0] - r1[0] * r2[2], r1[0] * r2[1] - r1[1] * r2[0]];
    const nl = len(n); for (let i = 0; i < 3; i++) n[i] /= nl;
    const project = (x, y, z) => { // z = Abstand vor dem Board
      const p = [0, 1, 2].map(i => r1[i] * x + r2[i] * y - n[i] * z + t[i]);
      return [cx + f * p[0] / p[2], cy + f * p[1] / p[2]];
    };
    const tilt = Math.acos(Math.min(1, Math.abs(n[0] * t[0] + n[1] * t[1] + n[2] * t[2]) / len(t))) / rad;
    const c = apply(H, 0, 0), cn = apply(H, 0, 10), cw = apply(H, 10, 0);
    const pxmm = Math.max(Math.hypot(cn[0] - c[0], cn[1] - c[1]), Math.hypot(cw[0] - c[0], cw[1] - c[1])) / 10;
    let area = 0; // projizierte Boardfläche
    for (let i = 0, N = 40; i < N; i++) {
      const p = apply(H, ...polar(R.d1, i * 360 / N)), q = apply(H, ...polar(R.d1, (i + 1) * 360 / N));
      area += (p[0] * q[1] - q[0] * p[1]) / 2;
    }
    return { H, Hi, project, tilt, pxmm, area: Math.abs(area), dist: len(t), toBoard: (x, y) => apply(Hi, x, y), toImage: (x, y) => apply(H, x, y) };
  }

  /* ---------- Board finden und einrasten ---------- */
  // grob = Ringmitte (großer Fangbereich), fein = knapp neben den Drähten (genaue Lage)
  function makeSamples(das, on, off) {
    const L = [];
    ORDER.forEach((_, i) => {
      for (const da of das) {
        for (const r of on) L.push([...polar(r, i * 18 + da), i % 2 === 0 ? 1 : 2]);
        for (const r of off) L.push([...polar(r, i * 18 + da), 0]);
      }
    });
    L.norm = 20 * das.length * on.length;
    return L;
  }
  const COARSE = makeSamples([-6.5, 0, 6.5], [103, 166], [93, 113, 156, 177]);
  const FINE = makeSamples([-8.4, -4, 0, 4, 8.4], [100, 106, 163, 169], [98, 108, 161, 171]);
  const redness = (r, g, b) => r - Math.max(g, b);
  const greenness = (r, g, b) => Math.min(g, b + 40) - r;
  function fitScore(img, pts, set = COARSE) {
    const H = homography(ANCHORS, pts);
    if (!H) return -1e9;
    const { data, width: W, height: h } = img;
    let sum = 0;
    for (const [x, y, t] of set) {
      const p = apply(H, x, y), px = Math.floor(p[0]), py = Math.floor(p[1]), fx = p[0] - px, fy = p[1] - py;
      if (!(px >= 0 && py >= 0 && px < W - 1 && py < h - 1)) { sum -= 30; continue; }
      const i = (py * W + px) * 4, j = i + W * 4, k00 = (1 - fx) * (1 - fy), k10 = fx * (1 - fy), k01 = (1 - fx) * fy, k11 = fx * fy;
      const q = c => data[i + c] * k00 + data[i + 4 + c] * k10 + data[j + c] * k01 + data[j + 4 + c] * k11;
      const R_ = q(0), G_ = q(1), B_ = q(2), a = redness(R_, G_, B_), g = greenness(R_, G_, B_);
      const ca = Math.max(-60, Math.min(60, a)), cg = Math.max(-60, Math.min(60, g));
      sum += t === 1 ? ca - Math.max(0, cg) : t === 2 ? cg - Math.max(0, ca) : -0.5 * Math.max(0, ca, cg);
    }
    return sum / set.norm; // ~ mittlere Farbtrennung je Ringsegment
  }
  function refine(img, pts, step0) {
    const g = climb(img, pts, step0, 1, COARSE), f = climb(img, g.pts, 2, 0.12, FINE);
    return { pts: f.pts, score: g.score, fine: f.score };
  }
  function climb(img, pts, step0, stop, set) {
    let p = pts.map(q => q.slice()), s = fitScore(img, p, set);
    for (let step = step0; step >= stop; step *= 0.6) {
      for (let it = 0; it < 12; it++) {
        let better = false;
        const moves = [];
        for (let i = 0; i < 4; i++) for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) moves.push(q => { q[i][0] += dx * step; q[i][1] += dy * step; });
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) moves.push(q => q.forEach(c => { c[0] += dx * step; c[1] += dy * step; }));
        for (const k of [1, -1]) { // Drehen und Skalieren um die Mitte
          const a = k * step / 150;
          moves.push(q => { const m = mid(q); q.forEach(c => { const x = c[0] - m[0], y = c[1] - m[1]; c[0] = m[0] + x - y * a; c[1] = m[1] + y + x * a; }); });
          moves.push(q => { const m = mid(q); q.forEach(c => { c[0] += (c[0] - m[0]) * a; c[1] += (c[1] - m[1]) * a; }); });
        }
        for (const mv of moves) {
          const q = p.map(c => c.slice()); mv(q);
          const ns = fitScore(img, q, set);
          if (ns > s + 1e-4) { s = ns; p = q; better = true; }
        }
        if (!better) break;
      }
    }
    return { pts: p, score: s };
  }
  const mid = q => [(q[0][0] + q[1][0] + q[2][0] + q[3][0]) / 4, (q[0][1] + q[1][1] + q[2][1] + q[3][1]) / 4];

  // Ohne Vorgabe: rot-grüne Ringe suchen, Ellipse schätzen, dann einrasten. 20 muss oben sein.
  function findBoard(img) {
    const { data, width: W, height: h } = img, step = Math.max(2, Math.round(Math.max(W, h) / 320));
    let P = [];
    for (let y = 0; y < h; y += step) for (let x = 0; x < W; x += step) {
      const i = (y * W + x) * 4, r = data[i], g = data[i + 1], b = data[i + 2];
      if (redness(r, g, b) > 38 || greenness(r, g, b) > 22) P.push([x, y]);
    }
    if (P.length < 60) return null;
    let e;
    const stat = L => {
      let mx = 0, my = 0; for (const p of L) { mx += p[0]; my += p[1]; } mx /= L.length; my /= L.length;
      let a = 0, b = 0, c = 0; for (const p of L) { const x = p[0] - mx, y = p[1] - my; a += x * x; b += x * y; c += y * y; }
      return { mx, my, a: a / L.length, b: b / L.length, c: c / L.length };
    };
    for (let k = 0; k < 4; k++) { // Ausreißer im Hintergrund abwerfen
      e = stat(P);
      const det = e.a * e.c - e.b * e.b; if (det <= 1) return null;
      const keep = P.filter(p => { const x = p[0] - e.mx, y = p[1] - e.my; return (e.c * x * x - 2 * e.b * x * y + e.a * y * y) / det < 7; });
      if (keep.length < 60) return null;
      if (keep.length === P.length) break;
      P = keep;
    }
    // Startlagen: Kreisringe mit verschiedener Perspektive so abbilden, dass Schwerpunkt und Streuung passen
    const root2 = (a, b, c) => { const q = Math.sqrt(Math.max(1e-9, a * c - b * b)), t = Math.sqrt(a + c + 2 * q); return [(a + q) / t, b / t, (c + q) / t]; };
    const M = root2(e.a, e.b, e.c), dir = 0.5 * Math.atan2(2 * e.b, e.a - e.c) + Math.PI / 2; // kurze Achse = Kipprichtung
    const starts = [];
    for (const mag of [0, 0.0006, -0.0006, 0.0012, -0.0012]) {
      const u = Math.cos(dir) * mag, v = Math.sin(dir) * mag, Q = [];
      let sw = 0, mx = 0, my = 0;
      for (const r of [103, 166]) for (let a = 0; a < 360; a += 6) {
        const [x, y] = polar(r, a), w = 1 + u * x + v * y, k = r / (w * w * w);
        Q.push([x / w, y / w, k]); sw += k; mx += k * x / w; my += k * y / w;
      }
      mx /= sw; my /= sw;
      let a = 0, b = 0, c = 0; for (const [x, y, k] of Q) { const X = x - mx, Y = y - my; a += k * X * X; b += k * X * Y; c += k * Y * Y; }
      const N = root2(a / sw, b / sw, c / sw), dn = N[0] * N[2] - N[1] * N[1];
      for (const rot of [0, -18, 18, -9, 9, -27, 27]) for (const sc of [0.94, 1, 1.06]) {
        const co = Math.cos(rot * rad), si = Math.sin(rot * rad);
        const pts = ANCHORS.map(([x0, y0]) => {
          const x = co * x0 - si * y0, y = si * x0 + co * y0, w = 1 + u * x + v * y, X = x / w - mx, Y = y / w - my;
          const g = (N[2] * X - N[1] * Y) / dn * sc, h = (N[0] * Y - N[1] * X) / dn * sc;
          return [e.mx + M[0] * g + M[1] * h, e.my + M[1] * g + M[2] * h];
        });
        starts.push({ pts, rot, s: fitScore(img, pts) });
      }
    }
    starts.sort((a, b) => b.s - a.s);
    let top = null;
    for (const st of starts.slice(0, 9)) {
      const r = climb(img, st.pts, 10, 1, COARSE);
      // Drehungen um ganze Farbperioden (36°) sehen gleich aus: die aufrechte Lage bevorzugen
      const h = homography(ANCHORS, r.pts); if (!h) continue;
      const p0 = apply(h, 0, 100), p1 = apply(h, 0, -100), lean = Math.abs(Math.atan2(p1[0] - p0[0], p0[1] - p1[1]));
      const v = r.score - lean * 6;
      if (!top || v > top.v) top = { ...r, v };
      if (r.score > 40 && lean < 12 * rad) break;
    }
    if (top) top = refine(img, top.pts, 3);
    return top && top.score > 22 ? top : null;
  }

  /* ---------- Differenzbild ---------- */
  // Referenz als Min/Max der 3x3-Nachbarschaft: leichtes Wackeln an Drähten fällt so heraus
  function makeRef(img) {
    const { data, width: W, height: H } = img, lo = new Uint8ClampedArray(W * H * 3), hi = new Uint8ClampedArray(W * H * 3);
    const tl = new Uint8ClampedArray(W * H * 3), th = new Uint8ClampedArray(W * H * 3);
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = y * W + x, l = x ? i - 1 : i, r = x < W - 1 ? i + 1 : i;
      for (let c = 0; c < 3; c++) {
        const a = data[l * 4 + c], b = data[i * 4 + c], d = data[r * 4 + c];
        tl[i * 3 + c] = a < b ? (a < d ? a : d) : (b < d ? b : d);
        th[i * 3 + c] = a > b ? (a > d ? a : d) : (b > d ? b : d);
      }
    }
    for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) {
      const i = (y * W + x) * 3, u = y ? i - W * 3 : i, d = y < H - 1 ? i + W * 3 : i;
      for (let c = 0; c < 3; c++) {
        lo[i + c] = Math.min(tl[u + c], tl[i + c], tl[d + c]);
        hi[i + c] = Math.max(th[u + c], th[i + c], th[d + c]);
      }
    }
    return { data: new Uint8ClampedArray(data), lo, hi, width: W, height: H };
  }
  // Belichtungsregelung des Handys ausgleichen
  function gains(ref, img) {
    const g = [1, 1, 1], n = ref.width * ref.height;
    for (let c = 0; c < 3; c++) {
      const q = [];
      for (let i = 97; i < n; i += 211) { const a = ref.data[i * 4 + c], b = img.data[i * 4 + c]; if (a > 40 && a < 245 && b > 10 && b < 250) q.push(a / b); }
      if (q.length > 40) { q.sort((a, b) => a - b); g[c] = Math.max(0.6, Math.min(1.7, q[q.length >> 1])); }
    }
    return g;
  }
  function diff(ref, img) {
    const W = ref.width, H = ref.height, n = W * H, d = new Uint8ClampedArray(n), raw = new Uint8ClampedArray(n), g = gains(ref, img), D = img.data;
    for (let i = 0; i < n; i++) {
      let m = 0, dark = 0, direct = 0;
      for (let c = 0; c < 3; c++) {
        const v = D[i * 4 + c] * g[c], lo = ref.lo[i * 3 + c], hi = ref.hi[i * 3 + c], e = v < lo ? lo - v : v > hi ? v - hi : 0;
        if (e > m) m = e;
        const q = Math.abs(v - ref.data[i * 4 + c]); if (q > direct) direct = q;
        if (v < lo) dark++;
      }
// raw dient nur dem Suchlauf entlang der Dartachse: ohne Schattenfilter (graue Spitzen sehen auf hellem Feld wie
      // Schatten aus) und mit direktem Vergleich (an Drähten verschluckt die Nachbarschaft die Spitze)
      raw[i] = Math.max(m, direct * 0.42);
      if (m > 10 && dark === 3) { // Schatten: alle Kanäle gleichmäßig dunkler
        const a = (D[i * 4] * g[0] + 4) / (ref.data[i * 4] + 4), b = (D[i * 4 + 1] * g[1] + 4) / (ref.data[i * 4 + 1] + 4), c = (D[i * 4 + 2] * g[2] + 4) / (ref.data[i * 4 + 2] + 4);
        const mn = Math.min(a, b, c), mx = Math.max(a, b, c);
        if (mn > 0.42 && mx - mn < 0.15) m *= 0.12;
      }
      d[i] = m;
    }
    return { d, raw, W, H, g };
  }

  const HIGH = 30, LOW = 15;
  function maskOf(D, thr) {
    const { d, W, H } = D, out = [], seen = new Uint8Array(W * H), stack = [];
    for (let i = 0; i < d.length; i++) if (d[i] >= thr && !seen[i]) { // Zusammenhang, Krümel weg
      const comp = []; stack.push(i); seen[i] = 1;
      while (stack.length) {
        const j = stack.pop(); comp.push(j);
        const x = j % W, y = (j / W) | 0;
        for (let yy = Math.max(0, y - 1); yy <= Math.min(H - 1, y + 1); yy++) for (let xx = Math.max(0, x - 1); xx <= Math.min(W - 1, x + 1); xx++) {
          const k = yy * W + xx; if (!seen[k] && d[k] >= thr) { seen[k] = 1; stack.push(k); }
        }
      }
      if (comp.length >= 8) for (const j of comp) out.push(j);
    }
    return out;
  }

  let seed = 7;
  const rnd = () => (seed = (seed * 16807) % 2147483647) / 2147483647;

  /* Einen Dart in den Maskenpixeln finden -> Spitze in Bild- und Boardkoordinaten */
  function fitDart(D, mask, view, usual) { // usual: übliche sichtbare Länge bisheriger Darts
    if (mask.length < 25) return null;
    const { d, raw, W, H } = D, px = view.pxmm;
    const pts = [];
    const stride = Math.max(1, Math.floor(mask.length / 700));
    for (let i = (rnd() * stride) | 0; i < mask.length; i += stride) pts.push([mask[i] % W, (mask[i] / W) | 0]);
    const outward = (x, y) => { // Bildrichtung vom Board weg an dieser Stelle
      const b = view.toBoard(x, y), a = view.project(b[0], b[1], 0), e = view.project(b[0], b[1], 120);
      return [e[0] - a[0], e[1] - a[1]];
    };
    let bestS = 0, line = null;
    const band = Math.max(2, 3.2 * px);
    for (let k = 0; k < 420; k++) {
      const a = pts[(rnd() * pts.length) | 0], b = pts[(rnd() * pts.length) | 0];
      let dx = b[0] - a[0], dy = b[1] - a[1]; const l = Math.hypot(dx, dy);
      if (l < 12 * px) continue;
      dx /= l; dy /= l;
      const o = outward(a[0], a[1]), ol = Math.hypot(o[0], o[1]), c = (dx * o[0] + dy * o[1]) / ol;
      if (Math.abs(c) < 0.8) continue; // Darts stecken höchstens ~35° schief
      if (c < 0) { dx = -dx; dy = -dy; }
      const cw = c * c;
      const reach = ol * 1.75; // max. sichtbare Dartlänge
      let s = 0;
      for (const p of pts) {
        const ux = p[0] - a[0], uy = p[1] - a[1], along = ux * dx + uy * dy, off = Math.abs(ux * dy - uy * dx);
        if (off < band && Math.abs(along) < reach) s += 1 - 0.6 * off / band;
      }
      s *= cw; if (s > bestS) { bestS = s; line = { x: a[0], y: a[1], dx, dy, reach }; }
    }
    if (!line) return null;
    for (let it = 0; it < 3; it++) { // gewichtete Ausgleichsgerade
      let sw = 0, mx = 0, my = 0; const In = [], b = band * (it < 2 ? 1 : 0.7);
      for (const i of mask) {
        const x = i % W, y = (i / W) | 0, ux = x - line.x, uy = y - line.y, al = ux * line.dx + uy * line.dy, off = ux * line.dy - uy * line.dx;
        if (Math.abs(off) < b && Math.abs(al) < line.reach) { const w = d[i]; In.push([x, y, w]); sw += w; mx += w * x; my += w * y; }
      }
      if (In.length < 15) return null;
      mx /= sw; my /= sw;
      let a = 0, c = 0, e = 0; for (const [x, y, w] of In) { const u = x - mx, v = y - my; a += w * u * u; c += w * u * v; e += w * v * v; }
      const th = 0.5 * Math.atan2(2 * c, a - e); let dx = Math.cos(th), dy = Math.sin(th);
      if (dx * line.dx + dy * line.dy < 0) { dx = -dx; dy = -dy; }
      line = { ...line, x: mx, y: my, dx, dy };
    }
    // Profil entlang der Achse: von der Mitte Richtung Board laufen, bis nichts mehr kommt
    const at = (x, y) => { x = Math.round(x); y = Math.round(y); return x < 0 || y < 0 || x >= W || y >= H ? 0 : raw[y * W + x]; };
    const hw = Math.max(1.5, 2 * px);
    const prof = u => { let m = 0, o = 0, w = 0; for (let v = -hw; v <= hw; v += 0.5) { const q = at(line.x + line.dx * u - line.dy * v, line.y + line.dy * u + line.dx * v); if (q > m) m = q; o += q * v; w += q; } return [m, w ? o / w : 0]; };
    // Schaft und dunkles Barrel verschwinden oft vor dunklen Feldern: solange der Dart noch zu kurz ist,
    // große Lücken überspringen, am vollständigen Dart nur noch kleine.
    const oc = outward(line.x, line.y), zpx = Math.hypot(oc[0], oc[1]) / 120; // Pixel je mm Abstand vom Board
    let end = 0;
    for (let u = 0, miss = 0; u < line.reach && miss < Math.max(5, 50 * zpx); u += 0.5) { if (prof(u)[0] >= HIGH) { end = u; miss = 0; } else miss += 0.5; }
    // Länge, die ein 160-mm-Dart im Bild hätte, wenn seine Spitze bei u steckt (stark perspektivisch)
    const expect = u => {
      const b = view.toBoard(line.x + line.dx * u, line.y + line.dy * u), p = view.project(b[0], b[1], 0), q = view.project(b[0], b[1], 160);
      return Math.hypot(q[0] - p[0], q[1] - p[1]);
    };
    let tip = 0, run = 0;
    for (let u = end, miss = 0; u > end - 2000; u -= 0.5) {
      const L = expect(u); if (end - u > L * 1.15 + 4) break;
      if (prof(u)[0] >= (run > 8 ? LOW : HIGH)) { run++; if (run >= 4) { tip = u; miss = 0; } }
      else { run = 0; miss += 0.5; if (miss > (end - tip < L * 0.78 ? L * 0.45 + 3 : Math.max(3, L * 0.14))) break; }
    }
    const ratio = (end - tip) / expect(tip);
    let hidden = false; // Spitze von einem anderen Dart verdeckt: auf die übliche Länge verlängern
    if (usual && ratio < usual - 0.35) { hidden = true; while (end - tip < usual * expect(tip) && end - tip < 2000) tip -= 0.5; }
    // seitliche Feinkorrektur an der Spitze
    let so = 0, n = 0; for (let u = tip; u < tip + 6 * px; u += 0.5) { const [m, o] = prof(u); if (m >= LOW) { so += o * m; n += m; } }
    const off = n && !hidden ? so / n : 0;
    const tx = line.x + line.dx * (tip + 0.5) - line.dy * off, ty = line.y + line.dy * (tip + 0.5) + line.dx * off;
    const b = view.toBoard(tx, ty);
    // wie "dartig" ist die Fläche? Anteil der Maske in einem Flight-breiten Band
    let wide = 0; const wb = 22 * px, used = new Set();
    for (const i of mask) {
      const ux = i % W - line.x, uy = ((i / W) | 0) - line.y, al = ux * line.dx + uy * line.dy, o = Math.abs(ux * line.dy - uy * line.dx);
      if (o < wb && al > tip - 4 && al < end + 60 * zpx + 4) { wide++; used.add(i); }
    }
    const o = outward(tx, ty), full = Math.hypot(o[0], o[1]) * 1.2;
    return { x: b[0], y: b[1], px: tx, py: ty, ex: line.x + line.dx * end, ey: line.y + line.dy * end, ratio: wide / mask.length, length: (end - tip) / full, seen: ratio, hidden, used };
  }

  // Wie sicher ist das Feld? Umliegende Felder im Abstand der typischen Messungenauigkeit
  function neighbours(x, y, r) {
    const me = scoreAt(x, y), seen = {}, key = q => q.s + '/' + q.m; seen[key(me)] = 1;
    const list = [];
    for (const k of [0.5, 1, 1.8, 2.8]) for (let a = 0; a < 360; a += 20) {
      const q = scoreAt(x + Math.cos(a * rad) * r * k, y + Math.sin(a * rad) * r * k);
      if (!seen[key(q)]) { seen[key(q)] = 1; list.push({ ...q, near: k }); }
    }
    return list;
  }

  /* ---------- Ablauf: wann wurde geworfen, wann gezogen ---------- */
  class Detector {
    constructor(view, on) { this.view = view; this.on = on || (() => {}); this.sens = 1; this.lens = []; this.usual = 0; this.reset(); }
    reset() { this.ref = this.empty = null; this.prev = null; this.darts = 0; this.waiting = false; this.silent = false; this.lastMove = 0; this.lastCheck = 0; this.peak = 0; this.dirty = true; this.stuck = 0; this.state = 'init'; }
    learn(f) { // Darts sind unterschiedlich lang: Median der gut sichtbaren merken
      if (f.hidden || f.seen < 0.6) return;
      this.lens.push(f.seen); if (this.lens.length > 15) this.lens.shift();
      if (this.lens.length >= 3) { const l = this.lens.slice().sort((a, b) => a - b); this.usual = l[l.length >> 1]; }
    }
    set(state) { if (state !== this.state) { this.state = state; this.on({ type: 'state', state }); } }
    // Aufnahme ist vorbei: nur noch auf das Ziehen der Darts warten
    wait(silent) { this.waiting = true; this.silent = !!silent; if (silent && !this.darts) this.waiting = false; }
    resume() { this.waiting = false; }
    motion(small) {
      const p = this.prev, d = small.data; this.prev = new Uint8ClampedArray(d);
      if (!p || p.length !== d.length) return 1;
      let c = 0; const thr = 22 / this.sens;
      for (let i = 0; i < d.length; i += 4) if (Math.abs(d[i] - p[i]) > thr || Math.abs(d[i + 1] - p[i + 1]) > thr || Math.abs(d[i + 2] - p[i + 2]) > thr) c++;
      return c / (d.length / 4);
    }
    step(small, getFull, now) {
      const m = this.motion(small);
      if (m > 0.0016) { this.lastMove = now; this.dirty = true; this.peak = Math.max(this.peak, m); if (m > 0.06) this.hand = true; if (this.ref) this.set(this.hand ? 'hand' : 'motion'); return; }
      if (now - this.lastMove < 280) return;
      if (!this.dirty && now - this.lastCheck < 900) return;
      this.lastCheck = now; this.dirty = false;
      this.evaluate(getFull(), now);
    }
    evaluate(img, now) {
      const v = this.view;
      if (!this.ref) { this.ref = this.empty = makeRef(img); this.hand = false; this.set('ready'); return; }
      const idle = () => { this.hand = false; this.stuck = 0; this.set(this.waiting ? 'pull' : 'ready'); };
      const D = diff(this.ref, img), mask = maskOf(D, HIGH / this.sens), frac = mask.length / v.area;
      const small = 0.0025;
      if (frac < small) { // nichts Neues, langsame Lichtänderung übernehmen
        this.ref = makeRef(img); if (!this.darts) this.empty = this.ref;
        if (this.waiting && !this.darts && this.hand) return this.cleared(img);
        return idle();
      }
      if (this.darts) { // Board wieder leer?
        const E = maskOf(diff(this.empty, img), HIGH / this.sens).length / v.area;
        if (E < small) {
          if (this.hand || this.waiting) return this.cleared(img);
          this.darts = 0; this.ref = this.empty = makeRef(img); this.on({ type: 'fell' }); return idle(); // Dart ist herausgefallen
        }
      }
      if (this.waiting) { this.set('pull'); return; }
      // Wird gerade gezogen? Dann sieht die geänderte Stelle wieder aus wie das leere Board
      if (this.darts) {
        const e = this.empty, g = gains(e, img); let same = 0, n = 0;
        for (let k = 0; k < mask.length; k += 3) { const i = mask[k]; n++; let ok = 1; for (let c = 0; c < 3; c++) { const q = img.data[i * 4 + c] * g[c]; if (q < e.lo[i * 3 + c] - 14 || q > e.hi[i * 3 + c] + 14) ok = 0; } same += ok; }
        if (same / n > 0.7) { this.ref = makeRef(img); this.hand && (this.waiting = true); this.set(this.waiting ? 'pull' : 'ready'); return; }
      }
      const found = []; let rest = mask;
      for (let k = 0; k < 3 - Math.min(2, this.darts); k++) { // auch zwei schnell geworfene Darts trennen
        const f = frac < 0.9 && fitDart(D, rest, v, this.usual);
        if (!f || f.length < 0.3 || f.used.size < v.area * small * 0.8) break;
        found.push(f); rest = rest.filter(i => !f.used.has(i));
        if (rest.length < v.area * 0.012) break;
      }
      const covered = 1 - rest.length / mask.length;
      if (found.length && covered > 0.72) {
        this.ref = makeRef(img); this.hand = false; this.stuck = 0; this.peak = 0;
        for (const f of found) {
          this.darts++; this.learn(f);
          const s = scoreAt(f.x, f.y), nb = neighbours(f.x, f.y, 3.6);
          this.on({ type: 'dart', s: s.s, m: s.m, x: f.x, y: f.y, px: f.px, py: f.py, ex: f.ex, ey: f.ey, unsure: f.hidden || nb.some(q => q.near <= 0.5) || covered < 0.82, alt: nb });
          if (this.waiting) break; // Aufnahme war mit diesem Dart zu Ende
        }
        return idle();
      }
      if (this.debug) this.debug({ frac, covered, n: mask.length, fits: found.length, first: fitDart(D, mask, v) });
      // ruhiges Bild, aber weder Dart noch leer: jemand steht davor oder die Kamera wurde verschoben
      this.stuck = this.stuck || now; this.set('blocked'); this.dirty = true; this.lastMove = now - 100;
      if (now - this.stuck > 7000) { this.ref = makeRef(img); if (!this.darts) this.empty = this.ref; this.on({ type: 'shifted' }); idle(); }
    }
    cleared(img) {
      const silent = this.silent, had = this.darts;
      this.darts = 0; this.waiting = false; this.silent = false; this.hand = false; this.stuck = 0;
      this.ref = this.empty = makeRef(img);
      this.set('ready');
      this.on({ type: 'cleared', silent, had });
    }
  }

  root.Vision = { ORDER, R, ANCHORS, polar, scoreAt, homography, apply, invert, makeView, fitScore, refine, findBoard, makeRef, diff, maskOf, fitDart, neighbours, Detector, HIGH, LOW };
})(globalThis);
