// Offline test for the ID choices on a buyer's ID picker (TASK-001078, 2026-12-28):
// /admin/id-file-co-buyer links a Buyer IDs file as a co-buyer's ID, /admin/id-file-skip
// moves it to Buyer IDs/Skipped. Drives the real admin/worker.js with fake services only.
// Any unknown host throws. This repo is public: fake data only.
// Run: node tests/id-file-choices-test.mjs
import { readFileSync } from 'node:fs';
import { generateKeyPairSync } from 'node:crypto';
import worker from '../admin/worker.js';
import { PRIVATE_SHEET_ID } from '../admin/layout.js';

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { if (ok) { pass++; console.log(`PASS ${name}`); } else { fail++; console.log(`FAIL ${name} ${detail}`); } };
const src = readFileSync(new URL('../admin/worker.js', import.meta.url), 'utf8');
const ADMIN = /const AARON_EMAIL = "([^"]+)"/.exec(src)[1];
const CLIENT = /const OAUTH_CLIENT_ID = "([^"]+)"/.exec(src)[1];
const IDS = /const DROPBOX_IDS_FOLDER = "([^"]+)"/.exec(src)[1];
const PEM = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
const env = { GCP_SA_EMAIL: 'fake@example.com', GCP_SA_PRIVATE_KEY: PEM, DROPBOX_APP_KEY: 'k', DROPBOX_APP_SECRET: 's', DROPBOX_REFRESH_TOKEN: 'r' };
const FILE = `${IDS}/Quo 0123 2026-12-28 0900 abc123-1.jpg`;

function world({ cells = ['', ''], ocrName = 'Jordan Sample', authorized = true } = {}) {
  const w = { puts: [], moves: [] };
  w.fetch = async (input, init = {}) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (url.hostname === 'oauth2.googleapis.com' && url.pathname === '/tokeninfo') return json(authorized ? { aud: CLIENT, email: ADMIN, email_verified: 'true' } : { aud: CLIENT, email: 'someone@example.com', email_verified: 'true' });
    if (url.hostname === 'oauth2.googleapis.com' || (url.hostname === 'api.dropboxapi.com' && url.pathname === '/oauth2/token')) return json({ access_token: 'fake' });
    if (url.hostname === 'api.dropboxapi.com' && url.pathname === '/2/files/get_metadata') return json({ id: 'id:file7' });
    if (url.hostname === 'api.dropboxapi.com' && url.pathname === '/2/files/move_v2') { const b = JSON.parse(init.body); w.moves.push(b); return json({ metadata: { path_display: b.to_path } }); }
    if (url.hostname === 'sheets.googleapis.com') {
      const id = url.pathname.split('/')[3];
      const range = decodeURIComponent(url.pathname.split('/values/')[1] || '');
      if (range.startsWith("'ID OCR Cache'")) {
        if (id !== PRIVATE_SHEET_ID) return json({ error: { code: 400 } }, 400);
        return json({ values: [['File ID', 'File Name', 'OCR Text', 'ID Name'], ['id:file7', 'x.jpg', '', ocrName]] });
      }
      if (range === 'App: Logins!D:D') return json({ values: [['Phone'], ['+16185550000'], ['+16185550123']] });
      if (url.pathname.endsWith(':batchGet')) return json({ valueRanges: cells.map((c) => (c ? { values: [[c]] } : {})) });
      if (init.method === 'PUT') { w.puts.push({ range, values: JSON.parse(init.body).values }); return json({}); }
      throw new Error(`test: unexpected Sheet call ${url.pathname}`);
    }
    throw new Error(`test: refused network call to ${url.hostname}${url.pathname}`);
  };
  return w;
}
async function post(w, path, body) {
  globalThis.fetch = w.fetch;
  const res = await worker.fetch(new Request(`https://worker.example.com${path}`, { method: 'POST', headers: { Authorization: 'Bearer fake-id-token', 'Content-Type': 'application/json' }, body: JSON.stringify(body) }), env);
  return { status: res.status, body: await res.json().catch(() => ({})) };
}

{ // no co-buyer yet: slot 1 gets the name read off the ID and the file
  const w = world();
  const r = await post(w, '/admin/id-file-co-buyer', { phone: '+16185550123', dropboxPath: FILE });
  check('co-buyer: empty slots -> slot 1', r.status === 200 && r.body.slot === 1, JSON.stringify(r.body));
  check('co-buyer: writes OCR name and the file ref', w.puts.length === 1 && /^Jordan Sample \|\s*\|\s*\| id:file7$/.test(w.puts[0].values[0][0]), JSON.stringify(w.puts));
}
{ // slot 1 has a co-buyer without an ID: keeps their details, adds the ID
  const w = world({ cells: ['Casey Example | casey@example.com | +16185550999 | ', ''] });
  const r = await post(w, '/admin/id-file-co-buyer', { phone: '+16185550123', dropboxPath: FILE });
  check('co-buyer: fills the existing co-buyer missing an ID', r.status === 200 && r.body.slot === 1 && w.puts[0].values[0][0] === 'Casey Example | casey@example.com | +16185550999 | id:file7', JSON.stringify(w.puts));
}
{ // slot 1 already has an ID: slot 2 is used, slot 1 untouched
  const w = world({ cells: ['Casey Example | | | id:other', ''] });
  const r = await post(w, '/admin/id-file-co-buyer', { phone: '+16185550123', dropboxPath: FILE });
  check('co-buyer: never overwrites a co-buyer ID -> slot 2', r.body.slot === 2 && w.puts.length === 1, JSON.stringify(r.body));
}
{
  const w = world({ cells: ['A | | | id:1', 'B | | | id:2'] });
  const r = await post(w, '/admin/id-file-co-buyer', { phone: '+16185550123', dropboxPath: FILE });
  check('co-buyer: both slots have IDs -> 409, nothing written', r.status === 409 && w.puts.length === 0, JSON.stringify(r));
}
{
  const w = world();
  const r = await post(w, '/admin/id-file-co-buyer', { phone: '+16185550123', dropboxPath: '/elsewhere/x.jpg' });
  check('co-buyer: refuses a file outside Buyer IDs', r.status === 400 && w.puts.length === 0);
}
{
  const w = world({ authorized: false });
  const r = await post(w, '/admin/id-file-co-buyer', { phone: '+16185550123', dropboxPath: FILE });
  check('co-buyer: refuses anyone but Aaron', r.status === 403 && w.puts.length === 0, String(r.status));
}
{ // skip moves into Buyer IDs/Skipped
  const w = world();
  const r = await post(w, '/admin/id-file-skip', { dropboxPath: FILE });
  check('skip: moved to Buyer IDs/Skipped', r.status === 200 && w.moves.length === 1 && w.moves[0].to_path === `${IDS}/Skipped/Quo 0123 2026-12-28 0900 abc123-1.jpg` && w.moves[0].autorename === true, JSON.stringify(w.moves));
}
{
  const w = world();
  const r1 = await post(w, '/admin/id-file-skip', { dropboxPath: `${IDS}/Skipped/y.jpg` });
  const r2 = await post(w, '/admin/id-file-skip', { dropboxPath: '/elsewhere/y.jpg' });
  check('skip: refuses subfolders and other folders', r1.status === 400 && r2.status === 400 && w.moves.length === 0);
}
{
  const w = world({ authorized: false });
  const r = await post(w, '/admin/id-file-skip', { dropboxPath: FILE });
  check('skip: refuses anyone but Aaron', r.status === 403 && w.moves.length === 0, String(r.status));
}
console.log(`\n${pass}/${pass + fail} passed`);
if (fail) process.exit(1);
