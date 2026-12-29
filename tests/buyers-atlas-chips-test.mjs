// Offline test: the Buyers list's ⚠️ / 👀 chips (2026-12-29).
// Run: node tests/buyers-atlas-chips-test.mjs
//
// Intent: "I'd like to be able to click to quickly see buyers with each emoji in the app." Each chip shows how many buyers carry
// that Operator Atlas mark at the start of their Quo name (b.atlasMark, from the iah-buyers Worker); a tap shows only them, a
// second tap shows everyone. Fake data only (this repo is public).
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

let pass = 0, fail = 0;
const check = (name, ok, detail = '') => { if (ok) { pass++; console.log(`PASS ${name}`); } else { fail++; console.log(`FAIL ${name} ${detail}`); } };

const app = readFileSync(new URL('../docs/js/app.js', import.meta.url), 'utf8');
const html = readFileSync(new URL('../docs/index.html', import.meta.url), 'utf8');
const grab = (name) => {
  const start = app.indexOf(`function ${name}(`);
  if (start < 0) throw new Error(`no function ${name}`);
  let depth = 0, i = app.indexOf('{', start);
  for (; i < app.length; i++) { if (app[i] === '{') depth++; else if (app[i] === '}' && --depth === 0) break; }
  return app.slice(start, i + 1);
};
const marksLine = /const BUYERS_ATLAS_MARKS = \[[^\]]*\];/.exec(app)[0];

const el = { innerHTML: '' };
const ctx = { BUYERS_CACHE: null, BUYERS_FILTER: { atlasMark: null }, saved: 0, rendered: 0, document: { getElementById: (id) => (id === 'buyers-atlas-chips' ? el : null) } };
vm.createContext(ctx);
vm.runInContext(`${marksLine}\n${grab('renderBuyersAtlasChips')}\n${grab('toggleBuyersAtlasMark')}\nfunction saveBuyersFilterState() { saved++; }\nfunction renderBuyersList() { rendered++; renderBuyersAtlasChips(); }\nthis.render = renderBuyersAtlasChips; this.toggle = toggleBuyersAtlasMark;`, ctx);

ctx.BUYERS_CACHE = [{ atlasMark: '⚠️' }, { atlasMark: '⚠️' }, { atlasMark: '' }, {}];
ctx.render();
check('1 ⚠️ chip shows its count', el.innerHTML.includes('data-mark="⚠️"') && el.innerHTML.includes('⚠️ 2'), el.innerHTML);
check('2 no 👀 chip when no buyer has it', !el.innerHTML.includes('👀'), el.innerHTML);
ctx.toggle('⚠️');
check('3 a tap switches the filter on, saves it and redraws', ctx.BUYERS_FILTER.atlasMark === '⚠️' && ctx.saved === 1 && ctx.rendered === 1);
check('4 the chip on shows as pressed', el.innerHTML.includes('class="buyers-atlas-chip on"') && el.innerHTML.includes('aria-pressed="true"'), el.innerHTML);
ctx.toggle('⚠️');
check('5 a second tap shows everyone again', ctx.BUYERS_FILTER.atlasMark === null);
ctx.BUYERS_FILTER.atlasMark = '👀'; ctx.render();
check('6 a chip switched on stays visible at 0, so it can be switched off', el.innerHTML.includes('👀 0'), el.innerHTML);

check('7 the filter keeps only buyers with the chosen mark', app.includes('if (f.atlasMark && b.atlasMark !== f.atlasMark) return false;'));
check('8 the filter defaults to off', /atlasMark: null,\n  \};/.test(app));
check('9 the mark shows before the name', app.includes('const labelHtml = markHtml + '));
check('10 the chips have a place on the page', html.includes('id="buyers-atlas-chips"'));
check('11 taps on the chips are wired', app.includes('atlasChips.addEventListener("click"'));

console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
