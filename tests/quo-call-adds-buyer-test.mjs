// Guard (2026-12-16): Aaron "spoke with Brittany on Quo and she's not appearing
// on the buyers page". She had only called; only a text or a site sign-in
// added a buyer row. Now an incoming call on the Filling line adds the caller
// (after Quo has its answer), answered or missed (Aaron 2026-12-16: "I think
// we should include all missed calls"). Calls on other lines and outgoing
// calls add no one. Run: node tests/quo-call-adds-buyer-test.mjs
import worker, { fillingCaller } from '../admin/worker.js';
let fails = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) fails++; };
const FILL = 'PN6pbOQwqH';

check(fillingCaller({ phoneNumberId: FILL, direction: 'incoming', participants: ['+13135550100', '+16184184180'] }) === '+13135550100', 'incoming Filling call: the caller, not the Filling number');
check(fillingCaller({ phoneNumberId: FILL, direction: 'incoming', participants: ['+16184184180', '(313) 555-0100'] }) === '+13135550100', 'order and format of participants do not matter');
check(fillingCaller({ phoneNumberId: FILL, direction: 'incoming', from: '+13135550100', participants: [] }) === '+13135550100', 'uses "from" when present');
check(fillingCaller({ phoneNumberId: FILL, direction: 'outgoing', participants: ['+13135550100', '+16184184180'] }) === null, 'outgoing call (Aaron ringing someone): no one added');
check(fillingCaller({ phoneNumberId: 'PNother', direction: 'incoming', participants: ['+13135550100', '+15555550199'] }) === null, 'call on another Quo line: no one added');
check(fillingCaller({ phoneNumberId: FILL, direction: 'incoming', participants: ['+13135550100', '+13135550111'] }) === null, 'two unknown numbers: no guess');

// End to end: answers at once, the buyer work goes to ctx.waitUntil.
// Every request first loads the Sheet's column map (existing behavior; cached
// in real use). Load it once with outside calls failing fast, then make every
// outside call hang, so only the new buyer work is being timed.
let hang = false;
globalThis.fetch = () => hang ? new Promise(() => {}) : Promise.reject(new Error('offline'));
const secret = Buffer.from('calls-secret').toString('base64');
async function signed(body) {
  const ts = String(Date.now());
  const key = await crypto.subtle.importKey('raw', Buffer.from(secret, 'base64'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = Buffer.from(await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${ts}.${JSON.stringify(body)}`))).toString('base64');
  return new Request('https://x.workers.dev/quo-triage-webhook', { method: 'POST', headers: { 'openphone-signature': `hmac;1;${ts};${sig}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
}
const env = { QUO_TRIAGE_CALLS_SECRET: secret, BUYERS_KV: { get: async () => null, put: async () => {} } };
await worker.fetch(await signed({ type: 'call.completed', data: { object: { phoneNumberId: 'PNother', direction: 'outgoing' } } }), env, { waitUntil() {} });
hang = true;
for (const [name, obj, want] of [
  ['incoming answered call on Filling', { phoneNumberId: FILL, direction: 'incoming', status: 'completed', createdAt: '2026-12-16T15:41:24Z', participants: ['+13135550100', '+16184184180'] }, 1],
  ['missed call on Filling, no voicemail', { phoneNumberId: FILL, direction: 'incoming', status: 'no-answer', createdAt: '2026-12-16T15:41:24Z', participants: ['+13135550100', '+16184184180'] }, 1],
  ['outgoing call on Filling', { phoneNumberId: FILL, direction: 'outgoing', status: 'completed', createdAt: '2026-12-16T15:41:24Z', participants: ['+13135550100', '+16184184180'] }, 0],
]) {
  const waited = []; const ctx = { waitUntil: (p) => waited.push(p), passThroughOnException() {} };
  const t0 = Date.now();
  const res = await Promise.race([worker.fetch(await signed({ type: 'call.completed', data: { object: obj } }), env, ctx), new Promise((r) => setTimeout(() => r(null), 2000))]);
  const ms = Date.now() - t0;
  check(res && res.status === 200 && ms < 500, `${name}: answers 200 in ${ms}ms while Sheets/Quo hang`);
  check(waited.length === want, `${name}: ${want ? 'buyer work handed to ctx.waitUntil' : 'no buyer work'} (${waited.length})`);
}
console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
