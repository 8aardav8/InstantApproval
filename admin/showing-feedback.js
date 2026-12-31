// ---------- After-showing text and feedback (2026-12-30) ----------
// Aaron, 2026-12-30: "Whenever a showing is marked completed, I'd like the buyer to get a text message", with "a bright
// green button to reserve" if they liked it, and if not "a little link ... thirty seconds to answer a couple questions",
// "super simple to fill out in a couple clicks", plus "an easy something to copy and paste to text to the seller ... let
// them know that their house is getting showings." His picks by pop-up: the warmer wording with one link, which opens
// that exact home; every question below; and "Edit it on Templates page" (template key showing_completed, Approve to
// start, so nothing reaches a buyer until he switches it to Auto).
//
// One link per showing: https://instantapprovalhomes.com/#showing/<token>. The token is random and unguessable; KV
// showing_fb:<token> holds { phone, name, address, date } for 120 days. The page shows the home, the green Reserve
// button, and these questions (the page draws them from GET /showing-feedback, so this list is the only copy).
// askAmount is used when the page knows the home's amount, filled in from it (Aaron 2026-12-30: "we know the amounts, we
// could plug them into the question"); otherwise ask. Kept to one line each so the card fits one phone screen.

export const SITE_URL = "https://instantapprovalhomes.com";
export const FEEDBACK_TTL = 120 * 24 * 3600;

export const FEEDBACK_QUESTIONS = [
  { id: "liked", ask: "Did you like the home?", seller: "Liked it", choices: ["Yes", "Maybe", "No"] },
  { id: "down", ask: "Was the down payment fair for the condition?", askAmount: "Was {down} down fair for the condition?", seller: "Down payment for the condition", choices: ["Fair", "A bit high", "Too high"] },
  { id: "monthly", ask: "Was the monthly payment fair for the condition?", askAmount: "Was {monthly} a month fair for the condition?", seller: "Monthly payment for the condition", choices: ["Fair", "A bit high", "Too high"] },
  { id: "condition", ask: "Was the condition what you expected?", seller: "Condition vs. what they expected", choices: ["Better", "As expected", "Worse"] },
  { id: "area", ask: "How was the neighborhood?", seller: "Neighborhood", choices: ["Good", "OK", "Not for me"] },
  { id: "size", ask: "Did the size and layout fit you?", seller: "Size and layout", choices: ["Fits", "Too small", "Too big"] },
  { id: "concern", ask: "What's your biggest concern?", seller: "Biggest concern", choices: ["Repairs", "Price", "Location", "Size", "Nothing"] },
];
export const COMMENT_MAX = 500;

export const DEFAULT_TEMPLATE = "Hi {{first_name}}, it was great having you at {{street}} today. If it felt like home, reserve it here before it's gone, or give us 30 seconds of feedback so we can find you the right one: {{link}}";

export function newToken() {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export const feedbackLink = (token) => `${SITE_URL}/#showing/${token}`;
export const streetOf = (address) => String(address || "").split(",")[0].trim();

// Only known choices are kept; the comment is trimmed and capped. Returns null when nothing was answered.
export function cleanAnswers(raw) {
  const out = {};
  for (const q of FEEDBACK_QUESTIONS) { const v = raw && raw[q.id]; if (q.choices.includes(v)) out[q.id] = v; }
  const c = String((raw && raw.comment) || "").replace(/\s+/g, " ").trim().slice(0, COMMENT_MAX);
  if (c) out.comment = c;
  return Object.keys(out).length ? out : null;
}

// The copy-ready note for the seller: the home, the day, the answers. Never the buyer's name or number.
export function sellerNote(address, date, answers) {
  const day = /^\d{4}-\d{2}-\d{2}$/.test(date || "") ? new Date(`${date}T12:00:00Z`).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) : "";
  const lines = [`Showing feedback for ${streetOf(address)}${day ? ` (shown ${day})` : ""}:`];
  for (const q of FEEDBACK_QUESTIONS) if (answers[q.id]) lines.push(`${q.seller}: ${answers[q.id]}`);
  if (answers.comment) lines.push(`Comment: "${answers.comment}"`);
  return lines.join("\n");
}

// Saves a showing and returns its link. Same buyer + home + day gives the same link (a double tap, a re-save).
export async function createShowingLink(kv, { phone, name, address, date }) {
  if (!kv) throw new Error("no KV for the feedback link");
  const idKey = `showing_fb_id:${phone}:${address}:${date}`;
  let token = await kv.get(idKey);
  if (!token) {
    token = newToken();
    await kv.put(`showing_fb:${token}`, JSON.stringify({ phone, name, address, date, at: new Date().toISOString() }), { expirationTtl: FEEDBACK_TTL });
    await kv.put(idKey, token, { expirationTtl: FEEDBACK_TTL });
  }
  return feedbackLink(token);
}

// GET /showing-feedback?t=TOKEN -> the home, first name, the questions, and any answers already sent.
// POST /showing-feedback { t, answers } -> saves them and alerts the FILLING group with the seller note.
// json(body, status) and alert(text) come from the Worker.
export async function handleShowingFeedback(request, env, { json, alert }) {
  const url = new URL(request.url);
  let t = "", body = null;
  if (request.method === "POST") { try { body = await request.json(); } catch { return json({ ok: false, message: "Something went wrong. Please try again." }, 400); } t = String(body.t || ""); }
  else t = url.searchParams.get("t") || "";
  if (!/^[A-Za-z0-9_-]{10,40}$/.test(t) || !env.BUYERS_KV) return json({ ok: false, message: "This link isn't working. Text us and we'll help." }, 404);
  const showing = JSON.parse((await env.BUYERS_KV.get(`showing_fb:${t}`)) || "null");
  if (!showing) return json({ ok: false, message: "This link has expired. Text us and we'll help." }, 404);
  const first = String(showing.name || "").trim().split(/\s+/)[0] || "";
  if (request.method !== "POST") {
    const prev = JSON.parse((await env.BUYERS_KV.get(`showing_fb_ans:${t}`)) || "null");
    return json({ ok: true, address: showing.address, firstName: first, questions: FEEDBACK_QUESTIONS.map(({ id, ask, askAmount, choices }) => ({ id, ask, askAmount, choices })), commentMax: COMMENT_MAX, answers: prev ? prev.answers : null });
  }
  const answers = cleanAnswers(body.answers);
  if (!answers) return json({ ok: false, message: "Tap at least one answer first." }, 400);
  const prev = await env.BUYERS_KV.get(`showing_fb_ans:${t}`);
  await env.BUYERS_KV.put(`showing_fb_ans:${t}`, JSON.stringify({ answers, at: new Date().toISOString() }), { expirationTtl: FEEDBACK_TTL });
  const note = sellerNote(showing.address, showing.date, answers);
  await alert(`📝 Showing feedback${prev ? " (changed)" : ""} from ${showing.name || "a buyer"} ${showing.phone} on ${showing.address}.\nCopy for the seller:\n\n${note}`);
  return json({ ok: true });
}
