// After-showing text and feedback page (Aaron, 2026-12-30: a text once a showing is marked Completed, a green Reserve
// button, "thirty seconds to answer a couple questions", and "an easy something to copy and paste to text to the
// seller"; his picks: one link to that exact home, all the questions, "Edit it on Templates page").
// Run: node tests/showing-feedback-test.mjs   (scripts/deploy-worker.sh runs it too). Fake data and services only.
import { generateKeyPairSync } from 'node:crypto';
import { readFileSync } from 'node:fs';
import worker from '../admin/worker.js';
import { FEEDBACK_QUESTIONS, cleanAnswers, sellerNote, DEFAULT_TEMPLATE } from '../admin/showing-feedback.js';
import { makeSheet, cell, LOGINS_GID } from './iah-fixture.mjs';
import { _resetLayoutForTest } from '../admin/layout.js';

let fail = 0;
const eq = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`); };
const SRC = readFileSync(new URL('../admin/worker.js', import.meta.url), 'utf8');
const AUD = SRC.match(/const OAUTH_CLIENT_ID = "([^"]+)"/)[1], ADMIN = SRC.match(/const AARON_EMAIL = "([^"]+)"/)[1];
const PEM = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
const PHONE = '+15555550123';
const day = (n) => new Date(Date.now() + n * 864e5).toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
const D = day(0), ADDR = '1 Test St, Saint Louis, MO 63121';
const TPL = 870288652;

function world({ mode = 'Auto', text = 'Hi {{first_name}}, thanks for seeing {{street}}: {{link}}', row = true, dnc = '', appts = [`${ADDR} | ${D} | `] } = {}) {
  const kv = new Map();
  const env = { INTERNAL_TOOLS_SECRET: 'fake', GCP_SA_EMAIL: 'fake@example.com', GCP_SA_PRIVATE_KEY: PEM, QUO_API_KEY: 'fake', TELEGRAM_BOT_TOKEN: 'fake', FILLING_TELEGRAM_CHAT_ID: 'GROUP',
    BUYERS_KV: { get: async (k) => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); }, delete: async (k) => { kv.delete(k); }, list: async () => ({ keys: [] }) } };
  const rows = [['Key', 'Label', 'Template Text', 'Available Merge Fields', 'Last Updated', 'Auto Send']];
  if (row) rows.push(['showing_completed', 'After showing', text, '', '', mode]);
  const sheet = makeSheet({ loginRows: [{ email: 'pat@example.com', agreed: 'TRUE', phone: PHONE, name: 'Pat Example', idLink: 'id:fake', dnc }], extraTabs: { [TPL]: { title: 'Text Templates', rows } } });
  appts.forEach((v, i) => { const t = sheet.tabs[LOGINS_GID]; t.rows[1][t.rows[0].indexOf(`Appointment ${i + 1}`)] = v; });
  const w = { env, kv, sheet, texts: [], tg: [] };
  w.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url ?? String(input));
    const json = (b, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
    if (url.hostname === 'oauth2.googleapis.com' && url.pathname === '/tokeninfo') return json({ aud: AUD, email: ADMIN, email_verified: 'true' });
    if (url.hostname === 'oauth2.googleapis.com') return json({ access_token: 'fake' });
    if (url.hostname === 'api.telegram.org') { const b = JSON.parse(init.body); w.tg.push({ chat: b.chat_id, text: b.text }); return json({ ok: true }); }
    if (url.hostname === 'api.quo.com' && url.pathname === '/v1/messages') { w.texts.push(JSON.parse(init.body)); return json({ data: {} }); }
    if (url.hostname === 'api.quo.com') return json({ data: [] });
    if (url.hostname === 'sheets.googleapis.com') return sheet.handle(url, init);
    throw new Error(`test: refused ${url.hostname}${url.pathname}`);
  };
  return w;
}
const complete = async (w, status = 'Completed', date = D) => {
  globalThis.fetch = w.fetch; _resetLayoutForTest();
  const res = await worker.fetch(new Request('https://w.example.com/admin/update-appointment', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: 'Bearer good' }, body: JSON.stringify({ phone: PHONE, slot: 1, address: ADDR, date, status }) }), w.env);
  return res.status;
};
const fb = async (w, method, q) => {
  globalThis.fetch = w.fetch;
  const req = method === 'GET' ? new Request(`https://w.example.com/showing-feedback?t=${encodeURIComponent(q)}`) : new Request('https://w.example.com/showing-feedback', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(q) });
  const res = await worker.fetch(req, w.env); return { status: res.status, body: await res.json() };
};
const tokenOf = (s) => (String(s).match(/#showing\/([A-Za-z0-9_-]+)/) || [])[1];

// The pieces
eq('every question has 3+ one-tap choices and a seller label', FEEDBACK_QUESTIONS.every((q) => q.choices.length >= 3 && q.seller && q.ask), true);
eq('the questions Aaron picked', FEEDBACK_QUESTIONS.map((q) => q.id), ['liked', 'down', 'monthly', 'condition', 'area', 'size', 'concern']);
eq('unknown choices are dropped, the comment trimmed and capped', cleanAnswers({ liked: 'Yes', down: 'Free!', comment: '  big   yard ' + 'x'.repeat(600) }).comment.length, 500);
eq('nothing answered = null', cleanAnswers({ liked: 'Sure' }), null);
const note = sellerNote(ADDR, '2026-12-30', { liked: 'Maybe', down: 'A bit high', concern: 'Repairs', comment: 'Roof looks old' });
eq('seller note: street, day, answers, comment', note, 'Showing feedback for 1 Test St (shown Dec 30):\nLiked it: Maybe\nDown payment for the condition: A bit high\nBiggest concern: Repairs\nComment: "Roof looks old"');
eq('the default text is the approved draft, one link', [DEFAULT_TEMPLATE.includes('it was great having you at {{street}} today'), DEFAULT_TEMPLATE.split('{{link}}').length - 1], [true, 1]);

// Marking Completed (Auto)
{ const w = world(); eq('Completed: saves', await complete(w), 200);
  eq('…one text to the buyer', w.texts.map((m) => m.to[0]), [PHONE]);
  const t = tokenOf(w.texts[0].content);
  eq('…with their first name, the street and a link to the site', [w.texts[0].content.startsWith('Hi Pat, thanks for seeing 1 Test St: https://instantapprovalhomes.com/#showing/'), !!t], [true, true]);
  eq('…Aaron gets a Sent note in FILLING', w.tg.filter((x) => x.chat === 'GROUP' && /Sent — after-showing text/.test(x.text)).length, 1);
  eq('…and the home still goes into Shown Properties', cell(w.sheet, LOGINS_GID, 2, 'Shown Properties').includes('1 Test St'), true);
  await complete(w);
  eq('saving Completed again: no second text', w.texts.length, 1);
  const g = await fb(w, 'GET', t);
  eq('the link opens that exact home with the questions', [g.status, g.body.address, g.body.firstName, g.body.questions.length, g.body.answers], [200, ADDR, 'Pat', 7, null]);
  eq('the page never gets the phone', JSON.stringify(g.body).includes('5550123'), false);
  const p = await fb(w, 'POST', { t, answers: { liked: 'No', monthly: 'Too high', comment: 'Too far from work', extra: 'x' } });
  eq('answers save', p.status, 200);
  const alert = w.tg.find((x) => /Showing feedback from/.test(x.text));
  eq('…FILLING gets who, and a copy for the seller', [alert && alert.chat, /Pat Example \+15555550123 on 1 Test St/.test(alert && alert.text), (alert && alert.text || '').endsWith('Copy for the seller:\n\nShowing feedback for 1 Test St (shown ' + new Date(`${D}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) + '):\nLiked it: No\nMonthly payment for the condition: Too high\nComment: "Too far from work"')], ['GROUP', true, true]);
  eq('…and the page shows them next time', (await fb(w, 'GET', t)).body.answers, { liked: 'No', monthly: 'Too high', comment: 'Too far from work' });
  await fb(w, 'POST', { t, answers: { liked: 'Maybe' } });
  eq('changing answers says "(changed)"', w.tg.some((x) => /Showing feedback \(changed\)/.test(x.text)), true);
  eq('nothing tapped: refused', (await fb(w, 'POST', { t, answers: {} })).status, 400);
  eq('a made-up link: refused', (await fb(w, 'GET', 'abcdefghijklmnop')).status, 404);
  eq('a malformed link: refused', (await fb(w, 'GET', '../x')).status, 404); }

// Modes and skips
{ const w = world({ mode: 'Approve' }); await complete(w);
  eq('Approve: nothing to the buyer', w.texts.length, 0);
  const prop = w.tg.find((x) => /Approval — after-showing text/.test(x.text));
  eq('…a proposal in FILLING with a working link', [prop && prop.chat, (await fb(w, 'GET', tokenOf(prop && prop.text))).status], ['GROUP', 200]); }
{ const w = world({ row: false }); await complete(w);
  const prop = w.tg.find((x) => /Approval — after-showing text/.test(x.text));
  eq('no Templates row yet: Approve, with the approved draft', [w.texts.length, /it was great having you at 1 Test St today\. If it felt like home/.test(prop && prop.text)], [0, true]); }
{ const w = world({ mode: 'Off' }); eq('Off: saves', await complete(w), 200); eq('Off: no text, no proposal', [w.texts.length, w.tg.filter((x) => /after-showing/.test(x.text)).length], [0, 0]); }
{ const w = world({ dnc: 'TRUE' }); await complete(w); eq('Do Not Contact: no text', w.texts.length, 0); }
{ const w = world({ appts: [`${ADDR} | ${day(-10)} | `] }); await complete(w, 'Completed', day(-10)); eq('a showing from 10 days ago: no text', w.texts.length, 0); }
{ const w = world({ appts: [`${ADDR} | ${D} | Completed`] }); await complete(w); eq('already Completed before: no text', w.texts.length, 0); }
{ const w = world(); await complete(w, 'Canceled'); eq('Canceled: no after-showing text', w.texts.some((m) => /#showing\//.test(m.content)), false); }

// The page (docs/js/app.js): the link route, and the card sits above the sign-in screen, since the feedback needs no
// sign-in (found in a browser check 2026-12-30: the sign-in screen covered the form for a buyer not signed in).
const APP = readFileSync(new URL('../docs/js/app.js', import.meta.url), 'utf8'), CSS = readFileSync(new URL('../docs/css/style.css', import.meta.url), 'utf8');
eq('the site opens #showing/<token> links', /#showing\\\/\(\[A-Za-z0-9_-\]\{10,40\}\)\$/.test(APP) && APP.includes('openShowingFeedback(showingMatch[1])'), true);
const z = (sel) => Number((new RegExp(sel.replace(/[.#]/g, (m) => '\\' + m) + ' \\{[^}]*?z-index: (\\d+)').exec(CSS) || [])[1]);
eq('the feedback card is above the sign-in screen', z('#showing-overlay') > z('.login-gate'), true);
eq('the card shows a Street View photo of the home', /function openShowingFeedback[\s\S]*?\nfunction closeShowingFeedback/.exec(APP)[0].includes('class="showing-photo" src="${streetViewUrl(data.address'), true);
// The page's helpers, run on their own (vm), with fake homes.
const grab = (name) => { const st = APP.indexOf(`function ${name}(`); let d = 0, i = APP.indexOf('{', st); for (; i < APP.length; i++) { if (APP[i] === '{') d++; else if (APP[i] === '}' && --d === 0) break; } return APP.slice(st, i + 1); };
const { default: vm } = await import('node:vm');
const ctx = { ALL_LISTINGS: [{ id: 'a', address: '12 Oak St, Dorchester, IL 62033', down: '$3,000', monthly: '$950' }, { id: 'b', address: '9 Elm Ave, Alton, IL 62002' }, { id: 'c', address: '9 Elm Ave, Belleville, IL 62220' }] };
vm.createContext(ctx); vm.runInContext(`${grab('showingAsk')}\n${grab('showingListing')}`, ctx);
const downQ = FEEDBACK_QUESTIONS.find((q) => q.id === 'down'), monQ = FEEDBACK_QUESTIONS.find((q) => q.id === 'monthly');
eq('the money questions name the home\'s amounts (Aaron 2026-12-30)', [ctx.showingAsk(downQ, ctx.ALL_LISTINGS[0]), ctx.showingAsk(monQ, ctx.ALL_LISTINGS[0])], ['Was $3,000 down fair for the condition?', 'Was $950 a month fair for the condition?']);
eq('…and read cleanly with no amount', ctx.showingAsk(downQ, null), 'Was the down payment fair for the condition?');
eq('home found by exact address', ctx.showingListing('12 Oak St, Dorchester, IL 62033')?.id, 'a');
eq('…or with a wrong state (the 12/30 preview hid the Reserve button)', ctx.showingListing('12 Oak St, Dorchester, IN 62033')?.id, 'a');
eq('…two homes on one street: the ZIP decides', ctx.showingListing('9 Elm Ave, Belleville, MO 62220')?.id, 'c');
eq('…two homes on one street and no ZIP match: no guess', ctx.showingListing('9 Elm Ave, Somewhere'), null);
eq('the questions are bold, to skim', /\.showing-ask \{[^}]*font-weight: 700/.test(CSS), true);
// Refresh (Aaron 2026-12-30: "Show me the old version ... Pulling Down to Refresh doesn't work").
const SW = readFileSync(new URL('../docs/sw.js', import.meta.url), 'utf8');
eq('the offline helper asks for fresh site files every time', /fetch\(event\.request, \{ cache: "no-cache" \}\)/.test(SW), true);
eq('the Pull to refresh banner shows above the card', z('.pull-refresh-indicator') > z('#showing-overlay'), true);
eq('pull-to-refresh works on the card, and keeps its link', APP.includes('closest("#showing-overlay")') && /!\/\^#showing\\\/\/\.test\(location\.hash\)/.test(APP), true);
eq('heading in Aaron\'s words, centered (2026-12-30)', [APP.includes('Not the one? Help us help you with 30 seconds of feedback'), /\.showing-sub \{[^}]*text-align: center/.test(CSS)], [true, true]);
eq('the card fills the phone (no wide black border)', /\.showing-content \{[^}]*width: 100% !important/.test(CSS) && /#showing-overlay \{ padding: 4px; \}/.test(CSS), true);
eq('the page uses no helper that only exists inside the property page', /function openShowingFeedback[\s\S]*?\nfunction closeShowingFeedback/.exec(APP)[0].includes('ICON_KEY'), false);
console.log(`\n${fail ? `${fail} failed` : 'all passed'}`);
process.exit(fail ? 1 : 0);
