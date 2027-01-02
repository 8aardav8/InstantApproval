// Words Aaron types to a buyer are kept on the device until the server confirms the send (lesson L355).
// Run: node tests/compose-draft-test.mjs [docs-folder]
import { readFileSync } from 'node:fs';
const dir = process.argv[2] || new URL('../docs/', import.meta.url).pathname;
const js = readFileSync(`${dir}/js/app.js`, 'utf8');
let fail = 0;
const eq = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`); };
const body = (sig) => { const i = js.indexOf(sig); return i < 0 ? '' : js.slice(i, js.indexOf('\n}\n', i)); };

// 1. The helpers, run for real against a fake localStorage.
const store = new Map();
globalThis.localStorage = { getItem: (k) => (store.has(k) ? store.get(k) : null), setItem: (k, v) => store.set(k, String(v)), removeItem: (k) => store.delete(k) };
const helpers = js.slice(js.indexOf('const COMPOSE_DRAFT_PREFIX'), js.indexOf('async function sendBuyerMessage('));
const { readComposeDraft, saveComposeDraft } = new Function(`${helpers}; return { readComposeDraft, saveComposeDraft };`)();
saveComposeDraft('+13145550100', 'Hi Sam, are you free Tuesday?');
eq('a typed message is kept per phone', readComposeDraft('+13145550100'), 'Hi Sam, are you free Tuesday?');
eq('another buyer has no draft', readComposeDraft('+13145550101'), '');
saveComposeDraft('+13145550100', '   ');
eq('emptying the box drops the kept copy', readComposeDraft('+13145550100'), '');

// 2. The buyer page puts the kept words back on every redraw and saves on each keystroke.
eq('the box is drawn with the kept words', js.includes('<textarea id="buyer-compose-text" rows="3" placeholder="Type a message…">${escapeHtml(readComposeDraft(buyer.phone))}</textarea>'), true);
eq('each keystroke is kept', /textEl\.addEventListener\("input", \(\) => saveComposeDraft\(buyer\.phone, textEl\.value\)\)/.test(js), true);
eq('an inserted snippet is kept', /textEl\.value = fillSnippet\([^\n]*\n\s*saveComposeDraft\(buyer\.phone, textEl\.value\)/.test(js), true);

// 3. The send: kept before the request, dropped only after a confirmed ok, kept on any failure.
const send = body('async function sendBuyerMessage(');
const keptAt = send.indexOf('saveComposeDraft(phone, textEl.value)');
const fetchAt = send.indexOf('fetch(');
const okCheck = send.indexOf('if (!res.ok || !data.ok)');
const dropAt = send.indexOf('saveComposeDraft(phone, "")');
eq('kept before the request goes out', keptAt > 0 && keptAt < fetchAt, true);
eq('dropped only after the ok check', dropAt > okCheck && okCheck > fetchAt, true);
eq('dropped exactly once (no other path clears it)', (send.match(/saveComposeDraft\(phone, ""\)/g) || []).length, 1);
eq('the failure paths say the message is kept', (send.match(/Your message is kept\./g) || []).length, 2);
eq('the box is not blanked before the ok (no textEl.value = "" in the send)', /textEl\.value = ""/.test(send), false);

console.log(`\n${fail} failed`);
process.exit(fail ? 1 : 0);
