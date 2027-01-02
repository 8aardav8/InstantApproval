// The X that clears a search box (Aaron 2027-01-02: "show an X to tap and
// quickly x out anything typed there"). Run: node tests/search-clear-test.mjs
import { readFileSync } from 'node:fs';
const html = readFileSync(new URL('../docs/index.html', import.meta.url), 'utf8');
const css = readFileSync(new URL('../docs/css/style.css', import.meta.url), 'utf8');
const js = readFileSync(new URL('../docs/js/app.js', import.meta.url), 'utf8');
let fail = 0;
const eq = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`); };
const boxes = [...html.matchAll(/<input id="([\w-]+)" type="search"[^>]*>(<button type="button" class="search-clear")?/g)];
eq('every search box has an X right after it (the CSS hides it with input:placeholder-shown + .search-clear)', boxes.filter((m) => !m[2]).map((m) => m[1]), []);
eq('at least the homes, Buyers and Appointments boxes were found', ['search-box', 'buyers-search-box', 'appointments-search-box'].every((id) => boxes.some((m) => m[1] === id)), true);
eq('every search box has a placeholder (the X hides by :placeholder-shown)', boxes.every((m) => /placeholder="[^"]+"/.test(m[0])), true);
eq('X hidden while the box is empty, including a restored search', /input:placeholder-shown \+ \.search-clear \{ display: none; \}/.test(css), true);
eq('browser\'s own small x hidden, so there is only one', /::-webkit-search-cancel-button \{[^}]*display: none/.test(css), true);
eq('typed text never runs under the X', /\.search-input-wrap input\[type="search"\] \{ padding-right: 44px; \}/.test(css), true);
const h = js.slice(js.indexOf('e.target.closest(".search-clear")'), js.indexOf('e.target.closest(".search-clear")') + 400);
eq('tapping it empties the box, sends the same input event as typing, keeps the keyboard', [/box\.value = ""/.test(h), /dispatchEvent\(new Event\("input", \{ bubbles: true \}\)\)/.test(h), /box\.focus\(\)/.test(h)], [true, true, true]);
console.log(`\n${fail} failed`);
process.exit(fail ? 1 : 0);
