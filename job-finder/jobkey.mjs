// Job identity. Same key = same job, whatever the URL form.
const TRACK = /^(utm_.*|gh_src|lever-source.*|lever-origin|source|src|ref|referrer|refid|trk.*|fbclid|gclid|mc_.*|jr_id|iis|iisn|ashby_source|_ga)$/i;
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';

export function normalizeUrl(raw) {
  let u;
  try { u = new URL(String(raw).trim()); } catch { return null; }
  if (!/^https?:$/.test(u.protocol)) return null;
  const q = [...u.searchParams].filter(([k]) => !TRACK.test(k)).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const qs = q.length ? '?' + new URLSearchParams(q) : '';
  const path = u.pathname.replace(/\/+$/, '').replace(/\/(apply|application)$/i, '');
  return `https://${u.hostname.toLowerCase().replace(/^www\./, '')}${path}${qs}`;
}

// -> { site, org, id, key, url } ; site is null when we only have a normalized URL
export function parseJob(raw) {
  const url = normalizeUrl(raw);
  if (!url) return null;
  const u = new URL(url); const h = u.hostname; const p = u.pathname; let m;
  const hit = (site, org, id, extra = {}) => ({ site, org, id, key: `${site}:${id}`.toLowerCase(), url, ...extra });
  if (h === 'jobs.ashbyhq.com' && (m = p.match(new RegExp(`^/([^/]+)/(${UUID})`, 'i')))) return hit('ashby', decodeURIComponent(m[1]), m[2]);
  if (/^(boards|job-boards)(\.eu)?\.greenhouse\.io$/.test(h)) {
    const eu = h.includes('.eu.');
    if ((m = p.match(/^\/([^/]+)\/jobs\/(\d+)/))) return hit('greenhouse', m[1], m[2], { eu });
    if (p.startsWith('/embed/job_app') && u.searchParams.get('token')) return hit('greenhouse', u.searchParams.get('for'), u.searchParams.get('token'), { eu });
  }
  if (/^jobs(\.eu)?\.lever\.co$/.test(h) && (m = p.match(new RegExp(`^/([^/]+)/(${UUID})`, 'i')))) return hit('lever', m[1], m[2], { eu: h.includes('.eu.') });
  if (/^\d+$/.test(u.searchParams.get('gh_jid') || '')) return hit('greenhouse', null, u.searchParams.get('gh_jid'), { embedded: true });
  if (new RegExp(`^${UUID}$`, 'i').test(u.searchParams.get('ashby_jid') || '')) return hit('ashby', null, u.searchParams.get('ashby_jid'), { embedded: true });
  if (h.endsWith('.myworkdayjobs.com') && (m = p.match(/_([A-Za-z0-9-]+)$/))) { const t = h.split('.')[0]; return { ...hit('workday', t, m[1]), key: `workday:${t}:${m[1].replace(/-\d$/, '')}`.toLowerCase() }; }
  if (h.endsWith('amazon.jobs') && (m = p.match(/\/jobs\/(\d+)/))) return hit('amazon', 'amazon', m[1]);
  if (h === 'atoz.amazon' && (m = p.match(/\/jobs\/job\/(\d+)/))) return hit('amazon', 'amazon', m[1]); // same ids as amazon.jobs
  if (h === 'apply.careers.microsoft.com' && (m = p.match(/^\/careers\/job\/(\d+)/)?.[1] || (/^\d+$/.test(u.searchParams.get('pid') || '') && u.searchParams.get('pid')))) return { ...hit('microsoft', 'microsoft', m), key: `url:apply.careers.microsoft.com/careers/job/${m}` };
  if (h === 'news.ycombinator.com' && u.searchParams.get('id')) return hit('hn', null, u.searchParams.get('id'));
  return { site: null, org: null, id: null, key: `url:${url.replace(/^https:\/\//, '').toLowerCase()}`, url };
}

const LEVEL = new Set('i ii iii iv 1 2 3 4 new grad graduate early career entry level junior associate university campus hire remote hybrid us usa'.split(' '));
export const normText = (s) => String(s || '').toLowerCase().normalize('NFKD').replace(/\([^)]*\)/g, ' ').replace(/[^a-z0-9+#]+/g, ' ').trim();
export const normCompany = (s) => normText(s).replace(/\b(inc|llc|ltd|corp|corporation|co|technologies|technology|labs?|the)\b/g, ' ').replace(/\s+/g, ' ').trim();
export const roleTokens = (s) => new Set(normText(String(s || '').replace(/\bswe\b/i, 'software engineer')).split(' ').filter((t) => t && !LEVEL.has(t)));
export const levelOf = (s) => { const m = String(s || '').match(/\b(iii|ii|iv|i|[1-4])\b(?!.*\b(iii|ii|iv|i|[1-4])\b)/i); return m ? { i: 1, ii: 2, iii: 3, iv: 4 }[m[1].toLowerCase()] || +m[1] : 0; };
// Same company and one role title contained in the other. Only a hint when both jobs have different ATS ids.
export function sameRole(a, b) {
  const ca = normCompany(a.company), cb = normCompany(b.company);
  if (!ca || ca !== cb) return false;
  const la = levelOf(a.role), lb = levelOf(b.role);
  if (la && lb && la !== lb) return false;
  const A = roleTokens(a.role), B = roleTokens(b.role);
  if (!A.size || !B.size) return false;
  const [s, l] = A.size <= B.size ? [A, B] : [B, A];
  return [...s].every((t) => l.has(t));
}
