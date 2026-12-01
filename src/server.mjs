// יומן וואטסאפ: מקבל הודעות מ-Twilio, שומר יומן, ושולח תשובה רק אחרי אישור ידני.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_URL = (process.env.PUBLIC_URL || `http://localhost:${PORT}`).replace(/\/$/, '');
const TWILIO_SID = process.env.TWILIO_ACCOUNT_SID || '';
const TWILIO_TOKEN = process.env.TWILIO_AUTH_TOKEN || '';
const WA_FROM = process.env.TWILIO_WHATSAPP_FROM || ''; // לדוגמה: whatsapp:+14155238886
const TWILIO_API = process.env.TWILIO_API_BASE || 'https://api.twilio.com';
const UI_USER = process.env.UI_USER || 'admin';
const UI_PASS = process.env.UI_PASS || '';
const ANTHROPIC_KEY = process.env.ANTHROPIC_API_KEY || '';
const DRAFT_MODEL = process.env.DRAFT_MODEL || 'claude-haiku-5-5';
const DATA_FILE = process.env.JOURNAL_FILE || path.resolve('data/journal.json');

for (const [name, value] of Object.entries({ TWILIO_AUTH_TOKEN: TWILIO_TOKEN, UI_PASS, TWILIO_ACCOUNT_SID: TWILIO_SID, TWILIO_WHATSAPP_FROM: WA_FROM })) {
  if (!value) {
    console.error(`חסר משתנה סביבה: ${name}`);
    process.exit(1);
  }
}

// ---------- יומן ----------
function loadJournal() {
  try {
    return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err; // קובץ פגום לא נדרס בשקט
  }
}

function saveJournal(entries) {
  fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(entries, null, 2));
  fs.renameSync(tmp, DATA_FILE);
}

// כל שינוי עובר בתור, כדי ששתי בקשות במקביל לא ידרסו זו את זו
let queue = Promise.resolve();
function mutate(fn) {
  const run = queue.then(() => {
    const journal = loadJournal();
    const result = fn(journal);
    saveJournal(journal);
    return result;
  });
  queue = run.catch(() => {});
  return run;
}

// ---------- אימות Twilio ----------
// אלגוריתם החתימה של Twilio: כתובת מלאה + שמות וערכים ממוינים, HMAC-SHA1 עם ה-Auth Token
function validTwilioSignature(url, params, header) {
  if (!header) return false;
  let data = url;
  for (const key of Object.keys(params).sort()) data += key + params[key];
  const expected = crypto.createHmac('sha1', TWILIO_TOKEN).update(data, 'utf8').digest('base64');
  return safeEqual(expected, header);
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

function authed(req) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Basic ')) return false;
  const [user, pass] = Buffer.from(h.slice(6), 'base64').toString().split(':');
  return safeEqual(user, UI_USER) && safeEqual(pass ?? '', UI_PASS);
}

// ---------- ניתוח ושפה ----------
const SYSTEM = [
  'אתה עוזר שקורא הודעות וואטסאפ נכנסות.',
  'החזר JSON בלבד, בפורמט: {"summary": "...", "drafts": ["...", "...", "..."]}.',
  'summary: משפט אחד בעברית שמתאר מה ההודעה רוצה.',
  'drafts: שלוש תשובות קצרות וטבעיות בשפת ההודעה, שונות זו מזו (למשל: אישור, תשובה נימוסית שדוחה או דוחה לזמן אחר, שאלת הבהרה).',
  'אל תמציא עובדות, תאריכים, מספרים או הסכמות שלא מופיעים בהודעה.',
].join('\n');

async function analyze(body) {
  const fallback = { summary: body.slice(0, 200), drafts: [] };
  if (!ANTHROPIC_KEY || !body) return fallback;
  try {
    const r = await fetch('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'x-api-key': ANTHROPIC_KEY,
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        model: DRAFT_MODEL,
        max_tokens: 400,
        system: SYSTEM,
        messages: [{ role: 'user', content: body }],
      }),
      signal: AbortSignal.timeout(10000),
    });
    const j = await r.json();
    const text = j.content?.[0]?.text || '';
    const parsed = JSON.parse(text.match(/\{[\s\S]*\}/)[0]);
    return {
      summary: String(parsed.summary || ''),
      drafts: (parsed.drafts || []).slice(0, 3).map(String),
    };
  } catch (err) {
    console.error('ניתוח נכשל, ממשיכים בלי טיוטות:', err.message);
    return fallback;
  }
}

// ---------- שליחה ----------
async function sendWhatsApp(to, text) {
  const url = `${TWILIO_API}/2010-04-01/Accounts/${TWILIO_SID}/Messages.json`;
  const r = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: 'Basic ' + Buffer.from(`${TWILIO_SID}:${TWILIO_TOKEN}`).toString('base64'),
      'Content-Type': 'application/x-www-form-urlencoded',
    },
    body: new URLSearchParams({ From: WA_FROM, To: to, Body: text }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.message || `HTTP ${r.status}`);
  return j.sid;
}

// ---------- פעולות ----------
async function receive(params) {
  const sid = params.MessageSid;
  const body = params.Body || '';
  const mediaUrls = Array.from({ length: Number(params.NumMedia || 0) }, (_, i) => params[`MediaUrl${i}`]);
  const a = await analyze(body || (mediaUrls.length ? '[הודעה עם מדיה בלבד]' : ''));
  mutate((j) => {
    if (j.some((e) => e.message_sid === sid)) return; // Twilio עלול לשלוח את אותה הודעה פעמיים
    j.push({
      id: crypto.randomUUID(),
      message_sid: sid,
      received_at: new Date().toISOString(),
      from: params.From,
      profile_name: params.ProfileName || '',
      body,
      media_urls: mediaUrls,
      summary: a.summary,
      drafts: a.drafts,
      draft: a.drafts[0] || '',
      status: 'pending', // pending | sending | sent | failed | ignored
      reply: null,
      error: null,
    });
  });
}

async function approve(id, text) {
  const reply = (text || '').trim();
  if (!reply) return 'התשובה ריקה, לא נשלח כלום';
  if (reply.length > 1500) return 'התשובה ארוכה מדי';

  const claimed = await mutate((j) => {
    const e = j.find((x) => x.id === id);
    if (!e) return null;
    if (!['pending', 'failed'].includes(e.status)) return 'already';
    e.status = 'sending';
    e.draft = reply;
    return e;
  });
  if (!claimed) return 'ההודעה לא נמצאה';
  if (claimed === 'already') return 'ההודעה כבר טופלה';

  try {
    const sid = await sendWhatsApp(claimed.from, reply);
    await mutate((j) => {
      const e = j.find((x) => x.id === id);
      Object.assign(e, { status: 'sent', error: null, reply: { text: reply, sent_at: new Date().toISOString(), sid } });
    });
    return 'התשובה נשלחה';
  } catch (err) {
    await mutate((j) => {
      const e = j.find((x) => x.id === id);
      Object.assign(e, { status: 'failed', error: err.message });
    });
    return 'השליחה נכשלה: ' + err.message;
  }
}

function ignore(id) {
  return mutate((j) => {
    const e = j.find((x) => x.id === id);
    if (!e) return 'ההודעה לא נמצאה';
    if (e.status !== 'pending') return 'ההודעה כבר טופלה';
    e.status = 'ignored';
    return 'סומן כלא נענה';
  });
}

// ---------- תצוגה ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const STATUS_TEXT = { pending: 'ממתינה לאישור', sending: 'בשליחה', sent: 'נשלחה', failed: 'נכשלה', ignored: 'לא נענתה' };

function renderCard(e) {
  const options = (e.drafts || [])
    .map((d) => `<button type="button" data-text="${esc(d)}">${esc(d)}</button>`)
    .join('');
  let body = '';
  if (e.status === 'pending' || e.status === 'failed') {
    body = `
      <form method="post" action="/approve/${esc(e.id)}">
        ${options ? `<div class="opts"><p class="st">בחר טיוטה, או ערוך לפני אישור:</p>${options}</div>` : ''}
        <textarea name="text">${esc(e.draft)}</textarea>
        <div class="actions"><button class="primary" type="submit">אשר ושלח</button></div>
      </form>
      <form method="post" action="/ignore/${esc(e.id)}" class="ignore">
        <button class="ghost" type="submit">לא לענות</button>
      </form>`;
    if (e.status === 'failed') body = `<p class="err">השליחה נכשלה: ${esc(e.error)}</p>` + body;
  } else if (e.status === 'sent') {
    body = `<p class="st">נשלח ב-${esc(new Date(e.reply.sent_at).toLocaleString('he-IL'))}:</p><div class="msg out">${esc(e.reply.text)}</div>`;
  } else {
    body = `<p class="st">${esc(STATUS_TEXT[e.status])}</p>`;
  }
  return `
    <article class="card">
      <div class="meta">${esc(e.profile_name || e.from)} · ${esc(new Date(e.received_at).toLocaleString('he-IL'))} · ${esc(STATUS_TEXT[e.status])}</div>
      <div class="msg">${esc(e.body || '(ללא טקסט)')}</div>
      ${e.summary ? `<p class="summary"><b>מה ההודעה:</b> ${esc(e.summary)}</p>` : ''}
      ${body}
    </article>`;
}

function renderPage(entries, flash) {
  return `<!doctype html>
<html lang="he" dir="rtl"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>יומן וואטסאפ</title>
<style>
  body{font-family:system-ui,Arial,sans-serif;margin:0;background:#fff;color:#111;line-height:1.6}
  main{max-width:720px;margin:0 auto;padding:16px}
  h1{font-size:22px;margin:8px 0 16px}
  .card{border:1px solid #ddd;border-radius:8px;padding:14px;margin-bottom:16px}
  .meta{color:#666;font-size:13px}
  .msg{background:#f5f5f5;border-radius:6px;padding:10px;white-space:pre-wrap;margin:8px 0}
  .msg.out{background:#eef6ee}
  .summary{font-size:14px;margin:6px 0}
  .st{font-size:13px;color:#444;margin:6px 0}
  .err{font-size:13px;color:#a00;margin:6px 0}
  .opts button{display:block;width:100%;text-align:right;margin:4px 0;padding:8px;border:1px solid #bbb;background:#fff;border-radius:6px;cursor:pointer;font:inherit}
  textarea{width:100%;min-height:90px;font:inherit;padding:8px;box-sizing:border-box;border:1px solid #bbb;border-radius:6px}
  .actions{display:flex;gap:8px;margin-top:8px}
  .primary{background:#111;color:#fff;border:0;padding:10px 14px;border-radius:6px;font:inherit;cursor:pointer}
  .ghost{background:#fff;border:1px solid #bbb;padding:10px 14px;border-radius:6px;font:inherit;cursor:pointer;margin-top:6px}
  .flash{background:#fff8dc;border:1px solid #e6d28a;border-radius:6px;padding:8px 12px}
</style></head>
<body><main>
  <h1>יומן וואטסאפ</h1>
  ${flash ? `<p class="flash">${esc(flash)}</p>` : ''}
  ${entries.length ? entries.map(renderCard).join('') : '<p>אין הודעות עדיין.</p>'}
</main>
<script>
  document.querySelectorAll('.opts button').forEach(function (b) {
    b.addEventListener('click', function () {
      var t = b.closest('form').querySelector('textarea');
      t.value = b.dataset.text;
      t.focus();
    });
  });
</script>
</body></html>`;
}

// ---------- שרת ----------
function readBody(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > 1e6) {
        reject(new Error('body too large'));
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function send(res, status, type, body, headers = {}) {
  res.writeHead(status, { 'Content-Type': type, ...headers });
  res.end(body);
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, 'http://local');

    // נקודת הקצה של Twilio: אימות לפי חתימה, לא לפי סיסמה
    if (req.method === 'POST' && url.pathname === '/webhook/whatsapp') {
      const raw = await readBody(req);
      const params = Object.fromEntries(new URLSearchParams(raw));
      if (!validTwilioSignature(PUBLIC_URL + '/webhook/whatsapp', params, req.headers['x-twilio-signature'])) {
        return send(res, 403, 'text/plain', 'bad signature');
      }
      // מחזירים מיד תגובה ריקה, כדי ש-Twilio לא ישלח תשובה אוטומטית
      send(res, 200, 'text/xml', '<?xml version="1.0" encoding="UTF-8"?><Response/>');
      receive(params).catch((err) => console.error('קבלת הודעה נכשלה:', err));
      return;
    }

    if (!authed(req)) {
      return send(res, 401, 'text/plain', 'Unauthorized', { 'WWW-Authenticate': 'Basic realm="journal"' });
    }

    if (req.method === 'GET' && url.pathname === '/') {
      const entries = (await mutate((j) => j.slice())).reverse();
      return send(res, 200, 'text/html; charset=utf-8', renderPage(entries, url.searchParams.get('msg')));
    }

    const m = url.pathname.match(/^\/(approve|ignore)\/([\w-]+)$/);
    if (req.method === 'POST' && m) {
      const form = new URLSearchParams(await readBody(req));
      const msg = m[1] === 'approve' ? await approve(m[2], form.get('text')) : await ignore(m[2]);
      res.writeHead(303, { Location: '/?msg=' + encodeURIComponent(msg) });
      return res.end();
    }

    send(res, 404, 'text/plain', 'Not found');
  } catch (err) {
    console.error(err);
    send(res, 500, 'text/plain', 'Server error');
  }
});

server.listen(PORT, () => console.log(`listening on ${PORT}`));
