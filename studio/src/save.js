// "Save resume": puts the PDF in RESUME_SAVE_DIR (tailored/ unless you set another). Never replaces a file this app didn't write.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA, SAVE_DIR, HOST_SAVE_DIR, readJson, writeJson } from './config.js';
const FILE = path.join(DATA, 'saved.json'), hash = (b) => crypto.createHash('sha256').update(b).digest('hex');
export function savePdf(key, pdf, fileName) {
  const dir = SAVE_DIR, saved = readJson(FILE, {}), body = fs.readFileSync(pdf), base = path.basename(fileName, '.pdf').slice(0, 180);
  fs.mkdirSync(dir, { recursive: true });
  for (let v = 1; v < 100; v++) {
    const name = `${base}${v > 1 ? ` v${v}` : ''}.pdf`, f = path.join(dir, name);
    if (fs.existsSync(f)) {
      const now = hash(fs.readFileSync(f)); if (now === hash(body)) return { name, folder: HOST_SAVE_DIR };
      if (saved[name]?.key !== key || saved[name].hash !== now) continue; // someone else's, or edited since
    }
    fs.writeFileSync(`${f}.part`, body); fs.renameSync(`${f}.part`, f);
    saved[name] = { key, hash: hash(body) }; writeJson(FILE, saved);
    return { name, folder: HOST_SAVE_DIR };
  }
  throw new Error('There are too many versions of this resume in that folder');
}
