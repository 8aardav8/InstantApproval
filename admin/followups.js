// Where a missed call or unanswered text goes: the follow-ups tab of the other Sheet, by tab ID and hidden column tags, so it can be renamed
// or its columns moved (lesson L94, 2026-12-10). If that lookup fails, the standard name and order are used: saving the row matters most.
import { fetch } from "./sheets-fetch.js";
const GID = 1577111534, KEYS = ["timestamp", "type", "contact", "summary", "nextSteps", "status", "phoneNumberId"];
const letter = (i) => { let s = ""; for (let n = i + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s; return s; };
export async function followupTarget(sheetId, accessToken, values) {
  try {
    const r = await fetch(`https://sheets.googleapis.com/v4/spreadsheets/${sheetId}?fields=${encodeURIComponent("sheets(properties(sheetId,title),data(columnMetadata(developerMetadata(metadataKey))))")}`, { headers: { Authorization: `Bearer ${accessToken}` } });
    if (!r.ok) throw new Error(`layout ${r.status}`);
    const sh = ((await r.json()).sheets || []).find((s) => s.properties.sheetId === GID), at = {};
    if (!sh) throw new Error("tab not found");
    (sh.data?.[0]?.columnMetadata || []).forEach((c, i) => { for (const d of c.developerMetadata || []) if (d.metadataKey.startsWith(`db.${GID}.`)) (at[d.metadataKey.slice(`db.${GID}.`.length)] ||= []).push(i); });
    if (KEYS.some((k) => at[k]?.length !== 1)) throw new Error("a column tag is missing or doubled");
    const last = Math.max(...KEYS.map((k) => at[k][0])), row = Array(last + 1).fill("");
    KEYS.forEach((k, i) => { row[at[k][0]] = values[i] ?? ""; });
    return { range: `'${sh.properties.title.replace(/'/g, "''")}'!A:${letter(last)}`, row };
  } catch (e) {
    console.error("Follow-ups tab lookup failed, using the standard order:", String(e));
    return { range: "Pending Follow-ups!A:G", row: values };
  }
}
