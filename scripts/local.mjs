// הרצה מקומית: שרת HTTP רגיל. בפריסה נכנסים דרך api/index.mjs.
import http from 'node:http';
import { loadConfig, createApp, createHandler } from '../src/journal-app.mjs';
import { createStorage } from '../src/storage.mjs';

const config = loadConfig();
if (!config.uiPass || config.missing.length) {
  console.error('חסרים משתני סביבה: ' + config.missing.join(', '));
  process.exit(1);
}

const PORT = Number(process.env.PORT || 3000);
const app = createApp({ config, storage: createStorage(process.env) });
http.createServer(createHandler(app)).listen(PORT, () => console.log(`listening on ${PORT}`));
