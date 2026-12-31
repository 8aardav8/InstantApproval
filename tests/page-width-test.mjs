// Offline test: the top bar and the install banner are as wide as the page, on every screen (2026-12-30).
// Run: node tests/page-width-test.mjs   (scripts/deploy-worker.sh runs it too)
// Intent: the top bar spanned the whole screen while the page stopped at 640px (fixed 2026-09-12, Aaron: "make it the same
// as the rest of the page"); the install banner did the same until 2026-12-30 (Aaron: "it stretches way out to the left and
// right ... make it just fit the rest of the page content width").
import { readFileSync } from 'node:fs';
const CSS = readFileSync(new URL('../docs/css/style.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
let fail = 0; const check = (name, ok, d = '') => { if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' ' + d}`); };
// The last plain (not in a media query) max-width a selector gets, and the last one inside the landscape query.
const blocks = []; { let depth = 0, media = '', start = 0, sel = '';
  for (let i = 0; i < CSS.length; i++) { const c = CSS[i];
    if (c === '{') { const head = CSS.slice(start, i).trim(); if (head.startsWith('@media')) media = head; else sel = head; depth++; start = i + 1; }
    else if (c === '}') { if (depth === 2 || (depth === 1 && !media)) blocks.push({ media: depth === 2 ? media : '', sel, body: CSS.slice(start, i) }); depth--; if (depth === 0) media = ''; start = i + 1; } } }
const width = (name, inLandscape) => { let w = null; for (const b of blocks) { if (!b.sel.split(',').map((s) => s.trim()).includes(name)) continue; if (inLandscape ? !/orientation: landscape/.test(b.media) : b.media) continue; const m = /max-width:\s*(\d+)px/.exec(b.body); if (m) w = +m[1]; } return w; };
for (const el of ['.topbar', '.install-banner']) {
  check(`${el} as wide as the page`, width(el, false) === width('main', false), `${width(el, false)} vs ${width('main', false)}`);
  check(`${el} as wide as the page on landscape screens`, width(el, true) === width('main', true), `${width(el, true)} vs ${width('main', true)}`);
}
check('the install banner is centered like the page', blocks.some((b) => !b.media && b.sel === '.install-banner' && /margin:\s*0 auto/.test(b.body)));
console.log(`\n${fail ? `${fail} failed` : 'all passed'}`); process.exit(fail ? 1 : 0);
