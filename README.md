# WhatUp-GH: יומן וואטסאפ עם אישור תשובה

הכלי מקבל הודעות וואטסאפ דרך Twilio, שומר כל הודעה ביומן עם תקציר וטיוטות, ומשלח תשובה רק אחרי לחיצה על "אשר ושלח".

## תיעוד
- `docs/SPEC.md`: אפיון, כולל החשיבה המקדימה (אסתרטגיה).
- `docs/ARCHITECTURE.md`: רכיבים, נקודות קצה, מצבים, אבטחה ומשתני סביבה.
- `docs/WORKLOG.md`: מה נבנה, מה נבדק, ומה נשאר פתוח.
- `CLAUDE.md`: כללים לאפליקציה הזו.

## דרישות
1. Node.js 18 ומעלה. אין תלויות חיצוניות.
2. חשבון Twilio עם WhatsApp Sandbox, או מספר WhatsApp Business.
3. כתובת HTTPS ציבורית, למשל ngrok או Cloudflare Tunnel.

## הפעלה
```bash
export TWILIO_ACCOUNT_SID=ACxxxxxxxx
export TWILIO_AUTH_TOKEN=xxxxxxxx
export TWILIO_WHATSAPP_FROM=whatsapp:+14155238886
export PUBLIC_URL=https://your-tunnel.example.com
export UI_PASS=choose-a-strong-password
# רשות: תקציר וטיוטות
export ANTHROPIC_API_KEY=sk-ant-xxxxxxxx

npm start
```

בהגדרות WhatsApp Sandbox ב-Twilio, בשדה "WHEN A MESSAGE COMES IN", הזינו:
```
https://your-tunnel.example.com/webhook/whatsapp
```
השיטה: POST.

פתחו את היומן ב-`PUBLIC_URL`. שם המשתמש ברירת מחדל: `admin`, והסיסמה היא `UI_PASS`.

## בדיקות
```bash
npm test
```

## תמונות
- `docs/screenshots/journal-desktop.png`
- `docs/screenshots/journal-mobile.png`
