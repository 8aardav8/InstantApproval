// Offline test: the admin Buyers list's ID thumbnails share one Dropbox sign-in (2026-12-28).
// Run: node tests/admin-id-photo-load-test.mjs   (scripts/deploy-worker.sh runs it too)
//
// Real incident, 2026-12-24 3:50 PM Pacific: the Buyers list asked for about 75 ID photos within a minute
// (/admin-id-photo), and 30 failed with a 500 together. Each request refreshed the Dropbox token on its own.
// Now one Worker instance shares the token and any refresh in flight; a failed refresh is not kept.
// The page side (docs/js/app.js loadAdminIdPhoto) asks a few at a time and retries once.
//
// Drives the real admin/worker.js with fake services only. Any unknown host throws. This repo is public: fake data only.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import worker from '../admin/worker.js';

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { if (ok) { pass++; console.log(`PASS ${name}`); } else { fail++; console.log(`FAIL ${name} ${detail}`); } };

const src = readFileSync(new URL('../admin/worker.js', import.meta.url), 'utf8');
const ADMIN = /const AARON_EMAIL = "([^"]+)"/.exec(src)[1];
const CLIENT = /const OAUTH_CLIENT_ID = "([^"]+)"/.exec(src)[1];
const FOLDER = /const DROPBOX_IDS_FOLDER = "([^"]+)"/.exec(src)[1];

globalThis.caches = { default: { match: async () => undefined, put: async () => {} } };
const w = { refreshes: 0, downloads: 0, refreshFails: false };
const env = { DROPBOX_APP_KEY: 'k', DROPBOX_APP_SECRET: 's', DROPBOX_REFRESH_TOKEN: 'refresh-test-1' };
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(typeof input === 'string' ? input : input.url);
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  if (url.hostname === 'oauth2.googleapis.com' && url.pathname === '/tokeninfo') return json({ aud: CLIENT, email: ADMIN, email_verified: 'true' });
  if (url.hostname === 'api.dropboxapi.com' && url.pathname === '/oauth2/token') {
    w.refreshes++;
    await new Promise((r) => setTimeout(r, 20)); // a refresh takes a moment, so concurrent requests overlap it
    return w.refreshFails ? json({ error: 'too_many_requests' }, 429) : json({ access_token: 'fake-dropbox', expires_in: 14400 });
  }
  if (url.hostname === 'content.dropboxapi.com' && url.pathname === '/2/files/download') {
    w.downloads++;
    const { path } = JSON.parse(init.headers['Dropbox-API-Arg']);
    return new Response('img', { status: 200, headers: { 'dropbox-api-result': JSON.stringify({ name: 'Example, Pat - 0101.jpg', path_lower: (FOLDER + '/example.jpg').toLowerCase(), id: path }) } });
  }
  throw new Error(`test: unexpected fetch ${url.hostname}${url.pathname}`);
};
const ask = (i, e = env) => worker.fetch(new Request('https://worker.example.com/admin-id-photo', {
  method: 'POST', headers: { Authorization: 'Bearer fake-id-token', 'Content-Type': 'application/json' }, body: JSON.stringify({ dropboxLink: `id:file${i}` }) }), e);

// 1. 75 thumbnails at once: one Dropbox sign-in, all 75 photos served
{
  const res = await Promise.all(Array.from({ length: 75 }, (_, i) => ask(i)));
  check('75 at once: all served', res.every((r) => r.status === 200), JSON.stringify(res.map((r) => r.status).filter((s) => s !== 200)));
  check('75 at once: one Dropbox sign-in', w.refreshes === 1, `got ${w.refreshes}`);
  check('75 at once: 75 downloads', w.downloads === 75, `got ${w.downloads}`);
  await Promise.all([ask(80), ask(81)]);
  check('later requests reuse the sign-in', w.refreshes === 1, `got ${w.refreshes}`);
}
// 2. a changed refresh token signs in afresh
{
  await ask(90, { ...env, DROPBOX_REFRESH_TOKEN: 'refresh-test-2' });
  check('new secret: new sign-in', w.refreshes === 2, `got ${w.refreshes}`);
}
// 3. a failed sign-in is not kept: the next request tries again
{
  const e3 = { ...env, DROPBOX_REFRESH_TOKEN: 'refresh-test-3' };
  w.refreshFails = true; const r1 = await ask(100, e3); w.refreshFails = false;
  check('failed sign-in: that photo fails with a 500', r1.status === 500, `got ${r1.status}`);
  const before = w.refreshes; const r2 = await ask(101, e3);
  check('failed sign-in is not kept: next request signs in and works', r2.status === 200 && w.refreshes === before + 1, `status ${r2.status}, refreshes +${w.refreshes - before}`);
}
// 4. the page asks at most 4 at a time and retries a 429 or 5xx once
{
  const app = readFileSync(new URL('../docs/js/app.js', import.meta.url), 'utf8');
  const a = app.indexOf('const ADMIN_ID_PHOTO_AT_ONCE'), b = app.indexOf('\n}\n', app.indexOf('async function loadAdminIdPhoto')) + 3;
  let active = 0, peak = 0, calls = 0; const failFirst = new Set(['id:file3']); const shown = [];
  const ctx = { console, URL: { createObjectURL: () => 'blob:x' }, getStoredAdminToken: () => 't', ADMIN_API_URL: 'X', setTimeout: (f) => setTimeout(f, 5),
    fetch: async (u, init) => { const link = JSON.parse(init.body).dropboxLink; calls++; active++; peak = Math.max(peak, active); await new Promise((r) => setTimeout(r, 5)); active--;
      if (failFirst.delete(link)) return { ok: false, status: 500 }; return { ok: true, status: 200, blob: async () => 'b' }; } };
  vm.runInNewContext(app.slice(a, b) + '\nthis.load = loadAdminIdPhoto;', ctx);
  await Promise.all(Array.from({ length: 20 }, (_, i) => { const img = { dataset: {}, set src(v) { shown.push(i); } }; return ctx.load(img, `id:file${i}`); }));
  check('page: never more than 4 at once', peak <= 4, `peak ${peak}`);
  check('page: a 500 is retried once and the photo shows', shown.length === 20 && calls === 21, `shown ${shown.length}, calls ${calls}`);
}
console.log(`${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
