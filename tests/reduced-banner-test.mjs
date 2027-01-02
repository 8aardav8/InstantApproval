// The price-drop banner wording (Aaron 2027-01-02: 'should just say "Reduced! - {date}". Include the year.').
// Run: node tests/reduced-banner-test.mjs
import { readFileSync } from 'node:fs';
const js = readFileSync(new URL('../docs/js/app.js', import.meta.url), 'utf8');
let fail = 0;
const eq = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`); };
const src = js.slice(js.indexOf('const PRICE_REDUCED_DAYS'), js.indexOf('\n}\n', js.indexOf('function priceReducedLabel')) + 2);
const label = new Function(`${src}; return priceReducedLabel;`)();
const ymd = (daysAgo) => { const t = new Date(Date.now() - daysAgo * 864e5); return [t.getFullYear(), String(t.getMonth() + 1).padStart(2, '0'), String(t.getDate()).padStart(2, '0')].join('-'); };
const d = ymd(3), [y, m, day] = d.split('-').map(Number);
eq('a recent drop reads "Reduced! - m/d/yyyy"', label({ priceReducedOn: d }), `Reduced! - ${m}/${day}/${y}`);
eq('after 14 days there is no banner', label({ priceReducedOn: ymd(15) }), '');
eq('no date, no banner', label({}), '');
console.log(`\n${fail} failed`);
process.exit(fail ? 1 : 0);
