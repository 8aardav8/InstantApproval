// The Reserve button's status check must not alert Aaron for a dropped request the page recovers from,
// or when the buyer has left the page (2026-12-27: a buyer's iPhone dropped all 5 page requests at once,
// "Load failed", while the server was fine). A real outage must still alert.
// Run: node tests/reserve-status-retry-test.mjs
import { readFileSync } from 'node:fs'; import vm from 'node:vm';
const app = readFileSync(new URL('../docs/js/app.js', import.meta.url), 'utf8');
const a = app.indexOf('let reserveStatusPromise'), b = app.indexOf('function reserveAuthHeaders');
if (a < 0 || b < a) { console.error('FAIL: could not find the Reserve status code in app.js'); process.exit(1); }
const src = app.slice(a, b);
async function run(name, fails, { hidden = false, leave = false, call = 'showReserveButtonIfOpen()' } = {}, want) {
  const reports = [], cls = new Set(['hidden']); let n = 0; const L = {};
  const ctx = { ADMIN_API_URL: 'X', setTimeout: (f) => setTimeout(f, 5), navigator: { userAgent: 'ua' }, location: { hash: '#h' },
    getStoredAdminToken: () => '', console,
    window: { addEventListener: (k, f) => { L[k] = f; } },
    document: { get visibilityState() { return hidden ? 'hidden' : 'visible'; }, getElementById: () => ({ classList: { remove: (c) => cls.delete(c) } }) },
    fetch: async (url, opt) => { if (url.endsWith('/reserve-client-error')) { reports.push(JSON.parse(opt.body).stage); return {}; }
      n++; if (n <= fails) { if (leave) L.pagehide(); throw new TypeError('Load failed'); } return { json: async () => ({ public: true }) }; } };
  vm.runInNewContext(src + '\n' + (leave && fails === 0 ? 'window_leave();' : '') + call, { ...ctx, window_leave: () => L.pagehide() });
  await new Promise((r) => setTimeout(r, 60));
  const got = { reports: reports.length, shown: !cls.has('hidden'), tries: n };
  const ok = JSON.stringify(got) === JSON.stringify(want); console.log(ok ? 'PASS' : 'FAIL', name, JSON.stringify(got)); if (!ok) process.exitCode = 1;
}
await run('works first time', 0, {}, { reports: 0, shown: true, tries: 1 });
await run('one drop, retry works: no alert', 1, {}, { reports: 0, shown: true, tries: 2 });
await run('real outage: alert', 2, {}, { reports: 1, shown: false, tries: 2 });
await run('buyer left the page: no alert', 2, { leave: true }, { reports: 0, shown: false, tries: 2 });
await run('page in background: no alert', 2, { hidden: true }, { reports: 0, shown: false, tries: 2 });
// "check" and "request" follow a buyer's tap: they always alert, even with the page hidden or left (loose ends session, 12/27).
for (const stage of ['check', 'request']) {
  await run(`hidden page + "${stage}" still alerts`, 0, { hidden: true, call: `reportReserveError("${stage}", "#x", new TypeError("Load failed"))` }, { reports: 1, shown: false, tries: 0 });
  await run(`buyer left + "${stage}" still alerts`, 0, { leave: true, call: `reportReserveError("${stage}", "#x", new TypeError("Load failed"))` }, { reports: 1, shown: false, tries: 0 });
}
// And the tap call sites themselves must not be wrapped in the quiet rule.
for (const stage of ['check', 'request']) {
  const line = app.split('\n').find((l) => l.includes(`reportReserveError("${stage}"`)) || '';
  const ok = line && !line.includes('reserveBuyerGone'); console.log(ok ? 'PASS' : 'FAIL', `"${stage}" call site has no quiet rule`); if (!ok) process.exitCode = 1;
}
