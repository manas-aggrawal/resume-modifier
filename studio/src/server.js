// The local web server: job list, queue, files, chat and sign-in.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { HERE, DATA, PORT, SHEET, EUROPE, EXTENSION, HOST_REPO, HOST_SAVE_DIR, readJson, writeJson, limiter } from './config.js';
import { listJobs, markApplied, undoApplied, removeListed, asCells, changedSheet } from './sheet.js';
import { make, library, fileDir, hold, letGo, goBack, adopt, picture, answerLines, NeedsYou } from './resume.js';
import { signedIn, startLogin, finishLogin, SignedOut, UsageLimit } from './claude.js';
import { parseJob, sameRole } from './jobkey.mjs';
import { pageJob } from './jd.js';
import { savePdf } from './save.js';
import { thread, talk, answer, decide, onChat } from './chat.js';
import { rules, removeRule } from './remember.js';

const FILE = path.join(DATA, 'state.json');
// jobs: everything made or started here. undo: what each "Mark applied" changed. alias: other links to the same job. removed: jobs taken off the list, with what is needed to put them back.
const { jobs = {}, undo = {}, alias = {}, removed = {} } = readJson(FILE, {});
const save = () => writeJson(FILE, { jobs, undo, alias, removed });
const running = new Map(), two = limiter(2), clients = new Set();
const pub = ({ jd, pageText, eligibleOk, resumeReady, slug, cells, redo, fix, locked, mine, pdf, ...j }) => ({ ...j, redoing: redo?.what || '' });
const send = (type, v) => { const m = `event: ${type}\ndata: ${JSON.stringify(v)}\n\n`; for (const c of clients) c.write(m); };
function changed(j) { save(); send('job', pub(j)); }
onChat((t) => send('chat', t));

function drop(j) { // stopped or skipped: back to the finished version if there is one
  if (j.held) letGo(j); else { for (const k of ['step', 'progress', 'needs', 'error', 'redo']) delete j[k]; j.state = 'new'; if (!j.unlisted) delete jobs[j.key]; }
  changed(j);
}
function enqueue(j) {
  if (running.has(j.key)) return;
  Object.assign(j, { state: 'queued', step: 'Waiting for its turn', progress: 0, needs: null, error: '' }); changed(j);
  const ac = new AbortController(); running.set(j.key, ac);
  two(async () => {
    try {
      ac.signal.throwIfAborted();
      await make(j, (step, progress) => { ac.signal.throwIfAborted(); Object.assign(j, { state: 'working', step, progress: Math.max(j.progress || 0, progress) }); changed(j); }, ac.signal);
    } catch (e) {
      if (ac.signal.aborted) { running.delete(j.key); return drop(j); }
      if (e instanceof NeedsYou) Object.assign(j, { state: 'needs', needs: e.needs });
      else Object.assign(j, { state: 'error', error: e instanceof SignedOut ? 'Claude is signed out. Connect it, then try again.' : e instanceof UsageLimit ? `Claude’s usage limit was reached. ${e.message}` : e.message });
      if (e instanceof SignedOut) signedIn({ fresh: true });
      if (j.state === 'error') console.error(j.key, e.message);
    }
    running.delete(j.key); changed(j);
  });
}

// ---- one job, put together from the sheet, the Applied tab, chat resumes and what was made here ----
async function world() { const s = await listJobs(); return { ...s, listed: new Map(s.jobs.map((j) => [j.key, j])), lib: library() }; }
const gone = (w, key) => (removed[key] && !w.listed.has(key) && !w.applied.has(key) ? removed[key] : null); // back in the sheet = a normal job again
function view(w, key) {
  const row = w.listed.get(key), ap = w.applied.get(key), past = w.lib.get(key), own = jobs[key]; if (gone(w, key) || (!row && !ap && !past && !own)) return null;
  const { date, status, ...base } = ap || {};
  const v = { state: 'new', ...(past ? pub({ ...past, key, region: 'us' }) : {}), ...(row || ap ? pub(row || base) : {}), ...(own ? pub(own) : {}), listed: !!row, applied: ap ? { date, status } : null, canUndo: !!(ap && undo[key]) };
  return v;
}
const need = async (key) => view(await world(), String(key || '')) || (() => { throw new Error('Unknown job'); })();
const needClaude = async () => { if (!(await signedIn())) throw Object.assign(new Error('Connect Claude first'), { code: 'signin' }); };
async function redo(key, what, request = '') {
  if (!['resume', 'message'].includes(what)) throw new Error('Not something I can redo');
  await needClaude(); if (running.has(key)) throw new Error('It is being worked on right now');
  let j = jobs[key]; if (!j || (j.state === 'new' && library().has(key))) { j = await adopt(key, await need(key)); if (j) jobs[key] = j; }
  if (j?.state === 'needs' && j.needs?.kind === 'lines' && what === 'resume') { j.fix = { written: false, request: words(request) }; j.locked = null; j.mine = null; return enqueue(j); } // asked for in chat while lines wait for his call
  if (j?.state !== 'done') throw new Error('There is no finished resume to redo yet');
  hold(j); j.redo = { what, request: String(request).trim().slice(0, 4000) }; enqueue(j);
}
const pdfOf = (key) => { const f = path.join(fileDir(key), 'resume.pdf'); return jobs[key] && fs.existsSync(f) ? { pdf: f, name: jobs[key].fileName || 'resume.pdf', own: true } : ((l) => l && { pdf: l.pdf, name: path.basename(l.pdf) })(library().get(key)); };

const body = async (req) => { let s = ''; for await (const c of req) { s += c; if (s.length > 200_000) throw new Error('Too long'); } return s ? JSON.parse(s) : {}; };
const words = (v, max = 4000) => { const s = String(v || '').trim(); if (!s) throw new Error('Write something first'); if (s.length > max) throw new Error('That is too long'); return s; };
const api = {
  'GET /api/up': async () => ({ up: true }),
  'GET /api/jobs': async (_, q) => {
    if (q.get('fresh') === '1') changedSheet();
    const w = await world(), regions = new Set(SHEET.lists.map((l) => l.region)), tables = {};
    const extra = Object.values(jobs).filter((j) => regions.has(j.region || 'us') && !w.listed.has(j.key) && !w.applied.has(j.key)); // made here, but not on the list
    for (const [r, t] of Object.entries(w.tables)) tables[r] = { ...t, toApply: [...w.jobs.filter((j) => j.region === r).map((j) => ({ key: j.key, cells: j.cells })), ...extra.filter((j) => (j.region || 'us') === r).map((j) => ({ key: j.key, extra: true, cells: asCells(t.head, j) }))] };
    const keys = new Set([...w.listed.keys(), ...w.applied.keys(), ...extra.map((j) => j.key)]);
    const off = Object.entries(removed).filter(([k, r]) => gone(w, k) && regions.has(r.region)).map(([key, { company, role, url, at }]) => ({ key, company, role, url, at })).sort((a, b) => (a.at < b.at ? 1 : -1));
    return { at: w.at, regions: [...regions], tables, removed: off, jobs: [...keys].map((k) => view(w, k)) };
  },
  'GET /api/claude': async () => ({ signedIn: await signedIn({ fresh: true }) }),
  'POST /api/claude/start': async () => ({ url: await startLogin() }),
  'POST /api/claude/finish': async (b) => { await finishLogin(String(b.code || '')); return { signedIn: true }; },
  'POST /api/modify': async (b) => {
    await needClaude(); const w = await world(); let n = 0;
    for (const k of (Array.isArray(b.keys) ? b.keys : []).slice(0, 50)) {
      const v = view(w, k); if (!v || running.has(k)) continue;
      if (v.state === 'done') { await redo(k, 'resume'); n++; continue; }
      const old = jobs[k]; if (old?.held) { enqueue(old); n++; continue; }
      const { cells, ...row } = w.listed.get(k) || {}; const { listed, applied, canUndo, redoing, ...rest } = v;
      jobs[k] = { ...rest, ...row, jd: old?.jd, pageText: old?.pageText, eligibleOk: old?.eligibleOk, unlisted: old?.unlisted, createdAt: new Date().toISOString() };
      if (typeof b.text === 'string' && b.text.length > 800) jobs[k].pageText = b.text.slice(0, 30000);
      enqueue(jobs[k]); n++;
    }
    return { queued: n };
  },
  'POST /api/answer': async (b) => { // a job that needs you: paste text, go ahead, keep lines, or just retry
    const j = jobs[b.key]; if (!j) throw new Error('Unknown job'); if (running.has(j.key)) return {};
    if (typeof b.jd === 'string') { if (b.jd.trim().length < 200) throw new Error('That looks too short. Paste the whole description.'); j.jd = b.jd.trim().slice(0, 30000); }
    if (b.eligibleOk) j.eligibleOk = true;
    if (Array.isArray(b.lines)) answerLines(j, b.lines);
    enqueue(j); return {};
  },
  'POST /api/cancel': async (b) => { const j = jobs[b.key]; if (!j) throw new Error('Unknown job'); if (running.has(j.key)) running.get(j.key).abort(); else if (j.state !== 'done') drop(j); return {}; },
  'POST /api/redo': async (b) => { await redo(b.key, b.what, b.request); return {}; },
  'POST /api/restore': async (b) => { const j = jobs[b.key]; if (!j || j.state !== 'done') throw new Error('There is no earlier version'); goBack(j); changed(j); return {}; },
  'POST /api/save': async (b) => {
    const f = pdfOf(b.key); if (!f || !fs.existsSync(f.pdf)) throw new Error('No resume yet');
    const made = path.join(HOST_REPO, 'tailored'); // chat resumes are already there
    return f.own || HOST_SAVE_DIR !== made ? savePdf(b.key, f.pdf, f.name) : { name: f.name, folder: made };
  },

  // ---- the sheet ----
  'POST /api/applied': async (b) => {
    const v = await need(b.key), r = await markApplied({ key: v.key, region: v.region || 'us', company: v.company, role: v.role, location: v.location || '', url: v.url });
    if (!r.already) { undo[v.key] = { ...r, at: new Date().toISOString() }; save(); } send('sheet', {}); return { already: !!r.already, added: !r.row };
  },
  'POST /api/applied/undo': async (b) => { const u = undo[b.key]; if (!u) throw new Error('I can only undo jobs I marked'); await undoApplied(b.key, u); delete undo[b.key]; save(); send('sheet', {}); return {}; },

  'POST /api/remove': async (b) => {
    const v = await need(b.key); if (v.applied) throw new Error('You already applied to this one, so it stays in your history');
    const r = await removeListed({ key: v.key, region: v.region || 'us' }), j = jobs[v.key]; // the sheet first: if that fails, nothing changes here
    removed[v.key] = { ...r, company: v.company, role: v.role, url: v.url, at: new Date().toISOString(), job: null };
    if (running.has(v.key)) { running.get(v.key).abort(); for (let i = 0; i < 100 && j.state === 'working' && running.has(v.key); i++) await new Promise((ok) => setTimeout(ok, 100)); }
    removed[v.key].job = jobs[v.key] || null; delete jobs[v.key]; save(); send('sheet', {}); return { listed: !!r.row };
  },
  'POST /api/remove/undo': async (b) => {
    const r = removed[b.key]; if (!r) throw new Error('That job wasn’t removed here');
    if (r.row) await undoApplied(b.key, r);
    const j = jobs[b.key] ||= r.job || undefined; if (!j) delete jobs[b.key]; delete removed[b.key];
    if (j && ['queued', 'working'].includes(j.state) && !running.has(b.key)) drop(j); save(); send('sheet', {}); return {};
  },

  // ---- the page the extension is on ----
  'POST /api/find': async (b) => {
    const p = parseJob(b.url); if (!p) return { page: null };
    const w = await world(), page = { key: p.key, url: p.url, board: !!p.site, ...pageJob(b) }, key = alias[p.key] || p.key, exact = view(w, key);
    if (gone(w, key)) { const { company, role, at } = removed[key]; return { page, removed: { key, company, role, at } }; }
    if (exact) return { page, job: exact, sure: true };
    const from = b.from && view(w, b.from); if (from) return { page, job: from, sure: false, why: 'You came here from this job.' };
    const like = page.company && page.role && [...w.jobs, ...Object.values(jobs), ...w.applied.values()].find((j) => sameRole(j, page));
    return like ? { page, job: view(w, like.key), sure: false, why: 'Same company and a matching role.' } : { page };
  },
  'POST /api/link': async (b) => { const p = parseJob(b.url), v = await need(b.key); if (!p) throw new Error('Not a job link'); if (p.key !== v.key) { alias[p.key] = v.key; save(); } return v; },
  'POST /api/add': async (b) => {
    const p = parseJob(b.url); if (!p) throw new Error('Not a job link');
    const w = await world(); if (view(w, p.key)) return view(w, p.key);
    delete alias[p.key]; delete removed[p.key];
    jobs[p.key] = { key: p.key, region: 'us', company: words(b.company, 90), role: words(b.role, 140), location: String(b.location || '').slice(0, 120), url: p.url, state: 'new', unlisted: true, pageText: String(b.text || '').length > 800 ? String(b.text).slice(0, 30000) : '', createdAt: new Date().toISOString() };
    changed(jobs[p.key]); send('sheet', {}); return view(w, p.key);
  },

  // ---- chat ----
  'GET /api/chat': async (_, q) => thread(q.get('key') || ''),
  'POST /api/chat': async (b) => {
    const said = words(b.text); await needClaude(); if (!b.key) { const w = await world(); talk(null, said, { jobs: w.jobs.slice(0, 250).map((j) => `${j.company} | ${j.role} | ${j.location} | ${j.match}% | ${view(w, j.key).state}`) }); return {}; }
    const v = await need(b.key), j = Object.assign(v, { slug: jobs[b.key]?.slug, jd: jobs[b.key]?.jd, pageText: jobs[b.key]?.pageText });
    if (v.state === 'done' && !v.slug) { const a = await adopt(b.key, v); if (a) { jobs[b.key] = a; save(); j.slug = a.slug; } }
    talk(j, said, { redo: (what, request) => redo(b.key, what, request) }); return {};
  },
  'POST /api/ask': async (b) => {
    await needClaude(); const v = await need(b.key), old = b.id && thread(b.key).items.find((x) => x.id === b.id && x.kind === 'answer');
    answer({ ...v, slug: jobs[b.key]?.slug, jd: jobs[b.key]?.jd, pageText: jobs[b.key]?.pageText }, { question: old ? old.question : words(b.question), previous: old?.text, request: String(b.request || '').slice(0, 2000) }); return {};
  },
  'POST /api/remember': async (b) => { decide(b.key || '', b.id, b.save === true); return {}; },
  'GET /api/rules': async () => ({ rules: rules() }),
  'POST /api/rules/remove': async (b) => { removeRule(b.id); return { rules: rules() }; },
};

const TYPES = { '.html': 'text/html; charset=utf-8', '.css': 'text/css', '.js': 'text/javascript', '.woff2': 'font/woff2', '.svg': 'image/svg+xml', '.pdf': 'application/pdf', '.png': 'image/png' };
const FONTS = { '/fonts/fredoka.woff2': 'fredoka/files/fredoka-latin-wght-normal.woff2', '/fonts/nunito.woff2': 'nunito/files/nunito-latin-wght-normal.woff2' };
const HOSTS = new Set([`127.0.0.1:${PORT}`, `localhost:${PORT}`]);
function sendFile(res, f, extra = {}) { if (!fs.existsSync(f)) { res.writeHead(404).end('Not found'); return; } res.writeHead(200, { 'content-type': TYPES[path.extname(f)], 'cache-control': 'no-cache', ...extra }); fs.createReadStream(f).pipe(res); }
async function preview(pdf, key) { // past resumes get their picture the first time you open them
  const png = path.join(fileDir(key), 'chat.png');
  if (!fs.existsSync(png) || fs.statSync(png).mtimeMs < fs.statSync(pdf).mtimeMs) { fs.mkdirSync(path.dirname(png), { recursive: true }); await picture(pdf, png); }
  return png;
}
const PAGES = { '/': 'index.html', '/panel': 'panel.html', '/app.js': 'app.js', '/panel.js': 'panel.js', '/shared.js': 'shared.js', '/style.css': 'style.css', '/icon.svg': 'icon.svg' };
export const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://x'), json = (c, v) => res.writeHead(c, { 'content-type': 'application/json' }).end(JSON.stringify(v));
  res.setHeader('content-security-policy', `default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; frame-ancestors ${u.pathname === '/panel' ? EXTENSION : "'none'"}`); res.setHeader('x-content-type-options', 'nosniff');
  // other websites open in your browser must not be able to use this
  if (!HOSTS.has(req.headers.host)) return json(403, { error: 'Open this on the computer it runs on' });
  if (req.method !== 'GET' && (!/^application\/json/.test(req.headers['content-type'] || '') || (req.headers.origin && !HOSTS.has(req.headers.origin.replace('http://', ''))))) return json(403, { error: 'Not allowed' });
  try {
    if (u.pathname === '/api/events') { res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' }); res.write(': hi\n\n'); clients.add(res); req.on('close', () => clients.delete(res)); return; }
    if (req.method === 'GET' && u.pathname.startsWith('/file/')) {
      const key = u.searchParams.get('key') || '', f = pdfOf(key); if (!f || !fs.existsSync(f.pdf)) return json(404, { error: 'No resume yet' });
      const { pdf, name } = f; if (u.pathname === '/file/preview.png') return sendFile(res, f.own ? pdf.replace(/\.pdf$/, '.png') : await preview(pdf, key));
      return sendFile(res, pdf, { 'content-disposition': `${u.searchParams.has('open') ? 'inline' : 'attachment'}; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, '')}"; filename*=UTF-8''${encodeURIComponent(name)}` });
    }
    const h = api[`${req.method} ${u.pathname}`];
    if (h) return json(200, await (req.method === 'GET' ? h(null, u.searchParams) : h(await body(req))));
    if (FONTS[u.pathname]) return sendFile(res, path.join(HERE, 'node_modules/@fontsource-variable', FONTS[u.pathname]), { 'cache-control': 'max-age=31536000' });
    const f = PAGES[u.pathname];
    return f ? sendFile(res, path.join(HERE, 'ui', f)) : json(404, { error: 'Not found' });
  } catch (e) { if (!res.headersSent) json(e.code === 'signin' ? 401 : 400, { error: e.message, code: typeof e.code === 'string' ? e.code : '' }); else res.end(); }
});
setInterval(() => { for (const c of clients) c.write(': still here\n\n'); }, 25_000).unref();
if (process.argv[1] === import.meta.filename) {
  server.listen(PORT, process.env.BIND || '0.0.0.0', () => console.log(`Resume Studio on http://127.0.0.1:${PORT}`)); // inside the container; compose only opens it to this computer
  for (const j of Object.values(jobs)) if (['queued', 'working'].includes(j.state)) enqueue(j); // carry on after a restart
  for (const s of ['SIGTERM', 'SIGINT']) process.on(s, () => process.exit(0));
}
