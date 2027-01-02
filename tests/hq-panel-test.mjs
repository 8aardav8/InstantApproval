// HQ Inbox appointment panel (admin/hq-panel.js + the HqPanel entrypoint), 2027-01-02.
// Run: node tests/hq-panel-test.mjs   (scripts/deploy-worker.sh runs it too)
// Fake Sheets only; Quo must never be called, and a text that waits for approval goes to Telegram.
// The notifier's copy of apptRef is checked against this one by the notifier's own test (it lives outside this repo).
import { generateKeyPairSync } from 'node:crypto';
import { HqPanel } from '../admin/worker.js';
import { apptRef, findAppt, buildPanel, planAct, stageAfterShown, REF_RE } from '../admin/hq-panel.js';
import { makeSheet, cell, LOGINS_GID } from './iah-fixture.mjs';
import { _resetLayoutForTest } from '../admin/layout.js';

let fail = 0;
const eq = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`); };
const PEM = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
const env = { GCP_SA_EMAIL: 'fake@example.com', GCP_SA_PRIVATE_KEY: PEM, TELEGRAM_BOT_TOKEN: 'fake', QUO_API_KEY: 'fake' };
const ymd = (d) => new Date(Date.now() + d * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
const today = ymd(0), soon = ymd(3), later = ymd(9), past = ymd(-5), idExp = ymd(40);
const STAGES = ['First Contact', 'ID Verified', 'Showing Scheduled', 'First Showing Done', 'Multiple Showings', 'Deposit Received', 'Full Down Received', 'Buyer', 'Multiple Buyer'];

// ---------- pure parts ----------
const A = '12 Fake St, Peoria, IL 61604', P = '+13095550100';
const ref = await apptRef(P, A);
eq('ref shape', REF_RE.test(ref), true);
eq('ref ignores case and extra spaces in the address', await apptRef(P, '  12 fake st,   Peoria, IL 61604 '), ref);
eq('ref differs by phone', (await apptRef('+13095550101', A)) === ref, false);
const buyers = [{ row: 2, phone: P, name: 'Pat Buyer', idLink: 'https://dropbox.example/id.jpg', idExp: idExp, stage: 'ID Verified', cells: [`${A} | ${past} | `, `${A} | ${later} | `, `${A} | ${soon} | Canceled`, `Other Rd | ${soon} | `] }];
const found = await findAppt(buyers, ref, today);
eq('the next showing that is not canceled wins', [found.slot, found.date], [2, later]);
const onlyPast = await findAppt([{ ...buyers[0], cells: [`${A} | ${past} | `] }], ref, today);
eq('no upcoming one: the latest past one', [onlyPast.slot, onlyPast.date], [1, past]);
eq('unknown ref: null', await findAppt(buyers, 'appt:0000000000000000', today), null);
const panel = buildPanel(found, { lockbox: '4321', today });
eq('12 facts at most', panel.facts.length <= 12, true);
eq('lockbox is a copyable fact', panel.facts.find((f) => f.label === 'Lockbox'), { label: 'Lockbox', value: '4321', copy: true });
// System Security condition 1: ID status words only, no image, link, number, birth date or expiry date.
eq('ID: status words only', panel.facts.find((f) => f.label === 'ID').value, 'Verified ✅');
eq('no ID: says so', buildPanel({ ...found, idLink: '' }, { lockbox: '', today }).facts.find((f) => f.label === 'ID').value, 'Not verified ❌');
eq('expired ID flagged, no date', buildPanel({ ...found, idExp: past }, { lockbox: '', today }).facts.find((f) => f.label === 'ID').value, 'Verified, but the ID has expired ⚠️');
const noLink = JSON.stringify({ ...panel, link: '' });
eq('panel: no URL, data: or image field apart from the one link', /https?:|data:|dropbox|\.jpe?g|\.png|\.heic|idLink/i.test(noLink), false);
eq('panel: the ID expiry date never shows', JSON.stringify(panel).includes(idExp), false);
eq('link opens the buyer page', panel.link, `https://instantapprovalhomes.com/#buyer/${encodeURIComponent(P)}`);
eq('two controls: outcome select and reschedule date picker', panel.actions.map((a) => [a.id, a.kind, a.value]), [['outcome', 'select', 'none'], ['reschedule', 'date', later]]);
// System Security condition 4: the control says before the tap whether the buyer gets a text.
const auto = buildPanel(found, { lockbox: '', today, modes: { showing_completed: 'Auto', appointment_canceled: 'Auto', appointment_booked: 'Auto' } });
eq('Auto: both controls say they will text the buyer', auto.actions.map((a) => (a.confirm.match(/This will text the buyer/g) || []).length), [2, 1]);
eq('Approve (default): says it goes to you for approval', panel.actions.every((a) => /to approve in FILLING; nothing goes to the buyer/.test(a.confirm)), true);
eq('Off: says no text', /No text to the buyer/.test(buildPanel(found, { lockbox: '', today, modes: { appointment_booked: 'Off' } }).actions[1].confirm), true);
eq('no control mentions email', JSON.stringify(auto.actions).toLowerCase().includes('email'), false);
eq('past showing: blank outcome reads No-show', buildPanel(onlyPast, { lockbox: '', today }).actions[0].options[0].label, 'No-show');
eq('outcome: unknown choice refused', planAct(found, panel, 'outcome', 'Sold', today), { error: 'unknown choice' });
eq('outcome: same as now is no change', planAct(found, panel, 'outcome', 'none', today), { same: true });
eq('outcome: shown', planAct(found, panel, 'outcome', 'Completed', today), { date: later, status: 'Completed' });
eq('reschedule: time part dropped', planAct(found, panel, 'reschedule', `${soon}T15:30`, today), { date: soon, status: '' });
eq('reschedule: past date refused', planAct(found, panel, 'reschedule', past, today), { error: 'that date has passed' });
eq('reschedule: junk refused', planAct(found, panel, 'reschedule', 'tomorrow', today), { error: 'date must look like YYYY-MM-DD' });
eq('unknown action refused', planAct(found, panel, 'delete', '', today), { error: 'unknown action' });
eq('stage ratchet', [stageAfterShown('', STAGES), stageAfterShown('ID Verified', STAGES), stageAfterShown('First Showing Done', STAGES), stageAfterShown('Deposit Received', STAGES), stageAfterShown('Weird', STAGES)], ['First Showing Done', 'First Showing Done', 'Multiple Showings', null, null]);

// ---------- the entrypoint, on a fake Sheet ----------
const quo = [], telegram = [];
let sheet;
const setup = (appointments, tplMode = 'Approve') => {
  sheet = makeSheet({
    loginRows: [{ phone: P, name: 'Pat Buyer', idLink: 'https://dropbox.example/id.jpg', idExp: idExp, stage: 'ID Verified', appointments }],
    propRows: [{ status: 'Available', address: A, lockbox: '4321', rowid: 'R-1' }],
    extraTabs: { 870288652: { title: 'Text Templates', rows: [['Key', 'Label', 'Template Text', 'Available Merge Fields', 'Last Updated', 'Auto Send'],
      ['appointment_booked', 'b', 'Booked {{address}} {{date}}', '', '', tplMode], ['appointment_canceled', 'c', 'Canceled {{address}}', '', '', tplMode], ['showing_completed', 's', 'Thanks {{link}}', '', '', tplMode]] } },
  });
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url ?? String(input));
    if (url.hostname === 'oauth2.googleapis.com') return new Response(JSON.stringify({ access_token: 'fake' }));
    if (url.hostname === 'sheets.googleapis.com') return sheet.handle(url, init);
    if (url.hostname === 'api.telegram.org') { telegram.push(JSON.parse(init.body).text); return new Response('{"ok":true}'); }
    if (url.hostname === 'api.quo.com') { quo.push(init.body); return new Response('{}'); }
    throw new Error(`test: refused ${url.hostname}${url.pathname}`);
  };
};
const kv = new Map();
const envKv = { ...env, BUYERS_KV: { get: async (k) => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); }, delete: async (k) => { kv.delete(k); } } };
const hp = () => { _resetLayoutForTest(); return new HqPanel({}, envKv); };
// Every log line the Worker writes during this test, to prove the lockbox code never reaches one (condition 2).
const logs = [];
for (const k of ['log', 'error', 'warn', 'info']) { const orig = console[k]; console[k] = (...a) => { logs.push(a.map(String).join(' ')); orig(...a); }; }

setup([`${A} | ${later} | `]);
const live = await hp().panel({ ref });
eq('panel: ok, facts from the Sheet', [live.ok, live.facts.find((f) => f.label === 'Buyer').value, live.facts.find((f) => f.label === 'Lockbox').value], [true, 'Pat Buyer', '4321']);
eq('panel: bad ref refused', await hp().panel({ ref: 'appt:../../x' }), { ok: false, error: 'bad ref' });
eq('panel: unknown ref says so', (await hp().panel({ ref: 'appt:0123456789abcdef' })).error, 'that showing is no longer on the Sheet');

const r1 = await hp().act({ ref, action: 'reschedule', value: `${soon}T10:00`, by: 'Aaron' });
eq('act reschedule: ok', r1.ok, true);
eq('act reschedule: slot now holds the new date', cell(sheet, LOGINS_GID, 2, 'Appointment 1'), `${A} | ${soon} | `);
eq('act reschedule: note says the text waits for approval', /waiting for your approval/.test(r1.note), true);
const r2 = await hp().act({ ref, action: 'outcome', value: 'Completed', by: 'Aaron' });
eq('act shown: ok', r2.ok, true);
eq('act shown: slot Completed', cell(sheet, LOGINS_GID, 2, 'Appointment 1'), `${A} | ${soon} | Completed`);
eq('act shown: stage advanced', cell(sheet, LOGINS_GID, 2, 'Stage'), 'First Showing Done');
eq('act shown: note', r2.note.startsWith('Marked shown.') && /Stage now First Showing Done/.test(r2.note), true);
eq('act: a choice the panel never offered is refused', await hp().act({ ref, action: 'outcome', value: 'Sold', by: 'Aaron' }), { ok: false, error: 'unknown choice' });
eq('act: nothing sent by Quo while the Templates say Approve', quo.length, 0);
eq('act: approvals went to Telegram', telegram.filter((t) => /Approval/.test(t)).length >= 2, true);
// Condition 3: only Aaron, and each action is logged with who, control, choice and time.
eq('act: by anyone else refused', await hp().act({ ref, action: 'outcome', value: 'Canceled', by: 'Nathan' }), { ok: false, error: 'only Aaron can change a showing' });
eq('act: by missing refused', (await hp().act({ ref, action: 'outcome', value: 'Canceled' })).ok, false);
eq('act: the refused calls changed nothing', cell(sheet, LOGINS_GID, 2, 'Appointment 1'), `${A} | ${soon} | Completed`);
eq('act: each action logged with time, who, control and choice', logs.filter((l) => /^HqPanel\.act \d{4}-\d\d-\d\dT[\d:.]+Z by Aaron: (reschedule|outcome) = /.test(l)).length, 2);
eq('act: refusals logged too', logs.filter((l) => /^HqPanel\.act .* refused: by /.test(l)).length, 2);
// Condition 2: the code only in panel() output, never in a log line, a note, Telegram (which copies to the HQ Inbox) or the Sheet writes.
eq('lockbox code in no log line', logs.filter((l) => l.includes('4321')), []);
eq('lockbox code in no act() note', [r1.note, r2.note].filter((n) => n.includes('4321')), []);
eq('lockbox code in no Telegram or Inbox text', telegram.filter((t) => t.includes('4321')), []);
eq('lockbox code never written to App: Logins', JSON.stringify(sheet.tabs[LOGINS_GID].rows).includes('4321'), false);

// Sheets down: an error, never a throw.
globalThis.fetch = async (input) => { const url = new URL(typeof input === 'string' ? input : input.url ?? String(input)); return url.hostname === 'oauth2.googleapis.com' ? new Response(JSON.stringify({ access_token: 'fake' })) : new Response('quota', { status: 500 }); };
eq('Sheets down: panel returns an error', (await hp().panel({ ref })).ok, false);
eq('Sheets down: act returns an error', (await hp().act({ ref, action: 'outcome', value: 'Canceled', by: 'Aaron' })).ok, false);

console.log(fail ? `\n${fail} failed` : '\nall passed');
process.exit(fail ? 1 : 0);
