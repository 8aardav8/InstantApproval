// Offline test: every site alert goes through admin/telegram.js sendAlert (2026-12-30).
// Run: node tests/telegram-alert-test.mjs   (scripts/deploy-worker.sh runs it too)
// Intent: a buyer's Reserve click alert was lost on 2026-12-29 with no trace (Telegram's answer was never read), and site
// alerts went to Aaron's own chat instead of the FILLING group (RULE-000199; Aaron 2026-12-30: "Move all to FILLING").
import { readFileSync, readdirSync } from 'node:fs';
import { sendAlert } from '../admin/telegram.js';

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { if (ok) { pass++; console.log(`PASS ${name}`); } else { fail++; console.log(`FAIL ${name} ${detail}`); } };
const errors = []; console.error = (...a) => errors.push(a.join(' '));
let tries = [], refuse = {}, boom = false;
globalThis.fetch = async (url, init) => {
  if (!String(url).startsWith('https://api.telegram.org/')) throw new Error('unexpected ' + url);
  const b = JSON.parse(init.body); tries.push(b);
  if (boom) throw new Error('network down');
  return new Response(refuse[b.chat_id] ? '{"ok":false}' : '{"ok":true}', { status: refuse[b.chat_id] ? 403 : 200 });
};
const env = { TELEGRAM_BOT_TOKEN: 't', FILLING_TELEGRAM_CHAT_ID: 'GROUP' };

check('1 goes to the FILLING group, once', (await sendAlert(env, 'hi', 'OWN')) === true && tries.length === 1 && tries[0].chat_id === 'GROUP' && tries[0].text === 'Worker\nhi');
check('1b the first line names the sender (Aaron 2026-10-12)', tries[0].text.split('\n')[0] === 'Worker');
tries = []; refuse = { GROUP: true };
check('2 group refuses: tried twice, then his own chat, marked', (await sendAlert(env, 'hi', 'OWN')) === true && tries.map((t) => t.chat_id).join() === 'GROUP,GROUP,OWN' && tries[2].text.startsWith("(Couldn't post this in the FILLING group.)"));
check('3 the refusals are logged', errors.filter((e) => e.includes('GROUP refused 403')).length === 2);
tries = []; refuse = { GROUP: true, OWN: true }; errors.length = 0;
check('4 nowhere accepted: false, and logged as NOT SENT', (await sendAlert(env, 'hi', 'OWN')) === false && errors.some((e) => e.includes('NOT SENT anywhere')));
tries = []; refuse = {}; boom = true; errors.length = 0;
let threw = false; try { await sendAlert(env, 'hi', 'OWN'); } catch { threw = true; }
check('5 a network failure never throws, and is logged', !threw && errors.some((e) => e.includes('failed: Error: network down')));
boom = false; tries = [];
check('6 no group id set: straight to his own chat', (await sendAlert({ TELEGRAM_BOT_TOKEN: 't' }, 'hi', 'OWN')) === true && tries.length === 1 && tries[0].chat_id === 'OWN');
check('7 no bot token: false, logged, nothing sent', (await sendAlert({}, 'hi', 'OWN')) === false && tries.length === 1);

// HQ app Inbox copy (Aaron 2027-01-01: "everything that was in telegram should be in the app"); Telegram stays the backup.
for (const mode of ['ok', 'throw', 'refuse']) {
  tries = []; refuse = {}; boom = false; const calls = [];
  const INBOX = { post: async (a) => { calls.push(a); if (mode === 'throw') throw new Error('down'); return mode === 'refuse' ? { ok: false, error: 'no' } : { ok: true }; } };
  const ok = await sendAlert({ ...env, INBOX }, 'Reserve click', 'OWN');
  check(`10 inbox ${mode}: Telegram still sent, one copy to filler without the Worker line`, ok === true && tries.length === 1 && calls.length === 1 && calls[0].chat === 'filler' && calls[0].text === 'Reserve click');
}

// Guard: no other file talks to Telegram directly, so a new alert can't skip the checks or the FILLING group.
const dir = new URL('../admin/', import.meta.url);
const direct = readdirSync(dir).filter((f) => f.endsWith('.js') && f !== 'telegram.js' && readFileSync(new URL(f, dir), 'utf8').includes('api.telegram.org'));
check('8 only admin/telegram.js calls Telegram', direct.length === 0, JSON.stringify(direct));
check('9 the group id is not in this public repo', !readdirSync(dir).some((f) => /-100\d{6,}|-55\d{8}/.test(readFileSync(new URL(f, dir), 'utf8'))));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
