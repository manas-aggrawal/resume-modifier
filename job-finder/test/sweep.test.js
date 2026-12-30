import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'finder-')), here = (f) => path.resolve(import.meta.dirname, '..', f), json = (f) => JSON.parse(fs.readFileSync(f, 'utf8')); process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));
const { _readme, ...example } = json(here('rules.local.example.json'));
Object.assign(process.env, { JOB_FINDER_NO_ENV: '1', JOB_FINDER_DATA: TMP, RESUME_DB: here('../examples/resume_db.json'), CHECK_WORK_AUTH: '1', SHEET_TAB_TO_APPLY: 'Todo', SHEET_TAB_APPLIED: 'Done', JOB_FINDER_RULES: JSON.stringify({ ...example, bannedSites: ['bad.example'] }) });
const { decide, salary, years, sponsorship, match, setRequest, CMD, R } = await import('../sweep.js');
const JD = 'We build APIs and microservices in Go on AWS with PostgreSQL and Kafka. Distributed systems, Docker and Kubernetes. 3+ years of software experience. Pay: $140,000 - $180,000.', U = (n) => `https://jobs.lever.co/acme/00000000-0000-0000-0000-00000000000${n}`;
const job = (x = {}) => ({ company: 'Acme', role: 'Backend Engineer', url: U(1), location: 'New York, NY', posted: new Date().toISOString(), text: JD, ...x }), st = (x) => { const d = decide(job(x)); return d.status + (d.reason ? `:${d.reason}` : ''); };
test('rules', () => {
  assert.equal(st(), 'accept');
  for (const [x, re] of [[{ role: 'Senior Backend Engineer' }, /level/], [{ role: 'Firmware Software Engineer' }, /role type/], [{ location: 'Toronto, ON, Canada' }, /not in the US/], [{ location: 'New York, NY; London, UK' }, /outside/], [{ posted: '2020-01-01' }, /first posted/], [{ text: JD.replace('180,000', '110,000').replace('140,000', '90,000') }, /tops out/], [{ text: JD.replace('3+', '6+') }, /6\+ years/], [{ text: `${JD} We are unable to sponsor visas.` }, /sponsorship/], [{ url: 'https://bad.example/j/1' }, /banned/]]) assert.match(st(x), re, JSON.stringify(x).slice(0, 90));
  for (const x of [{ location: 'Remote' }, { role: 'Founding Engineer' }, { text: `${JD} Some firmware.` }, { posted: null }]) assert.equal(st(x), 'judge'); assert.equal(st({ role: 'Chef' }), 'ignore');
});
test('settings can be loosened', () => { const was = { ...R }; Object.assign(R, { usOnly: false, focus: null, maxYears: 8 }); assert.equal(st({ location: 'Toronto, ON, Canada' }), 'accept'); assert.equal(st({ role: 'Founding Engineer' }), 'accept'); assert.equal(st({ text: JD.replace('3+', '6+') }), 'accept'); Object.assign(R, was); });
test('parsers and match', () => {
  assert.equal(salary('$140K – $180K').hi, 180000); assert.equal(salary('$48–$75/hr').hi, 156000); assert.equal(salary('raised $50M, $500 stipend'), null); assert.deepEqual(years('We are 10 years old'), []); assert.equal(sponsorship('We offer visa sponsorship').v, 'yes'); assert.equal(sponsorship('regardless of citizenship, race').v, 'unsure');
  const m = match(JD); assert.ok(m.got.includes('PostgreSQL') && m.got.some((g) => g.startsWith('Kafka')), JSON.stringify(m));
});
function sheet(T) { // a pretend Google Sheet
  const F = { T, writes: 0 }, props = () => ({ sheets: Object.keys(T).map((title, i) => ({ properties: { title, sheetId: i + 7, gridProperties: { rowCount: 2 } } })) }), by = (id) => T[Object.keys(T)[id - 7]];
  F.request = async (method, url, body) => {
    const m = decodeURIComponent(url).match(/^\/values\/'(.+)'!A(\d+)/); if (method === 'GET') { if (!m) return props(); if (!T[m[1]]) throw new Error('no tab'); return { values: /1:Z1$/.test(decodeURIComponent(url)) ? T[m[1]].slice(0, 1) : T[m[1]] }; }
    F.writes++; if (method === 'PUT') { body.values.forEach((r, i) => { T[m[1]][m[2] - 1 + i] = r; }); return {}; }
    for (const q of body.requests) { if (q.addSheet) T[q.addSheet.properties.title] = []; if (q.deleteDimension) by(q.deleteDimension.range.sheetId).splice(q.deleteDimension.range.startIndex, 1); if (q.sortRange) { const t = by(q.sortRange.range.sheetId); t.splice(1, t.length, ...t.slice(1).sort((a, b) => b[8] - a[8])); } } return {};
  }; setRequest(F.request); return F;
}
const quiet = async (f) => { const l = console.log; console.log = () => {}; try { return await f(); } finally { console.log = l; } };
const run = (jobs, extra) => { const f = path.join(TMP, 'candidates.json'); fs.writeFileSync(f, JSON.stringify({ items: Object.fromEntries(jobs.map((j) => [`lever:${j.url.split('/').pop()}`, { key: `lever:${j.url.split('/').pop()}`, platform: 'Lever', ...j, ...decide(j), text: undefined, ...extra }])) })); };
test('setup makes missing tabs and leaves existing headings alone', async () => {
  const s = sheet({ Todo: [['Company', 'Mine']] }); await quiet(CMD.setup); assert.deepEqual(s.T.Todo, [['Company', 'Mine']]); assert.equal(s.T.Done[0][1], 'Company'); const n = s.writes; await quiet(CMD.setup); assert.equal(s.writes, n);
});
test('commit adds new jobs once, clears applied ones, and a dry run writes nothing', async () => {
  const s = sheet({}); await quiet(CMD.setup); s.T.Todo.push(['Old', 'SWE', '', '', '', '', U(8), 'No', 0.1]); s.T.Done.push(['2026-01-01', 'Old', 'SWE', '', 'Applied', U(8)], ['2026-01-01', 'Gone Co', 'Backend Engineer', '', 'Applied', 'https://careers.gone.example/1']);
  const jobs = [job(), job({ url: U(2), company: 'Beta' }), job({ url: U(3), company: 'Gone Co' })]; run(jobs); const n = s.writes; process.argv.push('--dry-run'); await quiet(CMD.commit); process.argv.pop(); assert.equal(s.writes, n);
  await quiet(CMD.commit); assert.ok(s.writes > n); assert.deepEqual(s.T.Todo.slice(1).map((r) => r[0]).sort(), ['Acme', 'Beta'], 'an applied job is matched by company and role too'); assert.equal(json(path.join(TMP, 'seen_jobs.json')).jobs.length, 2);
  run(jobs); await quiet(CMD.commit); assert.equal(s.T.Todo.length, 3);
});
test('a sheet with other headings is never written to', async () => { const s = sheet({ Todo: [['Name']], Done: [['Company', 'Role']] }); run([job()]); await assert.rejects(quiet(CMD.commit), /should be "Company"/); assert.equal(s.writes, 0); });
test('starter boards are well formed', () => { const b = json(here('boards.json')); assert.ok(b.length > 30 && b.every((x) => ['ashby', 'greenhouse', 'lever'].includes(x.site) && x.org && x.company)); });
