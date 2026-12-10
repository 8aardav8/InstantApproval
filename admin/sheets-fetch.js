// Every fetch( in worker.js and reserve.js comes through here (lesson L187, 2026-12-10). A Google Sheets READ that is refused (too many this minute) or hits
// a brief Google error waits 1.5, 3, then 6 seconds and tries again. Writes are never repeated: they name row numbers, which can move.
export async function fetch(url, init) {
  const read = String(url).startsWith("https://sheets.googleapis.com/") && ((init?.method || "GET").toUpperCase() === "GET" || /:(batchGetByDataFilter|getByDataFilter|search)(\?|$)/.test(String(url)));
  for (let attempt = 0; ; attempt++) {
    const res = await globalThis.fetch(url, init);
    if (!read || ![429, 500, 502, 503].includes(res.status) || attempt >= 3) return res;
    await new Promise((r) => setTimeout(r, 1500 * 2 ** attempt));
  }
}
