// A silent sign-in renewal must never redraw what Aaron may be typing in (lesson L351).
// Run: node tests/signin-renew-test.mjs [docs-folder]
import { readFileSync } from 'node:fs';
const dir = process.argv[2] || new URL('../docs/', import.meta.url).pathname;
const js = readFileSync(`${dir}/js/app.js`, 'utf8');
let fail = 0;
const eq = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`); };
const start = js.indexOf('function handleAdminCredentialResponse(');
const fn = js.slice(start, js.indexOf('\n}\n', start));
const stop = fn.indexOf('if (renewal) return;');
const firstRedraw = Math.min(...['renderCardGrid', 'renderFavoritesGrid', 'showDetail(', 'restoreFromUrlHash(', 'refreshAdminActivity('].map((k) => { const i = fn.indexOf(k); return i < 0 ? Infinity : i; }));
eq('renewal is told apart by a still-valid stored token, read before the new one is saved', /const renewal = !!getStoredAdminToken\(\);\s*localStorage\.setItem\(ADMIN_TOKEN_STORAGE_KEY/.test(fn), true);
eq('a renewal stops before any redraw (grids, open home page, buyer page)', stop > 0 && stop < firstRedraw, true);
eq('a fresh sign-in still redraws (the admin fields appear at once)', firstRedraw < Infinity, true);
eq('the 45-minute silent prompt is the only repeating timer (a new one must be checked for typing)', (js.match(/setInterval\(/g) || []).length, 1);
console.log(`\n${fail} failed`);
process.exit(fail ? 1 : 0);
