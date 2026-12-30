// Used by the app and by the panel inside the Chrome extension.
export const $ = (s) => document.querySelector(s);
// Everything from the sheet, postings and Claude goes in as text, never as HTML.
export function el(tag, props = {}, ...kids) { const n = document.createElement(tag); for (const [k, v] of Object.entries(props)) { if (v === undefined || v === null) continue; if (k === 'class') n.className = v; else if (k.startsWith('on')) n.addEventListener(k.slice(2), v); else if (k in n && k !== 'list') n[k] = v; else n.setAttribute(k, v); } n.append(...kids.flat(3).filter((x) => x || x === 0)); return n; }
export const NS = 'http://www.w3.org/2000/svg';
export const pip = (mood = '') => { const s = document.createElementNS(NS, 'svg'), u = document.createElementNS(NS, 'use'); s.setAttribute('class', `pip ${mood}`); s.setAttribute('aria-hidden', 'true'); u.setAttribute('href', '#pip'); s.append(u); return s; };
export const PIP = '<symbol id="pip" viewBox="0 0 120 132"><path class="leg" d="M46 112v12M74 112v12"/><path class="arm l" d="M22 72q-12 4-14 16"/><path class="arm r" d="M98 72q12-6 13-20"/><path class="paper" d="M32 10h40l28 28v64a10 10 0 0 1-10 10H32a10 10 0 0 1-10-10V20a10 10 0 0 1 10-10z"/><path class="fold" d="M72 10v20a8 8 0 0 0 8 8h20z"/><path class="rule" d="M36 30h22M36 41h30"/><circle class="cheek" cx="39" cy="76" r="5.5"/><circle class="cheek" cx="83" cy="76" r="5.5"/><g class="eyes"><circle cx="48" cy="66" r="4.2"/><circle cx="74" cy="66" r="4.2"/></g><path class="mouth" d="M53 77q8 8 16 0"/><path class="rule" d="M36 98h50"/></symbol>';
{ const s = document.createElementNS(NS, 'svg'); s.setAttribute('width', 0); s.setAttribute('height', 0); s.setAttribute('class', 'defs'); s.setAttribute('aria-hidden', 'true'); s.innerHTML = PIP; document.body.prepend(s); }

let signin = () => {}; export const onSignin = (f) => { signin = f; };
export async function call(path, data) {
  const r = await fetch(`/api/${path}`, data === undefined ? {} : { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) });
  const j = await r.json(); if (!r.ok) { if (j.code === 'signin') signin(); throw new Error(j.error); } return j;
}
let tt; export function toast(t, act) { const n = $('#toast'); n.replaceChildren(el('span', {}, t), ...(act ? [el('button', { onclick: guard(async () => { n.classList.remove('show'); await act.fn(); }) }, act.label)] : [])); n.classList.add('show'); clearTimeout(tt); tt = setTimeout(() => n.classList.remove('show'), act ? 9000 : 3600); }
export const guard = (f) => async (e) => { const b = e?.currentTarget; if (b?.tagName === 'BUTTON') b.disabled = true; try { await f(e); } catch (x) { toast(x.message); } finally { if (b?.isConnected) b.disabled = false; } };
export const copy = async (t, what) => { await navigator.clipboard.writeText(t); toast(`${what} copied`); };
export const busy = (j) => j.state === 'queued' || j.state === 'working';
export const LABEL = { queued: 'Waiting', working: 'Working', needs: 'Needs you', error: 'Try again', done: 'Ready' };
export const link = (u, t, c = 'btn') => /^https?:\/\//.test(u || '') && el('a', { class: c, href: u, target: '_blank', rel: 'noopener noreferrer' }, t);
export const niceDate = (d) => { const x = new Date(/^\d{4}-\d\d-\d\d$/.test(d) ? `${d}T12:00:00` : d); return isNaN(x) ? d : x.toLocaleDateString('en-US', { month: 'short', day: 'numeric' }); };
export function party() { if (matchMedia('(prefers-reduced-motion: reduce)').matches || document.hidden) return; for (let i = 0; i < 46; i++) { const b = el('i', { class: 'bit', style: `left:${Math.random() * 100}vw;background:${['#ffd34e', '#ff8a75', '#7cc4f0', '#53c79b'][i % 4]};animation-delay:${Math.random() * 0.7}s` }); document.body.append(b); setTimeout(() => b.remove(), 3400); } }

export function listen(on) {
  let lost = false; const ev = new EventSource('/api/events');
  ev.onopen = () => { if (lost) on.back?.(); lost = false; }; ev.onerror = () => { lost = true; };
  for (const t of ['job', 'chat', 'sheet']) ev.addEventListener(t, (m) => on[t]?.(JSON.parse(m.data)));
}

export async function markApplied(j) { const r = await call('applied', { key: j.key }); toast(r.already ? 'It was already in Applied' : r.added ? 'Added to your Applied list. Nice work!' : 'Moved to Applied. Nice work!', r.already ? null : { label: 'Undo', fn: () => undo(j) }); if (!r.already) party(); }
export async function undo(j) { await call('applied/undo', { key: j.key }); toast('Undone'); }
export async function putBack(j) { await call('remove/undo', { key: j.key }); toast(`${j.company} is back on your list`); }
const removeButton = (j) => !j.applied && el('button', { class: 'drop', onclick: guard(async () => { await call('remove', { key: j.key }); toast('Removed from your list', { label: 'Undo', fn: () => putBack(j) }); }) }, 'Remove job');
export const appliedPart = (j) => j.applied ? el('div', { class: 'did' }, el('b', {}, `Applied ${niceDate(j.applied.date)}`), j.canUndo && el('button', { class: 'ghost', onclick: guard(() => undo(j)) }, 'Undo')) : el('button', { class: 'leaf', onclick: guard(() => markApplied(j)) }, 'Mark applied');

// "Redo ..." opens a small box; leaving it empty just asks for a fresh version.
function redoBox(j, what, hint) {
  const t = el('textarea', { placeholder: hint, 'aria-label': `What should change in the ${what}?` }), box = el('div', { class: 'redo', hidden: true }, el('label', {}, 'What should change?'), t, el('div', { class: 'acts' }, el('button', { class: 'main', onclick: guard(async () => { await call('redo', { key: j.key, what, request: t.value }); toast('On it!'); }) }, `Redo ${what}`), el('small', {}, 'Leave it empty for a fresh version. The current one is kept.')));
  return { box, button: el('button', { 'aria-expanded': 'false', onclick: (e) => { box.hidden = !box.hidden; e.currentTarget.setAttribute('aria-expanded', String(!box.hidden)); if (!box.hidden) t.focus(); } }, `Redo ${what}`) };
}
const fileUrl = (j, p, x = '') => `/file/${p}?key=${encodeURIComponent(j.key)}${x}&v=${encodeURIComponent(j.doneAt || '')}`;
const saveButton = (j, c = 'main') => el('button', { class: c, onclick: guard(async () => { const r = await call('save', { key: j.key }); toast(`Saved in ${r.folder.split(/[\\/]/).pop()}/: ${r.name}`); }) }, 'Save resume');
const openPdf = (j) => el('a', { class: 'btn', href: fileUrl(j, 'resume.pdf', '&open'), target: '_blank' }, 'Open PDF');

// The whole body for one job. o: { small, generate, post } small = the extension panel.
export function jobBody(j, o = {}) {
  const answer = (x) => guard(async () => { await call('answer', { key: j.key, ...x() }); });
  const post = !o.small && link(j.url, 'Open job posting'), mark = [appliedPart(j), removeButton(j)], stop = guard(() => call('cancel', { key: j.key }));
  const still = j.held && el('div', { class: 'box' }, el('p', {}, 'Your finished version is safe and still here.'), el('div', { class: 'acts' }, saveButton(j, ''), openPdf(j)));
  const B = {
    new: () => [el('div', { class: 'acts' }, el('button', { class: 'main', onclick: guard(o.generate) }, 'Generate modified resume'), mark, post), !o.small && el('div', { class: 'box' }, el('h3', {}, 'What you’ll get'), el('p', {}, 'A one-page PDF tuned to this job and a short message for the hiring team, both using only facts from your career database.'))],
    working: () => [el('div', { class: 'box', role: 'status' }, el('h3', {}, j.step || 'Starting'), el('div', { class: 'track' }, el('i', { style: `width:${Math.max(4, j.progress || 0)}%` })), el('p', {}, 'This usually takes a few minutes. You can close this; it keeps going.')), still, el('div', { class: 'acts' }, el('button', { onclick: stop }, 'Stop'), mark, post)],
    error: () => [el('div', { class: 'box warn' }, el('h3', {}, 'That didn’t work'), el('p', {}, j.error)), still, el('div', { class: 'acts' }, el('button', { class: 'main', onclick: answer(() => ({})) }, 'Try again'), j.held && el('button', { onclick: stop }, 'Keep my current version'), mark, post)],
    needs: () => [...needs(j, answer, stop, post), still, el('div', { class: 'acts' }, mark)],
    done: () => done(j, o, mark, post),
  };
  B.queued = B.working; return B[j.state]().flat().filter(Boolean);
}
// One line that needs your call. What you pick and type is kept even when the page redraws.
const lineDrafts = new Map(), lineDraft = (j, l) => { const k = `${j.key}\n${l.text}\n${l.note}`; if (!lineDrafts.has(k)) lineDrafts.set(k, { choice: '', edit: l.text, change: '' }); return lineDrafts.get(k); };
function lineCard(j, l, i) {
  const d = lineDraft(j, l), t = el('textarea', { rows: 3, oninput: () => { d[d.choice] = t.value; } }), name = `line${i}`;
  const show = (focus) => { t.hidden = d.choice !== 'edit' && d.choice !== 'change'; if (t.hidden) return; t.value = d[d.choice]; t.placeholder = d.choice === 'edit' ? 'Write the line' : 'For example: say it more simply, or drop the last part'; t.setAttribute('aria-label', d.choice === 'edit' ? 'Your wording for this line' : 'What should change in this line?'); if (focus) t.focus(); };
  const opt = (k, label) => { const r = el('input', { type: 'radio', name, value: k, checked: d.choice === k, onclick: () => { if (d.choice === k) { d.choice = ''; r.checked = false; show(); } }, onchange: () => { d.choice = k; show(true); } }); return el('label', {}, r, label); }; // a second click clears it
  const box = el('div', { class: 'keep', role: 'group', 'aria-label': 'What to do with this line' }, l.text && el('p', {}, l.text), el('small', {}, l.note), el('div', { class: 'opts' }, l.text && !l.failed && opt('keep', 'Keep it'), l.text && opt('edit', 'Edit it myself'), opt('change', 'Tell me what to change')), t);
  show(); return box;
}
function needs(j, answer, stop, post) {
  const n = j.needs, skip = el('button', { onclick: stop }, j.held ? 'Keep my current version' : 'Skip this job');
  if (n.kind === 'eligibility') return [el('div', { class: 'box warn' }, el('h3', {}, n.title), el('p', {}, 'The posting mentions citizenship, clearance or sponsorship:'), el('blockquote', {}, n.text)), el('div', { class: 'acts' }, el('button', { class: 'main', onclick: answer(() => ({ eligibleOk: true })) }, 'Make it anyway'), skip, post)];
  if (n.kind === 'lines') {
    const boxes = n.lines.map((l, i) => lineCard(j, l, i));
    return [el('div', { class: 'box' }, el('h3', {}, n.title), el('p', {}, n.text), boxes), el('div', { class: 'acts' }, el('button', { class: 'main', onclick: answer(() => ({ lines: n.lines.flatMap((l, i) => { const d = lineDraft(j, l); return d.choice ? [{ i, text: l.text, choice: d.choice, value: d[d.choice] }] : []; }) })) }, 'Continue'), skip, post)];
  }
  const t = el('textarea', { placeholder: 'Paste the job description', 'aria-label': 'Job description' });
  return [el('div', { class: 'box' }, el('h3', {}, n.title), el('p', {}, n.text), t, el('button', { class: 'main', onclick: answer(() => ({ jd: t.value })) }, 'Use this and continue')), el('div', { class: 'acts' }, post, el('button', { onclick: answer(() => ({})) }, 'Try reading it again'), skip)];
}
function done(j, o, mark, post) {
  const r = redoBox(j, 'resume', 'For example: lead with the AI work, or make the summary about backend'), m = redoBox(j, 'message', 'For example: address it to Sai, or make it shorter');
  const back = j.hasPrevious && el('button', { class: 'ghost', onclick: guard(async () => { await call('restore', { key: j.key }); toast('Switched to the other version'); }) }, 'Go back to previous');
  const msg = el('div', { class: 'box' }, el('div', { class: 'headrow' }, el('h3', {}, 'Message to send'), el('div', { class: 'pair' }, j.message && el('button', { onclick: guard(() => copy(j.message, 'Message')) }, 'Copy'), m.button)), m.box, j.messageNote && el('p', {}, j.messageNote), el('p', { class: 'msg' }, j.message || 'No message yet. Press Redo message to write one.'));
  const why = j.highlights?.length > 0 && el('div', { class: 'box' }, el('h3', {}, 'What this resume shows off'), el('ul', { class: 'why' }, j.highlights.map((h) => el('li', {}, h.shows, el('small', {}, `They ask for: ${h.asks}`)))));
  const pic = !o.small && el('a', { class: 'sheet', href: fileUrl(j, 'resume.pdf', '&open'), target: '_blank', title: 'Open the PDF' }, el('img', { src: fileUrl(j, 'preview.png'), alt: `Resume for ${j.company}, ${j.role}` }));
  const top = [el('div', { class: 'acts' }, saveButton(j), r.button, mark, openPdf(j), post, back), r.box, j.redoNote && el('div', { class: 'box note' }, el('p', {}, j.redoNote))];
  return o.small ? [...top, msg] : [...top, el('div', { class: 'made' }, pic, el('div', {}, msg, why, j.origin === 'chat' && !j.hasPrevious && el('p', { class: 'none' }, 'Made earlier in Claude Code')))];
}

// The chat. One instance is kept while the job changes, so what you are typing is never lost.
export function chatBox({ intro }) {
  let key = null, seen = ''; const drafts = new Map();
  const log = el('div', { class: 'log', role: 'log', 'aria-live': 'polite' }), input = el('textarea', { rows: 1, placeholder: 'Ask me anything', 'aria-label': 'Message to Claude' });
  const post = guard(async () => { const text = input.value.trim(); if (!text) return; await call('chat', { key, text }); input.value = ''; grow(); });
  const go = el('button', { class: 'main', onclick: post }, 'Send'), grow = () => { input.style.height = 'auto'; input.style.height = `${Math.min(150, input.scrollHeight + 4)}px`; };
  input.addEventListener('input', grow); input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); go.click(); } });
  const again = (x, request) => guard(() => call('ask', { key, id: x.id, request }));
  const item = (x) => x.kind === 'answer' ? answerCard(x) : el('div', { class: `say ${x.who}` }, el('p', {}, x.text), x.remember && remember(x));
  function answerCard(x) {
    const t = el('input', { placeholder: 'What should change? (optional)', 'aria-label': 'What should change in this answer?' }), box = el('div', { class: 'redo line', hidden: true }, t, el('button', { onclick: guard(async () => { await call('ask', { key, id: x.id, request: t.value }); }) }, 'Go'));
    return el('div', { class: 'say claude answer' }, el('b', {}, x.question), el('p', {}, x.text), x.check?.length > 0 && el('div', { class: 'check' }, el('b', {}, 'Check this'), el('ul', {}, x.check.map((c) => el('li', {}, c)))),
      el('div', { class: 'pair' }, el('button', { onclick: guard(() => copy(x.text, 'Answer')) }, 'Copy'), el('button', { onclick: () => { box.hidden = !box.hidden; if (!box.hidden) t.focus(); } }, 'Redo'), el('button', { onclick: again(x, 'Make it clearly shorter, about half the length.') }, 'Shorter')), box);
  }
  function remember(x) {
    const m = x.remember, a = m.achievement, decide = (save) => guard(async () => { await call('remember', { key: key || '', id: x.id, save }); if (save) toast('Saved'); });
    return el('div', { class: 'keepit' }, el('b', {}, m.type === 'rule' ? 'Rule for every resume' : m.type === 'skill' ? 'Skill for your career database' : 'Work for your career database'), el('p', {}, m.type === 'rule' ? m.text : m.type === 'skill' ? m.skill : a.bullet), m.type === 'skill' && el('small', {}, m.text), a && el('small', {}, [`Under: ${m.entry_id}`, a.tech?.length && `Tech: ${a.tech.join(', ')}`, a.metrics?.length && `Numbers: ${a.metrics.join(', ')}`, a.what, a.impact].filter(Boolean).join('. ')),
      m.status === 'ask' ? el('div', { class: 'pair' }, el('button', { class: 'leaf', onclick: decide(true) }, 'Save'), el('button', { onclick: decide(false) }, 'No')) : el('small', {}, m.status === 'saved' ? 'Saved' : 'Not saved'));
  }
  // scrolls only when something new arrives, not when a job is opened
  const show = (t) => { if (t.key !== (key || '')) return; log.replaceChildren(...(t.items.length ? t.items.map(item) : [el('p', { class: 'hint' }, intro(key))]), ...(t.waiting ? [el('div', { class: 'say claude dots', role: 'status' }, t.waiting, el('i'), el('i'), el('i'))] : [])); go.disabled = !!t.waiting; const now = `${t.items.length} ${t.waiting}`; if (seen && seen !== now) log.lastElementChild?.scrollIntoView({ block: 'nearest' }); seen = now; };
  const node = el('section', { class: 'chat', 'aria-label': 'Chat' }, log, el('div', { class: 'compose' }, input, go));
  return { node, show, async open(k) { if (k === key) return; drafts.set(key, input.value); key = k; seen = ''; input.value = drafts.get(k) || ''; grow(); log.replaceChildren(); try { show(await call(`chat?key=${encodeURIComponent(k || '')}`)); } catch (e) { toast(e.message); } } };
}

// Sign-in card, shown only when Claude is signed out.
export function signInCard(n, onDone) {
  let url = ''; const draw = () => {
    if (!url) return n.replaceChildren(el('b', {}, 'Connect Claude'), el('p', {}, 'Claude does the writing. Sign in once with your Claude account and you’re set.'), el('button', { class: 'main', onclick: guard(async () => { url = (await call('claude/start', {})).url; draw(); }) }, 'Connect Claude'));
    const code = el('input', { placeholder: 'Paste the code here', 'aria-label': 'Sign-in code', autocomplete: 'off' });
    n.replaceChildren(el('b', {}, 'Almost there'), el('p', {}, el('a', { href: url, target: '_blank', rel: 'noopener' }, 'Open the Claude sign-in page'), ', approve it, then copy the code it shows you.'), code,
      el('button', { class: 'main', onclick: guard(async () => { try { await call('claude/finish', { code: code.value }); } catch (e) { url = ''; draw(); throw e; } toast('Claude is connected'); onDone(); }) }, 'Finish'), el('button', { class: 'ghost', onclick: () => { url = ''; draw(); } }, 'Start over'));
  }; draw();
}
