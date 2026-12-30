// A throwaway project for the tests: the real tools, the example database and one finished example resume.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const SRC = path.resolve(import.meta.dirname, '../..');
export const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'studio-'))), REPO = path.join(TMP, 'repo');
process.on('exit', () => fs.rmSync(TMP, { recursive: true, force: true }));
for (const d of ['repo/tools', 'repo/tailored', 'rw/tailored']) fs.mkdirSync(path.join(TMP, d), { recursive: true });
for (const f of ['apply.js', 'apply.config.json', 'make_resume.js', 'package.json']) fs.copyFileSync(path.join(SRC, 'tools', f), path.join(REPO, 'tools', f));
fs.cpSync(path.join(SRC, 'examples'), path.join(REPO, 'examples'), { recursive: true }); fs.copyFileSync(path.join(SRC, 'CLAUDE.md'), path.join(REPO, 'CLAUDE.md'));
for (const d of [REPO, path.join(TMP, 'rw')]) fs.copyFileSync(path.join(SRC, 'examples/resume_db.json'), path.join(d, 'resume_db.json'));
const slug = 'acme-backend-engineer-2026-01-01', dir = path.join(REPO, 'jobs', slug), run = (...a) => execFileSync(process.execPath, ['tools/apply.js', ...a], { cwd: REPO });
run('new', slug, '--company', 'Acme', '--role', 'Backend Engineer', '--source', 'https://jobs.lever.co/acme/22222222-2222-2222-2222-222222222222', '--level', 'experienced');
fs.writeFileSync(path.join(dir, 'mapping.json'), JSON.stringify({ points: [{ jd: 'Built APIs', priority: 'must', status: 'evidence', db_refs: ['nw_checkout_api'], use: 'Checkout API' }] })); run('gaps', slug); run('mapping', slug);
const pdf = 'tailored/Alex Example Resume - Acme Backend Engineer.pdf', json = `tailored/${slug}.json`, f = path.join(dir, 'state.json'), at = '2026-01-01T00:00:00Z';
fs.writeFileSync(path.join(REPO, pdf), 'pdf'); fs.copyFileSync(path.join(REPO, 'examples/resume.json'), path.join(REPO, json)); fs.writeFileSync(path.join(dir, 'message.md'), 'Hello [Name],\n');
fs.writeFileSync(f, JSON.stringify({ ...JSON.parse(fs.readFileSync(f, 'utf8')), resume: { pdf, json }, review: { at }, message: { file: 'message.md' } }));
Object.assign(process.env, { REPO, DATA: path.join(TMP, 'data'), REPO_RW: path.join(TMP, 'rw'), PORT: '4999', GOOGLE_SHEET_ID: 'test' }); for (const k of ['SHOW_EUROPE', 'SAVE_DIR', 'HOST_SAVE_DIR', 'HOST_REPO']) delete process.env[k];
