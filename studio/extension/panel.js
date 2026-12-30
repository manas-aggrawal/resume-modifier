// A thin shell: shows the app's /panel page, tells it which tab is open, and reads that page only when asked.
const APP = `http://127.0.0.1:${globalThis.STUDIO_PORT || 4848}` /* port.js is written by start.sh when PORT is changed */, off = document.getElementById('off');
let frame, win, ready = false; const jobKey = (tab) => `job${tab}`;
async function start() {
  frame?.remove(); frame = null; ready = false;
  try { if (!(await (await fetch(`${APP}/api/up`, { signal: AbortSignal.timeout(4000) })).json()).up) throw 0; } catch { off.hidden = false; return; }
  off.hidden = true; frame = document.createElement('iframe'); frame.allow = 'clipboard-write'; frame.src = `${APP}/panel`; document.body.append(frame);
}
document.getElementById('again').onclick = start;
const say = (m) => ready && frame?.contentWindow.postMessage(m, APP);
let last = '';
async function page(force) {
  const [t] = await chrome.tabs.query({ active: true, windowId: win }); if (!t) return;
  const k = jobKey(t.id), sig = `${t.id} ${t.url}`; if (!force && sig === last) return; last = sig;
  say({ type: 'page', tab: t.id, url: t.url || '', title: t.title || '', from: (await chrome.storage.session.get(k))[k] || null });
}
// Runs inside the job page (and any form embedded in it).
function look() {
  const meta = (n) => document.querySelector(`meta[property="${n}"]`)?.content || '', clean = (s) => (s || '').replace(/\s+/g, ' ').replace(/\s*[*✱]\s*$/, '').trim();
  let ld = {}; for (const s of document.querySelectorAll('script[type="application/ld+json"]')) try { const p = [JSON.parse(s.textContent)].flat().flatMap((x) => x['@graph'] || x).find((x) => [x['@type']].flat().includes('JobPosting')); if (p) ld = p; } catch { /* not JSON */ }
  const label = (f) => clean(f.labels?.[0]?.innerText || (f.getAttribute('aria-labelledby') || '').split(/\s+/).map((i) => document.getElementById(i)?.innerText || '').join(' ').trim() || f.getAttribute('aria-label') || f.closest('fieldset, [class*="question" i], [class*="field" i]')?.querySelector('label, legend, h3, h4, p')?.innerText || f.placeholder);
  const questions = [...document.querySelectorAll('textarea, input[type="text"], [contenteditable="true"]')].filter((f) => f.getClientRects().length && !/captcha/i.test(f.name || f.id)).map((f) => ({ q: label(f), long: f.tagName !== 'INPUT' })).filter(({ q, long }) => q.length > 7 && q.length < 900 && (long || /\?/.test(q))).map((x) => x.q);
  return { top: window === window.top, url: location.href, title: document.title, h1: clean(document.querySelector('h1')?.innerText), site: meta('og:site_name'), company: clean(ld.hiringOrganization?.name || (typeof ld.hiringOrganization === 'string' ? ld.hiringOrganization : '')), role: clean(ld.title), text: (document.querySelector('main, [role="main"], article')?.innerText || '').length > 1200 ? document.querySelector('main, [role="main"], article').innerText.slice(0, 30000) : (document.body?.innerText || '').slice(0, 30000), questions };
}
async function read(tab) {
  let r; try { r = (await chrome.scripting.executeScript({ target: { tabId: tab, allFrames: true }, func: look })).map((x) => x.result).filter(Boolean); } catch { throw new Error('Chrome doesn’t let me read this page.'); }
  const top = r.find((x) => x.top) || r[0]; if (!top) throw new Error('I couldn’t read this page.');
  const job = /(qualifications|requirements|responsibilit|what you.ll|you will|about the role|experience (with|in))/i, best = [top, ...r].filter((x) => job.test(x.text)).sort((a, b) => b.text.length - a.text.length)[0], any = (k) => top[k] || r.map((x) => x[k]).find(Boolean) || '';
  return { url: top.url, title: top.title, h1: any('h1'), site: any('site'), company: any('company'), role: any('role'), text: best ? best.text : '', questions: [...new Set(r.flatMap((x) => x.questions))].slice(0, 20) };
}
addEventListener('message', async (e) => {
  if (e.origin !== APP || e.source !== frame?.contentWindow) return; const m = e.data;
  if (m.type === 'hello') { ready = true; page(true); }
  if (m.type === 'job' && Number.isInteger(m.tab)) { if (m.key) chrome.storage.session.set({ [jobKey(m.tab)]: m.key }); else chrome.storage.session.remove(jobKey(m.tab)); }
  if (m.type === 'read') try { say({ type: 'read', id: m.id, data: await read(m.tab) }); } catch (x) { say({ type: 'read', id: m.id, error: x.message }); }
});
chrome.windows.getCurrent().then((w) => { win = w.id; start(); });
chrome.tabs.onActivated.addListener((i) => { if (i.windowId === win) page(); });
chrome.tabs.onUpdated.addListener((id, c, t) => { if (t.active && t.windowId === win && (c.url || c.status === 'complete')) page(); });
