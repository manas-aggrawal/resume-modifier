// The page inside the Chrome extension's side panel. The extension only says which tab is open and,
// when a button here asks for it, what that page says.
import { $, el, pip, call, toast, guard, busy, party, listen, putBack, jobBody, chatBox, signInCard, onSignin } from './shared.js';
const EXT = 'chrome-extension://foajfdnajijmghobjoedojbicolhhagj';
const P = { tab: null, removed: null, from: null, page: null, job: null, sure: false, why: '', form: null, refused: new Set(), turn: 0 };
const chat = chatBox({ intro: () => 'Ask for a change, or anything about this job.' }); $('#chat').append(chat.node);

const asks = new Map(); let n = 0;
const tellShell = (m) => parent.postMessage(m, EXT);
const readPage = (tab = P.tab) => new Promise((res, rej) => { const id = ++n; asks.set(id, { res, rej }); tellShell({ type: 'read', id, tab: tab.tab }); setTimeout(() => { if (asks.delete(id)) rej(new Error('The page didn’t answer. Reload it and try again.')); }, 12000); });
addEventListener('message', (e) => {
  if (e.origin !== EXT || e.source !== parent) return;
  if (e.data.type === 'page') { P.tab = e.data; P.form = null; look(); }
  if (e.data.type === 'read') { const a = asks.get(e.data.id); asks.delete(e.data.id); if (e.data.error) a?.rej(new Error(e.data.error)); else a?.res(e.data.data); }
});

async function look(more) {
  const turn = ++P.turn, t = P.tab; if (!/^https?:/.test(t.url || '')) { Object.assign(P, { page: null, job: null, removed: null }); return draw(); }
  try {
    const r = await call('find', { url: t.url, title: t.title, from: t.from, ...more }); if (turn !== P.turn) return;
    const no = r.job && !r.sure && P.refused.has(`${r.page.key}>${r.job.key}`);
    Object.assign(P, { from: t, removed: r.removed || null, page: r.page, job: no ? null : r.job || null, sure: !!r.sure && !no, why: r.why || '' }); if (more && !P.job) P.form = { ...r.page, text: more.text }; if (P.sure) tellShell({ type: 'job', tab: t.tab, key: P.job.key });
  } catch (e) { if (turn === P.turn) toast(e.message); } draw();
}
const title = (j) => el('div', { class: 'top' }, el('p', { class: 'co' }, j.company), el('h2', {}, j.role), el('div', { class: 'facts' }, [j.location, j.salary, j.match && `${j.match}% match`, j.sponsorship === 'yes' && 'Sponsors visas'].filter(Boolean).map((t) => el('span', { class: 'pill' }, t)), !j.listed && !j.applied && el('span', { class: 'pill' }, 'Not in your sheet')));
const plain = (u) => String(u || '').split('#')[0];
async function generate() { // the job is fixed at the click, even if you move to another page right away
  const { key } = P.job, from = P.from; let text = ''; toast('Starting…');
  try { const r = await readPage(from); if (plain(r.url) === plain(from.url)) text = r.text; } catch { /* the job site itself is tried first anyway */ }
  await call('modify', { keys: [key], text }); toast('On it! You can leave this page.');
}
// News about jobs that aren't the one on screen.
const news = new Map(), last = new Map();
function tell(x) {
  const was = last.get(x.key); last.set(x.key, x.state); const fresh = was ? busy({ state: was }) : x.state === 'done' && Date.now() - Date.parse(x.doneAt) < 15000;
  const say = { done: 'resume ready', needs: 'needs a quick answer', error: 'didn’t work this time' }[x.state]; news.delete(x.key);
  if (say && fresh && !(P.sure && P.job?.key === x.key)) news.set(x.key, { text: `${x.company}: ${say}`, state: x.state }); drawNews();
}
function drawNews() { if (P.sure && P.job) news.delete(P.job.key); $('#news').replaceChildren(...[...news].map(([k, n]) => el('div', { class: `news ${n.state}` }, el('b', {}, n.text), el('a', { href: `/#job=${encodeURIComponent(k)}`, target: '_blank', onclick: () => { news.delete(k); setTimeout(drawNews); } }, 'Open in app'), el('button', { class: 'x', 'aria-label': 'Close', onclick: () => { news.delete(k); drawNews(); } }, '×')))); }
function draw() {
  drawNews();
  const d = $('#body'), j = P.job, ready = !!(j && P.sure); $('#ask').hidden = $('#chat').hidden = !ready; $('#mascot').setAttribute('class', `pip ${j && busy(j) ? 'busy' : ''}`);
  if (ready) { d.replaceChildren(title(j), ...jobBody(j, { small: true, generate })); chat.open(j.key); return; }
  if (j) return d.replaceChildren(el('div', { class: 'box' }, el('h3', {}, 'Is this the job?'), el('p', { class: 'co' }, j.company), el('p', {}, j.role), el('small', {}, P.why), el('div', { class: 'acts' },
    el('button', { class: 'main', onclick: guard(async () => { const t = P.from, r = await call('link', { url: t.url, key: j.key }); if (P.from !== t) return; P.job = r; P.sure = true; tellShell({ type: 'job', tab: P.from.tab, key: j.key }); draw(); }) }, 'Yes, this one'),
    el('button', { onclick: guard(() => { P.refused.add(`${P.page.key}>${j.key}`); P.tab.from = null; tellShell({ type: 'job', tab: P.from.tab, key: null }); return look(); }) }, 'No'))));
  if (P.removed) return d.replaceChildren(el('div', { class: 'box' }, el('h3', {}, 'You removed this job'), el('p', { class: 'co' }, P.removed.company), el('p', {}, P.removed.role), el('div', { class: 'acts' }, el('button', { class: 'main', onclick: guard(() => putBack(P.removed)) }, 'Put back'))));
  if (P.form) {
    const f = P.form, c = el('input', { value: f.company, 'aria-label': 'Company' }), r = el('input', { value: f.role, 'aria-label': 'Role' });
    return d.replaceChildren(el('div', { class: 'box fields' }, el('h3', {}, 'A new one! Check the details'), el('label', {}, 'Company', c), el('label', {}, 'Role', r), el('button', { class: 'main', onclick: guard(async () => { const t = P.from, x = await call('add', { url: t.url, company: c.value, role: r.value, text: f.text }); if (P.from !== t) return; P.job = x; P.sure = true; P.form = null; tellShell({ type: 'job', tab: P.from.tab, key: P.job.key }); draw(); }) }, 'Looks right')));
  }
  d.replaceChildren(el('div', { class: 'empty' }, pip(), el('h2', {}, P.page ? 'This page isn’t in your list' : 'Open a job page'), el('p', {}, P.page ? 'If it’s a job posting, I can add it and make your resume from here.' : 'Go to any job posting and I’ll be right here.'), P.page && el('button', { class: 'main', onclick: guard(async () => { const t = P.tab, x = await readPage(); if (P.tab === t) await look(x); }) }, 'Use this job')));
}
{ // application questions
  const t = el('textarea', { placeholder: 'Paste a question from the application', 'aria-label': 'Application question' }), found = el('div', { class: 'found' });
  const send = (q) => guard(async () => { await call('ask', { key: P.job.key, question: q() }); t.value = ''; found.replaceChildren(); });
  $('#ask').append(el('div', { class: 'box' }, el('h3', {}, 'Application questions'), t, el('div', { class: 'pair' }, el('button', { class: 'main', onclick: send(() => t.value) }, 'Write answer'), el('button', { onclick: guard(async () => { const k = P.job.key, { questions } = await readPage(); if (P.job?.key !== k) return; found.replaceChildren(...(questions.length ? questions.map((q) => el('button', { onclick: () => { t.value = q; t.focus(); } }, q)) : [el('p', {}, 'I found no written questions on this page. Paste one above.')])); }) }, 'Find on this page')), found));
}
const refresh = () => P.tab && P.job && P.sure ? call('find', { url: P.tab.url, title: P.tab.title }).then((r) => { if (r.removed) return look(); if (r.job && r.job.key === P.job?.key) { P.job = r.job; if (document.activeElement?.tagName !== 'TEXTAREA' || !$('#body').contains(document.activeElement)) draw(); } }).catch(() => {}) : P.tab && look();
onSignin(() => signInCard($('#notice'), () => $('#notice').replaceChildren()));
call('claude').then((r) => { if (!r.signedIn) signInCard($('#notice'), () => $('#notice').replaceChildren()); }).catch(() => {});
listen({ back: refresh, sheet: refresh, chat: chat.show, job(x) {
  tell(x);
  if (x.key !== P.job?.key) return; const was = P.job; P.job = { ...was, ...x }; if (x.state === 'done' && busy(was) && was.doneAt !== x.doneAt) { party(); toast('Your resume is ready'); }
  if (!($('#body').contains(document.activeElement) && document.activeElement.tagName === 'TEXTAREA' && was.state === x.state)) draw();
} });
if (parent === window) $('#body').replaceChildren(el('div', { class: 'empty' }, pip(), el('p', {}, 'This page works inside the Chrome extension.'))), ($('#ask').hidden = $('#chat').hidden = true); else tellShell({ type: 'hello' });
