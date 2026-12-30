// The only place Claude is called. It gets a fixed template, the career files and one JSON envelope;
// it has no tools and can only answer with JSON that matches the schema.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Ajv from 'ajv';
import { DATA, WORK, MODEL, readJson, limiter } from './config.js';
import { rules } from './remember.js';

const HERE = path.join(import.meta.dirname, 'agents');
const ajv = new Ajv({ strict: false, allErrors: true });
const slots = limiter(3), quick = limiter(2); // chat never waits behind resumes
export class SignedOut extends Error {}
export class UsageLimit extends Error {}
const text = (f) => fs.readFileSync(f, 'utf8');
const defs = {};
const def = (name) => (defs[name] ??= (() => { const s = readJson(path.join(HERE, 'schemas', `${name}.json`)); return { ...s, template: text(path.join(HERE, 'prompts', `${name}.md`)), in: ajv.compile(s.input), out: ajv.compile(s.output) }; })());
const block = (tag, f, name) => { const p = path.join(WORK, f); return fs.existsSync(p) ? `<${tag}${name ? ` file="${name}"` : ''}>\n${text(p)}\n</${tag}>\n` : ''; };
const career = () => `${text(path.join(HERE, 'prompts/_career.md')).replaceAll('{{name}}', readJson(path.join(WORK, 'resume_db.json')).profile.name)}
${rules().length ? `<saved_rules note="lasting rules the user saved in the app; they win over the rules file">\n${rules().map((r) => `- ${safe(r.text)}`).join('\n')}\n</saved_rules>\n` : ''}${block('rules', 'CLAUDE.md', 'CLAUDE.md')}${block('personal_rules', 'CLAUDE.local.md', 'CLAUDE.local.md')}<checks>
${JSON.stringify({ ...readJson(path.join(WORK, 'tools/apply.config.json')), ...readJson(path.join(WORK, 'tools/apply.config.local.json'), {}) }, null, 2)}
</checks>
${block('resume_db', 'resume_db.json')}${block('recommendations', 'recommendations.json')}`;
const safe = (v) => JSON.stringify(v, null, 1).replace(/</g, '\\u003c'); // data can't close its own tag

function run({ system, user, schema, signal }) {
  const cwd = path.join(DATA, 'scratch', 'empty'), dir = path.join(DATA, 'scratch', 'prompts');
  fs.mkdirSync(cwd, { recursive: true }); fs.mkdirSync(dir, { recursive: true });
  const sys = path.join(dir, `${crypto.createHash('sha256').update(system).digest('hex').slice(0, 20)}.md`);
  if (!fs.existsSync(sys)) fs.writeFileSync(sys, system, { mode: 0o600 });
  return new Promise((res, rej) => {
    const p = spawn('claude', ['-p', '--model', MODEL, '--safe-mode', '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--system-prompt-file', sys, '--json-schema', JSON.stringify(schema), '--output-format', 'json'], { cwd, signal, killSignal: 'SIGKILL' });
    let out = '', err = '';
    const t = setTimeout(() => { p.kill('SIGKILL'); rej(new Error('Claude took over 10 minutes')); }, 600_000);
    p.stdout.on('data', (d) => (out += d)); p.stderr.on('data', (d) => (err += d));
    p.on('error', (e) => { clearTimeout(t); rej(e); });
    p.on('close', () => {
      clearTimeout(t);
      let j; try { j = JSON.parse(out); } catch { j = { is_error: true, result: err || out || 'Claude gave no answer' }; }
      if (!j.is_error && j.subtype === 'success') return res(j);
      const msg = String(j.result || j.subtype || '').slice(0, 300);
      if (/log ?in|authenticat|oauth|api key|401/i.test(msg)) return rej(new SignedOut('Claude is signed out'));
      rej(/limit|quota|429/i.test(msg) || j.api_error_status === 429 ? new UsageLimit(msg) : new Error(`Claude: ${msg}`));
    });
    p.stdin.on('error', () => {}); p.stdin.end(user);
  });
}
let runner = run; export const setRunner = (f) => { runner = f || run; }; // tests

export async function ask(name, input, { check, signal } = {}) {
  const d = def(name);
  if (!d.in(input)) throw new Error(`${name}: bad input: ${ajv.errorsText(d.in.errors)}`);
  const common = text(path.join(HERE, 'prompts/_common.md')), env = `<data>\n${safe(input)}\n</data>`;
  const p = d.context === 'career' ? { system: career(), user: `${common}\n\n${d.template}\n\n${env}` } : { system: `${common}\n\n${d.template}`, user: env };
  let problems = [];
  for (let i = 0; i < 2; i++) {
    const user = problems.length ? `${p.user}\n<rejected_because>\n${safe(problems)}\n</rejected_because>` : p.user;
    const o = (await (d.quick ? quick : slots)(() => { signal?.throwIfAborted(); return runner({ system: p.system, user, schema: d.output, signal, name, input }); })).structured_output;
    problems = d.out(o) ? check?.(o) || [] : [ajv.errorsText(d.out.errors)];
    if (!problems.length) return o;
  }
  throw new Error(`Claude's answer didn't fit (${name}): ${problems.slice(0, 3).join('; ')}`);
}

// ---- sign-in, from the page ----
const cli = (args) => new Promise((r) => { let o = ''; const p = spawn('claude', args); p.stdout.on('data', (d) => (o += d)); p.on('error', () => r('')); p.on('close', () => r(o)); });
let known = null;
export async function signedIn({ fresh } = {}) {
  if (!fresh && known && Date.now() - known.at < 60_000) return known.ok;
  let ok = false; try { ok = JSON.parse(await cli(['auth', 'status'])).loggedIn === true; } catch { /* signed out */ }
  known = { at: Date.now(), ok }; return ok;
}
let login = null;
export function startLogin() {
  login?.p.kill();
  return new Promise((res, rej) => {
    const p = spawn('claude', ['auth', 'login', '--claudeai']); const me = (login = { p, out: '' });
    const t = setTimeout(() => { p.kill(); rej(new Error('Claude did not give a sign-in link. Try again.')); }, 20_000);
    const on = (d) => { me.out += d; const u = me.out.match(/https:\/\/\S+/); if (u && /\s/.test(me.out.slice(u.index + u[0].length, u.index + u[0].length + 1))) { clearTimeout(t); res(u[0]); } };
    p.stdout.on('data', on); p.stderr.on('data', on); p.stdin.on('error', () => {});
    p.on('error', (e) => { clearTimeout(t); rej(e); });
    p.on('close', () => { clearTimeout(t); if (login === me) login = null; });
    setTimeout(() => p.kill(), 15 * 60_000).unref();
  });
}
export async function finishLogin(code) {
  if (!login) throw new Error('That sign-in expired. Start again.');
  const { p } = login; const done = new Promise((r) => { p.on('close', r); setTimeout(r, 30_000); const bad = (d) => { if (/doesn.t look|invalid|error|failed|expired/i.test(d)) r(); }; p.stdout.on('data', bad); p.stderr.on('data', bad); });
  p.stdin.write(`${code.trim()}\n`); await done;
  if (!(await signedIn({ fresh: true }))) { p.kill(); throw new Error('That code did not work. Start again and copy the whole code.'); }
}
