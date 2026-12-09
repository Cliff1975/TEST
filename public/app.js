(() => {
  const $ = id => document.getElementById(id);
  const store = {
    get: k => { try { return localStorage.getItem('csa_' + k) || ''; } catch { return ''; } },
    set: (k, v) => { try { localStorage.setItem('csa_' + k, v); } catch {} },
  };

  const STARTUPS = ['Bioclarus','Connect Spaces','Davy Photonics','DigiBiomics','Ethical AI Lab','GAIN','Kiwi Charge','Luup','MOA AI','Navinside','Northfollow','SCOOTY','Sentic','SparkNorth Ventures','StartupGrowth','TechCore','Tekvision','Trek Vision','Truth Sayer','tulong','Vertex','Voltie','WayFur','Wernix','wetraQ','Wiremi','XFRT','ZenithBlox'];
  $('startups').innerHTML = STARTUPS.map(s => `<option value="${s}">`).join('');

  const chips = (el, name, items, type) => {
    $(el).innerHTML = items.map(v => `<label class="chip"><input type="${type}" name="${name}" value="${v}"><span>${v}</span></label>`).join('');
  };
  chips('typeChips', 'contact_type', ['Investor','Potential client','Partner','Distributor','Government','Media','Other'], 'radio');
  chips('supportChips', 'support', ['Warm introduction','Follow-up on our behalf','Investor readiness','UAE market entry','Partnership/legal advice','Nothing needed'], 'checkbox');
  chips('prioChips', 'priority', ['Hot','Warm','Cold'], 'radio');

  let source = 'manual';
  let cardText = '';

  const show = (id, on = true) => $(id).classList.toggle('hidden', !on);
  const msg = (id, text, kind = 'err') => { const m = $(id); m.className = 'msg ' + (text ? kind : ''); m.textContent = text || ''; };

  async function api(path, body) {
    const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Something went wrong');
    return j;
  }

  function afterGate() {
    $('startup').value = store.get('startup');
    $('submitter').value = store.get('submitter');
    if (store.get('startup')) startCapture(); else show('aboutCard');
  }
  afterGate();
  $('aboutBtn').onclick = () => {
    const s = $('startup').value.trim();
    if (!s) { $('startup').focus(); return; }
    store.set('startup', s); store.set('submitter', $('submitter').value.trim());
    show('aboutCard', false); startCapture();
  };
  $('changeWho').onclick = e => { e.preventDefault(); show('whoBar', false); show('form', false); show('done', false); show('aboutCard'); };

  function startCapture() {
    $('whoName').textContent = store.get('startup');
    show('whoBar'); show('form'); show('done', false);
  }

  // ---- Manual / scan ----
  function openFields() { show('fields'); show('outcomeCard'); }
  $('manualBtn').onclick = () => { source = 'manual'; openFields(); $('contact_name').focus(); };

  // Anonymous diagnostics (no card content): helps fix scanning problems on real phones
  const diagId = Math.random().toString(36).slice(2, 8);
  window.__diag = (event, info) => {
    try { navigator.sendBeacon('/api/diag', new Blob([JSON.stringify({ id: diagId, event, info, ua: navigator.userAgent.slice(0, 160) })], { type: 'application/json' })); } catch {}
  };
  window.addEventListener('error', e => window.__diag('js_error', { msg: String(e.message).slice(0, 200), src: (e.filename || '').split('/').pop(), line: e.lineno }));
  window.addEventListener('unhandledrejection', e => window.__diag('promise_error', { msg: String(e.reason && (e.reason.message || e.reason)).slice(0, 200) }));

  // ---- Card scanning: live camera (front + back) → QR / AI / on-phone OCR ----
  const FIELDS = ['contact_name','job_title','company','email','phone','other_phone','website','linkedin','address'];
  const cardImgs = { front: '', back: '' };
  let aiEnabled = false;
  fetch('/api/config').then(r => r.json()).then(j => { aiEnabled = !!j.ai; }).catch(() => {});

  function toJpeg(canvas, max = 1400, q = 0.75) {
    const s = Math.min(1, max / Math.max(canvas.width, canvas.height));
    const c = document.createElement('canvas'); c.width = Math.round(canvas.width * s); c.height = Math.round(canvas.height * s);
    c.getContext('2d').drawImage(canvas, 0, 0, c.width, c.height);
    return c.toDataURL('image/jpeg', q);
  }
  function renderThumbs() {
    const t = $('thumbs');
    if (!cardImgs.front && !cardImgs.back) { t.innerHTML = ''; show('thumbs', false); return; }
    t.innerHTML =
      `<figure><img src="${cardImgs.front}" alt="Front of card"><figcaption>Front</figcaption></figure>` +
      (cardImgs.back ? `<figure><img src="${cardImgs.back}" alt="Back of card"><figcaption>Back</figcaption></figure>`
                     : `<div class="add" id="rescan">↻ Rescan card</div>`);
    show('thumbs');
    t.querySelectorAll('img').forEach(im => im.onclick = () => {
      const z = document.createElement('div');
      z.style.cssText = 'position:fixed;inset:0;z-index:9998;background:rgba(0,0,0,.92);display:flex;align-items:center;justify-content:center;padding:10px;cursor:zoom-out';
      z.innerHTML = `<img src="${im.src}" style="max-width:100%;max-height:100%;border-radius:8px">`;
      z.onclick = () => z.remove(); document.body.appendChild(z);
    });
    const rs = $('rescan'); if (rs) rs.onclick = openScanner;
  }
  function note(text) { show('scanNote', !!text); $('scanNote').innerHTML = text || ''; }
  function setProg(pct) { const p = $('prog'); p.style.display = pct == null ? 'none' : 'block'; p.firstElementChild.style.width = (pct || 0) + '%'; }

  FIELDS.forEach(k => $(k).addEventListener('input', () => $(k).classList.remove('field-flag')));
  function openScanner() { window.CardScanner.open({ onDone: handleScan }); }
  $('scanBtn').onclick = openScanner;

  async function handleScan(arg) {
    try { await handleScanInner(arg); }
    catch (e) {
      window.__diag('scan_error', { msg: String(e && (e.message || e)).slice(0, 200) });
      setProg(null); $('scanBtn').disabled = false;
      note('Something went wrong reading the card. Please tap “Scan business card” again, or type the details in.');
    }
  }
  async function handleScanInner({ images, qr, qrRaw }) {
    if ((!images || !images.length) && !qr) return;
    source = 'scan'; openFields();
    FIELDS.forEach(k => { $(k).value = ''; $(k).classList.remove('field-flag'); });
    cardImgs.front = images[0] ? toJpeg(images[0]) : '';
    cardImgs.back = images[1] ? toJpeg(images[1]) : '';
    renderThumbs();
    $('scanBtn').disabled = true;
    if (!qr && window.jsQR) {            // photos from the gallery: look for a contact QR code too
      for (const c of images) {
        try {
          const id = c.getContext('2d').getImageData(0, 0, c.width, c.height);
          const r = jsQR(id.data, c.width, c.height, { inversionAttempts: 'attemptBoth' });
          const parsed = r && window.CardScanner.parseQR(r.data);
          if (parsed) { qr = parsed; qrRaw = r.data; break; }
        } catch {}
      }
    }
    let result = {}, raw = '', via = [];
    try {
      if (aiEnabled && images.length) {
        note('Reading the card…'); setProg(15);
        let pct = 15; const tick = setInterval(() => setProg(pct = Math.min(90, pct + 6)), 400);
        try {
          const r = await api('/api/extract', { images: [cardImgs.front, cardImgs.back].filter(Boolean) });
          raw = r.raw_text || ''; delete r.raw_text; result = r; via.push('AI');
        } catch (e) { console.warn('AI reading unavailable, using on-phone reader', e); }
        finally { clearInterval(tick); }
      }
      if (!via.length && images.length) {
        note('Reading the card on your phone… this takes a few seconds.');
        const r = await readCardLocal(images, setProg);
        result = r.result; raw = r.raw; via.push('text reader');
      }
      if (qr) {
        for (const [k, v] of Object.entries(qr)) if (v) result[k] = v;   // QR data is exact, so it wins
        raw += (raw ? '\n\n' : '') + 'QR code:\n' + qrRaw;
        via.unshift('QR code');
      }
    } finally { setProg(null); $('scanBtn').disabled = false; }

    // don't fill an implausible name from the text reader (better empty than wrong)
    if (result.contact_name && !(qr && qr.contact_name) && !via.includes('AI') && !nameOk(result.contact_name)) delete result.contact_name;
    let filled = 0;
    for (const k of FIELDS) if (result[k]) { $(k).value = result[k]; filled++; }
    window.__diag('read', { via, filled, rawLen: (raw || '').length, imgs: images.map(c => c.width + 'x' + c.height), qr: !!qr });
    cardText = raw;
    $('rawText').value = raw; show('rawWrap', !!raw.trim());
    // flag values that look doubtful so they get checked against the card
    const doubt = [];
    const flag = (id, why) => { $(id).classList.add('field-flag'); doubt.push(why); };
    const em = $('email').value.trim(), ph = $('phone').value.trim(), op = $('other_phone').value.trim(), web = $('website').value.trim().toLowerCase();
    if (em && !emailOk(em)) flag('email', 'email');
    if (ph && !phoneOk(ph)) flag('phone', 'phone');
    if (op && !phoneOk(op)) flag('other_phone', 'other phone');
    if (em && web) {
      const ed = em.split('@')[1] || '', wd = web.replace(/^(https?:\/\/)?(www\.)?/, '').split('/')[0];
      if (!FREE.test(ed) && ed !== wd) { flag('email', 'email'); flag('website', 'website'); }
    }
    if ($('contact_name').value && !nameOk($('contact_name').value)) flag('contact_name', 'name');
    const missing = [];
    if (!$('contact_name').value) { missing.push('name'); $('contact_name').classList.add('field-flag'); }
    if (!$('email').value && !$('phone').value) { missing.push('email or phone'); $('email').classList.add('field-flag'); $('phone').classList.add('field-flag'); }
    const badge = `<span class="badge-src">✓ Read by ${via.join(' + ')}</span>`;
    note(filled
      ? `${badge}<br>Please check every field against the card before saving (tap a card photo to enlarge it).`
        + ([...new Set(doubt)].length ? `<br><b>Please double-check: ${[...new Set(doubt)].join(', ')}</b> (highlighted).` : '')
        + (missing.length ? `<br><b>Missing: ${missing.join(', ')}</b> – please add it.` : '')
      : 'We could not read this card. Please type the details in, or tap “Rescan card” and try again in better light.');
  }

  function loadImage(file) {
    return new Promise((res, rej) => {
      const img = new Image();
      img.onload = () => res(img); img.onerror = rej;
      img.src = URL.createObjectURL(file);
    });
  }

  // Prepare a clean black-on-white image: resize, greyscale, invert dark cards, Otsu threshold, optional rotation
  function prepare(img, rotate, mode = window.__ocrMode || 'gray') {
    const target = window.__ocrTarget || 2400;
    const s = Math.min(3, target / Math.max(img.width, img.height));
    const w = Math.round(img.width * s), h = Math.round(img.height * s);
    const c = document.createElement('canvas');
    const swap = rotate % 180 !== 0;
    c.width = swap ? h : w; c.height = swap ? w : h;
    const ctx = c.getContext('2d');
    ctx.translate(c.width / 2, c.height / 2); ctx.rotate(rotate * Math.PI / 180);
    ctx.drawImage(img, -w / 2, -h / 2, w, h);
    const d = ctx.getImageData(0, 0, c.width, c.height), px = d.data;
    const g = new Uint8ClampedArray(px.length / 4), hist = new Array(256).fill(0);
    let sum = 0;
    for (let i = 0, j = 0; i < px.length; i += 4, j++) {
      const v = (px[i] * 0.299 + px[i + 1] * 0.587 + px[i + 2] * 0.114) | 0;
      g[j] = v; hist[v]++; sum += v;
    }
    const invert = sum / g.length < 110; // dark card with light text
    // Otsu threshold
    let total = g.length, sB = 0, wB = 0, max = 0, thr = 128, sAll = 0;
    for (let t = 0; t < 256; t++) sAll += t * hist[t];
    for (let t = 0; t < 256; t++) {
      wB += hist[t]; if (!wB) continue; const wF = total - wB; if (!wF) break;
      sB += t * hist[t]; const mB = sB / wB, mF = (sAll - sB) / wF;
      const between = wB * wF * (mB - mF) ** 2; if (between > max) { max = between; thr = t; }
    }
    const W = c.width, H = c.height;
    let integ = null, R = 0;
    if (mode === 'adaptive') {
      // integral image for local-mean (Bradley) thresholding: handles shadows and uneven light
      integ = new Float64Array((W + 1) * (H + 1)); R = Math.round(Math.max(W, H) / 32);
      for (let y = 1; y <= H; y++) { let row = 0; for (let x = 1; x <= W; x++) { row += g[(y - 1) * W + x - 1]; integ[y * (W + 1) + x] = integ[(y - 1) * (W + 1) + x] + row; } }
    }
    for (let y = 0, j = 0; y < H; y++) for (let x = 0; x < W; x++, j++) {
      let v;
      if (mode === 'gray') v = g[j];
      else if (mode === 'sharp') {
        if (x > 0 && y > 0 && x < W - 1 && y < H - 1) v = Math.max(0, Math.min(255, 5 * g[j] - g[j - 1] - g[j + 1] - g[j - W] - g[j + W]) * 0.5 + g[j] * 0.5);
        else v = g[j];
      }
      else if (mode === 'otsu') v = g[j] > thr ? 255 : 0;
      else {
        const x1 = Math.max(0, x - R), x2 = Math.min(W, x + R + 1), y1 = Math.max(0, y - R), y2 = Math.min(H, y + R + 1);
        const area = (x2 - x1) * (y2 - y1);
        const sumL = integ[y2 * (W + 1) + x2] - integ[y1 * (W + 1) + x2] - integ[y2 * (W + 1) + x1] + integ[y1 * (W + 1) + x1];
        const mean = sumL / area;
        v = invert ? (g[j] > mean * 1.12 ? 0 : 255) : (g[j] < mean * 0.88 ? 0 : 255);
      }
      if (invert && mode !== 'adaptive') v = 255 - v;
      const i = j * 4; px[i] = px[i + 1] = px[i + 2] = v;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.putImageData(d, 0, 0);
    return c;
  }

  let worker = null;
  async function getWorker() {
    if (!worker) {
      worker = await Tesseract.createWorker('eng', 1, { workerPath: '/ocr/js/worker.min.js', corePath: '/ocr/core', langPath: '/ocr/lang', logger: m => { if (m.status === 'recognizing text' && worker && worker._onProg) worker._onProg(m.progress); } });
      await worker.setParameters({ preserve_interword_spaces: '1' });
    }
    return worker;
  }
  const score = r => {
    const t = r.data.text || '';
    return (r.data.confidence || 0) + (/@\S+\.\w{2,}/.test(t) ? 25 : 0) + (/\d[\d\s()+-]{7,}\d/.test(t) ? 15 : 0);
  };
  async function ocrBest(img, onPct, mode = 'gray', psm = '3') {
    const w = await getWorker();
    await w.setParameters({ tessedit_pageseg_mode: psm });
    let best = null;
    const tries = [0, 90, 270, 180];
    for (let i = 0; i < tries.length; i++) {
      w._onProg = p => onPct(Math.round(((i + p) / tries.length) * 100));
      const r = await w.recognize(prepare(img, tries[i], mode));
      const sc = score(r);
      if (!best || sc > best.sc) best = { text: r.data.text, sc, rot: tries[i] };
      if (sc >= 85) break; // good enough, skip other rotations
      if (i === 0 && img.width >= img.height && sc >= 60) break; // landscape photo read fine
    }
    return best;
  }

  // On-phone reading of 1–2 card images → fields
  // Field checks used to choose between readings and to flag doubtful values
  const digits = v => (v || '').replace(/\D/g, '');
  function phoneOk(p) {
    const d = digits(p);
    if (!d) return false;
    if (d.startsWith('971')) return /^971(5\d{8}|[2-9]\d{7}|800\d{2,7})$/.test(d);
    if (/^\+?1/.test(p) && d.length === 11) return true;
    return d.length >= 9 && d.length <= 15;
  }
  const nameOk = n => (n || '').split(' ').every(w => w.length > 2 || /^(al|el|bin|bn|da|de|di|du|la|le|van|von|o'|d')$/i.test(w) || /^[A-Z]\.?$/.test(w)) && !/[a-z][A-Z]/.test(n);
  const emailOk = e => /^[a-z0-9._%+-]+@[a-z0-9-]+(\.[a-z0-9-]+)*\.[a-z]{2,}$/i.test(e || '');
  const PASSES = [['gray', '3'], ['sharp', '6'], ['otsu', '4']];
  function needsMore(r) {
    return !r.contact_name || !nameOk(r.contact_name) || !r.company || !emailOk(r.email) || !phoneOk(r.phone) || !r.website;
  }
  // Combine several readings: for each field prefer a value that passes checks and that more readings agree on
  function vote(results) {
    const out = {};
    const keys = ['contact_name','job_title','company','email','phone','other_phone','website','linkedin','address'];
    for (const k of keys) {
      const cand = {};
      results.forEach((r, i) => {
        const v = (r[k] || '').trim(); if (!v) return;
        const key = k.includes('phone') ? digits(v) : v.toLowerCase();
        cand[key] = cand[key] || { v, n: 0, first: i }; cand[key].n++;
      });
      const list = Object.values(cand);
      if (!list.length) continue;
      const valid = c => k === 'email' ? emailOk(c.v) : k.includes('phone') ? phoneOk(c.v) : k === 'contact_name' ? nameOk(c.v) : true;
      list.sort((a, b) => (valid(b) - valid(a)) || (b.n - a.n) || (a.first - b.first));
      out[k] = list[0].v;
    }
    return out;
  }
  async function readCardLocal(images, onPct = () => {}) {
    const raws = [];
    const perPass = [];
    const total = images.length * PASSES.length;
    let step = 0;
    for (let pi = 0; pi < PASSES.length; pi++) {
      const texts = [];
      for (let i = 0; i < images.length; i++) {
        const best = await ocrBest(images[i], pct => onPct(Math.round((step + pct / 100) / total * 100)), PASSES[pi][0], PASSES[pi][1]);
        texts.push(best.text || ''); step++;
      }
      if (pi === 0) raws.push(...texts);
      perPass.push(parseCard(texts.join('\n')));
      const merged = vote(perPass);
      if (!needsMore(merged) && pi >= 0 && (pi > 0 || !window.__forcePasses)) { onPct(100); break; }
    }
    const raw = raws.map((t, i) => (images.length > 1 ? (i ? '--- Back ---\n' : '--- Front ---\n') : '') + t.trim()).join('\n\n');
    return { result: vote(perPass), raw, passes: perPass.length };
  }
  window.__checks = { phoneOk, emailOk };
  window.__readLocal = async urls => {
    const imgs = [];
    for (const u of urls) imgs.push(await new Promise(r => { const i = new Image(); i.onload = () => r(i); i.src = u; }));
    return readCardLocal(imgs);
  };

  // ---- Business-card parser ----
  function lev(a, b) {
    const m = a.length, n = b.length, d = Array.from({ length: m + 1 }, (_, i) => [i]);
    for (let j = 1; j <= n; j++) d[0][j] = j;
    for (let i = 1; i <= m; i++) for (let j = 1; j <= n; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return d[m][n];
  }
  const FREE = /gmail|yahoo|hotmail|outlook|icloud|live\.|proton/i;
  const cap = w => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();

  function parseCard(text) {
    try { return parseCardInner(text); }
    catch (e) { window.__diag && window.__diag('parse_error', { msg: String(e.message).slice(0, 200) }); return {}; }
  }
  function parseCardInner(text) {
    // split wide gaps (two-column cards) into separate lines; drop icon glyphs read as stray symbols
    let lines = text.split(/\n+/).flatMap(l => l.split(/\s{3,}|\t/))
      .map(l => l.replace(/[|•·©®™§¶«»“”"]+/g, ' ').replace(/^\s*(?:[^A-Za-z0-9+(\s]{1,2}|[A-Za-z@]\s(?=[+(\d]|[a-z0-9._-]+@|www|[a-z0-9-]+\.[a-z]{2,}))\s*/, '').replace(/\s{2,}/g, ' ').trim())
      .filter(l => l.length > 1);
    // OCR often reads "first.last@" as "first last@"
    lines = lines.map(l => l.replace(/\+\s?[\]lI|!]\s?(?=\(?\d)/g, '+1 ')
                         .replace(/\bwww\s*[.:,;]\s*/gi, 'www.')
                         .replace(/(@[a-z0-9-]+)[ ,]([a-z]{2,4})\b/i, '$1.$2')
                         .replace(/(^|[\s:])([A-Za-z0-9_-]{2,}) ([A-Za-z0-9._-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/, (m, p, a, b) => p + a + '.' + b)
                         .replace(/\s*@\s*/g, '@')
                         .replace(/\b(www)[ ,]?([a-z0-9-]{2,})[ ,]([a-z]{2,4})\b/i, '$1.$2.$3'));
    const out = {};
    const all = lines.join(' \n ');
    const em = all.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    if (em) out.email = em[0].toLowerCase().replace(/^[^a-z0-9]+/, '');
    const li = all.match(/(?:https?:\/\/)?(?:www\.)?[lij1]?[i1l]?n?kedin\.?\s?com\/?\s?(?:in\/)?\s?[A-Za-z0-9_\-%.]+(?:\/[A-Za-z0-9_\-%.]+)?/i);
    if (li) {
      const handle = li[0].replace(/\s/g, '').replace(/^.*?kedin\.?com\/?(in\/)?/i, '');
      if (handle) out.linkedin = 'linkedin.com/in/' + handle.replace(/^in\//i, '');
    }
    const webRe = /(?:https?:\/\/|www\.)[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[a-z]{2,12}(?:\/\S*)?|\b[a-z0-9-]{2,}(?:\.[a-z0-9-]+)*\.(?:com|ca|ae|io|ai|co|org|net|tech|app|uk|in|sa|me|biz|info|global|capital|vc|ventures|group|world|online|store|digital|health|energy|xyz|dev|so|us|eu|de|fr|sg|qa|om|kw|bh)(?:\.[a-z]{2})?\b(?:\/\S*)?/i;
    for (const l of lines) {
      if (/@|kedin/i.test(l)) continue;
      const m = l.match(webRe); if (m) { out.website = m[0].replace(/[.,;]$/, ''); break; }
    }
    // Repair email domain using the website (OCR may misread one or two letters)
    if (out.email && out.website) {
      const wd = out.website.toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').split('/')[0];
      const [u, ed] = out.email.split('@');
      if (ed !== wd && lev(ed, wd) <= 2) out.email = u + '@' + wd;
    }
    if (!out.website && out.email && !FREE.test(out.email)) out.website = out.email.split('@')[1];

    const noMail = lines.map(l => l.replace(/\S+@\S+/g, ' ').replace(/\S*kedin\S*/ig, ' '));
    const phoneRe = /(\+?\s?\(?\d[\d\s().\-]{7,}\d)/;
    const cand = noMail.map(l => ({ l, m: l.match(phoneRe) })).filter(x => x.m && x.m[1].replace(/\D/g, '').length >= 8);
    if (cand.length) {
      const pick = cand.find(x => /\b(m|mob|mobile|cell|whatsapp)\b/i.test(x.l)) || cand[0];
      let ph = pick.m[1].replace(/[^\d+]/g, '');
      if (/^(4|\+)?971/.test(ph) && !ph.startsWith('+')) ph = '+' + ph.replace(/^4(?=971)/, '');
      out.phone = ph;
    }
    const TITLE = /\b(ceo|cto|cfo|coo|cmo|cio|chief|founder|co-founder|director|manager|head|president|vice|vp|partner|lead|officer|engineer|consultant|advisor|adviser|analyst|associate|executive|specialist|principal|owner|chair|chairman|investor|sales|business development|representative|coordinator|secretary|attach[eé]|minister|ambassador|commissioner)\b/i;
    const COMPANY = /\b(ltd|llc|l\.l\.c|fz|fze|fzco|fz-llc|inc|corp|corporation|group|holdings|capital|ventures|partners|bank|technologies|technology|tech|solutions|labs|systems|consulting|investments|fund|authority|government|university|company|co\.|mobility|international|global|enterprises|industries|studio|agency|association|council|chamber|ministry|department|network|angels|foundation|institute|academy|hub|media|health|energy|analytics|digital|logistics|robotics|ventures|trading|properties|realty|motors|airlines|airways|school|college|hospital|clinic|agency|partners)\b/i;
    const ADDR = /@|www\.|https?:|kedin|\d{4,}|tel\b|phone|mob|fax|p\.?o\.?\s?box|street|st\.|road|rd\.|tower|floor|level|suite|building|dubai|abu dhabi|sharjah|uae|united arab|canada|toronto|vancouver|montreal|ontario/i;
    const clean = lines.filter(l => !ADDR.test(l));
    const isName = l => /^[A-Za-z][A-Za-z.'\-]+(\s[A-Za-z][A-Za-z.'\-]*){1,3}$/.test(l) && !TITLE.test(l) && !COMPANY.test(l) && l.length <= 40;
    const titleLine = clean.find(l => TITLE.test(l) && l.split(' ').length <= 8);
    if (titleLine) out.job_title = titleLine;
    const compLine = lines.find(l => COMPANY.test(l) && l !== titleLine && !/@|www\.|https?:|\d{4,}|level|floor|tower|street|road|box/i.test(l));
    if (compLine) out.company = compLine;
    else {
      // no obvious company word: take a short title-case line that is not the name or job title
      const nm0 = clean.find(l => isName(l));
      const guess = clean.find(l => l !== titleLine && l !== nm0 && l.split(' ').length <= 6 && /^[A-Z]/.test(l) && !/\d/.test(l));
      if (guess) out.company = guess;
    }
    if (out.company) out.company = out.company.charAt(0).toUpperCase() + out.company.slice(1);
    let name = clean.find(l => isName(l) && l !== compLine);
    // prefer a name whose words appear in the email username
    if (out.email) {
      const user = out.email.split('@')[0].toLowerCase();
      const byMail = clean.find(l => isName(l) && l.toLowerCase().split(' ').some(w => w.length > 2 && user.includes(w)));
      if (byMail) name = byMail;
      if (!name) {
        const u = user.split(/[._-]/).filter(x => x.length > 1 && /^[a-z]+$/.test(x));
        if (u.length >= 2) name = u.slice(0, 2).join(' ');
      }
    }
    if (name) out.contact_name = name.split(' ').map(w => /^(al|el|bin|van|de|da)$/i.test(w) ? cap(w) : (w === w.toUpperCase() || w === w.toLowerCase() ? cap(w) : w)).join(' ');
    if (!out.company && out.email && !FREE.test(out.email)) out.company = cap(out.email.split('@')[1].split('.')[0]);
    // fix I/l and 0/O confusions in the company name using the email/website domain
    const dom = (out.email && !FREE.test(out.email) ? out.email.split('@')[1] : (out.website || '').replace(/^(https?:\/\/)?(www\.)?/i, '')).split('.')[0].toLowerCase();
    if (out.company && dom.length > 3) {
      out.company = out.company.split(' ').map(w => {
        const lw = w.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (lw.length !== dom.length || lw === dom) return w;
        const conf = { l: 'i', i: 'l', '1': 'l', '0': 'o', o: '0', rn: 'm' };
        let ok = true, res = '';
        for (let i = 0, j = 0; i < w.length; i++) {
          const ch = w[i]; if (!/[a-z0-9]/i.test(ch)) { res += ch; continue; }
          const want = dom[j++];
          if (ch.toLowerCase() === want) res += ch;
          else if (conf[ch.toLowerCase()] === want) res += (ch === ch.toUpperCase() || (i > 0 && w[i - 1] === w[i - 1].toUpperCase() && /[A-Z]/.test(w[i - 1]))) ? want.toUpperCase() : want;
          else { ok = false; break; }
        }
        return ok ? res : w;
      }).join(' ');
    }
    // drop a stray icon letter glued to the start of the email (e.g. "qk.rashid@" → "k.rashid@")
    if (out.email && out.contact_name) {
      const [u, d] = out.email.split('@'), words = out.contact_name.toLowerCase().split(' ').filter(w => w.length > 1);
      const fits = x => words.some(w => x.startsWith(w) || x.startsWith(w[0] + '.') || x.startsWith(w[0] + '_'));
      if (!fits(u) && u.length > 3 && fits(u.slice(1))) out.email = u.slice(1) + '@' + d;
    }
    // restore O'Connor-style names that the email confirms
    if (out.contact_name && out.email) {
      out.contact_name = out.contact_name.replace(/\b([OD])\s([A-Z][a-z]+)/g, (m, a, b) => out.email.toLowerCase().includes((a + b).toLowerCase()) ? a + "'" + b : m);
    }
    const addr = lines.filter(l => /p\.?o\.?\s?box|street|st\.|road|rd\.|tower|floor|level|suite|building|bldg|office\s?\d|dubai|abu dhabi|sharjah|riyadh|uae|united arab|toronto|vancouver|montreal|ontario|canada/i.test(l)
      && !/@|www\.|https?:|kedin/i.test(l) && !(l.replace(/\D/g, '').length >= 8 && !/box/i.test(l)));
    if (addr.length) out.address = addr.slice(0, 3).join(', ');
    const other = noMail.map(l => l.match(phoneRe)).filter(m => m && m[1].replace(/\D/g, '').length >= 8).map(m => m[1].replace(/[^\d+]/g, '')).find(x => x !== out.phone);
    if (other) out.other_phone = other;
    return out;
  }
  window.__parseCard = parseCard;
  window.__ocrBest = async (url) => { const img = await new Promise(r => { const i = new Image(); i.onload = () => r(i); i.src = url; }); return ocrBest(img, () => {}); };

  // ---- Submit ----
  $('form').addEventListener('submit', async e => {
    e.preventDefault();
    msg('formMsg', '');
    const v = id => $(id).value.trim();
    const checked = name => [...document.querySelectorAll(`input[name="${name}"]:checked`)].map(i => i.value);
    const body = {
      startup_name: store.get('startup'), submitted_by: store.get('submitter'),
      contact_name: v('contact_name'), job_title: v('job_title'), company: v('company'),
      email: v('email'), phone: v('phone'), website: v('website'), linkedin: v('linkedin'),
      contact_type: checked('contact_type')[0] || '', meeting_outcome: v('outcome'),
      support_needed: checked('support'), priority: checked('priority')[0] || '',
      consent: $('consent').checked, source, website_confirm: $('website_confirm').value,
      other_phone: v('other_phone'), address: v('address'), card_front: cardImgs.front, card_back: cardImgs.back, card_text: source === 'scan' ? cardText : '',
    };
    if (!body.contact_name) return msg('formMsg', "Please add the contact's name."), $('contact_name').focus();
    if (!body.email && !body.phone) return msg('formMsg', 'Please add an email or a phone number.'), $('email').focus();
    if (body.email && !/^\S+@\S+\.\S+$/.test(body.email)) return msg('formMsg', 'Please check the email address.'), $('email').focus();
    if (!body.meeting_outcome) return msg('formMsg', 'Please add a short note on how the meeting went.'), $('outcome').focus();
    if (!body.consent) return msg('formMsg', 'Please confirm the contact agreed to share their details.');
    $('saveBtn').disabled = true; $('saveBtn').textContent = 'Saving…';
    try {
      await api('/api/contacts', body);
      resetForm();
      show('form', false); show('done'); window.scrollTo({ top: 0, behavior: 'smooth' });
    } catch (err) { msg('formMsg', err.message); }
    finally { $('saveBtn').disabled = false; $('saveBtn').textContent = 'Save contact'; }
  });

  function resetForm() {
    $('form').reset(); cardText = ''; source = 'manual';
    cardImgs.front = cardImgs.back = ''; renderThumbs(); FIELDS.forEach(k => $(k).classList.remove('field-flag')); show('scanNote', false); show('rawWrap', false);
    show('fields', false); show('outcomeCard', false);
  }
  $('againBtn').onclick = () => { show('done', false); show('form'); };
})();
