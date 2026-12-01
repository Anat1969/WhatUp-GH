// שכבת אחסון ליומן. שתי מימושים: קובץ מקומי (פיתוח ובדיקות) ו-Supabase (פריסה).
import fs from 'node:fs';
import path from 'node:path';

// ---------- קובץ מקומי ----------
export function fileStorage(file) {
  let queue = Promise.resolve();
  const load = () => {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      if (err.code === 'ENOENT') return [];
      throw err; // קובץ פגום לא נדרס בשקט
    }
  };
  const save = (rows) => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify(rows, null, 2));
    fs.renameSync(file + '.tmp', file);
  };
  // כל שינוי עובר בתור, כך ששתי כתיבות במקביל לא ידרסו זו את זו
  const run = (fn) => {
    const p = queue.then(() => {
      const rows = load();
      const result = fn(rows);
      save(rows);
      return result;
    });
    queue = p.catch(() => {});
    return p;
  };
  return {
    kind: 'file',
    list: () => run((rows) => rows.slice()),
    get: (id) => run((rows) => rows.find((r) => r.id === id) ?? null),
    findBySid: (sid) => run((rows) => rows.some((r) => r.message_sid === sid)),
    insert: (row) => run((rows) => {
      if (rows.some((r) => r.message_sid === row.message_sid)) return false;
      rows.push(row);
      return true;
    }),
    // עדכון אטומי: מתעדכן רק אם הסטטוס הנוכחי נמצא ב-from
    claim: (id, from, patch) => run((rows) => {
      const r = rows.find((x) => x.id === id);
      if (!r) return { missing: true };
      if (!from.includes(r.status)) return { conflict: r.status };
      Object.assign(r, patch);
      return { row: r };
    }),
    update: (id, patch) => run((rows) => {
      const r = rows.find((x) => x.id === id);
      if (r) Object.assign(r, patch);
      return r ?? null;
    }),
  };
}

// ---------- Supabase (PostgREST) ----------
export function supabaseStorage({ url, key, table = 'whatup_journal' }) {
  const base = `${url.replace(/\/$/, '')}/rest/v1/${table}`;
  const headers = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' };
  const call = async (method, query = '', body, prefer = 'return=representation') => {
    const r = await fetch(base + query, {
      method,
      headers: { ...headers, Prefer: prefer },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(10000),
    });
    const text = await r.text();
    if (!r.ok) throw new Error(`Supabase ${r.status}: ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : [];
  };
  return {
    kind: 'supabase',
    list: () => call('GET', '?select=*&order=received_at.desc'),
    get: async (id) => (await call('GET', `?id=eq.${encodeURIComponent(id)}&select=*`))[0] ?? null,
    findBySid: async (sid) => (await call('GET', `?message_sid=eq.${encodeURIComponent(sid)}&select=id`)).length > 0,
    insert: async (row) => {
      try {
        await call('POST', '', row);
        return true;
      } catch (err) {
        if (/409|duplicate/i.test(err.message)) return false; // message_sid ייחודי
        throw err;
      }
    },
    claim: async (id, from, patch) => {
      const inList = `in.(${from.join(',')})`;
      const rows = await call('PATCH', `?id=eq.${encodeURIComponent(id)}&status=${inList}`, patch);
      if (rows.length) return { row: rows[0] };
      const cur = await call('GET', `?id=eq.${encodeURIComponent(id)}&select=status`);
      return cur.length ? { conflict: cur[0].status } : { missing: true };
    },
    update: async (id, patch) => (await call('PATCH', `?id=eq.${encodeURIComponent(id)}`, patch))[0] ?? null,
  };
}


// ---------- זיכרון (הדגמה בפריסה בלי אחסון חיצוני) ----------
// נתונים נשמרים רק בזמן ריצה של הפונקציה, ולכן לא מתמידים. מסומנים כדוגמה.
export function memoryStorage(seed = []) {
  const rows = seed.map((r) => ({ ...r }));
  const ok = (v) => Promise.resolve(v);
  return {
    kind: "memory",
    list: () => ok(rows.slice()),
    get: (id) => ok(rows.find((r) => r.id === id) ?? null),
    findBySid: (sid) => ok(rows.some((r) => r.message_sid === sid)),
    insert: (row) => {
      if (rows.some((r) => r.message_sid === row.message_sid)) return ok(false);
      rows.push(row);
      return ok(true);
    },
    claim: (id, from, patch) => {
      const r = rows.find((x) => x.id === id);
      if (!r) return ok({ missing: true });
      if (!from.includes(r.status)) return ok({ conflict: r.status });
      Object.assign(r, patch);
      return ok({ row: r });
    },
    update: (id, patch) => {
      const r = rows.find((x) => x.id === id);
      if (r) Object.assign(r, patch);
      return ok(r ?? null);
    },
  };
}

const DEMO_ROWS = [
  { id: "demo-1", message_sid: "DEMO1", received_at: "2026-12-01T09:12:00Z", from_number: "whatsapp:+972500000001", profile_name: "דוגמה: דנה", body: "היי, מתי נוכל להיפגש השבוע?", media_urls: [], summary: "שואלת מתי אפשר להיפגש השבוע.", drafts: ["נוכל ביום חמישי, מתאים לך?", "אשמח, אבדוק את היומן ואחזור אליך.", "מה דעתך על יום שלישי?"], draft: "נוכל ביום חמישי, מתאים לך?", status: "pending", reply: null, error: null },
  { id: "demo-2", message_sid: "DEMO2", received_at: "2026-12-01T09:40:00Z", from_number: "whatsapp:+972500000002", profile_name: "דוגמה: יוסי", body: "תזכיר לי לשלוח את החשבונית עד יום חמישי", media_urls: [], summary: "מבקש תזכורת לשלוח חשבונית עד יום חמישי.", drafts: ["בטח, אזכיר לך מחר בבוקר.", "אשלח עד יום רביעי."], draft: "בטח, אזכיר לך מחר בבוקר.", status: "pending", reply: null, error: null },
];

export function createStorage(env) {
  if (env.VERCEL && !env.SUPABASE_URL) return memoryStorage(DEMO_ROWS);
  if (env.SUPABASE_URL) {
    if (!env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('חסר SUPABASE_SERVICE_ROLE_KEY');
    return supabaseStorage({ url: env.SUPABASE_URL, key: env.SUPABASE_SERVICE_ROLE_KEY });
  }
  return fileStorage(env.JOURNAL_FILE || path.resolve('data/journal.json'));
}
