// An in-memory Google Sheet that understands the few requests sheet.js makes.
const val = (c) => c?.userEnteredValue?.stringValue ?? (c?.userEnteredValue?.numberValue !== undefined ? (c.userEnteredFormat ? new Date(Date.UTC(1899, 11, 30) + c.userEnteredValue.numberValue * 864e5).toISOString().slice(0, 10) : String(c.userEnteredValue.numberValue)) : '');
export function fakeSheet(tabs) {
  const T = Object.entries(tabs).map(([title, rows], i) => ({ title, id: i * 10, rows: rows.map((r) => r.map((v) => ({ userEnteredValue: { stringValue: String(v) } }))), rowCount: rows.length + 1 }));
  const by = (id) => T.find((t) => t.id === id), F = { posts: 0, before: null, text: (title) => T.find((t) => t.title === title).rows.map((r) => r.map(val)), rows: (title) => T.find((t) => t.title === title).rows };
  F.request = async (method, url, data) => {
    if (method === 'GET' && url.startsWith('/values:batchGet')) return { valueRanges: [...new URLSearchParams(url.split('?')[1]).getAll('ranges')].map((r) => ({ values: F.text(r.match(/^'(.*)'!/)[1]) })) };
    if (method === 'GET' && url.includes('rowData')) { const m = decodeURIComponent(url).match(/'(.*)'!A(\d+)/); return { sheets: [{ data: [{ rowData: [{ values: structuredClone(T.find((t) => t.title === m[1]).rows[m[2] - 1]) }] }] }] }; }
    if (method === 'GET') { const o = { sheets: T.map((t) => ({ properties: { title: t.title, sheetId: t.id, gridProperties: { rowCount: t.rowCount } } })) }; F.before?.(F); return o; }
    F.posts++;
    for (const q of data.requests) {
      if (q.appendDimension) by(q.appendDimension.sheetId).rowCount += q.appendDimension.length;
      if (q.deleteDimension) { const r = q.deleteDimension.range; by(r.sheetId).rows.splice(r.startIndex, r.endIndex - r.startIndex); }
      if (q.insertDimension) by(q.insertDimension.range.sheetId).rows.splice(q.insertDimension.range.startIndex, 0, []);
      if (q.updateCells) { const s = q.updateCells.start, t = by(s.sheetId); if (s.rowIndex >= t.rowCount) throw new Error('past the end'); while (t.rows.length <= s.rowIndex) t.rows.push([]); t.rows[s.rowIndex] = structuredClone(q.updateCells.rows[0].values); }
    }
    return {};
  };
  return F;
}
