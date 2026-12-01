// נקודת הכניסה ב-Vercel: כל הבקשות עוברות לאפליקציה.
import { handle } from '../src/app.mjs';

export default function vercelHandler(req, res) {
  return handle(req, res);
}
