// האפליקציה: קליטה מ-Twilio, יומן, דף אישור, ושליחה. עובדת מקומית ובפריסה (Vercel).
import crypto from 'node:crypto';
import { createStorage } from './storage.mjs';

export function loadConfig(env = process.env) {
  const cfg = {
    publicUrl: (env.PUBLIC_URL || `http://localhost:${env.PORT || 3000}`).replace(/\/$/, ''),
    twilioSid: env.TWILIO_ACCOUNT_SID || '',
    twilioToken: env.TWILIO_AUTH_TOKEN || '',
    waFrom: env.TWILIO_WHATSAPP_FROM || '',
    twilioApi: env.TWILIO_API_BASE || 'https://api.twilio.com',
    uiUser: env.UI_USER || 'admin',
    uiPass: env.UI_PASS || '',
    anthropicKey: env.ANTHROPIC_API_KEY || '',
    draftModel: env.DRAFT_MODEL || 'claude-haiku-5-5',
  };
  const missing = Object.entries({
    TWILIO_AUTH_TOKEN: cfg.twilioToken,
    UI_PASS: cfg.uiPass,
    TWILIO_ACCOUNT_SID: cfg.twilioSid,
    TWILIO_WHATSAPP_FROM: cfg.waFrom,
  })
    .filter(([, v]) => !v)
    .map(([k]) => k);
  return { ...cfg, missing };
}

const SYSTEM = [
  'אתה עוזר שקורא הודעות וואטסאפ נכנסות.',
  'החזר JSON בלבד, בפורמט: {"summary": "...", "drafts": ["...", "...", "..."]}.',
  'summary: משפט אחד בעברית שמתאר מה ההודעה רוצה.',
  'drafts: שלוש תשובות קצרות וטבעיות בשפת ההודעה, שונות זו מזו (למשל: אישור, תשובה נימוסית שדוחה או דוחה לזמן אחר, שאלת הבהרה).',
  'אל תמציא עובדות, תאריכים, מספרים או הסכמות שלא מופיעים בהודעה.',
].join('\n');

export function createApp({ config, storage }) {
  const { publicUrl, twilioSid, twilioToken, waFrom, twilioApi, uiUser, uiPass, anthropicKey, draftModel } = config;

  function safeEqual(a, b) {
    const ba = Buffer.from(String(a));
    const bb = Buffer.from(String(b));
    return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
  }

  function validTwilioSignature(url, params, header) {
    if (!header || !twilioToken) return false;
    let data = url;
    for (const key of Object.keys(params).sort()) data += key + params[key];
    const expected = crypto.createHmac('sha1', twilioToken).update(data, 'utf8').digest('base64');
    return safeEqual(expected, header);
  }

  function authed(req) {
    const h = req.headers.authorization || '';
    if (!h.startsWith('Basic ')) return false;
    const [user, pass] = Buffer.from(h.slice(6), 'base64').toString().split(':');
    return safeEqual(user, uiUser) && safeEqual(pass ?? '', uiPass);
  }

  async function analyze(body) {
    const fallback = { summary: body.slice(0, 200), drafts: [] };
    if (!anthropicKey || !body) return fallback;
    try {
      const r = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: { 'x-api-key': anthropicKey, 'anthropic-version': '2023-06-01', 'content-type': 'application/json' },
        body: JSON.stringify({
          model: draftModel,
          max_tokens: 400,
          system: SYSTEM,
          messages: [{ role: 'user', content: body }],
        }),
        signal: AbortSignal.timeout(10000),
      });
      const j = await r.json();
      const text = j.content?.[0]?.text || '';
      const parsed = JSON.parse(text.match(/\{[\s\S]*\}/)[0]);
      return { summary: String(parsed.summary || ''), drafts: (parsed.drafts || []).slice(0, 3).map(String) };
    } catch (err) {
      console.error('ניתוח נכשל, ממשיכים בלי טיוטות:', err.message);
      return fallback;
    }
  }

  async function sendWhatsApp(to, text) {
    const r = await fetch(`${twilioApi}/2010-04-01/Accounts/${twilioSid}/Messages.json`, {
      method: 'POST',
      headers: {
        Authorization: 'Basic ' + Buffer.from(`${twilioSid}:${twilioToken}`).toString('base64'),
        'Content-Type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams({ From: waFrom, To: to, Body: text }),
      signal: AbortSignal.timeout(15000),
    });
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.message || `HTTP ${r.status}`);
    return j.sid;
  }

  async function receive(params) {
    const sid = params.MessageSid;
    const body = params.Body || '';
    const mediaUrls = Array.from({ length: Number(params.NumMedia || 0) }, (_, i) => params[`MediaUrl${i}`]);
    if (await storage.findBySid(sid)) return; // Twilio עלול לשלוח את אותה הודעה פעמיים
    const a = await analyze(body || (mediaUrls.length ? '[הודעה עם מדיה בלבד]' : ''));
    await storage.insert({
      id: crypto.randomUUID(),
      message_sid: sid,
      received_at: new Date().toISOString(),
      from_number: params.From,
      profile_name: params.ProfileName || '',
      body,
      media_urls: mediaUrls,
      summary: a.summary,
      drafts: a.drafts,
      draft: a.drafts[0] || '',
      status: 'pending',
      reply: null,
      error: null,
    });
  }

  async function approve(id, text) {
    const reply = (text || '').trim();
    if (!reply) return 'התשובה ריקה, לא נשלח כלום';
    if (reply.length > 1500) return 'התשובה ארוכה מדי';

    const claimed = await storage.claim(id, ['pending', 'failed'], { status: 'sending', draft: reply });
    if (claimed.missing) return 'ההודעה לא נמצאה';
    if (claimed.conflict) return 'ההודעה כבר טופלה';

    try {
      const sid = await sendWhatsApp(claimed.row.from_number, reply);
      await storage.update(id, { status: 'sent', error: null, reply: { text: reply, sent_at: new Date().toISOString(), sid } });
      return 'התשובה נשלחה';
    } catch (err) {
      await storage.update(id, { status: 'failed', error: err.message });
      return 'השליחה נכשלה: ' + err.message;
    }
  }

  async function ignore(id) {
    const r = await storage.claim(id, ['pending'], { status: 'ignored' });
    if (r.missing) return 'ההודעה לא נמצאה';
    if (r.conflict) return 'ההודעה כבר טופלה';
    return 'סומן כלא נענה';
  }

  return { publicUrl, validTwilioSignature, authed, receive, approve, ignore, storage };
}

// ---------- תצוגה ----------
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const STATUS_TEXT = { pending: 'ממתינה לאישור', sending: 'בשליחה', sent: 'נשלחה', failed: 'נכשלה', ignored: 'לא נענתה' };
const when = (iso) => new Date(iso).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem' });

function renderCard(e) {
  const drafts = Array.isArray(e.drafts) ? e.drafts : [];
  const options = drafts.map((d) => `<button type="button" data-text="${esc(d)}">${esc(d)}</button>`).join('');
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
    body = `<p class="st">נשלח ב-${esc(when(e.reply.sent_at))}:</p><div class="msg out">${esc(e.reply.text)}</div>`;
  } else {
    body = `<p class="st">${esc(STATUS_TEXT[e.status])}</p>`;
  }
  return `
    <article class="card">
      <div class="meta">${esc(e.profile_name || e.from_number)} · ${esc(when(e.received_at))} · ${esc(STATUS_TEXT[e.status])}</div>
      <div class="msg">${esc(e.body || '(ללא טקסט)')}</div>
      ${e.summary ? `<p class="summary"><b>מה ההודעה:</b> ${esc(e.summary)}</p>` : ''}
      ${body}
    </article>`;
}

export function renderPage(entries, flash) {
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

// ---------- HTTP ----------
function readBody(req) {
  if (req.body !== undefined) {
    // Vercel כבר פרסר את הגוף
    return Promise.resolve(typeof req.body === 'string' ? req.body : new URLSearchParams(req.body).toString());
  }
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

export function createHandler(app) {
  return async function handle(req, res) {
    try {
      const url = new URL(req.url, 'http://local');

      if (req.method === 'POST' && url.pathname === '/webhook/whatsapp') {
        const raw = await readBody(req);
        const params = Object.fromEntries(new URLSearchParams(raw));
        if (!app.validTwilioSignature(app.publicUrl + '/webhook/whatsapp', params, req.headers['x-twilio-signature'])) {
          return send(res, 403, 'text/plain', 'bad signature');
        }
        // מחזירים תגובה ריקה ל-Twilio, ומעבדים את ההודעה לפני שהפונקציה נסגרת
        await app.receive(params).catch((err) => console.error('קבלת הודעה נכשלה:', err));
        return send(res, 200, 'text/xml', '<?xml version="1.0" encoding="UTF-8"?><Response/>');
      }

      if (!app.authed(req)) {
        return send(res, 401, 'text/plain', 'Unauthorized', { 'WWW-Authenticate': 'Basic realm="journal"' });
      }

      if (req.method === 'GET' && url.pathname === '/') {
        const entries = await app.storage.list();
        return send(res, 200, 'text/html; charset=utf-8', renderPage(entries, url.searchParams.get('msg')));
      }

      const m = url.pathname.match(/^\/(approve|ignore)\/([\w-]+)$/);
      if (req.method === 'POST' && m) {
        const form = new URLSearchParams(await readBody(req));
        const msg = m[1] === 'approve' ? await app.approve(m[2], form.get('text')) : await app.ignore(m[2]);
        res.writeHead(303, { Location: '/?msg=' + encodeURIComponent(msg) });
        return res.end();
      }

      send(res, 404, 'text/plain', 'Not found');
    } catch (err) {
      console.error(err);
      send(res, 500, 'text/plain', 'Server error');
    }
  };
}

// חיבור ברירת מחדל לסביבה: נוצר פעם אחת ונשמר בזיכרון של הפונקציה
let defaultHandle = null;
export function handle(req, res) {
  if (!defaultHandle) {
    const config = loadConfig();
    if (config.missing.length) {
      return send(res, 500, 'text/plain', 'חסרים משתני סביבה: ' + config.missing.join(', '));
    }
    const app = createApp({ config, storage: createStorage(process.env) });
    defaultHandle = createHandler(app);
  }
  return defaultHandle(req, res);
}
