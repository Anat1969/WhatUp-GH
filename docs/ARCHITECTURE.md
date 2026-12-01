# ארכיטקטורה

## רכיבים
| קובץ | תפקיד |
|---|---|
| `scripts/local.mjs` | השרת כולו: קליטה, יומן, תצוגה, שליחה |
| `tests/app.test.mjs` | בדיקה מקצה לקצה מול Twilio מדומה |
| `data/journal.json` | היומן (נוצר בריצה, לא בגיט) |

## נקודות קצה
| שיטה | נתיב | אימות | תפקיד |
|---|---|---|---|
| POST | `/webhook/whatsapp` | חתימה של Twilio | קליטת הודעה |
| GET | `/` | Basic Auth | דף היומן |
| POST | `/approve/:id` | Basic Auth | אישור ושליחה |
| POST | `/ignore/:id` | Basic Auth | סימון "לא לענות" |

## מצבי הודעה
`pending` ← קליטה.
`pending` → `sending` ← אישור.
`sending` → `sent` (הצלחה) או `failed` (כשל, ניתן לנסות שוב).
`pending` → `ignored` ← "לא לענות".
מעברים אחרים נדחים.

## זרימה: אישור
1. הדף שולח את הטקסט ל-`/approve/:id`.
2. השרת מסמן `sending` ושומר ליומן. זה בתור אחד.
3. השרת שולח ל-Twilio REST עם Basic Auth.
4. תוצאה נשמרת: `sent` עם מזהה הודעה, או `failed` עם שגיאה.

## אבטחה
- חתימת Twilio: HMAC-SHA1 על כתובת מלאה ושדות ממוינים, השוואה בזמן קבוע.
- סיסמה: השרת לא עולה בלי `UI_PASS`.
- אין סודות בקוד. כל הערכים במשתני סביבה.
- גודל גוף בקשה מוגבל ל-1MB.

## משתני סביבה
| שם | חובה | תיאור |
|---|---|---|
| `TWILIO_ACCOUNT_SID` | כן | מזהה החשבון |
| `TWILIO_AUTH_TOKEN` | כן | טוקן, משמש גם לחתימה |
| `TWILIO_WHATSAPP_FROM` | כן | מספר השולח, בתבנית `whatsapp:+...` |
| `UI_PASS` | כן | סיסמה לדף היומן |
| `PUBLIC_URL` | מומלץ | הכתובת הציבורית, נדרשת לאימות החתימה |
| `UI_USER` | לא | ברירת מחדל `admin` |
| `ANTHROPIC_API_KEY` | לא | לתקציר וטיוטות |
| `DRAFT_MODEL` | לא | ברירת מחדל `claude-haiku-5-5` |
| `TWILIO_API_BASE` | לא | לבדיקות בלבד |
| `JOURNAL_FILE` | לא | נתיב היומן |
| `PORT` | לא | ברירת מחדל 3000 |

## מה נבדק ומה לא
נבדק אוטומטית: חתימה, שמירה, כפילות, סיסמה, שליחה, אישור כפול, תשובה ריקה, וסימון "לא לענות".
לא נבדק: שליחה אמיתית לוואטסאפ, וחלון 24 השעות.

## אחסון ופריסה (עדכון)
- `src/storage.mjs`: שני מימושים. קובץ מקומי לפיתוח ובדיקות, ו-Supabase בפריסה. הבחירה לפי `SUPABASE_URL`.
- טבלה: `public.whatup_journal` ב-Supabase (פרויקט `cultura-GH`), עם RLS פעיל בלי מדיניות. הגישה רק מהשרת עם `SUPABASE_SERVICE_ROLE_KEY`.
- עדכון סטטוס נעשה כעדכון מותנה (`status in (...)`), כך שאישור כפול לא נשלח פעמיים גם בין מופעים שונים.
- פריסה: Vercel, פרויקט `lorsal`, דרך `vercel.json` ו-`api/index.mjs`.
- משתנים נוספים בפריסה: `SUPABASE_SERVICE_ROLE_KEY`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_WHATSAPP_FROM`, `UI_PASS`.
