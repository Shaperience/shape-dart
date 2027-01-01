/* Kamera: Stream, Kalibrierung in Bildanteilen, Zuschnitt auf das Board, Taktung der Erkennung */
(function (root) {
  'use strict';
  const MAX = 960;
  const C = {
    video: null, stream: null, facing: 'environment', pts: null, det: null, running: false, timer: 0, onEvent: () => {},
    async open() {
      C.close();
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error('unsupported');
      C.stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: C.facing }, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { ideal: 30 } } });
      C.video.srcObject = C.stream; await C.video.play();
      for (let i = 0; i < 40 && !C.video.videoWidth; i++) await new Promise(r => setTimeout(r, 50));
      const tr = C.stream.getVideoTracks()[0];
      tr.addEventListener('ended', () => { if (C.stream && C.stream.getVideoTracks()[0] === tr) C.onEvent({ type: 'lost' }); });
      C.size = [C.video.videoWidth, C.video.videoHeight];
    },
    close() { C.stop(); if (C.stream) { C.stream.getTracks().forEach(t => t.stop()); C.stream = null; } if (C.video) C.video.srcObject = null; },
    get live() { return !!C.stream && C.stream.getVideoTracks().some(t => t.readyState === 'live'); },
    intrinsics(w, h) { return { f: 0.75 * Math.max(w, h), cx: w / 2, cy: h / 2 }; },
    grab(max) { // ganzes Bild, verkleinert (für die Board-Suche)
      const [w, h] = C.size, k = Math.min(1, max / Math.max(w, h)), c = document.createElement('canvas');
      c.width = Math.round(w * k); c.height = Math.round(h * k);
      const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(C.video, 0, 0, c.width, c.height);
      return { img: x.getImageData(0, 0, c.width, c.height), k };
    },
    find() { const { img, k } = C.grab(1280), r = Vision.findBoard(img); return r ? { pts: r.pts.map(p => [p[0] / k, p[1] / k]), score: r.score } : null; },
    snap(pts) { const { img, k } = C.grab(1600), r = Vision.refine(img, pts.map(p => [p[0] * k, p[1] * k]), 14); return { pts: r.pts.map(p => [p[0] / k, p[1] / k]), score: r.score }; },
    view(pts) { return Vision.makeView(pts, C.intrinsics(...C.size)); },
    /* Urteil über den Standort der Kamera */
    quality(pts) {
      const v = C.view(pts); if (!v || !isFinite(v.tilt)) return { ok: false, text: 'Die Punkte ergeben kein Board. Bitte neu setzen.' };
      const pr = C.pxPerMm(v);
      if (v.tilt < 24) return { ok: false, tilt: v.tilt, text: 'Zu frontal. Stell das Handy weiter zur Seite, sonst verdeckt der Flight die Spitze.' };
      if (v.tilt > 70) return { ok: false, tilt: v.tilt, text: 'Zu flach. Stell das Handy etwas weiter nach vorne.' };
      if (pr < 0.95) return { ok: false, tilt: v.tilt, text: 'Das Board ist klein im Bild. Geh näher ran.' };
      return { ok: true, tilt: v.tilt, text: 'Guter Winkel. Passt das Netz genau auf die Drähte?' };
    },
    pxPerMm: v => v.pxmm,
    start(pts) {
      C.stop(); C.pts = pts;
      const [w, h] = C.size, full = C.view(pts);
      let x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9; // Board plus herausragende Darts
      for (let a = 0; a < 360; a += 10) for (const [r, z] of [[200, 0], [170, 150]]) { const q = full.project(...Vision.polar(r, a), z); x0 = Math.min(x0, q[0]); x1 = Math.max(x1, q[0]); y0 = Math.min(y0, q[1]); y1 = Math.max(y1, q[1]); }
      x0 = Math.max(0, Math.floor(x0)); y0 = Math.max(0, Math.floor(y0)); x1 = Math.min(w, Math.ceil(x1)); y1 = Math.min(h, Math.ceil(y1));
      const k = Math.min(1, MAX / Math.max(x1 - x0, y1 - y0)), cw = Math.round((x1 - x0) * k), ch = Math.round((y1 - y0) * k);
      const I = C.intrinsics(w, h);
      const view = Vision.makeView(pts.map(p => [(p[0] - x0) * k, (p[1] - y0) * k]), { f: I.f * k, cx: (I.cx - x0) * k, cy: (I.cy - y0) * k });
      const big = document.createElement('canvas'); big.width = cw; big.height = ch; const bx = big.getContext('2d', { willReadFrequently: true });
      const sm = document.createElement('canvas'); sm.width = Math.max(40, Math.round(cw / 6)); sm.height = Math.max(40, Math.round(ch / 6)); const sx = sm.getContext('2d', { willReadFrequently: true }); sx.imageSmoothingEnabled = true;
      C.det = new Vision.Detector(view, e => C.onEvent(e)); C.det.sens = C.sens || 1;
      const grabFull = () => { bx.drawImage(C.video, x0, y0, x1 - x0, y1 - y0, 0, 0, cw, ch); return bx.getImageData(0, 0, cw, ch); };
      C.running = true;
      const tick = () => {
        if (!C.running) return;
        const t0 = performance.now();
        try {
          if (C.video.videoWidth && (C.video.videoWidth !== w || C.video.videoHeight !== h)) { C.stop(); C.onEvent({ type: 'rotated' }); return; }
          if (!document.hidden && C.video.readyState >= 2) { sx.drawImage(C.video, x0, y0, x1 - x0, y1 - y0, 0, 0, sm.width, sm.height); C.det.step(sx.getImageData(0, 0, sm.width, sm.height), grabFull, t0); }
        } catch (e) { console.error(e); }
        C.timer = setTimeout(tick, Math.max(30, 85 - (performance.now() - t0)));
      };
      tick();
    },
    stop() { C.running = false; clearTimeout(C.timer); }
  };
  root.Camera = C;
})(globalThis);
