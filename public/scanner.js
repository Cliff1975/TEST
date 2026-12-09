/* Live business-card scanner: camera viewfinder, auto-capture when steady and sharp,
   front + back, QR/vCard detection, torch, and photo/gallery fallback. */
(() => {
  let CARD_RATIO = 1.65;             // width / height of the guide frame (flips for vertical cards)
  const OUT_MAX = 2600;              // longest side of captured image
  const STEADY_FRAMES = 4;           // good frames (with tolerance) before auto-capture

  const css = `
  .scn{position:fixed;inset:0;z-index:9999;background:#000;color:#fff;display:flex;flex-direction:column;font-family:inherit}
  .scn video{position:absolute;inset:0;width:100%;height:100%;object-fit:cover}
  .scn .shade{position:absolute;inset:0;pointer-events:none}
  .scn .guide{position:absolute;border-radius:14px;box-shadow:0 0 0 9999px rgba(0,0,0,.55);transition:border-color .15s}
  .scn .guide i{position:absolute;width:28px;height:28px;border:4px solid #fff}
  .scn .guide i:nth-child(1){left:-4px;top:-4px;border-right:0;border-bottom:0;border-top-left-radius:14px}
  .scn .guide i:nth-child(2){right:-4px;top:-4px;border-left:0;border-bottom:0;border-top-right-radius:14px}
  .scn .guide i:nth-child(3){left:-4px;bottom:-4px;border-right:0;border-top:0;border-bottom-left-radius:14px}
  .scn .guide i:nth-child(4){right:-4px;bottom:-4px;border-left:0;border-top:0;border-bottom-right-radius:14px}
  .scn .guide.good i{border-color:#3ddc84}
  .scn .meter{position:absolute;left:12px;right:12px;bottom:-14px;height:5px;border-radius:9px;background:rgba(255,255,255,.25);overflow:hidden}
  .scn .meter b{display:block;height:100%;width:0;background:#3ddc84;transition:width .12s}
  .scn .top{position:relative;z-index:2;display:flex;align-items:center;justify-content:space-between;padding:calc(env(safe-area-inset-top) + 12px) 14px 10px;background:linear-gradient(#000a,#0000)}
  .scn .side{font-weight:700;font-size:17px}
  .scn .side small{display:block;font-weight:400;font-size:13px;opacity:.85}
  .scn .ib{background:rgba(255,255,255,.18);border:0;color:#fff;width:44px;height:44px;border-radius:50%;font-size:20px;display:flex;align-items:center;justify-content:center;cursor:pointer}
  .scn .ib.on{background:#ffd54a;color:#000}
  .scn .status{position:absolute;left:0;right:0;z-index:2;text-align:center;font-weight:600;font-size:16px;text-shadow:0 1px 4px #000;padding:0 20px}
  .scn .qr{position:absolute;left:50%;transform:translateX(-50%);z-index:3;background:#3ddc84;color:#000;font-weight:700;font-size:14px;padding:6px 14px;border-radius:99px;display:none}
  .scn .bottom{position:absolute;left:0;right:0;bottom:0;z-index:2;padding:16px 16px calc(env(safe-area-inset-bottom) + 18px);display:flex;flex-direction:column;align-items:center;gap:12px;background:linear-gradient(#0000,#000c)}
  .scn .shutter{width:74px;height:74px;border-radius:50%;border:5px solid #fff;background:#d52b1e;cursor:pointer}
  .scn .shutter:active{transform:scale(.94)}
  .scn .hint{font-size:13px;opacity:.85;text-align:center}
  .scn .flash{position:absolute;inset:0;background:#fff;opacity:0;pointer-events:none;transition:opacity .25s;z-index:4}
  .scn .review{position:absolute;inset:0;z-index:5;background:#111;display:none;flex-direction:column;align-items:center;justify-content:center;padding:20px;gap:14px}
  .scn .review img{max-width:100%;max-height:52vh;border-radius:12px;box-shadow:0 6px 30px #000}
  .scn .review h3{margin:0;font-size:18px}
  .scn .rb{width:100%;max-width:420px;padding:15px;border-radius:12px;border:0;font:inherit;font-weight:600;font-size:16px;cursor:pointer}
  .scn .rb.p{background:#d52b1e;color:#fff}.scn .rb.s{background:#fff;color:#d52b1e}.scn .rb.g{background:transparent;color:#fff;text-decoration:underline}
  .scn .fallback{position:absolute;inset:0;z-index:6;background:#111;display:none;flex-direction:column;align-items:center;justify-content:center;padding:24px;gap:14px;text-align:center}
  `;

  function el(tag, cls, html) { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }

  // vCard / MECARD parsing (exact data when a card has a contact QR code)
  function parseQR(t) {
    if (!t) return null;
    const out = {};
    if (/BEGIN:VCARD/i.test(t)) {
      const lines = t.replace(/\r?\n[ \t]/g, '').split(/\r?\n/);
      for (const l of lines) {
        const i = l.indexOf(':'); if (i < 0) continue;
        const key = l.slice(0, i).toUpperCase(), val = l.slice(i + 1).replace(/\\,/g, ',').replace(/\\;/g, ';').trim();
        if (!val) continue;
        if (key.startsWith('FN')) out.contact_name = val;
        else if (key.startsWith('N') && !key.startsWith('NOTE') && !out.contact_name) { const p = val.split(';'); out.contact_name = [p[1], p[0]].filter(Boolean).join(' '); }
        else if (key.startsWith('TITLE')) out.job_title = val;
        else if (key.startsWith('ORG')) out.company = val.split(';').filter(Boolean).join(' – ');
        else if (key.startsWith('EMAIL') && !out.email) out.email = val;
        else if (key.startsWith('TEL') && (!out.phone || /CELL|MOBILE/.test(key))) out.phone = val;
        else if (key.startsWith('URL')) { if (/linkedin/i.test(val)) out.linkedin = val; else if (!out.website) out.website = val; }
      }
    } else if (/^MECARD:/i.test(t)) {
      t.slice(7).split(/;(?=[A-Z]+:)/).forEach(p => {
        const i = p.indexOf(':'), k = p.slice(0, i).toUpperCase(), v = p.slice(i + 1).replace(/;+$/, '');
        if (k === 'N') { const q = v.split(','); out.contact_name = [q[1], q[0]].filter(Boolean).join(' ').trim(); }
        if (k === 'TEL' && !out.phone) out.phone = v;
        if (k === 'EMAIL' && !out.email) out.email = v;
        if (k === 'ORG') out.company = v;
        if (k === 'TITLE') out.job_title = v;
        if (k === 'URL') out.website = v;
      });
    } else if (/^https?:\/\//i.test(t)) {
      if (/linkedin\.com/i.test(t)) out.linkedin = t; else out.website = t;
    } else if (/^mailto:/i.test(t)) out.email = t.slice(7).split('?')[0];
    return Object.keys(out).length ? out : null;
  }

  const sleep = ms => new Promise(r => setTimeout(r, ms));

  async function open({ onDone }) {
    if (!document.getElementById('scn-css')) { const s = el('style'); s.id = 'scn-css'; s.textContent = css; document.head.appendChild(s); }
    const root = el('div', 'scn');
    root.innerHTML = `
      <video playsinline muted autoplay></video>
      <div class="shade"><div class="guide"><i></i><i></i><i></i><i></i><div class="meter"><b></b></div></div></div>
      <div class="top"><div class="side"><span class="sideName">Front of card</span><small class="sideSub">Step 1 of 2</small></div>
        <div style="display:flex;gap:10px"><button class="ib orient" title="Vertical card" aria-label="Switch between horizontal and vertical card" style="width:auto;padding:0 12px;border-radius:22px;font-size:13px;font-weight:600">▯ Vertical card</button><button class="ib torch" title="Light" aria-label="Light" style="display:none">⚡</button><button class="ib close" aria-label="Close">✕</button></div></div>
      <div class="status">Starting camera…</div>
      <div class="qr">✓ QR code found</div>
      <div class="bottom"><button class="shutter" aria-label="Capture"></button>
        <div class="hint">Hold the card flat inside the frame. It captures automatically, or tap the button.</div></div>
      <div class="flash"></div>
      <div class="review"><h3 class="rTitle">Front captured</h3><img class="rImg" alt="">
        <div class="rHint hint">Make sure all the text is sharp and readable.</div>
        <button class="rb p rNext">Scan the back</button><button class="rb s rFinish">No back – finish</button><button class="rb g rRetake">Retake</button></div>
      <div class="fallback"><h3 style="margin:0">Camera not available</h3>
        <div class="hint fbMsg">Your browser didn't allow live camera access. You can still take or upload photos of the card.</div>
        <button class="rb p fbTake">Take a photo of the card</button>
        <button class="rb s fbUpload">Upload photos (front & back)</button>
        <button class="rb g fbClose">Cancel</button>
        <input type="file" accept="image/*" capture="environment" class="fbCam" hidden>
        <input type="file" accept="image/*" multiple class="fbFiles" hidden></div>`;
    document.body.appendChild(root);
    document.body.style.overflow = 'hidden';
    const q = s => root.querySelector(s);
    const video = q('video'), guide = q('.guide'), status = q('.status'), meter = q('.meter b');

    let stream = null, track = null, running = true, side = 0, qrResult = null, qrRaw = '';
    const shots = [];
    let finished = false;

    const finish = (cancelled) => {
      if (finished) return; finished = true; running = false;
      if (stream) stream.getTracks().forEach(t => t.stop());
      root.remove(); document.body.style.overflow = '';
      if (!cancelled) onDone({ images: shots, qr: qrResult, qrRaw });
    };
    q('.close').onclick = () => finish(true);
    q('.fbClose').onclick = () => finish(true);

    // ----- fallback (no live camera) -----
    async function filesToCanvases(files) {
      const out = [];
      for (const f of [...files].slice(0, 2)) {
        const img = await new Promise((res, rej) => { const i = new Image(); i.onload = () => res(i); i.onerror = rej; i.src = URL.createObjectURL(f); });
        const s = Math.min(1, OUT_MAX / Math.max(img.width, img.height));
        const c = document.createElement('canvas'); c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); out.push(c);
      }
      return out;
    }
    function showFallback(msg) {
      if (msg) q('.fbMsg').textContent = msg;
      q('.fallback').style.display = 'flex';
    }
    let camShots = [];
    q('.fbTake').onclick = () => q('.fbCam').click();
    q('.fbUpload').onclick = () => q('.fbFiles').click();
    q('.fbCam').onchange = async e => {
      if (!e.target.files.length) return;
      camShots.push(...await filesToCanvases(e.target.files)); e.target.value = '';
      if (camShots.length === 1) {
        q('.fbMsg').textContent = 'Front saved. If the card has a back, take a photo of it too, or finish now.';
        q('.fbTake').textContent = 'Take a photo of the back';
        q('.fbUpload').textContent = 'Finish – no back side';
        q('.fbUpload').onclick = () => { shots.push(...camShots); finish(false); };
      } else { shots.push(...camShots.slice(0, 2)); finish(false); }
    };
    q('.fbFiles').onchange = async e => {
      if (!e.target.files.length) return;
      shots.push(...await filesToCanvases(e.target.files)); finish(false);
    };

    // ----- start camera -----
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { window.__diag && window.__diag('no_getusermedia', {}); showFallback(); return; }
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: 'environment' }, width: { ideal: 2560 }, height: { ideal: 1440 } },
      });
    } catch (err) {
      window.__diag && window.__diag('camera_error', { name: err && err.name, msg: err && String(err.message).slice(0, 120) });
      showFallback(err && err.name === 'NotAllowedError'
        ? 'Camera permission was blocked. Allow camera access in your browser settings, or take/upload photos instead.'
        : 'We could not start the live camera on this phone. You can take or upload photos of the card instead.');
      return;
    }
    if (finished) { stream.getTracks().forEach(t => t.stop()); return; }
    track = stream.getVideoTracks()[0];
    window.__diag && window.__diag('camera', { settings: (() => { try { const st = track.getSettings(); return { w: st.width, h: st.height, fm: st.facingMode }; } catch { return null; } })(), imageCapture: 'ImageCapture' in window });
    video.srcObject = stream;
    await video.play().catch(() => {});
    try {
      const caps = track.getCapabilities ? track.getCapabilities() : {};
      const adv = {};
      if (caps.focusMode && caps.focusMode.includes('continuous')) adv.focusMode = 'continuous';
      if (Object.keys(adv).length) await track.applyConstraints({ advanced: [adv] });
      if (caps.torch) {
        const tb = q('.torch'); tb.style.display = 'flex'; let on = false;
        tb.onclick = async () => { on = !on; try { await track.applyConstraints({ advanced: [{ torch: on }] }); tb.classList.toggle('on', on); } catch {} };
      }
    } catch {}

    // ----- guide geometry -----
    let G = { x: 0, y: 0, w: 0, h: 0 };
    function layout() {
      const vw = root.clientWidth, vh = root.clientHeight;
      let w = Math.min(vw * 0.9, 560), h = w / CARD_RATIO;
      const maxH = CARD_RATIO > 1 ? vh * 0.5 : vh * 0.62;
      if (h > maxH) { h = maxH; w = h * CARD_RATIO; }
      G = { x: (vw - w) / 2, y: (vh - h) / 2 - vh * 0.04, w, h };
      Object.assign(guide.style, { left: G.x + 'px', top: G.y + 'px', width: G.w + 'px', height: G.h + 'px' });
      status.style.top = (G.y - 46) + 'px';
      q('.qr').style.top = (G.y + G.h + 26) + 'px';
    }
    layout(); window.addEventListener('resize', layout);
    q('.orient').onclick = () => {
      CARD_RATIO = CARD_RATIO > 1 ? 1 / 1.65 : 1.65;
      q('.orient').textContent = CARD_RATIO > 1 ? '▯ Vertical card' : '▭ Horizontal card';
      layout(); AH = Math.round(AW / CARD_RATIO); ac.height = AH; prev = prevCoarse = null; good = 0; peak *= 0.5; frontSig = null;
    };

    // map guide rectangle (screen) to video pixels, with object-fit: cover
    function guideInVideo(margin = 0.05) {
      const vw = root.clientWidth, vh = root.clientHeight, W = video.videoWidth, H = video.videoHeight;
      const s = Math.max(vw / W, vh / H), offX = (vw - W * s) / 2, offY = (vh - H * s) / 2;
      const mx = G.w * margin, my = G.h * margin;
      let x = (G.x - mx - offX) / s, y = (G.y - my - offY) / s, w = (G.w + 2 * mx) / s, h = (G.h + 2 * my) / s;
      x = Math.max(0, x); y = Math.max(0, y); w = Math.min(W - x, w); h = Math.min(H - y, h);
      return { x, y, w, h };
    }

    // ----- frame analysis: sharpness (Laplacian variance), motion, contrast -----
    const AW = 320; let AH = Math.round(AW / CARD_RATIO);
    const ac = document.createElement('canvas'); ac.width = AW; ac.height = AH;
    const actx = ac.getContext('2d', { willReadFrequently: true });
    let prev = null, prevCoarse = null, good = 0, peak = 0, frame = 0, busy = false, qrBusy = false, frontSig = null, lastG = null, mSmooth = 0;
    const imageCapture = ('ImageCapture' in window && track) ? (() => { try { return new ImageCapture(track); } catch { return null; } })() : null;
    const bd = ('BarcodeDetector' in window) ? (() => { try { return new BarcodeDetector({ formats: ['qr_code'] }); } catch { return null; } })() : null;
    const qc = document.createElement('canvas'); const qctx = qc.getContext('2d', { willReadFrequently: true });

    function analyse() {
      const r = guideInVideo(0);
      actx.drawImage(video, r.x, r.y, r.w, r.h, 0, 0, AW, AH);
      const d = actx.getImageData(0, 0, AW, AH).data;
      const g = new Float32Array(AW * AH);
      let sum = 0, sum2 = 0;
      for (let i = 0, j = 0; i < d.length; i += 4, j++) { const v = d[i] * .299 + d[i + 1] * .587 + d[i + 2] * .114; g[j] = v; sum += v; sum2 += v * v; }
      const n = AW * AH, mean = sum / n, std = Math.sqrt(Math.max(0, sum2 / n - mean * mean));
      let ls = 0, ls2 = 0, cnt = 0;
      for (let y = 1; y < AH - 1; y++) for (let x = 1; x < AW - 1; x++) {
        const k = y * AW + x, lap = 4 * g[k] - g[k - 1] - g[k + 1] - g[k - AW] - g[k + AW];
        ls += lap; ls2 += lap * lap; cnt++;
      }
      const sharp = ls2 / cnt - (ls / cnt) ** 2;
      // coarse 32×19 thumbnail: small hand tremor barely changes it, real movement does
      const BW = 32, BH = Math.round(AH / 10), bx = AW / BW, by = AH / BH, coarse = new Float32Array(BW * BH);
      for (let y = 0; y < AH; y++) { const cy = Math.min(BH - 1, (y / by) | 0); for (let x = 0; x < AW; x++) coarse[cy * BW + Math.min(BW - 1, (x / bx) | 0)] += g[y * AW + x]; }
      const area = bx * by; for (let i = 0; i < coarse.length; i++) coarse[i] /= area;
      let motion = 0;
      if (prevCoarse) { let m = 0; for (let i = 0; i < coarse.length; i++) m += Math.abs(coarse[i] - prevCoarse[i]); motion = m / coarse.length; }
      prevCoarse = coarse;
      prev = g; lastG = g;
      // how different is this frame from the captured front? (stops the back step re-capturing the front)
      let change = 999;
      if (frontSig) { let m = 0; for (let j = 0; j < n; j += 4) m += Math.abs(g[j] - frontSig[j]); change = m / (n / 4); }
      return { sharp, motion, std, change };
    }

    async function scanQR() {
      if (qrResult || qrBusy) return; qrBusy = true;
      try {
        const r = guideInVideo(0.15);
        const s = Math.min(1, 900 / r.w);
        qc.width = Math.round(r.w * s); qc.height = Math.round(r.h * s);
        qctx.drawImage(video, r.x, r.y, r.w, r.h, 0, 0, qc.width, qc.height);
        let text = '';
        if (bd) { const res = await bd.detect(qc).catch(() => []); if (res[0]) text = res[0].rawValue; }
        else if (window.jsQR) { const id = qctx.getImageData(0, 0, qc.width, qc.height); const res = jsQR(id.data, qc.width, qc.height, { inversionAttempts: 'attemptBoth' }); if (res) text = res.data; }
        const parsed = parseQR(text);
        if (parsed) { qrResult = parsed; qrRaw = text; const b = q('.qr'); b.style.display = 'block'; if (navigator.vibrate) navigator.vibrate(40); }
      } catch {} finally { qrBusy = false; }
    }

    function isBlank(c) {
      try {
        const t = document.createElement('canvas'); t.width = 64; t.height = 40;
        const x = t.getContext('2d'); x.drawImage(c, 0, 0, 64, 40);
        const d = x.getImageData(0, 0, 64, 40).data; let s = 0, s2 = 0;
        for (let i = 0; i < d.length; i += 4) { s += d[i]; s2 += d[i] * d[i]; }
        const n = d.length / 4, sd = Math.sqrt(s2 / n - (s / n) ** 2);
        return !(sd > 6);
      } catch { return true; }
    }
    // sharpness of a canvas region (for picking the best frame of a burst)
    const sc = document.createElement('canvas'); const sctx = sc.getContext('2d', { willReadFrequently: true });
    function sharpnessOf(src, sx, sy, sw, sh) {
      const w = 480, h = Math.round(w * sh / sw); sc.width = w; sc.height = h;
      sctx.drawImage(src, sx, sy, sw, sh, 0, 0, w, h);
      const d = sctx.getImageData(0, 0, w, h).data, g = new Float32Array(w * h);
      for (let i = 0, j = 0; i < d.length; i += 4, j++) g[j] = d[i] * .299 + d[i + 1] * .587 + d[i + 2] * .114;
      let s1 = 0, s2 = 0, n = 0;
      for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const k = y * w + x, l = 4 * g[k] - g[k - 1] - g[k + 1] - g[k - w] - g[k + w]; s1 += l; s2 += l * l; n++; }
      return { score: s2 / n - (s1 / n) ** 2, g, w, h };
    }
    function cropTo(src, r) {
      const s = Math.min(OUT_MAX / Math.max(r.w, r.h), 2);
      const c = document.createElement('canvas'); c.width = Math.round(r.w * s); c.height = Math.round(r.h * s);
      const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(src, r.x, r.y, r.w, r.h, 0, 0, c.width, c.height);
      return c;
    }
    // Burst of video frames → keep the sharpest (software stabiliser).
    // Only two card-sized canvases are kept in memory (phones blank canvases when memory runs out).
    async function burstBest(n = 9, gap = 60) {
      const r = guideInVideo(0.05);
      const sc2 = Math.min(OUT_MAX / Math.max(r.w, r.h), 2);
      const W = Math.round(r.w * sc2), H = Math.round(r.h * sc2);
      let best = document.createElement('canvas'), cur = document.createElement('canvas');
      best.width = cur.width = W; best.height = cur.height = H;
      let bestScore = -1, bestSig = null;
      for (let i = 0; i < n; i++) {
        const x = cur.getContext('2d'); x.imageSmoothingQuality = 'high';
        x.drawImage(video, r.x, r.y, r.w, r.h, 0, 0, W, H);
        const sh = sharpnessOf(cur, 0, 0, W, H);
        if (sh.score > bestScore) { bestScore = sh.score; bestSig = sh; const t = best; best = cur; cur = t; }
        if (i === n - 1 && bestScore < peak * 0.6 && n < 20) n += 5;   // no sharp frame yet: keep trying briefly
        if (i < n - 1) await sleep(gap);
      }
      cur.width = cur.height = 0;   // free memory
      return { canvas: best, score: bestScore, sig: bestSig };
    }
    // Full-resolution still from the camera sensor where supported (mostly Android Chrome)
    async function highResStill(ref) {
      if (!imageCapture) return null;
      try {
        const blob = await Promise.race([imageCapture.takePhoto({ fillLightMode: 'off' }).catch(() => null), sleep(3500).then(() => null)]);
        if (!blob) return null;
        const bmp = await createImageBitmap(blob);
        const W = video.videoWidth, H = video.videoHeight, rv = W / H, rp = bmp.width / bmp.height;
        if (bmp.width <= W * 1.15) return null;                    // not actually higher resolution
        if (Math.abs(rp - 1 / rv) < Math.abs(rp - rv)) return null; // rotated relative to preview: skip
        // the preview is usually a centred crop of the sensor image
        let cw = bmp.width, ch = bmp.height;
        if (rp > rv) cw = ch * rv; else ch = cw / rv;
        const ox = (bmp.width - cw) / 2, oy = (bmp.height - ch) / 2, k = cw / W;
        const r = guideInVideo(0.05);
        const pr = { x: ox + r.x * k, y: oy + r.y * k, w: r.w * k, h: r.h * k };
        // verify the still matches what the preview showed (guards against wrong mapping)
        const a = sharpnessOf(bmp, pr.x, pr.y, pr.w, pr.h);
        const A = a.g, B = ref.g;
        if (!B || a.w !== ref.w || a.h !== ref.h) return null;
        let ma = 0, mb = 0; for (let i = 0; i < A.length; i++) { ma += A[i]; mb += B[i]; } ma /= A.length; mb /= B.length;
        let num = 0, da = 0, db = 0; for (let i = 0; i < A.length; i += 3) { const x = A[i] - ma, y = B[i] - mb; num += x * y; da += x * x; db += y * y; }
        const corr = num / Math.sqrt(da * db + 1e-9);
        if (corr < 0.6) return null;
        const out = cropTo(bmp, pr); if (bmp.close) bmp.close();
        return out;
      } catch { return null; }
    }

    async function doCapture() {
      if (busy) return; busy = true;
      const f = q('.flash'); f.style.opacity = .9; setTimeout(() => f.style.opacity = 0, 120);
      if (navigator.vibrate) navigator.vibrate(60);
      status.textContent = 'Capturing…';
      scanQR();
      const burst = await burstBest();
      const still = await highResStill(burst.sig);
      let c = still || burst.canvas;
      if (isBlank(c) && still) c = burst.canvas;
      if (isBlank(c)) {
        window.__diag && window.__diag('blank_capture', { still: !!still, w: c.width, h: c.height, vw: video.videoWidth, vh: video.videoHeight });
        status.textContent = 'That capture came out blank – hold the card in the frame and try again';
        busy = false; good = 0; settleUntil = performance.now() + 800; return;
      }
      window.__diag && window.__diag('capture', { side, still: !!still, w: c.width, h: c.height, vw: video.videoWidth, vh: video.videoHeight, sharp: Math.round(burst.score) });
      shots[side] = c;
      if (side === 0 && lastG) frontSig = lastG.slice();
      if (!qrResult) {                                   // also look for a QR code in the sharp captured image
        try {
          let text = '';
          if (bd) { const res = await bd.detect(c).catch(() => []); if (res[0]) text = res[0].rawValue; }
          if (!text && window.jsQR) { const id = c.getContext('2d').getImageData(0, 0, c.width, c.height); const res = jsQR(id.data, c.width, c.height, { inversionAttempts: 'attemptBoth' }); if (res) text = res.data; }
          const parsed = parseQR(text);
          if (parsed) { qrResult = parsed; qrRaw = text; q('.qr').style.display = 'block'; }
        } catch {}
      }
      q('.rImg').src = c.toDataURL('image/jpeg', .85);
      q('.rTitle').textContent = side === 0 ? 'Front captured' : 'Back captured';
      q('.rNext').style.display = side === 0 ? '' : 'none';
      q('.rFinish').textContent = side === 0 ? 'No back – finish' : 'Finish';
      q('.rFinish').className = side === 0 ? 'rb s rFinish' : 'rb p rFinish';
      q('.review').style.display = 'flex';
    }
    q('.shutter').onclick = doCapture;
    q('.rRetake').onclick = () => { q('.review').style.display = 'none'; shots.length = side; good = 0; peak *= .7; mSmooth = 0; busy = false; settleUntil = performance.now() + 700; };
    q('.rNext').onclick = () => {
      side = 1; q('.review').style.display = 'none';
      q('.sideName').textContent = 'Back of card'; q('.sideSub').textContent = 'Step 2 of 2 · turn the card over';
      good = 0; peak *= .6; prev = null; busy = false; settleUntil = performance.now() + 1200;
    };
    q('.rFinish').onclick = () => finish(false);

    // ----- main loop -----
    let settleUntil = performance.now() + 900;
    while (running) {
      await sleep(110);
      if (!running) break;
      if (busy || video.readyState < 2 || !video.videoWidth) continue;
      frame++;
      if (frame % 3 === 0) scanQR();
      const a = analyse();
      peak = Math.max(peak * 0.985, a.sharp);
      mSmooth = mSmooth * 0.6 + a.motion * 0.4;            // smooth out hand tremor
      const hasCard = a.std > 16;
      const steady = mSmooth < 9;
      const focused = a.sharp > 35 && peak > 120;           // camera has found focus at least once
      const flipped = side === 0 || a.change > 14;
      const ok = hasCard && steady && focused && flipped && performance.now() > settleUntil;
      if (window.__scnDebug) window.__scnDebug.push({ sharp: Math.round(a.sharp), peak: Math.round(peak), motion: +a.motion.toFixed(1), ms: +mSmooth.toFixed(1), std: Math.round(a.std), ok, good });
      good = ok ? good + 1 : Math.max(0, good - (mSmooth > 14 || !hasCard ? 2 : 0.5));   // brief wobbles don't reset progress
      meter.style.width = Math.min(100, (good / STEADY_FRAMES) * 100) + '%';
      guide.classList.toggle('good', ok || good >= 1.5);
      status.textContent = !flipped ? 'Turn the card over to scan the back'
        : !hasCard ? 'Place the card inside the frame'
        : !steady ? 'Hold steady…'
        : !focused ? 'Focusing… move a little closer or add light'
        : 'Great – hold it there';
      if (good >= STEADY_FRAMES) { good = 0; await doCapture(); }
    }
  }

  window.CardScanner = { open, parseQR };
})();
