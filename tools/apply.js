#!/usr/bin/env node
// Deterministic job-application workflow. Every resume or hiring-team message goes through
// these gates, in order, so no step is skipped:
//   1. intake   – the role level (every job gets resume + outreach message; don't ask, rule 2026-12-13)
//   2. gaps     – JD skills with no DB evidence are recorded; NOT asked (rule 2026-11-25)
//   3. mapping  – JD-point -> DB-entry mapping recorded and shown to the user as info; no sign-off (rule 2026-11-25)
//   4. build    – resume JSON lint (hard rules) -> docx -> PDF via Pages -> PDF verification
//   5. review   – a fresh reader (subagent with no context) confirms every bullet says what the product/API
//                 was, in plain language, without losing the technical detail (rule 2026-11-18)
//   6. message  – after the review passes: the drafted outreach message in the user's template
//                 (config outreach_message; high-level highlights, DB-sourced facts), rule 2026-12-13
//
// Usage (run from the repo root):
//   node tools/apply.js new <slug> --company "X" --role "Y" --source <url|pasted> --level newgrad|experienced
//   node tools/apply.js status <slug>
//   node tools/apply.js gaps <slug>               # record gaps (from mapping.json); don't ask the user
//   node tools/apply.js mapping <slug>            # validate, print the table to inform the user, record it
//   node tools/apply.js approve <slug> gaps|mapping   # legacy; gaps/mapping now record themselves
//   node tools/apply.js build <slug>              # resume: lint, build, export, verify, write review request
//   node tools/apply.js review <slug>             # resume: check reviewer verdicts in jobs/<slug>/reviews/ (first-time-reader review)
//   node tools/apply.js message <slug>            # outreach message: lint jobs/<slug>/message.md
//   node tools/apply.js lint <resume.json> [--level newgrad|experienced]   # standalone check
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const { execFileSync, spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
// apply.config.json holds the shared defaults; apply.config.local.json (gitignored) holds your own and wins, key by key.
const readCfg = (f, need) => { const p = path.join(__dirname, f); return need || fs.existsSync(p) ? JSON.parse(fs.readFileSync(p, 'utf8')) : {}; };
const CFG = { ...readCfg('apply.config.json', true), ...readCfg('apply.config.local.json') };
if (!fs.existsSync(path.join(ROOT, 'resume_db.json'))) { console.error('✗ resume_db.json is missing. Start from the example: cp examples/resume_db.json resume_db.json'); process.exit(1); }
const DB = JSON.parse(fs.readFileSync(path.join(ROOT, 'resume_db.json'), 'utf8'));
const NAME = CFG.candidate_name || DB.profile.name;
const JOBS = path.join(ROOT, 'jobs');
const TAILORED = path.join(ROOT, 'tailored');
const SCRATCH = process.env.SCRATCH || path.join(os.tmpdir(), 'resume-build');

// ---------- helpers ----------
const die = (msg) => { console.error(`✗ ${msg}`); process.exit(1); };
const ok = (msg) => console.log(`✓ ${msg}`);
const args = process.argv.slice(2);
const flag = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined; };
const jobDir = (slug) => path.join(JOBS, slug);
const statePath = (slug) => path.join(jobDir(slug), 'state.json');
const loadState = (slug) => {
  if (!fs.existsSync(statePath(slug))) die(`no job "${slug}". Run: node tools/apply.js new ${slug} ...`);
  return JSON.parse(fs.readFileSync(statePath(slug), 'utf8'));
};
const saveState = (slug, s) => fs.writeFileSync(statePath(slug), JSON.stringify(s, null, 2) + '\n');
const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16);
const now = () => new Date().toISOString();
const norm = (s) => String(s).replace(/[’‘]/g, "'").replace(/\s+/g, ' ').toLowerCase();

// Evidence corpus: everything in the DB except excluded experience entries and meta. The skills
// lists count; terms whose only evidence is an excluded entry are listed in
// apply.config.json excluded_only_terms and always fail.
function buildCorpus() {
  const parts = [];
  for (const [k, v] of Object.entries(DB)) {
    if (k === 'meta') continue; // skills lists count as evidence (rule 2026-11-17)
    if (k === 'experience') { for (const e of v) if (!e.exclude_from_resumes) parts.push(JSON.stringify(e)); continue; }
    parts.push(JSON.stringify(v));
  }
  const recPath = path.join(ROOT, 'recommendations.json');
  if (fs.existsSync(recPath)) parts.push(fs.readFileSync(recPath, 'utf8'));
  return norm(parts.join(' ').replace(/\\u2019/g, "'"));
}
const CORPUS = buildCorpus();

// All ids in the DB, and ids that sit inside excluded entries.
function collectIds() {
  const all = new Set(); const excluded = new Set();
  const walk = (o, inExcl) => {
    if (Array.isArray(o)) return o.forEach((x) => walk(x, inExcl));
    if (o && typeof o === 'object') {
      const ex = inExcl || o.exclude_from_resumes === true;
      if (typeof o.id === 'string') { all.add(o.id); if (ex) excluded.add(o.id); }
      Object.values(o).forEach((x) => walk(x, ex));
    }
  };
  walk(DB, false);
  return { all, excluded };
}

// ---------- checks ----------
const NUM_RE = /(?<![\w.])[~<>≈]?(\d[\d,]*(?:\.\d+)?)\s?(%|\+|K\b|M\b|B\b|GB\b|TB\b|ms\b|s\b|x\b|×)?/g;
function checkNumbers(text, where, errors, warnings) {
  for (const m of text.matchAll(NUM_RE)) {
    const core = m[1].replace(/,$/, ''); const unit = (m[2] || '').trim();
    if (/^(19|20)\d\d$/.test(core)) continue; // years / dates
    const after = text.slice(m.index + m[0].length, m.index + m[0].length + 8).toLowerCase();
    if (/^\+?\s*(years|yrs)\b/.test(after)) {
      warnings.push(`${where}: "${m[0].trim()} ${after.trim().split(' ')[0]}" is derived from dates; make sure it matches${CFG.years_note ? ` (${CFG.years_note})` : ''}`);
      continue;
    }
    if (core.replace(/[,.]/g, '').length < 2 && !unit) continue; // single digits are not checkable
    const esc = (x) => x.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const u = unit && unit !== '+' ? `\\s?${esc(unit.toLowerCase())}` : '';
    // the number (with its unit, if any) must appear in the evidence corpus as a whole number
    const found = [core, core.replace(/,/g, '')].some((c) => new RegExp(`(^|[^\\d.,])${esc(c)}${u}(?![\\d])`).test(CORPUS));
    if (!found) errors.push(`${where}: number "${m[0].trim()}" not found in resume_db.json (non-excluded entries). Never invent numbers.`);
  }
}

function termEvidenced(term) {
  const t = norm(term).trim();
  if (!t) return true;
  if ((CFG.excluded_only_terms || []).map(norm).some((x) => t === x || t.startsWith(x + ' ') || t.includes(x + '/'))) return false;
  if (CFG.generic_terms.map(norm).includes(t)) return true;
  if (t.includes('/') && !CFG.aliases[t]) return t.split('/').every((x) => termEvidenced(x)); // "SQS/DLQ"
  const alias = CFG.aliases[t];
  const needles = [t, alias].filter(Boolean);
  return needles.some((n) => CORPUS.includes(n));
}
function splitTerms(value) {
  // "AWS (Lambda, S3), Docker" -> AWS, Lambda, S3, Docker
  const out = [];
  const outer = value.replace(/\(([^)]*)\)/g, (_, inner) => { inner.split(',').forEach((x) => out.push(x)); return ''; });
  outer.split(',').forEach((x) => out.push(x));
  return out.map((x) => x.trim()).filter(Boolean);
}

// Words a bullet may use without them being in its DB entry: grammar words and resume glue.
const CLOSE_STOP = new Set(('a an the and or but of to in on for with by as at from into onto over under than then so that which who whose '
  + 'its it this these those their his her each every all any one two its is are was were be been being has have had '
  + 'built build made make used using via across through while when where after before up down out off per not no '
  + 'also more most less only just about near real both such other own new can could would will').split(' '));
const stem = (w) => w.replace(/(ing|ed|es|s)$/, '');
const words = (s) => norm(s).replace(/[^a-z0-9.+#%→ -]/g, ' ').split(/[\s-]+/).map((w) => w.replace(/^\.+|\.+$/g, '')).filter((w) => w.length > 1 && !CLOSE_STOP.has(w)).map(stem);
let CLOSE_SOURCES = null;
function closeSources() {
  if (CLOSE_SOURCES) return CLOSE_SOURCES;
  const out = [];
  const flat = (o) => (o == null ? '' : typeof o === 'object' ? Object.values(o).map(flat).join(' ') : String(o));
  for (const sec of ['experience', 'research', 'projects', 'teaching', 'publications', 'education']) {
    for (const e of [].concat(DB[sec] || [])) {
      if (!e || e.exclude_from_resumes) continue;
      // parent = what the company/project is (product context the reader needs), not other bullets
      const parent = flat({ a: e.company, b: e.company_context, g: e.name, f: e.tagline, h: e.title, i: e.course });
      const achs = (e.achievements || []).filter((a) => a && !a.exclude_from_resumes);
      for (const b of [].concat(e.resume_bullets_current || [], e.resume_line_current || [], e.resume_lines || [], e.activities_line || [])) out.push({ id: `${e.id || e.name || sec} (current resume)`, w: new Set(words(parent + ' ' + b)) });
      if (!achs.length) out.push({ id: String(e.id || e.name || sec), w: new Set(words(parent + ' ' + flat(e.summary))) });
      // an achievement's bullet + impact + its scale/metrics (the sourced numbers); what/details are for mining specifics, not for rewording
      for (const a of achs) out.push({ id: String(a.id || e.id || e.name || sec), w: new Set(words(parent + ' ' + flat({ b: a.bullet, h: a.headline, i: a.impact, s: a.scale, m: a.metrics, t: a.tech }))) });
    }
  }
  return (CLOSE_SOURCES = out);
}
function dbCloseness(text) {
  const ws = words(text);
  if (!ws.length) return { score: 1, id: '-', missing: [] };
  // a bullet may merge two DB entries about the same work (e.g. a study's design + its result)
  const S = closeSources();
  const score = (has) => ws.filter(has).length / ws.length;
  const ranked = S.map((src) => ({ src, sc: score((w) => src.w.has(w)) })).sort((x, y) => y.sc - x.sc);
  let best = { score: ranked[0].sc, id: ranked[0].src.id, has: (w) => ranked[0].src.w.has(w) };
  for (const a of ranked.slice(0, 8)) for (const b of ranked.slice(0, 8)) {
    if (a === b || a.src.id.split('_')[0] !== b.src.id.split('_')[0]) continue; // same project/company prefix only
    const has = (w) => a.src.w.has(w) || b.src.w.has(w);
    const sc = score(has);
    if (sc > best.score) best = { score: sc, id: `${a.src.id} + ${b.src.id}`, has };
  }
  return { score: best.score, id: best.id, missing: [...new Set(ws.filter((w) => !best.has(w)))] };
}

// Rule 2026-12-12: bullets about the same project must each add something new.
let TECH_VOCAB = null;
function techVocab() {
  if (TECH_VOCAB) return TECH_VOCAB;
  const DBC = CFG.distinct_bullets || {};
  const skip = new Set((DBC.generic_tech || []).map(norm));
  const out = new Set();
  const walk = (o) => {
    if (Array.isArray(o)) return o.forEach(walk);
    if (!o || typeof o !== 'object' || o.exclude_from_resumes) return;
    if (Array.isArray(o.tech)) o.tech.forEach((t) => out.add(norm(t).replace(/^aws /, '')));
    Object.values(o).forEach(walk);
  };
  walk(DB);
  Object.keys(CFG.aliases || {}).forEach((t) => out.add(norm(t)));
  (DBC.extra_tech || []).forEach((t) => out.add(norm(t)));
  return (TECH_VOCAB = [...out].filter((t) => t.length > 1 && !skip.has(t)));
}
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
function bulletTech(text) {
  const t = norm(text);
  return new Set(techVocab().filter((v) => new RegExp(`(^|[^a-z0-9])${esc(v)}($|[^a-z0-9])`).test(t)));
}
function bulletMetrics(text) {
  // numbers that carry a unit or are 10+ (e.g. 40%, 25 ms, 2M+, 123K, 1,646); small counts like "2 data sources" are ignored
  const out = new Set();
  for (const m of norm(text).matchAll(/(\d[\d,.]*)\s*(%|ms\b|s\b|k\b|m\+?|gb\+?|\+|x\b|×)?/g)) {
    const n = parseFloat(m[1].replace(/,/g, ''));
    if (m[2] || n >= 10) out.add(m[1].replace(/,/g, '') + (m[2] || '').trim());
  }
  return out;
}
function distinctBulletIssues(R) {
  const DBC = CFG.distinct_bullets || {};
  const markers = DBC.markers || [];
  const maxOverlap = DBC.max_word_overlap || 0.6;
  const issues = [];
  const groups = [];
  for (const e of R.experience || []) groups.push([e.org, e.bullets || [], false]);
  for (const p of R.projects || []) groups.push([p.name, p.bullets || [], true]); // one project's bullets are always the same project
  for (const [name, bullets, sameProject] of groups) {
    for (let i = 0; i < bullets.length; i++) for (let j = i + 1; j < bullets.length; j++) {
      const a = bullets[i], b = bullets[j];
      const shared = sameProject ? [name] : markers.filter((m) => new RegExp(`\\b${esc(m)}\\b`, 'i').test(a) && new RegExp(`\\b${esc(m)}\\b`, 'i').test(b));
      if (!shared.length) continue;
      const why = [];
      const mA = bulletMetrics(a), mB = bulletMetrics(b);
      const sameM = [...mA].filter((x) => mB.has(x));
      if (sameM.length) why.push(`same metric ${sameM.join(', ')}`);
      const tA = bulletTech(a), tB = bulletTech(b);
      const sameT = [...tA].filter((x) => tB.has(x));
      if (sameT.length) why.push(`same tech ${sameT.join(', ')}`);
      // word overlap without the project's own name and context words
      const ctx = new Set(words(shared.join(' ')));
      const wA = new Set(words(a).filter((w) => !ctx.has(w))), wB = new Set(words(b).filter((w) => !ctx.has(w)));
      const ov = [...wA].filter((w) => wB.has(w)).length / Math.max(1, Math.min(wA.size, wB.size));
      if (ov >= maxOverlap) why.push(`${Math.round(ov * 100)}% of their words overlap`);
      if (why.length) issues.push(`${name} bullets ${i + 1} and ${j + 1} are both about ${shared.join('/')} and look alike (${why.join('; ')}): swap one for a DB entry with a different metric and tech, or merge them`);
    }
  }
  return issues;
}

// Rule 2026-12-01: some postings get different dates for a role (config date_overrides),
// matched on the job's source URL and its role text (role title or source URL).
function dateOverrides(job) {
  if (!job) return [];
  return (CFG.date_overrides || []).filter((o) => new RegExp(o.source_pattern, 'i').test(job.source || '')
    && new RegExp(o.role_pattern, 'i').test(`${job.role || ''} ${job.source || ''}`));
}

function applyDateOverrides(file, job) {
  const rules = dateOverrides(job); if (!rules.length) return [];
  const R = JSON.parse(fs.readFileSync(file, 'utf8')); const changed = [];
  for (const o of rules) for (const e of R.experience || []) if (e.org === o.org && e.dates !== o.dates) { changed.push(`${o.org}: ${e.dates} -> ${o.dates}`); e.dates = o.dates; }
  if (changed.length) fs.writeFileSync(file, JSON.stringify(R, null, 2) + '\n');
  return changed;
}

function lintResume(file, level, job) {
  const errors = []; const warnings = [];
  const raw = fs.readFileSync(file, 'utf8');
  const R = JSON.parse(raw);
  for (const o of dateOverrides(job)) {
    for (const e of R.experience || []) if (e.org === o.org && e.dates !== o.dates) errors.push(`${o.org} dates must be "${o.dates}" for this posting (${o.rule})`);
    if (o.summary_banned_pattern && new RegExp(o.summary_banned_pattern, 'i').test(R.summary || '')) errors.push(`summary states years of experience that the "${o.dates}" ${o.org} dates no longer support; drop the year count (${o.rule})`);
  }
  // 1. banned terms (excluded entries)
  for (const b of CFG.banned_terms) if (raw.toLowerCase().includes(b.toLowerCase())) errors.push(`banned term "${b}" appears (exclude_from_resumes entries never go on a resume)`);
  // 1b. banned bullet patterns (rule 2026-12-25)
  for (const b of CFG.banned_bullet_patterns || []) {
    const re = new RegExp(b.pattern, 'i');
    const lines = [R.summary || '', ...[...(R.experience || []), ...(R.projects || []), ...(R.education || [])].flatMap(e => e.bullets || [])];
    for (const l of lines) if (re.test(l)) errors.push(`banned phrase /${b.pattern}/ in "${l.slice(0, 60)}…" (${b.rule})`);
  }
  // 2. summary
  if (!R.summary) errors.push('missing one-line "summary"');
  else if (R.summary.length > CFG.summary_max_chars) errors.push(`summary is ${R.summary.length} chars (> ${CFG.summary_max_chars}); it must fit on one line`);
  // 3. section order
  const order = R.section_order || ['education', 'experience', 'projects', 'skills'];
  if (level === 'newgrad' && order[0] !== 'education') errors.push('new-grad role: Education must come first');
  if (level === 'experienced' && order.join() !== 'experience,projects,education,skills') errors.push('non-new-grad role: section_order must be ["experience","projects","education","skills"]');
  // 4. titles + orgs
  const dbOrgs = DB.experience.filter((e) => !e.exclude_from_resumes).map((e) => e.company);
  for (const e of R.experience || []) {
    if (!dbOrgs.includes(e.org)) errors.push(`experience org "${e.org}" is not a non-excluded DB company`);
    const want = CFG.default_titles[e.org];
    if (want && e.title !== want) errors.push(`${e.org} title must be "${want}" unless the user asked for an alternate`);
  }
  // 5. strongest roles get the most bullets
  const counts = (R.experience || []).map((e) => [e.org, (e.bullets || []).length]);
  const strongMin = Math.min(...counts.filter(([o]) => CFG.strongest_roles.includes(o)).map(([, n]) => n));
  for (const [o, n] of counts) if (!CFG.strongest_roles.includes(o) && n > strongMin) errors.push(`${o} has ${n} bullets, more than ${CFG.strongest_roles.join('/')}`);
  // 6. numbers must come from the DB
  const texts = [['summary', R.summary || '']];
  for (const sec of ['experience', 'projects', 'education']) for (const e of R[sec] || []) (e.bullets || []).forEach((b, i) => texts.push([`${e.org || e.name} bullet ${i + 1}`, b]));
  for (const [where, t] of texts) checkNumbers(t, where, errors, warnings);
  // 7. every skill / tech term needs evidence outside excluded entries
  const terms = [];
  for (const [label, value] of R.skills || []) splitTerms(value).forEach((t) => terms.push([`skills ${label}`, t]));
  for (const p of R.projects || []) if (p.tech) splitTerms(p.tech).forEach((t) => terms.push([`${p.name} tech`, t]));
  for (const [where, t] of terms) if (!termEvidenced(t)) errors.push(`${where}: "${t}" has no evidence in non-excluded DB entries (or skills.user_confirmed). Ask the user, or drop it.`);
  // 9. readability for a first-time reader (rule 2026-11-18): each company's product is named,
  //    internal product names are explained in the same bullet, project names say what they are.
  const RD = CFG.readability || {};
  for (const e of R.experience || []) {
    const c = (RD.org_context || {})[e.org];
    if (c && !(e.bullets || []).some((b) => new RegExp(c.pattern, 'i').test(b))) errors.push(`${e.org}: no bullet tells a first-time reader what the product was; ${c.hint}`);
  }
  for (const [where, t] of texts) for (const [name, explain] of Object.entries(RD.internal_names || {})) {
    if (new RegExp(`\\b${name}\\b`, 'i').test(t) && !new RegExp(explain, 'i').test(t)) errors.push(`${where}: "${name}" is unclear to a first-time reader; say what it is in the same bullet (one of: ${explain.split('|').join(', ')})`);
  }
  for (const p of R.projects || []) if (p.name.trim().split(/\s+/).length < (RD.project_name_min_words || 2)) errors.push(`project "${p.name}": add a short descriptor so a reader knows what it is (e.g. "Acme: Shared Shopping Lists")`);
  // Every project links to its repo/npm page (from the DB's repo/npm/url fields), and the projects in
  // config required_projects are on every resume.
  for (const p of R.projects || []) if (!p.url) errors.push(`project "${p.name}": add its "url" (DB project repo / npm / url field)`);
  for (const q of CFG.required_projects || []) if (!(R.projects || []).some((p) => new RegExp(q.pattern, 'i').test(`${p.name} ${p.url || ''}`))) errors.push(`projects: ${q.hint}`);
  // 10. stay close to the DB wording (rule 2026-11-19): pick bullets from resume_db.json and
  //     change them little. Each bullet's content words must mostly appear in ONE DB achievement
  //     (its bullet/what/impact/details/scale) plus its parent entry (company context, scope, stack).
  const minOverlap = (CFG.db_closeness || {}).min_overlap || 0.7;
  for (const [where, t] of texts) {
    if (where === 'summary') continue;
    const { score, id, missing } = dbCloseness(t);
    if (score < minOverlap) errors.push(`${where}: only ${Math.round(score * 100)}% of its words come from the closest DB entry (${id}); start from that entry's bullet and change it less. Words not in the DB: ${missing.join(', ')}`);
  }
  // 12. project bullets paint the big picture (rule 2026-12-12): what the whole product is and
  //     what people do with it (config project_overview patterns, all must match across the project's
  //     bullets), plus a hard technical detail or an impact metric. The reviewer's big_picture check covers the rest.
  const overviews = Object.entries(CFG.project_overview || {}).filter(([k]) => !k.startsWith('_'));
  if (overviews.length) for (const p of R.projects || []) {
    const all = (p.bullets || []).join(' ');
    const ov = overviews.find(([k]) => p.name.toLowerCase().startsWith(k.toLowerCase()));
    if (!ov) { errors.push(`project "${p.name}": no big-picture pattern in apply.config.json project_overview; add one (words a bullet must use to say what the whole product is)`); continue; }
    const miss = ov[1].all.filter((re) => !new RegExp(re, 'i').test(all));
    if (miss.length) errors.push(`project "${p.name}": its bullet doesn't paint the big picture of the product (missing: ${miss.join(' ; ')}). ${ov[1].hint}`);
    const techs = splitTerms(p.tech || '').filter((t) => new RegExp(`\\b${esc(t)}\\b`, 'i').test(all));
    if (!/\d/.test(all) && techs.length < 1) errors.push(`project "${p.name}": add its most complex technical detail or an impact metric`);
  }
  // 11. no near-duplicate bullets about the same project (rule 2026-12-12): two bullets of one
  //     company/project that name the same project (config distinct_bullets.markers) must not repeat
  //     a metric or a tech term, or share most of their wording. Swap one for a DB entry with a
  //     different metric and tech. (Example: two bullets on one product that both say "40%".)
  for (const d of distinctBulletIssues(R)) errors.push(d);
  // 8. bullet length (2-line max is verified on the PDF; flag very long ones early)
  for (const [where, t] of texts) if (where !== 'summary' && t.length > 235) warnings.push(`${where}: ${t.length} chars, likely more than 2 lines`);
  return { errors, warnings };
}

// Rule 2026-12-13: the outreach message the user sends to engineering managers and recruiters,
// drafted in the shape of CFG.outreach_message.template (replaces the 2026-11-17 talking points).
const fill = (l) => l.replace('<your first name>', NAME.split(/\s+/)[0]);
function messagePrompt(job) {
  const M = CFG.outreach_message;
  const lines = [
    `Write jobs/${job.slug}/${M.file} as the outreach message below, for ${job.company}'s ${job.role} role.`,
    'Keep the opening, the "A few highlights:-" line, the closing line and the sign-off as written; only fill the <...> parts.',
    `Highlights: ${M.min_points}-${M.max_points} numbered points ("1) ..."), each one sentence of at most ${M.max_words_per_point} words.`,
    'They are HIGH-LEVEL: they sum up the best parts of the profile that matter most for THIS JD, so the reader wants to hire this person.',
    `No tech details (at most ${M.max_tech_per_point} technology name per point, no stacks, no implementation detail). Pick and order them by JD relevance;`,
    'reword the examples to fit the role (e.g. "backend" vs "full-stack", AI work first for AI roles). Every fact and number must come from resume_db.json.',
    'Greeting: the person\'s first name if known, else "Hello [Name],".',
    '',
    ...M.template.map(fill),
  ];
  if (dateOverrides(job).length) lines.push('', `This posting uses different ${dateOverrides(job).map((o) => o.org).join('/')} dates (date_overrides): give no year count of experience.`);
  return lines.join('\n');
}

function lintMessage(text, job) {
  const errors = []; const warnings = [];
  const M = CFG.outreach_message;
  for (const b of CFG.banned_terms) if (text.toLowerCase().includes(b.toLowerCase())) errors.push(`banned term "${b}"`);
  for (const c of CFG.message_banned_chars) if (text.includes(c)) errors.push(`character "${c}" is not allowed in messages (breaks rendering); write "about"`);
  for (const b of M.banned_patterns || []) if (new RegExp(b.pattern, 'i').test(text)) errors.push(b.rule);
  for (const b of CFG.banned_bullet_patterns || []) if (new RegExp(b.pattern, 'i').test(text)) errors.push(`banned phrase /${b.pattern}/ (${b.rule})`);
  checkNumbers(text, 'message', errors, warnings);
  if (job && dateOverrides(job).length && /\b\d+\+?\s*(years|yrs)\b/i.test(text)) errors.push('this posting uses different dates for a role (date_overrides): give no year count of experience');
  // shape (rule 2026-12-13)
  if (!/^\s*Hello [^\n,]+,\s*$/m.test(text.split('\n').find((l) => l.trim()) || '')) errors.push('start with "Hello <first name>," (or "Hello [Name]," if unknown)');
  if (job && !text.toLowerCase().includes(job.company.toLowerCase())) errors.push(`name the company (${job.company}) in the opening`);
  for (const p of M.required_phrases) if (!text.includes(p)) errors.push(`keep the line "${p}" as written`);
  const signOff = M.template.slice(M.template.lastIndexOf('') + 1).map(fill); // the template's last block, e.g. "Best," and your first name
  if (text.trimEnd().split('\n').map((l) => l.trim()).slice(-signOff.length).join('\n') !== signOff.join('\n')) errors.push(`end with "${signOff.join('\\n')}"`);
  const pts = [...text.matchAll(/^\s*(\d+)\)\s+(.+)$/gm)].map((m) => m[2].trim());
  if (pts.length < M.min_points || pts.length > M.max_points) errors.push(`give ${M.min_points}-${M.max_points} numbered highlights ("1) ..."); found ${pts.length}`);
  pts.forEach((p, i) => {
    const w = p.split(/\s+/).length;
    if (w > M.max_words_per_point) errors.push(`highlight ${i + 1} has ${w} words; keep it high-level (at most ${M.max_words_per_point})`);
    const tech = [...bulletTech(p)];
    if (tech.length > M.max_tech_per_point) errors.push(`highlight ${i + 1} goes into tech details (${tech.join(', ')}); keep it high-level`);
  });
  const words = text.split(/\s+/).filter(Boolean).length;
  if (words > M.max_words) errors.push(`message has ${words} words; keep it under ${M.max_words}`);
  return { errors, warnings };
}

function verifyPdf(pdf) {
  const errors = [];
  const out = execFileSync('swift', [path.join(__dirname, 'pdf_lines.swift'), pdf], { encoding: 'utf8' });
  const lines = out.split('\n');
  const pages = parseInt(lines[0].replace('PAGES ', ''), 10);
  if (pages !== 1) errors.push(`PDF has ${pages} pages; must be exactly 1 (trim wording, never shrink font/margins)`);
  // Each line is "<x>\t<text>". A bullet starts with ● or •. A continuation line is indented
  // to the bullet's text column; anything at the left margin (org, title, heading) ends it.
  const rows = lines.slice(1).filter((l) => l.includes('\t')).map((l) => { const [x, ...t] = l.split('\t'); return { x: parseFloat(x), s: t.join('\t').trim() }; });
  let cur = null; let bx = 0; const bullets = [];
  for (const { x, s } of rows) {
    if (/^[●•]/.test(s)) { cur = [s]; bx = x; bullets.push(cur); continue; }
    // continuation = starts at the bullet's text column (just right of the bullet glyph)
    if (cur && x > bx + 5 && x < bx + 30) cur.push(s); else cur = null;
  }
  // Skills rows must each fit on one line: after the TECHNICAL SKILLS heading, every row starts
  // at the left margin with its label; a row starting further right is a wrapped value.
  const si = rows.findIndex((r) => /^TECHNICAL SKILLS$/i.test(r.s));
  if (si >= 0) {
    const margin = Math.min(...rows.map((r) => r.x));
    for (const r of rows.slice(si + 1)) if (r.x > margin + 20) errors.push(`skills row wraps onto a second line ("${r.s}"): trim that row`);
  }
  for (const b of bullets) {
    if (b.length > 2) errors.push(`bullet runs ${b.length} lines (max 2): "${b[0].slice(0, 60)}…"`);
    const last = b[b.length - 1];
    if (b.length > 1 && last.split(/\s+/).length <= 2) errors.push(`bullet ends in a lone word or two ("${last}"): "${b[0].slice(0, 60)}…"`);
  }
  return { pages, errors, bulletCount: bullets.length };
}

function exportWithPages(docx, pdf) {
  const tryOnce = (copy) => {
    spawnSync('open', ['-a', 'Pages']);
    for (let i = 0; i < 25; i++) { if (spawnSync('osascript', ['-e', 'tell application "Pages" to count documents']).status === 0) break; spawnSync('sleep', ['1']); }
    const script = `with timeout of 90 seconds
tell application "Pages"
set d to open POSIX file "${copy}"
delay 3
export d to POSIX file "${pdf}" as PDF
close d saving no
end tell
end timeout`;
    return spawnSync('osascript', ['-e', script]).status === 0;
  };
  for (let attempt = 1; attempt <= 3; attempt++) {
    const copy = docx.replace(/\.docx$/, `_${Date.now()}_${attempt}.docx`); // fresh path: Pages caches by path
    fs.copyFileSync(docx, copy);
    if (tryOnce(copy)) return;
    spawnSync('pkill', ['-x', 'Pages']); spawnSync('sleep', ['3']);
  }
  die('Pages export failed 3 times');
}

function report({ errors, warnings }, label) {
  warnings.forEach((w) => console.log(`  ! ${w}`));
  if (errors.length) { errors.forEach((e) => console.error(`  ✗ ${e}`)); die(`${label}: ${errors.length} problem(s). Fix them and re-run.`); }
  ok(`${label}: all checks passed`);
}

// ---------- first-time-reader review (rule 2026-11-18) ----------
function resumeLines(json) {
  const R = JSON.parse(fs.readFileSync(json, 'utf8'));
  const out = [['summary', R.summary || '']];
  for (const sec of ['experience', 'projects', 'education']) for (const e of R[sec] || []) (e.bullets || []).forEach((b, i) => out.push([`${e.org || e.name} bullet ${i + 1}`, b, sec === 'projects']));
  return out;
}
// Verdicts accumulate in jobs/<slug>/reviews/<n>.json (one file per reviewer round). The latest
// verdict for a line's exact text wins, so a line that passed stays passed until its text changes,
// and each new round judges only changed or failing lines.
const REVIEW_KEYS = ['product_clear', 'plain_language', 'technical_detail', 'grammar', 'standalone'];
function reviewVerdicts(slug) {
  const dir = path.join(jobDir(slug), 'reviews');
  const v = new Map(); let rounds = 0;
  if (fs.existsSync(dir)) for (const f of fs.readdirSync(dir).filter((x) => /^\d+\.json$/.test(x)).sort((x, y) => parseInt(x, 10) - parseInt(y, 10))) {
    rounds = Math.max(rounds, parseInt(f, 10));
    for (const x of JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8')).items || []) v.set(norm(x.text || ''), x);
  }
  return { v, rounds, dir };
}
// Project lines also get big_picture (rule 2026-12-12): the line paints the whole product, not one feature.
const PROJECT_KEYS = ['big_picture'];
const keysFor = (isProject) => (isProject ? REVIEW_KEYS.concat(PROJECT_KEYS) : REVIEW_KEYS);
const passed = (x, isProject) => x && keysFor(isProject).every((k) => x[k] === true);
function writeReviewRequest(slug, json) {
  const lines = resumeLines(json);
  const { v, rounds, dir } = reviewVerdicts(slug);
  const acc = userAccepted(slug);
  const todo = lines.filter(([, t, p]) => !passed(v.get(norm(t)), p) && !acc.has(norm(t)));
  const done = lines.filter(([, t, p]) => passed(v.get(norm(t)), p) || acc.has(norm(t)));
  const out = path.join(dir, `${rounds + 1}.json`);
  const req = `# First-time-reader review: ${slug} (round ${rounds + 1})

You are reading this resume for the first time, with no other context. You are a technical recruiter or an engineering manager.
For EACH line under "Judge these", answer these questions with true or false:
- product_clear: can you tell what product, feature, or API this work was for, and picture what was built? (An API or service must say what it serves or who uses it; a company or internal product name must be explained.) For a leadership, process, teaching or summary line, judge instead whether you understand the context: what kind of team, clients or product it was.
- plain_language: is it written in plain English? Standard industry terms are fine and expected (API, REST, PR, SQL, Redis, AWS service names such as SQS or DLQ, design-pattern names, CI/CD, A/B test, e2e). Flag only internal names, made-up shorthand, or wording a reader cannot follow.
- technical_detail: does it keep concrete technical detail (technologies, design choices, numbers) that an engineer would value? Judge it as a resume line, which is one or two lines long; do not ask for detail that cannot fit.
- grammar: is it correct, natural English that a native-speaking hiring manager would not stumble on? Resume style (no subject, past tense, fragments) is fine. Flag wrong word pairings (e.g. "4 years of production APIs": years of what?), missing words, awkward order, or phrases that read as a non-sequitur. Quote the problem in the note.
- standalone: does the line stand on its own? A reader must be able to tell which study, project or product it is about without reading a neighbouring line. Flag a line that only makes sense as a follow-on to the line before it (e.g. "the single- and two-agent setups" with no study named), and flag two lines that describe the same piece of work and should be one bullet.
- big_picture (ONLY for lines marked (project); omit it for other lines): does the line paint the big picture of the whole product (what it is and what people do with it), not just one feature of it, and then give its 1-2 most complex technical details or an impact metric? Flag a line that describes only one slice (e.g. only the listings feature of an app, or only the permission controls of a workspace).
The other lines of the resume are under "Context" so you can read the whole page; do not judge them.
If any answer is false, write a short note saying what is unclear. Do not rewrite the line.

Write JSON only, in this shape, to the file ${path.relative(ROOT, out)} (create the folder if needed):
{"items":[{"where":"<label>","text":"<line exactly as given>","product_clear":true,"plain_language":true,"technical_detail":true,"grammar":true,"standalone":true,"big_picture":true,"note":""}]}
(big_picture only on (project) lines.)

## Judge these
${todo.map(([w, t, p]) => `- [${w}]${p ? ' (project)' : ''} ${t}`).join('\n') || '(none)'}

## Context (already passed; do not judge)
${done.map(([w, t]) => `- [${w}] ${t}`).join('\n') || '(none)'}
`;
  const f = path.join(jobDir(slug), 'review_request.md');
  fs.writeFileSync(f, req);
  return { f, todo: todo.length };
}
// Lines the user explicitly accepted as-is (e.g. client products under NDA). Only add a line
// here after the user says so; each entry records the reason and date, and every report lists them.
function userAccepted(slug) {
  const f = path.join(jobDir(slug), 'reviews', 'user_accepted.json');
  // Standing acceptances (apply.config.json -> standing_accepted): lines the user said to accept on
  // every resume without asking again. Only the exact text is covered; any edit needs a normal review.
  const m = new Map((CFG.standing_accepted || []).map((x) => [norm(x.text || ''), x]));
  if (fs.existsSync(f)) for (const x of JSON.parse(fs.readFileSync(f, 'utf8')).items || []) m.set(norm(x.text || ''), x);
  return m;
}
function checkReview(slug, json) {
  const { v } = reviewVerdicts(slug);
  const acc = userAccepted(slug);
  const errors = []; const warnings = [];
  for (const [where, t, isProject] of resumeLines(json)) {
    if (acc.has(norm(t))) { warnings.push(`${where}: accepted as-is by the user (${acc.get(norm(t)).reason})`); continue; }
    const x = v.get(norm(t));
    if (!x) { errors.push(`${where}: not reviewed yet`); continue; }
    for (const k of keysFor(isProject)) if (x[k] !== true) errors.push(`${where}: ${k} = false${x.note ? ` (${x.note})` : ''}`);
  }
  return { errors, warnings };
}

// ---------- gates ----------
function gate(slug, s, upto) {
  if (!s.intake) die('intake missing: ask the user message / resume / both, and record it with `new`');
  if (!s.gaps_asked) die(`gaps not recorded: run \`node tools/apply.js gaps ${slug}\``);
  if (upto === 'gaps') return;
  const mp = path.join(jobDir(slug), 'mapping.json');
  if (!s.mapping_approved) die(`mapping not recorded: run \`node tools/apply.js mapping ${slug}\` and show the table to the user`);
  if (s.mapping_approved.hash !== hash(mp)) die(`mapping.json changed: run \`node tools/apply.js mapping ${slug}\` again`);
}

function validateMapping(slug) {
  const mp = path.join(jobDir(slug), 'mapping.json');
  if (!fs.existsSync(mp)) die(`write ${path.relative(ROOT, mp)} first (see the template written by \`new\`)`);
  const M = JSON.parse(fs.readFileSync(mp, 'utf8'));
  const { all, excluded } = collectIds();
  const errors = [];
  if (!Array.isArray(M.points) || !M.points.length) errors.push('mapping.points is empty');
  for (const [i, p] of (M.points || []).entries()) {
    const tag = `point ${i + 1} ("${(p.jd || '').slice(0, 40)}")`;
    if (!p.jd) errors.push(`${tag}: missing "jd"`);
    if (!['evidence', 'confirmed', 'gap'].includes(p.status)) errors.push(`${tag}: status must be evidence | confirmed | gap`);
    for (const r of p.db_refs || []) {
      if (!all.has(r)) errors.push(`${tag}: db_ref "${r}" is not an id in resume_db.json`);
      if (excluded.has(r)) errors.push(`${tag}: db_ref "${r}" is inside an excluded entry (never use it)`);
    }
    if (p.status === 'evidence' && !(p.db_refs || []).length) errors.push(`${tag}: "evidence" needs at least one db_ref`);
    if (p.status === 'gap' && (p.db_refs || []).length) errors.push(`${tag}: a "gap" cannot have db_refs`);
  }
  return { M, errors, file: mp };
}

// ---------- commands ----------
const [cmd, slug, extra] = args;
switch (cmd) {
  case 'new': {
    if (!slug) die('usage: new <slug> --company --role --source --level');
    // Rule 2026-12-13: every job gets both the resume and the outreach message; don't ask.
    const want = 'both'; const level = flag('level');
    if (!['newgrad', 'experienced'].includes(level)) die('--level must be newgrad | experienced');
    if (!flag('company') || !flag('role')) die('--company and --role are required');
    fs.mkdirSync(jobDir(slug), { recursive: true });
    const s = { slug, company: flag('company'), role: flag('role'), source: flag('source') || '', created: now(),
      intake: { want, level, at: now() }, gaps_asked: null, mapping_approved: null, resume: null, message: null };
    saveState(slug, s);
    const mp = path.join(jobDir(slug), 'mapping.json');
    if (!fs.existsSync(mp)) fs.writeFileSync(mp, JSON.stringify({ points: [
      { jd: 'exact JD wording of a requirement', priority: 'must | nice', status: 'evidence | confirmed | gap', db_refs: ['achievement-or-project-id'], use: 'how it appears in the resume/message' },
    ] }, null, 2) + '\n');
    ok(`job created: jobs/${slug}/  (want=${want}, level=${level})`);
    console.log(`NEXT: fill jobs/${slug}/mapping.json (every key JD point), then \`node tools/apply.js gaps ${slug}\``);
    break;
  }
  case 'gaps': {
    const s = loadState(slug); const { M, errors } = validateMapping(slug);
    if (errors.length) { errors.forEach((e) => console.error(`  ✗ ${e}`)); die('fix mapping.json first'); }
    const gaps = M.points.filter((p) => p.status === 'gap');
    // Rule 2026-11-25: don't ask about or report gaps; they stay off the resume. Recorded here for the record.
    console.log(gaps.length ? `Gaps recorded (${gaps.length}); do NOT ask the user about them or list them in chat:` : 'No gaps in the mapping.');
    gaps.forEach((g) => console.log(`  - ${g.jd}${g.priority ? ` [${g.priority}]` : ''}`));
    s.gaps_asked = { at: now(), auto: true, count: gaps.length };
    saveState(slug, s); ok('gaps step recorded');
    console.log(`NEXT: node tools/apply.js mapping ${slug}`);
    break;
  }
  case 'mapping': {
    const s = loadState(slug); gate(slug, s, 'gaps');
    const { M, errors } = validateMapping(slug);
    if (errors.length) { errors.forEach((e) => console.error(`  ✗ ${e}`)); die('mapping.json invalid'); }
    console.log('| # | JD point | Priority | Status | DB entries | Used as |');
    console.log('|---|---|---|---|---|---|');
    M.points.forEach((p, i) => console.log(`| ${i + 1} | ${p.jd} | ${p.priority || ''} | ${p.status} | ${(p.db_refs || []).join(', ') || '—'} | ${p.use || ''} |`));
    // Rule 2026-11-25: inform the user of the mapping and proceed; no sign-off needed.
    s.mapping_approved = { at: now(), hash: hash(path.join(jobDir(slug), 'mapping.json')), auto: true };
    saveState(slug, s); ok('mapping recorded');
    console.log(`\nINFORM THE USER of this mapping (a short summary; don't ask for sign-off, and leave out the gap rows), then go straight on: write tailored/${slug}.json and run build.`);
    break;
  }
  case 'approve': {
    const s = loadState(slug);
    if (extra === 'gaps') { s.gaps_asked = { at: now() }; ok('gaps step recorded'); }
    else if (extra === 'mapping') {
      gate(slug, s, 'gaps');
      const { errors, file } = validateMapping(slug);
      if (errors.length) { errors.forEach((e) => console.error(`  ✗ ${e}`)); die('mapping.json invalid'); }
      s.mapping_approved = { at: now(), hash: hash(file) }; ok('mapping sign-off recorded');
    } else die('approve <slug> gaps|mapping');
    saveState(slug, s);
    break;
  }
  case 'build': {
    const s = loadState(slug); gate(slug, s);
    const json = path.join(TAILORED, `${slug}.json`);
    if (!fs.existsSync(json)) die(`write tailored/${slug}.json first`);
    applyDateOverrides(json, s).forEach((c) => console.log(`  ↻ date override applied (${c})`));
    report(lintResume(json, s.intake.level, s), 'resume lint');
    fs.mkdirSync(SCRATCH, { recursive: true });
    fs.mkdirSync(TAILORED, { recursive: true });
    const docx = path.join(SCRATCH, `${slug}.docx`);
    execFileSync('node', [path.join(__dirname, 'make_resume.js'), json, docx], { stdio: 'inherit' });
    const pdf = path.join(TAILORED, `${NAME} Resume - ${s.company} ${s.role}.pdf`);
    exportWithPages(docx, pdf);
    const v = verifyPdf(pdf);
    if (v.errors.length) { v.errors.forEach((e) => console.error(`  ✗ ${e}`)); die('PDF verification failed: trim wording and re-run build'); }
    const png = path.join(SCRATCH, `${slug}.png`);
    spawnSync('sips', ['-s', 'format', 'png', pdf, '--out', png]); spawnSync('sips', ['-Z', '1800', png]);
    s.resume = { pdf: path.relative(ROOT, pdf), json: path.relative(ROOT, json), built: now(), json_hash: hash(json) };
    s.review = null; // any rebuild needs a fresh first-time-reader review
    const rq = writeReviewRequest(slug, json);
    saveState(slug, s);
    ok(`PDF: ${path.relative(ROOT, pdf)} (1 page, ${v.bulletCount} bullets, no lone-word endings)`);
    console.log(`NEXT: view ${png}; then give ${path.relative(ROOT, rq.f)} (${rq.todo} line(s) to judge) to a fresh reviewer subagent with no other context, and run \`node tools/apply.js review ${slug}\`.`);
    break;
  }
  case 'review': {
    const s = loadState(slug); gate(slug, s);
    if (!s.resume) die(`build the resume first: node tools/apply.js build ${slug}`);
    const json = path.join(ROOT, s.resume.json);
    if (s.resume.json_hash !== hash(json)) die('resume JSON changed after the build: run build again');
    const res = checkReview(slug, json);
    if (res.errors.length) { const rq = writeReviewRequest(slug, json); console.log(`  (next round: ${path.relative(ROOT, rq.f)}, ${rq.todo} line(s) to judge)`); }
    report(res, 'first-time-reader review');
    s.review = { at: now(), json_hash: hash(json) };
    saveState(slug, s);
    console.log(`NEXT: write the outreach message, then \`node tools/apply.js message ${slug}\`:\n`);
    console.log(messagePrompt(s));
    break;
  }
  case 'message': {
    const s = loadState(slug); gate(slug, s);
    // Rule 2026-12-13: the drafted outreach message (CFG.outreach_message), after the resume passes review.
    if (!s.review) die(`finish the resume first (build, then review): the message comes after it`);
    const mf = path.join(jobDir(slug), CFG.outreach_message.file);
    if (!fs.existsSync(mf)) { console.log(messagePrompt(s)); die(`write jobs/${slug}/${CFG.outreach_message.file} first`); }
    report(lintMessage(fs.readFileSync(mf, 'utf8'), s), 'message lint');
    s.message = { file: path.relative(ROOT, mf), checked: now(), hash: hash(mf) };
    saveState(slug, s);
    console.log('NEXT: report Fit / What I tailored (no gaps section), then give the user the message text in full.');
    break;
  }
  case 'status': {
    const s = loadState(slug);
    const steps = [
      ['intake (level)', !!s.intake], ['gaps recorded', !!s.gaps_asked], ['mapping recorded', !!s.mapping_approved],
      ['resume built + verified', !!s.resume], ['first-time-reader review passed', !!s.review],
      ['outreach message checked', !!s.message],
    ];
    console.log(`${s.company} – ${s.role}  (level=${s.intake && s.intake.level})`);
    steps.forEach(([n, d]) => console.log(`  ${d ? '✓' : '·'} ${n}`));
    const next = steps.find(([, d]) => !d);
    console.log(next ? `NEXT: ${next[0]}` : 'All steps done.');
    break;
  }
  case 'lint': {
    if (!slug) die('usage: lint <resume.json> [--level newgrad|experienced]');
    const R = JSON.parse(fs.readFileSync(slug, 'utf8'));
    const level = flag('level') || ((R.section_order || [])[0] === 'experience' ? 'experienced' : 'newgrad');
    report(lintResume(slug, level), `lint ${path.basename(slug)}`);
    break;
  }
  default:
    console.log(fs.readFileSync(__filename, 'utf8').split('\n').slice(1, 20).map((l) => l.replace(/^\/\/ ?/, '')).join('\n'));
}
