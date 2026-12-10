// Missed calls must be saved wherever the follow-ups tab and its columns are now, and still be saved when the lookup fails (L94, 2026-12-10).
import { followupTarget } from '../admin/followups.js';
let fails = 0; const check = (ok, m) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${m}`); if (!ok) fails++; };
const keys = ['timestamp', 'type', 'contact', 'summary', 'nextSteps', 'status', 'phoneNumberId'], vals = ['t', 'Missed Call', '+15555550123', 'sum', '', 'Open', 'PN1'];
const meta = (title, order) => ({ sheets: [{ properties: { sheetId: 1577111534, title }, data: [{ columnMetadata: order.map((k) => (k ? { developerMetadata: [{ metadataKey: `db.1577111534.${k}` }] } : {})) }] }] });
const say = (body, status = 200) => { globalThis.fetch = async () => new Response(JSON.stringify(body), { status }); };
say(meta('Pending Follow-ups', keys)); let r = await followupTarget('x', 'y', vals);
check(r.range === "'Pending Follow-ups'!A:G" && r.row.join() === vals.join(), 'standard layout: same row as before');
say(meta("Aaron's calls", ['status', null, ...keys.filter((k) => k !== 'status')])); r = await followupTarget('x', 'y', vals);
check(r.range === "'Aaron''s calls'!A:H" && r.row[0] === 'Open' && r.row[1] === '' && r.row[3] === 'Missed Call' && r.row[7] === 'PN1', 'renamed tab, moved column: each value in its own column');
for (const [n, b, s] of [['refused', {}, 403], ['tab gone', { sheets: [] }, 200], ['tag missing', meta('P', keys.slice(1)), 200]]) { say(b, s); r = await followupTarget('x', 'y', vals); check(r.range === 'Pending Follow-ups!A:G' && r.row === vals, `lookup ${n}: falls back, row still saved`); }
console.log(fails ? `${fails} failed` : 'all passed'); process.exit(fails ? 1 : 0);
