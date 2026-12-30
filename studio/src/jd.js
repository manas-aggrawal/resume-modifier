// Gets a posting's text: the job site's public API when it has one, otherwise the page itself. null text = ask the user to paste it.
import { parseJob } from './jobkey.mjs';
import dns from 'node:dns/promises';
import net from 'node:net';
const UA = { 'user-agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0 Safari/537.36' };
const ENT = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', ndash: '–', mdash: '—', bull: '•', hellip: '…' };
export const decode = (s) => String(s || '').replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e) => { try { return e[0] === '#' ? String.fromCodePoint(e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : +e.slice(1)) : ENT[e.toLowerCase()] ?? m; } catch { return m; } });
export const htmlText = (h) => decode(String(h || '').replace(/<(script|style|noscript|svg|header|footer|nav)\b[\s\S]*?<\/\1>/gi, ' ').replace(/<li[^>]*>/gi, '\n- ').replace(/<(br|\/p|\/div|\/h\d|\/li|\/ul)[^>]*>/gi, '\n').replace(/<[^>]+>/g, ' ')).replace(/[ \t\u00a0]+/g, ' ').replace(/\s*\n\s*/g, '\n').trim();

// Links come from a sheet other tools write to, so never follow one into this Mac or the home network.
const isPrivate = (ip) => net.isIPv6(ip) ? /^(::1?$|f[cd]|fe80|::ffff:(10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01]))\.)/i.test(ip) : /^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(ip);
export async function safeFetch(url, opt = {}) {
  for (let hop = 0, u = new URL(url); hop < 6; hop++) {
    if (!/^https?:$/.test(u.protocol)) throw new Error('not a web link');
    const host = u.hostname.replace(/^\[|\]$/g, '');
    const ips = net.isIP(host) ? [host] : (await dns.lookup(host, { all: true })).map((x) => x.address);
    if (ips.some(isPrivate)) throw new Error('that link points inside your own network');
    const r = await fetch(u, { headers: UA, ...opt, redirect: 'manual', signal: AbortSignal.timeout(20000) });
    if (r.status < 300 || r.status > 399 || !r.headers.get('location')) return r;
    u = new URL(r.headers.get('location'), u);
  }
  throw new Error('too many redirects');
}
async function getJson(u) {
  const r = await safeFetch(u); if (r.status === 404 || r.status === 410) return null;
  if (!r.ok) throw Object.assign(new Error(`${new URL(u).hostname} answered ${r.status}`), { status: r.status });
  return r.json();
}
const CLOSED = { closed: true };
async function fromApi(j) {
  const u = new URL(j.url);
  if (j.site === 'greenhouse' && j.org) { const d = await getJson(`https://boards-api${j.eu ? '.eu' : ''}.greenhouse.io/v1/boards/${j.org}/jobs/${j.id}`); return d ? { company: d.company_name, role: d.title, jd: htmlText(decode(d.content)) } : CLOSED; }
  if (j.site === 'lever') { const d = await getJson(`https://api${j.eu ? '.eu' : ''}.lever.co/v0/postings/${j.org}/${j.id}?mode=json`); return d ? { role: d.text, jd: [d.descriptionPlain, ...(d.lists || []).map((l) => `${l.text}\n${htmlText(l.content)}`), d.additionalPlain].filter(Boolean).join('\n\n') } : CLOSED; }
  if (j.site === 'ashby' && j.org) { const d = await getJson(`https://api.ashbyhq.com/posting-api/job-board/${encodeURIComponent(j.org)}?includeCompensation=true`); const p = d?.jobs?.find((x) => x.id === j.id.toLowerCase()); return p ? { role: p.title, jd: p.descriptionPlain } : null; }
  if (j.site === 'amazon') { const p = (await getJson(`https://www.amazon.jobs/en/search.json?base_query=${j.id}&result_limit=5`))?.jobs?.find((x) => String(x.id_icims) === j.id); return p ? { role: p.title, jd: [p.description, `Basic qualifications\n${p.basic_qualifications}`, `Preferred qualifications\n${p.preferred_qualifications}`].map(htmlText).join('\n\n') } : null; }
  if (j.site === 'microsoft') { const p = (await getJson(`https://apply.careers.microsoft.com/api/pcsx/position_details?position_id=${j.id}&domain=microsoft.com`))?.data; return p?.jobDescription ? { role: p.name, jd: htmlText(p.jobDescription) } : null; }
  if (j.site === 'workday') { const s = u.pathname.split('/').filter(Boolean); if (/^[a-z]{2}-[A-Z]{2}$/.test(s[0])) s.shift(); const p = (await getJson(`${u.origin}/wday/cxs/${j.org}/${s.shift()}/${s.join('/')}`))?.jobPostingInfo; return p?.jobDescription ? { role: p.title, jd: htmlText(p.jobDescription) } : null; }
  const sr = u.hostname === 'jobs.smartrecruiters.com' && u.pathname.match(/^\/([^/]+)\/(\d+)/);
  if (sr) { const p = await getJson(`https://api.smartrecruiters.com/v1/companies/${sr[1]}/postings/${sr[2]}`); return p?.jobAd ? { role: p.name, jd: Object.values(p.jobAd.sections || {}).map((x) => `${x.title || ''}\n${htmlText(x.text)}`).join('\n\n') } : CLOSED; }
  return null;
}
export function fromHtml(h) {
  for (const m of h.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)) {
    try { const p = [JSON.parse(m[1])].flat().flatMap((x) => x['@graph'] || x).find((x) => [x['@type']].flat().includes('JobPosting')); const t = htmlText(decode(p?.description)); if (t.length > 400) return { jd: t, role: p.title }; } catch { /* not JSON */ }
  }
  const t = htmlText(h);
  if (/(position|job|role|posting)[^.\n]{0,40}(no longer (available|open|accepting)|has been (filled|closed))|job not found/i.test(t.slice(0, 3000))) return CLOSED;
  // without structured data, only trust a page that reads like a posting
  return t.length > 1200 && /(qualifications|requirements|responsibilit|what you.ll|you will|about the role|experience (with|in))/i.test(t) ? { jd: t } : null;
}
export async function fetchJd(url) {
  const j = parseJob(url); if (!j) return null;
  const good = (x) => x && (x.closed || (x.jd || '').length > 300) ? { ...x, jd: (x.jd || '').slice(0, 30000) } : null;
  let busy = false; // the site is limiting visitors: stop there rather than push
  const a = good(await fromApi(j).catch((e) => { busy = e.status === 429; return null; })); if (a) return a;
  if (busy) return { busy };
  const r = await safeFetch(url).catch(() => null); if (!r) return null;
  if (r.status === 429) return { busy: true };
  if (r.status === 404 || r.status === 410) return CLOSED;
  return r.ok ? good(fromHtml(await r.text())) : null;
}
// Postings that rule out someone without citizenship, a green card, or sponsorship. Returns the sentence that says so.
const BLOCK = [/\b(must|required? to|need to|only)\b[^.\n]{0,60}\b(u\.?s\.? citizens?(hip)?|united states citizens?(hip)?|permanent residents?|green card)/i, /\b(u\.?s\.?|united states) citizenship\b[^.\n]{0,40}\b(required|necessary|mandatory)/i, /\b(active|obtain|maintain|hold|possess)\b[^.\n]{0,50}\b(security )?clearance\b/i, /\b(not|unable|cannot|can't|won't|doesn't|without|no)\b[^.\n]{0,50}\b(visa )?sponsor(ship|ing)?\b/i, /\bsponsorship\b[^.\n]{0,40}\b(not (available|offered|provided|possible)|unavailable)/i, /\bu\.?s\.? persons?\b/i];
export function eligibility(jd) {
  for (const s of jd.replace(/\b[Uu]\.[Ss]\.(?=\s*\w)/g, 'US').split(/\n|(?<=[.!?])\s+/)) if (BLOCK.some((re) => re.test(s)) && !/regardless of|without regard|discriminat|not required/i.test(s)) return s.trim().slice(0, 300);
  return '';
}

// Company and role from what a job page shows, for jobs that aren't in the sheet. Only a first guess; both can be edited.
export function pageJob({ url, title = '', h1 = '', site = '', company = '', role = '' }) {
  const t = decode(title).replace(/\s+/g, ' ').trim(), org = parseJob(url)?.org || '';
  const m = t.match(/^job application for (.+?) at (.+)$/i) || t.match(/^(.+?)\s+(?:@|at)\s+([^|–—-]+)/i) || t.match(/^(.+?)\s+[|–—-]\s+(.+?)(?:\s+[|–—-]\s+.*)?$/);
  const name = org && !/^\d+$/.test(org) ? org.replace(/[-_]+/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()) : '';
  return { company: String(company || (m?.[2] ?? '') || site || name).trim().slice(0, 90), role: String(role || (m?.[1] ?? '') || h1 || t).trim().slice(0, 140) };
}
