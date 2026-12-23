// Filling Status link (OS-34 part iah-sheet-link; Aaron: "We can use the filling
// sheet rather than the site as a reference"). Run: node tests/filling-status-test.mjs
// The Acquisitions app reads status, address, row id and last update over a
// service binding; the sheet's lockbox, seller and notes must never come back.
import { generateKeyPairSync } from 'node:crypto';
import { FillingStatus, fillingStatusRows, adminSearchIndex } from '../admin/worker.js';
import { makeSheet } from './iah-fixture.mjs';
import { _resetLayoutForTest } from '../admin/layout.js';

let fail = 0;
const eq = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`); };
const PEM = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
const env = { INTERNAL_TOOLS_SECRET: 'x', GCP_SA_EMAIL: 'fake@example.com', GCP_SA_PRIVATE_KEY: PEM, TELEGRAM_BOT_TOKEN: 'fake' };
const propRows = [
  { status: 'Available', address: '12 X St, Peoria, IL 61604', rowid: 'R-101', lastUpdate: '12/20/2026', seller: 'Kise LLC 309-555-0142', lockbox: '4321', notes: 'Tenant Maria Lopez 309-555-0199', zillow: 'https://zillow.example/12x' },
  { status: 'Off- market', address: '12 X St, Peoria, IL 61604', rowid: 'R-102', lastUpdate: '12/19/2026', seller: 'Other Owner', lockbox: '8765' },
  { status: 'Sold', address: '9 Oak Ave, Toledo, OH 43604', rowid: 'R-103', lastUpdate: '11/02/2026', lockbox: '1111' },
  { status: 'Under review', address: '7 Hidden Ln, Peoria, IL 61603', rowid: 'R-104', lastUpdate: '12/01/2026', seller: 'Nobody' },
  { status: 'Available', address: '', rowid: 'R-105', lastUpdate: '12/01/2026', lockbox: '2222' },
  { status: '', address: '3 Blank St, Peoria, IL 61605', rowid: 'R-106', lastUpdate: '' },
  { status: 'Pending', address: '5 Last Rd, Peoria, IL 61602', rowid: 'R-107', lastUpdate: '12/21/2026' },
];
let sheet = makeSheet({ propRows });
let reads = [];
const install = () => {
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url ?? String(input));
    if (url.hostname === 'oauth2.googleapis.com') return new Response(JSON.stringify({ access_token: 'fake' }));
    if (url.hostname === 'sheets.googleapis.com') { reads.push(url); return sheet.handle(url, init); }
    throw new Error(`test: refused ${url.hostname}${url.pathname}`);
  };
};
install();
const call = () => { _resetLayoutForTest(); return new FillingStatus({}, env).rows(); };

const r = await call();
eq('every row with an address, in sheet order; status and address as typed', r.rows.map((x) => [x.rowId, x.address, x.status]), [
  ['R-101', '12 X St, Peoria, IL 61604', 'Available'], ['R-102', '12 X St, Peoria, IL 61604', 'Off- market'],
  ['R-103', '9 Oak Ave, Toledo, OH 43604', 'Sold'], ['R-104', '7 Hidden Ln, Peoria, IL 61603', 'Under review'],
  ['R-106', '3 Blank St, Peoria, IL 61605', ''], ['R-107', '5 Last Rd, Peoria, IL 61602', 'Pending']]);
eq('id follows the site: shown rows get the slug, a duplicate address gets -1', r.rows.map((x) => x.id), ['12-x-st-peoria-il-61604', '12-x-st-peoria-il-61604-1', '9-oak-ave-toledo-oh-43604', null, null, '5-last-rd-peoria-il-61602']);
eq('last update comes through', r.rows.map((x) => x.lastUpdate), ['12/20/2026', '12/19/2026', '11/02/2026', '12/01/2026', '', '12/21/2026']);
eq('generatedAt is a timestamp', Number.isNaN(Date.parse(r.generatedAt)), false);
eq('same ids as the admin search index', Object.keys(adminSearchIndex([['h'], ...propRows.map((p) => [p.status, p.address])], 1, 0)), r.rows.filter((x) => x.id).map((x) => x.id));
const blob = JSON.stringify(r);
eq('no lockbox, seller, contact or note value is returned', ['4321', '8765', '1111', '2222', 'Kise', '309-555', 'Maria', 'Nobody', 'Other Owner', 'zillow'].filter((v) => blob.includes(v)), []);
eq('only the four columns are requested', reads.filter((u) => u.pathname.endsWith('values:batchGet')).at(-1).searchParams.getAll('ranges'), ['PROPERTIES!A1:A', 'PROPERTIES!D1:D', 'PROPERTIES!AH1:AH', 'PROPERTIES!I1:I']);

// Columns follow their tags: move Address and status and the rows still read right.
sheet = makeSheet({ propRows }); install();
const t = sheet.tabs[1440969658]; const swap = (a, b) => { for (const row of t.rows) [row[a], row[b]] = [row[b], row[a]]; [t.tags[a], t.tags[b]] = [t.tags[b], t.tags[a]]; };
swap(0, 3);
const moved = await call();
eq('moved columns: same rows by tag', moved.rows.map((x) => [x.rowId, x.address, x.status]), r.rows.map((x) => [x.rowId, x.address, x.status]));

// A failed read throws; it is never an empty list.
sheet = makeSheet({ propRows }); install();
globalThis.fetch = async (input) => { const url = new URL(typeof input === 'string' ? input : input.url ?? String(input)); return url.hostname === 'oauth2.googleapis.com' ? new Response(JSON.stringify({ access_token: 'fake' })) : new Response('quota', { status: 500 }); };
eq('Sheets down: throws', await call().then(() => 'returned', () => 'threw'), 'threw');
install();
eq('header only: throws, not an empty list', await (() => { sheet = makeSheet({ propRows: [] }); install(); return call().then(() => 'returned', () => 'threw'); })(), 'threw');
eq('pure: wrong shape throws', (() => { try { fillingStatusRows({ status: [], address: [], rowid: [], lastUpdate: [] }, 'x'); return 'returned'; } catch { return 'threw'; } })(), 'threw');
console.log(fail ? `\n${fail} failed` : '\nall passed');
process.exit(fail ? 1 : 0);
