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

  let code = '';
  let source = 'manual';
  let cardText = '';

  const show = (id, on = true) => $(id).classList.toggle('hidden', !on);
  const msg = (id, text, kind = 'err') => { const m = $(id); m.className = 'msg ' + (text ? kind : ''); m.textContent = text || ''; };

  async function api(path, body) {
    const r = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-event-code': code }, body: JSON.stringify(body || {}) });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error || 'Something went wrong');
    return j;
  }

  // ---- Gate ----
  async function tryCode(c, silent) {
    code = (c || '').trim();
    if (!code) return;
    try {
      await api('/api/check-code');
      store.set('code', code);
      show('gate', false);
      afterGate();
    } catch (e) { if (!silent) msg('gateMsg', 'That code is not right. Please check and try again.'); }
  }
  $('gateBtn').onclick = () => tryCode($('code').value);
  $('code').addEventListener('keydown', e => { if (e.key === 'Enter') tryCode($('code').value); });
  const urlCode = new URLSearchParams(location.search).get('code');
  if (urlCode) { $('code').value = urlCode; history.replaceState(null, '', location.pathname); }
  tryCode(urlCode || store.get('code'), true);

  function afterGate() {
    $('startup').value = store.get('startup');
    $('submitter').value = store.get('submitter');
    if (store.get('startup')) startCapture(); else show('aboutCard');
  }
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

  $('cardFile').addEventListener('change', async e => {
    const file = e.target.files[0];
    if (!file) return;
    source = 'scan';
    const url = URL.createObjectURL(file);
    $('previewImg').src = url; $('preview').style.display = 'block';
    openFields();
    const prog = $('prog'), bar = prog.firstElementChild;
    prog.style.display = 'block'; bar.style.width = '5%';
    show('scanNote'); $('scanNote').textContent = 'Reading the card… this takes a few seconds.';
    try {
      const img = await downscale(file, 1800);
      const { data } = await Tesseract.recognize(img, 'eng', {
        logger: m => { if (m.status === 'recognizing text') bar.style.width = Math.max(10, Math.round(m.progress * 100)) + '%'; },
      });
      cardText = data.text || '';
      const p = parseCard(cardText);
      let filled = 0;
      for (const k of ['contact_name','job_title','company','email','phone','website','linkedin']) {
        if (p[k] && !$(k).value) { $(k).value = p[k]; filled++; }
      }
      $('scanNote').textContent = filled
        ? 'Done. Please check the details and correct anything the scan got wrong.'
        : 'We could not read this card clearly. Please type the details in, or try again in better light.';
    } catch (err) {
      console.error(err);
      $('scanNote').textContent = 'Scanning is unavailable right now. Please type the details in.';
    } finally {
      bar.style.width = '100%'; setTimeout(() => prog.style.display = 'none', 600);
      e.target.value = '';
    }
  });

  function downscale(file, max) {
    return new Promise((res, rej) => {
      const img = new Image();
      img.onload = () => {
        const s = Math.min(1, max / Math.max(img.width, img.height));
        const c = document.createElement('canvas');
        c.width = Math.round(img.width * s); c.height = Math.round(img.height * s);
        const ctx = c.getContext('2d');
        ctx.filter = 'grayscale(1) contrast(1.3)';
        ctx.drawImage(img, 0, 0, c.width, c.height);
        res(c);
      };
      img.onerror = rej;
      img.src = URL.createObjectURL(file);
    });
  }

  // ---- Business-card parser ----
  function parseCard(text) {
    const lines = text.split(/\n+/).map(l => l.replace(/[|•·]+/g, ' ').replace(/\s{2,}/g, ' ').trim()).filter(l => l.length > 1);
    const out = {};
    const all = lines.join(' ');
    const em = all.match(/[A-Za-z0-9._%+-]+\s?@\s?[A-Za-z0-9.-]+\.[A-Za-z]{2,}/);
    if (em) out.email = em[0].replace(/\s/g, '').toLowerCase();
    const li = all.match(/(?:https?:\/\/)?(?:[a-z]{2,3}\.)?linkedin\.com\/[A-Za-z0-9\/_\-%.]+/i);
    if (li) out.linkedin = li[0];
    const web = lines.map(l => l.match(/(?:https?:\/\/)?(?:www\.)?[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.(?:com|ca|ae|io|ai|co|org|net|tech|app|uk|in|sa)(?:\/\S*)?/i))
      .find(m => m && !/@/.test(m.input.slice(Math.max(0, m.index - 1), m.index + 1)) && !/linkedin/i.test(m[0]) && !(out.email && out.email.endsWith(m[0].toLowerCase().replace(/^www\./, ''))));
    if (web) out.website = web[0];
    else if (out.email && !/gmail|yahoo|hotmail|outlook|icloud/i.test(out.email)) out.website = out.email.split('@')[1];
    const noMail = lines.map(l => l.replace(/\S+@\S+/g, ' '));
    const phones = noMail.map(l => (l.match(/(\+?\(?\d[\d\s().\-]{7,}\d)/) || [])[1]).filter(Boolean)
      .map(p => p.replace(/[^\d+]/g, '')).filter(p => p.replace(/\D/g, '').length >= 8);
    if (phones.length) {
      const mobile = noMail.find(l => /mob|cell|m[:.]/i.test(l) && /\d{6,}/.test(l.replace(/\s/g, '')));
      out.phone = mobile ? (mobile.match(/(\+?\(?\d[\d\s().\-]{7,}\d)/) || [,''])[1].replace(/[^\d+]/g, '') || phones[0] : phones[0];
    }
    const TITLE = /\b(ceo|cto|cfo|coo|cmo|chief|founder|co-founder|director|manager|head|president|vice|vp|partner|lead|officer|engineer|consultant|advisor|analyst|associate|executive|specialist|principal|owner|chair|investor|sales|business development)\b/i;
    const COMPANY = /\b(ltd|llc|l\.l\.c|fz|fze|fzco|inc|corp|group|holdings|capital|ventures|partners|bank|technologies|technology|solutions|labs|systems|consulting|investments|fund|authority|government|university|company|co\.)\b/i;
    const clean = lines.filter(l => !/@|www\.|https?:|linkedin|\d{5,}|tel|phone|mob|fax|p\.?o\.? box|street|road|tower|floor|dubai|abu dhabi|uae|emirates/i.test(l.replace(/\s/g, l.includes('@') ? '' : ' ')));
    const titleLine = clean.find(l => TITLE.test(l) && l.split(' ').length <= 8);
    if (titleLine) out.job_title = titleLine;
    const compLine = lines.find(l => COMPANY.test(l) && l !== titleLine && !/@|www\.|https?:|\d{4,}|level|floor|tower|street|road|box/i.test(l));
    if (compLine) out.company = compLine;
    const isName = l => /^[A-Za-z][A-Za-z.'\-]+(\s[A-Za-z][A-Za-z.'\-]+){1,3}$/.test(l) && !TITLE.test(l) && !COMPANY.test(l) && l.length <= 40;
    let name = clean.find(l => isName(l) && /^[A-Z]/.test(l));
    if (!name && out.email) {
      const u = out.email.split('@')[0].split(/[._-]/).filter(x => x.length > 1 && /^[a-z]+$/.test(x));
      if (u.length >= 2) name = u.slice(0, 2).map(x => x[0].toUpperCase() + x.slice(1)).join(' ');
    }
    if (name) out.contact_name = name.replace(/\b([A-Z])([A-Z]+)\b/g, (m, a, b) => a + b.toLowerCase());
    if (!out.company && out.email && !/gmail|yahoo|hotmail|outlook|icloud/i.test(out.email)) {
      const d = out.email.split('@')[1].split('.')[0];
      out.company = d.charAt(0).toUpperCase() + d.slice(1);
    }
    return out;
  }
  window.__parseCard = parseCard;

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
      consent: $('consent').checked, source, card_text: source === 'scan' ? cardText : '',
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
    $('preview').style.display = 'none'; show('scanNote', false);
    show('fields', false); show('outcomeCard', false);
  }
  $('againBtn').onclick = () => { show('done', false); show('form'); };
})();
