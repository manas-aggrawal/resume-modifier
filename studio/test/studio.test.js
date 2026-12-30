import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { REPO, TMP } from './fixture.js'; // a made-up project built from examples/: your own files are never read or written
const { toJobs, setRequest, listJobs, markApplied, undoApplied, removeListed, STATUS } = await import('../src/sheet.js');
const { eligibility, fromHtml, safeFetch, htmlText, pageJob } = await import('../src/jd.js');
const { tidy, summary, library, hold, letGo, goBack, fileDir, answerLines, make, syncWork, checks } = await import('../src/resume.js');
const { savePdf } = await import('../src/save.js');
const { addRule, removeRule, rules, addFact, factProblem } = await import('../src/remember.js');
const { EXTENSION, WORK, SHEET, today, googleKey } = await import('../src/config.js');
const { server } = await import('../src/server.js');
const { setRunner } = await import('../src/claude.js');
const { fakeSheet } = await import('./fake-sheet.js');

const HEAD = ['Company', 'Role', 'Location', 'Salary', 'Sponsorship', 'First seen', 'Apply link', 'Applied', 'Match'];
test('sheet rows become jobs; applied and broken rows are left out', () => {
  const j = toJobs([HEAD, ['A', 'SWE', 'NYC', 'Not listed', 'Unsure', '2026-12-01', 'https://jobs.lever.co/a/11111111-1111-1111-1111-111111111111?utm_source=x', 'No', '90%'], ['B', 'SWE', '', '', '', '', 'https://b.co/1', 'Yes', '80%'], ['C', 'SWE', '', '', '', '', 'javascript:alert(1)', 'No', ''], ['D', 'SWE', '', '', '', '', 'https://d.co/1', 'No', 0.85]], 'us');
  assert.deepEqual(j.map((x) => [x.company, x.match, x.salary]), [['A', 90, ''], ['D', 85, '']]);
  assert.throws(() => toJobs([['Foo']], 'us'), /columns/);
});
test('postings you cannot be hired for are caught, ordinary ones are not', () => {
  for (const s of ['Must be a U.S. citizen or permanent resident.', 'We are unable to provide visa sponsorship for this role.', 'Sponsorship is not available.', 'Ability to obtain a security clearance.', 'U.S. citizenship is required.']) assert.ok(eligibility(`About us.\n${s}\nPerks.`), s);
  for (const s of ['We do sponsor and take over sponsorship of employment visas for this role.', 'We consider all applicants without regard to race, citizenship or national origin.', 'You are authorized to work in the United States.', 'Runs in more than 20 AWS regions including GovCloud.', 'No events to sponsor, just code.'.slice(0, 9)]) assert.equal(eligibility(s), '', s);
});
const AH = ['Date applied', 'Company', 'Role', 'Location', 'Status', 'Link'], U = (n) => `https://job-boards.greenhouse.io/x/jobs/${n}`;
const book = () => fakeSheet({ 'To Apply': [HEAD, ['A', 'SWE', 'NYC', '', '', '2026-12-01', U(1), 'No', '90%'], ['B', 'SDE', 'SF', '', '', '2026-12-02', U(2), 'No', '80%'], ['C', 'SDE', 'SF', '', '', '', U(3), 'No', '70%']], Applied: [AH, ['2026-12-01', 'Z', 'SWE', '', 'Submitted', 'by email']], Extra: [['x']] });
test('mark applied moves the row, twice is harmless, undo puts it back exactly', async () => {
  const f = book(); setRequest(f.request); f.rows('To Apply')[2][7].dataValidation = { strict: true };
  const job = { key: 'greenhouse:2', region: 'us', company: 'B', role: 'SDE', location: 'SF', url: U(2) }, was = await markApplied(job);
  assert.deepEqual(f.text('To Apply').map((r) => r[0]), ['Company', 'A', 'C']); assert.deepEqual(f.text('Applied')[2], [today(), 'B', 'SDE', 'SF', STATUS, U(2)]);
  assert.equal((await listJobs({ fresh: true })).applied.get('greenhouse:2').company, 'B');
  const n = f.posts; assert.deepEqual(await markApplied(job), { already: true }); assert.equal(f.posts, n);
  await undoApplied(job.key, was); assert.equal(f.text('Applied').length, 2); assert.deepEqual(f.text('To Apply')[1], ['B', 'SDE', 'SF', '', '', '2026-12-02', U(2), 'No', '80%']); assert.ok(f.rows('To Apply')[1][7].dataValidation.strict);
});
test('a job that was never listed is added to Applied, and undo removes only that', async () => {
  const f = book(); setRequest(f.request); const job = { key: 'greenhouse:9', region: 'us', company: 'N', role: 'SWE', location: '', url: U(9) }, was = await markApplied(job);
  assert.equal(f.text('To Apply').length, 4); assert.equal(f.text('Applied')[2][1], 'N'); await undoApplied(job.key, was); assert.equal(f.text('Applied').length, 2); assert.equal(f.text('To Apply').length, 4);
});
test('a re-sort in the middle of a move never touches the wrong row', async () => {
  const f = book(); setRequest(f.request); let n = 0; f.before = () => { if (++n === 2) f.rows('To Apply').splice(1, 3, ...f.rows('To Apply').slice(1).reverse()); };
  await markApplied({ key: 'greenhouse:1', region: 'us', company: 'A', role: 'SWE', url: U(1) }); assert.deepEqual(f.text('To Apply').map((r) => r[0]), ['Company', 'C', 'B']); assert.equal(f.text('Applied')[2][1], 'A');
});
test('remove takes out only that row, survives a re-sort, and comes back exactly', async () => {
  const f = book(); setRequest(f.request); f.rows('To Apply')[2][7].dataValidation = { strict: true }; const b = f.text('To Apply')[2]; let n = 0; f.before = () => { if (++n === 2) f.rows('To Apply').splice(1, 3, ...f.rows('To Apply').slice(1).reverse(), ...[]); };
  const was = await removeListed({ key: 'greenhouse:1', region: 'us' }); assert.deepEqual(f.text('To Apply').map((r) => r[0]), ['Company', 'C', 'B']); f.before = null; await undoApplied('greenhouse:1', was); assert.equal(f.text('To Apply')[1][0], 'A');
  const two = await removeListed({ key: 'greenhouse:2', region: 'us' }); await undoApplied('greenhouse:2', two); assert.deepEqual(f.text('To Apply')[1], b); assert.ok(f.rows('To Apply')[1][7].dataValidation.strict); assert.equal(f.text('Applied').length, 2);
  const p = f.posts; assert.equal((await removeListed({ key: 'greenhouse:99', region: 'us' })).row, null); assert.equal(f.posts, p);
});
test('both tabs come with every column, and rows without a link are still shown; Europe is off by default', async () => {
  setRequest(book().request); const s = await listJobs({ fresh: true }); assert.deepEqual(s.tables.us.appliedHead, AH); assert.equal(s.tables.us.applied[0].key, null); assert.equal(s.tables.us.applied[0].cells[5], 'by email'); assert.equal(s.jobs[0].cells.length, 9); assert.deepEqual(SHEET.lists.map((l) => l.region), ['us']);
  const { execFileSync } = await import('node:child_process'); assert.equal(execFileSync(process.execPath, ['-e', `import('${path.resolve(import.meta.dirname, '../src/config.js')}').then((c) => console.log(c.SHEET.lists.length))`], { env: { ...process.env, SHOW_EUROPE: '1' } }).toString().trim(), '2');
});
test('a failed or stopped redo keeps the finished resume; the earlier version can come back', () => {
  const j = { key: 'k:1', slug: 's', state: 'done', message: 'one', fileName: 'a.pdf' }, d = fileDir(j.key), pdf = path.join(d, 'resume.pdf'), js = path.join(WORK, 'tailored/s.json'); for (const p of [d, path.dirname(js), path.join(WORK, 'jobs/s')]) fs.mkdirSync(p, { recursive: true });
  fs.writeFileSync(pdf, 'one'); fs.writeFileSync(js, '1'); hold(j); fs.writeFileSync(js, '2'); j.message = 'half'; j.state = 'error'; letGo(j);
  assert.deepEqual([fs.readFileSync(pdf, 'utf8'), fs.readFileSync(js, 'utf8'), j.message, j.state, j.held], ['one', '1', 'one', 'done', false]);
  hold(j); fs.renameSync(path.join(d, 'held'), path.join(d, 'previous')); j.held = false; fs.writeFileSync(pdf, 'two'); fs.writeFileSync(js, '2'); j.message = 'two';
  goBack(j); assert.deepEqual([fs.readFileSync(pdf, 'utf8'), fs.readFileSync(js, 'utf8'), j.message], ['one', '1', 'one']); goBack(j); assert.deepEqual([fs.readFileSync(pdf, 'utf8'), j.message], ['two', 'two']);
});
const waiting = (lines, bullets) => { const j = { key: 'greenhouse:77', slug: 'lines', company: 'X', role: 'SWE', url: U(77), jd: 'x', state: 'needs', resumeReady: true, needs: { kind: 'lines', lines } }, f = path.join(WORK, 'tailored/lines.json'); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, JSON.stringify({ summary: 'S', experience: [{ org: 'H', bullets }], projects: [], education: [] })); return { j, f }; };
test('flagged lines: keep, edit and change do what they say, and only for lines that were shown', () => {
  const { j, f } = waiting([{ text: 'one', note: 'n' }, { text: 'two', note: 'n' }, { text: 'three', note: 'n' }, { text: '', note: 'page too long' }], ['one', 'two', 'three', 'four']);
  answerLines(j, [{ i: 0, text: 'one', choice: 'keep' }, { i: 1, text: 'two', choice: 'edit', value: ' my \n two ' }, { i: 2, text: 'three', choice: 'change', value: 'simpler' }, { i: 3, text: '', choice: 'change', value: 'drop four' }]);
  assert.deepEqual(JSON.parse(fs.readFileSync(f)).experience[0].bullets, ['one', 'my two', 'three', 'four']); assert.deepEqual([j.locked, j.mine], [['one', 'my two'], ['my two']]); assert.match(j.fix.request, /"three"\nHow: simpler[\s\S]*page too long\nWhat to do: drop four/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(WORK, 'jobs/lines/reviews/user_accepted.json'))).items.map((x) => x.text), ['one', 'my two']);
  for (const bad of [[{ i: 0, text: 'four', choice: 'edit', value: 'x' }], [{ i: 9, text: 'one', choice: 'keep' }], [{ i: 3, text: '', choice: 'keep' }], [{ i: 0, text: 'one', choice: 'edit', value: ' ' }]]) assert.throws(() => answerLines(j, bad));
  assert.throws(() => answerLines({ ...j, needs: { kind: 'lines', lines: [{ text: 'one', note: 'n', failed: true }] } }, [{ i: 0, text: 'one', choice: 'keep' }]), /check/);
});
// a real finished chat resume in the work folder, so the real checker judges it
const real = () => { syncWork(); const l = [...library().entries()].filter(([, x]) => x.message).at(-1), slug = l[1].slug, src = JSON.parse(fs.readFileSync(path.join(REPO, 'jobs', slug, 'state.json'))); fs.cpSync(path.join(REPO, 'jobs', slug), path.join(WORK, 'jobs', slug), { recursive: true }); const f = path.join(WORK, 'tailored', `${slug}.json`); fs.copyFileSync(path.join(REPO, src.resume.json), f); const r = JSON.parse(fs.readFileSync(f)); return { f, r, line: r.experience[0].bullets[0], j: { key: l[0], slug, company: l[1].company, role: l[1].role, url: l[1].url, jd: 'x'.repeat(400), eligibleOk: true, resumeReady: true, state: 'needs' } }; };
test('an edit with a made-up number comes back with your words and the reason, never reworded', async () => {
  const { j, line } = real(); let asked = 0; setRunner(async () => { asked++; throw new Error('must not ask'); }); j.needs = { kind: 'lines', lines: [{ text: line, note: 'n' }] }; const mine = `${line} for 98765 people`;
  answerLines(j, [{ i: 0, text: line, choice: 'edit', value: mine }]); const e = await make(j, () => {}).catch((x) => x); setRunner(null);
  assert.equal(e.needs?.lines[0].text, mine); assert.match(e.needs.lines[0].note, /98765/); assert.equal(e.needs.lines[0].failed, true); assert.equal(asked, 0);
});
test('a change request reaches the writer with and without a redo, and kept lines must survive', async () => {
  for (const redo of [null, { what: 'resume', request: 'old', written: true }]) {
    const { j, r, line } = real(), other = r.experience[0].bullets[1], seen = []; j.redo = redo; j.needs = { kind: 'lines', lines: [{ text: line, note: 'n' }, { text: other, note: 'n' }] };
    setRunner(async ({ name, input }) => { seen.push({ name, input }); if (seen.length > 1) throw new Error('enough'); return { structured_output: { ...r, experience: r.experience.map((x, i) => (i ? x : { ...x, bullets: x.bullets.slice(1) })) } }; });
    answerLines(j, [{ i: 0, text: line, choice: 'keep' }, { i: 1, text: other, choice: 'change', value: 'simpler please' }]); await make(j, () => {}).catch(() => {}); setRunner(null);
    assert.equal(seen[0].name, 'resume'); assert.match(seen[0].input.request, /simpler please/); assert.deepEqual(seen[0].input.keep_lines, [line]); assert.equal(seen.length, 2, 'dropping a kept line is sent back');
  }
});
test('Save resume never replaces a file it did not write', () => {
  const dir = path.join(TMP, 'rw/tailored'), pdf = path.join(TMP, 'x.pdf'), rd = (n) => fs.readFileSync(path.join(dir, n), 'utf8'); fs.writeFileSync(path.join(dir, 'R.pdf'), 'from chat'); fs.writeFileSync(pdf, 'v1');
  assert.equal(savePdf('a', pdf, 'R.pdf').name, 'R v2.pdf'); fs.writeFileSync(pdf, 'v2'); assert.equal(savePdf('a', pdf, 'R.pdf').name, 'R v2.pdf'); assert.deepEqual([rd('R.pdf'), rd('R v2.pdf')], ['from chat', 'v2']);
  assert.equal(savePdf('b', path.join(TMP, 'rw/resume_db.json'), 'R.pdf').name, 'R v3.pdf'); fs.writeFileSync(path.join(dir, 'R v2.pdf'), 'edited by hand'); assert.equal(savePdf('a', pdf, 'R.pdf').name, 'R v4.pdf'); assert.equal(rd('R v2.pdf'), 'edited by hand');
});
test('facts and rules are saved with a backup, and only where allowed', () => {
  const f = path.join(TMP, 'rw/resume_db.json'), was = fs.readFileSync(f, 'utf8'); addFact({ type: 'skill', skill: 'Kafka (Test)', text: 'said so' });
  addFact({ type: 'achievement', entry_id: 'exp_northwind', text: 't', achievement: { bullet: 'Built a test', tech: ['Kafka'] } }); const d = JSON.parse(fs.readFileSync(f, 'utf8')), a = d.experience.find((e) => e.id === 'exp_northwind').achievements.at(-1);
  assert.ok(d.skills.user_confirmed.skills.includes('Kafka (Test)')); assert.equal(a.bullet, 'Built a test'); assert.match(a.source, /Resume Studio/); assert.equal(d.meta.last_updated, today());
  const b = path.join(process.env.DATA, 'backups'); assert.ok(fs.readdirSync(b).some((x) => fs.readFileSync(path.join(b, x), 'utf8') === was));
  assert.match(factProblem({ type: 'achievement', entry_id: 'exp_old_job', achievement: { bullet: 'x' } }), /excluded/); assert.throws(() => addFact({ type: 'achievement', entry_id: 'nope', achievement: { bullet: 'x' } }), /existing/);
  addRule('Never say X'); addRule('Never say X'); assert.equal(rules().length, 1); removeRule(rules()[0].id); assert.equal(rules().length, 0);
});
test('company and role are guessed from a page', () => {
  const g = (title, url = 'https://careers.acme.com/1', x = {}) => Object.values(pageJob({ title, url, ...x }));
  assert.deepEqual(g('Job Application for Backend Engineer at Starburst'), ['Starburst', 'Backend Engineer']); assert.deepEqual(g('Software Engineer @ Acme'), ['Acme', 'Software Engineer']); assert.deepEqual(g('Software Engineer - Acme | Careers'), ['Acme', 'Software Engineer']); assert.deepEqual(g('Careers', 'https://jobs.lever.co/acme-labs/11111111-1111-1111-1111-111111111111', { h1: 'SWE' }), ['Acme Labs', 'SWE']); assert.deepEqual(g('x', undefined, { company: 'Q', role: 'R' }), ['Q', 'R']);
});
test('file names and roles are tidied', () => { assert.equal(tidy('SDE II, Nexus / Planner (Job ID 10637371)'), 'SDE II, Nexus, Planner'); assert.equal(tidy('../../etc'), 'etc'); });
test('fit counts must-haves and gaps are never shown', () => {
  const s = summary([{ jd: 'a', priority: 'must', status: 'evidence', use: 'x' }, { jd: 'b', priority: 'must', status: 'gap', use: '' }]);
  assert.equal(s.fit, 'A stretch, worth a shot'); assert.deepEqual(s.highlights, [{ asks: 'a', shows: 'x' }]);
});
test('pages: structured postings are read, closed ones noticed, junk refused', () => {
  const d = 'You will build services. '.repeat(30);
  assert.ok(fromHtml(`<script type="application/ld+json">${JSON.stringify({ '@type': 'JobPosting', title: 'SWE', description: d })}</script>`).jd.length > 400);
  assert.deepEqual(fromHtml('<p>This position has been filled.</p>'), { closed: true }); assert.equal(fromHtml('<p>hello</p>'), null); assert.equal(htmlText('<b>a</b>&amp;b'), 'a &b');
});
test('every page script parses', async () => {
  const { execFileSync } = await import('node:child_process'), S = path.resolve(import.meta.dirname, '..');
  for (const f of ['ui/app.js', 'ui/panel.js', 'ui/shared.js', 'extension/background.js', 'extension/panel.js']) execFileSync(process.execPath, ['--input-type=module', '--check'], { input: fs.readFileSync(path.join(S, f)), stdio: ['pipe', 'ignore', 'pipe'] });
  assert.ok(EXTENSION.endsWith(fs.readFileSync(path.join(S, 'ui/panel.js'), 'utf8').match(/chrome-extension:\/\/([a-p]{32})/)[1]));
});
test('links into this Mac or the home network are refused', async () => { for (const u of ['http://127.0.0.1:4848/', 'http://localhost/', 'http://192.168.1.1/', 'http://[::1]/', 'file:///etc/passwd']) await assert.rejects(safeFetch(u), u); });
test('finished chat resumes are found', () => assert.deepEqual([...library().values()].map((x) => [x.company, x.fileName]), [['Acme', 'Alex Example Resume - Acme Backend Engineer.pdf']]));
test('other websites cannot use the server', async () => {
  const http = await import('node:http'); await new Promise((r) => server.listen(4999, '127.0.0.1', r));
  const go = (method, p, headers, b) => new Promise((r) => { const q = http.request({ port: 4999, host: '127.0.0.1', method, path: p, headers }, (x) => { x.resume(); r(x.statusCode); }); q.end(b); });
  const J = { 'content-type': 'application/json' };
  assert.equal(await go('GET', '/', {}), 200); assert.equal(await go('GET', '/', { host: 'evil.com' }), 403);
  assert.equal(await go('POST', '/api/cancel', { ...J, origin: 'https://evil.com' }, '{}'), 403); assert.equal(await go('POST', '/api/cancel', { 'content-type': 'text/plain' }, '{}'), 403);
  assert.equal(await go('POST', '/api/answer', J, '{"key":"nope"}'), 400); assert.equal(await go('GET', '/file/resume.pdf?key=../../x', {}), 404); assert.equal(await go('GET', '/../src/server.js', {}), 404);
  const head = (p) => fetch(`http://127.0.0.1:4999${p}`).then((r) => r.headers.get('content-security-policy')); assert.match(await head('/'), /frame-ancestors 'none'/); assert.ok((await head('/panel')).endsWith(`frame-ancestors ${EXTENSION}`));
  assert.equal(await go('POST', '/api/applied', { ...J, origin: 'https://evil.com' }, '{}'), 403); assert.equal(await go('POST', '/api/applied', J, '{"key":"nope"}'), 400);
  const post = (p, b) => fetch(`http://127.0.0.1:4999/api/${p}`, { method: 'POST', headers: J, body: JSON.stringify(b) }).then((r) => r.json()), sheet = book(); setRequest(sheet.request);
  assert.equal((await post('find', { url: `${U(1)}?gh_src=q`, title: '' })).sure, true); assert.equal((await post('find', { url: 'https://careers.a.com/9', title: 'SWE at A' })).sure, false); assert.equal((await post('find', { url: 'https://careers.a.com/9', title: 'Home' })).job, undefined);
  await post('link', { url: 'https://careers.a.com/9', key: 'greenhouse:1' }); assert.equal((await post('find', { url: 'https://careers.a.com/9' })).job.key, 'greenhouse:1');
  const added = await post('add', { url: 'https://new.co/job/5', company: 'New', role: 'SWE', text: '' }); assert.equal(added.state, 'new'); const t = await fetch('http://127.0.0.1:4999/api/jobs').then((r) => r.json()); assert.ok(t.tables.us.toApply.some((r) => r.extra && r.cells[0] === 'New'));
  await post('applied', { key: added.key }); assert.equal(sheet.text('Applied').at(-1)[1], 'New'); assert.equal((await post('find', { url: 'https://new.co/job/5' })).job.canUndo, true);
  const list = () => fetch('http://127.0.0.1:4999/api/jobs').then((r) => r.json()), names = () => sheet.text('To Apply').map((r) => r[0]);
  assert.match((await post('remove', { key: 'greenhouse:1', x: 1 }).then(async (r) => { assert.equal(r.listed, true); return post('find', { url: U(1) }); })).removed.company, /A/); assert.deepEqual(names(), ['Company', 'B', 'C']); let l = await list(); assert.deepEqual(l.removed.map((r) => r.company), ['A']); assert.ok(!l.jobs.some((j) => j.key === 'greenhouse:1'));
  await post('remove/undo', { key: 'greenhouse:1' }); l = await list(); assert.equal(l.removed.length, 0); assert.ok(l.jobs.some((j) => j.key === 'greenhouse:1' && j.listed));
  assert.match((await post('remove', { key: added.key })).error, /already applied/);
  const own = await post('add', { url: 'https://new.co/job/6', company: 'Own', role: 'SWE' }), posts = sheet.posts; await post('remove', { key: own.key }); assert.equal(sheet.posts, posts); assert.ok(!(await list()).jobs.some((j) => j.key === own.key)); await post('remove/undo', { key: own.key }); assert.ok((await list()).jobs.some((j) => j.key === own.key));
  setRequest(async (m, ...a) => { if (m === 'POST') throw new Error('Google is down'); return sheet.request(m, ...a); }); assert.match((await post('remove', { key: 'greenhouse:2' })).error, /down/); l = await list(); assert.ok(l.jobs.some((j) => j.key === 'greenhouse:2')); assert.equal(l.removed.length, 0);
  server.close(); server.closeAllConnections();
});

test('settings come from the environment, and the key is not passed on to other programs', async () => {
  const { execFileSync } = await import('node:child_process'), cfg = path.resolve(import.meta.dirname, '../src/config.js');
  const run = (env) => JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', `const c = await import('${cfg}'); let key; try { key = c.googleKey(); } catch (e) { key = e.message; } console.log(JSON.stringify({ sheet: c.SHEET, key, left: process.env.GOOGLE_PRIVATE_KEY || '', port: c.PORT, save: c.SAVE_DIR, auth: c.WORK_AUTH, model: c.MODEL }))`], { env: { PATH: process.env.PATH, DATA: path.join(TMP, 'none'), ...env } }).toString());
  const a = run({ GOOGLE_SHEET_ID: 'abc', SHEET_TAB_TO_APPLY: 'Todo', GOOGLE_CLIENT_EMAIL: 'a@b.c', GOOGLE_PRIVATE_KEY: 'one\\ntwo', PORT: '5000', SAVE_DIR: '/x', CHECK_WORK_AUTH: '0', CLAUDE_MODEL: 'm' });
  assert.deepEqual(a, { sheet: { id: 'abc', lists: [{ region: 'us', tab: 'Todo', applied: 'Applied' }] }, key: { client_email: 'a@b.c', private_key: 'one\ntwo' }, left: '', port: 5000, save: '/x', auth: false, model: 'm' });
  const b = run({}); assert.match(b.key, /studio\/\.env/); assert.equal(b.auth, true); assert.equal(b.sheet.id, '');
});
test('personal check settings win over the shared ones, and leave with their file', () => {
  const f = path.join(REPO, 'tools/apply.config.local.json'); fs.writeFileSync(f, JSON.stringify({ banned_terms: ['zebra'] })); syncWork();
  assert.deepEqual(checks(WORK).banned_terms, ['zebra']); assert.ok(checks(WORK).generic_terms.length); fs.rmSync(f); syncWork(); assert.deepEqual(checks(WORK).banned_terms, []);
});
