// נקודת הכניסה ב-Vercel: כל הבקשות עוברות לאפליקציה.
import { handle } from '../src/journal-app.mjs';

export default function vercelHandler(req, res) {
  return handle(req, res);
}
