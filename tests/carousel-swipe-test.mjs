// Featured Deals / Similar Homes carousel swipes (Aaron 2027-01-02: it "doesn't
// swipe smoothly ... a touch on the home cards selects them somehow and doesn't
// easily swipe left or right. Also, don't use as much blur. Make it subtle.").
// Run: node tests/carousel-swipe-test.mjs [docs-folder]   (a headless swipe check
// lives in the session's scratchpad; these are the rules it proved).
import { readFileSync } from 'node:fs';
const dir = process.argv[2] || new URL('../docs/', import.meta.url).pathname;
const js = readFileSync(`${dir}/js/app.js`, 'utf8'), css = readFileSync(`${dir}/css/style.css`, 'utf8');
let fail = 0;
const eq = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`); };
// Pull-to-refresh's touchmove: the sideways decision comes before any preventDefault.
const mv = js.indexOf('if (!pulling || startY === null || e.touches.length !== 1) return;');
const body = js.slice(mv, js.indexOf('{ passive: false }', mv));
const side = body.indexOf('direction === "side"'), prevent = body.indexOf('e.preventDefault()');
eq('pull-to-refresh lets a mostly sideways swipe go before it can claim the gesture', mv > 0 && side > 0 && prevent > 0 && side < prevent, true);
eq('the direction is reset on every new touch', /startX = e\.touches\[0\]\.clientX;\s*direction = null;/.test(js), true);
const edge = /\.featured-wrap::before, \.featured-wrap::after \{[^}]*backdrop-filter: blur\(([\d.]+)px\)/.exec(css);
eq('edges use a blur gradient (Aaron: "have the half cards\' blur be a gradient"), subtle: at most 2px', !!edge && +edge[1] <= 2, true);
eq('the gradient fades from the outer edge toward the middle, on both sides', [/\.featured-wrap::before \{[^}]*mask-image: linear-gradient\(to right, #000, transparent\)/.test(css), /\.featured-wrap::after \{[^}]*mask-image: linear-gradient\(to left, #000, transparent\)/.test(css)], [true, true]);
eq('the blur layers never catch a tap or swipe', /\.featured-wrap::before, \.featured-wrap::after \{[^}]*pointer-events: none/.test(css), true);
eq('no whole-card blur left, and nothing re-marked on each swipe frame', [/slider-partial/.test(css), /slider-partial/.test(js)], [false, false]);
eq('touching a card shows no tap flash and selects no text', /\.featured-row > \.card \{[^}]*-webkit-tap-highlight-color: transparent;[^}]*user-select: none;/.test(css), true);
console.log(`\n${fail} failed`);
process.exit(fail ? 1 : 0);
