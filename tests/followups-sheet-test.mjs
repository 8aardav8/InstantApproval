// Guard (OS-81 part site-key, Aaron 2026-12-23: keep the Filling Sheet's other editor away from site data):
// missed calls and unanswered texts go to the IAH Follow-ups sheet, never the Agent System Database the
// site key cannot reach. Run: node tests/followups-sheet-test.mjs
import crypto from 'node:crypto';
import worker from '../admin/worker.js';
let fails = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) fails++; };
const FOLLOWUPS = '1OAWAIqQ9jBQiBnBqoqYQRoUBCqIUINe8BcDhr6GhFQI', OLD_DB = '1iFhl222SMp9S2tBuFzroLJWK7z5KU21kpjKbtjU3RJo';

const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
const calls = [];
globalThis.fetch = async (url, init = {}) => {
  url = String(url); calls.push({ url, method: init.method || 'GET', body: init.body });
  if (url.startsWith('https://oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 't', expires_in: 3600 }));
  if (url.includes(':append')) return new Response('{}');
  return new Response('{}', { status: 500 }); // layout lookups fail: the tab's standard order is used
};
const secret = Buffer.from('followups-secret').toString('base64');
const key = await crypto.subtle.importKey('raw', Buffer.from(secret, 'base64'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
const body = JSON.stringify({ type: 'message.received', data: { object: { from: '+13135550100', text: 'Is it still available?', phoneNumberId: 'PNx' } } });
const ts = String(Date.now());
const sig = Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${body}`))).toString('base64');
const req = new Request('https://x.workers.dev/quo-triage-webhook', { method: 'POST', headers: { 'openphone-signature': `hmac;1;${ts};${sig}`, 'content-type': 'application/json' }, body });
const env = { QUO_TRIAGE_CALLS_SECRET: secret, QUO_TRIAGE_SECRET: secret, GCP_SA_EMAIL: 'site@example.iam.gserviceaccount.com', GCP_SA_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }), BUYERS_KV: { get: async () => null, put: async () => {} } };
const res = await worker.fetch(req, env, { waitUntil() {}, passThroughOnException() {} });
const appends = calls.filter((c) => c.url.includes(':append'));
check(res.status === 200, `webhook answers 200 (${res.status})`);
check(appends.length === 1 && appends[0].url.includes(`/spreadsheets/${FOLLOWUPS}/`), 'the unanswered text is appended to the IAH Follow-ups sheet');
check(!calls.some((c) => c.url.includes(OLD_DB)), 'nothing is sent to the Agent System Database');
check(appends[0] && JSON.parse(appends[0].body).values[0].slice(1, 4).join('|') === 'Unreplied Text|+13135550100|Is it still available?', 'the row carries type, contact and text');
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
