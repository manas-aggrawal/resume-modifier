#!/usr/bin/env node
// Finds new jobs that fit you and adds them to your Google Sheet. No dependencies; Node 22+.
//   node sweep.js setup                      make the two sheet tabs and their headings, if they aren't there
//   node sweep.js check                      settings, files and sheet access (writes nothing)
//   node sweep.js collect                    read company job boards -> data/candidates.json
//   node sweep.js add data/finds.json        add jobs an assistant found by searching (same rules apply)
//   node sweep.js source "<name>" ok|blocked|skipped [note]
//   node sweep.js commit [--dry-run]         accepted jobs -> sheet, data/seen_jobs.json, data/report.json
import fs from 'node:fs';
import path from 'node:path';
import { parseEnv } from 'node:util';
import crypto from 'node:crypto';
import { parseJob, sameRole, normCompany, normText } from './jobkey.mjs';

const HERE = path.dirname(new URL(import.meta.url).pathname.replace(/%20/g, ' '));
const args = process.argv.slice(2); const opt = (n, d) => { const i = args.indexOf(`--${n}`); return i >= 0 ? args[i + 1] : d; };
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch (e) { if (e.code === 'ENOENT' && d !== undefined) return d; throw new Error(`${f}: ${e.message}`); } };
const save = (f, t) => { fs.writeFileSync(`${f}.tmp`, t); fs.renameSync(`${f}.tmp`, f); };
const J = (v) => JSON.stringify(v, null, 1);
// Settings: job-finder/.env, then studio/.env for anything missing. The shell wins over both.
if (!process.env.JOB_FINDER_NO_ENV) for (const f of [path.join(HERE, '.env'), path.join(HERE, '../studio/.env')]) if (fs.existsSync(f)) { for (const [k, v] of Object.entries(parseEnv(fs.readFileSync(f, 'utf8')))) if (v && !process.env[k]) process.env[k] = v; }
const E = (k, d = '') => process.env[k] || d;
// rules.json holds the defaults; rules.local.json (gitignored) holds yours and wins, key by key ("title" is merged one level deeper).
const mine = read(path.join(HERE, 'rules.local.json'), {}), base = read(path.join(HERE, 'rules.json'));
export const R = { ...base, ...mine, title: { ...base.title, ...mine.title } };
if (process.env.JOB_FINDER_RULES) { const x = JSON.parse(process.env.JOB_FINDER_RULES); Object.assign(R, x, { title: { ...R.title, ...x.title } }); } // tests
const AUTH = !/^(0|false|no|off)$/i.test(E('CHECK_WORK_AUTH', '1')); // leave out jobs that don't sponsor or want citizenship
const TAB = { open: E('SHEET_TAB_TO_APPLY', 'To Apply'), applied: E('SHEET_TAB_APPLIED', 'Applied') };
const STATE = path.resolve(HERE, E('JOB_FINDER_DATA', 'data')), RESUME = path.resolve(HERE, E('RESUME_DB', '../resume_db.json'));
const F = Object.fromEntries(Object.entries({ seen: 'seen_jobs.json', boards: 'boards.json', cand: 'candidates.json', verdicts: 'verdicts.json', sources: 'sources.json', report: 'report.json', log: 'runs.jsonl' }).map(([k, v]) => [k, path.join(STATE, v)]));
const now = () => new Date(); const day = (d) => new Date(d).toLocaleDateString('en-CA');

// ---------- sheet ----------
function key() {
  if (E('GOOGLE_CLIENT_EMAIL') && E('GOOGLE_PRIVATE_KEY')) return { email: E('GOOGLE_CLIENT_EMAIL'), pem: E('GOOGLE_PRIVATE_KEY').replace(/\\n/g, '\n') };
  throw new Error('Set GOOGLE_CLIENT_EMAIL and GOOGLE_PRIVATE_KEY in job-finder/.env');
}
let token; async function signIn() { // a service account signs a short note with its key and swaps it for an hour's access
  if (token && token.until > Date.now()) return token.value; const { email, pem } = key(), b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url'), t = Math.floor(Date.now() / 1000);
  const claim = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: email, scope: 'https://www.googleapis.com/auth/spreadsheets', aud: 'https://oauth2.googleapis.com/token', iat: t, exp: t + 3600 })}`;
  let sig; try { sig = crypto.sign('RSA-SHA256', Buffer.from(claim), pem).toString('base64url'); } catch { throw new Error('GOOGLE_PRIVATE_KEY can\'t be read. Keep its quotes and \\n exactly as they are in the JSON file.'); }
  const r = await fetch('https://oauth2.googleapis.com/token', { method: 'POST', body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${claim}.${sig}` }), signal: AbortSignal.timeout(30000) }); const j = await r.json();
  if (!r.ok) throw new Error(`Google didn't accept the key: ${j.error_description || j.error}`); token = { value: j.access_token, until: Date.now() + 50 * 60000 }; return token.value;
}
let request = async (method, url, body) => {
  if (!E('GOOGLE_SHEET_ID')) throw new Error('Set GOOGLE_SHEET_ID in job-finder/.env');
  const r = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${E('GOOGLE_SHEET_ID')}${url}`, { method, headers: { authorization: `Bearer ${await signIn()}`, 'content-type': 'application/json' }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(60000) }); const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(r.status === 403 ? `Google refused: ${j.error?.message || ''} Share the sheet with ${key().email} as Editor, and turn on the Google Sheets API.` : `Google Sheets: ${j.error?.message || r.status}`); return j;
};
export const setRequest = (f) => { request = f; }; // tests
const a1 = (tab, r) => encodeURIComponent(`'${tab.replace(/'/g, "''")}'!${r}`);
const values = async (tab, r) => (await request('GET', `/values/${a1(tab, r)}`)).values || [], write = (tab, r, v) => request('PUT', `/values/${a1(tab, r)}?valueInputOption=USER_ENTERED`, { values: v }), change = (requests) => request('POST', ':batchUpdate', { requests });
const sheets = async () => Object.fromEntries((await request('GET', '?fields=sheets.properties')).sheets.map((x) => [x.properties.title, x.properties]));
const HEAD = { open: ['Company', 'Role', 'Location', 'Salary', 'Sponsorship', 'First seen', 'Apply link', 'Applied', 'Match'], applied: ['Date applied', 'Company', 'Role', 'Location', 'Status', 'Link'] };
async function tabs() {
  const v = await values(TAB.open, 'A1:I'), a = await values(TAB.applied, 'A1:Z');
  HEAD.open.forEach((h, i) => { if (!normText(v[0]?.[i]).startsWith(normText(h).split(' ')[0])) throw new Error(`"${TAB.open}" column ${'ABCDEFGHI'[i]} should be "${h}" but is "${v[0]?.[i] || ''}". Nothing was written.`); });
  let tail = 1; while (v[tail] && String(v[tail][0] || '').trim()) tail++; // last row of the block without gaps
  const rows = v.slice(1, tail).map((r, i) => ({ row: i + 2, company: r[0], role: r[1], url: r[6], first_seen: r[5] })), h = (a[0] || []).map(normText), co = h.findIndex((x) => /^company/.test(x)), ro = h.findIndex((x) => /^role|title/.test(x));
  if (co < 0 || ro < 0) throw new Error(`"${TAB.applied}" needs Company and Role headings in row 1. Nothing was written.`);
  const applied = a.slice(1).filter((r) => r[co]).map((r) => ({ company: r[co], role: r[ro], url: r.find((x) => /^https?:/.test(String(x))) || '' })); return { rows, applied, tail, below: v.slice(tail).some((r) => String(r[0] || '').trim()) };
}
// ---------- dedup ----------
function index(lists) {
  const keys = new Map(), byCo = new Map(); for (const [name, l] of lists) for (const x of l) { const j = parseJob(x.url || ''); if (j) keys.set(j.key, name); const c = normCompany(x.company); if (c) (byCo.get(c) || byCo.set(c, []).get(c)).push({ ...x, ats: !!j?.site, name }); }
  return (x) => { const j = parseJob(x.url); if (!j) return 'bad link'; if (keys.has(j.key)) return keys.get(j.key); const s = (byCo.get(normCompany(x.company)) || []).find((y) => !(y.ats && j.site) && y.role && sameRole(x, y)); return s ? `${s.name} (same company and role)` : ''; }; // two different ATS ids are two jobs
}
// ---------- rules ----------
const RE = Object.fromEntries(Object.entries(R.title).map(([k, v]) => [k, new RegExp(v, 'i')]));
const STATES = 'AL|AK|AZ|AR|CA|CO|CT|DE|FL|GA|HI|ID|IL|IN|IA|KS|KY|LA|ME|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|OR|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC';
const US = new RegExp(`\\b(${STATES})\\b(?!\\s*,\\s*(canada|india))`); const US2 = /united states|\bu\.?s\.?a?\b|new york|san francisco|bay area|seattle|boston|austin|chicago|denver|los angeles|atlanta|miami|dallas|houston|palo alto|mountain view|sunnyvale|san jose|san mateo|menlo park|redwood city|cambridge, ma|washington,? d\.?c|philadelphia|portland|nashville|salt lake|pittsburgh|raleigh|phoenix|san diego|california|texas|massachusetts|virginia|colorado|florida|illinois|north america/i;
const ABROAD = /canada|toronto|vancouver|montreal|ontario|\buk\b|united kingdom|london|ireland|dublin|germany|berlin|munich|france|paris|spain|madrid|barcelona|portugal|lisbon|netherlands|amsterdam|poland|warsaw|krakow|romania|india|bengaluru|bangalore|hyderabad|pune|gurgaon|mumbai|delhi|chennai|singapore|australia|sydney|melbourne|japan|tokyo|korea|seoul|china|shanghai|beijing|hong kong|taiwan|israel|tel aviv|brazil|s[aã]o paulo|mexico|argentina|colombia|chile|switzerland|zurich|sweden|stockholm|denmark|norway|finland|austria|italy|\bemea\b|\bapac\b|\blatam\b|europe|philippines|vietnam|serbia|ukraine|turkey|dubai|egypt|nigeria|kenya|south africa|costa rica|estonia|czech|hungary|greece|bulgaria/i;
const NO = [/(not|unable to|cannot|can't|won't|do(es)? not|don't|doesn't|isn't able to)[^.;\n]{0,50}(sponsor|visa support|immigration support)/i, /(no|without)( need for| the need for| requiring)?[^.;\n]{0,30}(visa |immigration |employment |work )?sponsorship/i, /sponsorship (is |are |will |would |can )?(currently |generally )?(not (be )?(available|offered|provided|possible|supported)|unavailable)/i, /(must|required to) (be|have|hold)[^.;\n]{0,40}(u\.?s\.? citizen|united states citizen|citizenship)/i, /(u\.?s\.?|united states) citizen(ship|s)?( is| are)?( only| required)/i, /(active|current|obtain|maintain|hold|require[sd]?|eligib[a-z]+ (for|to obtain))[^.;\n]{0,40}(security |secret |ts\/sci |government )clearance/i, /(must be|requires?)[^.;\n]{0,30}u\.?s\.? persons?\b/i, /clearance (is )?required/i];
const YES = [/(we|will|do|can|able to|happy to|offer|provide|open to)[^.;\n]{0,30}sponsor(ship)?[^.;\n]{0,30}(visa|h-?1b|work auth|immigration|candidates)?/i, /(visa|h-?1b|immigration) (sponsorship|support)[^.;\n]{0,25}(available|offered|provided|included)/i];
export function sponsorship(t) { for (const re of NO) { const m = t.match(re); if (m) return { v: 'no', why: m[0].slice(0, 160) }; } for (const re of YES) { const m = t.match(re); if (m && /visa|h-?1b|immigration|sponsorship|work auth/i.test(m[0]) && !/\b(not|no|may|might|case)\b/i.test(m[0])) return { v: 'yes', why: m[0].slice(0, 160) }; } return /visa sponsor|sponsorship|h-?1b|clearance|\bitar\b|export control/i.test(t) ? { v: 'judge', why: t.match(/[^.\n]*(sponsorship|visa sponsor|h-?1b|clearance|\bitar\b|export control)[^.\n]*/i)?.[0].trim().slice(0, 240) } : { v: 'unsure' }; }
export function salary(t) {
  const n = []; const s = t.replace(/(\d),(?=\d{3})/g, '$1'); const RX = /\$\s?(\d+(?:\.\d+)?)\s?(k|m|b)?\b(?:[^$\d\n]{0,14}?(?:-|–|—|to)\s?\$?\s?(\d+(?:\.\d+)?)\s?(k|m|b)?\b)?\s*(?:usd)?\s*((?:\/|per |an? )\s?h(?:ou)?r)?/gi;
  for (const m of s.matchAll(RX)) { if (/m|b/i.test(m[2] || m[4] || '')) continue; const k = (x, u) => (x ? +x * (/k/i.test(u || '') ? 1000 : 1) : 0); let a = k(m[1], m[2]), b = k(m[3], m[4]); if (b >= 1000 && a && a < 1000) a *= 1000; if (m[5]) { a *= 2080; b *= 2080; } if (a >= 40000 && a <= 900000) n.push([a, b >= a && b <= 900000 ? b : a, m[3] || m[5]]); }
  const r = n.filter((x) => x[2]); const use = r.length ? r : []; if (!use.length) return null; const lo = Math.min(...use.map((x) => x[0])), hi = Math.max(...use.map((x) => x[1])); return { lo, hi, n: new Set(use.map((x) => `${x[0]}-${x[1]}`)).size, text: `$${Math.round(lo).toLocaleString('en-US')}-$${Math.round(hi).toLocaleString('en-US')}` };
}
export function years(t) { const out = []; for (const m of t.matchAll(/(\d{1,2})(?:\.\d)?\s*(?:\+|(?:-|–|—|to)\s*(\d{1,2})\s*\+?)?\s*\+?\s*(?:years?|yrs?)\b([^.\n]{0,90})/gi)) { const pre = t.slice(Math.max(0, m.index - 50), m.index); if (+m[1] <= 20 && /experien|professional|industry|building|developing|engineering|programming|working|software/i.test(m[3] + pre)) out.push(+m[1]); } return out; }

let KW; function keywords() {
  if (KW) return KW; const db = read(RESUME); const parts = []; const walk = (o) => { if (Array.isArray(o)) o.forEach(walk); else if (o && typeof o === 'object') { if (!o.exclude_from_resumes) Object.values(o).forEach(walk); } else if (o != null) parts.push(String(o)); }; const { meta: _m, ...rest } = db; walk(rest); const corpus = parts.join('\n');
  const raw = Object.entries(read(path.join(HERE, 'keywords.json'))).filter(([k]) => k[0] !== '_'); const list = raw.map(([name, d]) => { const src = d.re || `\\b${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`; const re = new RegExp(src, d.cs ? '' : 'i'); return { name, ...d, re, have: re.test(corpus) }; });
  for (const k of list) k.credit = k.have ? 1 : k.zero ? 0 : k.eq && list.some((x) => x.eq === k.eq && x.have) ? 0.85 : (k.adj || k.eq) && list.some((x) => (x.adj === (k.adj || k.eq) || x.eq === (k.adj || k.eq)) && x.have) ? 0.5 : k.adj ? 0.5 : 0; return (KW = list);
}
export function match(t) {
  const i = t.search(/nice[- ]to[- ]have|preferred (qualifications|skills)|bonus( points)?\b|pluses|even better if|good to have/i); const must = i > 200 ? t.slice(0, i) : t, nice = i > 200 ? t.slice(i) : ''; let w = 0, c = 0; const got = [], miss = [];
  for (const k of keywords()) { const wt = k.re.test(must) ? 2 : k.re.test(nice) ? 1 : 0; if (!wt) continue; w += wt; c += wt * k.credit; (k.credit ? got : miss).push(k.have || !k.credit ? k.name : `${k.name} (${k.credit === 0.85 ? 'equivalent' : 'related'})`); } return { pct: w ? Math.round((100 * c) / w) : 0, got, miss, n: got.length + miss.length };
}
export function decide(x) {
  const t = x.text || ''; const no = (reason) => ({ status: 'reject', reason }), ask = [];
  if (R.bannedSites.some((b) => `${x.url} ${x.platform || ''}`.toLowerCase().includes(b))) return no('banned-source');
  if (!RE.want.test(x.role)) return { status: 'ignore' }; if (RE.tooSenior.test(x.role.replace(/member of technical staff/i, ''))) return no('level: title'); if (RE.wrongField.test(x.role)) return no('role type: title');
  if (x.posted) { if ((now() - new Date(x.posted)) / 864e5 > R.freshDays) return no(`first posted ${day(x.posted)}`); } else ask.push('No post date found. When was it first posted anywhere?');
  const L = x.location || ''; if (R.usOnly) { const us = US.test(L) || US2.test(L), ab = ABROAD.test(L) || !!(x.country && !/^(us|usa|u\.s\.?a?\.?|united states.*)$/i.test(x.country.trim())); if (ab) return no(us ? 'also listed outside the US' : 'not in the US'); if (!us) ask.push(`Is this role in the US? The location says "${L || 'nothing'}".`); }
  if (!t) return { status: 'judge', ask: ['The job description could not be read. Open it and check every rule.'], sponsorship: 'unsure' };
  const s = AUTH ? sponsorship(t) : { v: sponsorship(t).v === 'yes' ? 'yes' : 'unsure' }; if (s.v === 'no') return no(`sponsorship: "${s.why}"`); if (s.v === 'judge') ask.push(`Does this rule out visa sponsorship or require citizenship/clearance? "${s.why}"`);
  const pay = salary(`${x.salary || ''}\n${t}`); if (pay && pay.hi < R.salaryTopMin) return no(`salary tops out at $${Math.round(pay.hi).toLocaleString('en-US')}`);
  const y = years(t); if (y.length) { if (Math.min(...y) > R.maxYears) return no(`asks for ${Math.min(...y)}+ years`); if (Math.max(...y) > R.maxYears) ask.push(`It mentions ${[...new Set(y)].join(', ')} years. Is up to ${R.maxYears} enough?`); }
  const W = R.focus; if (W && !(W.sureTitle && new RegExp(W.sureTitle, 'i').test(x.role)) && !(W.sureCompanies || []).includes(normCompany(x.company))) { // is it mainly the kind of work you want?
    const n = (re) => (re ? new Set((t.match(new RegExp(re, 'gi')) || []).map((z) => z.toLowerCase())).size : 0), good = n(W.words), other = n(W.otherWords); if (good < (W.minWords || 4) || other >= good || (W.askTitle && new RegExp(W.askTitle, 'i').test(x.role))) ask.push(W.question); }
  for (const q of R.askIf || []) if (new RegExp(q.pattern, 'i').test(t)) ask.push(q.question);
  const m = match(t); if (m.n < 4) ask.push('Few known keywords in the description. Is it a software role with a real description?');
  return { status: ask.length ? 'judge' : 'accept', ask, sponsorship: s.v === 'yes' ? 'yes' : 'unsure', salary: pay?.text || x.salary || '', match: m, referral: R.referral.includes(normCompany(x.company)) };
}
// ---------- boards ----------
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: ' ', rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"', ndash: '-', mdash: '-', bull: '-' };
const dec = (s) => String(s || '').replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => (e[0] === '#' ? String.fromCodePoint(e[1] === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e] ?? m)); const text = (h) => dec(dec(h).replace(/<\/?(p|div|li|ul|br|h\d)[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' ')).replace(/[ \t\u00a0]+/g, ' ').replace(/\n\s*\n+/g, '\n').trim();
async function get(u, body) { const r = await fetch(u, { method: body ? 'POST' : 'GET', headers: { accept: 'application/json', ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body), signal: AbortSignal.timeout(20000) }); if (r.status === 404 || r.status === 410) return null; if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); }
const fresh = (d) => !d || (now() - new Date(d)) / 864e5 <= R.freshDays; const promising = (t) => RE.want.test(t) && !RE.tooSenior.test(t.replace(/member of technical staff/i, '')) && !RE.wrongField.test(t); const pretty = (s) => decodeURIComponent(s).replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
const POLL = {
  async ashby(b) { const d = await get(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(b.org)}?includeCompensation=true`); return d && d.jobs.filter((j) => j.isListed !== false && promising(j.title) && fresh(j.publishedAt)).map((j) => ({ role: j.title.trim(), url: j.jobUrl, location: [j.location, ...(j.secondaryLocations || []).map((l) => l.location), j.address?.postalAddress?.addressCountry].filter(Boolean).join('; '), country: j.address?.postalAddress?.addressCountry, posted: j.publishedAt, text: j.descriptionPlain, salary: j.compensation?.compensationTierSummary || '' })); },
  async greenhouse(b) { const base = `https://boards-api${b.eu ? '.eu' : ''}.greenhouse.io/v1/boards/${b.org}/jobs`; const d = await get(base); if (!d) return null; const out = []; for (const j of d.jobs.filter((x) => promising(x.title) && fresh(x.first_published) && !ABROAD.test(x.location?.name || ''))) { const x = await get(`${base}/${j.id}`); if (x) out.push({ company: j.company_name, role: j.title.trim(), url: j.absolute_url, location: [j.location?.name, ...(x.offices || []).map((o) => o.location)].filter(Boolean).join('; '), posted: j.first_published, text: text(x.content) }); } return out; },
  async lever(b) { const d = await get(`https://api${b.eu ? '.eu' : ''}.lever.co/v0/postings/${b.org}?mode=json`); return d && d.filter((j) => promising(j.text) && fresh(j.createdAt)).map((j) => ({ role: j.text.trim(), url: j.hostedUrl, location: [...new Set([j.categories?.location, ...(j.categories?.allLocations || [])])].filter(Boolean).join('; ') || j.country || '', country: j.country, posted: new Date(j.createdAt).toISOString(), text: [j.descriptionPlain, ...(j.lists || []).map((l) => `${l.text}\n${text(l.content)}`), j.additionalPlain].join('\n'), salary: j.salaryRange ? `$${j.salaryRange.min} - $${j.salaryRange.max}` : '' })); },
  async workday(b) { const base = `https://${b.host}/wday/cxs/${b.org}/${b.site}`; const out = []; for (let o = 0; o < 60; o += 20) { const d = await get(`${base}/jobs`, { appliedFacets: {}, limit: 20, offset: o, searchText: 'software engineer' }); if (!d) return o ? out : null; for (const j of d.jobPostings || []) { const a = /today|yesterday|\b[1-7] days? ago/i.test(j.postedOn || ''); if (!a || !promising(j.title || '')) continue; const x = (await get(base + j.externalPath))?.jobPostingInfo; if (x) out.push({ role: x.title, url: x.externalUrl, location: [x.location, ...(x.additionalLocations || []), x.country?.descriptor].filter(Boolean).join('; '), posted: x.startDate, text: text(x.jobDescription) }); } if ((d.jobPostings || []).length < 20) break; } return out; },
};
function boardOf(u) { const j = parseJob(u || ''); if (!j) return null; if (['ashby', 'greenhouse', 'lever'].includes(j.site) && j.org) return { site: j.site, org: j.org, ...(j.eu && { eu: true }) }; if (j.site === 'workday') { const x = new URL(j.url); const s = x.pathname.split('/').filter((p) => p && !/^[a-z]{2}-[A-Z]{2}$/.test(p))[0]; return s && s !== 'job' ? { site: 'workday', org: j.org, host: x.hostname, site_: s } : null; } return null; }
const bkey = (b) => `${b.site}:${b.org}${b.site_ ? `/${b.site_}` : ''}`.toLowerCase();
async function pool(items, n, fn) { const q = [...items]; await Promise.all(Array.from({ length: n }, async () => { while (q.length) await fn(q.shift()); })); }
async function hn(seen) {
  const s = await get('https://hn.algolia.com/api/v1/search_by_date?tags=story,author_whoishiring&query=who%20is%20hiring&hitsPerPage=5'); const st = s?.hits.find((h) => /who is hiring/i.test(h.title)); if (!st) return []; const out = [];
  for (let p = 0; p < 5; p++) { const d = await get(`https://hn.algolia.com/api/v1/search_by_date?tags=comment,story_${st.objectID}&hitsPerPage=200&page=${p}&numericFilters=created_at_i>${Math.floor(Date.now() / 1000) - R.freshDays * 86400}`); for (const c of d?.hits || []) if (String(c.parent_id) === String(st.objectID)) { const t = text(c.comment_text); const head = t.split('\n')[0]; if (/back-?\s?end|software|full-?\s?stack|platform/i.test(t) && (US.test(head) || US2.test(head) || /remote/i.test(head))) out.push({ company: head.split('|')[0].trim().slice(0, 80), role: head.split('|').find((x) => RE.want.test(x))?.trim().slice(0, 100) || 'Software Engineer (see post)', url: `https://news.ycombinator.com/item?id=${c.objectID}`, location: head.split('|').slice(1).join('; ').slice(0, 200), posted: c.created_at, text: t, platform: 'Hacker News' }); } if (!d || p + 1 >= d.nbPages) break; } return out.filter((x) => !seen(x));
}
async function load() { const seen = read(F.seen, { jobs: [], excluded: [] }); if (!Array.isArray(seen.jobs) || !Array.isArray(seen.excluded)) throw new Error('seen_jobs.json does not have jobs[] and excluded[]'); const t = await tabs(); return { seen, t, dup: index([['excluded', seen.excluded], ['seen', seen.jobs], [TAB.open, t.rows], [TAB.applied, t.applied]]) }; }
function put(C, x, dup) { const key = parseJob(x.url)?.key; if (!key || C.items[key]) return 'duplicate'; const d = dup(x); if (d) return `duplicate: ${d}`; const v = decide(x); if (v.status === 'ignore') return 'ignored'; C.items[key] = { key, company: x.company, role: x.role, url: x.url, location: x.location || '', posted: x.posted || null, platform: x.platform, unverified: !!x.unverified, ...v, text: v.status === 'judge' ? (x.text || '').slice(0, 6000) : undefined }; return v.status; }
const counts = (C) => Object.values(C.items).reduce((a, x) => ({ ...a, [x.status]: (a[x.status] || 0) + 1 }), {});

export const CMD = {
  async setup() {
    const have = await sheets(), add = [TAB.open, TAB.applied].filter((n) => !have[n]); if (add.length) await change(add.map((title) => ({ addSheet: { properties: { title, gridProperties: { frozenRowCount: 1 } } } })));
    for (const [k, tab] of Object.entries(TAB)) { const first = (await values(tab, 'A1:Z1'))[0] || []; if (first.some((x) => String(x).trim())) { console.log(`"${tab}" already has headings; left as it is`); continue; } await write(tab, `A1:${'ABCDEFGHI'[HEAD[k].length - 1]}1`, [HEAD[k]]); console.log(`"${tab}": headings added`); }
    if (add.includes(TAB.open)) await change([{ repeatCell: { range: { sheetId: (await sheets())[TAB.open].sheetId, startRowIndex: 1, startColumnIndex: 8, endColumnIndex: 9 }, cell: { userEnteredFormat: { numberFormat: { type: 'PERCENT', pattern: '0%' } } }, fields: 'userEnteredFormat.numberFormat' } }]);
  },
  async check() { console.log(`Node ${process.version}`); console.log(`${fs.existsSync(RESUME) ? 'ok ' : 'MISSING'} career database: ${RESUME}`); const { seen, t } = await load(); console.log(`remembered: ${seen.jobs.length} jobs added, ${seen.excluded.length} left out`); console.log(`sheet: ${t.rows.length} rows in ${TAB.open}, ${t.applied.length} in ${TAB.applied}${t.below ? '; WARNING: rows exist below a blank row' : ''}`); console.log(`keywords found in your career database: ${keywords().filter((k) => k.have).length} of ${keywords().length}`); },
  async collect() {
    fs.mkdirSync(STATE, { recursive: true }); const { seen, t, dup } = await load(); const B = read(F.boards, { boards: {} }); let fresh_ = 0;
    for (const x of [...seen.jobs, ...seen.excluded, ...t.rows, ...t.applied]) { const b = boardOf(x.url); if (b && !B.boards[bkey(b)]) { B.boards[bkey(b)] = { ...b, ...(x.company && { company: x.company }) }; fresh_++; } } for (const b of read(path.join(HERE, 'boards.json'), [])) if (!B.boards[bkey(b)]) B.boards[bkey(b)] = b;
    const C = { started: now().toISOString(), items: {} }; const todo = Object.entries(B.boards).filter(([, b]) => (b.dead || 0) < 3).sort(([, a], [, b]) => String(a.at || '').localeCompare(String(b.at || ''))); const limit = Date.now() + 1000 * +opt('seconds', 300); let done = 0; const fails = {}; const tally = {};
    let wdBlocked = false; const visit = async ([k, b]) => { if (Date.now() > limit || (b.site === 'workday' && wdBlocked)) return; try { const jobs = await POLL[b.site]({ ...b, site: b.site_ }); b.at = now().toISOString(); if (!jobs) { b.dead = (b.dead || 0) + 1; return; } b.dead = 0; done++; tally[b.site] = (tally[b.site] || 0) + 1; for (const j of jobs) put(C, { company: b.company || pretty(b.org), platform: pretty(b.site), ...j }, dup); } catch (e) { fails[k] = e.message; if (b.site === 'workday' && /HTTP (429|403)/.test(e.message)) wdBlocked = true; } };
    // Workday limits scripts hard: one board at a time, and stop at the first refusal
    await Promise.all([pool(todo.filter(([, b]) => b.site !== 'workday'), 12, visit), pool(todo.filter(([, b]) => b.site === 'workday'), 1, async (x) => { await visit(x); if (!wdBlocked) await new Promise((r) => setTimeout(r, 1500)); })]);
    const S = {}; const names = { ashby: 'Ashby boards', greenhouse: 'Greenhouse boards', lever: 'Lever boards', workday: 'Workday boards' }; for (const [s, n] of Object.entries(names)) S[n] = { status: tally[s] ? 'ok' : 'skipped', note: `${tally[s] || 0} boards` }; if (wdBlocked) { S['Workday boards'] = { status: 'blocked', note: `refused the script after ${tally.workday || 0} boards` }; console.log('WORKDAY BLOCKED: its job sites refuse scripts for now; search site:myworkdayjobs.com instead'); }
    try { const h = await hn(dup); for (const x of h) put(C, x, dup); S['Hacker News Who is hiring'] = { status: 'ok', note: `${h.length} new posts` }; } catch (e) { S['Hacker News Who is hiring'] = { status: 'blocked', note: e.message }; }
    save(F.boards, J(B)); save(F.cand, J(C)); save(F.sources, J(S)); fs.rmSync(F.verdicts, { force: true }); console.log(`${done} of ${todo.length} boards read (${fresh_} new, ${Object.keys(fails).length} failed). Boards not reached go first next run.`); console.log(`Candidates: ${JSON.stringify(counts(C))}`); console.log(`NEXT: judge the "judge" items in ${F.cand}, search the other sources, then write ${F.verdicts}`);
  },
  async add() {
    const C = read(F.cand); const { dup } = await load(); const finds = read(args[1]); if (!Array.isArray(finds)) throw new Error('finds file must be a JSON array');
    for (const x of finds) { if (!x.company || !x.role || !parseJob(x.url)) { console.log(`skipped (needs company, role and url): ${JSON.stringify(x).slice(0, 120)}`); continue; } const b = boardOf(x.url); if (b) { const B = read(F.boards, { boards: {} }); if (!B.boards[bkey(b)]) { B.boards[bkey(b)] = { ...b, company: x.company }; save(F.boards, J(B)); console.log(`  new board saved: ${bkey(b)}`); } } console.log(`${x.company} | ${x.role}: ${put(C, x, dup)}`); } save(F.cand, J(C));
  },
  source() { const [, name, status, ...note] = args; const all = [...R.sources.script, ...R.sources.search]; if (!all.includes(name)) throw new Error(`Unknown source. Use one of:\n${all.join('\n')}`); if (!['ok', 'blocked', 'skipped'].includes(status)) throw new Error('status must be ok, blocked or skipped'); const S = read(F.sources, {}); S[name] = { status, note: note.join(' ') }; save(F.sources, J(S)); console.log('recorded'); },
  async commit() {
    const dry = process.argv.includes('--dry-run'); const C = read(F.cand), V = read(F.verdicts, []); if (!Array.isArray(V)) throw new Error('verdicts.json must be a JSON array'); const { seen, t, dup } = await load(); if (t.below) throw new Error('The to-apply tab has rows below a blank row. Fix that first; nothing was written.');
    const errs = []; const by = {}; for (const v of V) { const c = C.items[v.key]; if (!c) errs.push(`unknown key ${v.key}`); else if (c.status !== 'judge') errs.push(`${v.key} was already decided by the rules (${c.status})`); else if (!['accept', 'reject', 'hold'].includes(v.verdict)) errs.push(`${v.key}: verdict must be accept, reject or hold`); else if (v.verdict !== 'accept' && !v.reason) errs.push(`${v.key}: give a reason`); else if (v.sponsorship && !['yes', 'unsure'].includes(v.sponsorship)) errs.push(`${v.key}: sponsorship must be yes or unsure`); else by[v.key] = v; } if (errs.length) throw new Error(`Fix verdicts.json, nothing was written:\n${errs.join('\n')}`);
    const today = day(now()); const good = [], bad = []; let open = 0; for (const c of Object.values(C.items)) { const v = by[c.key]; if (c.status === 'accept' || v?.verdict === 'accept') { const d = dup(c); if (d) { console.log(`skipped ${c.company} | ${c.role}: ${d}`); continue; } good.push({ ...c, sponsorship: v?.sponsorship || c.sponsorship || 'unsure', location: v?.location || c.location, salary: v?.salary || c.salary || '', match: c.match || { pct: v?.match_pct || 0, got: [], miss: [] } }); } else if (c.status === 'reject' || v?.verdict === 'reject') bad.push({ company: c.company, role: c.role, url: c.url, reason: v?.reason || c.reason, first_seen: today }); else open++; }
    good.sort((a, b) => b.match.pct - a.match.pct || String(b.posted).localeCompare(String(a.posted))); const rows = good.map((g) => [g.company, g.role, g.location.slice(0, 200), g.salary, g.sponsorship, today, g.url, 'No', g.match.pct / 100].map((x) => (typeof x === 'string' && /^[=+@-]/.test(x) ? `'${x}` : x)));
    const both = t.rows.filter((r) => { const k = parseJob(r.url)?.key; return k && t.applied.some((a) => parseJob(a.url)?.key === k); }); const S = read(F.sources, {}); const unchecked = [...R.sources.script, ...R.sources.search].filter((s) => !S[s]);
    if (dry) { console.log(J({ would_write: rows, would_exclude: bad.length, undecided: open, remove_already_applied: both.map((b) => b.url), sources_not_reported: unchecked })); return; }
    const sid = both.length || rows.length ? (await sheets())[TAB.open].sheetId : 0; if (both.length) await change(both.map((b) => b.row).sort((a, b) => b - a).map((r) => ({ deleteDimension: { range: { sheetId: sid, dimension: 'ROWS', startIndex: r - 1, endIndex: r } } })));
    if (rows.length) {
      const { tail } = await tabs(); const end = tail + rows.length; const g = (await sheets())[TAB.open].gridProperties; if (g.rowCount < end) await change([{ appendDimension: { sheetId: sid, dimension: 'ROWS', length: end - g.rowCount } }]); await write(TAB.open, `A${tail + 1}:I${end}`, rows);
      await change([{ sortRange: { range: { sheetId: sid, startRowIndex: 1, endRowIndex: end, startColumnIndex: 0, endColumnIndex: 9 }, sortSpecs: [{ dimensionIndex: 8, sortOrder: 'DESCENDING' }, { dimensionIndex: 5, sortOrder: 'DESCENDING' }] } }]);
      const a = await tabs(); for (const g of good) { const n = a.rows.filter((r) => parseJob(r.url)?.key === g.key).length; if (n !== 1) throw new Error(`After writing, ${g.company} | ${g.role} is in the to-apply tab ${n} times. Check the sheet; seen_jobs.json was not updated.`); }
    }
    if (fs.existsSync(F.seen)) fs.copyFileSync(F.seen, `${F.seen}.bak`); for (const g of good) seen.jobs.push({ company: g.company, first_platform: g.platform || '', first_posted: g.posted ? day(g.posted) : '', first_seen: today, location: g.location, match_pct: g.match.pct, matched_keywords: g.match.got, missing_keywords: g.match.miss, role: g.role, salary: g.salary, sponsorship: g.sponsorship, url: g.url }); seen.excluded.push(...bad);
    save(F.seen, J(seen));
    const rep = { new: good.map(({ text: _t, ask: _a, ...g }) => g), excluded: bad.length, undecided: open, sources: S, sources_not_reported: unchecked }; save(F.report, J(rep)); fs.appendFileSync(F.log, JSON.stringify({ at: now().toISOString(), new: good.length, excluded: bad.length, undecided: open, unchecked }) + '\n'); C.items = {}; save(F.cand, J(C));
    console.log(`${good.length} new, ${bad.length} excluded, ${open} undecided (they come back next run; an assistant following PROMPT.md can judge them). Report: ${F.report}`); if (unchecked.length) console.log(`NOT REPORTED THIS RUN: ${unchecked.join('; ')}`);
  },
};
if (process.argv[1] && fs.realpathSync(process.argv[1]) === fs.realpathSync(new URL(import.meta.url).pathname.replace(/%20/g, ' '))) Promise.resolve().then(() => (CMD[args[0]] || (() => { throw new Error('Commands: setup, check, collect, add, source, commit'); }))()).catch((e) => { console.error(`ERROR: ${e.message}`); process.exit(1); });
