import { fetch } from "./sheets-fetch.js"; // Sheets reads wait out a 429 (L187)
import { sendAlert } from "./telegram.js";
// ---------- "Reserve this home": Square deposit invoices (2026-11-13) ----------
// Aaron: "a button on each property page if it's available that allows the
// person to reserve that property by paying a 50% nonrefundable deposit,
// which would equal half of the down payment ... synced up with my square
// account." Design decisions and Aaron's words: instant-approval-homes/
// SESSION_LOG.md, 2026-11-13. Terms text: docs/reserve-deposit-terms.md in
// the OS folder (tests/reserve-test.mjs checks this file against it).
//
// Core purpose (RULE-000072): a buyer who has toured a home can ask for a
// deposit invoice for exactly 50% of that home's CURRENT down payment, and
// Aaron hears about it. Everything after the invoice exists (photo
// attachment, Sheet log, Telegram) is best-effort and never blocks it; a
// failure there is reported, not swallowed.
//
// Sheet access is by tab gid + column developer metadata (RULE-000155),
// never tab names, header text or letters. Tags created 2026-11-13.
//
// Config (all Worker secrets, so a deploy never resets them):
//   SQUARE_TOKEN                  access token for SQUARE_ENV
//   SQUARE_ENV                    "sandbox" (default) or "production"
//   SQUARE_LOCATION_ID            location for invoices
//   SQUARE_WEBHOOK_SIGNATURE_KEY  from the webhook subscription
//   RESERVE_PUBLIC                "true" shows the button to buyers; anything
//                                 else = Aaron (admin sign-in) only
//   FILLING_TELEGRAM_CHAT_ID      the FILLING group chat id; missing = alerts go to
//                                 Aaron's own chat (and the hourly check says so)
//   RESERVE_AUTO_SEND             "true" emails the invoice at once; anything
//                                 else leaves a draft for Aaron to send

export const RESERVE_GIDS = { props: 1440969658, logins: 5432432, deposits: 420385263 };
const SQUARE_VERSION = "2025-01-23";
const SQUARE_HOSTS = { sandbox: "https://connect.squareupsandbox.com", production: "https://connect.squareup.com" };
// Same public, referrer-restricted key the site uses for its photos (app.js).
const STREETVIEW_KEY = "AIzaSyDopPbLVJJXmv5kj8piuRv0W1tZlSDUBG0";
const SITE_ORIGIN = "https://instantapprovalhomes.com";
export const AARON_PHONE_DISPLAY = "(618) 418-4180";
// Square's invoices page (Aaron 2026-12-30). Square documents no link to one invoice or into its phone app; this opens the
// dashboard in a browser, phone or computer.
export const SQUARE_INVOICES_URL = "https://app.squareup.com/dashboard/invoices";

export const MSG = {
  // Aaron 11/13 picked "Push to book a tour" (the Schedule a Viewing button sits right above Reserve).
  notToured: `To reserve this home, you'll need to tour it first. Book a showing on this page, or call us at ${AARON_PHONE_DISPLAY} if you've already seen it.`,
  notAvailable: "This home is no longer available to reserve.",
  noEmail: "We need your email address to send the deposit invoice. Add it under My Info, then try again.",
  needsCall: `We couldn't set up this reservation online. Please call us at ${AARON_PHONE_DISPLAY}.`,
  notOpen: "Online reservations aren't open yet.",
  mustAgree: "Please tick the box to confirm before reserving.",
};

// ---------- pure helpers (tested in tests/reserve-test.mjs) ----------

export function normAddr(s) {
  return (s || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

// "$3,000" -> 300000 (cents). Anything unparseable or <= 0 -> null.
export function parseMoneyCents(s) {
  const t = (s || "").replace(/[$,\s]/g, "");
  if (!/^\d+(\.\d{1,2})?$/.test(t)) return null;
  const cents = Math.round(parseFloat(t) * 100);
  return cents > 0 ? cents : null;
}

export function fmtMoney(cents) {
  const whole = cents % 100 === 0;
  return "$" + (cents / 100).toLocaleString("en-US", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: 2 });
}

const STATE_AT_END = /\b(A[KLRZ]|C[AOT]|D[CE]|FL|GA|HI|I[ADLN]|K[SY]|LA|M[ADEINOST]|N[CDEHJMVY]|O[HKR]|PA|RI|S[CD]|T[NX]|UT|V[AT]|W[AIVY])\b\.?,?\s*(\d{2},?\d{3}(-\d{4})?)?\s*(,\s*USA)?\s*$/;
const STATE_NAMES = { illinois: "IL", missouri: "MO", virginia: "VA", michigan: "MI", mississippi: "MS", ohio: "OH", alabama: "AL", indiana: "IN", arkansas: "AR", georgia: "GA", louisiana: "LA", "north carolina": "NC", pennsylvania: "PA", iowa: "IA" };

// Area ("IL - Decatur", "Virginia") first, the address as a fallback.
export function listingState(area, address) {
  const a = (area || "").trim();
  const head = a.split(" - ")[0].trim();
  if (/^[A-Z]{2}$/.test(head)) return head;
  if (STATE_NAMES[head.toLowerCase()]) return STATE_NAMES[head.toLowerCase()];
  const m = (address || "").trim().match(STATE_AT_END);
  return m ? m[1] : null;
}

// True if the buyer toured this address: it's in Shown Properties, or an
// appointment cell for it is marked Completed (Aaron 2026-11-13: "tour
// first"; "I meant completed").
export function hasToured(shownCell, appointmentCells, address) {
  const target = normAddr(address);
  if (!target) return false;
  const shown = (shownCell || "").split(" | ").map(normAddr);
  if (shown.includes(target)) return true;
  return (appointmentCells || []).some((cell) => {
    const parts = (cell || "").split(" | ");
    return normAddr(parts[0]) === target && (parts[2] || "").trim() === "Completed";
  });
}

// The agreed text. Keep in step with docs/reserve-deposit-terms.md (OS
// folder); tests/reserve-test.mjs fails if they drift.
export function reserveTerms({ address, downCents, isIL }) {
  const deposit = Math.round(downCents / 2);
  const remaining = downCents - deposit;
  const items = [
    `1. Amount. The reservation deposit is 50% of the upfront amount listed for this property on the day you request it: ${fmtMoney(deposit)} for ${address}.`,
    `2. Non-refundable. The deposit is non-refundable once paid, except as stated in item 6.`,
  ];
  if (isIL) items.push(`Illinois properties only: the deposit is fully refundable if you ask in writing within 3 business days of paying it. After that it is non-refundable, except as stated in item 6.`);
  items.push(
    `3. What it does. Once your deposit is received, we stop marketing the property and reserve it for you while we prepare your closing documents.`,
    `4. Credited at closing. The deposit and the rest of the upfront amount are credited to you at closing as provided in the purchase agreement. Closing can be finalized after the full upfront amount is paid (the rest is ${fmtMoney(remaining)}).`,
    `5. Deadline. You must pay the rest of the upfront amount within 7 days of paying the deposit. If you don't, the reservation ends, the property goes back on the market, and the deposit is kept.`,
    `6. When you get it back. You get a full refund if (a) someone else already paid a deposit on this property before you did, or (b) we are unable to sell you the property.`,
    `7. As-is. All homes are sold as-is.`,
    `8. Who is buying. The deposit applies only to the buyer(s) named on the invoice and only to this property. It can't be moved to a different property.`,
  );
  const checkbox = isIL
    ? "I have inspected this property and I understand the deposit is non-refundable after 3 business days."
    : "I have inspected this property and I understand the deposit is non-refundable.";
  return { deposit, remaining, items, checkbox };
}

// Square invoice settings copied from Aaron's hand-made Earline Betts
// invoice #001288 (2026-11-13): card + Cash App Pay, card on file allowed,
// no tips, "Name - address" title, his message, rest due in 7 days with
// reminders at -6/-3/0/+1/+3 days. Differences he chose: the 50% deposit
// is a real Square deposit due today, and no closing-packet PDF or mention
// of it ("Skip the pdf or any mention of it on the invoice").
// Dates in the Square location's own time zone (11/13: computing them in
// Pacific time broke on the UTC sandbox location after 4pm PT, "Due on date
// must be on or after scheduled date").
export function invoiceDate(daysAhead, now = Date.now(), timeZone = "America/Los_Angeles") {
  return new Date(now + daysAhead * 86400e3).toLocaleDateString("en-CA", { timeZone });
}
const shortDate = (ymd) => new Date(ymd + "T12:00:00Z").toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
// Street part only when the next comma starts a city ("2525 Tyrell Dr, Saint
// Louis, MO"); a comma inside a zip ("Decatur IL 62,521") is not a split.
export const street = (address) => (address || "").split(/,(?=\s*[A-Za-z])/)[0].trim();
// Reminder notes (Aaron approved 2026-11-13). Square adds them to its own
// reminder email, which already shows the amount, due date and Pay button.
export function reminderBefore(address, cents, what = "deposit") {
  return `Your home at ${street(address)} is not reserved yet. Pay the ${fmtMoney(cents)} ${what} to hold it before someone else does.`;
}
export function reminderAfter(address, restCents, dueYmd) {
  return `Your home at ${street(address)} is reserved. Please pay the remaining ${fmtMoney(restCents)} by ${shortDate(dueYmd)} to keep your reservation.`;
}
// Invoice messages: plain-language version 2, approved 2026-11-13 with
// Aaron's edits ("As soon as it's received…", "Once the full $3,000 is
// received,", "packet line between steps 1 and 2", "Your full closing packet
// will be ready to review the day after payment.").
// Three single-payment invoices since 2026-12-30 (Aaron: with a payment
// schedule "I cannot have them check the box to say that it was goods and
// services"; his pick "Three invoices"): the 50% deposit, the rest, and the
// full amount, all drafts. He sends the deposit or the full one, then the rest
// if needed, and deletes the drafts he doesn't use. Each invoice has its own
// order (Square allows one invoice per order). "(Or the whole $3,000 now.)"
// left the deposit message: that invoice can't take more than the deposit.
// Aaron's names (2026-12-30): "deposit, balance, and full upfront amount".
export const INVOICE_KINDS = ["deposit", "balance", "full"];
export function invoiceAmounts(downCents, terms) {
  return { deposit: terms.deposit, balance: terms.remaining, full: downCents };
}
export function orderLineName(kind, address) {
  return ({ deposit: "Deposit", balance: "Balance", full: "Full upfront amount" })[kind] + `: ${address}`;
}
export function buildInvoices({ locationId, customerId, buyer, listing, downCents, terms, isIL = false, now = Date.now(), timeZone }) {
  const first = (buyer.name || "").trim().split(/\s+/)[0];
  const hi = `Hi${first ? " " + first : ""},`;
  const dep = fmtMoney(terms.deposit), rest = fmtMoney(terms.remaining), all = fmtMoney(downCents);
  const today = invoiceDate(0, now, timeZone), restDue = invoiceDate(7, now, timeZone);
  const refundLine = isIL
    ? `- You can get the ${dep} deposit back if you ask in writing within 3 business days after you pay it. After that, it's only refundable if someone else paid for this home first or we can't sell it to you.`
    : `- The ${dep} deposit is not refundable, unless someone else paid for this home first or we can't sell it to you.`;
  const messages = {
    deposit: [
      hi, "", `Here's how to reserve ${street(listing.address)}:`, "",
      // Blank lines between steps and between bullets (Aaron 11/13).
      `1. Pay ${dep} now to hold the home. As soon as it's received, we take it off the market for you.`,
      "Your full closing packet will be ready to review the day after payment.", "",
      `2. Pay the ${rest} balance within 7 days. It comes as a separate invoice.`, "",
      `3. Once the full ${all} is received, we can close and the home is yours.`, "",
      "Good to know:", "", refundLine, "",
      `- If the balance isn't paid within 7 days, the home goes back on the market and the deposit is kept.`, "",
      "- The home is sold as-is.",
    ],
    full: [
      hi, "", `Here's how to reserve ${street(listing.address)}:`, "",
      `1. Pay the full ${all} now. As soon as it's received, we take the home off the market for you.`,
      "Your full closing packet will be ready to review the day after payment.", "",
      `2. Then we can close and the home is yours.`, "",
      "Good to know:", "", isIL
        ? `- ${dep} of this payment is the deposit. You can get it back if you ask in writing within 3 business days after you pay it. After that, it's only refundable if someone else paid for this home first or we can't sell it to you.`
        : `- ${dep} of this payment is the deposit. It is not refundable, unless someone else paid for this home first or we can't sell it to you.`, "",
      "- The home is sold as-is.",
    ],
    balance: [
      hi, "", `This is the balance of the upfront amount for ${street(listing.address)}: ${rest}.`, "",
      `Please pay it within 7 days of paying your deposit to keep your reservation. Once it's received, we can close and the home is yours.`, "",
      "Good to know:", "",
      `- If it isn't paid within 7 days of the deposit, the home goes back on the market and the deposit is kept.`, "",
      "- The home is sold as-is.",
    ],
  };
  // No terms text here (Aaron 11/13: "remove all the terms wording… they've
  // already seen it on the website and they're about to receive the deposit
  // agreement through e-signatures"). The record of what they agreed to is
  // the Square Deposits "Terms Agreed" column.
  const label = { deposit: "Deposit", balance: "Balance", full: "Full upfront amount" };
  const requests = {
    deposit: { request_type: "BALANCE", due_date: today, tipping_enabled: false, reminders: [1, 3].map((d) => ({ relative_scheduled_days: d, message: reminderBefore(listing.address, terms.deposit) })) },
    full: { request_type: "BALANCE", due_date: today, tipping_enabled: false, reminders: [1, 3].map((d) => ({ relative_scheduled_days: d, message: reminderBefore(listing.address, downCents, "upfront amount") })) },
    // Moved to 7 days after the deposit, with these notes rewritten, when the deposit is paid (moveBalanceDueSafely).
    balance: { request_type: "BALANCE", due_date: restDue, tipping_enabled: false, reminders: [-6, -3, 0, 1, 3].map((d) => ({ relative_scheduled_days: d, message: reminderAfter(listing.address, terms.remaining, restDue) })) },
  };
  const out = {};
  for (const kind of INVOICE_KINDS) out[kind] = {
    location_id: locationId, primary_recipient: { customer_id: customerId },
    title: `${buyer.name ? buyer.name + " - " : ""}${listing.address} - ${label[kind]}`.slice(0, 255),
    description: messages[kind].join("\n").slice(0, 65000),
    payment_requests: [requests[kind]],
    delivery_method: "EMAIL",
    sale_or_service_date: today,
    store_payment_method_enabled: true,
    accepted_payment_methods: { card: true, cash_app_pay: true, bank_account: false, square_gift_card: false, buy_now_pay_later: false },
  };
  return out;
}
// One invoice for the whole upfront amount (Aaron 2026-12-31: "We can create
// a single invoice ... for the amount of the full down payment, but there will
// be the option that they can pay a smaller amount towards it"; his pick "Yes,
// switch to one"). Square's API can't switch on Partial payments (developer
// forum, "API Invoice missing Allow Partial Payment"), so it stays a draft and
// Aaron switches it on, with goods and services, before he sends it. Due 7 days
// out; moveBalanceDueSafely moves it to 7 days after the deposit once paid.
export function buildOneInvoice({ locationId, customerId, buyer, listing, downCents, terms, isIL = false, now = Date.now(), timeZone }) {
  const first = (buyer.name || "").trim().split(/\s+/)[0];
  const dep = fmtMoney(terms.deposit), rest = fmtMoney(terms.remaining), all = fmtMoney(downCents);
  const today = invoiceDate(0, now, timeZone), due = invoiceDate(7, now, timeZone);
  const message = [
    `Hi${first ? " " + first : ""},`, "", `Here's how to reserve ${street(listing.address)}:`, "",
    `1. Pay the ${dep} deposit now to hold the home. When you pay, choose to pay part of this invoice and enter ${dep}. (You can also pay the full ${all} now.) As soon as it's received, we take the home off the market for you.`,
    "Your full closing packet will be ready to review the day after payment.", "",
    `2. Pay the ${rest} balance on this same invoice within 7 days of paying your deposit.`, "",
    `3. Once the full ${all} is received, we can close and the home is yours.`, "",
    "Good to know:", "", isIL
      ? `- You can get the ${dep} deposit back if you ask in writing within 3 business days after you pay it. After that, it's only refundable if someone else paid for this home first or we can't sell it to you.`
      : `- The ${dep} deposit is not refundable, unless someone else paid for this home first or we can't sell it to you.`, "",
    `- If the balance isn't paid within 7 days of your deposit, the home goes back on the market and the deposit is kept.`, "",
    "- The home is sold as-is.",
  ];
  return {
    location_id: locationId, primary_recipient: { customer_id: customerId },
    title: `${buyer.name ? buyer.name + " - " : ""}${listing.address} - Upfront amount`.slice(0, 255),
    description: message.join("\n").slice(0, 65000),
    // Before the deposit these say "not reserved yet"; moveBalanceDueSafely rewrites the unsent ones to "reserved" once it's paid.
    payment_requests: [{ request_type: "BALANCE", due_date: due, tipping_enabled: false, reminders: [-6, -3, 0, 1, 3].map((d) => ({ relative_scheduled_days: d, message: reminderBefore(listing.address, terms.deposit) })) }],
    delivery_method: "EMAIL",
    sale_or_service_date: today,
    store_payment_method_enabled: true,
    // Bank transfer stays off: Square doesn't allow partial payments with it on.
    accepted_payment_methods: { card: true, cash_app_pay: true, bank_account: false, square_gift_card: false, buy_now_pay_later: false },
  };
}
export const ONE_INVOICE_LINE = (address) => `Upfront amount: ${address}`;
// What Aaron does before tapping Send (said in the FILLING alert and the 2-hour draft reminder).
export const BEFORE_SEND = `Before you tap Send, switch on "Partial payments" and "Goods and services confirmation".`;

// The Square Deposits "Invoice ID" cell: "deposit:ID balance:ID full:ID" since
// 2026-12-30; rows from before hold one invoice id (deposit + balance schedule).
export function invoiceIdsCell(ids) { return INVOICE_KINDS.map((k) => `${k}:${ids[k]}`).join(" "); }
export function parseInvoiceIds(cell) {
  const s = String(cell || "").trim();
  if (!/\bdeposit:/.test(s)) return s ? { legacy: s, all: [s] } : { all: [] };
  const out = { all: [] };
  for (const m of s.matchAll(/\b(deposit|balance|full):(\S+)/g)) { out[m[1]] = m[2]; out.all.push(m[2]); }
  return out;
}
// Square's reason codes for a declined card, in plain words (Aaron 2026-12-30:
// a buyer's card "wasn't accepted" by Square but went through Chase QuickAccept).
export const DECLINE_WORDS = {
  ADDRESS_VERIFICATION_FAILURE: "the billing ZIP code didn't match the card",
  INVALID_POSTAL_CODE: "the billing ZIP code didn't match the card",
  CVV_FAILURE: "the security code (CVV) didn't match",
  INVALID_EXPIRATION: "the expiration date was wrong",
  EXPIRATION_FAILURE: "the expiration date was wrong",
  CARD_EXPIRED: "the card is expired",
  INSUFFICIENT_FUNDS: "not enough funds or credit",
  TRANSACTION_LIMIT: "over the card's spending limit",
  CARD_DECLINED_VERIFICATION_REQUIRED: "the bank wanted extra verification the buyer didn't finish",
  CARD_DECLINED_CALL_ISSUER: "the bank said to call them",
  CARD_NOT_SUPPORTED: "Square doesn't take this kind of card",
  INVALID_ACCOUNT: "the card number wasn't valid",
  PAN_FAILURE: "the card number wasn't valid",
  GENERIC_DECLINE: "the card's bank declined it without a reason",
  CARD_DECLINED: "the card's bank declined it without a reason",
  BLOCKED_BY_BLOCKLIST: "Square's own fraud rules blocked it",
  PAYMENT_LIMIT_EXCEEDED: "over Square's limit for this account",
  AMOUNT_TOO_HIGH: "over Square's limit for this account",
};
export function declineWords(code) { return DECLINE_WORDS[code] || (code ? `Square's code ${code}` : "no reason given"); }

// ---------- deposit agreement drafts in eSignatures (2026-11-13) ----------
// Aaron: "If a property gets reserved, let's have the automation create it
// and fill in what it can, and include the square invoice link inside as an
// option for payment, and I'll finish it and send to buyer and seller."
// Three templates made from his "Filler - Deposit Receipt & Deposit
// Agreement" (6850d6b6…): same wording, state law fixed, the pay-the-rest
// link added, and East St. Louis applies the deposit to Closing Costs
// (Aaron: "ESTL applies to closing costs").
// One template since 2026-11-13 (Aaron: "Can we work with just a single
// template and have the name of the state be a placeholder field"): the
// state and the Illinois refund sentence are fill-in fields.
export const AGREEMENT_TEMPLATE = { id: "3e245641-974d-4b73-be21-a172375bdd9d", label: "IAH Reserve" };
const STATE_NAME = { MO: "Missouri", IL: "Illinois" };

// Every tagged column the Reserve feature uses; the health check makes sure
// each is still found exactly once (tests check this list against the code).
export const HEALTH_COLUMNS = [
  ...["status", "address", "area", "down", "rowid", "seller"].map((k) => [`iah.prop.${k}`, "props"]),
  ...["email", "phone", "name", "shown", "stage", "depositProperty"].map((k) => [`iah.login.${k}`, "logins"]),
  ...["requestedAt", "invoiceId", "status", "env", "phone", "name", "email", "address", "propRowId", "state", "down", "deposit", "paidAt", "amountPaid", "note", "termsAgreed", "agreement"].map((k) => [`iah.dep.${k}`, "deposits"]),
];
// "mo" / "il" (the refund rule differs), or null for a state with no
// agreement wording yet.
export function agreementTemplateFor(address, state) {
  if (state === "MO") return "mo";
  if (state === "IL") return "il";
  return null;
}
// Stand-in second signer for Aaron to replace before sending (Aaron 11/13:
// "add a second signer and I'll just review/edit their info before
// sending"). His own domain, so a forgotten edit never reaches a stranger.
export const SELLER_EMAIL_PLACEHOLDER = "seller-email-needed@instantapprovalhomes.com";
export function addCalendarDays(ymd, n) {
  const d = new Date(ymd + "T12:00:00Z"); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10);
}
// YYYY-MM-DD + n weekdays (holidays not counted).
export function addBusinessDays(ymd, n) {
  const d = new Date(ymd + "T12:00:00Z");
  while (n > 0) { d.setUTCDate(d.getUTCDate() + 1); const w = d.getUTCDay(); if (w !== 0 && w !== 6) n--; }
  return d.toISOString().slice(0, 10);
}
const mdy = (ymd) => (ymd ? `${ymd.slice(5, 7)}/${ymd.slice(8, 10)}/${ymd.slice(0, 4)}` : "");
const plain = (cents) => fmtMoney(cents).slice(1); // the templates already print the "$"
// Dated the day the deposit is received; Illinois templates state the
// 3-business-day refund window instead of post-dating (Aaron picked this
// 2026-11-13, replacing "I just post date the deposit agreement date").
// Wording never says "down payment" (East St. Louis can't): "Upfront
// Amount" and "Reservation Deposit".
export function agreementPlaceholders({ kind, paidYmd, paidCents, downCents, dueYmd, sellerName, buyerName, address, payLink }) {
  const f = {
    "TODAYS-DATE": mdy(paidYmd), "TOTAL-UPFRONT": plain(downCents), "PROPERTY-STATE": STATE_NAME[kind.toUpperCase()], "SELLER-NAME": sellerName || "", "BUYER-NAME": buyerName || "", "PROPERTY-ADDRESS": address,
    "first-deposit-paid-date": mdy(paidYmd), "first-DEPOSIT-AMOUNT": plain(paidCents),
    "full-Deposit-Date": mdy(dueYmd), "second-DEPOSIT-AMOUNT": plain(Math.max(0, downCents - paidCents)),
    // Aaron 11/13: "always make the closing date 10 days after the deposit receipt date".
    "PAY-LINK": payLink || "(link not available)", "CLOSING-DATE": mdy(addCalendarDays(paidYmd, 10)),
  };
  const out = Object.entries(f).map(([placeholder_key, replace_with_text]) => ({ placeholder_key, replace_with_text }));
  out.push(kind === "il"
    ? { placeholder_key: "REFUND-TERMS", replace_with_markdown: `The Deposit is refundable if Buyer requests a refund in writing within 3 business days. Starting **${mdy(addBusinessDays(paidYmd, 4))}**, it is non-refundable.` /* Aaron 11/13 wording; the date is the 4th business day after receipt */ }
    : { placeholder_key: "REFUND-TERMS", replace_with_text: "" });
  return out;
}

function colLetter(i) {
  let s = "";
  for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}

// ---------- handlers ----------

// The same request always gives the same key, and Square answers a repeated key with the first result instead of making another (L111,
// 2026-12-10: a random key per call meant two requests at once made two invoices).
export async function stableKey(...parts) {
  const h = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(parts))));
  return [...h].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 40);
}

export function createReserve(deps) {
  const { SHEET_ID, getSheetsAccessToken, jsonResponse, verifySessionToken, verifyIdToken, slugify, toE164, AARON_TELEGRAM_CHAT_ID } = deps;
  const SHEETS = `https://sheets.googleapis.com/v4/spreadsheets/${SHEET_ID}`;

  async function gfetch(token, path, init = {}) {
    const res = await fetch(SHEETS + path, { ...init, headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json", ...(init.headers || {}) } });
    if (!res.ok) throw new Error(`sheets ${path.slice(0, 60)} failed: ${res.status} ${await res.text()}`);
    return res.json();
  }

  // Tab titles by gid, and column positions by developer metadata key.
  async function loadLayout(token) {
    const [meta, info] = await Promise.all([
      gfetch(token, "/developerMetadata:search", { method: "POST", body: JSON.stringify({ dataFilters: [{ developerMetadataLookup: { locationType: "COLUMN" } }] }) }),
      gfetch(token, "?fields=sheets.properties(sheetId,title)"),
    ]);
    const titles = {};
    for (const s of info.sheets || []) titles[s.properties.sheetId] = s.properties.title;
    const cols = {};
    for (const m of meta.matchedDeveloperMetadata || []) {
      const d = m.developerMetadata;
      if (!d.metadataKey.startsWith("iah.")) continue;
      (cols[d.metadataKey] = cols[d.metadataKey] || []).push({ sheetId: d.location.dimensionRange.sheetId, index: d.location.dimensionRange.startIndex });
    }
    for (const k of Object.keys(cols)) cols[k].sort((a, b) => a.index - b.index);
    const tab = (gid) => {
      if (!titles[gid]) throw new Error(`Sheet tab gid ${gid} not found`);
      return `'${titles[gid].replace(/'/g, "''")}'`;
    };
    const one = (key, gid) => {
      const list = (cols[key] || []).filter((c) => c.sheetId === gid);
      if (list.length !== 1) throw new Error(`column tag ${key} found ${list.length} times`);
      return list[0].index;
    };
    const many = (key, gid) => (cols[key] || []).filter((c) => c.sheetId === gid).map((c) => c.index);
    return { tab, one, many };
  }

  async function readRows(token, tabRef) {
    return (await gfetch(token, `/values/${encodeURIComponent(tabRef)}`)).values || [];
  }

  async function putCell(token, tabRef, row, colIdx, value) {
    const range = `${tabRef}!${colLetter(colIdx)}${row}`;
    await gfetch(token, `/values/${encodeURIComponent(range)}?valueInputOption=RAW`, { method: "PUT", body: JSON.stringify({ range, values: [[value]] }) });
  }

  // Every Reserve message goes to the FILLING group, checked, retried and with a fallback: admin/telegram.js (2026-12-30).
  async function telegram(env, text) { return sendAlert(env, text, AARON_TELEGRAM_CHAT_ID); }


  function squareEnv(env) { return env.SQUARE_ENV === "production" ? "production" : "sandbox"; }

  async function square(env, method, path, body) {
    const res = await fetch(SQUARE_HOSTS[squareEnv(env)] + path, {
      method, headers: { Authorization: `Bearer ${env.SQUARE_TOKEN}`, "Square-Version": SQUARE_VERSION, "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`square ${path} ${res.status}: ${JSON.stringify(data.errors || data)}`);
    return data;
  }

  // For calls with a stable key: safe to repeat when Square is busy, including with the buyer's own other request.
  async function squareOnce(env, path, body) {
    for (let i = 0; ; i++) {
      try { return await square(env, "POST", path, body); }
      catch (e) { if (i >= 2 || !/ (409|429|5\d\d): /.test(String(e))) throw e; await new Promise((r) => setTimeout(r, 700 * (i + 1))); }
    }
  }

  // Who is asking. A buyer's signed session is the identity. Aaron's admin
  // sign-in may act for a buyer (body.phone) when he has no session.
  async function identify(request, env, body) {
    const bearer = (request.headers.get("Authorization") || "").replace(/^Bearer\s+/i, "");
    const isAdmin = !!bearer && (await verifyIdToken(bearer)).ok;
    let phone = await verifySessionToken(env, request.headers.get("X-IAH-Session"));
    // Aaron testing as a buyer (his own session is used when he leaves it blank).
    const actingAdmin = !!(isAdmin && body.phone);
    if (actingAdmin) phone = toE164(body.phone);
    return { isAdmin, phone, actingAdmin };
  }

  // Everything the decision needs, read fresh from the Sheet.
  async function evaluate(token, layout, phone, listingId) {
    const L = RESERVE_GIDS.logins, P = RESERVE_GIDS.props;
    const props = await readRows(token, layout.tab(P));
    const ci = { status: layout.one("iah.prop.status", P), address: layout.one("iah.prop.address", P), area: layout.one("iah.prop.area", P), down: layout.one("iah.prop.down", P), rowId: layout.one("iah.prop.rowid", P) };
    let listing = null;
    for (let i = 1; i < props.length; i++) {
      const r = props[i];
      const addr = (r[ci.address] || "").trim();
      if (addr && slugify(addr) === listingId) { listing = { row: i + 1, address: addr, status: (r[ci.status] || "").trim(), area: r[ci.area] || "", down: r[ci.down] || "", rowId: r[ci.rowId] || "" }; break; }
    }
    if (!listing) return { ok: false, code: "no-listing", message: MSG.notAvailable };
    if (listing.status.toLowerCase().replace(/[\s-]/g, "") !== "available") return { ok: false, code: "not-available", message: MSG.notAvailable, listing };

    const logins = await readRows(token, layout.tab(L));
    const phoneIdx = layout.one("iah.login.phone", L);
    let rowNum = null, row = null;
    for (let i = 1; i < logins.length; i++) {
      if (toE164((logins[i][phoneIdx] || "").trim()) === phone) { rowNum = i + 1; row = logins[i]; break; }
    }
    if (!row) return { ok: false, code: "no-buyer", message: MSG.notToured, listing };
    const buyer = {
      row: rowNum, phone,
      name: (row[layout.one("iah.login.name", L)] || "").trim(),
      email: (row[layout.one("iah.login.email", L)] || "").trim(),
    };
    const appts = layout.many("iah.login.appointment", L).map((i) => row[i] || "");
    if (!hasToured(row[layout.one("iah.login.shown", L)], appts, listing.address)) return { ok: false, code: "not-toured", message: MSG.notToured, listing, buyer };

    const downCents = parseMoneyCents(listing.down);
    const state = listingState(listing.area, listing.address);
    if (!downCents || !state) return { ok: false, code: !downCents ? "no-down" : "no-state", message: MSG.needsCall, listing, buyer };
    if (!/^\S+@\S+\.\S+$/.test(buyer.email)) return { ok: false, code: "no-email", message: MSG.noEmail, listing, buyer };
    const isIL = state === "IL";
    return { ok: true, listing, buyer, downCents, state, isIL, terms: reserveTerms({ address: listing.address, downCents, isIL }) };
  }

  async function readBody(request) {
    try { return await request.json(); } catch (e) { return {}; }
  }

  // GET /reserve-status -- lets the page decide whether to show the button.
  async function handleStatus(request, env) {
    return jsonResponse({ public: env.RESERVE_PUBLIC === "true", env: squareEnv(env) });
  }

  // POST /reserve-check {listingId} -- eligibility + the exact terms to show.
  // Aaron 2026-12-30: "When a buyer is ready to pay, I must not dilly dally ... real time notifications and updates from the
  // second they click that reserve button and click through the disclaimer." So the moment the Reserve pop-up opens (this
  // check), the FILLING group hears who, which home and what they were shown; the request after they tick the box sends
  // the next alert. Once per buyer and home per 30 minutes (KV), so reopening the pop-up doesn't repeat it.
  async function alertOpened(env, who, r, listingId) {
    try {
      const key = `reserve_opened:${who.phone}:${String(listingId || "").slice(0, 120)}`;
      if (env.BUYERS_KV && await env.BUYERS_KV.get(key)) return;
      const name = (r.buyer && r.buyer.name) || "(no name)", home = r.listing ? r.listing.address : listingId;
      const test = who.actingAdmin ? " (admin test)" : "";
      await telegram(env, r.ok
        ? `🔔 Reserve opened${test}: ${name} ${who.phone} is reading the terms for ${home} now (deposit ${fmtMoney(r.terms.deposit)} of ${fmtMoney(r.downCents)}).`
        : `🔔 Reserve tried${test}: ${name} ${who.phone} on ${home}, but was told: "${r.message}"`);
      if (env.BUYERS_KV) await env.BUYERS_KV.put(key, "1", { expirationTtl: 1800 });
    } catch (e) { console.error("reserve opened alert failed:", String(e).slice(0, 200)); }
  }

  async function handleCheck(request, env) {
    const body = await readBody(request);
    const who = await identify(request, env, body);
    if (!who.phone) return jsonResponse({ error: "session required", message: "Please sign in again." }, 401);
    if (env.RESERVE_PUBLIC !== "true" && !who.isAdmin) return jsonResponse({ ok: false, message: MSG.notOpen }, 403);
    try {
      const token = await getSheetsAccessToken(env);
      const r = await evaluate(token, await loadLayout(token), who.phone, String(body.listingId || ""));
      await alertOpened(env, who, r, body.listingId);
      if (!r.ok) return jsonResponse({ ok: false, code: r.code, message: r.message });
      return jsonResponse({ ok: true, address: r.listing.address, down: fmtMoney(r.downCents), deposit: fmtMoney(r.terms.deposit), remaining: fmtMoney(r.terms.remaining), isIL: r.isIL, terms: r.terms.items, checkbox: r.terms.checkbox });
    } catch (e) {
      await telegram(env, `⚠️ Reserve button FAILED for a buyer (${who.phone}) on ${body.listingId}: they were told to call you. ${String(e).slice(0, 400)}`);
      return jsonResponse({ ok: false, message: MSG.needsCall, detail: String(e) }, 500);
    }
  }

  // POST /reserve-request {listingId, inspected: true}
  async function handleRequest(request, env) {
    const body = await readBody(request);
    const who = await identify(request, env, body);
    if (!who.phone) return jsonResponse({ error: "session required", message: "Please sign in again." }, 401);
    if (env.RESERVE_PUBLIC !== "true" && !who.isAdmin) return jsonResponse({ ok: false, message: MSG.notOpen }, 403);
    if (body.inspected !== true) return jsonResponse({ ok: false, message: MSG.mustAgree }, 400);
    if (!env.SQUARE_TOKEN || !env.SQUARE_LOCATION_ID) {
      await telegram(env, `⚠️ Reserve request from ${who.phone} FAILED: Square isn't set up on the server.`);
      return jsonResponse({ ok: false, message: MSG.needsCall, detail: "square not configured" }, 500);
    }

    let token, layout, r;
    try {
      token = await getSheetsAccessToken(env);
      layout = await loadLayout(token);
      r = await evaluate(token, layout, who.phone, String(body.listingId || ""));
    } catch (e) {
      await telegram(env, `⚠️ Reserve request FAILED reading the Sheet for a buyer (${who.phone}) on ${body.listingId}: they were told to call you. ${String(e).slice(0, 400)}`);
      return jsonResponse({ ok: false, message: MSG.needsCall, detail: String(e) }, 500);
    }
    if (!r.ok) {
      if (r.code === "not-toured" || r.code === "no-buyer") await telegram(env, `🏠 Reserve refused (not toured): ${r.buyer ? r.buyer.name : "unknown buyer"} ${who.phone} tried ${r.listing ? r.listing.address : body.listingId}. They were told to call if it's a mistake.`);
      else await telegram(env, `🏠 Reserve refused: ${r.buyer ? r.buyer.name : "unknown buyer"} ${who.phone} on ${r.listing ? r.listing.address : body.listingId}. They were told: "${r.message}"`);
      return jsonResponse({ ok: false, code: r.code, message: r.message });
    }

    const D = RESERVE_GIDS.deposits;
    const dep = {
      requestedAt: layout.one("iah.dep.requestedAt", D), invoiceId: layout.one("iah.dep.invoiceId", D), status: layout.one("iah.dep.status", D),
      env: layout.one("iah.dep.env", D), phone: layout.one("iah.dep.phone", D), name: layout.one("iah.dep.name", D), email: layout.one("iah.dep.email", D),
      address: layout.one("iah.dep.address", D), propRowId: layout.one("iah.dep.propRowId", D), state: layout.one("iah.dep.state", D),
      down: layout.one("iah.dep.down", D), deposit: layout.one("iah.dep.deposit", D), paidAt: layout.one("iah.dep.paidAt", D),
      amountPaid: layout.one("iah.dep.amountPaid", D), note: layout.one("iah.dep.note", D),
      termsAgreed: layout.one("iah.dep.termsAgreed", D),
    };
    const depRows = await readRows(token, layout.tab(D));
    const envName = squareEnv(env);
    // One open invoice per buyer per home: a second click returns the first.
    const open = depRows.slice(1).find((x) => x[dep.phone] === who.phone && normAddr(x[dep.address]) === normAddr(r.listing.address) && x[dep.env] === envName && /^(Draft|Sent)$/.test(x[dep.status] || ""));
    if (open) return jsonResponse({ ok: true, already: true, message: autoSend(env) ? "Your deposit invoice was already sent. Check your email." : "We already have your reservation request. Your deposit invoice will be emailed to you shortly." });

    const agreedAt = new Date().toISOString();
    // --- core: the Square invoice ---
    let invoices;
    try {
      const customerId = await findOrCreateCustomer(env, r.buyer);
      const timeZone = await locationTimeZone(env);
      // Earlier requests for this home count, so a new one after a canceled invoice is new.
      const earlier = depRows.slice(1).filter((x) => x[dep.phone] === who.phone && normAddr(x[dep.address]) === normAddr(r.listing.address) && x[dep.env] === envName).length;
      const bodies = buildInvoices({ locationId: env.SQUARE_LOCATION_ID, customerId, buyer: r.buyer, listing: r.listing, downCents: r.downCents, terms: r.terms, isIL: r.isIL, timeZone });
      const amounts = invoiceAmounts(r.downCents, r.terms);
      const make = async (salt) => {
        const out = {};
        for (const kind of INVOICE_KINDS) {
          const orderBody = { location_id: env.SQUARE_LOCATION_ID, customer_id: customerId, reference_id: (r.listing.rowId || "").slice(0, 40),
            line_items: [{ name: orderLineName(kind, r.listing.address).slice(0, 512), quantity: "1", base_price_money: { amount: amounts[kind], currency: "USD" } }] };
          const order = await squareOnce(env, "/v2/orders", { idempotency_key: await stableKey("order", who.phone, earlier, salt, invoiceDate(0, Date.now(), timeZone), orderBody), order: orderBody });
          const invoiceBody = { ...bodies[kind], order_id: order.order.id };
          out[kind] = (await squareOnce(env, "/v2/invoices", { idempotency_key: await stableKey("invoice", who.phone, earlier, salt, invoiceBody), invoice: invoiceBody })).invoice;
        }
        return out;
      };
      invoices = await make("");
      // A repeated key can give back an invoice that was deleted or canceled in Square since. Then make really new ones.
      const alive = async (inv) => square(env, "GET", `/v2/invoices/${inv.id}`).then((x) => x.invoice.status !== "CANCELED", (e) => !/ 404: /.test(String(e)));
      if (!(await Promise.all(INVOICE_KINDS.map((k) => alive(invoices[k])))).every(Boolean)) invoices = await make(crypto.randomUUID());
    } catch (e) {
      await telegram(env, `⚠️ Reserve request FAILED at Square: ${r.buyer.name} ${who.phone}, ${r.listing.address}, deposit ${fmtMoney(r.terms.deposit)}.\n${String(e).slice(0, 500)}`);
      return jsonResponse({ ok: false, message: MSG.needsCall, detail: String(e) }, 502);
    }
    const idsCell = invoiceIdsCell({ deposit: invoices.deposit.id, balance: invoices.balance.id, full: invoices.full.id });

    // --- best effort from here on: each failure is reported, none undoes the invoices ---
    const problems = [];
    for (const kind of INVOICE_KINDS) { try { await attachStreetView(env, invoices[kind].id, r.listing.address); } catch (e) { problems.push(`photo (${kind}): ${String(e).slice(0, 200)}`); } }
    let status = "Draft", publicUrl = "";
    // Auto-send (off today) would send only the deposit invoice; the full and rest ones stay drafts for Aaron.
    if (autoSend(env)) {
      try {
        const id = invoices.deposit.id;
        const cur = (await square(env, "GET", `/v2/invoices/${id}`)).invoice;
        const pub = cur.status && cur.status !== "DRAFT" ? cur // the buyer's other request already sent it
          : (await squareOnce(env, `/v2/invoices/${id}/publish`, { idempotency_key: await stableKey("publish", id, cur.version), version: cur.version })).invoice;
        status = "Sent"; publicUrl = pub.public_url || "";
      } catch (e) { problems.push(`send: ${String(e).slice(0, 200)}`); }
    }
    try {
      const rowVals = [];
      const set = (k, v) => { rowVals[dep[k]] = v; };
      set("requestedAt", new Date().toISOString()); set("invoiceId", idsCell); set("status", status); set("env", envName);
      set("phone", who.phone); set("name", r.buyer.name); set("email", r.buyer.email); set("address", r.listing.address);
      set("propRowId", r.listing.rowId); set("state", r.state); set("down", fmtMoney(r.downCents)); set("deposit", fmtMoney(r.terms.deposit));
      set("paidAt", ""); set("amountPaid", ""); set("note", problems.join("; "));
      // The record of what the buyer agreed to (Aaron 11/13: "How are the
      // terms on the site the record. We don't keep track of that"): when,
      // from where, the box they ticked, and the exact terms they saw.
      set("termsAgreed", [
        `Agreed ${agreedAt} by ${who.actingAdmin ? "Aaron (admin test) for this buyer" : "the buyer, signed in by text code"} | IP ${request.headers.get("CF-Connecting-IP") || "unknown"} | ${(request.headers.get("User-Agent") || "unknown browser").slice(0, 120)}`,
        `Ticked: "${r.terms.checkbox}"`, "", ...r.terms.items,
      ].join("\n"));
      for (let i = 0; i < rowVals.length; i++) if (rowVals[i] === undefined) rowVals[i] = "";
      await appendRow(token, layout.tab(D), depRows.length, rowVals, dep.invoiceId, idsCell);
    } catch (e) { problems.push(`sheet log: ${String(e).slice(0, 200)}`); }

    const where = envName === "production" ? "" : " [SANDBOX TEST]";
    await telegram(env, [
      `🏠 Reservation request${where}: ${r.buyer.name || "(no name)"} ${who.phone}`,
      `${r.listing.address}${r.isIL ? " (IL: refundable 3 business days)" : ""}`,
      `Down ${fmtMoney(r.downCents)} → deposit ${fmtMoney(r.terms.deposit)}`,
      status === "Sent" ? `Deposit invoice emailed to ${r.buyer.email}. ${publicUrl}\nThe Balance (${fmtMoney(r.terms.remaining)}) and Full upfront amount (${fmtMoney(r.downCents)}) invoices are drafts.` : `3 draft invoices in Square (Invoices → Drafts): Deposit ${fmtMoney(r.terms.deposit)}, Balance ${fmtMoney(r.terms.remaining)}, Full upfront amount ${fmtMoney(r.downCents)}. Send the Deposit or the Full upfront amount, then the Balance if needed; delete the drafts you don't use. Before you tap Send, switch on "Goods and services confirmation" (More Options).`,
      SQUARE_INVOICES_URL,
      problems.length ? `⚠️ Not done: ${problems.join("; ")}` : "",
    ].filter(Boolean).join("\n"));

    return jsonResponse({ ok: true, message: status === "Sent"
      ? `Your deposit invoice was emailed to ${r.buyer.email}. Paying the ${fmtMoney(r.terms.deposit)} deposit reserves this home.`
      : `Reservation request received. Your invoice will be emailed to ${r.buyer.email} shortly. Paying the ${fmtMoney(r.terms.deposit)} deposit reserves this home.` });
  }

  async function locationTimeZone(env) {
    try { return (await square(env, "GET", `/v2/locations/${env.SQUARE_LOCATION_ID}`)).location.timezone || "America/Los_Angeles"; }
    catch (e) { return "America/Los_Angeles"; }
  }

  function autoSend(env) { return env.RESERVE_AUTO_SEND === "true"; }

  // A sample one-invoice draft for Aaron to open in Square (2026-12-31: "create
  // an invoice for me to actually open up in Square ... verify that I can switch
  // on partial payments and goods and services"). Started by a builder writing
  // KV reserve_sample_request = {"address": "...", "down": 300000}; the next
  // 5-minute run takes the key first (so it runs once), makes the draft to
  // "Sample Buyer (preview)" (no email or phone, so nothing can reach anyone),
  // and posts to FILLING. The result is kept in KV reserve_sample_last.
  async function runSampleRequest(env) {
    if (!env.BUYERS_KV) return null;
    const raw = await env.BUYERS_KV.get("reserve_sample_request");
    if (!raw) return null;
    await env.BUYERS_KV.delete("reserve_sample_request");
    let result;
    try {
      const req = JSON.parse(raw);
      const downCents = Math.round(Number(req.down));
      if (!req.address || !(downCents > 0)) throw new Error("needs address and down (cents)");
      const isIL = /,\s*IL\b|\bIL\s+\d{5}/i.test(req.address);
      const terms = reserveTerms({ address: req.address, downCents, isIL });
      const customer = (await squareOnce(env, "/v2/customers", { idempotency_key: await stableKey("sample-customer", raw), given_name: "Sample", family_name: "Buyer (preview)", note: "Made for Aaron to preview the one-invoice Reserve draft. Safe to delete." })).customer;
      const timeZone = await locationTimeZone(env);
      const body = buildOneInvoice({ locationId: env.SQUARE_LOCATION_ID, customerId: customer.id, buyer: { name: "Sample Buyer (preview)" }, listing: { address: req.address }, downCents, terms, isIL, timeZone });
      const orderBody = { location_id: env.SQUARE_LOCATION_ID, customer_id: customer.id, line_items: [{ name: ONE_INVOICE_LINE(req.address).slice(0, 512), quantity: "1", base_price_money: { amount: downCents, currency: "USD" } }] };
      const order = await squareOnce(env, "/v2/orders", { idempotency_key: await stableKey("sample-order", raw), order: orderBody });
      let inv, note = "";
      try { inv = (await squareOnce(env, "/v2/invoices", { idempotency_key: await stableKey("sample-invoice", raw), invoice: { ...body, order_id: order.order.id } })).invoice; }
      catch (e) {
        // Square may want an email for an emailed invoice even as a draft; the sample has none on purpose.
        inv = (await squareOnce(env, "/v2/invoices", { idempotency_key: await stableKey("sample-invoice-manual", raw), invoice: { ...body, delivery_method: "SHARE_MANUALLY", order_id: order.order.id } })).invoice;
        note = ` (set to "share manually", because Square wouldn't make an emailed one without an email: ${String(e).slice(0, 150)})`;
      }
      try { await attachStreetView(env, inv.id, req.address); } catch (e) { note += ` Photo not added: ${String(e).slice(0, 120)}`; }
      result = { ok: true, invoiceId: inv.id, customerId: customer.id, note };
      await telegram(env, `🧾 Sample Reserve invoice (preview only, nobody is billed): a draft for ${fmtMoney(downCents)} on ${req.address}, to "Sample Buyer (preview)".${note}\nOpen it in Square → Invoices → Drafts. ${BEFORE_SEND} Then delete the draft (and the Sample Buyer customer) without sending.\n${SQUARE_INVOICES_URL}`);
    } catch (e) {
      result = { ok: false, error: String(e).slice(0, 500) };
      await telegram(env, `⚠️ Sample Reserve invoice FAILED: ${result.error}`);
    }
    await env.BUYERS_KV.put("reserve_sample_last", JSON.stringify({ at: new Date().toISOString(), ...result }), { expirationTtl: 30 * 86400 });
    return result;
  }

  async function findOrCreateCustomer(env, buyer) {
    const found = await square(env, "POST", "/v2/customers/search", { query: { filter: { phone_number: { exact: buyer.phone } } }, limit: 1 });
    if (found.customers && found.customers.length) {
      const c = found.customers[0];
      if (!c.email_address && buyer.email) await square(env, "PUT", `/v2/customers/${c.id}`, { email_address: buyer.email });
      return c.id;
    }
    const [given, ...rest] = (buyer.name || "Buyer").split(/\s+/);
    return (await squareOnce(env, "/v2/customers", {
      idempotency_key: await stableKey("customer", buyer.phone, buyer.name, buyer.email, new Date().toISOString().slice(0, 10)), given_name: given, family_name: rest.join(" ") || undefined,
      email_address: buyer.email, phone_number: buyer.phone,
    })).customer.id;
  }

  // The same Street View picture the property page shows (Aaron chose "the
  // listing's main photo").
  async function attachStreetView(env, invoiceId, address) {
    const img = await fetch(`https://maps.googleapis.com/maps/api/streetview?size=800x500&fov=50&location=${encodeURIComponent(address)}&key=${STREETVIEW_KEY}`, { headers: { Referer: `${SITE_ORIGIN}/` } });
    const type = img.headers.get("Content-Type") || "";
    if (!img.ok || !type.startsWith("image/")) throw new Error(`street view ${img.status} ${type}`);
    const fd = new FormData();
    fd.append("request", JSON.stringify({ idempotency_key: await stableKey("photo", invoiceId), description: "Property photo" }));
    fd.append("image_file", new Blob([await img.arrayBuffer()], { type: type.split(";")[0] }), "property.jpg");
    const res = await fetch(`${SQUARE_HOSTS[squareEnv(env)]}/v2/invoices/${invoiceId}/attachments`, {
      method: "POST", headers: { Authorization: `Bearer ${env.SQUARE_TOKEN}`, "Square-Version": SQUARE_VERSION }, body: fd,
    });
    if (!res.ok) throw new Error(`attachment ${res.status} ${await res.text()}`);
  }

  // Writes below the last row seen, then reads it back (lessons: never
  // trust an append's landing spot). If someone else took that row in the
  // meantime, tries the next one.
  async function appendRow(token, tabRef, rowsSeen, values, keyIdx, keyValue) {
    for (let attempt = 0; attempt < 3; attempt++) {
      const row = rowsSeen + 1 + attempt;
      const range = `${tabRef}!A${row}:${colLetter(values.length - 1)}${row}`;
      const existing = (await gfetch(token, `/values/${encodeURIComponent(range)}`)).values;
      if (existing && existing.length && existing[0][keyIdx] === keyValue) return row; // the buyer's other request already logged it
      if (existing && existing.length && existing[0].some((v) => v)) continue;
      await gfetch(token, `/values/${encodeURIComponent(range)}?valueInputOption=RAW`, { method: "PUT", body: JSON.stringify({ range, values: [values] }) });
      const back = ((await gfetch(token, `/values/${encodeURIComponent(range)}`)).values || [[]])[0] || [];
      if (back[keyIdx] === keyValue) return row;
      throw new Error(`read-back mismatch on row ${row}`);
    }
    throw new Error("no free row found");
  }

  // ---------- Square webhook: invoice.payment_made ----------
  async function verifySquareSignature(env, request, raw) {
    const sig = request.headers.get("x-square-hmacsha256-signature") || "";
    if (!env.SQUARE_WEBHOOK_SIGNATURE_KEY || !sig) return false;
    const u = new URL(request.url);
    const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(env.SQUARE_WEBHOOK_SIGNATURE_KEY), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
    const mac = new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(u.origin + u.pathname + raw)));
    let s = ""; for (const b of mac) s += String.fromCharCode(b);
    const want = btoa(s);
    if (want.length !== sig.length) return false;
    let diff = 0; for (let i = 0; i < want.length; i++) diff |= want.charCodeAt(i) ^ sig.charCodeAt(i);
    return diff === 0;
  }

  // Answers Square at once and does the work afterwards (ctx.waitUntil).
  // 11/13: Aaron's test deposit stopped half way with no Telegram: the
  // Sheet + Square + eSignatures steps take longer than Square waits, so the
  // request was cut off; Square's retry then looked like a repeat and did
  // nothing. Without ctx (tests) it runs inline.
  async function handleWebhook(request, env, ctx) {
    const raw = await request.text();
    if (!(await verifySquareSignature(env, request, raw))) {
      // A real Square notice with a bad signature means the signature key on
      // the server doesn't match Square's: payments would go unrecorded.
      if (request.headers.get("x-square-hmacsha256-signature") && /"invoice\.payment_made"/.test(raw)) await telegram(env, "⚠️ A Square payment notice was REJECTED (signature didn't match). The webhook signature key on the server is probably wrong. The hourly Reserve check will still record the payment.");
      return jsonResponse({ error: "bad signature" }, 401);
    }
    let evt; try { evt = JSON.parse(raw); } catch (e) { return jsonResponse({ error: "bad json" }, 400); }
    if (evt.type !== "invoice.payment_made") return jsonResponse({ ok: true, ignored: evt.type });
    const inv = (((evt.data || {}).object) || {}).invoice || {};
    if (!inv.id) return jsonResponse({ ok: true, ignored: "no invoice" });
    const work = (async () => {
      try {
        const msg = await recordPayment(env, inv);
        if (msg) await telegram(env, msg);
      } catch (e) {
        await telegram(env, `⚠️ Square payment received but recording it FAILED (invoice ${inv.id}). Check Square and the Square Deposits tab.\n${String(e).slice(0, 400)}`);
      }
    })();
    if (ctx && ctx.waitUntil) ctx.waitUntil(work); else await work;
    return jsonResponse({ ok: true });
  }

  const paidOn = (inv) => ((inv && inv.payment_requests) || []).reduce((sum, q) => sum + (((q.total_completed_amount_money || {}).amount) || 0), 0);
  const overpaid = (paid, down) => (down && paid > down ? `\n⚠️ That is ${fmtMoney(paid - down)} more than the upfront amount (${fmtMoney(down)}): refund the extra in Square.` : "");
  // What was paid across a row's three invoices. `known` is an invoice already in hand (the webhook's); a deleted one counts 0.
  async function paidAcross(env, ids, known, downCents) {
    let paidCents = 0;
    for (const id of ids.all) {
      let inv = known && known.id === id ? known : null;
      if (!inv) { try { inv = (await square(env, "GET", `/v2/invoices/${id}`)).invoice; } catch (e) { if (!/ 404: /.test(String(e))) throw e; } }
      paidCents += paidOn(inv);
    }
    return { paidCents, fullyPaid: downCents > 0 && paidCents >= downCents };
  }

  // Returns the Telegram text, or "" for a repeat delivery.
  async function recordPayment(env, inv) {
    const token = await getSheetsAccessToken(env);
    const layout = await loadLayout(token);
    const D = RESERVE_GIDS.deposits, P = RESERVE_GIDS.props, L = RESERVE_GIDS.logins;
    const c = (k) => layout.one(k, D);
    const rows = await readRows(token, layout.tab(D));
    const i = rows.findIndex((x, n) => n > 0 && parseInvoiceIds(x[c("iah.dep.invoiceId")]).all.includes(inv.id));
    if (i < 0) return `💰 Square invoice ${inv.id} was paid, but it isn't in the Square Deposits tab (not made by the Reserve button?). Nothing changed.`;
    const rec = rows[i], sheetRow = i + 1;
    // Paying the deposit (or the full amount) reserves the home; paying the
    // rest only updates the log. Square sends one event per payment, possibly
    // more than once. Since 2026-12-30 a row has three invoices (deposit,
    // rest, full) and what was paid is added up across all of them; a row
    // from before has one invoice with a deposit + balance schedule.
    const ids = parseInvoiceIds(rec[c("iah.dep.invoiceId")]);
    const prev = rec[c("iah.dep.status")] || "";
    if (prev === "Paid in full") return ""; // already handled
    const downCents = parseMoneyCents(rec[c("iah.dep.down")]) || 0;
    const { paidCents, fullyPaid } = ids.legacy ? { paidCents: paidOn(inv), fullyPaid: inv.status === "PAID" } : await paidAcross(env, ids, inv, downCents);
    const depositCents = parseMoneyCents(rec[c("iah.dep.deposit")]) || Infinity;
    const reservedNow = fullyPaid || paidCents >= depositCents;
    const next = fullyPaid ? "Paid in full" : reservedNow ? "Deposit paid" : "Partly paid";
    if (next === prev && fmtMoney(paidCents) === rec[c("iah.dep.amountPaid")]) return ""; // repeat delivery
    const tab = layout.tab(D);
    await putCell(token, tab, sheetRow, c("iah.dep.status"), next);
    await putCell(token, tab, sheetRow, c("iah.dep.paidAt"), new Date().toISOString());
    await putCell(token, tab, sheetRow, c("iah.dep.amountPaid"), fmtMoney(paidCents));
    const who = `${rec[c("iah.dep.name")] || "(no name)"} ${rec[c("iah.dep.phone")]}`;
    const address = rec[c("iah.dep.address")];
    const flagged = /^Second payer/.test(rec[c("iah.dep.note")] || "");
    if (!reservedNow) return `💰 Partial payment, below the deposit: ${who}, ${address}, ${fmtMoney(paidCents)} of ${fmtMoney(depositCents)}. Not reserved yet; nothing else changed.`;
    if (prev === "Deposit paid") {
      if (flagged) return `⚠️ ${who} paid MORE on ${address} (${fmtMoney(paidCents)} total), but they were the second payer. Refund all of it in Square.`;
      return fullyPaid ? `💰 PAID IN FULL: ${who}, ${address}, ${fmtMoney(paidCents)}. Set their Stage to Full Down Received when the paperwork is ready.${overpaid(paidCents, downCents)}` : `💰 More paid: ${who}, ${address}, ${fmtMoney(paidCents)} so far.`;
    }

    // Someone else paid first? (Aaron chose "Allow both"; terms item 6a refunds the second.)
    const otherPaid = rows.some((x, n) => n > 0 && n !== i && /^(Deposit paid|Paid in full)$/.test(x[c("iah.dep.status")] || "") && normAddr(x[c("iah.dep.address")]) === normAddr(address));
    const props = await readRows(token, layout.tab(P));
    const pRowIdx = layout.one("iah.prop.rowid", P), pStatusIdx = layout.one("iah.prop.status", P);
    const rowId = rec[c("iah.dep.propRowId")];
    const pi = rowId ? props.findIndex((x, n) => n > 0 && x[pRowIdx] === rowId) : -1;
    const propStatus = pi > 0 ? (props[pi][pStatusIdx] || "").trim() : "";
    if (otherPaid) {
      await putCell(token, tab, sheetRow, c("iah.dep.note"), "Second payer: refund per terms item 6(a)");
      return `⚠️ SECOND deposit paid on ${address}: ${who}, ${fmtMoney(paidCents)}. Another buyer paid first. Per terms item 6(a), refund this one in Square and cancel their other invoice(s). Sheet not changed otherwise.`;
    }
    const sellerName = pi > 0 ? (props[pi][layout.one("iah.prop.seller", P)] || "").trim() : "";
    const restId = ids.legacy || ids.balance;
    const due = fullyPaid ? { line: "", want: "" } : await moveBalanceDueSafely(env, restId, address, Math.max(0, downCents - paidCents));
    // Which drafts are left over: the full one once the deposit is in, the deposit and rest ones once the full amount is.
    const tidy = ids.legacy ? "" : fullyPaid ? `\nIn Square, delete the unused Deposit and Balance drafts.${overpaid(paidCents, downCents)}` : "\nIn Square, delete the unused Full upfront amount draft, and send the Balance invoice if you haven't.";
    const agreementLine = due.line + tidy + await draftAgreementSafely(env, token, tab, sheetRow, c, rec, restId, paidCents, sellerName, due.want);
    // Fake (sandbox) money never changes the real listing or buyer.
    if (rec[c("iah.dep.env")] !== "production") {
      return `💰 [SANDBOX TEST] Deposit paid: ${who}, ${address}, ${fmtMoney(paidCents)}. Real Sheet NOT changed; live it would set the home to Pending (now "${propStatus || "row not found"}") and the buyer to Deposit Received.${agreementLine}`;
    }
    const done = [];
    if (pi > 0 && /^available$/i.test(propStatus.replace(/[\s-]/g, ""))) { await putCell(token, layout.tab(P), pi + 1, pStatusIdx, "Pending"); done.push("property set to Pending"); }
    else done.push(pi > 0 ? `property left as "${propStatus}"` : "property row not found by Row ID, status not changed");
    const logins = await readRows(token, layout.tab(L));
    const phoneIdx = layout.one("iah.login.phone", L);
    const li = logins.findIndex((x, n) => n > 0 && toE164((x[phoneIdx] || "").trim()) === rec[c("iah.dep.phone")]);
    if (li > 0) {
      await putCell(token, layout.tab(L), li + 1, layout.one("iah.login.depositProperty", L), address);
      await putCell(token, layout.tab(L), li + 1, layout.one("iah.login.stage", L), "Deposit Received");
      done.push("buyer Stage → Deposit Received (Trello card follows)");
    } else done.push("buyer row not found, Stage not changed");
    const il = rec[c("iah.dep.state")] === "IL" ? "\nIL home: refundable if they ask in writing within 3 business days." : "";
    const head = fullyPaid ? `💰 PAID IN FULL (deposit + rest)` : `💰 DEPOSIT PAID`;
    return `${head}: ${who}, ${address}, ${fmtMoney(paidCents)}.\n${SQUARE_INVOICES_URL}\n${done.join("; ")}.${fullyPaid ? "" : "\n7-day clock to pay the balance starts now."}${il}${agreementLine}`;
  }

  // The terms say the rest is due 7 days after the DEPOSIT is paid, but the
  // invoice was made with "7 days after the request". Move it (Aaron picked
  // this 2026-11-13). Reminders are relative, so they move with it.
  // Also swaps the reminder notes to the "reserved, pay the rest by …" text
  // (Aaron 11/13: reminders differ before and after the deposit). Square
  // needs each existing reminder's uid to change it.
  async function moveBalanceDueSafely(env, invoiceId, address, restCents) {
    const want = invoiceDate(7, Date.now(), await locationTimeZone(env));
    try {
      const cur = (await square(env, "GET", `/v2/invoices/${invoiceId}`)).invoice;
      const bal = (cur.payment_requests || []).find((q) => q.request_type === "BALANCE");
      if (!bal) return { line: "", want };
      const note = reminderAfter(address, restCents, want);
      const reminders = (bal.reminders || []).filter((x) => x.status !== "SENT").map((x) => ({ uid: x.uid, relative_scheduled_days: x.relative_scheduled_days, message: note }));
      await square(env, "PUT", `/v2/invoices/${invoiceId}`, { idempotency_key: crypto.randomUUID(), invoice: { version: cur.version, payment_requests: [{ uid: bal.uid, due_date: want, ...(reminders.length ? { reminders } : {}) }] } });
      return { line: `\nBalance now due ${want} in Square (7 days after the deposit); reminders now say it's reserved.`, want };
    } catch (e) {
      return { line: `\n⚠️ Couldn't update Square (rest due ${want}, "reserved" reminders); change it by hand. ${String(e).slice(0, 200)}`, want };
    }
  }

  // Best effort: never blocks recording the payment. Returns a Telegram line.
  // payInvoiceId: where the balance is paid (the Balance invoice; for an old row, its one invoice).
  async function draftAgreementSafely(env, token, tab, sheetRow, c, rec, payInvoiceId, paidCents, sellerName, dueYmd) {
    if (/^https?:\/\//.test((rec[c("iah.dep.agreement")] || "").trim())) return ""; // already made (a link); a note or blank never blocks
    if (!env.ESIGNATURES_TOKEN) return "\n⚠️ Deposit agreement not drafted: eSignatures isn't set up on the server.";
    const address = rec[c("iah.dep.address")];
    const kind = agreementTemplateFor(address, rec[c("iah.dep.state")]);
    if (!kind) return `\n⚠️ No deposit agreement template for ${rec[c("iah.dep.state")] || "this state"}; make it by hand.`;
    try {
      let payLink = "";
      try { payLink = ((await square(env, "GET", `/v2/invoices/${payInvoiceId}`)).invoice || {}).public_url || ""; } catch (e) { /* deleted: no link */ }
      const paidYmd = new Date().toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
      const t = AGREEMENT_TEMPLATE;
      const sandbox = rec[c("iah.dep.env")] !== "production";
      const res = await fetch("https://esignatures.com/api/contracts", {
        method: "POST",
        headers: { Authorization: "Basic " + btoa(env.ESIGNATURES_TOKEN + ":"), "Content-Type": "application/json" },
        body: JSON.stringify({
          template_id: t.id, save_as_draft: "yes", test: sandbox ? "yes" : "no",
          // Title as Aaron edited it on the first draft (no date prefix).
          title: `${street(address)} - Deposit Receipt & Deposit Agreement - ${rec[c("iah.dep.name")] || "Buyer"}`.slice(0, 250),
          metadata: `square:${payInvoiceId}`,
          // Buyer signs first, then the seller (Aaron's edits on the first draft).
          signers: [
            { name: rec[c("iah.dep.name")] || "Buyer", email: rec[c("iah.dep.email")] || undefined, mobile: rec[c("iah.dep.phone")] || undefined, signing_order: "1" },
            { name: sellerName || "Seller", email: SELLER_EMAIL_PLACEHOLDER, signing_order: "2" },
          ],
          placeholder_fields: agreementPlaceholders({ kind, paidYmd, paidCents, downCents: parseMoneyCents(rec[c("iah.dep.down")]) || 0, dueYmd: dueYmd || invoiceDate(7) /* the same date moveBalanceDueSafely set in Square */, sellerName, buyerName: rec[c("iah.dep.name")], address, payLink }),
        }),
      });
      const j = await res.json().catch(() => ({}));
      const contract = (j.data || {}).contract || {};
      if (!res.ok || !contract.id) throw new Error(`eSignatures ${res.status}: ${JSON.stringify(j).slice(0, 300)}`);
      const link = contract.draft_contract_url || `https://esignatures.com/draft_contracts/${contract.id}/edit`;
      const stateName = STATE_NAME[kind.toUpperCase()];
      await putCell(token, tab, sheetRow, c("iah.dep.agreement"), `${link} (${stateName}${sandbox ? ", TEST" : ""})`);
      return `\n📝 Deposit agreement drafted${sandbox ? " (eSignatures test mode)" : ""} (${stateName}): ${link}\nSeller signer: ${sellerName || "name not on the Sheet"}, email is a stand-in. Put in their real email/phone, check it, then send.${payLink ? "" : " The Balance invoice isn't sent yet, so the agreement has no pay link: send it, then paste its link in."}`;
    } catch (e) {
      return `\n⚠️ Deposit agreement draft FAILED: ${String(e).slice(0, 300)}`;
    }
  }

  // Marking an appointment Completed also records the house as shown, so
  // the proof of a tour survives addAppointment pruning past cells.
  async function addShownOnComplete(env, phone, address) {
    const token = await getSheetsAccessToken(env);
    const layout = await loadLayout(token);
    const L = RESERVE_GIDS.logins;
    const logins = await readRows(token, layout.tab(L));
    const phoneIdx = layout.one("iah.login.phone", L), shownIdx = layout.one("iah.login.shown", L);
    const li = logins.findIndex((x, n) => n > 0 && toE164((x[phoneIdx] || "").trim()) === toE164(phone));
    if (li < 0) throw new Error("buyer row not found");
    const list = (logins[li][shownIdx] || "").split(" | ").map((s) => s.trim()).filter(Boolean);
    if (list.some((a) => normAddr(a) === normAddr(address))) return false;
    await putCell(token, layout.tab(L), li + 1, shownIdx, [...list, address.trim()].join(" | "));
    return true;
  }

  // A buyer's card declined on an open reservation's invoice (Aaron 2026-12-30: a buyer's card "wasn't accepted" by
  // Square, then went through Chase QuickAccept). Square keeps each failed try as a FAILED payment on the invoice's order,
  // with its reason. Returns the new ones as alert lines; each is told once (KV reserve_declines_told; without KV every time).
  // openOrders: Square order id -> who.
  async function newDeclines(env, openOrders, now) {
    const told = new Set(env.BUYERS_KV ? JSON.parse((await env.BUYERS_KV.get("reserve_declines_told")) || "[]") : []);
    const fresh = [];
    let cursor = "";
    for (let page = 0; page < 5; page++) {
      const q = new URLSearchParams({ location_id: env.SQUARE_LOCATION_ID, begin_time: new Date(now - 7 * 864e5).toISOString(), limit: "100" });
      if (cursor) q.set("cursor", cursor);
      const res = await square(env, "GET", `/v2/payments?${q}`);
      for (const p of res.payments || []) {
        if (p.status !== "FAILED" || !openOrders.has(p.order_id) || told.has(p.id)) continue;
        const code = (((p.card_details || {}).errors || [])[0] || {}).code || "";
        const card = p.card_details && p.card_details.card ? `${p.card_details.card.card_brand || "card"}` : "card";
        fresh.push({ id: p.id, text: `${openOrders.get(p.order_id)}: a ${card} payment of ${fmtMoney(((p.amount_money || {}).amount) || 0)} was DECLINED in Square at ${p.created_at}: ${declineWords(code)}.` });
      }
      cursor = res.cursor || ""; if (!cursor) break;
    }
    for (const f of fresh) told.add(f.id);
    if (fresh.length && env.BUYERS_KV) await env.BUYERS_KV.put("reserve_declines_told", JSON.stringify([...told].slice(-500)));
    return fresh.map((f) => f.text);
  }

  // Every 5 minutes between the hourly checks (Aaron 2026-12-30: "Is there any way to have card declines come to me faster
  // than one hour? ... more frequent for the first day or so"): reservations asked for in the last 3 days and still open,
  // and only the declined-card part. Quiet unless a card was declined.
  async function runDeclineCheck(env, { now = Date.now() } = {}) {
    if (!env.SQUARE_TOKEN || !env.SQUARE_LOCATION_ID) return { skipped: true };
    const token = await getSheetsAccessToken(env);
    const layout = await loadLayout(token);
    const D = RESERVE_GIDS.deposits, c = (k) => layout.one(k, D), envName = squareEnv(env);
    const rows = await readRows(token, layout.tab(D));
    const openOrders = new Map();
    for (let i = 1; i < rows.length; i++) {
      const rec = rows[i], st = rec[c("iah.dep.status")] || "";
      if (rec[c("iah.dep.env")] !== envName || !/^(Draft|Sent|Partly paid|Deposit paid)$/.test(st)) continue;
      if (!(now - Date.parse(rec[c("iah.dep.requestedAt")] || "") <= 3 * 864e5)) continue;
      const who = `${rec[c("iah.dep.name")] || "(no name)"}, ${street(rec[c("iah.dep.address")] || "")}`;
      for (const id of parseInvoiceIds(rec[c("iah.dep.invoiceId")]).all) {
        try { const inv = (await square(env, "GET", `/v2/invoices/${id}`)).invoice; if (inv.order_id) openOrders.set(inv.order_id, who); } catch (e) { /* deleted draft: nothing to watch */ }
      }
    }
    if (!openOrders.size) return { watched: 0, declined: 0 };
    const lines = await newDeclines(env, openOrders, now);
    for (const line of lines) await telegram(env, `💳 ${line}\nThey may need help paying. ${SQUARE_INVOICES_URL}`);
    return { watched: openOrders.size, declined: lines.length };
  }

  // ---------- Health check (2026-11-13) ----------
  // Aaron: "I don't want there to be glitches and they go unnoticed for me
  // while potential buyers are having problems." Runs every hour (cron in
  // wrangler-admin.toml). Checks that every piece a buyer depends on still
  // works, and compares each open reservation with Square: a payment the
  // webhook missed is recorded here (recordPayment is safe to repeat).
  // Telegram only when something is wrong, plus one "all good" line on the
  // morning run so a checker that stopped running gets noticed.
  async function runHealthCheck(env, { daily = false, now = Date.now() } = {}) {
    const problems = [], fixed = [];
    const envName = squareEnv(env);
    const counts = { draft: 0, waiting: 0, deposit: 0 };
    for (const k of ["SQUARE_TOKEN", "SQUARE_LOCATION_ID", "SQUARE_WEBHOOK_SIGNATURE_KEY", "ESIGNATURES_TOKEN", "TELEGRAM_BOT_TOKEN", "FILLING_TELEGRAM_CHAT_ID"]) if (!env[k]) problems.push(`Server setting ${k} is missing.`);
    if (env.RESERVE_PUBLIC === "true" && envName !== "production") problems.push("Buyers can see the Reserve button but Square is in SANDBOX (test) mode: their invoices would be fake.");
    let tz = "America/Los_Angeles";
    try {
      const loc = (await square(env, "GET", `/v2/locations/${env.SQUARE_LOCATION_ID}`)).location || {};
      if (loc.status !== "ACTIVE") problems.push(`Square location is ${loc.status || "missing"}, not ACTIVE.`);
      tz = loc.timezone || tz;
    } catch (e) { problems.push(`Square isn't answering (token or location): ${String(e).slice(0, 160)}`); }
    try {
      const subs = (await square(env, "GET", "/v2/webhooks/subscriptions")).subscriptions || [];
      const ok = subs.some((s) => s.enabled && /\/square-webhook$/.test(s.notification_url || "") && (s.event_types || []).includes("invoice.payment_made"));
      if (!ok) problems.push("Square's payment notice (webhook) to the site is missing or switched off. Payments still get recorded by this check, up to an hour late.");
    } catch (e) { problems.push(`Couldn't read Square's webhook settings: ${String(e).slice(0, 160)}`); }
    if (env.ESIGNATURES_TOKEN) {
      try {
        const r = await fetch(`https://esignatures.com/api/templates/${AGREEMENT_TEMPLATE.id}`, { headers: { Authorization: "Basic " + btoa(env.ESIGNATURES_TOKEN + ":") } });
        if (!r.ok) problems.push(`eSignatures can't open the deposit agreement template (${r.status}): agreements won't be drafted.`);
      } catch (e) { problems.push(`eSignatures isn't answering: ${String(e).slice(0, 160)}`); }
    }
    try {
      // 2026-12-04: a false "no longer has the Reserve button" came from a bad load (the error page has no app code).
      // A load that isn't 200 or isn't the app is retried once, and reported as a load problem, not a missing button.
      const load = async () => { const r = await fetch(`${SITE_ORIGIN}/js/app.js?health=${Date.now()}`); return { status: r.status, js: r.ok ? await r.text() : "" }; };
      const isApp = (x) => x.status === 200 && x.js.trim() !== "" && !/^\s*</.test(x.js); // an HTML error page is not the app
      let got = await load();
      if (!isApp(got)) { await new Promise((ok) => setTimeout(ok, 5000)); got = await load(); }
      if (!isApp(got)) problems.push(`The website's code didn't load (status ${got.status}). Checked twice.`);
      else if (!got.js.includes("openReserve(") || !got.js.includes("/reserve-request")) problems.push("The website's code no longer has the Reserve button.");
    } catch (e) { problems.push(`The website didn't load: ${String(e).slice(0, 160)}`); }

    let token, layout;
    try {
      token = await getSheetsAccessToken(env);
      layout = await loadLayout(token);
      for (const [key, gidName] of HEALTH_COLUMNS) layout.one(key, RESERVE_GIDS[gidName]);
      for (const g of Object.values(RESERVE_GIDS)) layout.tab(g);
      if (!layout.many("iah.login.appointment", RESERVE_GIDS.logins).length) throw new Error("column tag iah.login.appointment found 0 times");
    } catch (e) {
      problems.push(`The Filling Sheet can't be read the way the Reserve button needs (a tab or tagged column deleted?): ${String(e).slice(0, 200)}`);
      layout = null;
    }

    if (layout) {
      const D = RESERVE_GIDS.deposits, c = (k) => layout.one(k, D);
      let rows = [];
      try { rows = await readRows(token, layout.tab(D)); } catch (e) { problems.push(`Couldn't read the Square Deposits tab: ${String(e).slice(0, 160)}`); }
      const today = invoiceDate(0, now, tz);
      const openOrders = new Map(); // Square order id -> who, for the declined-card report below
      for (let i = 1; i < rows.length; i++) {
        const rec = rows[i], ids = parseInvoiceIds(rec[c("iah.dep.invoiceId")]), st = rec[c("iah.dep.status")] || "";
        if (!ids.all.length || rec[c("iah.dep.env")] !== envName || !/^(Draft|Sent|Partly paid|Deposit paid)$/.test(st)) continue;
        const who = `${rec[c("iah.dep.name")] || "(no name)"}, ${street(rec[c("iah.dep.address")] || "")}`;
        // Since 2026-12-30 Aaron deletes the drafts he doesn't use, so a deleted invoice is normal; only all of them gone is a problem.
        const invs = {}; let readFailed = false;
        for (const id of ids.all) {
          try { invs[id] = (await square(env, "GET", `/v2/invoices/${id}`)).invoice; }
          catch (e) { if (!/ 404: /.test(String(e))) { problems.push(`${who}: couldn't read invoice ${id} in Square (${String(e).slice(0, 100)}).`); readFailed = true; } }
        }
        if (readFailed) continue;
        const alive = Object.values(invs);
        // TASK-001094 (Aaron 2026-12-30: "Can we have it set automatically if square sees it as paid?"; Earline Betts' row still
        // said Sent after the invoice was canceled): with nothing paid, a row whose invoices are all canceled, refunded or deleted
        // is set to "Canceled" here. If any money was paid, it stays a problem for Aaron (a refund is his call).
        const markCanceled = async (why) => {
          if (parseMoneyCents(rec[c("iah.dep.amountPaid")]) > 0 || !/^(Draft|Sent)$/.test(st)) return false;
          try { await putCell(token, layout.tab(D), i + 1, c("iah.dep.status"), "Canceled"); fixed.push(`${who}: ${why} in Square, so the Square Deposits tab now says Canceled.`); return true; }
          catch (e) { problems.push(`${who}: ${why} in Square; setting the tab to Canceled FAILED: ${String(e).slice(0, 120)}`); return true; }
        };
        if (!alive.length) { if (await markCanceled(ids.all.length > 1 ? "all its invoices were deleted" : "the invoice was deleted")) continue; problems.push(`${who}: ${ids.all.length > 1 ? "all its invoices are" : "invoice"} not found in Square (deleted?), but the Square Deposits tab still says "${st}". Update the tab.`); continue; }
        for (const inv of alive) if (inv.order_id) openOrders.set(inv.order_id, who);
        const downCents = parseMoneyCents(rec[c("iah.dep.down")]) || 0;
        const paidCents = alive.reduce((s, inv) => s + paidOn(inv), 0);
        const fully = ids.legacy ? alive[0].status === "PAID" : downCents > 0 && paidCents >= downCents;
        const sheetPaid = parseMoneyCents(rec[c("iah.dep.amountPaid")]) || 0;
        if (paidCents > sheetPaid || (fully && st !== "Paid in full")) {
          try {
            const msg = await recordPayment(env, alive.find((x) => paidOn(x) > 0) || alive[0]);
            fixed.push(`${who}: a payment (${fmtMoney(paidCents)} total) hadn't been recorded because Square's notice never arrived. Recorded it now.`);
            if (msg) await telegram(env, msg);
          } catch (e) { problems.push(`${who}: paid ${fmtMoney(paidCents)} in Square, but recording it FAILED: ${String(e).slice(0, 160)}`); }
          continue;
        }
        const live = alive.filter((inv) => inv.status !== "CANCELED" && inv.status !== "REFUNDED");
        if (!live.length) { if (paidCents === 0 && await markCanceled(`${alive.length > 1 ? "every invoice is" : "the invoice is"} ${alive[0].status.toLowerCase()}`)) continue; problems.push(`${who}: ${alive[0].status.toLowerCase()} in Square, but the Square Deposits tab still says "${st}". Update the tab.`); continue; }
        if (live.every((inv) => inv.status === "DRAFT")) {
          counts.draft++;
          const hours = (now - Date.parse(rec[c("iah.dep.requestedAt")] || "")) / 36e5;
          if (hours >= 2) problems.push(`${who}: invoice still a DRAFT ${Math.floor(hours)} hours after they asked. The buyer is waiting: switch on goods and services confirmation and send it (Square → Invoices → Drafts). ${SQUARE_INVOICES_URL}`);
          continue;
        }
        if (st === "Draft") { try { await putCell(token, layout.tab(D), i + 1, c("iah.dep.status"), "Sent"); } catch (e) { /* next run */ } }
        if (st === "Deposit paid") {
          counts.deposit++;
          if (daily && !/^https?:\/\//.test((rec[c("iah.dep.agreement")] || "").trim())) problems.push(`${who}: deposit paid but no deposit agreement draft yet (Agreement column). Make it in eSignatures.`);
          const restInv = ids.legacy ? alive[0] : invs[ids.balance];
          const bal = restInv && (restInv.payment_requests || []).find((q) => q.request_type === "BALANCE");
          if (daily && bal && bal.due_date && bal.due_date < today) problems.push(`${who}: the balance (${fmtMoney(Math.max(0, downCents - paidCents))}) was due ${bal.due_date} and isn't paid. Your call per the terms.`);
        } else counts.waiting++;
      }
      if (openOrders.size) { try { problems.push(...await newDeclines(env, openOrders, now)); } catch (e) { problems.push(`Couldn't check Square for declined cards: ${String(e).slice(0, 160)}`); } }
    }

    const tag = envName === "production" ? "" : " [SANDBOX]";
    if (problems.length || fixed.length) {
      const text = [`🩺 Reserve check${tag}: ${problems.length} problem(s)${fixed.length ? `, ${fixed.length} fixed` : ""}`, ...fixed.map((x) => `✅ ${x}`), ...problems.map((x) => `⚠️ ${x}`)].join("\n");
      // The same alert at most once per 3 hours, however often this runs
      // (11/13: a one-minute test schedule repeated one alert every minute).
      let last = null;
      try { last = env.BUYERS_KV ? JSON.parse((await env.BUYERS_KV.get("reserve_health_sent")) || "null") : null; } catch (e) { /* send */ }
      if (fixed.length || !last || last.text !== text || now - last.at >= 175 * 60e3) {
        await telegram(env, text);
        try { if (env.BUYERS_KV) await env.BUYERS_KV.put("reserve_health_sent", JSON.stringify({ text, at: now })); } catch (e) { /* best effort */ }
      }
    } else if (daily) {
      await telegram(env, `🩺 Reserve check${tag}: all good. Button ${env.RESERVE_PUBLIC === "true" ? "on for buyers" : "admin-only"}; ${counts.draft} draft(s), ${counts.waiting} waiting for a deposit, ${counts.deposit} deposit(s) paid.`);
    }
    return { problems, fixed, counts };
  }

  // A buyer's screen couldn't reach the server, or the page broke. The page
  // reports it here so Aaron hears about it even if the buyer never calls.
  async function handleClientError(request, env) {
    const body = await readBody(request);
    let phone = null;
    try { phone = await verifySessionToken(env, request.headers.get("X-IAH-Session")); } catch (e) { /* unknown */ }
    const clean = (s, n) => String(s || "").replace(/[\u0000-\u001f]+/g, " ").slice(0, n);
    await telegram(env, `⚠️ Reserve button problem on a buyer's screen (${phone || "not signed in"}): ${clean(body.stage, 40)} on ${clean(body.listingId, 120) || "?"}: ${clean(body.detail, 300)}`);
    return jsonResponse({ ok: true });
  }

  return { handleStatus, handleCheck, handleRequest, handleWebhook, addShownOnComplete, runHealthCheck, runDeclineCheck, handleClientError, runSampleRequest };
}
