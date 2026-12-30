// The Google Sheet. Reads both tabs; the only writes are "mark applied", "remove job" and their undo.
// Other tools (or you) may sort or move rows at any time, so rows are always found by link right
// before writing, and checked again after.
import { JWT } from 'google-auth-library';
import { SHEET, googleKey, limiter, today } from './config.js';
import { parseJob, normText } from './jobkey.mjs';

export const STATUS = 'Marked applied in Resume Studio';
let client;
let request = async (method, url, data) => {
  if (!SHEET.id) throw new Error('No sheet is set. Put GOOGLE_SHEET_ID in studio/.env');
  if (!client) { const k = googleKey(); client = new JWT({ email: k.client_email, key: k.private_key, scopes: ['https://www.googleapis.com/auth/spreadsheets'] }); }
  try { return (await client.request({ method, url: `https://sheets.googleapis.com/v4/spreadsheets/${SHEET.id}${url}`, data, timeout: 30000 })).data; } catch (e) {
    throw new Error(e.response?.status === 403 ? `The sheet isn't shared with ${googleKey().client_email} as Editor` : /DECODER|PEM|invalid_grant|asn1/i.test(e.message) ? 'Google didn’t accept the key. Check GOOGLE_CLIENT_EMAIL and GOOGLE_PRIVATE_KEY in studio/.env, with the quotes and \\n kept as they are.' : `Google Sheets: ${e.response?.data?.error?.message || e.message}`);
  }
};
export const setRequest = (f) => { request = f; cache = null; }; // tests
const a1 = (tab, r) => encodeURIComponent(`'${tab}'!${r}`);
const read = async (tabs) => (await request('GET', `/values:batchGet?${tabs.map((t) => `ranges=${a1(t, 'A1:Z5000')}`).join('&')}`)).valueRanges.map((x) => x.values || []);
const keyOf = (u) => parseJob(u)?.key;
const find = (head, cols) => { const h = (head || []).map(normText); return Object.fromEntries(Object.entries(cols).map(([k, re]) => [k, h.findIndex((x) => re.test(x))])); };

const COLS = { company: /^company/, role: /^role|title/, location: /^location/, salary: /^salary/, sponsorship: /^sponsor/, firstSeen: /first seen|date/, url: /link|url/, applied: /^applied/, match: /^match/ };
const DONE = { date: /^date/, company: /^company/, role: /^role|title/, location: /^location/, status: /^status/, url: /link|url/ };
function columns(values, cols, tab, open = cols === COLS) { const at = find(values[0], cols); if (['company', 'role', 'url', 'status', 'date'].some((k) => k in cols && at[k] < 0)) throw new Error(`The "${tab}" tab needs ${open ? 'Company, Role and Apply link' : 'Date applied, Company, Role, Status and Link'} columns`); return at; }
const pick = (r, at) => Object.fromEntries(Object.entries(at).map(([k, i]) => [k, i < 0 ? '' : String(r[i] ?? '').trim()]));

export function toJobs(values, region) {
  const at = columns(values, COLS, SHEET.lists.find((l) => l.region === region)?.tab || 'To Apply');
  return values.slice(1).flatMap((r) => {
    const v = pick(r, at), key = keyOf(v.url);
    if (!key || !v.company || /^(yes|true)$/i.test(v.applied)) return [];
    const m = parseFloat(v.match) || 0;
    return [{ key, region, company: v.company, role: v.role, location: v.location, salary: /^(not listed|unlisted|n\/?a|unknown)$/i.test(v.salary) ? '' : v.salary, sponsorship: v.sponsorship.toLowerCase(), firstSeen: v.firstSeen, url: v.url, match: Math.round(m > 1 || /%/.test(v.match) ? m : m * 100), cells: r.map(String) }];
  });
}
// A job that is not in the sheet, laid out under the sheet's own columns.
export const asCells = (head, j) => { const at = find(head, COLS), c = head.map(() => ''); for (const [k, i] of Object.entries(at)) if (i >= 0 && j[k]) c[i] = k === 'match' ? `${j[k]}%` : String(j[k]); return c; };

let cache = null;
export const changedSheet = () => { cache = null; };
export async function listJobs({ fresh = false } = {}) {
  if (!fresh && cache && Date.now() - cache.at < 60_000) return cache;
  const v = await read(SHEET.lists.flatMap((l) => [l.tab, l.applied])), seen = new Set(), jobs = [], applied = new Map(), tables = {};
  SHEET.lists.forEach((l, i) => {
    const rows = v[i * 2 + 1], at = columns(rows, DONE, l.applied);
    const list = rows.slice(1).filter((r) => r.some((x) => String(x).trim())).map((r) => { const p = pick(r, at); return { key: keyOf(p.url) || null, region: l.region, ...p, cells: r.map(String) }; });
    for (const r of list) if (r.key) applied.set(r.key, r); // the latest wins
    tables[l.region] = { head: v[i * 2][0] || [], appliedHead: rows[0] || [], applied: list.map((r) => ({ key: r.key, cells: r.cells })) };
  });
  SHEET.lists.forEach((l, i) => { for (const j of toJobs(v[i * 2], l.region)) if (!applied.has(j.key) && !seen.has(j.key)) { seen.add(j.key); jobs.push(j); } });
  return (cache = { at: Date.now(), jobs, applied, tables });
}

const one = limiter(1);
const serial = (d) => Math.round((Date.parse(`${d}T00:00:00Z`) - Date.UTC(1899, 11, 30)) / 864e5);
const str = (v) => ({ userEnteredValue: { stringValue: String(v ?? '') } });
const drop = (sheetId, i) => ({ deleteDimension: { range: { sheetId, dimension: 'ROWS', startIndex: i, endIndex: i + 1 } } });
const CELL = 'userEnteredValue,userEnteredFormat,dataValidation,note';
async function look(l) {
  const meta = (await request('GET', '?fields=sheets.properties(title,sheetId,gridProperties.rowCount)')).sheets.map((x) => x.properties);
  const src = meta.find((x) => x.title === l.tab), dst = meta.find((x) => x.title === l.applied); if (!src || !dst) throw new Error(`The ${l.tab} or ${l.applied} tab is missing`);
  const [to, ap] = await read([l.tab, l.applied]);
  return { src, dst, to, ap, c: columns(to, COLS, l.tab), d: columns(ap, DONE, l.applied) };
}
const rowsOf = (v, i, key) => v.flatMap((r, n) => (n && keyOf(r[i]) === key ? [n] : [])); // zero-based row numbers
const cellsOf = async (l, n) => (await request('GET', `?ranges=${a1(l.tab, `A${n + 1}:Z${n + 1}`)}&fields=sheets.data.rowData.values(${CELL})`)).sheets[0].data[0].rowData[0].values; // one full row, formats and dropdown included
const listOf = (region) => SHEET.lists.find((l) => l.region === region) || SHEET.lists[0];

// Moves the job's row from To Apply to Applied, or just adds it to Applied when it was never listed.
// The sheet's own script only reacts to edits by hand. Adding and deleting go in ONE request: Google does both or neither.
export const markApplied = (job) => one(async () => {
  const l = listOf(job.region);
  for (let i = 0; i < 3; i++) {
    const s = await look(l), hit = rowsOf(s.to, s.c.url, job.key), there = rowsOf(s.ap, s.d.url, job.key).length > 0;
    if (there && !hit.length) { cache = null; return { already: true }; }
    const requests = []; let row = null;
    if (hit.length) row = await cellsOf(l, hit[0]);
    if (!there) {
      const h = hit.length ? pick(s.to[hit[0]], s.c) : job;
      let tail = s.ap.length; while (tail > 1 && !s.ap[tail - 1].some((x) => String(x).trim())) tail--;
      const cells = Array.from({ length: Math.max(...Object.values(s.d)) + 1 }, () => ({}));
      for (const [k, v] of [['company', h.company], ['role', h.role], ['location', h.location], ['status', STATUS], ['url', h.url]]) if (s.d[k] >= 0) cells[s.d[k]] = str(v);
      cells[s.d.date] = { userEnteredValue: { numberValue: serial(today()) }, userEnteredFormat: { numberFormat: { type: 'DATE', pattern: 'yyyy-mm-dd' } } };
      if (tail >= s.dst.gridProperties.rowCount) requests.push({ appendDimension: { sheetId: s.dst.sheetId, dimension: 'ROWS', length: 50 } });
      requests.push({ updateCells: { start: { sheetId: s.dst.sheetId, rowIndex: tail, columnIndex: 0 }, rows: [{ values: cells }], fields: 'userEnteredValue,userEnteredFormat.numberFormat' } });
    }
    for (const n of [...hit].reverse()) requests.push(drop(s.src.sheetId, n));
    const now = await look(l); // the exact rows once more, right before changing them
    if (!hit.every((n) => keyOf(now.to[n]?.[now.c.url]) === job.key) || now.ap.length !== s.ap.length) continue;
    await request('POST', ':batchUpdate', { requests }); cache = null;
    const end = await look(l), left = new Set(end.to.map((r) => keyOf(r[end.c.url]))), done = new Set(end.ap.map((r) => keyOf(r[end.d.url])));
    const lost = now.to.slice(1).filter((r) => { const k = keyOf(r[now.c.url]); return k && k !== job.key && !left.has(k) && !done.has(k); });
    if (lost.length) throw new Error(`The sheet changed during the move. Check that these are still in ${l.tab}: ${lost.map((r) => `${r[now.c.company]}, ${r[now.c.role]}`).join('; ')}`);
    if (!done.has(job.key) || left.has(job.key)) throw new Error('The row did not move to Applied as expected. Check the sheet.');
    return { row, added: !there, region: l.region };
  }
  throw new Error('The sheet kept changing, so nothing was moved. Try again in a moment.');
});
// Deletes the job's row from To Apply. Returns the full row so it can be put back; row is null when it wasn't listed.
export const removeListed = (job) => one(async () => {
  const l = listOf(job.region);
  for (let i = 0; i < 3; i++) {
    const s = await look(l), hit = rowsOf(s.to, s.c.url, job.key); if (!hit.length) return { row: null, region: l.region, added: false };
    const row = await cellsOf(l, hit[0]), now = await look(l); // the exact rows once more, right before deleting them
    if (keyOf(row[s.c.url]?.userEnteredValue?.stringValue) !== job.key || !hit.every((n) => keyOf(now.to[n]?.[now.c.url]) === job.key)) continue;
    await request('POST', ':batchUpdate', { requests: [...hit].reverse().map((n) => drop(s.src.sheetId, n)) }); cache = null;
    const end = await look(l), left = new Set([...end.to.map((r) => keyOf(r[end.c.url])), ...end.ap.map((r) => keyOf(r[end.d.url]))]);
    const lost = now.to.slice(1).filter((r) => { const k = keyOf(r[now.c.url]); return k && k !== job.key && !left.has(k); });
    if (lost.length) throw new Error(`The sheet changed while removing. Check that these are still in ${l.tab}: ${lost.map((r) => `${r[now.c.company]}, ${r[now.c.role]}`).join('; ')}`);
    return { row, region: l.region, added: false };
  }
  throw new Error('The sheet kept changing, so nothing was removed. Try again in a moment.');
});
// Puts back exactly what markApplied or removeListed changed.
export const undoApplied = (key, was) => one(async () => {
  const l = listOf(was.region);
  for (let i = 0; i < 3; i++) {
    const s = await look(l), mine = was.added ? rowsOf(s.ap, s.d.url, key).filter((n) => s.ap[n][s.d.status] === STATUS).slice(-1) : [];
    if (was.added && !mine.length) throw new Error('I can’t find the row I added to Applied, so I left the sheet as it is.');
    const requests = mine.map((n) => drop(s.dst.sheetId, n));
    if (was.row && !rowsOf(s.to, s.c.url, key).length) requests.push({ insertDimension: { range: { sheetId: s.src.sheetId, dimension: 'ROWS', startIndex: 1, endIndex: 2 }, inheritFromBefore: false } }, { updateCells: { start: { sheetId: s.src.sheetId, rowIndex: 1, columnIndex: 0 }, rows: [{ values: was.row }], fields: CELL } });
    const now = await look(l); if (!mine.every((n) => keyOf(now.ap[n]?.[now.d.url]) === key && now.ap[n][now.d.status] === STATUS)) continue;
    if (requests.length) await request('POST', ':batchUpdate', { requests }); cache = null;
    const end = await look(l); if (was.row && !rowsOf(end.to, end.c.url, key).length) throw new Error('The row did not come back to To Apply. Check the sheet.');
    return;
  }
  throw new Error('The sheet kept changing, so nothing was undone. Try again in a moment.');
});
