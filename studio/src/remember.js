// Lasting rules and career facts from chat. Only called when you press Save.
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { DATA, REPO_RW, readJson, writeJson, today } from './config.js';
const RULES = path.join(DATA, 'rules.json'), DB = () => path.join(REPO_RW, 'resume_db.json');
export const rules = () => readJson(RULES, []);
export const addRule = (text) => { if (!rules().some((r) => r.text === text)) writeJson(RULES, [...rules(), { id: crypto.randomUUID(), text, at: today() }]); };
export const removeRule = (id) => writeJson(RULES, rules().filter((r) => r.id !== id));
const entries = (d) => ['experience', 'research', 'projects', 'teaching'].flatMap((k) => d[k] || []);
// What is wrong with a proposed fact, or '' when it can be saved.
export function factProblem(m, d = JSON.parse(fs.readFileSync(DB(), 'utf8'))) {
  if (m.type === 'skill') return m.skill?.trim() ? '' : 'skill needs a name';
  const e = entries(d).find((x) => x.id === m.entry_id);
  if (!e) return `entry_id must be an existing entry: ${entries(d).filter((x) => !x.exclude_from_resumes).map((x) => x.id).join(', ')}`;
  if (e.exclude_from_resumes) return 'that entry is excluded from resumes';
  return m.achievement?.bullet?.trim() ? '' : 'achievement needs a bullet';
}
export function addFact(m) {
  const raw = fs.readFileSync(DB(), 'utf8'), d = JSON.parse(raw), bad = factProblem(m, d); if (bad) throw new Error(bad);
  const src = `Told to Resume Studio chat by the user, ${today()}`;
  if (m.type === 'skill') {
    const u = (d.skills.user_confirmed ??= {}); u.skills ??= []; if (u.skills.some((s) => s.toLowerCase() === m.skill.trim().toLowerCase())) return;
    u.skills.push(m.skill.trim()); u.source = `${u.source ? `${u.source} | ` : ''}${today()} (Resume Studio chat): ${m.text}`;
  } else {
    const e = entries(d).find((x) => x.id === m.entry_id), a = m.achievement; e.achievements ??= [];
    e.achievements.push({ id: `${e.id.replace(/^(exp|proj|res|teach)_/, '')}_told_${today().replaceAll('-', '')}_${crypto.randomBytes(2).toString('hex')}`, headline: a.headline || a.bullet, bullet: a.bullet, details: a.details || [], metrics: a.metrics || [], tech: a.tech || [], themes: a.themes || [], what: a.what || '', impact: a.impact || '', scale: a.scale || [], source: src, on_current_resume: false });
  }
  d.meta.last_updated = today();
  const out = JSON.stringify(d, null, 2) + (raw.endsWith('\n') ? '\n' : ''); JSON.parse(out);
  const dir = path.join(DATA, 'backups'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, `resume_db-${new Date().toISOString().replace(/[:.]/g, '-')}-${crypto.randomBytes(2).toString('hex')}.json`), raw, { mode: 0o600 });
  if (fs.readFileSync(DB(), 'utf8') !== raw) throw new Error('The database changed just now. Press Save again.');
  const { mode } = fs.statSync(DB()); fs.writeFileSync(`${DB()}.studio-tmp`, out, { mode }); fs.renameSync(`${DB()}.studio-tmp`, DB());
}
