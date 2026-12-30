import { $, el, NS, call, toast, guard, busy, LABEL, link, party, listen, markApplied, jobBody, chatBox, putBack, niceDate, signInCard, onSignin } from './shared.js';
const store = { get: (k, d) => { try { return JSON.parse(localStorage.getItem(k)) ?? d; } catch { return d; } }, set: (k, v) => localStorage.setItem(k, JSON.stringify(v)) };
const S = { jobs: new Map(), tables: {}, removed: [], regions: ['us'], region: 'us', view: 'toApply', filter: 'all', q: '', sort: { toApply: null, applied: null }, picked: new Set(), open: null, claude: true, error: '', loading: true, goal: store.get('goal', 5) };
const chat = chatBox({ intro: (k) => k ? 'Ask for a change, or anything about this job. For example: “make the summary about backend work”.' : 'Talk to me about anything: which jobs to try first, how to word something, or a rule I should always follow.' });
$('#chat').append(chat.node);

const FILTERS = { all: ['All', () => true], todo: ['To do', (j) => j.state === 'new'], going: ['In progress', (j) => busy(j) || j.state === 'needs' || j.state === 'error'], ready: ['Ready', (j) => j.state === 'done'] };
const all = () => [...S.jobs.values()], isToday = (d) => d && new Date(d).toDateString() === new Date().toDateString(), madeToday = () => all().filter((j) => j.state === 'done' && isToday(j.doneAt)).length;
const table = () => S.tables[S.region] || { head: [], appliedHead: [], toApply: [], applied: [] }, heads = () => (S.view === 'applied' ? table().appliedHead : table().head);
const norm = (h) => String(h).toLowerCase().trim(), isLink = (h) => /link|url/.test(norm(h)), at = (re) => heads().findIndex((h) => re.test(norm(h)));
const sorting = () => S.sort[S.view] || (S.view === 'applied' ? { col: at(/date/), down: true } : { col: at(/^match/), down: true });
const num = (v) => { const m = String(v ?? '').replace(/,/g, '').match(/^[^\d-]*(-?\d+(\.\d+)?)/); return m ? +m[1] : NaN; };
const when = (v) => Date.parse(/^\d{4}-\d\d-\d\d$/.test(v) ? `${v}T12:00:00` : String(v ?? '')); // the sheet mixes 2026-12-29 and Oct 3, 2026
function visible() {
  const q = S.q.toLowerCase().trim(), { col, down } = sorting(), h = norm(heads()[col] || ''), date = /date|seen/.test(h), n = date || /match|salary/.test(h);
  const rows = table()[S.view].map((r, i) => ({ ...r, i, j: S.jobs.get(r.key) })).filter((r) => (S.view === 'applied' || (r.j && FILTERS[S.filter][1](r.j))) && (!q || r.cells.join(' ').toLowerCase().includes(q)));
  const val = (r) => (date ? when(r.cells[col]) : n ? num(r.cells[col]) : String(r.cells[col] ?? '').toLowerCase());
  return rows.sort((a, b) => { const x = val(a), y = val(b), ex = n ? isNaN(x) : !x, ey = n ? isNaN(y) : !y; if (ex || ey) return ex - ey || a.i - b.i; const c = n ? x - y : x < y ? -1 : x > y ? 1 : 0; return (down ? -c : c) || (S.view === 'applied' ? b.i - a.i : a.i - b.i); });
}

const LINES = ['Pick a job you’d be excited to tell a friend about.', 'You’ve shipped to real users. Let’s make sure they know it.', 'One good application beats ten rushed ones.', 'Your next team is somewhere in this list.', 'Small steps count. One resume is a step.'];
function head(mood) {
  const n = madeToday(), going = all().filter(busy).length, ask = all().filter((j) => j.state === 'needs').length;
  $('#cheer').textContent = going ? `Working on ${going} ${going > 1 ? 'resumes' : 'resume'}. Go do something nice, I’ve got this.` : ask ? `${ask} ${ask > 1 ? 'jobs need' : 'job needs'} a quick answer from you.` : n >= S.goal ? `${n} ready today. That’s your goal. Be proud of that!` : n ? `${n} ready today, ${S.goal - n} to go. Keep it up!` : LINES[new Date().getDate() % LINES.length];
  $('#mascot').setAttribute('class', `pip ${mood || (going ? 'busy' : '')}`);
  const r = 19, c = 2 * Math.PI * r, svg = document.createElementNS(NS, 'svg'); svg.setAttribute('viewBox', '0 0 46 46'); svg.setAttribute('aria-hidden', 'true');
  for (const k of ['', 'got']) { if (k && !n) continue; const o = document.createElementNS(NS, 'circle'); o.setAttribute('class', k); o.setAttribute('cx', 23); o.setAttribute('cy', 23); o.setAttribute('r', r); if (k) { o.setAttribute('stroke-dasharray', c); o.setAttribute('stroke-dashoffset', c * (1 - Math.min(1, n / S.goal))); } svg.append(o); }
  $('#goal').replaceChildren(svg, el('div', {}, el('span', { class: 'num' }, `${n} today`), el('select', { 'aria-label': 'Daily goal', onchange: (e) => { S.goal = +e.target.value; store.set('goal', S.goal); head(); } }, [1, 3, 5, 10, 15, 20].map((g) => el('option', { value: g, selected: g === S.goal }, `Goal: ${g}`)))));
}
function notice() {
  const n = $('#notice');
  if (S.error) return n.replaceChildren(el('b', {}, 'I can’t read your sheet'), el('p', {}, S.error), el('button', { onclick: () => load(true) }, 'Try again'));
  if (S.claude) return n.replaceChildren();
  signInCard(n, () => { S.claude = true; notice(); });
}
onSignin(() => { S.claude = false; notice(); });

function list() {
  const seg = (id, items, cur, set) => $(id).replaceChildren(...items.map(([k, t]) => el('button', { 'aria-pressed': cur === k, onclick: () => { set(k); $('#scroll').scrollTop = 0; list(); } }, t)));
  seg('#views', [['toApply', `To apply ${table().toApply.length}`], ['applied', `Applied ${table().applied.length}`]], S.view, (k) => { S.view = k; });
  $('#gone').hidden = !S.removed.length; $('#gone').textContent = `Removed ${S.removed.length}`;
  $('#regions').hidden = S.regions.length < 2; seg('#regions', S.regions.map((r) => [r, r === 'us' ? 'US' : 'Europe']), S.region, (k) => { S.region = k; });
  $('#filters').hidden = S.view === 'applied'; const mine = table().toApply.map((r) => S.jobs.get(r.key)).filter(Boolean);
  seg('#filters', Object.entries(FILTERS).map(([k, [t, f]]) => [k, `${t} ${mine.filter(f).length}`]), S.filter, (k) => { S.filter = k; });
  const H = heads(), so = sorting(), sort = (col) => { S.sort[S.view] = { col, down: so.col === col ? !so.down : /match|date|seen|salary/.test(norm(H[col])) }; list(); };
  $('#sort').replaceChildren(...H.map((h, i) => el('option', { value: i, selected: i === so.col }, `Sort: ${h}`))); $('#sort').onchange = (e) => { S.sort[S.view] = null; sort(+e.target.value); };
  $('#cols').replaceChildren(el('tr', {}, S.view === 'toApply' && el('th', { class: 'tick' }, el('span', { class: 'sr' }, 'Pick')), el('th', {}, 'Resume'), H.map((h, i) => el('th', { 'aria-sort': i === so.col ? (so.down ? 'descending' : 'ascending') : 'none' }, el('button', { onclick: () => sort(i) }, h)))));
  const v = visible(), none = S.loading ? 'Getting your jobs…' : S.q ? 'Nothing matches that search.' : S.view === 'applied' ? 'Jobs you mark as applied will show up here.' : { all: 'No jobs in the list. Press Refresh to check again.', todo: 'All done here. Press Refresh for new jobs.', going: 'Nothing in progress. Pick some jobs and press Modify.', ready: 'Your finished resumes will show up here.' }[S.filter];
  const s = $('#scroll'), top = s.scrollTop; $('#rows').replaceChildren(...(v.length ? v.map((r) => row(r, H)) : [el('tr', { class: 'nothing' }, el('td', { colSpan: H.length + 2, class: 'none' }, none))])); s.scrollTop = top; bar();
}
function cell(h, v, r) {
  const k = norm(h);
  if (isLink(h)) return el('td', { 'data-label': h }, link(v, 'Open', '') || v || '–');
  if (S.view === 'toApply' && /^applied/.test(k)) return el('td', { 'data-label': h }, el('button', { class: 'mark', onclick: guard((e) => { e.stopPropagation(); return markApplied(r.j); }) }, 'Mark applied'));
  return el('td', { 'data-label': h, class: `${/^company/.test(k) ? 'co' : /^role|title/.test(k) ? 'role' : /^status/.test(k) ? 'status' : /^location/.test(k) ? 'loc' : /date|seen|match/.test(k) ? 'short' : ''}` }, /^company/.test(k) && r.j ? el('button', { class: 'name', onclick: () => open(r.key) }, v) : el('span', { title: String(v).length > 60 ? v : undefined }, v || '–'));
}
function row(r, H) {
  const j = r.j, tr = el('tr', { class: `${S.open && S.open === r.key ? 'on' : ''} ${j ? 'can' : ''}`, onclick: (e) => { if (j && !e.target.closest('a,button,input,label')) open(r.key); } });
  if (S.view === 'toApply') tr.append(el('td', { class: 'tick' }, !busy(j) && el('label', {}, el('input', { type: 'checkbox', checked: S.picked.has(r.key), 'aria-label': `Pick ${j.company}, ${j.role}`, onchange: (e) => { S.picked[e.target.checked ? 'add' : 'delete'](r.key); bar(); } }))));
  tr.append(el('td', { class: 'st' }, j && j.state !== 'new' ? el('span', { class: `pill ${j.state}` }, LABEL[j.state]) : r.extra ? el('span', { class: 'pill' }, 'Added by you') : el('span', { class: 'dim' }, '–')), ...H.map((h, i) => cell(h, r.cells[i] ?? '', r)));
  return tr;
}
function bar() {
  const n = S.picked.size; $('#bar').hidden = S.view === 'applied';
  $('#bar').replaceChildren(el('span', {}, n ? `${n} picked` : 'Tick the jobs you like'), ...(n ? [el('button', { onclick: () => { S.picked.clear(); list(); } }, 'Clear')] : []), el('button', { class: 'main', disabled: !n, onclick: guard(() => modify([...S.picked])) }, n > 1 ? `Modify ${n} resumes` : 'Modify resume'));
}
async function modify(keys) { const r = await call('modify', { keys }); S.picked.clear(); if (keys.length > 1) S.filter = 'going'; toast(r.queued > 1 ? `${r.queued} resumes on the way` : 'On it!'); list(); }
function open(key) { S.open = key; document.body.classList.toggle('viewing', key !== null); list(); detail(); $('#detail').scrollTop = 0; $('#chat').hidden = key === GONE; if (key !== null) { if (key !== GONE) chat.open(key); $('#detail').focus({ preventScroll: true }); } }

const GONE = '#removed';
async function detail() {
  const d = $('#body'); if (S.open === null) return;
  const close = el('button', { class: 'back', onclick: () => open(null) }, 'Close');
  if (S.open === '') { // the general chat
    const box = el('div'); d.replaceChildren(el('div', { class: 'headrow' }, el('h2', {}, 'Chat'), close), box);
    const draw = (rules) => box.replaceChildren(el('details', { class: 'box', open: false }, el('summary', {}, `Things I remember (${rules.length})`), rules.length ? el('ul', { class: 'why' }, rules.map((r) => el('li', { class: 'headrow' }, r.text, el('button', { onclick: guard(async () => draw((await call('rules/remove', { id: r.id })).rules)) }, 'Forget')))) : el('p', {}, 'Nothing yet. Tell me a rule like “never mention X” and press Save. New facts go to your career database instead.')));
    try { draw((await call('rules')).rules); } catch (e) { toast(e.message); } return;
  }
  if (S.open === GONE) {
    if (!S.removed.length) return open(null);
    return d.replaceChildren(el('div', { class: 'headrow' }, el('h2', {}, 'Removed jobs'), close), el('ul', { class: 'why gone' }, S.removed.map((r) => el('li', { class: 'headrow' }, el('div', {}, el('b', {}, r.company), el('small', {}, r.role), el('small', {}, `Removed ${niceDate(r.at)}`)), el('div', { class: 'pair' }, link(r.url, 'Open posting', ''), el('button', { onclick: guard(() => putBack(r)) }, 'Put back'))))));
  }
  const j = S.jobs.get(S.open); if (!j) return open(null);
  const facts = [j.location, j.salary, j.match && `${j.match}% match`, j.sponsorship === 'yes' && 'Sponsors visas', j.fit].filter(Boolean).map((t) => el('span', { class: `pill ${t === 'Sponsors visas' ? 'done' : ''}` }, t));
  d.replaceChildren(el('div', { class: 'top' }, el('div', { class: 'headrow' }, el('p', { class: 'co' }, j.company), close), el('h2', {}, j.role), el('div', { class: 'facts' }, facts)), ...jobBody(j, { generate: () => modify([j.key]) }), el('h3', { class: 'chath' }, 'Chat about this job'));
}

async function load(fresh) {
  try { const r = await call(`jobs${fresh === true ? '?fresh=1' : ''}`); S.jobs = new Map(r.jobs.map((j) => [j.key, j])); S.tables = r.tables; S.removed = r.removed; S.regions = r.regions; if (!r.regions.includes(S.region)) S.region = r.regions[0]; S.error = ''; if (fresh === true) toast('Up to date'); for (const k of S.picked) if (!table().toApply.some((x) => x.key === k)) S.picked.delete(k); } catch (e) { S.error = e.message; }
  S.loading = false; notice(); head(); list(); if (S.open) detail();
}
$('#refresh').onclick = guard(() => load(true)); $('#search').oninput = (e) => { S.q = e.target.value; list(); }; $('#gone').onclick = () => open(S.open === GONE ? null : GONE); $('#talk').onclick = () => open(S.open === '' ? null : '');
addEventListener('keydown', (e) => { if (e.key === 'Escape' && S.open !== null && !/TEXTAREA|INPUT/.test(document.activeElement?.tagName)) open(null); });
// the extension's "Open in app" links here
function goTo() { const k = decodeURIComponent(location.hash.match(/^#job=(.+)$/)?.[1] || ''); if (!k || !S.jobs.has(k)) return; history.replaceState(null, '', '/'); S.view = S.jobs.get(k).applied ? 'applied' : 'toApply'; S.filter = 'all'; open(k); }
addEventListener('hashchange', goTo);
head(); list(); load().then(goTo); call('claude').then((r) => { S.claude = r.signedIn; notice(); }).catch(() => {});
listen({ back: load, sheet: () => load(), chat: chat.show, job(n) {
  const was = S.jobs.get(n.key), j = { ...was, ...n }; if (n.state === 'new') j.needs = null; S.jobs.set(n.key, j);
  const fin = n.state === 'done' && was && busy(was) && was.doneAt !== n.doneAt; head(fin ? 'yay' : ''); if (fin) { party(); toast(`${j.company} is ready`); }
  if (was?.state !== n.state) list();
  if (S.open === n.key && !($('#body').contains(document.activeElement) && /TEXTAREA/.test(document.activeElement.tagName) && was?.state === n.state)) detail();
} });
