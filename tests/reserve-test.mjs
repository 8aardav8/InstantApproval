// "Reserve this home" deposit invoices (admin/reserve.js), 2026-11-13.
// Run: node tests/reserve-test.mjs   (scripts/deploy-worker.sh runs it too)
// Money moves on this path, so every rule Aaron set is checked here against
// fake Sheets/Square/Telegram. Fake data only; unknown hosts throw.
import { generateKeyPairSync, createHmac } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import worker from '../admin/worker.js';
import { HEALTH_COLUMNS, street, parseMoneyCents, listingState, hasToured, reserveTerms, buildInvoices, buildOneInvoice, BEFORE_SEND, parseInvoiceIds, invoiceIdsCell, declineWords, SQUARE_INVOICES_URL, invoiceDate, agreementTemplateFor, addBusinessDays, agreementPlaceholders, AGREEMENT_TEMPLATE, SELLER_EMAIL_PLACEHOLDER, MSG, RESERVE_GIDS } from '../admin/reserve.js';

let fail = 0;
const eq = (name, got, want) => { const ok = JSON.stringify(got) === JSON.stringify(want); if (!ok) fail++; console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : `: got ${JSON.stringify(got)}, want ${JSON.stringify(want)}`}`); };

// ---------- pure helpers ----------
eq('down "$3,000" -> cents', parseMoneyCents('$3,000'), 300000);
eq('down blank -> null', parseMoneyCents(''), null);
eq('down "TBD" -> null', parseMoneyCents('TBD'), null);
eq('state from Area "IL - Decatur"', listingState('IL - Decatur', ''), 'IL');
eq('state from Area "Virginia"', listingState('Virginia', ''), 'VA');
eq('state from address with odd zip', listingState('', '1012 E Wood Street Decatur IL 62,521'), 'IL');
eq('state from address with no zip', listingState('', '4043 Camellia Ave, Saint Louis, MO'), 'MO');
eq('state from address ending USA', listingState('', '945 W Packard St, Decatur, IL 62522, USA'), 'IL');
eq('no state -> null', listingState('', '1438 N 44th St, E St Louis, 62204'), null);
const A = '12 Fake St Decatur IL 62,521';
eq('toured: in Shown Properties', hasToured(`Other Rd | ${A}`, [], A), true);
eq('toured: Shown match ignores spacing/punctuation', hasToured('12 fake st, decatur il 62521', [], A), true);
eq('toured: Completed appointment', hasToured('', [`${A} | 2026-11-01 | Completed`], A), true);
eq('not toured: scheduled appointment only', hasToured('', [`${A} | 2026-11-20 | `], A), false);
eq('not toured: canceled appointment', hasToured('', [`${A} | 2026-11-01 | Canceled`], A), false);
eq('not toured: a different house', hasToured('Other Rd', [], A), false);
const t = reserveTerms({ address: A, downCents: 300000, isIL: false });
eq('deposit is half the down', [t.deposit, t.remaining], [150000, 150000]);
eq('odd-cent down splits without losing a cent', (({ deposit, remaining }) => deposit + remaining)(reserveTerms({ address: A, downCents: 300001, isIL: false })), 300001);
eq('non-IL terms have no IL line', t.items.some((x) => x.startsWith('Illinois')), false);
const til = reserveTerms({ address: A, downCents: 300000, isIL: true });
eq('IL terms add the 3-business-day line', til.items.some((x) => x.startsWith('Illinois properties only') && x.includes('3 business days')), true);
eq('IL checkbox wording', til.checkbox.endsWith('non-refundable after 3 business days.'), true);

// ---------- deposit agreement helpers ----------
eq('template: MO', agreementTemplateFor('9853 Green Valley Dr, St Louis, MO 63136', 'MO'), 'mo');
eq('template: East St. Louis uses the one Illinois template', [agreementTemplateFor('740 N 22nd St, East St Louis, IL 62205', 'IL'), agreementTemplateFor('1438 N 44th St, E St Louis, 62204', 'IL')], ['il', 'il']);
eq('template: Cahokia is rest-of-IL', agreementTemplateFor('337 Range Ln, Cahokia, IL 62206', 'IL'), 'il');
eq('template: Saint Louis MO is not ESTL', agreementTemplateFor('7316 Park Dr Saint Louis MO 63,133', 'MO'), 'mo');
eq('template: other states -> none', agreementTemplateFor('1 Main St, Detroit, MI', 'MI'), null);
eq('street part: city comma splits, zip comma does not', [street('2525 Tyrell Dr, Saint Louis, MO 63136'), street('12 Fake St Decatur IL 62,521'), street(' 2002 Country Squire Dr Urbana IL 61,802')], ['2525 Tyrell Dr', '12 Fake St Decatur IL 62,521', '2002 Country Squire Dr Urbana IL 61,802']);
eq('3 business days: Fri -> Wed', addBusinessDays('2026-11-13', 3), '2026-11-18');
eq('3 business days: Mon -> Thu', addBusinessDays('2026-11-16', 3), '2026-11-19');
{ const ph = (k) => Object.fromEntries(agreementPlaceholders({ kind: k, paidYmd: '2026-11-13', paidCents: 150000, downCents: 300000, dueYmd: '2026-11-20', sellerName: 'S LLC', buyerName: 'Pat', address: A, payLink: 'https://pay' }).map((x) => [x.placeholder_key, x.replace_with_text ?? x.replace_with_markdown]));
  eq('agreement: dated the deposit day everywhere (no post-dating)', [ph('il')['TODAYS-DATE'], ph('mo')['TODAYS-DATE']], ['11/13/2026', '11/13/2026']);
  eq('agreement: one template, state is a field', [ph('il')['PROPERTY-STATE'], ph('mo')['PROPERTY-STATE']], ['Illinois', 'Missouri']);
  eq('agreement: IL refund sentence, date = 4th business day after receipt (Fri 11/13 -> Thu 11/19); MO empty', [ph('il')['REFUND-TERMS'] === 'The Deposit is refundable if Buyer requests a refund in writing within 3 business days. Starting **11/19/2026**, it is non-refundable.', ph('mo')['REFUND-TERMS']], [true, '']);
  eq('agreement: total upfront amount', ph('mo')['TOTAL-UPFRONT'], '3,000');
  eq('agreement fields: amounts without $ (the template prints it), dates, link', [ph('il')['first-DEPOSIT-AMOUNT'], ph('il')['second-DEPOSIT-AMOUNT'], ph('il')['first-deposit-paid-date'], ph('il')['full-Deposit-Date'], ph('il')['PAY-LINK']], ['1,500', '1,500', '11/13/2026', '11/20/2026', 'https://pay']);
  eq('agreement: closing is 10 days after the deposit, every template', [ph('il')['CLOSING-DATE'], ph('mo')['CLOSING-DATE']], ['11/23/2026', '11/23/2026']); }

// ---------- terms in code match the approved doc ----------
const DOC = '/Users/aarondavid/Desktop/OS/instant-approval-homes/docs/reserve-deposit-terms.md';
if (existsSync(DOC)) {
  const doc = readFileSync(DOC, 'utf8');
  const clean = (s) => s.replace(/\*\*/g, '').replace(/\s*\(Aaron [^)]*\)\s*$/, '').trim();
  const sub = (s) => s.replace('{{deposit}}', '$1,500').replace('{{address}}', A).replace('{{remaining}}', '$1,500');
  const docItems = doc.split('\n').filter((l) => /^\d\. /.test(l)).map((l) => sub(clean(l)));
  eq('doc numbered items == code items (non-IL)', docItems, t.items);
  const ilLine = doc.split('\n').find((l) => l.includes('Illinois properties only'));
  eq('doc IL line == code IL line', clean(ilLine.replace(/^\s*-\s*/, '')), til.items.find((x) => x.startsWith('Illinois')));
  eq('doc checkbox == code checkbox', doc.includes(`"☐ ${t.checkbox}"`), true);
  eq('doc rejection message == site message', doc.includes(`Rejection message (Aaron 2026-11-13, "Push to book a tour"): "${MSG.notToured.replace('(618) 418-4180', "[Aaron's number]")}"`), true);
} else console.log('SKIP terms-doc comparison (OS folder not on this machine)');

// ---------- handler flows against a fake world ----------
const PEM = generateKeyPairSync('rsa', { modulusLength: 2048 }).privateKey.export({ type: 'pkcs8', format: 'pem' });
const SRC = readFileSync(new URL('../admin/worker.js', import.meta.url), 'utf8');
const OAUTH_CLIENT_ID = SRC.match(/const OAUTH_CLIENT_ID = "([^"]+)"/)[1];
const AARON_EMAIL = SRC.match(/const AARON_EMAIL = "([^"]+)"/)[1];
const FILLING_TELEGRAM_CHAT_ID = '-100-fake-filling';
const baseEnv = { FILLING_TELEGRAM_CHAT_ID, INTERNAL_TOOLS_SECRET: 'fake-secret', GCP_SA_EMAIL: 'f@example.com', GCP_SA_PRIVATE_KEY: PEM, TELEGRAM_BOT_TOKEN: 'fake',
  SQUARE_TOKEN: 'sq-fake', SQUARE_LOCATION_ID: 'LOC1', SQUARE_WEBHOOK_SIGNATURE_KEY: 'whkey', RESERVE_PUBLIC: 'true', ESIGNATURES_TOKEN: 'esig-fake' };
const PHONE = '+12175550101', PHONE2 = '+12175550102';
const session = (p) => { const pl = Buffer.from(JSON.stringify({ p, exp: Date.now() + 3600e3 })).toString('base64url'); return `${pl}.${createHmac('sha256', 'fake-secret:session-v1').update(pl).digest('base64url')}`; };
const slug = (a) => a.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

const P_H = ['Available?', 'X', 'X', 'Address', 'Area', 'Down', 'Row ID', 'Seller name and link'];
// Same positions as the real App: Logins, so the older fixed-letter code (D = phone, O:X = appointments) works in this fake too.
const LI = { email: 1, phone: 3, name: 4, appt: 14, shown: 27, stage: 31, dep: 39 };
const L_H = Array.from({ length: 40 }, (_, i) => `col${i}`);
const D_H = ['Requested At', 'Invoice ID', 'Status', 'Square Env', 'Buyer Phone', 'Buyer Name', 'Buyer Email', 'Property Address', 'Property Row ID', 'State', 'Down', 'Deposit', 'Paid At', 'Amount Paid', 'Note', 'Terms Agreed', 'Agreement'];
const META = [
  [RESERVE_GIDS.props, 0, 'iah.prop.status'], [RESERVE_GIDS.props, 3, 'iah.prop.address'], [RESERVE_GIDS.props, 4, 'iah.prop.area'], [RESERVE_GIDS.props, 5, 'iah.prop.down'], [RESERVE_GIDS.props, 6, 'iah.prop.rowid'], [RESERVE_GIDS.props, 7, 'iah.prop.seller'],
  [RESERVE_GIDS.logins, LI.email, 'iah.login.email'], [RESERVE_GIDS.logins, LI.phone, 'iah.login.phone'], [RESERVE_GIDS.logins, LI.name, 'iah.login.name'],
  ...Array.from({ length: 10 }, (_, i) => [RESERVE_GIDS.logins, LI.appt + i, 'iah.login.appointment']),
  [RESERVE_GIDS.logins, LI.shown, 'iah.login.shown'], [RESERVE_GIDS.logins, LI.stage, 'iah.login.stage'], [RESERVE_GIDS.logins, LI.dep, 'iah.login.depositProperty'],
  ...['requestedAt', 'invoiceId', 'status', 'env', 'phone', 'name', 'email', 'address', 'propRowId', 'state', 'down', 'deposit', 'paidAt', 'amountPaid', 'note', 'termsAgreed', 'agreement'].map((k, i) => [RESERVE_GIDS.deposits, i, `iah.dep.${k}`]),
];
const TITLES = { [RESERVE_GIDS.props]: 'PROPERTIES', [RESERVE_GIDS.logins]: 'App: Logins', [RESERVE_GIDS.deposits]: 'Square Deposits' };

function world({ shown = A, appts = [], status = 'Available', down = '$3,000', area = 'IL - Decatur', email = 'pat@example.com', metaDrop = '' } = {}) {
  const loginRow = (phone, name, sh) => { const r = Array(40).fill(''); Object.assign(r, { [LI.email]: email, [LI.phone]: phone, [LI.name]: name, [LI.shown]: sh, [LI.stage]: 'First Showing Done' }); appts.forEach((a, i) => { r[LI.appt + i] = a; }); return r; };
  const w = {
    tabs: {
      PROPERTIES: [P_H, ['Available', '', '', 'Other Home Rd Decatur IL 62521', 'IL - Decatur', '$2,000', 'ROW-OTHER'], [status, '', '', A, area, down, 'ROW-A', 'Seller Example LLC']],
      'App: Logins': [L_H, loginRow(PHONE, 'Pat Example', shown), loginRow(PHONE2, 'Sam Second', A)],
      'Square Deposits': [D_H],
    },
    square: [], telegrams: [], tgChats: [], orders: [], paid: {}, published: {}, payments: [], invoices: {}, n: 0, keys: {}, gone: {}, esig: [], sqState: {}, subs: [{ enabled: true, notification_url: 'https://worker.example.com/square-webhook', event_types: ['invoice.payment_made'] }], siteJs: 'openReserve( ... /reserve-request', esigTplStatus: 200,
  };
  const grid = (title) => w.tabs[title];
  const colIdx = (letters) => [...letters].reduce((n, ch) => n * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  const parse = (range) => {
    const m = range.match(/^'?(.*?)'?!([A-Z]+)(\d*)(?::([A-Z]+)(\d*))?$/);
    if (!m) return { title: range.replace(/^'|'$/g, '') };
    const title = m[1].replace(/''/g, "'");
    if (!m[3]) return { title, c1: colIdx(m[2]), c2: colIdx(m[4] || m[2]), r1: 1, r2: grid(title) ? grid(title).length : 0 }; // whole columns, e.g. D:D
    return { title, c1: colIdx(m[2]), r1: +m[3], c2: colIdx(m[4] || m[2]), r2: +(m[5] || m[3]) };
  };
  w.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === 'string' ? input : input.url);
    const json = (b, s = 200) => new Response(JSON.stringify(b), { status: s, headers: { 'Content-Type': 'application/json' } });
    const body = init.body && typeof init.body === 'string' ? JSON.parse(init.body) : null;
    if (url.hostname === 'oauth2.googleapis.com' && url.pathname === '/token') return json({ access_token: 'fake' });
    if (url.hostname === 'oauth2.googleapis.com' && url.pathname === '/tokeninfo') return url.searchParams.get('id_token') === 'ADMIN' ? json({ aud: OAUTH_CLIENT_ID, email: AARON_EMAIL, email_verified: 'true' }) : json({}, 400);
    if (url.hostname === 'api.telegram.org') { w.tgTries = (w.tgTries || []).concat([body.chat_id]); if (w.tgRefuse && w.tgRefuse[body.chat_id]) return json({ ok: false, description: 'Forbidden' }, 403); w.telegrams.push(body.text.replace(/^Worker\n/, '')); w.tgChats.push(body.chat_id); return json({ ok: true }); }
    if (url.hostname === 'esignatures.com' && url.pathname.startsWith('/api/templates/')) return json({ data: {} }, w.esigTplStatus);
    if (url.hostname === 'instantapprovalhomes.com') return new Response(w.siteJs);
    if (url.hostname === 'esignatures.com') { if (w.esigFail) return json({ error: 'boom' }, 500); w.esig.push(body); return json({ status: 'queued', data: { contract: { id: `C${w.esig.length}`, status: 'draft', draft_contract_url: `https://esignatures.com/draft_contracts/C${w.esig.length}/edit` } } }); }
    if (url.hostname === 'maps.googleapis.com') return new Response(new Uint8Array([1, 2, 3]), { headers: { 'Content-Type': 'image/jpeg' } });
    if (url.hostname === 'sheets.googleapis.com') {
      if (url.pathname.endsWith('/developerMetadata:search')) return json({ matchedDeveloperMetadata: META.filter((m) => m[2] !== metaDrop).map(([sheetId, index, key]) => ({ developerMetadata: { metadataKey: key, location: { dimensionRange: { sheetId, startIndex: index, endIndex: index + 1 } } } })) });
      if (url.searchParams.get('fields')) return json({ sheets: Object.entries(TITLES).map(([id, title]) => ({ properties: { sheetId: +id, title } })) });
      const range = decodeURIComponent(url.pathname.split('/values/')[1] || '');
      const p = parse(range); const g = grid(p.title); if (!g) throw new Error('test: unknown tab ' + p.title);
      if (init.method === 'PUT') {
        body.values[0].forEach((v, k) => { const r = p.r1 - 1; while (g.length <= r) g.push([]); g[r][p.c1 + k] = v; });
        return json({});
      }
      if (p.r1 === undefined) {
        const out = json({ values: g }); // what it held at this moment
        if (w.meet && p.title === 'Square Deposits') await w.meet(); // both requests read before either goes on
        return out;
      }
      const out = []; for (let r = p.r1; r <= p.r2; r++) out.push((g[r - 1] || []).slice(p.c1, p.c2 + 1));
      return json({ values: out.some((x) => x.length) ? out : undefined });
    }
    if (url.hostname === 'connect.squareupsandbox.com' || url.hostname === 'connect.squareup.com') {
      w.square.push(`${init.method || 'GET'} ${url.pathname}`);
      if (url.pathname === '/v2/locations/LOC1') return json({ location: { status: 'ACTIVE', timezone: 'Pacific/Kiritimati' } });
      if (url.pathname === '/v2/webhooks/subscriptions') return json({ subscriptions: w.subs });
      if (url.pathname === '/v2/customers/search') return json({ customers: [] });
      // Like the real Square: the same key gives back the first answer.
      const once = (make) => json(w.keys[url.pathname + body.idempotency_key] ||= make());
      if (w.hiccup && url.pathname === '/v2/invoices') { w.hiccup--; return json({ errors: [{ code: 'CONFLICT' }] }, 409); }
      if (url.pathname === '/v2/customers') return json({ customer: { id: 'CUST1' } });
      if (url.pathname === '/v2/orders') { w.lastOrder = body.order; w.orders.push(body.order); return once(() => ({ order: { id: `ORD${w.o = (w.o || 0) + 1}` } })); }
      if (url.pathname === '/v2/invoices') return once(() => { const id = `INV${++w.n}`; w.invoices[id] = body.invoice; return { invoice: { id, version: 0 } }; });
      if (url.pathname === '/v2/payments') return json({ payments: w.payments });
      if (/\/attachments$/.test(url.pathname)) return json({ attachment: { id: 'ATT' } });
      if (/\/publish$/.test(url.pathname)) { w.published[url.pathname.split('/')[3]] = 1; return json({ invoice: { id: 'x', status: 'UNPAID', public_url: 'https://pay.example/inv' } }); }
      if (w.gone[url.pathname.split('/').pop()]) return json({ errors: [{ code: 'NOT_FOUND' }] }, 404);
      if (/^\/v2\/invoices\/[^/]+$/.test(url.pathname) && init.method === 'PUT') { w.dueMoves = (w.dueMoves || []).concat([body.invoice.payment_requests[0]]); return json({ invoice: {} }); }
      if (/^\/v2\/invoices\/[^/]+$/.test(url.pathname) && w.sqState[url.pathname.split('/').pop()]) return json({ invoice: { id: url.pathname.split('/').pop(), version: 1, public_url: 'https://pay.example/inv', ...w.sqState[url.pathname.split('/').pop()] } });
      { const id = url.pathname.split('/').pop(), st = w.invoices[id];
        if (/^\/v2\/invoices\/[^/]+$/.test(url.pathname) && st) return json({ invoice: { id, version: 1, order_id: st.order_id, status: w.paid[id] ? 'PAID' : w.published[id] ? 'UNPAID' : 'DRAFT', ...(w.published[id] ? { public_url: 'https://pay.example/inv' } : {}),
          payment_requests: st.payment_requests.map((q) => ({ uid: 'BAL', ...q, total_completed_amount_money: { amount: w.paid[id] || 0 }, reminders: (q.reminders || []).map((r, k) => ({ uid: `R${k + 1}`, status: k === 0 ? 'SENT' : 'PENDING', ...r })) })) } }); }
      if (/^\/v2\/invoices\/[^/]+$/.test(url.pathname)) return json({ invoice: { version: 1, public_url: 'https://pay.example/inv', payment_requests: [{ uid: 'DEP', request_type: 'DEPOSIT', due_date: '2026-11-13' }, { uid: 'BAL', request_type: 'BALANCE', due_date: '2000-01-01', reminders: [{ uid: 'R1', relative_scheduled_days: -6, status: 'SENT' }, { uid: 'R2', relative_scheduled_days: -3, status: 'PENDING' }] }] } });
    }
    throw new Error(`test: refused ${url.hostname}${url.pathname}`);
  };
  return w;
}
async function call(w, path, body, { env = baseEnv, phone = PHONE, admin = false, raw, headers = {} } = {}) {
  globalThis.fetch = w.fetch;
  const h = { 'Content-Type': 'application/json', ...headers };
  if (phone) h['X-IAH-Session'] = session(phone);
  if (admin) h.Authorization = 'Bearer ADMIN';
  const res = await worker.fetch(new Request(`https://worker.example.com${path}`, { method: 'POST', headers: h, body: raw ?? JSON.stringify(body) }), env);
  return { status: res.status, data: await res.json() };
}
const LID = slug(A);
const depRow = (w, n = 1) => w.tabs['Square Deposits'][n] || [];

{ const w = world({ shown: '' }); const r = await call(w, '/reserve-request', { listingId: LID, inspected: true });
  eq('not toured: refused with the call-us message', [r.data.ok, r.data.message], [false, MSG.notToured]);
  eq('not toured: Square never called', w.square.length, 0);
  eq('not toured: Aaron told', w.telegrams.some((x) => x.includes('Reserve refused')), true); }
{ const w = world({ shown: '', appts: [`${A} | 2026-11-20 | `] }); const r = await call(w, '/reserve-check', { listingId: LID });
  eq('booked-but-not-toured is refused', r.data.message, MSG.notToured); }
{ const w = world({ shown: '', appts: [`${A} | 2026-11-01 | Completed`] }); const r = await call(w, '/reserve-check', { listingId: LID });
  eq('Completed appointment is enough', r.data.ok, true); }
{ const w = world(); const r = await call(w, '/reserve-check', { listingId: LID });
  eq('check: deposit is half the CURRENT Sheet down', [r.data.ok, r.data.down, r.data.deposit, r.data.isIL], [true, '$3,000', '$1,500', true]);
  eq('check: IL checkbox shown', r.data.checkbox.endsWith('after 3 business days.'), true); }
{ const w = world({ down: '$2,400', area: 'MO - St. Louis' }); const r = await call(w, '/reserve-check', { listingId: LID });
  eq('check: down changed in Sheet -> new amount, non-IL', [r.data.deposit, r.data.isIL, r.data.checkbox.endsWith('non-refundable.')], ['$1,200', false, true]); }
{ const w = world({ status: 'Pending' }); const r = await call(w, '/reserve-request', { listingId: LID, inspected: true });
  eq('Pending home is refused, no Square', [r.data.message, w.square.length], [MSG.notAvailable, 0]); }
{ const w = world({ down: '' }); const r = await call(w, '/reserve-request', { listingId: LID, inspected: true });
  eq('blank down -> call us, no Square', [r.data.message, w.square.length], [MSG.needsCall, 0]); }
{ const w = world({ email: '' }); const r = await call(w, '/reserve-request', { listingId: LID, inspected: true });
  eq('no email -> asked to add it', r.data.message, MSG.noEmail); }
{ const w = world(); const r = await call(w, '/reserve-request', { listingId: LID });
  eq('box not ticked -> refused, no Square', [r.status, w.square.length], [400, 0]); }
{ const w = world(); const r = await call(w, '/reserve-request', { listingId: LID, inspected: true }, { phone: null });
  eq('no session -> 401', r.status, 401); }
{ const w = world(); const r = await call(w, '/reserve-request', { listingId: LID, inspected: true }, { env: { ...baseEnv, RESERVE_PUBLIC: 'false' } });
  eq('not public yet: buyer refused, no Square', [r.status, w.square.length], [403, 0]); }
{ const w = world(); const r = await call(w, '/reserve-check', { listingId: LID, phone: PHONE }, { env: { ...baseEnv, RESERVE_PUBLIC: 'false' }, phone: null, admin: true });
  eq('not public yet: Aaron (admin) can test for a buyer', r.data.ok, true); }

let paidWorld;
{ const w = world(); const r = await call(w, '/reserve-request', { listingId: LID, inspected: true });
  const [dep, rest, full] = ['INV1', 'INV2', 'INV3'].map((k) => w.invoices[k]);
  const today = invoiceDate(0, Date.now(), 'Pacific/Kiritimati'), in7 = invoiceDate(7, Date.now(), 'Pacific/Kiritimati');
  eq('request: ok', r.data.ok, true);
  // Aaron 2026-12-30: a payment schedule blocks Square's goods-and-services box, so three single-payment invoices ("Three invoices").
  eq('request: three invoices, each with its own order: deposit, rest, full', [Object.keys(w.invoices).length, w.orders.map((o) => o.line_items[0].base_price_money.amount)], [3, [150000, 150000, 300000]]);
  eq('request: each invoice is one payment (no schedule)', [dep, rest, full].map((x) => [x.payment_requests.length, x.payment_requests[0].request_type]), [[1, 'BALANCE'], [1, 'BALANCE'], [1, 'BALANCE']]);
  eq('request: deposit and full due today, rest due in 7 days (Square location time zone)', [dep, rest, full].map((x) => x.payment_requests[0].due_date), [today, in7, today]);
  eq('request: titles say which is which, in Aaron\'s words (deposit, balance, full upfront amount)', [dep.title, rest.title, full.title], [`Pat Example - ${A} - Deposit`, `Pat Example - ${A} - Balance`, `Pat Example - ${A} - Full upfront amount`]);
  eq('request: Earline settings on all three (Cash App + card only, card on file)', [dep, rest, full].every((x) => JSON.stringify(x.accepted_payment_methods) === JSON.stringify({ card: true, cash_app_pay: true, bank_account: false, square_gift_card: false, buy_now_pay_later: false }) && x.store_payment_method_enabled === true), true);
  eq('request: reminders: deposit/full after the due day, rest around its due day', [dep.payment_requests[0].reminders.map((x) => x.relative_scheduled_days), full.payment_requests[0].reminders.map((x) => x.relative_scheduled_days), rest.payment_requests[0].reminders.map((x) => x.relative_scheduled_days)], [[1, 3], [1, 3], [-6, -3, 0, 1, 3]]);
  eq('request: before-deposit reminders', [dep.payment_requests[0].reminders[0].message, full.payment_requests[0].reminders[0].message], [`Your home at ${A} is not reserved yet. Pay the $1,500 deposit to hold it before someone else does.`, `Your home at ${A} is not reserved yet. Pay the $3,000 upfront amount to hold it before someone else does.`]);
  eq('request: deposit message is personal and never mentions the PDF', [dep.description.startsWith(`Hi Pat,\n\nHere's how to reserve ${A}:`), /attach|example agreement/i.test(dep.description)], [true, false]);
  eq('request: deposit steps with Aaron\'s edits, rest as a separate invoice', ['1. Pay $1,500 now to hold the home. As soon as it\'s received, we take it off the market for you.', '2. Pay the $1,500 balance within 7 days. It comes as a separate invoice.', 'Your full closing packet will be ready to review the day after payment.', '3. Once the full $3,000 is received, we can close and the home is yours.'].every((x) => dep.description.includes(x)), true);
  eq('request: deposit message no longer offers "the whole now" (that invoice can\'t take more)', dep.description.includes('Or the whole'), false);
  eq('request: closing packet line sits between steps 1 and 2', /1\. Pay [^\n]*\nYour full closing packet will be ready to review the day after payment\.\n\n2\. Pay[^\n]*\n\n3\. Once[^\n]*\n\nGood to know:\n\n- [^\n]*\n\n- [^\n]*\n\n- The home is sold as-is\.$/.test(dep.description), true);
  eq('request: full message: pay it all, deposit part named, as-is', [full.description.includes('1. Pay the full $3,000 now.'), full.description.includes('$1,500 of this payment is the deposit.'), full.description.endsWith('- The home is sold as-is.')], [true, true, true]);
  eq('request: balance message: the remaining amount and the 7-day rule', [rest.description.includes(`This is the balance of the upfront amount for ${A}: $1,500.`), rest.description.includes('within 7 days of paying your deposit')], [true, true]);
  eq('request: IL home gets the 3-business-day refund line (deposit and full)', [dep, full].map((x) => [/You can get (the \$1,500 deposit|it) back if you ask in writing within 3 business days/.test(x.description), /not refundable, unless/.test(x.description)]), [[true, false], [true, false]]);
  eq('request: invoices carry no terms text (kept in Terms Agreed)', [dep, rest, full].some((x) => /Illinois properties only|Reservation Deposit Terms|You ticked|1\. Amount\./.test(x.description)), false);
  eq('request: drafts only (no publish) while auto-send is off', w.square.some((x) => x.endsWith('/publish')), false);
  eq('request: photo attached to each', w.square.filter((x) => x.endsWith('/attachments')).length, 3);
  const d = depRow(w);
  eq('request: logged in Square Deposits with all three invoice ids', [d[1], d[2], d[3], d[4], d[7], d[8], d[9], d[10], d[11]], ['deposit:INV1 balance:INV2 full:INV3', 'Draft', 'sandbox', PHONE, A, 'ROW-A', 'IL', '$3,000', '$1,500']);
  eq('request: what the buyer agreed to is recorded', [/^Agreed \d{4}-.* by the buyer, signed in by text code/.test(d[15] || ''), (d[15] || '').includes('Ticked: "I have inspected this property'), (d[15] || '').includes('Illinois properties only'), (d[15] || '').includes('7. As-is.')], [true, true, true, true]);
  const alert = w.telegrams.find((x) => x.startsWith('🏠 Reservation request')) || '';
  eq('request: alert names the 3 drafts, what to send, goods-and-services, and the Square link', [alert.includes('Deposit $1,500, Balance $1,500, Full upfront amount $3,000'), alert.includes('Goods and services confirmation'), alert.includes(SQUARE_INVOICES_URL)], [true, true, true]);
  eq('request: Aaron told it is a sandbox test', alert.includes('Reservation request [SANDBOX TEST]') && alert.includes('deposit $1,500'), true);
  eq('request: every alert went to the FILLING group', w.tgChats.every((c) => c === FILLING_TELEGRAM_CHAT_ID) && w.tgChats.length > 0, true);
  const again = await call(w, '/reserve-request', { listingId: LID, inspected: true });
  eq('second click: no more invoices', [again.data.already, Object.keys(w.invoices).length], [true, 3]);
  paidWorld = w; }
{ const w = world(); await call(w, '/reserve-request', { listingId: LID, inspected: true }, { env: { ...baseEnv, RESERVE_AUTO_SEND: 'true' } });
  eq('auto-send on: only the deposit invoice published, logged Sent', [w.square.filter((x) => x.endsWith('/publish')), depRow(w)[2]], [['POST /v2/invoices/INV1/publish'], 'Sent']); }

// Real-time alerts (Aaron 2026-12-30: "from the second they click that reserve button and click through the disclaimer").
{ const kv = new Map(); const KV = { get: async (k) => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); } };
  const w = world(); await call(w, '/reserve-check', { listingId: LID }, { env: { ...baseEnv, BUYERS_KV: KV } });
  eq('pop-up opened: FILLING told at once who, which home, what deposit', [w.telegrams.length, w.telegrams[0], w.tgChats[0]], [1, `🔔 Reserve opened: Pat Example ${PHONE} is reading the terms for ${A} now (deposit $1,500 of $3,000).`, FILLING_TELEGRAM_CHAT_ID]);
  await call(w, '/reserve-check', { listingId: LID }, { env: { ...baseEnv, BUYERS_KV: KV } });
  eq('pop-up reopened within 30 minutes: not repeated', w.telegrams.length, 1);
  const w2 = world({ email: '' }); await call(w2, '/reserve-check', { listingId: LID });
  eq('pop-up refused (no email): FILLING told what they were told', w2.telegrams[0], `🔔 Reserve tried: Pat Example ${PHONE} on ${A}, but was told: "${MSG.noEmail}"`);
  const w3 = world({ email: '' }); await call(w3, '/reserve-request', { listingId: LID, inspected: true });
  eq('request refused (no email): FILLING told too', w3.telegrams.some((x) => x.startsWith('🏠 Reserve refused:') && x.includes(MSG.noEmail)), true); }
{ // Telegram refuses the group: tried twice, then Aaron's own chat, marked.
  const w = world(); w.tgRefuse = { [FILLING_TELEGRAM_CHAT_ID]: true }; await call(w, '/reserve-request', { listingId: LID, inspected: true });
  eq('FILLING refused: tried twice, then sent to Aaron\'s own chat with a note', [w.tgTries.slice(0, 3), w.tgChats[0] !== FILLING_TELEGRAM_CHAT_ID, w.telegrams[0].startsWith('(Couldn\'t post this in the FILLING group.)')], [[FILLING_TELEGRAM_CHAT_ID, FILLING_TELEGRAM_CHAT_ID, w.tgChats[0]], true, true]); }

{ // The group id is a Worker secret (kept out of this public repo); without it alerts still reach Aaron, and the check says so.
  const w = world(); const env = { ...baseEnv, FILLING_TELEGRAM_CHAT_ID: '' }; await call(w, '/reserve-request', { listingId: LID, inspected: true }, { env });
  eq('no group id: alert sent to Aaron\'s own chat', [w.tgChats.length > 0, w.tgChats.includes(''), w.telegrams[0].startsWith("(Couldn't post this in the FILLING group.)")], [true, false, true]);
}
// Two requests at once (dropped connection and a second tap, or two tabs): both read the tab before either has written its row (L111).
for (const auto of ['false', 'true']) { const w = world(), go = () => call(w, '/reserve-request', { listingId: LID, inspected: true }, { env: { ...baseEnv, RESERVE_AUTO_SEND: auto } });
  let here = 0, open; const both = new Promise((r) => { open = r; }); w.meet = () => { if (++here === 2) open(); return both; };
  const r = await Promise.all([go(), go()]);
  eq(`two requests at once (auto-send ${auto}): the test really had both read first`, here, 2);
  eq(`two requests at once (auto-send ${auto}): one set of invoices, one row, both told ok`, [r.map((x) => x.data.ok), Object.keys(w.invoices).length, w.tabs['Square Deposits'].length, depRow(w)[2]], [[true, true], 3, 2, auto === 'true' ? 'Sent' : 'Draft']); }
{ const w = world(); w.hiccup = 1; const r = await call(w, '/reserve-request', { listingId: LID, inspected: true });
  eq('Square busy once: tried again, one set of invoices', [r.data.ok, Object.keys(w.invoices).length], [true, 3]); }
{ const w = world(), go = () => call(w, '/reserve-request', { listingId: LID, inspected: true }); await go(); depRow(w)[2] = 'Canceled'; await go();
  eq('after a canceled reservation the buyer gets new invoices', [Object.keys(w.invoices).length, depRow(w, 2)[1]], [6, 'deposit:INV4 balance:INV5 full:INV6']); }
{ const w = world(), go = () => call(w, '/reserve-request', { listingId: LID, inspected: true }); await go(); w.tabs['Square Deposits'].pop(); w.gone.INV3 = 1; await go();
  eq('row removed and an invoice deleted in Square: new invoices, not the deleted one', [Object.keys(w.invoices).length, depRow(w)[1]], [6, 'deposit:INV4 balance:INV5 full:INV6']); }
{ eq('invoice id cell: three ids round-trip; an old one-id row reads as legacy', [parseInvoiceIds(invoiceIdsCell({ deposit: 'a', balance: 'b', full: 'c' })), parseInvoiceIds('inv:0-OLD')], [{ all: ['a', 'b', 'c'], deposit: 'a', balance: 'b', full: 'c' }, { legacy: 'inv:0-OLD', all: ['inv:0-OLD'] }]);
  eq('decline codes in plain words', [declineWords('ADDRESS_VERIFICATION_FAILURE'), declineWords('NEW_CODE')], ["the billing ZIP code didn't match the card", "Square's code NEW_CODE"]); }

// ---------- webhook ----------
const sign = (raw) => createHmac('sha256', 'whkey').update('https://worker.example.com/square-webhook' + raw).digest('base64');
{ // Sandbox money must never touch the real listing or buyer.
  const w = world(); await call(w, '/reserve-request', { listingId: LID, inspected: true });
  const raw = JSON.stringify({ type: 'invoice.payment_made', data: { object: { invoice: { id: 'INV1', status: 'PARTIALLY_PAID', payment_requests: [{ total_completed_amount_money: { amount: 150000 } }] } } } });
  await call(w, '/square-webhook', null, { phone: null, raw, headers: { 'x-square-hmacsha256-signature': createHmac('sha256', 'whkey').update('https://worker.example.com/square-webhook' + raw).digest('base64') } });
  eq('sandbox paid: deposit row Paid, real listing and buyer untouched', [depRow(w)[2], w.tabs.PROPERTIES[2][0], w.tabs['App: Logins'][1][LI.stage]], ['Deposit paid', 'Available', 'First Showing Done']);
  eq('sandbox paid: Aaron told it was a test', w.telegrams.at(-1).startsWith('💰 [SANDBOX TEST]'), true);
  eq('sandbox paid: agreement drafted in eSignatures TEST mode', [w.esig.length, (w.esig[0] || {}).test], [1, 'yes']); }
{ // A row that already has an agreement never gets a second one.
  const w = world(); await call(w, '/reserve-request', { listingId: LID, inspected: true }); w.tabs['Square Deposits'][1][16] = 'https://esignatures.com/draft_contracts/OLD/edit (made by hand)';
  const raw = JSON.stringify({ type: 'invoice.payment_made', data: { object: { invoice: { id: 'INV1', status: 'PARTIALLY_PAID', payment_requests: [{ total_completed_amount_money: { amount: 150000 } }] } } } });
  await call(w, '/square-webhook', null, { phone: null, raw, headers: { 'x-square-hmacsha256-signature': createHmac('sha256', 'whkey').update('https://worker.example.com/square-webhook' + raw).digest('base64') } });
  eq('existing agreement: not drafted again', [w.esig.length, depRow(w)[16]], [0, 'https://esignatures.com/draft_contracts/OLD/edit (made by hand)']); }
{ // A note in the Agreement column is not an agreement (11/13: a backfill note blocked Earline's test).
  const w = world(); await call(w, '/reserve-request', { listingId: LID, inspected: true }); w.tabs['Square Deposits'][1][16] = 'None: sandbox test made before this column existed';
  const raw = JSON.stringify({ type: 'invoice.payment_made', data: { object: { invoice: { id: 'INV1', status: 'PARTIALLY_PAID', payment_requests: [{ total_completed_amount_money: { amount: 150000 } }] } } } });
  await call(w, '/square-webhook', null, { phone: null, raw, headers: { 'x-square-hmacsha256-signature': createHmac('sha256', 'whkey').update('https://worker.example.com/square-webhook' + raw).digest('base64') } });
  eq('a note in the Agreement cell does not block drafting', w.esig.length, 1); }
{ // An eSignatures failure never blocks recording the deposit.
  const w = world(); w.esigFail = true; await call(w, '/reserve-request', { listingId: LID, inspected: true }); w.tabs['Square Deposits'][1][3] = 'production';
  const raw = JSON.stringify({ type: 'invoice.payment_made', data: { object: { invoice: { id: 'INV1', status: 'PARTIALLY_PAID', payment_requests: [{ total_completed_amount_money: { amount: 150000 } }] } } } });
  const r = await call(w, '/square-webhook', null, { phone: null, raw, headers: { 'x-square-hmacsha256-signature': createHmac('sha256', 'whkey').update('https://worker.example.com/square-webhook' + raw).digest('base64') } });
  eq('eSignatures down: deposit still recorded and home reserved, Aaron told', [r.status, depRow(w)[2], w.tabs.PROPERTIES[2][0], w.telegrams.at(-1).includes('agreement draft FAILED')], [200, 'Deposit paid', 'Pending', true]); }
// Square reports each payment request's completed amount; status PARTIALLY_PAID until all is paid.
const payEvt = (id, paid, status) => JSON.stringify({ type: 'invoice.payment_made', data: { object: { invoice: { id, status, payment_requests: [{ request_type: 'DEPOSIT', total_completed_amount_money: { amount: Math.min(paid, 150000) } }, { request_type: 'BALANCE', total_completed_amount_money: { amount: Math.max(0, paid - 150000) } }] } } } });
const paidEvent = (id) => payEvt(id, 150000, 'PARTIALLY_PAID');
// Since 2026-12-30 each invoice is one payment: the event for one invoice, paid in full. w.paid tells the fake Square what's paid.
const one = (w, id, cents) => { w.paid[id] = cents; return JSON.stringify({ type: 'invoice.payment_made', data: { object: { invoice: { id, status: 'PAID', payment_requests: [{ request_type: 'BALANCE', total_completed_amount_money: { amount: cents } }] } } } }); };
{ const w = paidWorld; w.published.INV2 = 1; /* Aaron sent the Rest invoice */ const raw = one(w, 'INV1', 150000);
  w.tabs['Square Deposits'][1][3] = 'production'; // live-money path
  const bad = await call(w, '/square-webhook', null, { phone: null, raw, headers: { 'x-square-hmacsha256-signature': 'nope' } });
  eq('webhook: bad signature refused, nothing written', [bad.status, depRow(w)[2]], [401, 'Draft']);
  const ok = await call(w, '/square-webhook', null, { phone: null, raw, headers: { 'x-square-hmacsha256-signature': sign(raw) } });
  eq('webhook: deposit paid -> row Deposit paid', [ok.status, depRow(w)[2], depRow(w)[13]], [200, 'Deposit paid', '$1,500']);
  eq('webhook: property -> Pending', w.tabs.PROPERTIES[2][0], 'Pending');
  eq('webhook: other property untouched', w.tabs.PROPERTIES[1][0], 'Available');
  eq('webhook: buyer Stage + Deposit Property set', [w.tabs['App: Logins'][1][LI.stage], w.tabs['App: Logins'][1][LI.dep]], ['Deposit Received', A]);
  { const e = w.esig[0] || {}; const f = Object.fromEntries((e.placeholder_fields || []).map((x) => [x.placeholder_key, x.replace_with_text]));
    eq('deposit paid: one draft agreement, IL template, live mode, Aaron finishes it', [w.esig.length, e.template_id, e.save_as_draft, e.test], [1, AGREEMENT_TEMPLATE.id, 'yes', 'no']);
    eq('deposit paid: buyer signs 1st, seller 2nd with a stand-in email; title has no date', [e.signers.map((x) => [x.name, x.signing_order]), e.signers[1].email, e.title], [[['Pat Example', '1'], ['Seller Example LLC', '2']], SELLER_EMAIL_PLACEHOLDER, `${A} - Deposit Receipt & Deposit Agreement - Pat Example`]);
    eq('deposit paid: agreement filled from the Sheet + Square', [f['SELLER-NAME'], f['BUYER-NAME'], f['PROPERTY-ADDRESS'], f['first-DEPOSIT-AMOUNT'], f['second-DEPOSIT-AMOUNT'], f['full-Deposit-Date'], f['PAY-LINK']], ['Seller Example LLC', 'Pat Example', A, '1,500', '1,500', `${invoiceDate(7, Date.now(), 'Pacific/Kiritimati').slice(5, 7)}/${invoiceDate(7, Date.now(), 'Pacific/Kiritimati').slice(8)}/${invoiceDate(7, Date.now(), 'Pacific/Kiritimati').slice(0, 4)}`, 'https://pay.example/inv']);
    eq('deposit paid: agreement link logged and sent to Aaron', [/draft_contracts\/C1\/edit/.test(depRow(w)[16] || ''), w.telegrams.at(-1).includes('📝 Deposit agreement drafted')], [true, true]); }
  { const want = invoiceDate(7, Date.now(), 'Pacific/Kiritimati'); const when = new Date(want + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });
    const note = `Your home at ${A} is reserved. Please pay the remaining $1,500 by ${when} to keep your reservation.`;
    eq('deposit paid: the Balance invoice moved to 7 days after the deposit, unsent reminders say reserved', [w.square.filter((x) => x.startsWith('PUT')), w.dueMoves], [['PUT /v2/invoices/INV2'], [{ uid: 'BAL', due_date: want, reminders: [-3, 0, 1, 3].map((d, k) => ({ uid: `R${k + 2}`, relative_scheduled_days: d, message: note })) }]]); }
  eq('deposit paid: alert has the Square link and says to delete the unused Full draft', [w.telegrams.some((x) => x.startsWith('💰 DEPOSIT PAID') && x.includes(SQUARE_INVOICES_URL)), w.telegrams.some((x) => x.includes('delete the unused Full upfront amount draft'))], [true, true]);
  eq('webhook: Aaron told, with IL note', w.telegrams.some((x) => x.startsWith('💰 DEPOSIT PAID') && x.includes('3 business days')), true);
  const n = w.telegrams.length;
  await call(w, '/square-webhook', null, { phone: null, raw, headers: { 'x-square-hmacsha256-signature': sign(raw) } });
  eq('webhook: repeat delivery changes nothing, no second alert', w.telegrams.length, n);
  const full = one(w, 'INV2', 150000);
  await call(w, '/square-webhook', null, { phone: null, raw: full, headers: { 'x-square-hmacsha256-signature': sign(full) } });
  eq('rest paid: no second agreement, due date not moved again', [w.esig.length, w.dueMoves.length], [1, 1]);
  eq('webhook: rest paid -> Paid in full, Stage left for Aaron', [depRow(w)[2], depRow(w)[13], w.tabs['App: Logins'][1][LI.stage], w.telegrams.at(-1).startsWith('💰 PAID IN FULL')], ['Paid in full', '$3,000', 'Deposit Received', true]);
  const n2 = w.telegrams.length;
  await call(w, '/square-webhook', null, { phone: null, raw: full, headers: { 'x-square-hmacsha256-signature': sign(full) } });
  eq('webhook: repeat full-payment delivery is silent', w.telegrams.length, n2);
  // Second buyer had an invoice too ("Allow both") and pays after.
  w.tabs.PROPERTIES[2][0] = 'Pending';
  w.tabs['Square Deposits'].push(['t', 'INV9', 'Draft', 'production', PHONE2, 'Sam Second', 's@example.com', A, 'ROW-A', 'IL', '$3,000', '$1,500', '', '', '', '']);
  const raw2 = paidEvent('INV9');
  await call(w, '/square-webhook', null, { phone: null, raw: raw2, headers: { 'x-square-hmacsha256-signature': sign(raw2) } });
  eq('webhook: second payer flagged for refund', [depRow(w, 2)[2], depRow(w, 2)[14]], ['Deposit paid', 'Second payer: refund per terms item 6(a)']);
  eq('webhook: second payer does not change their Stage', w.tabs['App: Logins'][2][LI.stage], 'First Showing Done');
  eq('webhook: Aaron told to refund', w.telegrams.at(-1).includes('SECOND deposit'), true);
  const more = payEvt('INV9', 300000, 'PAID');
  await call(w, '/square-webhook', null, { phone: null, raw: more, headers: { 'x-square-hmacsha256-signature': sign(more) } });
  eq('webhook: second payer paying the rest is told to refund all', w.telegrams.at(-1).includes('Refund all of it'), true); }
{ // Paying the Full invoice at once reserves too.
  const w = world(); await call(w, '/reserve-request', { listingId: LID, inspected: true }); w.tabs['Square Deposits'][1][3] = 'production';
  const raw = one(w, 'INV3', 300000);
  await call(w, '/square-webhook', null, { phone: null, raw, headers: { 'x-square-hmacsha256-signature': sign(raw) } });
  eq('paid in full at once: reserved and logged', [depRow(w)[2], w.tabs.PROPERTIES[2][0], w.tabs['App: Logins'][1][LI.stage]], ['Paid in full', 'Pending', 'Deposit Received']);
  eq('paid in full at once: told to delete the unused Deposit and Rest drafts, no due-date move', [w.telegrams.some((x) => x.includes('delete the unused Deposit and Balance drafts')), (w.dueMoves || []).length], [true, 0]); }
{ // Deposit paid, then the Full invoice paid too by mistake: told to refund the extra.
  const w = world(); await call(w, '/reserve-request', { listingId: LID, inspected: true }); w.tabs['Square Deposits'][1][3] = 'production';
  const a = one(w, 'INV1', 150000); await call(w, '/square-webhook', null, { phone: null, raw: a, headers: { 'x-square-hmacsha256-signature': sign(a) } });
  const b = one(w, 'INV3', 300000); await call(w, '/square-webhook', null, { phone: null, raw: b, headers: { 'x-square-hmacsha256-signature': sign(b) } });
  eq('overpaid: Paid in full with $4,500, told to refund $1,500', [depRow(w)[2], depRow(w)[13], w.telegrams.at(-1).includes('$1,500 more than the upfront amount')], ['Paid in full', '$4,500', true]); }
{ // Rest invoice not sent yet when the deposit comes in: the agreement says so instead of a dead link.
  const w = world(); await call(w, '/reserve-request', { listingId: LID, inspected: true });
  const a = one(w, 'INV1', 150000); await call(w, '/square-webhook', null, { phone: null, raw: a, headers: { 'x-square-hmacsha256-signature': sign(a) } });
  eq('balance unsent: agreement drafted, Aaron told to send the Balance invoice and paste its link', [w.esig.length, w.telegrams.at(-1).includes('The Balance invoice isn\x27t sent yet')], [1, true]); }
{ // Less than the deposit does not reserve.
  const w = world(); await call(w, '/reserve-request', { listingId: LID, inspected: true }); w.tabs['Square Deposits'][1][3] = 'production';
  const raw = payEvt('INV1', 50000, 'PARTIALLY_PAID');
  await call(w, '/square-webhook', null, { phone: null, raw, headers: { 'x-square-hmacsha256-signature': sign(raw) } });
  eq('below the deposit: not reserved', [depRow(w)[2], w.tabs.PROPERTIES[2][0]], ['Partly paid', 'Available']); }
{ // Aaron, signed in as himself AND as admin, can test as a buyer.
  const w = world(); const r = await call(w, '/reserve-check', { listingId: LID, phone: PHONE2 }, { phone: '+19995550000', admin: true });
  eq('admin with own session can act for a buyer', r.data.ok, true);
  await call(w, '/reserve-request', { listingId: LID, phone: PHONE2, inspected: true }, { phone: '+19995550000', admin: true });
  eq('admin test is labelled as such in the agreement record', /by Aaron \(admin test\)/.test(depRow(w)[15] || ''), true);
  // PHONE hasn't toured, PHONE2 has: a non-admin naming PHONE2 must still be judged as PHONE.
  const w2 = world({ shown: '' }); const r2 = await call(w2, '/reserve-check', { listingId: LID, phone: PHONE2 }, { phone: PHONE });
  eq('a buyer cannot act for someone else (body phone ignored)', r2.data.message, MSG.notToured); }

{ // The webhook answers Square before doing the slow work (ctx.waitUntil).
  const w = world(); await call(w, '/reserve-request', { listingId: LID, inspected: true });
  const raw = JSON.stringify({ type: 'invoice.payment_made', data: { object: { invoice: { id: 'INV1', status: 'PARTIALLY_PAID', payment_requests: [{ total_completed_amount_money: { amount: 150000 } }] } } } });
  globalThis.fetch = w.fetch; const pending = [];
  const res = await worker.fetch(new Request('https://worker.example.com/square-webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'x-square-hmacsha256-signature': createHmac('sha256', 'whkey').update('https://worker.example.com/square-webhook' + raw).digest('base64') }, body: raw }), baseEnv, { waitUntil: (p) => pending.push(p) });
  const answeredFirst = res.status === 200 && pending.length === 1 && depRow(w)[2] !== 'Deposit paid';
  await Promise.all(pending);
  eq('webhook answers at once, then records the deposit in the background', [answeredFirst, depRow(w)[2], w.telegrams.some((x) => x.includes('📝 Deposit agreement drafted'))], [true, 'Deposit paid', true]); }

// ---------- Completed appointment also marks the house shown ----------
{ const w = world({ shown: '' });
  const r = await call(w, '/admin/update-appointment', { phone: PHONE, slot: 1, address: A, date: '2026-11-01', status: 'Completed' }, { phone: null, admin: true });
  eq('Completed -> added to Shown Properties', [r.data.ok, w.tabs['App: Logins'][1][LI.shown]], [true, A]);
  const r2 = await call(w, '/admin/update-appointment', { phone: PHONE, slot: 1, address: A, date: '2026-11-01', status: 'Completed' }, { phone: null, admin: true });
  eq('Completed again -> not duplicated', [r2.data.shownAdded, w.tabs['App: Logins'][1][LI.shown]], [false, A]); }
{ const w = world({ shown: '' });
  await call(w, '/admin/update-appointment', { phone: PHONE, slot: 1, address: A, date: '2026-11-01', status: 'Canceled' }, { phone: null, admin: true });
  eq('Canceled -> Shown untouched', w.tabs['App: Logins'][1][LI.shown], ''); }

// Buyer-facing reserve text never says "down payment" (East St. Louis can't; Aaron 2026-11-13).
{ const w = world(); await call(w, '/reserve-request', { listingId: LID, inspected: true }); const inv = w.invoices.INV1;
  const chk = await call(world(), '/reserve-check', { listingId: LID });
  const app = readFileSync(new URL('../docs/js/app.js', import.meta.url), 'utf8');
  const popup = app.slice(app.indexOf('async function openReserve'), app.indexOf('function backToList'));
  const texts = [inv.title, inv.description, w.lastOrder.line_items[0].name, JSON.stringify(inv.payment_requests), JSON.stringify(chk.data), popup.replace(/data\.down/g, '')];
  eq('no "down payment" in terms, invoice, pop-up', texts.filter((x) => /down\s*payment/i.test(x)).length, 0); }

// Pull-to-refresh must ignore touches inside pop-ups (Aaron 2026-11-13: scrolling
// up in the Reserve pop-up refreshed the page). Source check on the gesture code.
{ const app = readFileSync(new URL('../docs/js/app.js', import.meta.url), 'utf8');
  const ptr = app.slice(app.indexOf('function initPullToRefresh'), app.indexOf('"touchmove"', app.indexOf('function initPullToRefresh')));
  eq('pull-to-refresh skips touches inside pop-ups', ptr.includes('closest(".id-lightbox-overlay")'), true); }


// ---------- health check + failure alerts (Aaron 2026-11-13: "I don't want
// there to be glitches and they go unnoticed") ----------
const PROD = { ...baseEnv, SQUARE_ENV: 'production' };
const health = async (w, env = PROD, opts = { daily: true }) => { globalThis.fetch = w.fetch; const out = await worker.__reserveForTests.runHealthCheck(env, opts); return out; };
const balReq = (paid, due = '2099-01-01') => [{ uid: 'DEP', request_type: 'DEPOSIT', due_date: '2026-11-13', total_completed_amount_money: { amount: paid } }, { uid: 'BAL', request_type: 'BALANCE', due_date: due, reminders: [{ uid: 'R2', relative_scheduled_days: -3, status: 'PENDING' }], total_completed_amount_money: { amount: 0 } }];
{ const src = readFileSync(new URL('../admin/reserve.js', import.meta.url), 'utf8');
  const used = [...new Set([...src.matchAll(/"(iah\.(?:prop|login|dep)\.[A-Za-z]+)"/g)].map((m) => m[1]))].filter((k) => k !== 'iah.login.appointment').sort();
  eq('health check covers every tagged column the code uses', HEALTH_COLUMNS.map((x) => x[0]).sort(), used); }
{ const w = world(); const r = await health(w);
  eq('health: all good -> one short morning line', [r.problems, w.telegrams.length, /all good/.test(w.telegrams[0] || '')], [[], 1, true]);
  const w2 = world(); await health(w2, PROD, { daily: false });
  eq('health: all good off the morning run -> silent', w2.telegrams.length, 0); }
{ const w = world(); w.subs = []; w.siteJs = '// app code without the button'; w.esigTplStatus = 401; const r = await health(w, { ...PROD, SQUARE_WEBHOOK_SIGNATURE_KEY: '' }, { daily: false });
  eq('health: webhook gone, site lost the button, eSignatures token bad, key missing -> all reported', [r.problems.some((x) => x.includes('webhook')), r.problems.some((x) => x.includes('no longer has the Reserve button')), r.problems.some((x) => x.includes('eSignatures')), r.problems.some((x) => x.includes('SQUARE_WEBHOOK_SIGNATURE_KEY')), w.telegrams.length === 1 && w.telegrams[0].startsWith('🩺')], [true, true, true, true, true]); }
{ // The same alert at most once per 3 hours (11/13: a test schedule repeated one every minute).
  const kv = new Map(); const KV = { get: async (k) => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); } };
  const w = world(); w.subs = []; const env = { ...PROD, BUYERS_KV: KV }; const t0 = Date.parse('2026-11-14T05:00:00Z');
  for (let m = 0; m < 10; m++) await health(w, env, { daily: false, now: t0 + m * 60e3 });
  eq('health: same alert every minute -> sent once', w.telegrams.length, 1);
  await health(w, env, { daily: false, now: t0 + 180 * 60e3 });
  eq('health: still broken 3 hours later -> sent again', w.telegrams.length, 2);
  w.subs = [{ enabled: false, notification_url: 'x/square-webhook', event_types: [] }]; w.siteJs = '';
  await health(w, env, { daily: false, now: t0 + 181 * 60e3 });
  eq('health: a different problem -> sent at once', w.telegrams.length, 3); }
{ const w = world(); w.subs[0].enabled = false; const r = await health(w, PROD, { daily: false });
  eq('health: webhook switched off -> problem', r.problems.some((x) => x.includes('switched off')), true); }
{ const w = world(); w.subs[0].event_types = ['invoice.created']; eq('health: webhook no longer sends payments -> problem', (await health(w, PROD, { daily: false })).problems.length, 1); }
{ const w = world(); w.siteJs = 'fetch("/reserve-request")'; eq('health: site lost the button code -> problem', (await health(w, PROD, { daily: false })).problems.some((x) => x.includes('no longer has the Reserve button')), true); }
{ const w = world(); w.siteJs = '<html>error page</html>'; const p = (await health(w, PROD, { daily: false })).problems; // 2026-12-04 false alarm
  eq('health: an error page instead of the code -> "didn\'t load", not "lost the button"', [p.some((x) => x.includes("didn't load")), p.some((x) => x.includes('no longer has'))], [true, false]); }
{ const w = world(); w.siteJs = 'openReserve('; eq('health: site lost the request call -> problem', (await health(w, PROD, { daily: false })).problems.length, 1); }
{ const w = world(); const r = await health(w, baseEnv, { daily: false });
  eq('health: buttons public while Square is sandbox -> problem', r.problems.some((x) => x.includes('SANDBOX')), true); }
{ const w = world({ metaDrop: 'iah.dep.agreement' }); const r = await health(w, PROD, { daily: false });
  eq('health: a tagged column deleted from the Sheet -> problem', r.problems.some((x) => x.includes('iah.dep.agreement')), true); }
{ // Square's notice never arrived: the check records the payment itself.
  const w = world(); await call(w, '/reserve-request', { listingId: LID, inspected: true }, { env: PROD });
  w.sqState.INV1 = { status: 'PARTIALLY_PAID', payment_requests: balReq(150000) };
  const r = await health(w, PROD, { daily: false });
  eq('health: missed webhook -> payment recorded, home Pending, Aaron told', [r.fixed.length, depRow(w)[2], w.tabs.PROPERTIES[2][0], w.telegrams.some((x) => x.startsWith('💰 DEPOSIT PAID')), w.telegrams.some((x) => x.includes("Square's notice never arrived"))], [1, 'Deposit paid', 'Pending', true, true]);
  const n = w.telegrams.length; const r2 = await health(w, PROD, { daily: false });
  eq('health: next run finds nothing new', [r2.fixed.length, r2.problems.length, w.telegrams.length], [0, 0, n]);
  w.sqState.INV2 = { status: 'UNPAID', payment_requests: [{ uid: 'BAL', request_type: 'BALANCE', due_date: '2026-01-01', total_completed_amount_money: { amount: 0 } }] }; w.tabs['Square Deposits'][1][16] = '';
  const r3 = await health(w, PROD, { daily: true });
  eq('health (morning): rest overdue + agreement missing reported', [r3.problems.some((x) => x.includes('was due 2026-01-01')), r3.problems.some((x) => x.includes('no deposit agreement'))], [true, true]); }
{ const w = world(); await call(w, '/reserve-request', { listingId: LID, inspected: true }, { env: PROD });
  w.sqState.INV1 = { status: 'DRAFT', payment_requests: balReq(0) };
  w.tabs['Square Deposits'][1][0] = new Date(Date.now() - 3 * 36e5).toISOString();
  const r = await health(w, PROD, { daily: false });
  eq('health: draft unsent 3 hours -> nag Aaron', r.problems.some((x) => x.includes('still a DRAFT 3 hours')), true);
  w.tabs['Square Deposits'][1][0] = new Date(Date.now() - 1 * 36e5).toISOString();
  eq('health: draft under 2 hours -> quiet', (await health(w, PROD, { daily: false })).problems.length, 0);
  w.sqState.INV1 = { status: 'UNPAID', payment_requests: balReq(0) };
  await health(w, PROD, { daily: false });
  eq('health: Aaron sent it -> tab says Sent', depRow(w)[2], 'Sent'); }
{ const w = world(); w.tabs['Square Deposits'].push(['t', 'INVX', 'Sent', 'production', PHONE, 'Pat', 'p@e.com', A, 'ROW-A', 'IL', '$3,000', '$1,500', '', '', '', '', '']);
  w.sqState.INVX = { status: 'CANCELED', payment_requests: balReq(0) };
  // TASK-001094 (2026-12-30): nothing paid -> the check sets the tab to Canceled itself and says so.
  const r = await health(w, PROD, { daily: false }); const row = w.tabs['Square Deposits'].find((x) => x[1] === 'INVX');
  eq('health: canceled in Square, nothing paid -> tab set to Canceled, reported as fixed', [row[2], r.fixed.some((x) => x.includes('now says Canceled')), r.problems.length], ['Canceled', true, 0]);
  eq('health: a Canceled row is not checked again', (await health(w, PROD, { daily: false })).fixed.length, 0); }
{ const w = world(); w.tabs['Square Deposits'].push(['t', 'INVY', 'Sent', 'production', PHONE, 'Pat', 'p@e.com', A, 'ROW-A', 'IL', '$3,000', '$1,500', '', '$500', '', '', '']);
  w.sqState.INVY = { status: 'CANCELED', payment_requests: balReq(0) };
  const r = await health(w, PROD, { daily: false }); const row = w.tabs['Square Deposits'].find((x) => x[1] === 'INVY');
  eq('health: canceled but the tab shows money paid -> left for Aaron', [row[2], r.problems.some((x) => x.includes('canceled'))], ['Sent', true]); }
{ // Aaron deletes the drafts he doesn't use: not a problem. All of them gone is.
  const w = world(); await call(w, '/reserve-request', { listingId: LID, inspected: true }, { env: PROD });
  w.sqState.INV1 = { status: 'UNPAID', payment_requests: balReq(0) }; w.gone.INV3 = 1;
  eq('health: unused Full draft deleted -> quiet', (await health(w, PROD, { daily: false })).problems, []);
  w.gone.INV1 = 1; w.gone.INV2 = 1;
  const rd = await health(w, PROD, { daily: false });
  eq('health: all three deleted, nothing paid -> tab set to Canceled', [depRow(w)[2], rd.fixed.some((x) => x.includes('all its invoices were deleted'))], ['Canceled', true]); }
{ // A card declined on an open reservation (Aaron 2026-12-30): reported once, in plain words.
  const kv = new Map(); const KV = { get: async (k) => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); } };
  const w = world(); await call(w, '/reserve-request', { listingId: LID, inspected: true }, { env: PROD });
  w.sqState.INV1 = { status: 'UNPAID', order_id: 'ORD1', payment_requests: balReq(0) };
  w.payments = [{ id: 'P1', status: 'FAILED', order_id: 'ORD1', created_at: '2026-12-30T01:00:00Z', amount_money: { amount: 125000 }, card_details: { card: { card_brand: 'VISA' }, errors: [{ code: 'ADDRESS_VERIFICATION_FAILURE' }] } },
    { id: 'P2', status: 'FAILED', order_id: 'ORD-SOMEONE-ELSE', amount_money: { amount: 1 }, card_details: {} }, { id: 'P3', status: 'COMPLETED', order_id: 'ORD1', amount_money: { amount: 1 } }];
  const env = { ...PROD, BUYERS_KV: KV }; const r = await health(w, env, { daily: false });
  eq('health: declined card on this reservation reported with the reason; others ignored', r.problems.filter((x) => x.includes('DECLINED')), [`Pat Example, ${A}: a VISA payment of $1,250 was DECLINED in Square at 2026-12-30T01:00:00Z: the billing ZIP code didn't match the card.`]);
  eq('health: the same decline is not reported twice', (await health(w, env, { daily: false })).problems.filter((x) => x.includes('DECLINED')).length, 0); }
{ // Every 5 minutes: declined cards on reservations from the last 3 days go to FILLING at once (Aaron 2026-12-30).
  const kv = new Map(); const KV = { get: async (k) => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); } };
  const w = world(); await call(w, '/reserve-request', { listingId: LID, inspected: true }, { env: PROD }); w.telegrams.length = 0; w.tgChats.length = 0;
  w.payments = [{ id: 'P9', status: 'FAILED', order_id: 'ORD1', created_at: '2026-12-30T01:00:00Z', amount_money: { amount: 150000 }, card_details: { card: { card_brand: 'MASTERCARD' }, errors: [{ code: 'CVV_FAILURE' }] } }];
  globalThis.fetch = w.fetch; const env = { ...PROD, BUYERS_KV: KV };
  const r = await worker.__reserveForTests.runDeclineCheck(env, {});
  eq('5-minute check: decline sent to FILLING with the reason and the Square link', [r.declined, w.tgChats[0], w.telegrams[0]], [1, FILLING_TELEGRAM_CHAT_ID, `💳 Pat Example, ${A}: a MASTERCARD payment of $1,500 was DECLINED in Square at 2026-12-30T01:00:00Z: the security code (CVV) didn\'t match.\nThey may need help paying. ${SQUARE_INVOICES_URL}`]);
  await worker.__reserveForTests.runDeclineCheck(env, {});
  eq('5-minute check: told once; the hourly check does not repeat it', [w.telegrams.length, (await health(w, env, { daily: false })).problems.filter((x) => x.includes('DECLINED')).length], [1, 0]);
  const old = await worker.__reserveForTests.runDeclineCheck(env, { now: Date.now() + 4 * 864e5 });
  eq('5-minute check: a reservation older than 3 days is left to the hourly check', old.watched, 0);
  const calls = []; const fake = { ...worker.__reserveForTests };
  globalThis.fetch = world().fetch; const pend = [];
  await worker.scheduled({ scheduledTime: Date.parse('2026-11-14T18:05:00Z') }, PROD, { waitUntil: (p) => pend.push(p) }); await Promise.all(pend);
  eq('cron at :05: only the decline check and the (idle) sample-invoice check run, no health check', [pend.length, (await Promise.all(pend)).includes(null)], [2, true]); }
eq('no group id: the hourly check reports the missing setting', (await health(world(), { ...PROD, FILLING_TELEGRAM_CHAT_ID: '' }, { daily: false })).problems.some((x) => x.includes('FILLING_TELEGRAM_CHAT_ID')), true);
{ const w = world({ metaDrop: 'iah.prop.down' }); const r = await call(w, '/reserve-check', { listingId: LID });
  eq('Sheet failure on a buyer\'s check -> call-us message AND Aaron told', [r.data.message, w.telegrams.some((x) => x.includes('Reserve button FAILED'))], [MSG.needsCall, true]); }
{ const w = world(); const raw = JSON.stringify({ type: 'invoice.payment_made', data: { object: { invoice: { id: 'INV1' } } } });
  const r = await call(w, '/square-webhook', null, { phone: null, raw, headers: { 'x-square-hmacsha256-signature': 'wrong' } });
  eq('webhook with a wrong signature -> refused AND Aaron told', [r.status, w.telegrams.some((x) => x.includes('REJECTED'))], [401, true]); }
{ const w = world(); const r = await call(w, '/reserve-client-error', { stage: 'check', listingId: LID, detail: 'TypeError: Failed to fetch' });
  eq('buyer-screen failure -> Aaron told with their phone', [r.data.ok, w.telegrams.some((x) => x.includes('buyer\'s screen') && x.includes(PHONE) && x.includes('Failed to fetch'))], [true, true]); }
{ const app = readFileSync(new URL('../docs/js/app.js', import.meta.url), 'utf8');
  eq('page reports all three Reserve failures', ['"button-status"', '"check"', '"request"'].every((k) => app.includes(`reportReserveError(${k}`)), true); }
{ const w = world(); globalThis.fetch = w.fetch; const pending = [];
  await worker.scheduled({ scheduledTime: Date.parse('2026-11-14T15:00:00Z') }, PROD, { waitUntil: (p) => pending.push(p) }); await Promise.all(pending);
  const w2 = world(); globalThis.fetch = w2.fetch; const p2 = [];
  await worker.scheduled({ scheduledTime: Date.parse('2026-11-14T18:00:00Z') }, PROD, { waitUntil: (p) => p2.push(p) }); await Promise.all(p2);
  eq('cron: 15:00 UTC run sends the morning line, others stay quiet', [w.telegrams.length, w2.telegrams.length], [1, 0]); }

// ---------- one invoice for the whole upfront amount (Aaron 2026-12-31, "Yes, switch to one") ----------
{ const terms = reserveTerms({ address: A, downCents: 300000, isIL: true }); const now = Date.parse('2026-12-31T18:00:00Z');
  const inv = buildOneInvoice({ locationId: 'LOC1', customerId: 'C', buyer: { name: 'Pat Example' }, listing: { address: A }, downCents: 300000, terms, isIL: true, now, timeZone: 'America/Chicago' });
  eq('one invoice: a single payment request for the whole amount, due 7 days out', [inv.payment_requests.length, inv.payment_requests[0].request_type, inv.payment_requests[0].due_date], [1, 'BALANCE', '2027-01-07']);
  eq('one invoice: bank transfer off (Square blocks partial payments with it on), card + Cash App', JSON.stringify(inv.accepted_payment_methods), JSON.stringify({ card: true, cash_app_pay: true, bank_account: false, square_gift_card: false, buy_now_pay_later: false }));
  eq('one invoice: message says how to pay only the deposit, on this same invoice', [inv.description.includes('choose to pay part of this invoice and enter $1,500'), inv.description.includes('$1,500 balance on this same invoice within 7 days'), inv.description.includes('full $3,000')], [true, true, true]);
  eq('one invoice: IL refund line; no mention of a separate invoice', [inv.description.includes('3 business days'), /separate invoice/.test(inv.description)], [true, false]);
  eq('one invoice: "not reserved yet" reminders, 5 of them (rewritten once the deposit is in)', [inv.payment_requests[0].reminders.length, inv.payment_requests[0].reminders.every((r) => r.message.includes('not reserved yet') && r.message.includes('$1,500'))], [5, true]);
  eq('one invoice: titled Upfront amount', inv.title, `Pat Example - ${A} - Upfront amount`);
  eq('before-send line names both switches', [BEFORE_SEND.includes('Partial payments'), BEFORE_SEND.includes('Goods and services')], [true, true]); }

// ---------- the sample draft for Aaron (runs once from a KV request) ----------
{ const w = world(); globalThis.fetch = w.fetch;
  const kv = new Map(); const KV = { get: async (k) => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); }, delete: async (k) => { kv.delete(k); } };
  const env = { ...PROD, BUYERS_KV: KV };
  eq('sample: nothing asked -> nothing made', [await worker.__reserveForTests.runSampleRequest(env), w.square.length], [null, 0]);
  kv.set('reserve_sample_request', JSON.stringify({ address: A, down: 300000 }));
  const r = await worker.__reserveForTests.runSampleRequest(env);
  const inv = w.invoices[r.invoiceId];
  eq('sample: one draft for the whole amount, never published', [r.ok, w.orders.length, w.orders[0].line_items[0].base_price_money.amount, Object.keys(w.invoices).length, Object.keys(w.published).length], [true, 1, 300000, 1, 0]);
  eq('sample: to "Sample Buyer (preview)", one payment request', [inv.title.startsWith('Sample Buyer (preview) - '), inv.payment_requests.length], [true, 1]);
  eq('sample: request taken first, so it runs once; result kept', [kv.has('reserve_sample_request'), JSON.parse(kv.get('reserve_sample_last')).invoiceId], [false, r.invoiceId]);
  eq('sample: FILLING told to switch on both and delete it after', w.telegrams.some((x) => x.includes('Sample Reserve invoice') && x.includes(BEFORE_SEND) && x.includes('delete the draft')), true);
  eq('sample: a second run does nothing', [await worker.__reserveForTests.runSampleRequest(env), Object.keys(w.invoices).length], [null, 1]);
  kv.set('reserve_sample_request', '{"address":""}');
  const bad = await worker.__reserveForTests.runSampleRequest(env);
  eq('sample: a bad request fails loudly, makes nothing', [bad.ok, Object.keys(w.invoices).length, w.telegrams.some((x) => x.includes('Sample Reserve invoice FAILED'))], [false, 1, true]); }

console.log(`\n${fail} failed`);
process.exit(fail ? 1 : 0);
