import fs from 'node:fs';
import path from 'node:path';
export const HERE = path.resolve(import.meta.dirname, '..');
export const REPO = process.env.REPO || path.resolve(HERE, '..'); // the resume modifier itself, mounted read only
export const REPO_RW = process.env.REPO_RW || REPO; // same folder, writable: only remember.js (facts) uses it
export const HOST_REPO = process.env.HOST_REPO || REPO; // where that folder is on your computer, for messages
export const SAVE_DIR = process.env.SAVE_DIR || path.join(REPO_RW, 'tailored'); // "Save resume" puts PDFs here
export const HOST_SAVE_DIR = process.env.HOST_SAVE_DIR || SAVE_DIR;
export const DATA = process.env.DATA || path.join(HERE, 'data');
export const WORK = path.join(DATA, 'work'); // where tools/apply.js runs, on a fresh copy of the rules and database
export const PORT = +(process.env.PORT || 4848);
export const MODEL = process.env.CLAUDE_MODEL || 'claude-opus-5-6';
// The Google service account: from studio/.env, or the JSON file Google gives you, saved as data/google-service-account.json.
const fromEnv = process.env.GOOGLE_CLIENT_EMAIL && process.env.GOOGLE_PRIVATE_KEY ? { client_email: process.env.GOOGLE_CLIENT_EMAIL, private_key: process.env.GOOGLE_PRIVATE_KEY.replace(/\\n/g, '\n') } : null;
delete process.env.GOOGLE_PRIVATE_KEY; // so the programs this app starts (Claude, LibreOffice) never see it
export const googleKey = () => { const k = fromEnv || readJson(path.join(DATA, 'google-service-account.json'), null); if (!k) throw new Error('The Google key is missing. Set GOOGLE_CLIENT_EMAIL and GOOGLE_PRIVATE_KEY in studio/.env'); return k; };
export const EXTENSION = 'chrome-extension://foajfdnajijmghobjoedojbicolhhagj'; // fixed by "key" in extension/manifest.json; the only thing allowed to frame /panel
const on = (v) => /^(1|true|yes|on)$/i.test(v || '');
export const EUROPE = on(process.env.SHOW_EUROPE);
export const WORK_AUTH = on(process.env.CHECK_WORK_AUTH ?? '1'); // ask before making a resume for a posting that wants citizenship or doesn't sponsor
const tab = (name, d) => process.env[name] || d;
export const SHEET = { id: process.env.GOOGLE_SHEET_ID || '', lists: [{ region: 'us', tab: tab('SHEET_TAB_TO_APPLY', 'To Apply'), applied: tab('SHEET_TAB_APPLIED', 'Applied') }, ...(EUROPE ? [{ region: 'europe', tab: tab('SHEET_TAB_EUROPE_TO_APPLY', 'Europe To Apply'), applied: tab('SHEET_TAB_EUROPE_APPLIED', 'Europe Applied') }] : [])] };
export const readJson = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { if (e.code === 'ENOENT' && d !== undefined) return d; throw e; } };
export function writeJson(f, v) { fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(`${f}.tmp`, JSON.stringify(v, null, 1), { mode: 0o600 }); fs.renameSync(`${f}.tmp`, f); }
export const today = () => new Date().toLocaleDateString('en-CA');
export const fileKey = (key) => key.replace(/[^a-z0-9._-]+/gi, '_').slice(0, 120);
export function limiter(max) {
  let n = 0; const q = [];
  const next = () => { if (n >= max || !q.length) return; n++; const { fn, res, rej } = q.shift(); Promise.resolve().then(fn).then(res, rej).finally(() => { n--; next(); }); };
  return (fn) => new Promise((res, rej) => { q.push({ fn, res, rej }); next(); });
}
