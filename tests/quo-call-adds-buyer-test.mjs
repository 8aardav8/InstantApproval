// Guard (2026-12-16): Aaron "spoke with Brittany on Quo and she's not appearing
// on the buyers page". She had only called; only a text or a site sign-in
// added a buyer row. Now an incoming call on the Filling line adds the caller
// (after Quo has its answer) when it was answered or left a voicemail (Aaron,
// pop-up: "Answered or if they leave a voicemail."). Calls on other lines,
// outgoing calls and missed calls with no voicemail add no one. Run: node tests/quo-call-adds-buyer-test.mjs
import worker, { fillingCaller, callCountsAsBuyerContact } from '../admin/worker.js';
let fails = 0;
const check = (ok, msg) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${msg}`); if (!ok) fails++; };
const FILL = 'PN6pbOQwqH';

check(fillingCaller({ phoneNumberId: FILL, direction: 'incoming', participants: ['+13135550100', '+16184184180'] }) === '+13135550100', 'incoming Filling call: the caller, not the Filling number');
check(fillingCaller({ phoneNumberId: FILL, direction: 'incoming', participants: ['+16184184180', '(313) 555-0100'] }) === '+13135550100', 'order and format of participants do not matter');
check(fillingCaller({ phoneNumberId: FILL, direction: 'incoming', from: '+13135550100', participants: [] }) === '+13135550100', 'uses "from" when present');
check(fillingCaller({ phoneNumberId: FILL, direction: 'outgoing', participants: ['+13135550100', '+16184184180'] }) === null, 'outgoing call (Aaron ringing someone): no one added');
check(fillingCaller({ phoneNumberId: 'PNother', direction: 'incoming', participants: ['+13135550100', '+15555550199'] }) === null, 'call on another Quo line: no one added');
check(fillingCaller({ phoneNumberId: FILL, direction: 'incoming', participants: ['+13135550100', '+13135550111'] }) === null, 'two unknown numbers: no guess');

// Answered or voicemail, from the live Quo shapes seen 2026-12-16.
const quoFake = (vm) => { let asked = 0; return { fn: async (u) => { const url = String(u);
  if (url.includes('/call-voicemails/')) { asked++; const ok = typeof vm === 'function' ? vm(asked) : vm; return new Response(JSON.stringify(ok ? { data: { status: 'completed' } } : { message: 'Call voicemail not found' }), { status: ok ? 200 : 404 }); }
  if (url.includes('/calls/')) return new Response(JSON.stringify({ data: { answeredAt: null } }), { status: 200 });
  throw new Error('unexpected ' + url); }, asked: () => asked }; };
const qenv = { QUO_API_KEY: 'k' };
{ const q = quoFake(false); globalThis.fetch = q.fn; check(await callCountsAsBuyerContact(qenv, { id: 'AC1', answeredAt: '2026-12-16T15:41:48Z' }, 1) === true && q.asked() === 0, 'answered call counts, no voicemail lookup'); }
{ const q = quoFake(true); globalThis.fetch = q.fn; check(await callCountsAsBuyerContact(qenv, { id: 'AC2', answeredAt: null }, 1) === true, 'missed call with a voicemail counts'); }
{ const q = quoFake((n) => n === 3); globalThis.fetch = q.fn; check(await callCountsAsBuyerContact(qenv, { id: 'AC3', answeredAt: null }, 1) === true && q.asked() === 3, 'voicemail still saving at first, found on the 3rd ask'); }
{ const q = quoFake(false); globalThis.fetch = q.fn; check(await callCountsAsBuyerContact(qenv, { id: 'AC4', answeredAt: null }, 1) === false && q.asked() === 3, 'missed call, no voicemail: does not count (asked 3 times)'); }
{ const q = quoFake(true); globalThis.fetch = q.fn; check(await callCountsAsBuyerContact(qenv, { id: 'AC5' }, 1) === true, 'webhook without answeredAt: looks the call up, then the voicemail'); }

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
