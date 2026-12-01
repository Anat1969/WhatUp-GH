// בדיקה אוטומטית: שרת Twilio מדומה, webhook חתום, אישור ושליחה.
import http from 'node:http';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';

const TOKEN = 'test-token';
const SID = 'ACtest000';
const UI_PASS = 'pw123';
const APP_PORT = 4011;
const MOCK_PORT = 4010;
const JOURNAL = path.resolve('data/test-journal.json');
const PUBLIC = `http://localhost:${APP_PORT}`;
const sent = [];

// Twilio מדומה: מקבל הודעות שליחה ומחזיר sid
const mock = http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const auth = req.headers.authorization || '';
    const expected = 'Basic ' + Buffer.from(`${SID}:${TOKEN}`).toString('base64');
    if (auth !== expected) {
      res.writeHead(401).end('{"message":"bad auth"}');
      return;
    }
    sent.push(Object.fromEntries(new URLSearchParams(raw)));
    res.writeHead(201, { 'Content-Type': 'application/json' }).end(JSON.stringify({ sid: 'SMmock' + sent.length }));
  });
});

// חתימה לפי התיעוד של Twilio, מיושמת כאן באופן עצמאי כדי לבדוק את השרת
function twilioSig(url, params) {
  let data = url;
  for (const k of Object.keys(params).sort()) data += k + params[k];
  return crypto.createHmac('sha1', TOKEN).update(data, 'utf8').digest('base64');
}

const app = spawn('node', ['scripts/local.mjs'], {
  env: {
    ...process.env,
    PORT: String(APP_PORT),
    PUBLIC_URL: PUBLIC,
    TWILIO_ACCOUNT_SID: SID,
    TWILIO_AUTH_TOKEN: TOKEN,
    TWILIO_WHATSAPP_FROM: 'whatsapp:+14155238886',
    TWILIO_API_BASE: `http://localhost:${MOCK_PORT}`,
    UI_PASS,
    JOURNAL_FILE: JOURNAL,
    ANTHROPIC_API_KEY: '',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let appLog = '';
app.stdout.on('data', (d) => (appLog += d));
app.stderr.on('data', (d) => (appLog += d));

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const auth = 'Basic ' + Buffer.from(`admin:${UI_PASS}`).toString('base64');

async function postWebhook(params, sign = true) {
  const body = new URLSearchParams(params).toString();
  const headers = { 'Content-Type': 'application/x-www-form-urlencoded' };
  if (sign) headers['X-Twilio-Signature'] = twilioSig(PUBLIC + '/webhook/whatsapp', params);
  return fetch(PUBLIC + '/webhook/whatsapp', { method: 'POST', headers, body });
}

async function waitForJournal(pred, tries = 50) {
  for (let i = 0; i < tries; i++) {
    const j = fs.existsSync(JOURNAL) ? JSON.parse(fs.readFileSync(JOURNAL, 'utf8')) : [];
    if (pred(j)) return j;
    await wait(100);
  }
  throw new Error('journal condition not met; app log:\n' + appLog);
}

let failed = 0;
async function test(name, fn) {
  try {
    await fn();
    console.log('ok  ', name);
  } catch (err) {
    failed++;
    console.log('FAIL', name, '\n', err.message);
  }
}

mock.listen(MOCK_PORT);
try {
  await waitFor(() => appLog.includes('listening'));
  if (fs.existsSync(JOURNAL)) fs.rmSync(JOURNAL);

  const incoming = {
    MessageSid: 'SMin1',
    From: 'whatsapp:+972501234567',
    To: 'whatsapp:+14155238886',
    Body: 'היי, מתי נוכל להיפגש השבוע?',
    ProfileName: 'דנה',
    NumMedia: '0',
  };

  await test('webhook בלי חתימה נדחה', async () => {
    const r = await postWebhook(incoming, false);
    assert.equal(r.status, 403);
  });

  await test('webhook חתום נקלט ונשמר ביומן', async () => {
    const r = await postWebhook(incoming);
    assert.equal(r.status, 200);
    const j = await waitForJournal((j) => j.length === 1);
    assert.equal(j[0].body, incoming.Body);
    assert.equal(j[0].status, 'pending');
    assert.equal(j[0].profile_name, 'דנה');
  });

  await test('הודעה כפולה (אותו MessageSid) לא נרשמת פעמיים', async () => {
    await postWebhook(incoming);
    await wait(300);
    const j = JSON.parse(fs.readFileSync(JOURNAL, 'utf8'));
    assert.equal(j.length, 1);
  });

  await test('דף היומן דורש סיסמה', async () => {
    const r = await fetch(PUBLIC + '/');
    assert.equal(r.status, 401);
  });

  await test('דף היומן מוצג בעברית עם ההודעה', async () => {
    const r = await fetch(PUBLIC + '/', { headers: { Authorization: auth } });
    assert.equal(r.status, 200);
    const html = await r.text();
    assert.match(html, /dir="rtl"/);
    assert.ok(html.includes('מתי נוכל להיפגש'));
  });

  const id = JSON.parse(fs.readFileSync(JOURNAL, 'utf8'))[0].id;

  await test('תשובה ריקה לא נשלחת', async () => {
    await fetch(PUBLIC + `/approve/${id}`, {
      method: 'POST',
      headers: { Authorization: auth, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'text=+++',
      redirect: 'manual',
    });
    assert.equal(sent.length, 0);
  });

  await test('אישור שולח את התשובה ל-WhatsApp של השולח', async () => {
    const r = await fetch(PUBLIC + `/approve/${id}`, {
      method: 'POST',
      headers: { Authorization: auth, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ text: 'נוכל ביום חמישי, מתאים?' }).toString(),
      redirect: 'manual',
    });
    assert.equal(r.status, 303);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].To, 'whatsapp:+972501234567');
    assert.equal(sent[0].From, 'whatsapp:+14155238886');
    assert.equal(sent[0].Body, 'נוכל ביום חמישי, מתאים?');
    const j = JSON.parse(fs.readFileSync(JOURNAL, 'utf8'));
    assert.equal(j[0].status, 'sent');
    assert.equal(j[0].reply.sid, 'SMmock1');
  });

  await test('אישור כפול לא שולח שוב', async () => {
    await fetch(PUBLIC + `/approve/${id}`, {
      method: 'POST',
      headers: { Authorization: auth, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'text=שוב',
      redirect: 'manual',
    });
    assert.equal(sent.length, 1);
  });

  await test('הודעה שלא נענתה מסומנת ולא נשלח בה כלום', async () => {
    await postWebhook({ ...incoming, MessageSid: 'SMin2', Body: 'סתם עדכון' });
    const j = await waitForJournal((j) => j.length === 2);
    const id2 = j[1].id;
    await fetch(PUBLIC + `/ignore/${id2}`, { method: 'POST', headers: { Authorization: auth }, redirect: 'manual' });
    const after = JSON.parse(fs.readFileSync(JOURNAL, 'utf8'));
    assert.equal(after[1].status, 'ignored');
    assert.equal(sent.length, 1);
  });
} finally {
  app.kill();
  mock.close();
  if (fs.existsSync(JOURNAL)) fs.rmSync(JOURNAL);
}

console.log(failed ? `\n${failed} בדיקות נכשלו` : '\nכל הבדיקות עברו');
process.exit(failed ? 1 : 0);

function waitFor(pred) {
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const t = setInterval(() => {
      if (pred()) {
        clearInterval(t);
        resolve();
      } else if (Date.now() - started > 5000) {
        clearInterval(t);
        reject(new Error('app did not start: ' + appLog));
      }
    }, 50);
  });
}
