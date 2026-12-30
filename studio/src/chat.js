// One conversation per job, plus one general one. Kept in data/chats and shown in both the app and the extension.
import crypto from 'node:crypto';
import path from 'node:path';
import { DATA, readJson, writeJson, fileKey, today } from './config.js';
import { ask, SignedOut } from './claude.js';
import { current, posting, syncWork } from './resume.js';
import { factProblem, addFact, addRule } from './remember.js';

const file = (key) => path.join(DATA, 'chats', `${fileKey(key || 'general')}.json`);
const waiting = new Map(); // key -> what is being worked on
export const thread = (key) => ({ key: key || '', items: readJson(file(key), []), waiting: waiting.get(key || '') || '' });
let tell = () => {}; export const onChat = (f) => { tell = f; };
export function add(key, item) { const t = thread(key).items; t.push({ id: crypto.randomUUID(), at: new Date().toISOString(), ...item }); writeJson(file(key), t); tell(thread(key)); return t.at(-1); }
const history = (key) => thread(key).items.slice(-24).filter((x) => x.who !== 'note').map((x) => ({ who: x.who, text: (x.question ? `Question: ${x.question}\nAnswer: ${x.text}` : x.text).slice(0, 4000) }));

function busy(key, label, fn) {
  const k = key || ''; if (waiting.has(k)) throw new Error('One moment, I’m still on your last message.');
  waiting.set(k, label); tell(thread(k)); return run(k, fn);
}
async function run(k, fn) {
  try { syncWork(); await fn(); } catch (e) { add(k, { who: 'note', text: e instanceof SignedOut ? 'Claude is signed out. Open Resume Studio and connect it again.' : e.needs ? `${e.needs.title}. ${e.needs.text}` : `That didn’t work: ${e.message}` }); }
  waiting.delete(k); tell(thread(k));
}
const read = new Map(); // postings already read, so a chat doesn't ask the job site again for every message
const text = async (job) => { if (!job.jd && !read.has(job.key)) read.set(job.key, await posting({ ...job, redo: { what: 'chat' } }).catch(() => '')); return (job.jd || read.get(job.key)).slice(0, 30000); };

const waitingLines = (job) => (job.state === 'needs' && job.needs?.kind === 'lines' ? job.needs.lines : []), canRedo = (job) => job?.state === 'done' || waitingLines(job || {}).length > 0;
export const talk = (job, said, { jobs = [], redo }) => {
  const key = job?.key || '', past = history(key);
  if (waiting.has(key)) throw new Error('One moment, I’m still on your last message.');
  add(key, { who: 'me', text: said });
  return busy(key, 'Thinking', async () => {
    const o = await ask('chat', { text: said, history: past, today: today(), ...(job ? { job: { company: job.company, role: job.role, jd: await text(job), resume: canRedo(job) ? current(job).resume : null, flagged: waitingLines(job).map((l) => `${l.text}\nProblem: ${l.note}`), message: job.message || '', status: job.applied ? 'applied' : job.state } } : { job: null, jobs }) }, {
      check: (x) => [...(x.action && !job ? ['action needs a job; this is the general chat'] : []), ...(x.action?.type.startsWith('redo') && !(x.action.type === 'redo_resume' ? canRedo(job) : job?.state === 'done') ? ['there is no resume or message to redo yet'] : []), ...(x.remember && x.remember.type !== 'rule' && factProblem(x.remember) ? [factProblem(x.remember)] : [])] });
    add(key, { who: 'claude', text: o.reply, ...(o.remember ? { remember: { ...o.remember, status: 'ask' } } : {}) });
    if (o.action?.type === 'answer') { waiting.set(key, 'Writing an answer'); tell(thread(key)); await write(job, { question: o.action.request }); }
    else if (o.action) redo(o.action.type.slice(5), o.action.request);
  });
};
async function write(job, { question, previous, request }) {
  const o = await ask('answer', { company: job.company, role: job.role, jd: await text(job), question, history: history(job.key), ...(previous ? { previous } : {}), ...(request ? { request } : {}) });
  add(job.key, { who: 'claude', kind: 'answer', question, text: o.text, check: o.check });
}
export const answer = (job, a) => busy(job.key, 'Writing an answer', () => write(job, a));
export function decide(key, id, save) { // the Save and No buttons
  const t = thread(key).items, x = t.find((i) => i.id === id); if (x?.remember?.status !== 'ask') throw new Error('That was already decided');
  if (save) { if (x.remember.type === 'rule') addRule(x.remember.text); else addFact(x.remember); }
  x.remember.status = save ? 'saved' : 'no'; writeJson(file(key), t); tell(thread(key));
}
