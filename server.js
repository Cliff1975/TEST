// Canada Startup Association – GITEX contact capture
const express = require('express');
const crypto = require('crypto');
const path = require('path');
const { Pool } = require('pg');

const PORT = process.env.PORT || 3000;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || '';
const DATABASE_URL = process.env.DATABASE_URL;

if (!DATABASE_URL) { console.error('DATABASE_URL is not set'); process.exit(1); }
if (!ADMIN_PASSWORD) { console.error('ADMIN_PASSWORD must be set'); process.exit(1); }

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: /localhost|127\.0\.0\.1/.test(DATABASE_URL) ? false : { rejectUnauthorized: false },
});

async function migrate() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS contacts (
      id SERIAL PRIMARY KEY,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      startup_name TEXT NOT NULL,
      submitted_by TEXT,
      contact_name TEXT NOT NULL,
      job_title TEXT,
      company TEXT,
      email TEXT,
      phone TEXT,
      website TEXT,
      linkedin TEXT,
      contact_type TEXT,
      meeting_outcome TEXT NOT NULL,
      support_needed TEXT,
      priority TEXT,
      consent BOOLEAN NOT NULL DEFAULT false,
      source TEXT,
      card_text TEXT
    );
    CREATE INDEX IF NOT EXISTS contacts_startup_idx ON contacts (startup_name);
    ALTER TABLE contacts ADD COLUMN IF NOT EXISTS card_front TEXT;
    ALTER TABLE contacts ADD COLUMN IF NOT EXISTS card_back TEXT;
    ALTER TABLE contacts ADD COLUMN IF NOT EXISTS address TEXT;
    ALTER TABLE contacts ADD COLUMN IF NOT EXISTS other_phone TEXT;
  `);
}

const app = express();
app.disable('x-powered-by');
app.use(express.json({ limit: '4mb' }));
app.use((req, res, next) => {
  res.set('X-Content-Type-Options', 'nosniff');
  res.set('Referrer-Policy', 'same-origin');
  next();
});
app.use(express.static(path.join(__dirname, 'public'), { extensions: ['html'] }));
// Self-hosted OCR engine (no third-party CDN needed at the event)
const long = { maxAge: '30d', immutable: true };
app.use('/ocr/js', express.static(path.join(__dirname, 'node_modules/tesseract.js/dist'), long));
app.use('/ocr/core', express.static(path.join(__dirname, 'node_modules/tesseract.js-core'), long));
app.use('/ocr/qr', express.static(path.join(__dirname, 'node_modules/jsqr/dist'), long));
app.use('/ocr/lang', express.static(path.join(__dirname, 'node_modules/@tesseract.js-data/eng/4.0.0_best_int'), long));

// ---- helpers ----
const safeEq = (a, b) => {
  const A = Buffer.from(String(a)), B = Buffer.from(String(b));
  return A.length === B.length && crypto.timingSafeEqual(A, B);
};
const cleanImg = v => (typeof v === 'string' && /^data:image\/jpeg;base64,[A-Za-z0-9+/=]+$/.test(v) && v.length < 1_500_000 ? v : null);
const clip = (v, n = 300) => (v == null ? null : String(v).trim().slice(0, n) || null);

// simple in-memory rate limit per IP
const hits = new Map();
function rateLimit(max, windowMs) {
  return (req, res, next) => {
    const key = req.ip + req.path;
    const now = Date.now();
    const arr = (hits.get(key) || []).filter(t => now - t < windowMs);
    if (arr.length >= max) return res.status(429).json({ error: 'Too many requests, please wait a moment.' });
    arr.push(now); hits.set(key, arr); next();
  };
}

function requireAdmin(req, res, next) {
  const pw = req.get('x-admin-password') || '';
  if (!safeEq(pw, ADMIN_PASSWORD)) return res.status(401).json({ error: 'Invalid admin password' });
  next();
}

// ---- API ----
app.get('/healthz', (req, res) => res.send('ok'));

app.post('/api/contacts', rateLimit(20, 60_000), async (req, res) => {
  const b = req.body || {};
  if (b.website_confirm) return res.json({ ok: true }); // honeypot: bots fill hidden field
  const row = {
    startup_name: clip(b.startup_name, 120),
    submitted_by: clip(b.submitted_by, 120),
    contact_name: clip(b.contact_name, 160),
    job_title: clip(b.job_title, 160),
    company: clip(b.company, 160),
    email: clip(b.email, 200),
    phone: clip(b.phone, 60),
    website: clip(b.website, 200),
    linkedin: clip(b.linkedin, 200),
    contact_type: clip(b.contact_type, 60),
    meeting_outcome: clip(b.meeting_outcome, 2000),
    support_needed: clip(Array.isArray(b.support_needed) ? b.support_needed.join('; ') : b.support_needed, 500),
    priority: clip(b.priority, 20),
    consent: b.consent === true,
    source: b.source === 'scan' ? 'scan' : 'manual',
    card_text: clip(b.card_text, 3000),
    address: clip(b.address, 400),
    other_phone: clip(b.other_phone, 60),
    card_front: cleanImg(b.card_front),
    card_back: cleanImg(b.card_back),
  };
  if (!row.startup_name || !row.contact_name || !row.meeting_outcome)
    return res.status(400).json({ error: 'Startup name, contact name and meeting outcome are required.' });
  if (!row.email && !row.phone)
    return res.status(400).json({ error: 'Please add at least an email or a phone number.' });
  if (!row.consent)
    return res.status(400).json({ error: 'Please confirm the contact agreed to share their details.' });
  try {
    const cols = Object.keys(row);
    const r = await pool.query(
      `INSERT INTO contacts (${cols.join(',')}) VALUES (${cols.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING id`,
      cols.map(c => row[c]));
    res.json({ ok: true, id: r.rows[0].id });
  } catch (e) {
    console.error(e); res.status(500).json({ error: 'Could not save. Please try again.' });
  }
});

// ---- AI business-card reading (Claude vision) ----
const AI_KEY = process.env.ANTHROPIC_API_KEY || '';
const AI_MODEL = process.env.AI_MODEL || 'claude-haiku-5-5';
app.post('/api/diag', rateLimit(60, 60_000), express.text({ type: '*/*', limit: '4kb' }), (req, res) => {
  try { const j = typeof req.body === 'string' ? JSON.parse(req.body) : req.body; console.log('DIAG', JSON.stringify(j).slice(0, 800)); } catch {}
  res.status(204).end();
});
const GEMINI_KEY = process.env.GEMINI_API_KEY || '';
const GEMINI_MODELS = (process.env.GEMINI_MODEL || 'gemini-flash-latest,gemini-flash-lite-latest').split(',').map(x => x.trim()).filter(Boolean);
app.get('/api/config', (req, res) => res.json({ ai: !!(AI_KEY || GEMINI_KEY) }));

async function askGemini(imgs, prompt) {
  const parts = [];
  imgs.forEach((d, i) => {
    parts.push({ text: i === 0 ? 'Front of the card:' : 'Back of the card:' });
    parts.push({ inline_data: { mime_type: 'image/jpeg', data: d.split(',')[1] } });
  });
  parts.push({ text: prompt });
  let lastErr = 'no model';
  for (const model of GEMINI_MODELS) {           // try the next model if one is busy or unavailable
    try {
      const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 30000);
      const base = process.env.GEMINI_BASE_URL || 'https://generativelanguage.googleapis.com';
      const r = await fetch(`${base}/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
        method: 'POST', signal: ctrl.signal,
        headers: { 'content-type': 'application/json', 'x-goog-api-key': GEMINI_KEY },
        body: JSON.stringify({ contents: [{ role: 'user', parts }], generationConfig: { temperature: 0, responseMimeType: 'application/json' } }),
      });
      clearTimeout(timer);
      const j = await r.json().catch(() => ({}));
      if (!r.ok) { lastErr = `${model} ${r.status} ${j?.error?.message || ''}`.slice(0, 200); console.error('Gemini error', lastErr); continue; }
      const text = (j.candidates?.[0]?.content?.parts || []).map(p => p.text || '').join('');
      if (text) return text;
      lastErr = model + ' empty';
    } catch (e) { lastErr = model + ' ' + e.message; console.error('Gemini exception', lastErr); }
  }
  throw new Error(lastErr);
}
async function askClaude(imgs, prompt) {
  const content = [];
  imgs.forEach((d, i) => {
    content.push({ type: 'text', text: i === 0 ? 'Front of the card:' : 'Back of the card:' });
    content.push({ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: d.split(',')[1] } });
  });
  content.push({ type: 'text', text: prompt });
  const ctrl = new AbortController(); const timer = setTimeout(() => ctrl.abort(), 30000);
  const r = await fetch((process.env.AI_BASE_URL || 'https://api.anthropic.com') + '/v1/messages', {
    method: 'POST', signal: ctrl.signal,
    headers: { 'content-type': 'application/json', 'x-api-key': AI_KEY, 'anthropic-version': '2023-06-01' },
    body: JSON.stringify({ model: AI_MODEL, max_tokens: 1200, temperature: 0, messages: [{ role: 'user', content }] }),
  });
  clearTimeout(timer);
  const j = await r.json();
  if (!r.ok) throw new Error('Claude ' + r.status + ' ' + (j?.error?.message || ''));
  return (j.content || []).filter(c => c.type === 'text').map(c => c.text).join('');
}

const EXTRACT_PROMPT = `You are reading photos of one business card (front, and back if provided).
Transcribe exactly what is printed. Do not guess or invent anything; leave a field as an empty string if it is not on the card.
Return ONLY a JSON object with these keys:
{"contact_name":"","job_title":"","company":"","email":"","phone":"","other_phone":"","website":"","linkedin":"","address":"","raw_text":""}
Rules:
- contact_name: the person's full name as printed (not the company).
- phone: the mobile number if one is marked (M, Mob, Mobile, Cell, WhatsApp), otherwise the main number, in international format with + and country code if the card shows it, digits and spaces only.
- other_phone: one other number (office/landline) if present.
- company: the organisation name; include the legal suffix if printed (e.g. LLC, FZ-LLC, Inc.).
- If the card is bilingual (e.g. English and Arabic), use the English text for the fields.
- raw_text: every piece of text on the card, line by line, front then back.`;

app.post('/api/extract', rateLimit(15, 60_000), async (req, res) => {
  if (!AI_KEY && !GEMINI_KEY) return res.status(503).json({ error: 'AI reading not configured' });
  const imgs = (Array.isArray(req.body?.images) ? req.body.images : []).map(cleanImg).filter(Boolean).slice(0, 2);
  if (!imgs.length) return res.status(400).json({ error: 'No card image received' });
  try {
    let text = '';
    if (GEMINI_KEY) { try { text = await askGemini(imgs, EXTRACT_PROMPT); } catch (e) { if (!AI_KEY) throw e; } }
    if (!text && AI_KEY) text = await askClaude(imgs, EXTRACT_PROMPT);
    const m = text.match(/\{[\s\S]*\}/);
    if (!m) return res.status(502).json({ error: 'AI reading failed' });
    const data = JSON.parse(m[0]);
    const out = {};
    for (const k of ['contact_name','job_title','company','email','phone','other_phone','website','linkedin','address','raw_text'])
      out[k] = typeof data[k] === 'string' ? data[k].trim().slice(0, k === 'raw_text' ? 3000 : 300) : '';
    console.log('AI read ok', JSON.stringify({ filled: Object.values(out).filter(Boolean).length - (out.raw_text ? 1 : 0) }));
    res.json(out);
  } catch (e) {
    console.error('AI reading failed', e.message); res.status(502).json({ error: 'AI reading failed' });
  }
});

app.get('/api/admin/contacts', rateLimit(60, 60_000), requireAdmin, async (req, res) => {
  const r = await pool.query(`SELECT id, created_at, startup_name, submitted_by, contact_name, job_title, company, email, phone, other_phone,
    website, linkedin, address, contact_type, meeting_outcome, support_needed, priority, consent, source,
    (card_front IS NOT NULL OR card_back IS NOT NULL) AS has_card FROM contacts ORDER BY created_at DESC`);
  res.json(r.rows);
});

app.get('/api/admin/contacts/:id/card', rateLimit(120, 60_000), requireAdmin, async (req, res) => {
  const r = await pool.query('SELECT card_front, card_back FROM contacts WHERE id = $1', [parseInt(req.params.id, 10)]);
  res.json(r.rows[0] || {});
});

app.delete('/api/admin/contacts/:id', rateLimit(60, 60_000), requireAdmin, async (req, res) => {
  await pool.query('DELETE FROM contacts WHERE id = $1', [parseInt(req.params.id, 10)]);
  res.json({ ok: true });
});

app.get('/api/admin/export.csv', rateLimit(20, 60_000), requireAdmin, async (req, res) => {
  const r = await pool.query('SELECT id, created_at, startup_name, submitted_by, contact_name, job_title, company, email, phone, other_phone, website, linkedin, address, contact_type, priority, meeting_outcome, support_needed, consent, source FROM contacts ORDER BY startup_name, created_at');
  const cols = ['id','created_at','startup_name','submitted_by','contact_name','job_title','company','email','phone','other_phone','website','linkedin','address','contact_type','priority','meeting_outcome','support_needed','consent','source'];
  const esc = v => {
    if (v == null) return '';
    let s = v instanceof Date ? v.toISOString() : String(v);
    if (/^[=+\-@]/.test(s)) s = "'" + s; // guard against spreadsheet formula injection
    return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
  };
  const csv = [cols.join(',')].concat(r.rows.map(row => cols.map(c => esc(row[c])).join(','))).join('\r\n');
  res.set('Content-Type', 'text/csv; charset=utf-8');
  res.set('Content-Disposition', `attachment; filename="gitex-contacts-${new Date().toISOString().slice(0,10)}.csv"`);
  res.send('﻿' + csv);
});

migrate()
  .then(() => app.listen(PORT, () => console.log('Listening on ' + PORT)))
  .catch(e => { console.error('Migration failed', e); process.exit(1); });
