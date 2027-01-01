// ---------- Site alerts to Telegram (2026-12-30) ----------
// Every alert from the site goes to the FILLING group (RULE-000199; Aaron
// 2026-12-30 by pop-up: "Move all to FILLING"). Before, they went to his
// one-to-one chat and Telegram's answer was never read, so a lost alert (a
// buyer's Reserve click, 2026-12-29) left no trace. Now: the answer is
// checked, a refusal is tried once more, then the alert goes to his own chat
// marked as such, and any failure is logged. Never throws, so an alert never
// breaks what the buyer is doing. Returns true once a chat accepted it.
// The group id is the Worker secret FILLING_TELEGRAM_CHAT_ID (kept out of this
// public repo); without it, alerts go to Aaron's own chat.
// The first line names the sender, as the other Filling workers do (Aaron 2026-10-12: "I want to know if it's a
// watcher, worker, Nathan, etc who sends me messages.").
export async function sendAlert(env, alertText, ownChatId) {
  await toInbox(env, alertText);
  const text = `Worker\n${alertText}`;
  if (!env.TELEGRAM_BOT_TOKEN) { console.error("telegram: no bot token; not sent:", String(text).slice(0, 200)); return false; }
  const send = async (chat_id, body) => {
    try {
      const res = await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ chat_id, text: body, disable_web_page_preview: true }) });
      if (res.ok) return true;
      console.error(`telegram: ${chat_id} refused ${res.status}: ${(await res.text()).slice(0, 200)}`);
    } catch (e) { console.error(`telegram: ${chat_id} failed: ${String(e).slice(0, 200)}`); }
    return false;
  };
  const group = env.FILLING_TELEGRAM_CHAT_ID;
  if (group && (await send(group, text) || await send(group, text))) return true;
  if (ownChatId && await send(ownChatId, `(Couldn't post this in the FILLING group.)\n${text}`)) return true;
  console.error("telegram: NOT SENT anywhere:", String(text).slice(0, 300));
  return false;
}

// HQ app Inbox copy (Aaron 2027-01-01: "everything that was in telegram should be in the app"). INBOX is a service
// binding to finance-core's InboxPost entrypoint; props.source (instant-approval-site) allows only the Filler Updates
// chat. Telegram stays the backup: this never throws and never holds up the alert.
export async function toInbox(env, text) {
  try {
    if (!env.INBOX) return;
    const r = await env.INBOX.post({ chat: "filler", text: String(text) });
    if (!r?.ok) console.error("inbox copy refused:", r?.error);
  } catch (e) { console.error("inbox copy failed:", String(e).slice(0, 200)); }
}
