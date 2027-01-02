// HQ Inbox appointment panel (HQ App session's request, 2027-01-02; Aaron wants appointment cards in the HQ Inbox to
// carry everything needed to act: lockbox code, ID check, an outcome choice and reschedule, with no other page).
// finance-core calls the HqPanel entrypoint in worker.js over a service binding. HQ never stores what panel() returns,
// so the lockbox code is read live here and never sits in HQ's KV.
// The card's ref is "appt:" + the first 16 hex of SHA-256("<E.164 phone>|<address, lowercased, spaces squeezed>").
// instant-approval-homes/appointment-notifier-worker.js makes the same ref when it posts the card; tests/hq-panel-test.mjs
// checks that the two stay equal. No date in the ref, so a reschedule updates the same card.

export const REF_RE = /^appt:[0-9a-f]{16}$/;
export const SITE = "https://instantapprovalhomes.com";

const normAddress = (a) => String(a || "").trim().toLowerCase().replace(/\s+/g, " ");

export async function apptRef(phone, address) {
  const bytes = new TextEncoder().encode(`${phone}|${normAddress(address)}`);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return "appt:" + [...hash.slice(0, 8)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function parseCell(raw) {
  if (!raw || !String(raw).trim()) return null;
  const [address, date, status] = String(raw).split(" | ").map((s) => (s || "").trim());
  if (!address || !/^\d{4}-\d{2}-\d{2}$/.test(date || "")) return null;
  return { address, date, status: status || "" };
}

// buyers: [{ row, phone, name, idLink, idExp, stage, cells: [10 raw slot cells] }]. The next showing that isn't canceled
// wins; otherwise the latest one, so a past showing can still get its outcome.
export async function findAppt(buyers, ref, today) {
  const hits = [];
  const seen = new Map();
  for (const b of buyers) {
    if (!b.phone) continue;
    (b.cells || []).forEach((raw, i) => {
      const p = parseCell(raw);
      if (p) hits.push({ b, slot: i + 1, p });
    });
  }
  const matches = [];
  for (const h of hits) {
    const k = `${h.b.phone}|${normAddress(h.p.address)}`;
    if (!seen.has(k)) seen.set(k, await apptRef(h.b.phone, h.p.address));
    if (seen.get(k) === ref) matches.push({ ...h.b, slot: h.slot, ...h.p });
  }
  const upcoming = matches.filter((m) => m.date >= today && m.status !== "Canceled").sort((a, b) => a.date.localeCompare(b.date));
  return upcoming[0] || matches.sort((a, b) => b.date.localeCompare(a.date))[0] || null;
}

export function prettyDate(ymd) {
  const d = new Date(`${ymd}T12:00:00Z`);
  return isNaN(d) ? ymd : d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
}

function statusLabel(a, today) {
  if (a.status === "Completed") return "Shown ✅";
  if (a.status === "Canceled") return "Canceled";
  return a.date < today ? "No outcome yet (reads as no-show)" : "Scheduled";
}

// Status words only (System Security condition 1, RULE-000156): never the image, its link, the ID number, birth date
// or even the expiry date.
function idLabel(a, today) {
  if (!a.idLink) return "Not verified ❌";
  if (/^\d{4}-\d{2}-\d{2}$/.test(a.idExp || "") && a.idExp < today) return "Verified, but the ID has expired ⚠️";
  return "Verified ✅";
}

// What a choice will send, read from the Templates page's Auto / Approve / Off (System Security condition 4: say so on
// the control before the tap). modes: { appointment_booked, appointment_canceled, showing_completed }. No email is ever
// sent from here (RULE-000197).
const TEXT_WHAT = { showing_completed: "the after-showing text", appointment_canceled: "the canceled text", appointment_booked: "the new date" };
export function textEffect(key, mode) {
  if (mode === "Auto") return `This will text the buyer ${TEXT_WHAT[key]} (not if they're marked DNC).`;
  if (mode === "Off") return "No text to the buyer (set to Off on the Templates page).";
  return `This sends you ${TEXT_WHAT[key]} to approve in FILLING; nothing goes to the buyer until you send it.`;
}

export function buildPanel(a, { lockbox, today, modes = {} }) {
  const past = a.date < today;
  const facts = [
    { label: "Buyer", value: a.name || "(no name)" },
    { label: "Phone", value: a.phone, copy: true },
    { label: "Home", value: a.address, copy: true },
    { label: "Date", value: prettyDate(a.date) },
    { label: "Status", value: statusLabel(a, today) },
    lockbox ? { label: "Lockbox", value: lockbox, copy: true } : { label: "Lockbox", value: "None on PROPERTIES" },
    { label: "ID", value: idLabel(a, today) },
    { label: "Stage", value: a.stage || "(none)" },
  ];
  const actions = [
    {
      id: "outcome", kind: "select", label: "Outcome", value: a.status || "none",
      options: [
        { id: "none", label: past ? "No-show" : "Scheduled" },
        { id: "Completed", label: "Shown" },
        { id: "Canceled", label: "Canceled" },
      ],
      confirm: `Shown: ${textEffect("showing_completed", modes.showing_completed)} Canceled: ${textEffect("appointment_canceled", modes.appointment_canceled)}`,
    },
    {
      id: "reschedule", kind: "date", label: "Reschedule", value: a.date, // HQ's date picker (YYYY-MM-DD), 2027-01-02
      options: [],
      confirm: `Moves this showing to the new date. ${textEffect("appointment_booked", modes.appointment_booked)}`,
    },
  ];
  return {
    ok: true, facts, actions,
    link: `${SITE}/#buyer/${encodeURIComponent(a.phone)}`,
    note: past && !a.status ? "Past showing with no outcome: pick one." : "",
  };
}

// What act() should write, or an error. Only a choice the fresh panel offers is accepted.
export function planAct(a, panel, action, value, today) {
  const ctl = panel.actions.find((x) => x.id === action);
  if (!ctl) return { error: "unknown action" };
  if (action === "outcome") {
    if (!ctl.options.some((o) => o.id === value)) return { error: "unknown choice" };
    const status = value === "none" ? "" : value;
    if (status === a.status) return { same: true };
    return { date: a.date, status };
  }
  if (action === "reschedule") {
    const m = /^(\d{4}-\d{2}-\d{2})(T\d{2}:\d{2})?$/.exec(String(value || ""));
    if (!m) return { error: "date must look like YYYY-MM-DD" };
    if (m[1] < today) return { error: "that date has passed" };
    if (m[1] === a.date && !a.status) return { same: true };
    return { date: m[1], status: "" };
  }
  return { error: "unknown action" };
}

// Same one-way ratchet as stageAfterShowingCompleted in docs/js/app.js (the admin page advances Stage there after a
// Completed outcome; the panel does it here). stages = STAGE_VALUES.
export function stageAfterShown(current, stages) {
  const i = current ? stages.indexOf(current) : -1;
  const first = stages.indexOf("First Showing Done");
  if (i === -1 && current) return null;
  if (i < first) return "First Showing Done";
  if (i === first) return "Multiple Showings";
  return null;
}

export function actNote(plan, res) {
  const bt = res.buyerText || {};
  const text = bt.sent ? "Buyer texted." : bt.proposed ? "Buyer text waiting for your approval in FILLING." : bt.skipped ? `No buyer text (${bt.skipped}).` : bt.failed || bt.error ? "The buyer text failed; see FILLING." : "";
  const what = plan.status === "Completed" ? "Marked shown." : plan.status === "Canceled" ? "Canceled." : `Set for ${prettyDate(plan.date)}.`;
  return [what, text, res.stage ? `Stage now ${res.stage}.` : ""].filter(Boolean).join(" ");
}
