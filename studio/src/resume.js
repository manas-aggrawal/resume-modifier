// Makes one resume. Claude writes the content; tools/apply.js, unchanged, decides whether it passes.
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { DATA, REPO, WORK, WORK_AUTH, readJson, writeJson, limiter, fileKey } from './config.js';
import { ask } from './claude.js';
import { fetchJd, eligibility } from './jd.js';
import { normText, parseJob } from './jobkey.mjs';

const sh = promisify(execFile);
const oneAtATime = limiter(1); // LibreOffice
const ROUNDS = 7;
export class NeedsYou extends Error { constructor(needs) { super(needs.title); this.needs = needs; } }
export const fileDir = (key) => path.join(DATA, 'resumes', fileKey(key));

const FILES = ['resume_db.json', 'recommendations.json', 'CLAUDE.md', 'CLAUDE.local.md']; // the first is needed, the others are optional
// tools/apply.config.json with your own apply.config.local.json on top, as tools/apply.js reads them
export const checks = (root = REPO) => ({ ...readJson(path.join(root, 'tools/apply.config.json')), ...readJson(path.join(root, 'tools/apply.config.local.json'), {}) });
// A fresh one-way copy of the rules and database before each job, so edits you make are always used.
export function syncWork() {
  if (!fs.existsSync(path.join(REPO, 'resume_db.json'))) throw new Error('resume_db.json is missing. Copy examples/resume_db.json and fill in your own facts.');
  JSON.parse(fs.readFileSync(path.join(REPO, 'resume_db.json'), 'utf8')); // don't copy a half-saved file
  for (const d of ['jobs', 'tailored', 'examples']) fs.mkdirSync(path.join(WORK, d), { recursive: true });
  const same = (a, b) => { const x = fs.statSync(a), y = fs.statSync(b, { throwIfNoEntry: false }); return x.isFile() && y && x.size === y.size && x.mtimeMs <= y.mtimeMs; }; // leave files alone that another job may be reading
  for (const i of ['tools', ...FILES].filter((i) => fs.existsSync(path.join(REPO, i)))) fs.cpSync(path.join(REPO, i), path.join(WORK, i), { recursive: true, force: true, filter: (a, b) => path.basename(a) !== '.bin' && !same(a, b) });
  for (const i of FILES) if (!fs.existsSync(path.join(REPO, i))) fs.rmSync(path.join(WORK, i), { force: true });
  if (!fs.existsSync(path.join(REPO, 'tools/apply.config.local.json'))) fs.rmSync(path.join(WORK, 'tools/apply.config.local.json'), { force: true });
  const odd = (checks().date_overrides || []).map((o) => new RegExp(o.source_pattern, 'i')); // resumes with other dates are no example
  const best = {}; // the newest finished resume of each level shows Claude the shape
  for (const s of finished()) { const l = s.intake.level; if (!odd.some((r) => r.test(s.source)) && (!best[l] || s.created > best[l].created)) best[l] = s; }
  for (const [l, s] of Object.entries(best)) fs.copyFileSync(path.join(REPO, s.resume.json), path.join(WORK, 'examples', `${l}.json`));
  const sample = path.join(REPO, 'examples/resume.json'); if (!best.experienced && fs.existsSync(sample)) fs.copyFileSync(sample, path.join(WORK, 'examples/experienced.json')); // until you have one of your own
}
function finished() {
  const dir = path.join(REPO, 'jobs'); if (!fs.existsSync(dir)) return [];
  return fs.readdirSync(dir).flatMap((d) => { try { const s = readJson(path.join(dir, d, 'state.json')); return s.review && s.resume && fs.existsSync(path.join(REPO, s.resume.pdf)) ? [s] : []; } catch { return []; } });
}
// Resumes already made in chat, by job link, so nothing is made twice.
export function library() {
  const m = new Map();
  for (const s of finished().sort((a, b) => (a.created < b.created ? -1 : 1))) {
    const k = parseJob(s.source)?.key; if (!k) continue;
    const msg = path.join(REPO, 'jobs', s.slug, 'message.md');
    m.set(k, { state: 'done', origin: 'chat', slug: s.slug, url: s.source, fileName: path.basename(s.resume.pdf), company: s.company, role: s.role, doneAt: s.review.at, pdf: path.join(REPO, s.resume.pdf), message: s.message && fs.existsSync(msg) ? fs.readFileSync(msg, 'utf8') : '', ...summary(readJson(path.join(REPO, 'jobs', s.slug, 'mapping.json'), { points: [] }).points) });
  }
  return m;
}
// Lines from your latest chat resumes that already passed review: the wording to prefer.
export function approvedLines(max = 10) {
  const banned = (checks().banned_bullet_patterns || []).map((b) => new RegExp(b.pattern, 'i')), seen = new Map();
  for (const s of finished().sort((a, b) => (a.created < b.created ? 1 : -1)).slice(0, max)) {
    const r = readJson(path.join(REPO, s.resume.json), null); if (!r) continue;
    for (const k of ['experience', 'projects', 'education']) for (const e of r[k] || []) for (const t of e.bullets || []) if (!seen.has(t) && !banned.some((b) => b.test(t))) seen.set(t, { where: e.org || e.name, text: t });
  }
  return [...seen.values()];
}
export function summary(points) {
  const must = points.filter((p) => p.priority === 'must'), have = must.filter((p) => p.status !== 'gap').length, r = must.length ? have / must.length : 0;
  return { fit: !must.length ? '' : r >= 0.85 ? 'Strong fit' : r >= 0.6 ? 'Good fit' : 'A stretch, worth a shot', highlights: points.filter((p) => p.status !== 'gap' && p.use).map((p) => ({ asks: p.jd, shows: p.use })).slice(0, 8) };
}

function apply(args) {
  return new Promise((res, rej) => {
    const p = spawn(process.execPath, ['tools/apply.js', ...args], { cwd: WORK, env: { ...process.env, SCRATCH: path.join(DATA, 'scratch/build') }, timeout: 180_000, killSignal: 'SIGKILL' });
    let out = ''; p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (out += d)); p.on('error', rej);
    p.on('close', (code) => res({ ok: code === 0, out, errors: out.split('\n').filter((l) => /^\s*✗/.test(l)).map((l) => l.replace(/^\s*✗\s*/, '')) }));
  });
}
const slugPart = (s) => normText(s).replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50).replace(/-$/, '');
// The company and role end up in a file name and in the message, so keep them short and path-safe.
export const tidy = (s) => String(s).replace(/\s*[([](job )?(id|req|r)?[\s#:-]*[\w-]*\d{4,}[\w-]*[)\]]/gi, '').replace(/\s*[/\\:]\s*/g, ', ').replace(/[<>"|?*\u0000-\u001f]/g, '').replace(/^\W+/, '').replace(/\s+/g, ' ').trim().slice(0, 90) || 'Software Engineer';
const longHeadings = (r) => r.projects.filter((p) => p.name.length + p.tech.length > 95).map((p) => `project heading "${p.name}" must fit one line: name and tech together at most 95 characters; leave out the least relevant technologies`);

function parseReview(slug) {
  const t = fs.readFileSync(path.join(WORK, 'jobs', slug, 'review_request.md'), 'utf8');
  const [head, rest] = t.split('\n## Judge these\n'), [judge, ctx] = rest.split('\n## Context');
  const lines = judge.split('\n').filter((l) => l.startsWith('- [')).map((l, i) => { const m = l.match(/^- \[(.*?)\]( \(project\))? (.*)$/); return { i, where: m[1], project: !!m[2], text: m[3] }; });
  return { file: path.join(WORK, head.match(/to the file (\S+reviews\/\d+\.json)/)[1]), criteria: head.slice(head.indexOf('For EACH line'), head.indexOf('Write JSON only')), lines, context: ctx.split('\n').filter((l) => l.startsWith('- [')).map((l) => l.slice(2)) };
}
async function review(slug, signal) {
  const r = parseReview(slug);
  if (r.lines.length) {
    const o = await ask('review', { criteria: r.criteria, lines: r.lines, context: r.context }, { signal, check: (x) => r.lines.filter((l) => x.items.filter((y) => y.i === l.i).length !== 1).map((l) => `line ${l.i} needs exactly one item`) });
    const items = r.lines.map((l) => { const { i, big_picture, ...v } = o.items.find((x) => x.i === l.i); return { where: l.where, text: l.text, ...v, ...(l.project ? { big_picture } : {}) }; });
    fs.mkdirSync(path.dirname(r.file), { recursive: true }); fs.writeFileSync(r.file, JSON.stringify({ items }, null, 1));
  }
  return apply(['review', slug]);
}
function failing(slug, resume) {
  const dir = path.join(WORK, 'jobs', slug, 'reviews'), v = new Map(); if (!fs.existsSync(dir)) return [];
  for (const f of fs.readdirSync(dir).filter((x) => /^\d+\.json$/.test(x)).sort((a, b) => parseInt(a) - parseInt(b))) for (const x of readJson(path.join(dir, f)).items) v.set(x.text, x);
  return [resume.summary, ...['experience', 'projects', 'education'].flatMap((s) => resume[s].flatMap((e) => e.bullets))].map((t) => v.get(t)).filter((x) => x && Object.values(x).includes(false)).map((x) => ({ text: x.text, note: x.note }));
}
// Only ever called when you press "Keep this line" (the user_accepted rule in CLAUDE.md).
export function acceptLine(slug, text) {
  const f = path.join(WORK, 'jobs', slug, 'reviews/user_accepted.json'), d = readJson(f, { items: [] });
  if (!d.items.some((x) => x.text === text)) d.items.push({ text, reason: 'kept by the user in Resume Studio', at: new Date().toISOString().slice(0, 10) });
  fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify(d, null, 1));
}

// ---- versions: a finished resume is only replaced once the new one has passed everything ----
const META = ['message', 'messageNote', 'fit', 'highlights', 'doneAt', 'fileName', 'redoNote', 'slug'];
const spots = (job) => ({ 'resume.pdf': path.join(fileDir(job.key), 'resume.pdf'), 'resume.png': path.join(fileDir(job.key), 'resume.png'), 'resume.json': path.join(WORK, 'tailored', `${job.slug}.json`), 'state.json': path.join(WORK, 'jobs', job.slug, 'state.json'), 'mapping.json': path.join(WORK, 'jobs', job.slug, 'mapping.json'), 'message.md': path.join(WORK, 'jobs', job.slug, 'message.md') });
const vdir = (job, name) => path.join(fileDir(job.key), name);
export function hold(job) { // remember the finished version before changing anything
  if (job.held) return;
  const d = vdir(job, 'held'); fs.rmSync(d, { recursive: true, force: true }); fs.mkdirSync(d, { recursive: true });
  for (const [n, f] of Object.entries(spots(job))) if (fs.existsSync(f)) fs.copyFileSync(f, path.join(d, n));
  writeJson(path.join(d, 'meta.json'), Object.fromEntries(META.map((k) => [k, job[k] ?? '']))); job.held = true;
}
function putBack(job, name) {
  const d = vdir(job, name); Object.assign(job, readJson(path.join(d, 'meta.json')));
  for (const [n, f] of Object.entries(spots(job))) if (fs.existsSync(path.join(d, n))) fs.copyFileSync(path.join(d, n), f); else fs.rmSync(f, { force: true });
}
const settled = { state: 'done', step: '', progress: 100, needs: null, error: '', redo: null, fix: null, locked: null, mine: null, held: false, resumeReady: true };
export function letGo(job) { putBack(job, 'held'); fs.rmSync(vdir(job, 'held'), { recursive: true, force: true }); Object.assign(job, settled, { hasPrevious: fs.existsSync(vdir(job, 'previous')) }); }
export function goBack(job) { // swaps the two versions, so it can be undone too
  if (!fs.existsSync(vdir(job, 'previous'))) throw new Error('There is no earlier version');
  job.held = false; hold(job); putBack(job, 'previous');
  fs.rmSync(vdir(job, 'previous'), { recursive: true }); fs.renameSync(vdir(job, 'held'), vdir(job, 'previous')); Object.assign(job, settled, { hasPrevious: true });
}
// A resume made in chat, copied here so it can be changed. The original stays as it is.
export async function adopt(key, base) {
  const l = library().get(key); if (!l) return null;
  syncWork();
  const { pdf, ...rest } = l, st = readJson(path.join(REPO, 'jobs', l.slug, 'state.json')), { listed, applied, canUndo, redoing, ...row } = base, job = { region: 'us', ...row, ...rest, key, ...settled };
  fs.cpSync(path.join(REPO, 'jobs', l.slug), path.join(WORK, 'jobs', l.slug), { recursive: true }); fs.copyFileSync(path.join(REPO, st.resume.json), path.join(WORK, 'tailored', `${l.slug}.json`));
  Object.assign(job, { company: st.company, role: st.role });
  const out = path.join(fileDir(key), 'resume.pdf'); fs.mkdirSync(fileDir(key), { recursive: true }); fs.copyFileSync(pdf, out); await picture(out);
  return job;
}
export const picture = (pdf, png = pdf.replace(/\.pdf$/, '.png')) => sh('pdftoppm', ['-r', '110', '-png', '-singlefile', pdf, png.slice(0, -4)]);
export const current = (job) => ({ resume: job.slug ? readJson(path.join(WORK, 'tailored', `${job.slug}.json`), null) : null, points: job.slug ? readJson(path.join(WORK, 'jobs', job.slug, 'mapping.json'), { points: [] }).points.map(({ jd, priority, status, db_refs = [], use = '' }) => ({ jd, priority, status, db_refs, use })) : [] });

// The posting's text: the job site first, then the page you were on, then (for a redo) the points already taken from it.
export async function posting(job, step = () => {}) {
  if (job.jd) return job.jd;
  step('Reading the job posting', 5);
  const r = await fetchJd(job.url).catch(() => null);
  if (r?.closed && !job.redo) throw new NeedsYou({ kind: 'closed', title: 'This job looks closed', text: 'The site says it is no longer open. If you can still see it, paste the description here.' });
  if (r?.jd) return (job.jd = r.jd);
  if (job.pageText) return (job.jd = job.pageText);
  const { points } = current(job); if (job.redo && points.length) return points.map((p) => p.jd).join('\n');
  throw new NeedsYou({ kind: 'jd', title: r?.busy ? 'The job site is busy' : 'I couldn’t read this posting', text: r?.busy ? 'It is turning visitors away for now. Try again later, or paste the job description here.' : 'Open the job, copy the whole description and paste it here.' });
}

async function writeMessage(job, jd, step, signal, { request, keep } = {}) {
  step('Writing your message', 92);
  const file = path.join(WORK, 'jobs', job.slug, 'message.md'), rp = (await apply(['review', job.slug])).out, instructions = rp.slice(rp.indexOf('Write jobs/'));
  if (!rp.includes('Write jobs/')) throw new Error('The resume needs its review before a message can be written. Redo the resume first.');
  let msg = keep || '', note = '', errors = null, ok = false;
  if (keep) { fs.writeFileSync(file, `${keep}\n`); const m = await apply(['message', job.slug]); ok = m.ok; errors = m.errors; }
  for (let i = 0; i < 4 && !ok; i++) {
    const o = await ask('message', { ...jd, instructions, ...(msg ? { previous: msg } : {}), ...(request ? { request } : {}), ...(errors ? { errors } : {}) }, { signal });
    msg = o.text; note = o.note || note;
    fs.writeFileSync(file, `${msg.trimEnd()}\n`);
    const m = await apply(['message', job.slug]); ok = m.ok; errors = m.errors;
  }
  Object.assign(job, { message: msg.trimEnd(), messageNote: ok ? '' : `Check this before sending: ${errors.join('; ')}` }); return note;
}

// ---- lines that need your call ----
const SECTIONS = ['experience', 'projects', 'education'], linesOf = (r) => [r.summary, ...SECTIONS.flatMap((s) => (r[s] || []).flatMap((e) => e.bullets || []))];
// answers: [{ i, text, choice: 'keep' | 'edit' | 'change', value }], checked against what the card showed. Nothing is changed unless all of them are fine.
export function answerLines(job, answers) {
  const shown = job.needs?.kind === 'lines' ? job.needs.lines : [], file = path.join(WORK, 'tailored', `${job.slug}.json`);
  const list = answers.map(({ i, text = '', choice, value }) => {
    const l = shown[i], v = String(value || '').replace(/\s+/g, ' ').trim();
    if (!l || l.text !== text || !['keep', 'edit', 'change'].includes(choice) || (!text && choice !== 'change')) throw new Error('That line has changed since. Look at the card again.');
    if (choice !== 'keep' && !v) throw new Error(choice === 'edit' ? 'Write the line first' : 'Say what should change first'); if (v.length > 1000) throw new Error('That is too long');
    if (choice !== 'change' && l.failed && (choice === 'keep' || v === text)) throw new Error('That line can’t stay as it is: it didn’t pass a check. Edit it, or tell me what to change.');
    return { note: l.note, text, choice: choice === 'edit' && v === text ? 'keep' : choice, value: v };
  });
  const edits = list.filter((x) => x.choice === 'edit'), resume = edits.length ? readJson(file) : null;
  for (const e of edits) { if (!linesOf(resume).includes(e.text)) throw new Error('That line has changed since. Look at the card again.'); if (resume.summary === e.text) resume.summary = e.value; for (const s of SECTIONS) for (const x of resume[s] || []) x.bullets = (x.bullets || []).map((b) => (b === e.text ? e.value : b)); }
  if (resume) fs.writeFileSync(file, JSON.stringify(resume, null, 2));
  const settledLines = list.filter((x) => x.choice !== 'change').map((x) => (x.choice === 'edit' ? x.value : x.text)); for (const t of settledLines) acceptLine(job.slug, t);
  job.mine = edits.map((e) => e.value); job.locked = [...(job.locked || []).filter((t) => !shown.some((l) => l.text === t)), ...settledLines];
  const asks = list.filter((x) => x.choice === 'change'); job.fix = asks.length ? { written: false, request: asks.map((a) => (a.text ? `Change this line: "${a.text}"\nHow: ${a.value}` : `About this problem: ${a.note}\nWhat to do: ${a.value}`)).join('\n\n') } : null;
}

// job: the saved record; it is updated as steps finish, so a retry carries on instead of starting over.
// job.redo = { what: 'resume' | 'message', request } changes a finished one.
export async function make(job, step, signal) {
  const text = await posting(job, step), redo = job.redo;
  const why = WORK_AUTH && !redo && eligibility(text);
  if (why && !job.eligibleOk) throw new NeedsYou({ kind: 'eligibility', title: 'Check this before you spend time on it', text: why });

  syncWork();
  const company = tidy(job.company), role = tidy(job.role), jd = { company, role, jd: text.slice(0, 30000) };
  const slug = (job.slug ??= `${slugPart(company)}-${slugPart(role)}-${new Date().toLocaleDateString('en-CA')}-${job.key.replace(/[^a-z0-9]/gi, '').slice(-6).toLowerCase()}`);
  if (redo?.what === 'message') { const note = await writeMessage(job, jd, step, signal, { request: redo.request || 'Write a fresh version with different wording.' }); finish(job, note); return; }
  const jdir = path.join(WORK, 'jobs', slug), json = path.join(WORK, 'tailored', `${slug}.json`);
  const again = job.resumeReady && fs.existsSync(json) && fs.existsSync(path.join(jdir, 'state.json'));
  let points, level;
  if (again) { points = current(job).points; level = readJson(path.join(jdir, 'state.json')).intake.level; }
  else {
    step('Matching the job to your experience', 15);
    let errors, prev;
    for (let i = 0; i < 3 && !points; i++) {
      const m = await ask('mapping', { ...jd, ...(errors ? { previous: prev, errors } : {}) }, { signal });
      const n = await apply(['new', slug, '--company', company, '--role', role, '--source', job.url, '--level', m.level]); if (!n.ok) throw new Error(n.out.slice(0, 300));
      fs.writeFileSync(path.join(jdir, 'mapping.json'), JSON.stringify({ points: m.points }, null, 1));
      const g = await apply(['gaps', slug]), k = g.ok && await apply(['mapping', slug]);
      if (k?.ok) { points = m.points; level = m.level; } else { errors = (k || g).errors; prev = m.points; }
    }
    if (!points) throw new Error(`Matching kept failing: ${errors.join('; ')}`);
  }
  Object.assign(job, summary(points));

  const ex = path.join(WORK, 'examples'), example = readJson(path.join(ex, `${level}.json`), null) || readJson(path.join(ex, 'experienced.json'));
  const approved = approvedLines(), candidate = path.join(fileDir(job.key), 'candidate.pdf');
  const change = job.fix || redo, locked = job.locked || [], rejected = new Set();
  const request = job.fix ? job.fix.request : redo && (redo.request || 'Write a fresh version: pick the strongest different wording and choices for this job.');
  let resume = again ? readJson(json) : null, errors = null, done = false, reviewFailed = false, note = change?.note || redo?.note || '';
  const build = () => oneAtATime(async () => {
    const r = await apply(['build', slug]);
    if (r.ok) { fs.mkdirSync(fileDir(job.key), { recursive: true }); fs.copyFileSync(path.join(WORK, readJson(path.join(jdir, 'state.json')).resume.pdf), candidate); }
    fs.rmSync(path.join(DATA, 'scratch/build'), { recursive: true, force: true }); // working copies of the .docx
    if (/Pages export failed/.test(r.out)) throw new Error('LibreOffice could not make the PDF. Press Try again.');
    return r;
  });
  if (again && job.mine?.length) { // your own wording: facts, length and one page still count, and it is never reworded silently
    step('Checking your wording', 30); const b = await build(), mine = job.mine;
    if (!b.ok) throw new NeedsYou({ kind: 'lines', title: 'Your wording didn’t pass a check', text: 'Edit it again, or tell me what to change.', lines: mine.map((t) => { const own = b.errors.filter((e) => e.includes(t.slice(0, 40))); return { text: t, failed: true, note: (own.length ? own : b.errors).slice(0, 4).join('\n') }; }) });
    job.mine = null;
  }
  if (again) for (const x of failing(slug, resume)) rejected.add(x.text); // an approved line this reader rejected isn't offered again for this job
  for (let i = 0; i < ROUNDS && !done; i++) {
    if (!resume || errors || (change && !change.written)) {
      step(errors ? `Polishing ${errors.length} ${errors.length > 1 ? 'things' : 'thing'}` : change ? 'Making your changes' : 'Writing your resume', Math.min(75, 30 + i * 8));
      const { note: n, ...r } = await ask('resume', { ...jd, level, mapping: points, example, approved_lines: approved.filter((a) => !rejected.has(a.text)), ...(locked.length ? { keep_lines: locked } : {}), ...(resume ? { previous: resume } : {}), ...(request ? { request } : {}), ...(errors ? { errors } : {}) }, { signal, check: (x) => locked.filter((t) => !linesOf(x).includes(t)).map((t) => `this line must stay word for word: ${t}`) });
      resume = r; if (change) { note = n || note; Object.assign(change, { written: true, note }); }
    }
    fs.writeFileSync(json, JSON.stringify(resume, null, 2)); job.resumeReady = true; reviewFailed = false;
    const long = longHeadings(resume); if (long.length) { errors = long; continue; }
    step('Building the PDF', Math.min(80, 45 + i * 8));
    const b = await build();
    if (!b.ok) { errors = b.errors; continue; }
    step('A fresh pair of eyes is reading it', Math.min(88, 60 + i * 8));
    const rv = await review(slug, signal);
    if (rv.ok) done = true; else { errors = rv.errors; reviewFailed = true; for (const x of failing(slug, resume)) rejected.add(x.text); }
  }
  if (!done) throw new NeedsYou({ kind: 'lines', title: 'A few lines need your call', text: 'Everything else passed. Choose what to do with each one. If you leave one alone, I’ll try new wording.', lines: reviewFailed ? failing(slug, resume) : errors.slice(0, 8).map((e) => ({ text: '', note: e })) });

  await writeMessage(job, jd, step, signal, { keep: redo && job.message });
  signal?.throwIfAborted();
  const pdf = path.join(fileDir(job.key), 'resume.pdf'); fs.renameSync(candidate, pdf); await picture(pdf);
  job.fileName = `${checks(WORK).candidate_name || readJson(path.join(WORK, 'resume_db.json')).profile.name} Resume - ${company} ${role}.pdf`; finish(job, note);
}
function finish(job, note) {
  if (job.held) { fs.rmSync(vdir(job, 'previous'), { recursive: true, force: true }); fs.renameSync(vdir(job, 'held'), vdir(job, 'previous')); }
  Object.assign(job, settled, { redoNote: note || '', hasPrevious: fs.existsSync(vdir(job, 'previous')), held: false, doneAt: new Date().toISOString() });
}
