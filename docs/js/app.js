// Instant-Approval Home Financing -- front end
// Reads docs/data/properties.json (regenerated automatically whenever the
// source Sheet changes -- see scripts/generate_properties.py). No login,
// no cookies, no tracking.

// Wired in 2026-08-21. This is Aaron's "browser key" -- restricted by HTTP
// referrer (https://8aardav8.github.io/*) and by API (Maps JavaScript API +
// Street View Static API only). Safe to be public/embedded by design, same
// as any site that embeds Google Maps -- the referrer restriction, not
// secrecy, is what keeps it from being usable elsewhere. A SEPARATE
// Geocoding-only key (never embedded here) is used server-side in
// .github/workflows/_publish.yml, since a referrer-restricted key can't be
// used from a server-to-server call (no browser, no Referer header).
// ---------- "See site as" a buyer (2026-11-21) ----------
// Aaron: "I'd like to be able to 'see site as:' and choose a buyer. Then I'd
// be able to browse the site and see what they see, but make no changes while
// browsing as them." Started from the admin menu or a Buyer page; lives only
// in this tab (sessionStorage). While it's on:
//   - every localStorage write goes to memory and is thrown away, and reads
//     see the buyer's identity, so nothing on this device changes;
//   - Aaron's admin sign-in is hidden, so the page looks like the buyer's;
//   - the Worker gets a view-only pass that can only read (see
//     requireVisitorSession), and any other call is stopped right here too.
const VIEW_AS_STORAGE_KEY = "iah_view_as";
const VIEW_AS = (function installViewAs() {
  let v = null;
  try { v = JSON.parse(sessionStorage.getItem(VIEW_AS_STORAGE_KEY) || "null"); } catch (e) { v = null; }
  if (!v || !v.token || !(Date.parse(v.expiresAt) > Date.now())) {
    try { sessionStorage.removeItem(VIEW_AS_STORAGE_KEY); } catch (e) { /* ignore */ }
    return null;
  }
  const mem = new Map(Object.entries({
    iah_gate_passed: "1", iah_gate_phone: v.phone || "", iah_gate_email: v.email || "", iah_gate_name: v.name || "",
    iah_session_token: v.token, iah_session_exp: v.expiresAt,
    iah_favorites: "[]", iah_favorites_pending: "[]", iah_favorites_sheet_first: "1", iah_viewed: "[]",
  }));
  const gone = new Set(["admin_id_token"]);
  const proto = Storage.prototype;
  const realGet = proto.getItem, realSet = proto.setItem, realRemove = proto.removeItem;
  const isLocal = (store) => { try { return store === window.localStorage; } catch (e) { return false; } };
  proto.getItem = function (k) {
    if (!isLocal(this)) return realGet.call(this, k);
    if (mem.has(k)) return mem.get(k);
    if (gone.has(k) || String(k).startsWith("iah_")) return null; // the buyer's view starts clean
    return realGet.call(this, k);
  };
  proto.setItem = function (k, val) { if (!isLocal(this)) return realSet.call(this, k, val); mem.set(k, String(val)); gone.delete(k); };
  proto.removeItem = function (k) { if (!isLocal(this)) return realRemove.call(this, k); mem.delete(k); gone.add(k); };
  return v;
})();
function endViewAs() {
  try { sessionStorage.removeItem(VIEW_AS_STORAGE_KEY); } catch (e) { /* ignore */ }
  location.href = location.pathname; // back to the site as Aaron
}

const GOOGLE_MAPS_API_KEY = "AIzaSyDopPbLVJJXmv5kj8piuRv0W1tZlSDUBG0";

const AARON_PHONE = "6184184180"; // digits only, for sms:/tel: links

// ---------- Visitor session (texted login code), 2026-10-18 ----------
// Aaron: "I want the whole site behind it." The Worker now refuses every
// personal endpoint (My Info, appointments, IDs, filter sync...) without a
// session token earned by entering a texted code -- see admin/worker.js,
// requireVisitorSession. This wrapper attaches that token to EVERY call to
// the Worker, so no individual fetch() call site needed changing. It sits
// at the top of the file, with its own copy of the Worker origin, because
// some fetches can fire before ADMIN_API_URL's own `const` line runs (the
// TDZ bug class noted at ADMIN_API_URL).
const SESSION_API_ORIGIN = "https://super-frost-1dbb.notactuallyit.workers.dev";
const SESSION_TOKEN_STORAGE_KEY = "iah_session_token";
const SESSION_EXP_STORAGE_KEY = "iah_session_exp";

function getSessionToken() {
  try {
    const token = localStorage.getItem(SESSION_TOKEN_STORAGE_KEY);
    const exp = Date.parse(localStorage.getItem(SESSION_EXP_STORAGE_KEY) || "");
    return token && exp > Date.now() ? token : null;
  } catch (e) {
    return null;
  }
}

function clearSession() {
  localStorage.removeItem(SESSION_TOKEN_STORAGE_KEY);
  localStorage.removeItem(SESSION_EXP_STORAGE_KEY);
  localStorage.removeItem("iah_gate_passed"); // GATE_STORAGE_KEY, declared further down
}

(function installSessionFetch() {
  const nativeFetch = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const url = typeof input === "string" ? input : input.url;
    const token = url.startsWith(SESSION_API_ORIGIN) ? getSessionToken() : null;
    if (token) {
      const headers = new Headers(init.headers || (typeof input === "string" ? undefined : input.headers));
      headers.set("X-IAH-Session", token);
      init = { ...init, headers };
    }
    const res = await nativeFetch(input, init);
    // A token the Worker no longer accepts (expired, or the phone on file
    // changed) -- send the visitor back through the gate.
    if (token && res.status === 401) {
      const data = await res.clone().json().catch(() => ({}));
      if (data.error === "session required") {
        clearSession();
        if (typeof showLoginGate === "function") showLoginGate();
      }
    }
    return res;
  };
})();

// View-as guard (2026-11-21): only reads reach the Worker while viewing as a
// buyer; anything else is stopped here, before it leaves the browser.
(function installViewAsGuard() {
  if (!VIEW_AS) return;
  const READ_OK = new Set(["/sync-visitor", "/my-appointments", "/my-info", "/id-photo", "/favorite-counts", "/reserve-status"]);
  const inner = window.fetch.bind(window);
  window.fetch = async (input, init = {}) => {
    const url = new URL(typeof input === "string" ? input : input.url, location.href);
    const method = (init.method || (typeof input === "string" ? "GET" : input.method) || "GET").toUpperCase();
    const toWorker = url.origin === SESSION_API_ORIGIN;
    if (toWorker && !READ_OK.has(url.pathname)) {
      viewAsBlocked();
      return new Response(JSON.stringify({ error: "view-only", message: "Viewing as a buyer: nothing can be changed." }), { status: 403, headers: { "Content-Type": "application/json" } });
    }
    if (!toWorker && method !== "GET") { viewAsBlocked(); return new Response("{}", { status: 403 }); }
    return inner(input, init);
  };
  if (navigator.sendBeacon) navigator.sendBeacon = () => true; // nothing is reported while viewing
})();
// The bar across the top while viewing as a buyer, and the "can't change" note.
document.addEventListener("DOMContentLoaded", () => {
  if (!VIEW_AS) return;
  const bar = document.createElement("div");
  bar.className = "view-as-bar";
  bar.innerHTML = `<span>👁 Viewing as <strong></strong> · read-only</span><button type="button" class="view-as-exit">Exit</button>`;
  bar.querySelector("strong").textContent = VIEW_AS.name || VIEW_AS.phone;
  bar.querySelector(".view-as-exit").addEventListener("click", endViewAs);
  document.body.prepend(bar);
  document.body.classList.add("viewing-as");
  const toast = document.createElement("div");
  toast.id = "view-as-toast";
  toast.className = "view-as-toast hidden";
  toast.textContent = "Viewing as a buyer: changes are turned off.";
  document.body.appendChild(toast);
});

// Start viewing as a buyer (admin only). The Worker checks Aaron's sign-in and
// hands back a 4-hour view-only pass; this tab then reloads as that buyer.
async function startViewAs(phone) {
  const token = getStoredAdminToken();
  if (!token) { alert("Sign in as admin first."); return; }
  try {
    const res = await fetch(`${ADMIN_API_URL}/admin/view-as`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ phone }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) { alert(`Couldn't open the site as this buyer: ${(data && (data.error || data.detail)) || res.status}`); return; }
    sessionStorage.setItem(VIEW_AS_STORAGE_KEY, JSON.stringify({ token: data.token, expiresAt: data.expiresAt, phone: data.phone, email: data.email, name: data.name }));
    location.href = location.pathname;
  } catch (err) {
    alert(`Couldn't open the site as this buyer: ${err}`);
  }
}

// "See site as…" picker from the admin menu: type a name or phone, pick one.
async function openViewAsPicker() {
  document.getElementById("admin-login-popover").classList.add("hidden");
  if (!BUYERS_CACHE) { try { await loadBuyers(); } catch (e) { /* list shows empty */ } }
  const overlay = document.createElement("div");
  overlay.className = "id-lightbox view-as-picker";
  overlay.innerHTML = `<div class="id-lightbox-content"><h3 style="margin:0 0 10px">See site as…</h3><input type="text" class="view-as-search" placeholder="Name, phone or email" autocomplete="off"><div class="view-as-results"></div><div class="id-lightbox-actions"><button type="button" class="btn-outline view-as-cancel">Cancel</button></div></div>`;
  document.body.appendChild(overlay);
  const input = overlay.querySelector(".view-as-search"), results = overlay.querySelector(".view-as-results");
  const close = () => overlay.remove();
  overlay.querySelector(".view-as-cancel").addEventListener("click", close);
  overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
  const draw = () => {
    const q = input.value.trim().toLowerCase(), qd = q.replace(/\D/g, "");
    // Anyone who has ever logged in to the site (Aaron 2026-11-21: "any buyer
    // who has ever logged in"): a First or Last Login on their row. Names come
    // from Quo, then the login name, then the ID name (the list has no "name").
    const nameOf = (b) => b.quoName || (b.loginsMatch && (b.loginsMatch.name || b.loginsMatch.idName)) || "";
    const list = (BUYERS_CACHE || []).filter((b) => b.phone && b.loginsMatch && b.loginsMatch.row && (b.loginsMatch.firstLogin || b.loginsMatch.lastLogin))
      .filter((b) => !q || nameOf(b).toLowerCase().includes(q) || (b.loginsMatch.email || "").toLowerCase().includes(q) || (qd && String(b.phone).replace(/\D/g, "").includes(qd)))
      .slice(0, 12);
    results.innerHTML = list.length ? "" : `<div class="view-as-empty">${q ? "No one who has logged in matches." : "Type a name, phone or email."}</div>`;
    for (const b of list) {
      const btn = document.createElement("button");
      btn.type = "button"; btn.className = "view-as-option";
      btn.textContent = `${nameOf(b) || "(no name)"} · ${b.phone}`;
      btn.addEventListener("click", () => startViewAs(b.phone));
      results.appendChild(btn);
    }
  };
  input.addEventListener("input", draw);
  draw(); input.focus();
}

function viewAsBlocked() {
  const t = document.getElementById("view-as-toast");
  if (!t) return;
  t.classList.remove("hidden");
  clearTimeout(viewAsBlocked.timer);
  viewAsBlocked.timer = setTimeout(() => t.classList.add("hidden"), 2600);
}

// CSS class tokens can't contain spaces -- "Off Market".toLowerCase() used
// directly as a class name would silently split into two bogus classes
// ("off" and "market") and fall through to the default (blue/Available)
// styling instead of getting its own color. Used everywhere a status
// becomes part of a class attribute (card-status, map-popup-status).
function statusClass(status) {
  return (status || "").toLowerCase().replace(/\s+/g, "-");
}

let ALL_LISTINGS = [];
let GENERATED_AT = null;
// Redesigned 2026-08-29, per Aaron's direct request: appointments used to
// render as a standalone list at the bottom of Get Started; now they're
// embedded directly into the shared card component (buildListingCard), so
// a property with an active appointment shows it on its card wherever that
// card appears -- Homes, Favorites, and a new "Your Appointments" section
// at the top of Get Started. MY_APPOINTMENTS is this visitor's own
// (matched by their gate email, refreshed via refreshMyAppointments()).
// ADMIN_APPOINTMENTS_BY_ADDRESS and ADMIN_FAVORITES_BY_ADDRESS are the
// admin-only bulk views across ALL visitors (both refreshed together via
// refreshAdminActivity(), only ever populated once a verified admin token
// exists) -- entirely separate data, never conflated: a regular visitor
// only ever sees their OWN appointment/favorite on a card, never anyone
// else's. Favorites themselves stay real-time synced per visitor (see
// toggleFavorite()) so Aaron's bulk view stays accurate without needing a
// separate visitor-side mechanism.
let MY_APPOINTMENTS = [];
let ADMIN_APPOINTMENTS_BY_ADDRESS = {};
let ADMIN_ALL_APPOINTMENTS_BY_ADDRESS = {}; // added 2026-09-12, upcoming AND past, for the Appointments tab's own Past section
let ADMIN_FAVORITES_BY_ADDRESS = {};
// Lockbox code per address, added 2026-09-14 per Aaron's direct request --
// admin-only (see handleAdminActivity's own comment server-side for why
// this is deliberately NOT in the public properties.json), fetched in the
// same round trip as appointments/favorites.
let ADMIN_LOCKBOX_BY_ADDRESS = {};
// Live search filter across all three Appointments-tab sections at once
// (Today/Upcoming/Past), added 2026-09-14 per Aaron's direct request.
let APPOINTMENTS_SEARCH = "";
// Public "most popular" sort support, added 2026-08-29 per Aaron's direct
// request. Deliberately NOT the same data as ADMIN_FAVORITES_BY_ADDRESS
// above -- that one carries real visitor names/emails/phones and is
// correctly gated behind an admin token; FAVORITE_COUNTS is a bare
// per-address count with zero visitor identity in it, fetched from its own
// public /favorite-counts endpoint, so every visitor can sort by it without
// crossing the privacy line the rest of this build has drawn everywhere
// else (counts are fine, identities are gated).
let FAVORITE_COUNTS = {};
// Availability defaults to "Available" again (2026-08-22) -- briefly
// changed to "Any" on 2026-08-21, reverted per Aaron's direct request the
// next day. area is a checkbox multi-select (array), not free-text.
let filterState = { status: "Available", sort: "recent", down: null, monthly: null, beds: null, area: [] };
// Cross-visit persistence, added 2026-09-17 alongside the URL-sync fix --
// separate concern from that fix, on Aaron's explicit follow-up request.
// The URL sync keeps filters alive WITHIN a session (reload, tab restore);
// this makes them survive a genuinely fresh visit (new tab, home-screen
// icon, any day) by remembering the buyer's last-used filters on their own
// device -- same localStorage technique already used for Favorites/Viewed
// below, just for filters. URL params still win when present (an explicit
// shared link's intent shouldn't be silently overridden by whatever this
// visitor happened to have saved locally before) -- see
// restoreFilterState()'s own ordering.
const FILTER_STORAGE_KEY = "iah_public_filters";

// ---------- data load ----------
async function loadData() {
  const res = await fetch("data/properties.json", { cache: "no-store" });
  const data = await res.json();
  ALL_LISTINGS = data.listings;
  GENERATED_AT = data.generatedAt;
  renderAreaCheckboxes(); // must run before restoreFilterState(), which checks boxes by value
  renderStatusOptions(); // same reason -- restoreFilterState() sets #f-status.value directly
  restoreFilterState();
  renderFreshness();
  renderStatsStrip();
  updateFilterBadge();
  renderCardGrid();
  // Appointment data is an enhancement on top of already-complete cards,
  // not core content -- fetched AFTER the first render rather than
  // blocking it, then everything re-renders once each resolves. A visitor
  // with an active appointment (or an admin with the bulk view) briefly
  // sees plain cards before the banners/badges appear a moment later,
  // rather than a blank grid waiting on two extra network round trips.
  refreshMyAppointments().then(() => {
    renderMyAppointmentCards();
    renderCardGrid();
    renderFavoritesGrid();
  });
  refreshAdminActivity().then(() => {
    renderCardGrid();
    renderFavoritesGrid();
  });
  refreshFavoriteCounts().then(() => {
    // Only worth a re-render if "Most popular" is the active sort --
    // otherwise this data doesn't affect what's currently on screen.
    if (filterState.sort === "popular") {
      renderCardGrid();
      renderFavoritesGrid();
    }
  });
}

// Area is now a checkbox list, not free text -- populated live from the
// real Area values in the data (never hardcoded, so it can't drift from
// what's actually in the Sheet). All start unchecked; unchecked = no area
// restriction, same meaning as the old blank text field.
function renderAreaCheckboxes() {
  const container = document.getElementById("area-checkboxes");
  const areas = [...new Set(ALL_LISTINGS.map((l) => l.area).filter(Boolean))].sort();
  container.innerHTML = areas.map((area) => `
    <label class="area-checkbox">
      <input type="checkbox" value="${escapeHtml(area)}">
      <span>${escapeHtml(area)}</span>
    </label>
  `).join("");
}

// Availability filter options, populated live from the real statuses in the
// data -- never hand-maintained, same "read it from what's actually in the
// Sheet" pattern as renderAreaCheckboxes above. This is what fixed "Off
// Market" being entirely missing from the filter (2026-09-17, per Aaron's
// direct request that every real Available? value always show up here):
// generate_properties.py's own status allowlist is the real gate against
// Sheet typos/drift ever reaching the public site, so anything that makes
// it into properties.json is safe to list here automatically.
// STATUS_DISPLAY_ORDER only controls ordering for the known statuses --
// something unexpected still shows up (sorted alphabetically after them)
// rather than silently vanishing. "Any" is always last; it's a virtual
// "no restriction" option, not a real status value.
const STATUS_DISPLAY_ORDER = ["Available", "Pending", "Sold", "Off Market"];
function renderStatusOptions() {
  const select = document.getElementById("f-status");
  const previousValue = select.value || filterState.status;
  const statuses = [...new Set(ALL_LISTINGS.map((l) => l.status).filter(Boolean))];
  statuses.sort((a, b) => {
    const ia = STATUS_DISPLAY_ORDER.indexOf(a);
    const ib = STATUS_DISPLAY_ORDER.indexOf(b);
    if (ia === -1 && ib === -1) return a.localeCompare(b);
    if (ia === -1) return 1;
    if (ib === -1) return -1;
    return ia - ib;
  });
  select.innerHTML = statuses.map((s) => `<option value="${escapeAttr(s)}">${escapeHtml(s)}</option>`).join("")
    + `<option value="Any">Any</option>`;
  select.value = (statuses.includes(previousValue) || previousValue === "Any") ? previousValue : "Available";
}

function renderFreshness() {
  const el = document.getElementById("freshness");
  if (!GENERATED_AT) return;
  const d = new Date(GENERATED_AT);
  el.textContent = `Data last refreshed: ${d.toLocaleString()}`;
}

function renderStatsStrip() {
  const el = document.getElementById("stats-strip");
  const available = ALL_LISTINGS.filter((l) => l.status === "Available");
  const areas = new Set(available.map((l) => l.area).filter(Boolean));
  // "Families housed" added 2026-08-29, per Aaron's direct request -- a
  // genuine count of Sold-status listings already present in the real
  // data (properties.json includes Sold rows precisely so the status
  // filter can show them; this just reads the same data for a trust
  // signal instead of a new fetch/endpoint). Placed right next to Areas,
  // per Aaron's own wording ("along with the 14 areas card").
  const sold = ALL_LISTINGS.filter((l) => l.status === "Sold");
  // Areas moved before Homes available 2026-08-29, per Aaron's direct
  // request -- pure reorder, values/logic unchanged. Label reworded
  // "Areas" -> "States" the same day, per Aaron's direct correction --
  // display text only, the underlying `area` field/variable name is left
  // as-is (matches the real Sheet column name), still just a distinct-
  // value count.
  // Order changed 2026-11-20 (Aaron: "Change order to be available states
  // families banks"), and all four now fit on screen (CSS .stats-strip grid).
  el.innerHTML = `
    <div class="stat-pill"><strong>${available.length}</strong>Homes available</div>
    <div class="stat-pill"><strong>${areas.size || "—"}</strong>States</div>
    <div class="stat-pill"><strong>${sold.length}</strong>Families housed</div>
    <div class="stat-pill"><strong>No</strong>Bank or credit check</div>
  `;
  adjustStatsStripPeek();
}

// Guarantees a partial ("peek") pill is always visible when the strip
// doesn't fully fit, added 2026-08-29 per Aaron's direct request ("Always
// leave half a pill visible if scrolling is necessary, so it's obvious
// there's more to see"). Pure CSS/overflow alone can't promise this --
// whether the natural cutoff lands mid-pill, right at a clean pill
// boundary (no visible hint at all), or with only a near-invisible sliver
// showing depends entirely on how pill widths happen to divide the
// available width for a given screen/font -- confirmed live on a real
// iPhone SE width, where the natural cutoff left only an 8px sliver of
// the last pill, not a meaningful "half" anyone would actually notice.
//
// Real bug fixed while building this, not just a starting design: the
// first version picked whichever pill naturally straddled the viewport
// edge as the "reveal half of this one" target -- but if that pill's own
// midpoint falls PAST the container's natural width (as it did in the
// 8px-sliver case above), there is no way to reveal 50% of it without the
// container somehow being wider than it actually is; padding-right can
// only ever SHRINK what's visible, never grow it. The fix: find the LAST
// pill that fits ENTIRELY within the natural width, and deliberately
// reveal only half of THAT one instead -- its own right edge is by
// definition already within the natural width, so showing exactly half
// of it is always achievable by shrinking, never requires growing.
//
// getBoundingClientRect() is used for position, not offsetLeft/
// offsetWidth -- offsetLeft is relative to the nearest POSITIONED
// ancestor (often far up the tree, e.g. <body>, picking up unrelated
// ancestor padding along the way), not necessarily .stats-strip itself,
// confirmed live to produce nonsensical values here since nothing between
// this element and <body> is actually position:relative/absolute.
function adjustStatsStripPeek() {
  const strip = document.getElementById("stats-strip");
  if (!strip) return;
  strip.style.paddingRight = "0px"; // reset before measuring the TRUE natural layout
  const pills = Array.from(strip.children);
  if (pills.length === 0) return;
  const available = strip.clientWidth;
  if (strip.scrollWidth <= available + 1) return; // everything already fits -- nothing to peek at

  const stripLeft = strip.getBoundingClientRect().left;
  const positions = pills.map((pill) => {
    const rect = pill.getBoundingClientRect();
    return { left: rect.left - stripLeft, width: rect.width };
  });

  // Last pill that fits entirely within the natural (unpadded) width --
  // fall back to the very first pill if even that one alone overflows
  // (an extreme, unlikely case for 4 short pills on any real device).
  let target = positions[0];
  for (const pos of positions) {
    if (pos.left + pos.width <= available) target = pos;
    else break;
  }

  const revealWidth = target.left + target.width / 2;
  const extraPadding = Math.max(0, available - revealWidth);
  strip.style.paddingRight = `${extraPadding}px`;
}
window.addEventListener("resize", adjustStatsStripPeek);

// ---------- filtering ----------
// Everyone's search covers every public detail of a home, not just the
// address (Aaron 2026-11-21: "Buyers should be able to search anything in the
// public cells"): the same fields the card and listing page show, written the
// way they read there ("3 bed", "$795 a month"), plus the card banners.
const PUBLIC_SEARCH_CACHE = new WeakMap();
function publicSearchText(listing) {
  let t = PUBLIC_SEARCH_CACHE.get(listing);
  if (t === undefined) {
    const parts = [
      listing.address, listing.area, listing.status,
      listing.down && `${listing.down} down`, listing.monthly && `${listing.monthly} a month`,
      listing.beds && `${listing.beds} bed`, listing.baths && `${listing.baths} bath`,
      listing.sqft && `${listing.sqft} sq ft`,
      listing.onMarketDate, listing.lastUpdate, listing.banner,
      listing.featured && listing.status === "Available" ? "featured" : "",
      listing.priceReducedOn ? "price reduced" : "",
    ];
    t = parts.filter(Boolean).join(" | ").toLowerCase();
    PUBLIC_SEARCH_CACHE.set(listing, t);
  }
  return t;
}
function matchesFilters(listing) {
  if (filterState.status !== "Any" && listing.status !== filterState.status) return false;
  const down = parseMoney(listing.down);
  const monthly = parseMoney(listing.monthly);
  if (filterState.down && down !== null && down > filterState.down) return false;
  if (filterState.monthly && monthly !== null && monthly > filterState.monthly) return false;
  if (filterState.beds && (parseInt(listing.beds, 10) || 0) < filterState.beds) return false;
  if (filterState.area.length > 0 && !filterState.area.includes(listing.area)) return false;
  const q = document.getElementById("search-box").value.trim().toLowerCase();
  // Signed in as admin, the search also looks through every Sheet cell of the
  // row (2026-11-21, see refreshAdminSearchIndex).
  if (q && !publicSearchText(listing).includes(q) && !(ADMIN_SEARCH_INDEX && (ADMIN_SEARCH_INDEX[listing.id] || "").includes(q))) return false;
  return true;
}

function parseMoney(str) {
  if (!str) return null;
  const n = parseFloat(str.replace(/[^0-9.]/g, ""));
  return isNaN(n) ? null : n;
}

// Sheet dates are stored as bare "M/D" with no year (confirmed against real
// data). Assumed to mean the current year -- these are live/recently-touched
// listings, not multi-year archival records, so year ambiguity in practice
// isn't a real concern. Returns null (sorts last) if unparseable.
function parseListingDate(str) {
  if (!str) return null;
  const m = str.trim().match(/^(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?$/);
  if (!m) return null;
  const [, month, day, year] = m;
  const y = year ? (year.length === 2 ? 2000 + parseInt(year, 10) : parseInt(year, 10)) : new Date().getFullYear();
  const d = new Date(y, parseInt(month, 10) - 1, parseInt(day, 10));
  return isNaN(d.getTime()) ? null : d;
}

function sortListings(listings) {
  const sorted = [...listings];
  if (filterState.sort === "monthly-asc") {
    sorted.sort((a, b) => (parseMoney(a.monthly) ?? Infinity) - (parseMoney(b.monthly) ?? Infinity));
  } else if (filterState.sort === "down-asc") {
    sorted.sort((a, b) => (parseMoney(a.down) ?? Infinity) - (parseMoney(b.down) ?? Infinity));
  } else if (filterState.sort === "popular") {
    // Most favorites first (FAVORITE_COUNTS -- public, count-only, see its
    // own comment). A listing with no favorites at all is simply absent
    // from FAVORITE_COUNTS, not an explicit 0 -- `|| 0` covers that. Ties
    // (including the common "0 vs 0" case) fall back to the same
    // recency ordering as the default sort, so the whole list still reads
    // sensibly below whatever few listings actually have real favorites.
    sorted.sort((a, b) => {
      const diff = (FAVORITE_COUNTS[b.address] || 0) - (FAVORITE_COUNTS[a.address] || 0);
      if (diff !== 0) return diff;
      const da = parseListingDate(a.lastUpdate);
      const db = parseListingDate(b.lastUpdate);
      if (da && db) return db - da;
      if (da) return -1;
      if (db) return 1;
      return 0;
    });
  } else {
    // Default: most recently updated first. Listings with an unparseable
    // date sort to the end rather than silently to the top/bottom at random.
    sorted.sort((a, b) => {
      const da = parseListingDate(a.lastUpdate);
      const db = parseListingDate(b.lastUpdate);
      if (da && db) return db - da;
      if (da) return -1;
      if (db) return 1;
      return 0;
    });
  }
  return sorted;
}

// ---------- card grid ----------
// Pulled out as its own function 2026-08-29 so both the Homes grid and the
// new Favorites grid render cards identically -- one implementation, not
// two copies that could drift apart.
function buildListingCard(listing) {
  const card = document.createElement("div");
  card.className = "card";
  card.addEventListener("click", () => showDetail(listing.id));

  // Photo-only positioning context, added 2026-08-29 -- real reported bug:
  // the heart/badges below were absolutely positioned relative to .card as
  // a whole, which happened to look right for the heart (the photo sits
  // first, at the card's own top edge) but put the appointments badge at
  // the bottom of the WHOLE card (including the price/beds text below the
  // photo), not the bottom of the photo itself, per Aaron's explicit ask.
  // Wrapping just the image gives these an anchor scoped to the photo only
  // -- same pattern already used for the detail view's .detail-photo-wrap.
  const photoWrap = document.createElement("div");
  photoWrap.className = "card-photo-wrap";
  card.appendChild(photoWrap);

  const img = document.createElement("img");
  guardPhoto(img);
  loadPhotoWhenVisible(img, streetViewUrl(listing.address, 400, 300));
  img.alt = listing.address;
  photoWrap.appendChild(img);
  decorateListingCard(card, photoWrap, listing);

  // Heart/favorite toggle, added 2026-08-29. stopPropagation so tapping the
  // heart doesn't also trigger the card's own click-to-detail handler above.
  // data-listing-id + syncFavoriteHearts (below) fixed a real reported bug:
  // the Properties grid and Favorites grid each build their OWN independent
  // card for the same listing, so toggling a heart on one never touched the
  // other's separate DOM element -- unfavoriting from the Favorites tab
  // correctly removed the card there, but the same listing's heart on the
  // main Properties page stayed stuck red. Fixed by tagging every heart
  // button with the listing id it belongs to and, on any toggle, updating
  // every element sharing that id across the whole page in one pass.
  const heartBtn = document.createElement("button");
  heartBtn.type = "button";
  heartBtn.className = "card-heart" + (isFavorited(listing.id) ? " favorited" : "");
  heartBtn.dataset.listingId = listing.id;
  heartBtn.setAttribute("aria-label", "Save to favorites");
  heartBtn.innerHTML = ICON_HEART;
  heartBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    toggleFavorite(listing.id);
    syncFavoriteHearts(listing.id);
    // A class sync alone won't remove a now-unfavorited card from the
    // Favorites grid (that grid needs the DOM node actually gone, not just
    // unstyled) -- only rebuild it when it's the visible tab and this
    // listing just dropped out of favorites.
    const favTab = document.getElementById("tab-favorites");
    if (favTab && !favTab.classList.contains("hidden") && !isFavorited(listing.id)) {
      renderFavoritesGrid();
    }
  });
  photoWrap.appendChild(heartBtn);

  // Admin-only badges. Rearranged twice now: first (2026-08-29) to favorites
  // under the heart + appointments at the card's own bottom-right; then
  // (same day, real reported bug) moved into photoWrap above so BOTH anchor
  // to the bottom-right of the PHOTO specifically, not the whole card, and
  // restacked so appointments (blue) sits directly below favorites (red) --
  // see .admin-favorite-badge/.admin-appointment-badge in style.css for the
  // actual bottom offsets. Read from ADMIN_APPOINTMENTS_BY_ADDRESS /
  // ADMIN_FAVORITES_BY_ADDRESS (the bulk, all-visitors views, both
  // refreshed together via refreshAdminActivity()) -- completely separate
  // from MY_APPOINTMENTS below, which is this visitor's own and is all a
  // regular (non-admin) visitor ever sees on a card. getStoredAdminToken()
  // returning falsy for anyone who isn't Aaron, signed in, is what keeps
  // these invisible to everyone else -- the data itself is also never even
  // fetched unless a verified admin token exists (see refreshAdminActivity),
  // so there's nothing to leak either way. Each badge only renders at all
  // when its own count is actually > 0.
  if (getStoredAdminToken()) {
    const adminFavs = ADMIN_FAVORITES_BY_ADDRESS[listing.address] || [];
    if (adminFavs.length > 0) {
      const favBadge = document.createElement("span");
      favBadge.className = "admin-favorite-badge";
      favBadge.textContent = String(adminFavs.length);
      favBadge.title = `Favorited by ${adminFavs.length} visitor${adminFavs.length === 1 ? "" : "s"} (admin only)`;
      photoWrap.appendChild(favBadge);
    }
    const adminAppts = ADMIN_APPOINTMENTS_BY_ADDRESS[listing.address] || [];
    if (adminAppts.length > 0) {
      const badge = document.createElement("span");
      badge.className = "admin-appointment-badge";
      badge.textContent = String(adminAppts.length);
      badge.title = `${adminAppts.length} scheduled appointment${adminAppts.length === 1 ? "" : "s"} (admin only)`;
      photoWrap.appendChild(badge);
    }
  }

  const body = document.createElement("div");
  body.className = "card-body";
  // Card status line shows the LATEST UPDATE date, not first-available --
  // per Aaron's explicit correction (default sort is also by this same
  // field, so the visible date and the sort order agree with each other).
  // Livability stays on the card only -- deliberately dropped from the
  // detail view per Aaron's 2026-08-21 request.
  // Livability display, per Aaron's explicit 2026-08-21 call: a 0 (or
  // missing) rating shows NOTHING -- no "(0)", not even empty "()" --
  // only a real 1-5 rating gets shown as "(N)". This is a deliberate
  // product decision for the new site, distinct from what the live Glide
  // app happens to render for the same data.
  const livabilitySuffix = listing.livability ? ` (${listing.livability})` : "";
  body.innerHTML = `
    <div class="card-status ${statusClass(listing.status)}">${listing.status.toUpperCase()} - ${escapeHtml(listing.lastUpdate)}${escapeHtml(livabilitySuffix)}</div>
    <div class="card-address">${escapeHtml(listing.address)}</div>
    <div class="card-meta">${escapeHtml(listing.beds || "?")} bed / ${escapeHtml(listing.baths || "?")} bath</div>
    <div class="card-money">${escapeHtml(listing.down)} down</div>
    <div class="card-money">${escapeHtml(listing.monthly)} a month</div>
  `;
  card.appendChild(body);

  // Embedded appointment banner(s), redesigned 2026-08-29 from a separate
  // list at the bottom of Get Started into part of the shared card itself,
  // per Aaron's direct request -- surfaces automatically on whichever
  // grid(s) this listing's card appears in (Homes, Favorites, and the
  // "Your Appointments" section at the top of Get Started), since they
  // all render through this same function. Only ever this visitor's OWN
  // appointment(s) (matched by their own gate email) -- never another
  // visitor's, which is exactly why this reads MY_APPOINTMENTS (this
  // browser's own fetch), not the admin-only bulk map above.
  for (const appt of appointmentsForAddress(listing.address)) {
    card.appendChild(buildAppointmentBanner(appt, localStorage.getItem(GATE_PHONE_STORAGE_KEY), localStorage.getItem(GATE_EMAIL_STORAGE_KEY)));
  }

  return card;
}

// Card extras (2026-11-21), on every card in every list: the Featured border
// and pill (Aaron: "Put the border and pill on the property in the full list
// as well"), Aaron's own Card Banner, then "Reduced! - [m/d/yyyy]" for 14 days
// after a drop ("Both, yours first"; ribbons along the photo's bottom).
const PRICE_REDUCED_DAYS = 14;
function priceReducedLabel(listing) {
  const on = listing.priceReducedOn;
  if (!on || !/^\d{4}-\d{2}-\d{2}$/.test(on)) return "";
  const [y, m, d] = on.split("-").map(Number);
  const ageDays = (Date.now() - new Date(y, m - 1, d).getTime()) / 864e5;
  if (ageDays < 0 || ageDays >= PRICE_REDUCED_DAYS) return "";
  // Aaron 2027-01-02: 'The price reduced banner should just say "Reduced! - {date}". Include the year.' (was "Price reduced 1/2").
  return `Reduced! - ${m}/${d}/${y}`;
}
// The same banners on the property page, along the bottom of the photo (Aaron 2026-12-01).
function detailRibbonsHtml(listing) {
  try {
    const r = [];
    if (listing.banner) r.push(["card-ribbon-custom", listing.banner]);
    const reduced = priceReducedLabel(listing);
    if (reduced) r.push(["card-ribbon-reduced", reduced]);
    return r.length ? `<div class="card-ribbons detail-ribbons">${r.map(([c, t]) => `<div class="card-ribbon ${c}">${escapeHtml(t)}</div>`).join("")}</div>` : "";
  } catch (e) { return ""; } // decoration only; never stop the page from showing
}
function decorateListingCard(card, photoWrap, listing) {
  try {
    if (listing.featured && listing.status === "Available") {
      card.classList.add("card-featured");
      const tag = document.createElement("span");
      tag.className = "featured-badge";
      tag.textContent = "Featured";
      photoWrap.appendChild(tag);
    }
    const ribbons = [];
    if (listing.banner) ribbons.push(["card-ribbon-custom", listing.banner]);
    const reduced = priceReducedLabel(listing);
    if (reduced) ribbons.push(["card-ribbon-reduced", reduced]);
    if (ribbons.length) {
      const box = document.createElement("div");
      box.className = "card-ribbons";
      for (const [cls, text] of ribbons) {
        const r = document.createElement("div");
        r.className = `card-ribbon ${cls}`;
        r.textContent = text;
        box.appendChild(r);
      }
      photoWrap.appendChild(box);
    }
  } catch (e) {
    // decoration only; never stop a card from showing
  }
}

// Scroll hint for the Featured Deals row (Aaron 2026-11-21: "It's not obvious
// that the featured deals can be scrolled"; arrows + a count, peek may come
// later). Arrows and "1–2 of 5" show only when the row is wider than the
// screen; each arrow tap moves one card.
function sliderGap(row) { return parseFloat(getComputedStyle(row).columnGap) || 0; }
function featuredCardStep(row) {
  const card = row.querySelector(".card");
  return card ? card.getBoundingClientRect().width + sliderGap(row) : row.clientWidth;
}
// Half a card showing on each side (Aaron 2026-12-14: "Three cards plus a half
// on either side for the homepage and one card plus a half on either side for
// the similar"). The CSS snaps each card half a card in from the left edge;
// this starts the row on that position too (the second card), so the first
// card shows as the left half. Only when there are enough cards to fill the
// right side as well; otherwise the row starts at the beginning.
//
// Circular since 2026-12-14 (Aaron: "I would like it to be circular ... you can
// keep scrolling in one direction and just goes back to the beginning of the
// list again. I don't want it to come to an end on either side"). When there
// are enough cards to loop, makeCards() builds two more full sets (fresh cards,
// so taps and hearts work on every copy): one before and one after the real
// set. The row starts in the middle set with card 1 as the first whole card
// (the last card peeks as the left half); whenever scrolling stops in the first
// or last set, wrapSliderLoop() jumps back by exactly one set's width, which
// looks the same, so there is never an end. Each card carries data-loop-idx
// (its place in the list) for the "1–3 of 10" count.
function peekSliderStart(row, makeCards) {
  const card = row && row.querySelector(".card");
  if (!card) return;
  const cards = [...row.querySelectorAll(".card")];
  cards.forEach((c, i) => { c.dataset.loopIdx = String(i); });
  const w = card.getBoundingClientRect().width, total = cards.length;
  const full = Math.round((row.clientWidth - w) / featuredCardStep(row)); // whole cards between the two halves
  delete row.dataset.loop;
  if (total < full + 2) { row.scrollLeft = 0; return; }
  if (typeof makeCards === "function") {
    const tag = (list) => { list.forEach((c, i) => { c.dataset.loopIdx = String(i); c.dataset.loopCopy = "1"; }); return list; };
    row.prepend(...tag(makeCards()));
    row.append(...tag(makeCards()));
    row.dataset.loop = String(total);
    row.scrollLeft = (total - 1) * featuredCardStep(row) + w / 2; // card 1 first whole card; the last card is the left half
  } else {
    row.scrollLeft = w / 2;
  }
}
function wrapSliderLoop(row) {
  const total = Number(row.dataset.loop);
  if (!total) return;
  const step = featuredCardStep(row), half = (step - sliderGap(row)) / 2, set = total * step;
  let x = row.scrollLeft;
  if (x < set * 0.5) x += set;
  else if (x > set * 1.5) x -= set;
  else return;
  row.scrollLeft = Math.round((x - half) / step) * step + half; // land on a card's half-card spot
}
// A row can be redrawn several times before the next frame (the homes list
// renders more than once on load). Only the newest draw may set up the loop,
// or each would add its own copies.
function afterSliderRender(row, fn) {
  const id = (row._renderId = (row._renderId || 0) + 1);
  requestAnimationFrame(() => { if (row._renderId === id) fn(); });
}
// Arrows and "1–2 of 5" for any slider section (Featured Deals, Similar Homes).
function updateSliderArrows(section) {
  const row = section && section.querySelector(".featured-row");
  if (!row) return;
  const prev = section.querySelector(".featured-prev"), next = section.querySelector(".featured-next"), count = section.querySelector(".featured-count");
  const looping = Number(row.dataset.loop) > 0;
  const total = looping ? Number(row.dataset.loop) : row.querySelectorAll(".card").length;
  const overflow = row.scrollWidth > row.clientWidth + 2;
  // The blurred edges (CSS .featured-wrap::before/::after) show only when there is more to scroll to (2027-01-02).
  const wrap = row.parentElement; if (wrap && wrap.classList.contains("has-overflow") !== overflow) wrap.classList.toggle("has-overflow", overflow);
  if (!overflow) { prev.classList.add("hidden"); next.classList.add("hidden"); count.textContent = ""; return; }
  // Count only the cards fully in view, so a half card at either edge isn't counted.
  const rr = row.getBoundingClientRect(), cards = [...row.querySelectorAll(".card")];
  const whole = cards.map((c, i) => { const r = c.getBoundingClientRect(); return r.left >= rr.left - 2 && r.right <= rr.right + 2 ? (c.dataset.loopIdx ? Number(c.dataset.loopIdx) : i) + 1 : 0; }).filter(Boolean);
  const first = whole.length ? whole[0] : 1, last = whole.length ? whole[whole.length - 1] : 1;
  // Across the loop's join the numbers wrap (9, 10, 1): list them instead of a range.
  count.textContent = last < first ? `${whole.join(", ")} of ${total}` : `${first}${last > first ? `–${last}` : ""} of ${total}`;
  prev.classList.toggle("hidden", !looping && row.scrollLeft <= 2);
  next.classList.toggle("hidden", !looping && row.scrollLeft + row.clientWidth >= row.scrollWidth - 2);
}
function initSliderArrows(section) {
  const row = section && section.querySelector(".featured-row");
  if (!row || section.dataset.arrowsReady) return;
  section.dataset.arrowsReady = "1";
  section.querySelector(".featured-prev").addEventListener("click", () => row.scrollBy({ left: -featuredCardStep(row), behavior: "smooth" }));
  section.querySelector(".featured-next").addEventListener("click", () => row.scrollBy({ left: featuredCardStep(row), behavior: "smooth" }));
  row.addEventListener("scroll", () => {
    requestAnimationFrame(() => updateSliderArrows(section));
    clearTimeout(row._loopTimer); // wrap only once scrolling has stopped, so a swipe is never cut short
    row._loopTimer = setTimeout(() => wrapSliderLoop(row), 150);
  }, { passive: true });
  window.addEventListener("resize", () => updateSliderArrows(section));
}
function updateFeaturedArrows() { updateSliderArrows(document.getElementById("featured-deals")); }
function initFeaturedArrows() { initSliderArrows(document.getElementById("featured-deals")); }

// Featured Deals strip (2026-11-20). Every featured home that's Available,
// whatever the visitor's filters say. Its own try/catch: a problem here must
// never stop the regular homes from showing (RULE-000072). The homes also stay
// in the regular grid, so search and filters still find them.
function renderFeaturedDeals() {
  const section = document.getElementById("featured-deals");
  const row = document.getElementById("featured-row");
  if (!section || !row || !isSignedIn()) return;
  try {
    const featured = (ALL_LISTINGS || []).filter((l) => l.featured && l.status === "Available");
    row.innerHTML = "";
    delete row.dataset.loop;
    const makeCards = () => featured.map((listing) => buildListingCard(listing)); // pill and border come from decorateListingCard
    row.append(...makeCards());
    section.classList.toggle("hidden", featured.length === 0);
    initFeaturedArrows();
    afterSliderRender(row, () => { peekSliderStart(row, makeCards); updateFeaturedArrows(); });
  } catch (e) {
    section.classList.add("hidden");
  }
}

function renderCardGrid() {
  if (!isSignedIn()) return;
  renderFeaturedDeals();
  const grid = document.getElementById("card-grid");
  const empty = document.getElementById("empty-state");
  const filtered = sortListings(ALL_LISTINGS.filter(matchesFilters));
  grid.innerHTML = "";
  empty.classList.toggle("hidden", filtered.length > 0);
  for (const listing of filtered) grid.appendChild(buildListingCard(listing));
}

// ---------- Favorites (2026-08-29) ----------
// Local-to-this-device only (localStorage), same simplicity level as the
// gate itself -- not synced to the Sheet. A JSON array of listing ids.
const FAVORITES_STORAGE_KEY = "iah_favorites";
const ICON_HEART = '<svg viewBox="0 0 24 24" width="18" height="18" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.6l-1-1a5.5 5.5 0 0 0-7.8 7.8l1 1L12 21l7.8-7.6 1-1a5.5 5.5 0 0 0 0-7.8z"/></svg>';

function getFavorites() {
  try {
    return JSON.parse(localStorage.getItem(FAVORITES_STORAGE_KEY) || "[]");
  } catch (e) {
    return [];
  }
}
function isFavorited(id) {
  return getFavorites().includes(id);
}
function toggleFavorite(id) {
  if (VIEW_AS) { viewAsBlocked(); return; } // viewing as a buyer: hearts can't change
  const favs = getFavorites();
  const i = favs.indexOf(id);
  if (i === -1) favs.push(id); else favs.splice(i, 1);
  localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(favs));
  // Since 2026-11-20 the Sheet holds the main list (Aaron can add favorites
  // for a buyer from the admin Buyer page), so only this tap is sent, not
  // the whole device list. Queued until a sync succeeds (also covers taps
  // made before signing in).
  const listing = ALL_LISTINGS.find((l) => l.id === id);
  if (listing) {
    const pending = getFavoritePending();
    pending.push({ address: listing.address, action: i === -1 ? "add" : "remove" });
    localStorage.setItem(FAVORITES_PENDING_KEY, JSON.stringify(pending));
  }
  // Sync to the Sheet, added 2026-08-29 per Aaron's direct request (admin
  // visibility into who's favorited a property, with contact info) --
  // immediate, not debounced like the filter/search sync, since toggling a
  // heart is one deliberate action, not rapid-fire typing. Rides along in
  // the SAME /sync-visitor endpoint/payload as filters now (see
  // currentFilterSyncPayload) rather than a separate mechanism -- silently
  // a no-op if this browser never passed the gate, same as the filter sync.
  if (typeof syncVisitorNow === "function") syncVisitorNow();
}
const FAVORITES_PENDING_KEY = "iah_favorites_pending";
const FAVORITES_MIGRATED_KEY = "iah_favorites_sheet_first"; // set once this device's old list has been merged into the Sheet
function getFavoritePending() {
  try { return JSON.parse(localStorage.getItem(FAVORITES_PENDING_KEY) || "[]"); } catch (e) { return []; }
}
// The Sheet's saved list (addresses) came back from /sync-visitor: adopt it,
// replay any taps still waiting, and refresh every heart that changed.
function adoptServerFavorites(addresses) {
  const byAddress = new Map(ALL_LISTINGS.map((l) => [l.address, l.id]));
  const ids = [];
  for (const a of addresses) { const id = byAddress.get(a); if (id && !ids.includes(id)) ids.push(id); }
  for (const c of getFavoritePending()) {
    const id = byAddress.get(c.address);
    if (!id) continue;
    const k = ids.indexOf(id);
    if (c.action === "remove") { if (k !== -1) ids.splice(k, 1); } else if (k === -1) ids.push(id);
  }
  const before = getFavorites();
  localStorage.setItem(FAVORITES_STORAGE_KEY, JSON.stringify(ids));
  const changed = [...new Set([...before, ...ids])].filter((id) => before.includes(id) !== ids.includes(id));
  if (!changed.length) return;
  changed.forEach((id) => syncFavoriteHearts(id));
  const favTab = document.getElementById("tab-favorites");
  if (favTab && !favTab.classList.contains("hidden")) renderFavoritesGrid();
}

// Converts this device's favorited listing IDs into real addresses for the
// Sheet sync -- IDs are a client-side slug (see slugify()), meaningless to
// Aaron/Nathan reading the Sheet directly; the address is what the
// appointments feature already stores there too, kept consistent.
function getFavoriteAddresses() {
  return getFavorites()
    .map((id) => ALL_LISTINGS.find((l) => l.id === id))
    .filter(Boolean)
    .map((l) => l.address);
}

// "Houses they've viewed," added 2026-09-11 per Aaron's direct request --
// same shape as favorites (local device list of IDs, synced to the Sheet
// as addresses), but tracks every property detail opened, not just
// hearted ones. See showDetail()'s own call site for where this gets
// recorded.
const VIEWED_STORAGE_KEY = "iah_viewed";
function getViewed() {
  try {
    return JSON.parse(localStorage.getItem(VIEWED_STORAGE_KEY) || "[]");
  } catch (e) {
    return [];
  }
}
function recordViewed(id) {
  const viewed = getViewed();
  if (viewed.includes(id)) return; // already recorded -- opening it again isn't a new signal
  viewed.push(id);
  localStorage.setItem(VIEWED_STORAGE_KEY, JSON.stringify(viewed));
  // Immediate, not debounced -- same reasoning as toggleFavorite: opening a
  // listing is one deliberate action, not rapid-fire typing. Silently a
  // no-op if this browser never passed the gate.
  if (typeof syncVisitorNow === "function") syncVisitorNow();
}
function getViewedAddresses() {
  return getViewed()
    .map((id) => ALL_LISTINGS.find((l) => l.id === id))
    .filter(Boolean)
    .map((l) => l.address);
}
// Added 2026-08-29 alongside the stale-heart bug fix -- a listing can have
// up to three separate heart-button DOM elements alive at once (its
// Properties-grid card, its Favorites-grid card if favorited, and the
// detail view if open on that listing). Call this after every
// toggleFavorite() so all of them agree with the new state in one pass,
// via the data-listing-id attribute every heart button now carries.
function syncFavoriteHearts(id) {
  const favored = isFavorited(id);
  document.querySelectorAll(`[data-listing-id="${id}"]`).forEach((el) => {
    el.classList.toggle("favorited", favored);
  });
}
function renderFavoritesGrid() {
  if (!isSignedIn()) return;
  const grid = document.getElementById("favorites-grid");
  const empty = document.getElementById("favorites-empty-state");
  const favIds = getFavorites();
  const favListings = ALL_LISTINGS.filter((l) => favIds.includes(l.id));
  grid.innerHTML = "";
  empty.classList.toggle("hidden", favListings.length > 0);
  for (const listing of favListings) grid.appendChild(buildListingCard(listing));
}

// Street photos never go blank (2026-11-21, Aaron: "Some properties'
// thumbnails go blank on their info pages"). Found: Google rejects the whole
// request when an address has a "|" (1237 E Johns Ave | Decatur), so photo
// lookups use a cleaned copy of the address. Any photo that still fails gets
// one retry, then a "No street photo" picture instead of an empty box.
const NO_PHOTO_IMG = "data:image/svg+xml;charset=utf-8," + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 300"><rect width="400" height="300" fill="#e5e7eb"/><path d="M200 92l-62 52v64h44v-38h36v38h44v-64z" fill="#9ca3af"/><text x="200" y="250" font-family="Arial, sans-serif" font-size="20" fill="#6b7280" text-anchor="middle">No street photo</text></svg>');
function photoAddress(address) {
  return String(address || "").replace(/[|\r\n\t]+/g, ", ").replace(/\s*,\s*(,\s*)+/g, ", ").replace(/\s+/g, " ").trim();
}
function guardPhoto(img) {
  if (!img || img.dataset.photoGuard) return img;
  img.dataset.photoGuard = "1";
  img.addEventListener("error", () => {
    if (img.dataset.fallbackSrc && img.src !== img.dataset.fallbackSrc) { img.src = img.dataset.fallbackSrc; return; }
    if (!img.dataset.retried && img.src.startsWith("https://")) {
      img.dataset.retried = "1";
      const again = img.src;
      setTimeout(() => { img.src = again + (again.includes("?") ? "&" : "?") + "r=1"; }, 1500);
      return;
    }
    if (img.src !== NO_PHOTO_IMG) img.src = NO_PHOTO_IMG;
  });
  return img;
}
// Every billed Street View picture on a card (list, Featured Deals, Similar
// Homes) is requested only when its card nears the screen (2026-12-23, to cut
// the Google Maps bill). The browser's own loading="lazy" is not enough:
// inside the sideways sliders it fetches whole rows early. Nothing is stored.
const PHOTO_OBSERVER = typeof IntersectionObserver === "function"
  ? new IntersectionObserver((entries) => {
      for (const e of entries) {
        if (!e.isIntersecting) continue;
        PHOTO_OBSERVER.unobserve(e.target);
        e.target.src = e.target.dataset.pendingSrc;
        delete e.target.dataset.pendingSrc;
      }
    }, { rootMargin: "200px" })
  : null;
function loadPhotoWhenVisible(img, url) {
  if (!PHOTO_OBSERVER) { img.src = url; return; }
  img.dataset.pendingSrc = url;
  PHOTO_OBSERVER.observe(img);
}

// The house list, Featured Deals and Favorites are drawn only for a signed-in
// visitor (or admin); the sign-in screen used to sit on top of a fully drawn
// grid whose pictures were already fetched. Signing in reloads the page.
function isSignedIn() {
  return !!(getSessionToken() || getStoredAdminToken());
}

function streetViewUrl(address, w, h) {
  if (!GOOGLE_MAPS_API_KEY) return NO_PHOTO_IMG;
  address = photoAddress(address);
  // fov (field of view, degrees) defaults to 90 if unset -- a fairly wide,
  // zoomed-out shot. Tightened 90 -> 60 -> 50 (2026-08-22, second request)
  // to better showcase the house itself.
  return `https://maps.googleapis.com/maps/api/streetview?size=${w}x${h}&fov=50&location=${encodeURIComponent(address)}&key=${GOOGLE_MAPS_API_KEY}`;
}

function escapeHtml(s) {
  return String(s ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;",
  }[c]));
}

// Detail-view field row -- skips rendering entirely when the value is blank
// (e.g. a listing missing Sq Ft), per Aaron's explicit 2026-08-22 request,
// rather than showing a row with an empty value.
function detailField(label, value) {
  if (!value || !String(value).trim()) return "";
  return `<div class="detail-field"><span>${escapeHtml(label)}</span><span class="value">${escapeHtml(value)}</span></div>`;
}

// ---------- SMS deep links ----------
// Real cross-platform wrinkle, confirmed in the approved plan: iOS wants
// `sms:<number>&body=<text>`, Android traditionally wants
// `sms:<number>?body=<text>`. Detected via UA, not assumed universal.
function isiOS() {
  return /iPad|iPhone|iPod/.test(navigator.userAgent);
}
function smsLink(number, body) {
  const sep = isiOS() ? "&" : "?";
  const dest = number || "";
  return `sms:${dest}${sep}body=${encodeURIComponent(body)}`;
}

function inquireLink(listing) {
  const body = `Hi. Please get back to me about the Available property at \n${listing.address}.\nThanks`;
  return smsLink(AARON_PHONE, body);
}
function photoNotWorkingLink(listing) {
  const body = `Hi. The photos don't seem to be working for this property at ${listing.address}. Please update, or send me a link when you can. Thanks.`;
  return smsLink(AARON_PHONE, body);
}
function buildShareText(listing) {
  return (
    `${listing.status}: ${listing.address}\n` +
    `${listing.beds} bed / ${listing.baths} bath.\n` +
    `For sale as is. ${listing.down} down, ${listing.monthly} a month.\n` +
    `Owner financed, no credit check.\n` +
    `${listing.picsLink}\n\n` +
    `https://InstantApprovalHomes.com\n\n` +
    `Contact Aaron \n${AARON_PHONE.replace(/(\d{3})(\d{3})(\d{4})/, "$1-$2-$3")}`
  );
}

// Real fix, 2026-09-17, per Aaron's direct request: the Share button used
// to be a plain `<a href="sms:&body=...">`, which jumped straight into the
// Messages app as the ONLY option every time. Now it opens the real OS
// share sheet (navigator.share) -- Messages is just one of several apps
// the visitor sees there, same as sharing from any other app, and most
// platforms' own share sheets already include a "Copy" entry alongside the
// app list. For a browser without share-sheet support (some desktop
// browsers) falls back to copying the exact same text straight to the
// clipboard, with the same "✓ ... copied!" confirmation pattern already
// used by copyResultsLink().
async function shareListing(id) {
  const listing = ALL_LISTINGS.find((l) => l.id === id);
  if (!listing) return;
  const text = buildShareText(listing);
  const btn = document.getElementById("share-btn");

  if (navigator.share) {
    try {
      await navigator.share({ text });
      return; // real share sheet handled it -- Copy is already one of its own options
    } catch (err) {
      if (err && err.name === "AbortError") return; // visitor just closed the share sheet -- not an error
      // Any other failure (permission, unsupported content, etc.) -- fall
      // through to the clipboard fallback below rather than leave the
      // visitor with nothing.
    }
  }

  const done = () => {
    if (!btn) return;
    const original = btn.innerHTML;
    btn.textContent = "✓ Copied!";
    setTimeout(() => { btn.innerHTML = original; }, 2000);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(text).then(done).catch(() => window.prompt("Copy this text:", text));
  } else {
    window.prompt("Copy this text:", text);
  }
}

// ---------- detail view ----------
function showDetail(id) {
  const listing = ALL_LISTINGS.find((l) => l.id === id);
  if (!listing) return;

  // Fixed 2026-08-29, real reported bug: #view-detail lives INSIDE
  // #tab-properties's own section, not as a top-level element -- clicking
  // a card from any OTHER tab that reuses buildListingCard (Favorites)
  // correctly called this function and correctly unhid #view-detail, but
  // #tab-properties itself was still hidden by activateTab()'s own
  // tab-switching, so nothing ever became visible. Ensure the Properties
  // tab-panel is the active one first, whichever tab this was actually
  // called from. activateTab("properties") also calls backToList()
  // internally, but that's harmless here -- it runs and completes before
  // the view-list/view-detail toggle immediately below, so the final state
  // still ends up correct (detail shown, not the list).
  if (document.getElementById("tab-properties").classList.contains("hidden")) {
    activateTab("properties");
  }

  // Note: #map-accordion is a child of #view-list, so hiding view-list below
  // already visually hides the map too if it was open -- no separate step
  // needed (it was a sibling "page" before the 2026-08-22 accordion rework).
  document.getElementById("view-list").classList.add("hidden");
  const detail = document.getElementById("view-detail");
  detail.classList.remove("hidden");
  window.location.hash = `listing/${id}`;
  recordViewed(id); // "houses they've viewed," added 2026-09-11 -- see recordViewed()'s own comment

  const ICON_CHAT = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px;margin-right:4px"><path d="M21 11.5a8.4 8.4 0 0 1-8.9 8.4A9 9 0 0 1 4 18l-2 1 1-3.2A8.4 8.4 0 1 1 21 11.5z"/></svg>';
  const ICON_LINK = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px;margin-right:4px"><path d="M10 14a4 4 0 0 0 5.66 0l3-3a4 4 0 1 0-5.66-5.66l-1 1"/><path d="M14 10a4 4 0 0 0-5.66 0l-3 3a4 4 0 1 0 5.66 5.66l1-1"/></svg>';
  const ICON_CAMERA = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px;margin-right:4px"><path d="M4 8h3l2-2h6l2 2h3v11H4z"/><circle cx="12" cy="13" r="3.5"/></svg>';
  const ICON_DIRECTIONS = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px;margin-right:4px"><polygon points="12 2 19 21 12 17 5 21 12 2"/></svg>';
  const ICON_BACK = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="15 5 8 12 15 19"/></svg>';
  const ICON_KEY = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px;margin-right:4px"><circle cx="7.5" cy="15.5" r="4.5"/><path d="M10.7 12.3 21 2"/><path d="m16 7 3 3"/><path d="m19 4 2 2"/></svg>';
  const ICON_CALENDAR = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" style="vertical-align:-3px;margin-right:4px"><rect x="3" y="5" width="18" height="16" rx="2"/><line x1="16" y1="3" x2="16" y2="7"/><line x1="8" y1="3" x2="8" y2="7"/><line x1="3" y1="10" x2="21" y2="10"/></svg>';

  const availableOnly = listing.status === "Available";
  const inquireBtn = availableOnly
    ? `<a class="btn-primary btn-big" href="${inquireLink(listing)}">${ICON_CHAT}Inquire About This Home</a>` : "";
  // Fixed 2026-08-21: this used to be a <button onclick="window.location.href=...">,
  // inconsistent with Inquire/Share (both plain <a href>) -- Aaron flagged it as
  // "didn't work like the others did." Same <a> pattern now, all three.
  const photoBtn = availableOnly
    ? `<a class="btn-outline btn-full" href="${photoNotWorkingLink(listing)}">${ICON_CAMERA}Photo link not working?</a>` : "";
  // "Schedule a Viewing" (originally "Schedule to Inspect," reworded the
  // same day per Aaron's direct request) added 2026-08-29, Available-only
  // (same rule as Inquire/Photo-not-working) -- jumps to Get Started with
  // this property pre-selected. onclick calls goToGetStartedFor(id) rather
  // than a plain <a href="#tab-get-started">, since the property still
  // needs to be pre-selected in that form, not just the tab switched.
  // Changed from btn-outline to btn-primary (blue) the same day, per
  // Aaron's direct request to match Inquire's own color. btn-full DROPPED
  // the same day too -- moved into the same .action-row as Get Directions
  // (see below), so it needs to flex to share the row rather than force
  // its own full-width block, same as Inquire/Share above it.
  const scheduleBtn = availableOnly
    ? `<button type="button" class="btn-primary btn-big" onclick="goToGetStartedFor('${listing.id}')">${ICON_CALENDAR}Schedule a Viewing</button>` : "";
  // Livability deliberately NOT shown here -- per Aaron's 2026-08-21 request,
  // it stays on the card only, not on the detail/properties page.

  detail.innerHTML = `
    <div class="detail-photo-wrap">
      <img class="detail-photo" src="${streetViewUrl(listing.address, 400, 300)}" data-large-src="${escapeAttr(streetViewUrl(listing.address, 640, 400))}" alt="${escapeHtml(listing.address)}">
      <!-- Moved INSIDE .detail-photo-wrap 2026-08-29, real reported bug:
           this used to be a SIBLING of .detail-photo-wrap, so its
           "position: absolute; top: 0; left: 0" never actually anchored
           to the photo's own position: relative container -- it anchored
           to whatever ancestor further up the tree happened to have
           positioning context instead, landing it inside the fixed navy
           header bar rather than floating over the photo like it used to.
           Same container the heart button already correctly floats in. -->
      <button class="detail-back" onclick="backToList()">${ICON_BACK}</button>
      ${detailRibbonsHtml(listing)}
      <button type="button" class="detail-heart${isFavorited(listing.id) ? " favorited" : ""}" data-listing-id="${listing.id}" aria-label="Save to favorites" onclick="toggleFavorite('${listing.id}'); syncFavoriteHearts('${listing.id}')">${ICON_HEART}</button>
    </div>
    <div class="detail-body">
      <div class="detail-status">${escapeHtml(listing.status)}</div>
      <div class="detail-address">${escapeHtml(listing.address)}</div>
      <!-- Layout 2026-12-01 (Aaron): Inquire, Schedule and Reserve are full-width
           buttons of the same size, stacked; Share and Get Directions share one row. -->
      ${inquireBtn ? `<div class="action-row">${inquireBtn}</div>` : ""}
      ${scheduleBtn ? `<div class="action-row">${scheduleBtn}</div>` : ""}
      ${availableOnly ? `<div class="action-row hidden" id="reserve-row"><button type="button" class="btn-primary btn-big btn-reserve" onclick="openReserve('${listing.id}')">${ICON_KEY}Reserve This Home</button></div>` : ""}
      <div class="action-row">
        <button type="button" id="share-btn" class="btn-outline" onclick="shareListing('${listing.id}')">${ICON_LINK}Share</button>
        <a class="btn-outline" href="https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(listing.address)}" target="_blank" rel="noopener">${ICON_DIRECTIONS}Directions</a>
      </div>
      ${detailField("First Available", listing.onMarketDate)}
      ${listing.picsLink && listing.picsLink.trim()
        ? `<div class="detail-field"><span>Photo Link</span><span class="value"><a href="${escapeHtml(listing.picsLink)}" target="_blank" rel="noopener">${escapeHtml(listing.picsLink)}</a></span></div>`
        : ""}
      ${photoBtn}
      ${detailField("Down Payment", listing.down)}
      ${detailField("Monthly Payment", listing.monthly)}
      ${detailField("Beds", listing.beds)}
      ${detailField("Baths", listing.baths)}
      ${detailField("Sq Ft", listing.sqft)}
      ${detailField("Last Updated", listing.lastUpdate)}
      <div id="admin-info-section" class="admin-info-section hidden"></div>
      <section id="similar-homes" class="featured-deals similar-homes hidden" aria-label="Similar homes">
        <div class="featured-head"><h2 class="featured-title">Similar Homes</h2><span class="featured-count"></span></div>
        <div class="featured-wrap">
          <button type="button" class="featured-arrow featured-prev hidden" aria-label="Previous similar homes">‹</button>
          <div class="featured-row"></div>
          <button type="button" class="featured-arrow featured-next hidden" aria-label="More similar homes">›</button>
        </div>
      </section>
    </div>
  `;
  // The card-size photo first (usually already loaded, so it shows at once),
  // then the sharper one if it arrives; a failure keeps what's showing.
  const detailPhoto = guardPhoto(detail.querySelector(".detail-photo"));
  if (detailPhoto && detailPhoto.dataset.largeSrc) {
    const big = new Image();
    big.onload = () => { if (detailPhoto.isConnected) detailPhoto.src = big.src; };
    big.src = detailPhoto.dataset.largeSrc;
  }

  renderAdminSection(listing);
  if (availableOnly) showReserveButtonIfOpen();
  renderSimilarHomes(listing);
}

// Similar Homes slider on every property page (Aaron 2026-12-01): Available
// homes in the same area, down payment at most $500 more, monthly at most $100
// more, beds and baths the same or more. Nearest first. A home missing a number
// the rule needs is left out, never guessed. Decoration only: any problem just
// hides the slider (RULE-000072).
const SIMILAR_MAX = 12;
function similarHomes(listing) {
  const down = parseMoney(listing.down), monthly = parseMoney(listing.monthly);
  const beds = parseFloat(listing.beds), baths = parseFloat(listing.baths);
  if (!listing.area) return [];
  const dist = (l) => (listing.lat != null && l.lat != null ? (l.lat - listing.lat) ** 2 + ((l.lng - listing.lng) * Math.cos((listing.lat * Math.PI) / 180)) ** 2 : Infinity);
  return (ALL_LISTINGS || [])
    .filter((l) => {
      if (l.id === listing.id || l.status !== "Available" || l.area !== listing.area) return false;
      const d = parseMoney(l.down), m = parseMoney(l.monthly), b = parseFloat(l.beds), ba = parseFloat(l.baths);
      if (down !== null && (d === null || d > down + 500)) return false;
      if (monthly !== null && (m === null || m > monthly + 100)) return false;
      if (!isNaN(beds) && (isNaN(b) || b < beds)) return false;
      if (!isNaN(baths) && (isNaN(ba) || ba < baths)) return false;
      return true;
    })
    .sort((a, b) => dist(a) - dist(b))
    .slice(0, SIMILAR_MAX);
}
function renderSimilarHomes(listing) {
  const section = document.getElementById("similar-homes");
  if (!section) return;
  try {
    const row = section.querySelector(".featured-row"), list = similarHomes(listing);
    row.innerHTML = "";
    delete row.dataset.loop;
    const makeCards = () => list.map((l) => {
      const card = buildListingCard(l);
      card.addEventListener("click", () => window.scrollTo(0, 0)); // runs after showDetail opens that home
      return card;
    });
    row.append(...makeCards());
    section.classList.toggle("hidden", list.length === 0);
    initSliderArrows(section);
    afterSliderRender(row, () => { peekSliderStart(row, makeCards); updateSliderArrows(section); });
  } catch (e) {
    section.classList.add("hidden");
  }
}

// ---------- "Reserve this home" (2026-11-13) ----------
// Pays 50% of the down payment as a deposit, via a Square invoice the
// Worker makes (admin/reserve.js). The Worker decides everything: who may
// reserve (toured homes only), the amount (read fresh from the Sheet) and
// the terms text; this page only shows what it returns. Hidden from buyers
// until the Worker's RESERVE_PUBLIC is on; Aaron (admin) always sees it.
let reserveStatusPromise = null;
// Tells Aaron (Telegram, via the Worker) when the Reserve button fails on a
// buyer's screen, so a glitch never goes unnoticed (Aaron 2026-11-13). Once
// per kind of failure per visit, so one bad connection can't flood him.
const reserveErrorsSent = new Set();
function reportReserveError(stage, listingId, err) {
  if (reserveErrorsSent.has(stage)) return;
  reserveErrorsSent.add(stage);
  try {
    fetch(`${ADMIN_API_URL}/reserve-client-error`, { method: "POST", keepalive: true, headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ stage, listingId: listingId || location.hash || "", detail: `${(err && err.message) || err} | ${navigator.userAgent}`.slice(0, 400) }) }).catch(() => {});
  } catch (e) { /* nothing else to do */ }
}
// False alarms (2026-12-27): a buyer's iPhone dropped all 5 of the page's
// requests at once ("Load failed") while the server was fine. So the status
// check tries once more after 2 seconds, and nothing is reported when the
// buyer has left the page or the retry works. Real outages still alert.
let reservePageLeaving = false;
window.addEventListener("pagehide", () => { reservePageLeaving = true; });
window.addEventListener("pageshow", () => { reservePageLeaving = false; });
const reserveBuyerGone = () => reservePageLeaving || document.visibilityState === "hidden";
const fetchReserveStatus = () => fetch(`${ADMIN_API_URL}/reserve-status`).then((r) => r.json());
async function showReserveButtonIfOpen() {
  const row = document.getElementById("reserve-row");
  if (!row) return;
  try {
    if (!reserveStatusPromise) reserveStatusPromise = fetchReserveStatus().catch(async () => {
      await new Promise((ok) => setTimeout(ok, 2000));
      return fetchReserveStatus();
    });
    const status = await reserveStatusPromise;
    if (status.public || getStoredAdminToken()) row.classList.remove("hidden");
  } catch (e) {
    reserveStatusPromise = null;
    // Quiet if the buyer has left (Aaron 2026-12-27: "I don't need to be seeing error notifications if the buyers
    // experienced no error on their end"). Only this background check: "check" and "request" follow a buyer's tap,
    // so they always alert, even if the buyer then switches apps or locks the phone.
    if (!reserveBuyerGone()) reportReserveError("button-status", "", e); /* stays hidden */
  }
}

function reserveAuthHeaders() {
  const h = { "Content-Type": "application/json" };
  const admin = getStoredAdminToken();
  if (admin) h.Authorization = `Bearer ${admin}`;
  return h; // the session header is added by installSessionFetch
}

// ---------- After-showing page (2026-12-30) ----------
// The link in the after-showing text (#showing/<token>) opens that home's page with a card on top: a big green Reserve
// button and the 30-second feedback form, every answer one tap (Aaron 2026-12-30: "super simple to fill out in a couple
// clicks"). The questions come from the server (admin/showing-feedback.js), so they live in one place.
// "Was {down} down fair...?" -> "Was $3,000 down fair...?" with the home's own amount; without it, the plain question.
function showingAsk(q, listing) {
  const m = /\{(down|monthly)\}/.exec(q.askAmount || "");
  return m && listing && listing[m[1]] ? q.askAmount.replace(m[0], listing[m[1]]) : q.ask;
}
function showingListing(address) {
  const norm = (a) => String(a || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  const street = (a) => norm(String(a || "").split(",")[0]), zip = (a) => (String(a || "").match(/\b(\d{5})(?:-\d{4})?\s*$/) || [])[1] || "";
  const exact = ALL_LISTINGS.find((l) => norm(l.address) === norm(address));
  if (exact) return exact;
  const sameStreet = ALL_LISTINGS.filter((l) => street(l.address) === street(address));
  return sameStreet.find((l) => zip(l.address) && zip(l.address) === zip(address)) || (sameStreet.length === 1 ? sameStreet[0] : null);
}
async function openShowingFeedback(token) {
  let data;
  try { data = await (await fetch(`${ADMIN_API_URL}/showing-feedback?t=${encodeURIComponent(token)}`)).json(); }
  catch { data = { ok: false, message: "Couldn't reach the server. Please try again." }; }
  const norm = (a) => String(a || "").toLowerCase().replace(/[^a-z0-9]/g, "");
  // The home: the exact address, else the same street and ZIP, else the only home on that street (a preview with the
  // wrong state hid the Reserve button, 2026-12-30; a small mismatch must never hide it).
  const listing = data.ok ? showingListing(data.address) : null;
  if (listing) { showDetail(listing.id); history.replaceState(null, "", `#showing/${token}`); } // a reload keeps the form
  closeShowingFeedback();
  const overlay = document.createElement("div");
  overlay.id = "showing-overlay";
  overlay.className = "id-lightbox-overlay";
  overlay.addEventListener("click", (e) => { if (e.target === overlay) closeShowingFeedback(); });
  const box = document.createElement("div");
  box.className = "id-lightbox-content reserve-content showing-content";
  overlay.appendChild(box);
  document.body.appendChild(overlay);
  if (!data.ok) {
    box.innerHTML = `<h3 class="reserve-title">Your showing</h3><p class="reserve-message">${escapeHtml(data.message || "Something went wrong.")}</p><button type="button" class="btn-secondary" onclick="closeShowingFeedback()">Close</button>`;
    return;
  }
  const street = escapeHtml(String(data.address).split(",")[0]);
  const canReserve = listing && listing.status === "Available";
  const answers = Object.assign({}, data.answers || {});
  // Street View of the home at the top, to jog their memory (Aaron 2026-12-30: "does it load a street view image to jog their memory?").
  // Fits one phone screen with no scrolling, questions in bold (Aaron 2026-12-30: "make the questions written in bold font,
  // just make it easy to skim" and "make the photo a little smaller so that the questions fit in one phone screen").
  // A big X in the corner instead of a Close button, so it takes no height (Aaron 2026-12-30).
  box.innerHTML = `<button type="button" class="showing-x" aria-label="Close" onclick="closeShowingFeedback()">&times;</button><div class="showing-head"><img class="showing-photo" src="${streetViewUrl(data.address, 240, 180)}" onerror="this.onerror=null;this.src=NO_PHOTO_IMG" alt="${escapeHtml(data.address)}">
    <div><h3 class="reserve-title showing-title">${data.firstName ? `Thanks for coming, ${escapeHtml(data.firstName)}!` : "Thanks for coming!"}</h3>
    <p class="showing-lead">${canReserve ? `Felt like home? Reserve ${street} before someone else does.` : `${street} is no longer available, but your feedback helps us find you the right one.`}</p></div></div>
    ${canReserve ? `<button type="button" class="btn-primary btn-reserve showing-reserve-btn">Reserve This Home</button>` : ""}
    <h4 class="showing-sub">Not the one? Help us help you with 30 seconds of feedback</h4>
    <div class="showing-questions">${data.questions.map((q) => `<div class="showing-q" data-q="${q.id}"><div class="showing-ask">${escapeHtml(showingAsk(q, listing))}</div><div class="showing-choices">${q.choices.map((c) => `<button type="button" class="showing-choice${answers[q.id] === c ? " picked" : ""}" data-v="${escapeHtml(c)}">${escapeHtml(c)}</button>`).join("")}</div></div>`).join("")}
    <textarea class="showing-comment" maxlength="${data.commentMax || 500}" rows="1" placeholder="Anything else? (optional)">${escapeHtml(answers.comment || "")}</textarea></div>
    <p class="showing-status"></p>
    <div class="showing-actions"><button type="button" class="btn-primary showing-send">${data.answers ? "Update answers" : "Send"}</button></div>`;
  const rb = box.querySelector(".showing-reserve-btn");
  if (rb) rb.addEventListener("click", () => { closeShowingFeedback(); openReserve(listing.id); });
  box.querySelectorAll(".showing-q").forEach((qEl) => qEl.addEventListener("click", (e) => {
    const b = e.target.closest(".showing-choice"); if (!b) return;
    const was = answers[qEl.dataset.q] === b.dataset.v;
    qEl.querySelectorAll(".showing-choice").forEach((x) => x.classList.remove("picked"));
    if (was) delete answers[qEl.dataset.q]; else { answers[qEl.dataset.q] = b.dataset.v; b.classList.add("picked"); }
  }));
  const send = box.querySelector(".showing-send"), status = box.querySelector(".showing-status");
  send.addEventListener("click", async () => {
    const comment = box.querySelector(".showing-comment").value.trim();
    const payload = Object.assign({}, answers); delete payload.comment; if (comment) payload.comment = comment;
    if (!Object.keys(payload).length) { status.textContent = "Tap at least one answer first."; return; }
    send.disabled = true; status.textContent = "Sending...";
    try {
      const r = await (await fetch(`${ADMIN_API_URL}/showing-feedback`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ t: token, answers: payload }) })).json();
      if (!r.ok) throw new Error(r.message || "Something went wrong.");
      status.textContent = "Thank you! We'll use this to find you the right home.";
      send.textContent = "Update answers";
    } catch (e) { status.textContent = `${e.message && !/fetch|load/i.test(e.message) ? e.message : "Couldn't send. Please try again."}`; }
    send.disabled = false;
  });
}
function closeShowingFeedback() {
  const el = document.getElementById("showing-overlay");
  if (el) el.remove();
}

function closeReserve() {
  const el = document.getElementById("reserve-overlay");
  if (el) el.remove();
}

function reserveMessageHtml(message) {
  // Turn the phone number in a "call us" message into a tap-to-call link.
  return escapeHtml(message).replace(/\((\d{3})\) (\d{3})-(\d{4})/, (m, a, b, c) => `<a href="tel:${a}${b}${c}">${m}</a>`);
}

async function openReserve(listingId) {
  const body = { listingId };
  if (getStoredAdminToken()) {
    // Aaron testing: pick a buyer, or leave blank to use his own sign-in.
    const phone = prompt("Admin test: reserve as which buyer's phone? (blank = you)");
    if (phone === null) return;
    if (phone.trim()) body.phone = phone.trim();
    else if (!getSessionToken()) return;
  } else if (!getSessionToken()) { showLoginGate(); return; }
  closeReserve();
  const overlay = document.createElement("div");
  overlay.id = "reserve-overlay";
  overlay.className = "id-lightbox-overlay";
  overlay.innerHTML = `<div class="id-lightbox-content reserve-content"><div class="reserve-status">Checking...</div></div>`;
  overlay.addEventListener("click", (e) => { if (e.target === overlay) closeReserve(); });
  document.body.appendChild(overlay);
  const box = overlay.querySelector(".reserve-content");
  let data;
  try {
    const res = await fetch(`${ADMIN_API_URL}/reserve-check`, { method: "POST", headers: reserveAuthHeaders(), body: JSON.stringify(body) });
    data = await res.json();
  } catch (e) {
    reportReserveError("check", listingId, e);
    data = { ok: false, message: "Couldn't reach the server. Please try again." };
  }
  if (!data.ok) {
    box.innerHTML = `<h3 class="reserve-title">Reserve This Home</h3><p class="reserve-message">${reserveMessageHtml(data.message || "Something went wrong.")}</p><div class="id-lightbox-actions"><button type="button" class="btn-outline" onclick="closeReserve()">Close</button></div>`;
    return;
  }
  box.innerHTML = `
    <h3 class="reserve-title">Reserve ${escapeHtml(data.address)}</h3>
    <div class="reserve-amounts"><span>Upfront amount</span><strong>${escapeHtml(data.down)}</strong><span>Reservation deposit due now (50%)</span><strong>${escapeHtml(data.deposit)}</strong><span>Rest, due within 7 days</span><strong>${escapeHtml(data.remaining || "")}</strong></div>
    <p class="reserve-note">You'll get one invoice for the full upfront amount. Pay the deposit, or all of it, by card or Cash App.</p>
    <div class="reserve-terms-title">Reservation Deposit Terms</div>
    <ul class="reserve-terms">${data.terms.map((t) => `<li${/^\d\./.test(t) ? "" : ' class="reserve-term-sub"'}>${escapeHtml(t)}</li>`).join("")}</ul>
    <label class="reserve-check"><input type="checkbox" id="reserve-inspected"> ${escapeHtml(data.checkbox)}</label>
    <div class="id-lightbox-actions">
      <button type="button" class="btn-outline" onclick="closeReserve()">Cancel</button>
      <button type="button" class="btn-primary btn-reserve" id="reserve-submit" disabled>Request my invoice</button>
    </div>
    <div class="reserve-status"></div>`;
  const check = box.querySelector("#reserve-inspected");
  const submit = box.querySelector("#reserve-submit");
  const status = box.querySelector(".reserve-status");
  check.addEventListener("change", () => { submit.disabled = !check.checked; });
  submit.addEventListener("click", async () => {
    submit.disabled = true;
    status.textContent = "Sending...";
    try {
      const res = await fetch(`${ADMIN_API_URL}/reserve-request`, { method: "POST", headers: reserveAuthHeaders(), body: JSON.stringify({ ...body, inspected: check.checked }) });
      const out = await res.json();
      if (out.ok) {
        box.innerHTML = `<h3 class="reserve-title">Request received</h3><p class="reserve-message">${reserveMessageHtml(out.message)}</p><div class="id-lightbox-actions"><button type="button" class="btn-primary" onclick="closeReserve()">Done</button></div>`;
      } else {
        status.innerHTML = reserveMessageHtml(out.message || "Something went wrong.");
        submit.disabled = !check.checked;
      }
    } catch (e) {
      reportReserveError("request", listingId, e);
      status.textContent = "Couldn't reach the server. Please try again.";
      submit.disabled = !check.checked;
    }
  });
}

function backToList() {
  document.getElementById("view-detail").classList.add("hidden");
  document.getElementById("view-list").classList.remove("hidden");
  history.replaceState(null, "", window.location.pathname);
}

// ---------- map (Available-only, always, regardless of the list filter) ----------
let mapInstance = null;
let mapsScriptLoading = null;
let mapMarkers = []; // tracked so re-entering the map view doesn't stack duplicate markers
let mapInfoWindow = null;

function loadMapsScript() {
  if (mapsScriptLoading) return mapsScriptLoading;
  mapsScriptLoading = new Promise((resolve, reject) => {
    if (!GOOGLE_MAPS_API_KEY) {
      reject(new Error("no-api-key"));
      return;
    }
    const script = document.createElement("script");
    script.src = `https://maps.googleapis.com/maps/api/js?key=${GOOGLE_MAPS_API_KEY}`;
    script.onload = resolve;
    script.onerror = reject;
    document.head.appendChild(script);
  });
  return mapsScriptLoading;
}

// Custom light-blue house marker (instead of Google's default red pin) with
// the down payment shown as a label right next to it, per Aaron's explicit
// 2026-08-22 requests. Google Marker.label only centers text ON TOP of an
// icon, not beside it, and Symbol paths are vector-only (no embedded text)
// -- so this builds one composite SVG (house glyph + a price pill) per
// listing and uses it as a data-URI image icon instead. House path is a
// standard 24x24 "home" glyph.
// Status -> color, per Aaron's 2026-08-22 request: blue for Available,
// orange for Pending, gray for Sold. Applied to both the house glyph and
// the price pill's border/text, so each marker reads as one consistent
// color-coded unit rather than a colored house with an always-blue label.
// Off Market added 2026-09-17 (violet, distinct from Sold's gray) -- keyed
// via statusClass() like the CSS badges, so "Off Market" maps to a single
// "off-market" key rather than the broken "off market" (two tokens' worth
// of confusion doesn't apply to a plain object key, but keeping the same
// helper everywhere avoids two different normalization rules to remember).
const MAP_STATUS_COLORS = {
  available: { fill: "#7dd3fc", stroke: "#0369a1" },
  pending: { fill: "#fdba74", stroke: "#c2410c" },
  sold: { fill: "#d1d5db", stroke: "#4b5563" },
  "off-market": { fill: "#c4b5fd", stroke: "#6d28d9" },
};

function houseIconWithPrice(downText, status) {
  const label = (downText || "").trim();
  const colors = MAP_STATUS_COLORS[statusClass(status)] || MAP_STATUS_COLORS.available;
  const houseW = 24, gap = 4, totalH = 24;
  // Real data check (2026-08-22): only 1 of 307 available listings has a
  // blank Down value -- skip the label pill entirely for those rather than
  // showing an empty tag next to the house.
  const labelGroup = label
    ? (() => {
        const labelWidth = Math.max(30, label.length * 7 + 14); // rough char-width estimate + padding
        return {
          width: labelWidth,
          markup: `
      <g transform="translate(${houseW + gap}, 2)">
        <rect width="${labelWidth}" height="20" rx="10" fill="#ffffff" stroke="${colors.stroke}" stroke-width="1"/>
        <text x="${labelWidth / 2}" y="14" text-anchor="middle" font-family="-apple-system,Helvetica,Arial,sans-serif" font-size="11" font-weight="700" fill="${colors.stroke}">${escapeHtml(label)}</text>
      </g>`,
        };
      })()
    : { width: 0, markup: "" };
  const totalW = label ? houseW + gap + labelGroup.width : houseW;
  const svg = `
    <svg xmlns="http://www.w3.org/2000/svg" width="${totalW}" height="${totalH}" viewBox="0 0 ${totalW} ${totalH}">
      <path d="M10 20v-6h4v6h5v-8h3L12 3 2 12h3v8z" fill="${colors.fill}" stroke="${colors.stroke}" stroke-width="1"/>${labelGroup.markup}
    </svg>
  `.trim();
  return {
    url: "data:image/svg+xml;charset=UTF-8," + encodeURIComponent(svg),
    scaledSize: new google.maps.Size(totalW, totalH),
    anchor: new google.maps.Point(12, 20), // house's own bottom-center, matching where a pin's point would sit
  };
}

// Map accordion open/close, 2026-08-22 rework: the map now lives inline on
// the home page (toggled by the same button, no separate page/back button
// needed) and its pins reflect whatever filters are currently applied to
// the card grid -- this deliberately supersedes the original plan's "map
// always shows Available only" rule, per Aaron's explicit request.
async function toggleMapAccordion() {
  const accordion = document.getElementById("map-accordion");
  const label = document.getElementById("show-map-btn-label");
  const isOpen = !accordion.classList.contains("hidden");

  if (isOpen) {
    accordion.classList.add("hidden");
    label.textContent = "View Map";
    return;
  }

  accordion.classList.remove("hidden");
  label.textContent = "Hide Map";
  const canvas = document.getElementById("map-canvas");

  try {
    await loadMapsScript();
  } catch (e) {
    canvas.innerHTML = `<p style="padding:20px;color:#6b7280">Map isn't configured yet (missing API key).</p>`;
    return;
  }

  if (!mapInstance) {
    mapInstance = new google.maps.Map(canvas, {
      zoom: 6,
      center: { lat: 39.5, lng: -89.5 }, // rough Illinois-area default; auto-fits below anyway
    });
  } else {
    // Google Maps doesn't redraw correctly if its container was hidden
    // (display:none) at the time it was sized -- nudge it once the
    // accordion (and therefore the canvas) is actually visible again.
    google.maps.event.trigger(mapInstance, "resize");
  }
  if (!mapInfoWindow) {
    // Fixed 2026-08-22: without an explicit maxWidth, Google's InfoWindow
    // auto-sizing could clip/scroll our content rather than sizing cleanly
    // to it (Aaron reported real cutoff). 200 gives the 168px-wide
    // .map-popup a little breathing room inside Google's own chrome/padding.
    mapInfoWindow = new google.maps.InfoWindow({ maxWidth: 200 });
  }

  renderMapMarkers();
}

// Redraws markers from the CURRENT filter/search state (same matchesFilters
// used by the card grid), restricted to listings that actually have
// coordinates. Called on open, and again any time filters/search/sort
// change while the accordion is already open, so the map always mirrors
// what's showing in the card grid below it.
function renderMapMarkers() {
  if (!mapInstance) return; // map not initialized yet (accordion never opened) -- nothing to redraw
  const filtered = ALL_LISTINGS.filter((l) => matchesFilters(l) && l.lat != null && l.lng != null);

  for (const m of mapMarkers) m.setMap(null);
  mapMarkers = [];

  const bounds = new google.maps.LatLngBounds();
  for (const listing of filtered) {
    const pos = { lat: listing.lat, lng: listing.lng };
    const marker = new google.maps.Marker({
      position: pos, map: mapInstance, title: listing.address,
      icon: houseIconWithPrice(listing.down, listing.status),
    });
    // Click opens a popup with a condensed property card + a button through
    // to the full detail page, rather than jumping straight to the detail
    // page -- per Aaron's explicit 2026-08-22 request.
    marker.addListener("click", () => {
      mapInfoWindow.setContent(mapPopupContent(listing));
      mapInfoWindow.open({ anchor: marker, map: mapInstance });
    });
    mapMarkers.push(marker);
    bounds.extend(pos);
  }
  if (filtered.length > 0) mapInstance.fitBounds(bounds);
}

// True only when the map accordion is both rendered and actually open --
// used to decide whether a filter/search/sort change should bother
// redrawing map markers at all.
function isMapAccordionOpen() {
  const accordion = document.getElementById("map-accordion");
  return accordion && !accordion.classList.contains("hidden");
}

function mapPopupContent(listing) {
  const livabilitySuffix = listing.livability ? ` (${listing.livability})` : "";
  return `
    <div class="map-popup">
      <img class="map-popup-photo" src="${streetViewUrl(listing.address, 168, 96)}" onerror="this.onerror=null;this.src=NO_PHOTO_IMG" alt="${escapeHtml(listing.address)}">
      <div class="map-popup-body">
        <div class="map-popup-status ${statusClass(listing.status)}">${listing.status.toUpperCase()}${escapeHtml(livabilitySuffix)}</div>
        <div class="map-popup-address">${escapeHtml(listing.address)}</div>
        <div class="map-popup-meta">${escapeHtml(listing.beds || "?")} bed / ${escapeHtml(listing.baths || "?")} bath</div>
        <div class="map-popup-money">${escapeHtml(listing.down)} down &middot; ${escapeHtml(listing.monthly)} a month</div>
        <button class="btn-primary map-popup-btn" onclick="showDetail('${listing.id}')">View Full Listing</button>
      </div>
    </div>
  `;
}

// ---------- 5 Easy Steps ----------
// Pulled the actual step-switching logic out into its own function,
// 2026-08-29, so both a tab click and a swipe gesture (added the same day,
// see initStepSwipe below) drive the exact same code path rather than
// duplicating the show/hide logic in two places.
function activateStep(stepNumber) {
  const target = document.querySelector(`.step-content[data-step="${stepNumber}"]`);
  if (!target) return; // out of range -- swipe past the first/last step, nothing to do
  document.querySelectorAll(".step-tab").forEach((b) => b.classList.toggle("active", b.dataset.step === String(stepNumber)));
  document.querySelectorAll(".step-content").forEach((c) => c.classList.add("hidden"));
  target.classList.remove("hidden");
}

function getCurrentStep() {
  const activeTab = document.querySelector(".step-tab.active");
  return activeTab ? parseInt(activeTab.dataset.step, 10) : 1;
}

function initStepTabs() {
  document.querySelectorAll(".step-tab").forEach((btn) => {
    btn.addEventListener("click", () => activateStep(parseInt(btn.dataset.step, 10)));
  });
}

// Swipe left/right to move between steps, added 2026-08-29 per Aaron's
// direct request. Scoped to #tab-steps as a whole (not just .step-content)
// so a swipe anywhere on the page -- not just precisely over the text --
// works, matching how a real swipeable card UI usually behaves. Requires
// the gesture to be predominantly horizontal (deltaX clearly bigger than
// deltaY) before claiming it, so an ordinary vertical scroll on a long
// step's text is never mistaken for a swipe. Clamps at the first/last
// step rather than wrapping around -- activateStep() itself already
// no-ops safely on an out-of-range number, so the clamp here is just to
// avoid a pointless activateStep(0) or activateStep(6) call.
const SWIPE_THRESHOLD = 50; // px of horizontal movement needed to count as a real swipe
function initStepSwipe() {
  const section = document.getElementById("tab-steps");
  if (!section) return;
  const stepCount = document.querySelectorAll(".step-tab").length;
  let startX = null;
  let startY = null;

  section.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 1) return;
    startX = e.touches[0].clientX;
    startY = e.touches[0].clientY;
  }, { passive: true });

  // Light visual feedback once the drag clearly reads as horizontal -- the
  // current step dips in opacity (see .step-content.swiping in style.css)
  // so a real drag doesn't feel like it did nothing until release.
  section.addEventListener("touchmove", (e) => {
    if (startX === null || e.touches.length !== 1) return;
    const dx = e.touches[0].clientX - startX;
    const dy = e.touches[0].clientY - startY;
    const activeContent = document.querySelector(".step-content:not(.hidden)");
    if (activeContent) activeContent.classList.toggle("swiping", Math.abs(dx) > 15 && Math.abs(dx) > Math.abs(dy));
  }, { passive: true });

  section.addEventListener("touchend", (e) => {
    const activeContent = document.querySelector(".step-content:not(.hidden)");
    if (activeContent) activeContent.classList.remove("swiping");
    if (startX === null || e.changedTouches.length !== 1) return;
    const dx = e.changedTouches[0].clientX - startX;
    const dy = e.changedTouches[0].clientY - startY;
    startX = null;
    startY = null;
    if (Math.abs(dx) < SWIPE_THRESHOLD || Math.abs(dx) < Math.abs(dy)) return; // not a real horizontal swipe
    const current = getCurrentStep();
    const next = dx < 0 ? current + 1 : current - 1; // swipe left = next step, swipe right = previous
    if (next < 1 || next > stepCount) return;
    activateStep(next);
  }, { passive: true });
}

// ---------- Get Started form (rebuilt 2026-08-29 -- real backend now, was
// UI-only as "Buyer Info" before) ----------
// NOTE: UPLOAD_ID_ENDPOINT itself is declared down near ADMIN_API_URL (see
// below) -- it used to be declared right here, which was a real bug: this
// section runs before ADMIN_API_URL's own `const` is reached further down
// the file, so referencing it here threw "Cannot access 'ADMIN_API_URL'
// before initialization" on every page load. That's a synchronous,
// uncaught top-level error, which aborted the ENTIRE rest of this script
// -- including the call to initLoginGate() at the bottom of the file --
// which is why the gate's submit button never got its JS handler and fell
// through to a native form submission (page "reload", fields cleared,
// visitor never let in). Fixed 2026-08-28 by moving the declaration to
// after ADMIN_API_URL actually exists.
// Set by goToGetStartedFor() (called from the detail page's "Schedule to
// Inspect" button) -- read once by populateGetStartedPropertyDropdown()
// the next time it runs, then cleared, so it doesn't stick around and
// wrongly re-apply on some later, unrelated visit to this tab.
let pendingGetStartedPropertyId = null;

function goToGetStartedFor(listingId) {
  pendingGetStartedPropertyId = listingId;
  activateTab("get-started");
}

// Rebuilt 2026-08-29 as a type-to-filter autocomplete -- real reported
// request: the plain <select> listed every Available property in one long
// native dropdown, painful to scroll through against a real inventory.
// The visible text input (#get-started-property-input) is what the user
// types into; the hidden input (#get-started-property, name="property")
// is what actually submits -- same field/value shape (an address string)
// admin/worker.js already expected, so the backend needed no changes.
let getStartedAutocompleteWired = false;

function getStartedAvailableListings() {
  // Available-only, per Aaron's explicit instruction -- matches the
  // filter the old <select> already applied; preserved deliberately, not
  // just carried over by accident, while rebuilding this control.
  return ALL_LISTINGS.filter((l) => l.status === "Available")
    .sort((a, b) => a.address.localeCompare(b.address));
}

function populateGetStartedPropertyDropdown() {
  const input = document.getElementById("get-started-property-input");
  const hidden = document.getElementById("get-started-property");
  const list = document.getElementById("get-started-property-options");
  if (!input || !hidden || !list) return;

  // Wire event listeners exactly once -- this function runs on every visit
  // to this tab (see activateTab), but re-adding listeners each time would
  // stack duplicates.
  if (!getStartedAutocompleteWired) {
    getStartedAutocompleteWired = true;
    let activeIndex = -1;

    function selectAddress(address) {
      input.value = address;
      hidden.value = address;
      input.setCustomValidity("");
      list.classList.add("hidden");
    }

    function renderOptions(query) {
      const q = query.trim().toLowerCase();
      // Cap at 8 -- "drastically reduce options," per Aaron's own wording,
      // not just "filter." An untyped focus (query "") still shows the
      // first 8 alphabetically rather than nothing, so the field doesn't
      // look broken/empty the moment it's focused.
      const matches = getStartedAvailableListings()
        .filter((l) => !q || l.address.toLowerCase().includes(q))
        .slice(0, 8);
      list.innerHTML = "";
      activeIndex = -1;
      if (matches.length === 0) {
        const li = document.createElement("li");
        li.className = "no-results";
        li.textContent = "No matching properties";
        list.appendChild(li);
      } else {
        matches.forEach((listing) => {
          const li = document.createElement("li");
          li.textContent = listing.address;
          li.dataset.address = listing.address;
          // mousedown, not click -- fires before the input's blur handler
          // below would otherwise close the list first and swallow the tap.
          li.addEventListener("mousedown", (e) => {
            e.preventDefault();
            selectAddress(listing.address);
          });
          list.appendChild(li);
        });
      }
      list.classList.remove("hidden");
    }

    input.addEventListener("input", () => {
      // Any manual retyping invalidates a previously-confirmed selection --
      // require picking an option again (native validation, via
      // setCustomValidity below) rather than letting free-typed text that
      // never matched a real listing slip through as the submitted value.
      hidden.value = "";
      input.setCustomValidity(input.value.trim() ? "Please choose a property from the list." : "");
      renderOptions(input.value);
    });
    input.addEventListener("focus", () => renderOptions(input.value));
    input.addEventListener("blur", () => setTimeout(() => list.classList.add("hidden"), 150));
    input.addEventListener("keydown", (e) => {
      const items = Array.from(list.querySelectorAll("li:not(.no-results)"));
      if (list.classList.contains("hidden") || items.length === 0) return;
      if (e.key === "ArrowDown") {
        e.preventDefault();
        activeIndex = Math.min(activeIndex + 1, items.length - 1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        activeIndex = Math.max(activeIndex - 1, 0);
      } else if (e.key === "Enter") {
        if (activeIndex >= 0) { e.preventDefault(); selectAddress(items[activeIndex].dataset.address); }
        return;
      } else if (e.key === "Escape") {
        list.classList.add("hidden");
        return;
      } else {
        return;
      }
      items.forEach((li, i) => li.classList.toggle("active", i === activeIndex));
    });
  }

  if (pendingGetStartedPropertyId) {
    const listing = ALL_LISTINGS.find((l) => l.id === pendingGetStartedPropertyId);
    if (listing) {
      input.value = listing.address;
      hidden.value = listing.address;
      input.setCustomValidity("");
    }
    pendingGetStartedPropertyId = null;
  }
}

// Shared fetch, added 2026-09-02 -- makes "My Info" genuinely the source of
// truth Showings pre-fills from, rather than each tab keeping its own
// separate localStorage-only copy (Aaron's explicit ask). Also keeps the
// localStorage GATE_NAME/PHONE keys refreshed as a same-device fallback
// cache for the instant-paint case, not as the primary source anymore.
// Returns null on any failure (network hiccup, 404) -- callers decide how
// to handle that; a plain network error just means "try again later," a
// 404 specifically means "this device's stored identity is stale" (e.g.
// the email changed and was confirmed on a different channel) and gets
// handled by handleStaleIdentity below.
// phone added 2026-09-14, now the PRIMARY identity sent to the server --
// see admin/worker.js's findLoginsRowByIdentity for why (Glide is dead,
// Quo and the current gate both always carry a real phone number now).
// email kept as a fallback parameter, not removed.
async function fetchMyInfo(phone, email) {
  if (!phone && !email) return null;
  try {
    // POST-with-body 2026-09-06, was GET ?email= -- moved off the URL so
    // Cloudflare's own access logs stop recording every visitor's email.
    const res = await fetch(`${ADMIN_API_URL}/my-info`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone, email }),
    });
    if (res.status === 404) return { staleIdentity: true };
    if (!res.ok) return null;
    const data = await res.json();
    if (data.name) localStorage.setItem(GATE_NAME_STORAGE_KEY, data.name);
    if (data.phone) localStorage.setItem(GATE_PHONE_STORAGE_KEY, data.phone);
    return data;
  } catch (e) {
    return null;
  }
}

// A stored email no longer resolving means this device's identity is
// stale -- almost always because a confirmed email change (see
// POST /request-email-change) happened on a different channel/device than
// the one that originally passed the gate. Rather than try to guess the
// new email or keep silently showing blank/wrong fields, clear the gate
// state and reload -- the visitor just re-passes the gate once (a low-
// friction, self-healing fix), which naturally re-establishes identity
// from scratch and correctly matches their now-updated row as a returning
// visitor.
function handleStaleIdentity() {
  clearSession(); // 2026-10-18: re-establishing identity now also means a fresh texted code
  localStorage.removeItem(GATE_STORAGE_KEY);
  localStorage.removeItem(GATE_EMAIL_STORAGE_KEY);
  localStorage.removeItem(GATE_NAME_STORAGE_KEY);
  localStorage.removeItem(GATE_PHONE_STORAGE_KEY);
  location.reload();
}

async function prefillGetStartedContactFields() {
  // Synchronous fallback first (instant, no flash of blank fields) --
  // My Info is the real source of truth now, this is just a same-device
  // cache for the instant-paint case while the fresh fetch resolves.
  document.getElementById("get-started-name").value = localStorage.getItem(GATE_NAME_STORAGE_KEY) || "";
  document.getElementById("get-started-email").value = localStorage.getItem(GATE_EMAIL_STORAGE_KEY) || "";
  document.getElementById("get-started-phone").value = localStorage.getItem(GATE_PHONE_STORAGE_KEY) || "";

  const email = localStorage.getItem(GATE_EMAIL_STORAGE_KEY);
  const phone = localStorage.getItem(GATE_PHONE_STORAGE_KEY);
  const data = await fetchMyInfo(phone, email);
  if (data && data.staleIdentity) return handleStaleIdentity();
  if (data) {
    if (data.name) document.getElementById("get-started-name").value = data.name;
    document.getElementById("get-started-email").value = data.email || email || "";
    if (data.phone) document.getElementById("get-started-phone").value = data.phone;
    // Added 2026-09-03 -- lets a returning visitor with an ID already on
    // file (from an earlier booking, or uploaded via My Info) skip
    // re-uploading it just to book another viewing. See updateIdPhotoStatus
    // below, which is the single place that actually applies this to the
    // field's required-ness and status line.
    serverIdOnFile = !!data.idOnFile;
    updateIdPhotoStatus();
    // Thumbnail added 2026-09-13, alongside the text status above -- same
    // loadIdPhotoThumbnail used on My Info, since this is the same server-
    // confirmed ID (same Sheet row, keyed by the same email), not a
    // separate upload.
    const hasIdEl = document.getElementById("get-started-id-has-file");
    if (hasIdEl) {
      hasIdEl.classList.toggle("hidden", !serverIdOnFile);
      if (serverIdOnFile) {
        loadIdPhotoThumbnail(document.getElementById("get-started-id-thumbnail"), data.phone || phone, data.email || email, null);
      }
    }
  }
}

// Extracted 2026-08-29 from the date-min fix into a shared top-level
// function -- the appointments banner (below) needs the exact same
// "visitor's own local calendar day" logic to decide which appointments
// still count as upcoming, and duplicating it risked the two definitions
// silently drifting apart later.
function localTodayISO() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

// Replaces the native <input type="date"> on both date pickers, added
// 2026-08-29 -- real reported bug: several mobile browsers render their own
// full native calendar UI regardless of min=/max=, so a visitor could still
// see (and scroll through) months of dates even though only an 11-day
// window (today + 10) was ever valid. A closed <select> of exactly those 11
// options makes an out-of-range date structurally impossible to pick,
// rather than relying on native min/max enforcement that isn't consistent
// across browsers. Returns {value, label} pairs -- value is the plain ISO
// date the rest of this codebase already expects everywhere (Sheet writes,
// comparisons), label is what the visitor actually reads.
function buildDateOptions() {
  const options = [];
  for (let i = 0; i <= 10; i++) {
    const d = new Date();
    d.setDate(d.getDate() + i);
    const value = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
    const formatted = d.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
    options.push({ value, label: i === 0 ? `Today (${formatted})` : formatted });
  }
  return options;
}

// ---------- Appointments (redesigned 2026-08-29) ----------
// Split into a data-only refresh (refreshMyAppointments) and a render step
// (renderMyAppointmentCards, used only for the "Your Appointments" section
// at the top of Get Started) -- the OTHER two places an appointment can now
// show, a card in the Homes grid or the Favorites grid, don't need a
// dedicated render function at all: buildListingCard() itself embeds the
// banner automatically for any listing with a match, so renderCardGrid()/
// renderFavoritesGrid() already pick it up as a side effect of their own
// normal rendering. MY_APPOINTMENTS is refreshed here; the Sheet stays the
// one source of truth throughout, same principle as the original design --
// Cancel/Change Date always re-fetch fresh afterward rather than trusting
// an optimistic local update.
async function refreshMyAppointments() {
  // phone added 2026-09-14, now the PRIMARY identity -- see fetchMyInfo's
  // own comment.
  const email = localStorage.getItem(GATE_EMAIL_STORAGE_KEY);
  const phone = localStorage.getItem(GATE_PHONE_STORAGE_KEY);
  if (!phone && !email) {
    MY_APPOINTMENTS = [];
    return;
  }
  try {
    // POST-with-body 2026-09-06, was GET ?email= -- same reasoning as
    // fetchMyInfo above.
    const res = await fetch(MY_APPOINTMENTS_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone, email }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const today = localTodayISO();
    // status !== "Canceled" added 2026-09-13 alongside the cancel-appointment
    // fix below (handleCancelAppointment now preserves a Canceled status
    // instead of blanking the cell) -- without this, a visitor who cancels
    // their own still-upcoming viewing would see it pop right back into
    // their own "Viewings scheduled" list, looking like the cancel silently
    // failed.
    MY_APPOINTMENTS = (data.appointments || [])
      .filter((a) => a.date >= today && a.status !== "Canceled")
      .sort((a, b) => a.date.localeCompare(b.date));
  } catch (err) {
    // Best-effort -- a failed fetch just means no banners show anywhere,
    // not a visitor-facing error (they can still submit a new appointment
    // via the form regardless).
    MY_APPOINTMENTS = [];
  }
}

function appointmentsForAddress(address) {
  return MY_APPOINTMENTS.filter((a) => a.address === address);
}

// "Your Appointments" section at the top of Get Started, replacing the old
// standalone banner list -- one property card per listing with an active
// appointment (via buildListingCard, same as Homes/Favorites, same grid
// sizing as the Homes page), so it's clickable through to the real detail
// page and gets the same photo/address/price context, not just a bare
// address string. Rebuilt 2026-08-29 into a collapsed-by-default accordion
// behind an "N viewings scheduled" toggle, per Aaron's direct request (the
// label wording itself was tightened once more the same day) -- the
// toggle click handler itself is wired once in
// initAppointmentsAccordionToggle() below, not here, since this function
// runs on every refresh/re-render and would otherwise stack duplicate
// listeners.
function renderMyAppointmentCards() {
  const accordion = document.getElementById("appointments-accordion");
  const wrap = document.getElementById("appointments-banner-wrap");
  const label = document.getElementById("appointments-accordion-label");
  const toggle = document.getElementById("appointments-accordion-toggle");
  if (!accordion || !wrap) return;
  const addresses = [...new Set(MY_APPOINTMENTS.map((a) => a.address))];
  const listings = addresses.map((addr) => ALL_LISTINGS.find((l) => l.address === addr)).filter(Boolean);
  wrap.innerHTML = "";
  if (listings.length === 0) {
    accordion.classList.add("hidden");
    return;
  }
  accordion.classList.remove("hidden");
  // Always starts collapsed on a fresh render (a new booking, a cancel, a
  // reschedule, or simply revisiting this tab) -- simpler and more
  // predictable than trying to preserve expand state across a rebuild.
  wrap.classList.add("hidden");
  if (toggle) toggle.classList.remove("expanded");
  if (label) label.textContent = `${listings.length} viewing${listings.length === 1 ? "" : "s"} scheduled`;
  for (const listing of listings) wrap.appendChild(buildListingCard(listing));
}

function initAppointmentsAccordionToggle() {
  const toggle = document.getElementById("appointments-accordion-toggle");
  const wrap = document.getElementById("appointments-banner-wrap");
  if (!toggle || !wrap) return;
  toggle.addEventListener("click", () => {
    const showing = !wrap.classList.contains("hidden");
    wrap.classList.toggle("hidden", showing);
    toggle.classList.toggle("expanded", !showing);
  });
}

// Additional Buyers accordion (My Info tab), added 2026-09-13 -- same
// click-to-toggle wiring as initAppointmentsAccordionToggle above, kept as
// its own function/listener for the same reason: called once at init, not
// from refreshMyInfoTab (which reruns on every tab visit and would
// otherwise stack duplicate listeners).
function initCoBuyerAccordionToggle() {
  const toggle = document.getElementById("cobuyer-accordion-toggle");
  const wrap = document.getElementById("cobuyer-accordion-wrap");
  if (!toggle || !wrap) return;
  toggle.addEventListener("click", () => {
    const showing = !wrap.classList.contains("hidden");
    wrap.classList.toggle("hidden", showing);
    toggle.classList.toggle("expanded", !showing);
  });
}

// ---------- Pull-to-refresh (2026-08-29) ----------
// A custom gesture, not a free native browser feature -- see the HTML
// comment on #pull-refresh-indicator for why this had to be built rather
// than relied on (the footer-overscroll fix specifically disables the
// native rubber-band gesture Chrome/Android would otherwise use to trigger
// its own pull-to-refresh, and installed standalone PWAs don't reliably
// get a native one on either platform either way). A real full
// location.reload() on release past the threshold -- simplest way to
// guarantee EVERYTHING is genuinely fresh (listings, admin badges,
// appointments, favorites), matching Aaron's own explicit ask ("reload"),
// not a partial re-fetch of just one piece of state.
const PULL_REFRESH_THRESHOLD = 70; // px of downward drag needed to trigger a reload
const PULL_REFRESH_MAX = 100; // visual cap so the indicator can't be dragged indefinitely
const PULL_REFRESH_RESTORE_TAB_KEY = "pullRefreshRestoreTab";

function getActiveTabName() {
  // All three nav instances (top-tabs/drawer/bottom-nav) stay in sync on
  // every activateTab() call, and "properties" starts .active in the raw
  // markup itself -- so this reads correctly even before activateTab has
  // ever run (e.g. right after a fresh page load).
  const active = document.querySelector(".nav-btn.active[data-tab]");
  return active ? active.dataset.tab : null;
}

// Called once, after the page's own default-tab setup (loadData()) has
// resolved, so a restored non-Homes tab that depends on ALL_LISTINGS (e.g.
// favorites, get-started) has real data to render against instead of an
// empty state. Restoring a tab that doesn't need listings at all (buyers,
// appointments, my-info) works fine at this point too.
function restoreTabAfterPullRefresh() {
  const saved = sessionStorage.getItem(PULL_REFRESH_RESTORE_TAB_KEY);
  if (!saved) return;
  sessionStorage.removeItem(PULL_REFRESH_RESTORE_TAB_KEY);
  if (document.getElementById(`tab-${saved}`)) activateTab(saved);
}

function initPullToRefresh() {
  const indicator = document.getElementById("pull-refresh-indicator");
  const text = document.getElementById("pull-refresh-text");
  if (!indicator || !text) return;

  let startY = null;
  let startX = null;
  // null until the finger has clearly moved, then "down" or "side" (2027-01-02).
  let direction = null;
  let pulling = false;
  let currentPull = 0;

  function setPull(px) {
    currentPull = px;
    indicator.style.marginTop = `${-50 + px}px`;
    text.textContent = px >= PULL_REFRESH_THRESHOLD ? "↑ Release to refresh" : "↓ Pull to refresh";
  }

  function reset() {
    indicator.classList.remove("dragging");
    indicator.style.marginTop = "";
    text.textContent = "↓ Pull to refresh";
    startY = null;
    pulling = false;
    currentPull = 0;
  }

  document.addEventListener(
    "touchstart",
    (e) => {
      // Single-touch only (ignore pinch-zoom), and only from the very top
      // of the page -- if there's room to scroll up first, a downward drag
      // should scroll normally, not trigger a refresh.
      if (e.touches.length !== 1 || window.scrollY > 0) return;
      // Never from inside a pop-up (2026-11-13, Aaron: scrolling up in the
      // Reserve pop-up refreshed the page and dropped him on the list).
      // Covers every lightbox, since they all use .id-lightbox-overlay.
      // Except the after-showing card (2026-12-30): it fills the screen, so there is nowhere else to pull; only when the
      // card itself is at its top, and the reload keeps the #showing link so the card comes back.
      const inShowing = e.target && e.target.closest && e.target.closest("#showing-overlay");
      if (inShowing) { const card = inShowing.querySelector(".showing-content"); if (card && card.scrollTop > 0) return; }
      else if (e.target && e.target.closest && e.target.closest(".id-lightbox-overlay")) return;
      startY = e.touches[0].clientY;
      startX = e.touches[0].clientX;
      direction = null;
      pulling = true;
      indicator.classList.add("dragging");
    },
    { passive: true }
  );

  document.addEventListener(
    "touchmove",
    (e) => {
      if (!pulling || startY === null || e.touches.length !== 1) return;
      const deltaY = e.touches[0].clientY - startY;
      // Sideways swipes belong to the page (the Featured Deals carousel sits at
      // the top, where this listens). Aaron 2027-01-02: the carousel "doesn't
      // swipe smoothly": a swipe drifting a few pixels down was taken as a pull
      // and preventDefault stopped the sideways scroll. Decide once, on the
      // first clear move: mostly sideways lets the whole gesture go.
      if (direction === null) {
        const deltaX = e.touches[0].clientX - startX;
        if (Math.abs(deltaX) < 8 && Math.abs(deltaY) < 8) return; // too small to tell yet; nothing claimed
        direction = Math.abs(deltaX) > Math.abs(deltaY) ? "side" : "down";
        if (direction === "side") { reset(); return; }
      }
      // Genuinely pulling down from the top -- claim the gesture (prevents
      // any residual native scroll/selection behavior while dragging) and
      // move the indicator. A negative/zero delta (finger moving up, or a
      // normal scroll took over because more content exists) means this
      // isn't a pull-to-refresh drag -- let it go, don't fight the page.
      if (deltaY > 0 && window.scrollY <= 0) {
        e.preventDefault();
        setPull(Math.min(deltaY, PULL_REFRESH_MAX));
      } else if (currentPull > 0) {
        reset();
      }
    },
    { passive: false }
  );

  document.addEventListener("touchend", () => {
    if (!pulling) return;
    if (currentPull >= PULL_REFRESH_THRESHOLD) {
      text.textContent = "↻ Refreshing...";
      // Real location.reload() resets to whichever tab-panel's markup
      // defaults to visible (Homes) -- stash the tab the visitor was
      // actually on so it can be restored after reload instead of always
      // bouncing back to Homes. sessionStorage (not localStorage): this is
      // a one-shot "restore after this specific reload" signal, not a
      // standing preference -- a fresh visit/tab should still land on
      // Homes normally. Added 2026-09-11 per Aaron's direct request.
      const active = getActiveTabName();
      // Not on the after-showing card: restoring the tab would clear its #showing link, and the card would not come back.
      if (active && !/^#showing\//.test(location.hash)) sessionStorage.setItem(PULL_REFRESH_RESTORE_TAB_KEY, active);
      location.reload();
      return; // leave the indicator showing through the reload
    }
    reset();
  });
  document.addEventListener("touchcancel", reset);
}

function formatAppointmentDate(iso) {
  // "2026-09-05" -> "Fri, Sep 5, 2026". Parsed as local, not UTC -- new
  // Date("2026-09-05") would parse as UTC midnight, which can display as
  // the PREVIOUS day for anyone west of UTC. Same class of bug already
  // fixed once this session for the date min= logic.
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(y, m - 1, d);
  return dt.toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric", year: "numeric" });
}

// After every successful Cancel/Change Date, re-fetch and re-render
// everywhere an appointment-bearing card could be showing right now --
// cheap regardless of which tab is actually visible (matches this
// codebase's existing "always safe to re-render, even hidden panels"
// convention), and guarantees whichever tab the visitor looks at next is
// already correct without needing a reload.
async function refreshAndRerenderAppointments() {
  await refreshMyAppointments();
  renderMyAppointmentCards();
  renderCardGrid();
  renderFavoritesGrid();
}

// Embedded inside a card by buildListingCard() -- no longer a standalone
// element, so the address line was dropped (the card itself already shows
// it) and a single stopPropagation on the whole banner replaces needing it
// on every individual button, since any click here must never also
// trigger the card's own click-to-detail handler.
// phone added 2026-09-14, now the PRIMARY identity -- see fetchMyInfo's
// own comment.
function buildAppointmentBanner(appt, phone, email) {
  const banner = document.createElement("div");
  banner.className = "appointment-banner";
  banner.dataset.slot = appt.slot;
  banner.addEventListener("click", (e) => e.stopPropagation());

  const date = document.createElement("div");
  date.className = "appointment-date";
  date.textContent = `Your appointment: ${formatAppointmentDate(appt.date)}`;
  banner.appendChild(date);

  const actions = document.createElement("div");
  actions.className = "appointment-actions";

  const changeBtn = document.createElement("button");
  changeBtn.type = "button";
  changeBtn.className = "btn-small";
  changeBtn.textContent = "Change Date";

  // Rebuilt as a closed <select> 2026-08-29 -- same fix, same reason as the
  // main booking date field (see buildDateOptions()'s own comment): some
  // mobile browsers show a full native calendar for <input type="date">
  // regardless of min=/max=. appt.date is guaranteed to be one of these 11
  // options -- it can only ever be today or later (past appointments are
  // filtered out before this banner is ever built, see refreshMyAppointments)
  // and can only ever be closer than the original 10-day cap it was booked
  // under, never farther.
  const datePicker = document.createElement("select");
  datePicker.className = "appt-date-picker hidden";
  for (const { value, label } of buildDateOptions()) {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = label;
    if (value === appt.date) opt.selected = true;
    datePicker.appendChild(opt);
  }

  changeBtn.addEventListener("click", () => {
    const showing = !datePicker.classList.contains("hidden");
    datePicker.classList.toggle("hidden", showing);
    if (!showing) datePicker.focus();
  });

  datePicker.addEventListener("change", async () => {
    const newDate = datePicker.value;
    if (!newDate || newDate === appt.date) return; // no real change, or somehow blank -- nothing to write
    changeBtn.disabled = true;
    try {
      const res = await fetch(UPDATE_APPOINTMENT_DATE_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone, email, slot: appt.slot, newDate }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      // Fall through to the re-render below regardless -- it will just
      // show the OLD date again if the write actually failed, which is an
      // honest reflection of the Sheet's real state rather than a
      // silently-wrong optimistic update.
    }
    refreshAndRerenderAppointments();
  });

  const cancelBtn = document.createElement("button");
  cancelBtn.type = "button";
  cancelBtn.className = "btn-small btn-danger";
  cancelBtn.textContent = "Cancel Viewing";
  cancelBtn.addEventListener("click", async () => {
    if (!confirm(`Cancel your viewing at ${appt.address} on ${formatAppointmentDate(appt.date)}?`)) return;
    cancelBtn.disabled = true;
    try {
      const res = await fetch(CANCEL_APPOINTMENT_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone, email, slot: appt.slot }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
    } catch (err) {
      // Same honest-reflection reasoning as Change Date above.
    }
    refreshAndRerenderAppointments();
  });

  actions.appendChild(changeBtn);
  actions.appendChild(datePicker);
  actions.appendChild(cancelBtn);
  banner.appendChild(actions);
  return banner;
}

// ---------- Admin bulk activity: appointments + favorites (2026-08-29) ----------
// Aaron's own request, admin-only: small badges on every card (opposite
// the heart) showing how many people have scheduled a viewing and/or
// favorited it, plus who/when/contact-info on the detail page for both.
// Entirely separate from MY_APPOINTMENTS above -- this is the bulk,
// all-visitors view, only ever fetched once a verified admin token exists,
// never for a regular visitor. One request covers both datasets (see
// admin/worker.js job 6) since they come from the same underlying rows.
// Admin search (Aaron 2026-11-21: "When in admin mode, have the search bar
// search anything on the sheet row"). The worker sends each listing's whole
// Sheet row as one lowercased string, private columns included, so it is
// fetched only with Aaron's sign-in and kept in memory only (never stored).
let ADMIN_SEARCH_INDEX = null;
async function refreshAdminSearchIndex() {
  const box = document.getElementById("search-box");
  const token = getStoredAdminToken();
  if (!token) {
    ADMIN_SEARCH_INDEX = null;
    if (box) box.placeholder = "Search";
    return;
  }
  try {
    const res = await fetch(`${ADMIN_API_URL}/admin/search-index`, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) return;
    const data = await res.json();
    ADMIN_SEARCH_INDEX = data.index || null;
    if (box) box.placeholder = "Search anything in the Sheet (admin)";
    if (box && box.value.trim()) refreshCardGridAndMap();
  } catch (e) {
    // plain address search still works
  }
}

async function refreshAdminActivity() {
  refreshAdminSearchIndex();
  const token = getStoredAdminToken();
  if (!token) {
    ADMIN_APPOINTMENTS_BY_ADDRESS = {};
    ADMIN_ALL_APPOINTMENTS_BY_ADDRESS = {};
    ADMIN_FAVORITES_BY_ADDRESS = {};
    ADMIN_LOCKBOX_BY_ADDRESS = {};
    return;
  }
  try {
    const res = await fetch(ADMIN_ACTIVITY_ENDPOINT, { headers: { Authorization: `Bearer ${token}` } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const today = localTodayISO();

    const groupedAppts = {};
    const groupedAllAppts = {};
    for (const appt of data.appointments || []) {
      // ADMIN_ALL_APPOINTMENTS_BY_ADDRESS, added 2026-09-12 -- the
      // Appointments tab's own Past section (below) needs genuinely
      // past-dated appointments too, which this loop otherwise discards
      // for the property-card badge's sake (that one's correctly
      // upcoming-only, unchanged).
      (groupedAllAppts[appt.address] = groupedAllAppts[appt.address] || []).push(appt);
      if (appt.date < today) continue; // only count/show upcoming, matching the visitor-facing definition
      (groupedAppts[appt.address] = groupedAppts[appt.address] || []).push(appt);
    }
    for (const list of Object.values(groupedAppts)) list.sort((a, b) => a.date.localeCompare(b.date));
    for (const list of Object.values(groupedAllAppts)) list.sort((a, b) => a.date.localeCompare(b.date));
    ADMIN_APPOINTMENTS_BY_ADDRESS = groupedAppts;
    ADMIN_ALL_APPOINTMENTS_BY_ADDRESS = groupedAllAppts;

    // Favorites have no date to filter by -- an unfavorite just removes
    // the entry entirely, so everything returned is, by definition, a
    // currently-active favorite.
    const groupedFavs = {};
    for (const fav of data.favorites || []) {
      (groupedFavs[fav.address] = groupedFavs[fav.address] || []).push(fav);
    }
    ADMIN_FAVORITES_BY_ADDRESS = groupedFavs;
    ADMIN_LOCKBOX_BY_ADDRESS = data.lockboxByAddress || {};
  } catch (err) {
    ADMIN_APPOINTMENTS_BY_ADDRESS = {};
    ADMIN_ALL_APPOINTMENTS_BY_ADDRESS = {};
    ADMIN_FAVORITES_BY_ADDRESS = {};
    ADMIN_LOCKBOX_BY_ADDRESS = {};
  }
}

// Public "most popular" sort data, added 2026-08-29 per Aaron's direct
// request -- fetched for EVERY visitor, not just admin (see
// FAVORITE_COUNTS_ENDPOINT's own comment for why this is safe/separate
// from the admin-only bulk view above: bare counts only, no identity).
async function refreshFavoriteCounts() {
  try {
    const res = await fetch(FAVORITE_COUNTS_ENDPOINT);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    FAVORITE_COUNTS = data.counts || {};
  } catch (err) {
    // Best-effort -- a failed fetch just means "Most popular" sorts as if
    // every listing had 0 favorites (a stable, harmless fallback), not a
    // visitor-facing error.
    FAVORITE_COUNTS = {};
  }
}

// Added 2026-08-29 per Aaron's request -- once someone's uploaded an ID,
// they shouldn't have to re-upload the same file to book a second (or
// third...) appointment in the same visit. In-memory only (a plain JS
// variable, not localStorage -- File/Blob objects can't be serialized into
// storage anyway, and Aaron's own framing was specifically "without
// reloading," so losing this on an actual page reload is expected, not a
// gap). Re-applied to the file input via the DataTransfer API, which is
// the real, standards-based way to programmatically set an <input
// type="file">'s selected files -- legitimate here since the File object
// itself always originated from a genuine prior user gesture (they picked
// it once via the OS file/photo picker), not fabricated or read from disk
// without their action.
let lastUploadedIdPhoto = null;

// Added 2026-09-03 -- whether /my-info reported an ID already on file
// server-side (set in prefillGetStartedContactFields). Distinct from
// lastUploadedIdPhoto: that one tracks a fresh pick made THIS session,
// this one reflects a real, already-confirmed upload from any prior
// session/device (an earlier booking, or a direct My Info upload).
let serverIdOnFile = false;

// Extended 2026-09-03 to also reflect a server-confirmed ID (not just a
// same-session pick) and to toggle whether a fresh photo is actually
// required -- a returning visitor who already has one on file shouldn't
// be forced to re-upload just to book another viewing. A fresh pick
// always takes visual priority over the server-known one (it's more
// current), but either one alone is enough to satisfy the requirement.
function updateIdPhotoStatus() {
  const el = document.getElementById("get-started-id-status");
  const input = document.getElementById("get-started-id-photo");
  if (!el || !input) return;
  if (lastUploadedIdPhoto) {
    el.textContent = `✓ ID on file: ${lastUploadedIdPhoto.name}`;
    el.classList.remove("hidden");
  } else if (serverIdOnFile) {
    el.textContent = "✓ ID already on file from a previous visit";
    el.classList.remove("hidden");
  } else {
    el.textContent = "";
    el.classList.add("hidden");
  }
  input.required = !lastUploadedIdPhoto && !serverIdOnFile;
}

function initGetStartedForm() {
  const form = document.getElementById("get-started-form");
  const status = document.getElementById("get-started-status");
  const idPhotoInput = document.getElementById("get-started-id-photo");

  // Track whatever the visitor actually picks, whether that's their first
  // upload or a deliberate swap to a different file for a second buyer --
  // a fresh manual selection always wins and becomes the new "remembered"
  // one going forward.
  idPhotoInput.addEventListener("change", () => {
    lastUploadedIdPhoto = idPhotoInput.files[0] || null;
    updateIdPhotoStatus();
  });

  // Prefill from whatever this browser already gave at the gate -- still
  // editable, in case something's wrong or a different buyer is using the
  // same device.
  prefillGetStartedContactFields();
  renderMyAppointmentCards();

  // Rebuilt 2026-08-29 as a closed <select> -- see buildDateOptions()'s own
  // comment for why (several mobile browsers ignore <input type="date">'s
  // min=/max= and show a full native calendar regardless). No min/max/
  // re-validation logic needed anymore: the dropdown's own option list IS
  // the valid range, an out-of-range value simply doesn't exist to pick.
  // Populated once here, at init, same as this whole function only runs
  // once -- not repopulated per tab-visit like the property dropdown below,
  // since doing so would also reset any date the visitor already picked.
  // A theoretical edge case this doesn't cover: a page left open across a
  // real midnight would keep showing a now-stale "Today" as an option --
  // low-stakes (worst case, the visitor picks a date that's already
  // trivially just today or a day off) and not worth the UX cost of
  // silently clearing a real in-progress selection to close it.
  const dateSelect = document.getElementById("get-started-date");
  for (const { value, label } of buildDateOptions()) {
    const opt = document.createElement("option");
    opt.value = value;
    opt.textContent = label;
    dateSelect.appendChild(opt);
  }

  populateGetStartedPropertyDropdown();

  // "Booked!" confirmation popup, added 2026-08-29 per Aaron's direct
  // request -- wired once here (initGetStartedForm only ever runs once,
  // see the bottom init sequence), shown on every successful submission
  // via showBookingConfirmPopup() below.
  document.getElementById("booking-confirm-dismiss").addEventListener("click", () => {
    document.getElementById("booking-confirm-popup").classList.add("hidden");
  });

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    // One booking per tap: the button stays off until this upload finishes
    // (Torey Taylor, 2026-11-15: a slow ID upload + extra taps booked the
    // same showing three times).
    if (form.dataset.busy) return;
    form.dataset.busy = "1";
    const submitBtn = form.querySelector('button[type="submit"]');
    if (submitBtn) submitBtn.disabled = true;
    status.textContent = "Uploading...";
    try {
      const res = await fetch(UPLOAD_ID_ENDPOINT, { method: "POST", body: new FormData(form) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      status.textContent = "Thanks! We've got your info and ID on file.";
      document.getElementById("booking-confirm-popup").classList.remove("hidden");
      form.reset();
      prefillGetStartedContactFields(); // reset() above wipes the prefilled contact fields too -- put them back
      // reset() also clears the file input -- re-apply the same ID photo
      // via DataTransfer so the next appointment doesn't need it re-picked.
      if (lastUploadedIdPhoto) {
        const dt = new DataTransfer();
        dt.items.add(lastUploadedIdPhoto);
        idPhotoInput.files = dt.files;
      }
      updateIdPhotoStatus();
      refreshAndRerenderAppointments(); // show the just-created appointment immediately, on this card and everywhere else it appears
    } catch (err) {
      status.textContent = "Something went wrong -- please try again, or call/text us at 618-418-4180.";
    } finally {
      delete form.dataset.busy;
      if (submitBtn) submitBtn.disabled = false;
    }
  });
}

// ---------- tab nav ----------
// Three separate nav instances now share the same tab set (top-tabs on wide
// screens, bottom-nav always, drawer on narrow screens) -- see the
// responsive-masthead rework, 2026-08-21. All three use the same .nav-btn
// class/data-tab convention, so switching tabs has to sync "active" across
// ALL instances with a matching data-tab, not just whichever one was
// physically clicked (otherwise e.g. a bottom-nav tap wouldn't be reflected
// if the viewport is later resized wide enough to show the top-tabs row).
const TAB_LABELS = {
  properties: "HOMES", steps: "HOW IT WORKS", approved: "APPROVED!",
  "get-started": "MY SHOWINGS", favorites: "MY FAVORITES", "my-info": "MY INFO",
  buyers: "BUYERS", appointments: "APPOINTMENTS", templates: "TEXT TEMPLATES",
};

function activateTab(tabName) {
  document.querySelectorAll(".nav-btn").forEach((b) => {
    b.classList.toggle("active", b.dataset.tab === tabName);
  });
  document.querySelectorAll(".tab-panel").forEach((p) => p.classList.add("hidden"));
  const panel = document.getElementById(`tab-${tabName}`);
  if (panel) panel.classList.remove("hidden");
  document.getElementById("mobile-current-tab").textContent = TAB_LABELS[tabName] || tabName.toUpperCase();
  if (tabName === "properties") backToList();
  // Re-render on every visit, not just once at load, so a heart tapped
  // from the Homes/detail views elsewhere in the app shows up immediately
  // -- and so a property picked via "Schedule a Viewing" (which calls
  // activateTab("get-started") itself) gets the dropdown pre-selected.
  if (tabName === "favorites") renderFavoritesGrid();
  // Also re-run the contact-field prefill here, not just from the gate's
  // own submit handler -- a cheap, idempotent defensive re-sync so this
  // tab always reflects the freshest gate values no matter how it was
  // reached, rather than depending on exactly one call site staying correct.
  if (tabName === "get-started") { populateGetStartedPropertyDropdown(); prefillGetStartedContactFields(); renderMyAppointmentCards(); }
  if (tabName === "my-info") refreshMyInfoTab();
  if (tabName === "buyers") loadBuyers();
  // Also loads buyers now (2026-09-12), not just the activity/appointments
  // fetch -- the new Past-Appointments split needs each buyer's own
  // "shown" list (BUYERS_CACHE) to tell whether a still-upcoming-dated
  // appointment has already been manually marked done.
  // Returns the pending fetch+render promise for "appointments" specifically
  // (undefined for every other tab) -- added 2026-09-16 so
  // goToAppointmentFromBuyer below can chain its own scroll-to-card onto
  // the SAME render this call already kicks off, instead of triggering a
  // second redundant fetch of its own.
  let pending;
  if (tabName === "appointments") {
    pending = Promise.all([refreshAdminActivity(), loadBuyers()]).then(renderAppointmentsOverview);
  }
  if (tabName === "templates") loadTextTemplates();
  closeDrawer();
  return pending;
}

function initNav() {
  // [data-tab] added 2026-08-29 -- the new persistent "Download App" menu
  // items (see initInstallUI) reuse the .nav-btn class for visual
  // consistency but aren't tabs at all, and have no data-tab attribute.
  // Every real tab button already has one, so this scopes the selector
  // without changing behavior for any of them.
  document.querySelectorAll(".nav-btn[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => activateTab(btn.dataset.tab));
  });
}

// ---------- mobile drawer ----------
function openDrawer() {
  document.getElementById("nav-drawer").classList.remove("hidden");
  document.getElementById("nav-drawer-backdrop").classList.remove("hidden");
}
function closeDrawer() {
  document.getElementById("nav-drawer").classList.add("hidden");
  document.getElementById("nav-drawer-backdrop").classList.add("hidden");
}
function initDrawer() {
  document.getElementById("hamburger-btn").addEventListener("click", openDrawer);
  document.getElementById("nav-drawer-backdrop").addEventListener("click", closeDrawer);
}

// ---------- My Info tab (added 2026-09-02) ----------
// Deliberately fetches fresh from the server every time this tab is
// visited (see activateTab's own call site above), never trusting a
// cached copy -- same "always re-check, never assume localStorage is
// still current" discipline already applied elsewhere in this file (the
// appointment banner, the filter-sync). Wiring (initMyInfoUI) happens once
// at load; refreshMyInfoTab() is what actually re-fetches/re-renders on
// every visit.
function initMyInfoUI() {
  document.getElementById("my-info-save-name-btn").addEventListener("click", async () => {
    // phone added 2026-09-14, now the PRIMARY identity -- see
    // fetchMyInfo's own comment.
    const email = localStorage.getItem(GATE_EMAIL_STORAGE_KEY);
    const phone = localStorage.getItem(GATE_PHONE_STORAGE_KEY);
    const name = document.getElementById("my-info-name").value.trim();
    const status = document.getElementById("my-info-name-status");
    if (!phone && !email) return;
    if (!name) return;
    status.textContent = "Saving...";
    try {
      const res = await fetch(`${ADMIN_API_URL}/update-name`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone, email, name }),
      });
      status.textContent = res.ok ? "Saved!" : "Something went wrong -- please try again.";
    } catch (e) {
      status.textContent = "Something went wrong -- please try again.";
    }
  });

  document.getElementById("my-info-change-phone-btn").addEventListener("click", () => {
    document.getElementById("my-info-change-phone-form").classList.remove("hidden");
  });

  // Reuses the exact same POST /request-phone-change built for the
  // phone-backfill/verified-change flow -- no new backend logic needed
  // here, this is just a second real UI entry point into that same,
  // already-verified-live endpoint.
  document.getElementById("my-info-send-code-btn").addEventListener("click", async () => {
    // phone (current, PRIMARY identity) is distinct from newPhone (the
    // value being requested) -- see fetchMyInfo's own comment.
    const email = localStorage.getItem(GATE_EMAIL_STORAGE_KEY);
    const phone = localStorage.getItem(GATE_PHONE_STORAGE_KEY);
    const newPhone = document.getElementById("my-info-new-phone").value.trim();
    const status = document.getElementById("my-info-phone-status");
    if ((!phone && !email) || !newPhone) return;
    status.textContent = "Sending...";
    try {
      const res = await fetch(`${ADMIN_API_URL}/request-phone-change`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone, email, newPhone }),
      });
      const data = await res.json();
      status.textContent = res.ok ? data.message : (data.message || "Something went wrong -- please try again.");
    } catch (e) {
      status.textContent = "Something went wrong -- please try again.";
    }
  });

  // Email-change confirmation, added 2026-09-02 -- same reveal-a-form
  // pattern as Change Phone Number above, but posts to
  // POST /request-email-change (confirmed via a text to the visitor's
  // EXISTING phone, not email -- see that endpoint's own comment).
  document.getElementById("my-info-change-email-btn").addEventListener("click", () => {
    document.getElementById("my-info-change-email-form").classList.remove("hidden");
  });

  document.getElementById("my-info-send-email-code-btn").addEventListener("click", async () => {
    // phone added 2026-09-14, preferred for finding the requester's row
    // (see fetchMyInfo's own comment) -- email itself stays required, this
    // flow inherently needs a real current-email value to move away from.
    const email = localStorage.getItem(GATE_EMAIL_STORAGE_KEY);
    const phone = localStorage.getItem(GATE_PHONE_STORAGE_KEY);
    const newEmail = document.getElementById("my-info-new-email").value.trim();
    const status = document.getElementById("my-info-email-status");
    if (!email || !newEmail) return;
    status.textContent = "Sending...";
    try {
      const res = await fetch(`${ADMIN_API_URL}/request-email-change`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone, email, newEmail }),
      });
      const data = await res.json();
      status.textContent = res.ok ? data.message : (data.message || "Something went wrong -- please try again.");
    } catch (e) {
      status.textContent = "Something went wrong -- please try again.";
    }
  });

  // Primary buyer's own ID, added 2026-09-03 -- closes the last real gap
  // from Aaron's original "My Info" scope ask. Same immediate-upload-on-
  // select pattern as the co-buyer ID fields below.
  document.getElementById("my-info-id-photo").addEventListener("change", async (evt) => {
    // phone added 2026-09-14, now the PRIMARY identity -- see
    // fetchMyInfo's own comment.
    const email = localStorage.getItem(GATE_EMAIL_STORAGE_KEY);
    const phone = localStorage.getItem(GATE_PHONE_STORAGE_KEY);
    const file = evt.target.files && evt.target.files[0];
    const status = document.getElementById("my-info-id-upload-status");
    if ((!phone && !email) || !file) return;
    status.textContent = "Uploading...";
    try {
      const form = new FormData();
      form.append("phone", phone || "");
      form.append("email", email || "");
      form.append("idPhoto", file);
      const res = await fetch(`${ADMIN_API_URL}/upload-my-id`, { method: "POST", body: form });
      const data = await res.json();
      if (res.ok) {
        status.textContent = "Saved!";
        refreshMyInfoTab(); // re-pull so the new thumbnail actually shows
      } else {
        status.textContent = data.message || "Something went wrong -- please try again.";
      }
    } catch (e) {
      status.textContent = "Something went wrong -- please try again.";
    }
  });

  // Additional Buyers (co-buyers), added 2026-09-02 -- same wiring pattern
  // for both slots, driven by a small helper rather than duplicating the
  // listener code twice, since the two blocks are otherwise identical.
  [1, 2].forEach((slot) => {
    document.getElementById(`my-info-cobuyer${slot}-save-btn`).addEventListener("click", async () => {
      // phone (the PRIMARY visitor's own identity) is distinct from
      // coBuyerPhone below (the co-buyer's own phone being saved) -- see
      // fetchMyInfo's own comment.
      const email = localStorage.getItem(GATE_EMAIL_STORAGE_KEY);
      const phone = localStorage.getItem(GATE_PHONE_STORAGE_KEY);
      const name = document.getElementById(`my-info-cobuyer${slot}-name`).value.trim();
      const coBuyerEmail = document.getElementById(`my-info-cobuyer${slot}-email`).value.trim();
      const coBuyerPhone = document.getElementById(`my-info-cobuyer${slot}-phone`).value.trim();
      const status = document.getElementById(`my-info-cobuyer${slot}-status`);
      if ((!phone && !email) || !name) return;
      status.textContent = "Saving...";
      try {
        const res = await fetch(`${ADMIN_API_URL}/update-co-buyer`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ phone, email, slot, name, coBuyerEmail, coBuyerPhone }),
        });
        status.textContent = res.ok ? "Saved!" : "Something went wrong -- please try again.";
      } catch (e) {
        status.textContent = "Something went wrong -- please try again.";
      }
    });

    // ID upload fires immediately on file selection -- unlike the primary
    // buyer's ID (bundled into the larger Showings form submit), a
    // co-buyer's ID here has no surrounding form to submit alongside, so
    // there's nothing to wait for.
    document.getElementById(`my-info-cobuyer${slot}-id-photo`).addEventListener("change", async (evt) => {
      // phone added 2026-09-14, now the PRIMARY identity -- see
      // fetchMyInfo's own comment.
      const email = localStorage.getItem(GATE_EMAIL_STORAGE_KEY);
      const phone = localStorage.getItem(GATE_PHONE_STORAGE_KEY);
      const file = evt.target.files && evt.target.files[0];
      const status = document.getElementById(`my-info-cobuyer${slot}-id-status`);
      if ((!phone && !email) || !file) return;
      status.textContent = "Uploading...";
      try {
        const form = new FormData();
        form.append("phone", phone || "");
        form.append("email", email || "");
        form.append("slot", String(slot));
        form.append("idPhoto", file);
        const res = await fetch(`${ADMIN_API_URL}/upload-co-buyer-id`, { method: "POST", body: form });
        const data = await res.json();
        if (res.ok) {
          status.textContent = "Saved!";
          refreshMyInfoTab(); // re-pull so the new thumbnail actually shows
        } else {
          status.textContent = data.message || "Something went wrong -- please try again.";
        }
      } catch (e) {
        status.textContent = "Something went wrong -- please try again.";
      }
    });
  });
}

// Added 2026-09-06, replacing a plain <img src="${ADMIN_API_URL}/id-photo?email=...">
// assignment. Browsers can only ever GET an <img src> -- there's no way to
// POST from one -- but /id-photo moved to POST-with-body the same day (gate-check
// flagged the email/coBuyerSlot living in the URL, same as my-info/my-appointments
// above). So this fetches the photo itself via POST, then hands the image
// bytes to the <img> as a local blob: URL instead of pointing it at the
// endpoint directly. Revokes the previous blob: URL first (if any) so
// repeated tab refreshes don't leak memory.
// phone added 2026-09-14, now the PRIMARY identity -- see fetchMyInfo's
// own comment.
async function loadIdPhotoThumbnail(imgEl, phone, email, coBuyerSlot) {
  const prevUrl = imgEl.dataset.blobUrl;
  if (prevUrl) URL.revokeObjectURL(prevUrl);
  imgEl.removeAttribute("src");
  delete imgEl.dataset.blobUrl;
  try {
    const res = await fetch(`${ADMIN_API_URL}/id-photo`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(coBuyerSlot ? { phone, email, coBuyerSlot } : { phone, email }),
    });
    if (!res.ok) return; // no ID on file / server hiccup -- leave the <img> blank rather than break the tab
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    imgEl.dataset.blobUrl = objectUrl;
    imgEl.src = objectUrl;
  } catch (e) {
    // Network hiccup -- same "leave it blank" fallback as the res.ok check above.
  }
}

async function refreshMyInfoTab() {
  // phone added 2026-09-14, now the PRIMARY identity -- see fetchMyInfo's
  // own comment. "Gated at all" now checks either, since both are always
  // set together at gate time in practice.
  const email = localStorage.getItem(GATE_EMAIL_STORAGE_KEY);
  const phone = localStorage.getItem(GATE_PHONE_STORAGE_KEY);
  const notGated = document.getElementById("my-info-not-gated");
  const content = document.getElementById("my-info-content");
  if (!phone && !email) {
    notGated.classList.remove("hidden");
    content.classList.add("hidden");
    return;
  }
  notGated.classList.add("hidden");
  content.classList.remove("hidden");

  const data = await fetchMyInfo(phone, email);
  if (data && data.staleIdentity) return handleStaleIdentity();
  if (!data) return; // network hiccup -- leave fields as they were rather than blank them out

  document.getElementById("my-info-name").value = data.name || "";
  document.getElementById("my-info-email").value = data.email || "";
  document.getElementById("my-info-phone").value = data.phone || "";
  // Reset the change-phone/change-email forms + statuses on every fresh
  // visit, so a stale "Sending..." or a previous session's revealed form
  // doesn't linger across tab switches.
  document.getElementById("my-info-change-phone-form").classList.add("hidden");
  document.getElementById("my-info-new-phone").value = "";
  document.getElementById("my-info-change-email-form").classList.add("hidden");
  document.getElementById("my-info-new-email").value = "";
  document.getElementById("my-info-name-status").textContent = "";
  document.getElementById("my-info-phone-status").textContent = "";
  document.getElementById("my-info-email-status").textContent = "";
  document.getElementById("my-info-id-upload-status").textContent = "";
  document.getElementById("my-info-id-photo").value = "";

  const hasId = document.getElementById("my-info-id-has-file");
  const missingId = document.getElementById("my-info-id-missing");
  if (data.idOnFile) {
    hasId.classList.remove("hidden");
    missingId.classList.add("hidden");
    loadIdPhotoThumbnail(document.getElementById("my-info-id-thumbnail"), phone, email, null);
  } else {
    hasId.classList.add("hidden");
    missingId.classList.remove("hidden");
  }

  // Additional Buyers -- data.coBuyers is [slot1, slot2], each either null
  // (nothing saved yet) or {name, email, phone, idOnFile}.
  const coBuyers = data.coBuyers || [null, null];
  // Accordion starts collapsed for the majority with no co-buyer, but
  // auto-expands here when one's already saved -- collapsing on a returning
  // buyer would hide their own real data, not just an empty invitation.
  const savedCount = coBuyers.filter((co) => co && co.name).length;
  const cobuyerToggle = document.getElementById("cobuyer-accordion-toggle");
  const cobuyerWrap = document.getElementById("cobuyer-accordion-wrap");
  const cobuyerLabel = document.getElementById("cobuyer-accordion-label");
  if (cobuyerToggle && cobuyerWrap) {
    cobuyerWrap.classList.toggle("hidden", savedCount === 0);
    cobuyerToggle.classList.toggle("expanded", savedCount > 0);
  }
  if (cobuyerLabel) {
    cobuyerLabel.textContent = savedCount > 0 ? `Additional Buyers (${savedCount} added)` : "Additional Buyers";
  }
  [1, 2].forEach((slot) => {
    const co = coBuyers[slot - 1];
    document.getElementById(`my-info-cobuyer${slot}-name`).value = (co && co.name) || "";
    document.getElementById(`my-info-cobuyer${slot}-email`).value = (co && co.email) || "";
    document.getElementById(`my-info-cobuyer${slot}-phone`).value = (co && co.phone) || "";
    document.getElementById(`my-info-cobuyer${slot}-status`).textContent = "";
    document.getElementById(`my-info-cobuyer${slot}-id-status`).textContent = "";
    document.getElementById(`my-info-cobuyer${slot}-id-photo`).value = "";

    const coHasId = document.getElementById(`my-info-cobuyer${slot}-id-has-file`);
    if (co && co.idOnFile) {
      coHasId.classList.remove("hidden");
      loadIdPhotoThumbnail(document.getElementById(`my-info-cobuyer${slot}-id-thumbnail`), phone, email, String(slot));
    } else {
      coHasId.classList.add("hidden");
    }
  });
}

// ---------- filter count badge ----------
// Counts active FILTER dimensions only (status/down/monthly/beds/area) --
// sort is an ordering preference, not a filter, and deliberately excluded
// per the same "sort is separate from filter" split as the UI itself.
function activeFilterCount() {
  let n = 0;
  if (filterState.status !== "Available") n++; // "Available" is the default/baseline again, not "Any"
  if (filterState.down) n++;
  if (filterState.monthly) n++;
  if (filterState.beds) n++;
  if (filterState.area.length > 0) n++;
  return n;
}
function updateFilterBadge() {
  const n = activeFilterCount();
  const badge = document.getElementById("filter-badge");
  badge.textContent = n;
  badge.classList.toggle("hidden", n === 0);
}

// ---------- shareable filter links ----------
// Encodes filterState (+ the free-text search box) into the URL query string
// so "Copy link to these results" produces a link that reproduces the same
// view when opened fresh, without needing any backend/state storage.
function applyFilterStateToControls() {
  document.getElementById("f-status").value = filterState.status;
  document.getElementById("f-sort").value = filterState.sort;
  document.getElementById("f-down").value = filterState.down || "";
  document.getElementById("f-monthly").value = filterState.monthly || "";
  document.getElementById("f-beds").value = filterState.beds || "";
  document.querySelectorAll("#area-checkboxes input[type=checkbox]").forEach((cb) => {
    cb.checked = filterState.area.includes(cb.value);
  });
}

// Renamed from restoreFilterStateFromUrl() 2026-09-17 -- now tries the URL
// first (an explicit shared link's intent, e.g. from copyResultsLink(),
// should always win) and falls back to this visitor's own last-saved
// filters in localStorage when the URL is bare. Only true page defaults
// (nothing in either place -- a genuinely first-ever visit) fall through
// to filterState's own hardcoded initial value.
function restoreFilterState() {
  const params = new URLSearchParams(window.location.search);
  if ([...params.keys()].length > 0) {
    filterState = {
      status: params.get("status") || "Available",
      sort: params.get("sort") || "recent",
      down: parseFloat(params.get("down")) || null,
      monthly: parseFloat(params.get("monthly")) || null,
      beds: parseInt(params.get("beds"), 10) || null,
      area: params.get("area") ? params.get("area").split(",") : [],
    };
    if (params.get("q")) document.getElementById("search-box").value = params.get("q");
    applyFilterStateToControls();
    return;
  }
  try {
    const saved = JSON.parse(localStorage.getItem(FILTER_STORAGE_KEY) || "null");
    if (saved) {
      filterState = {
        status: saved.status || "Available",
        sort: saved.sort || "recent",
        down: saved.down ?? null,
        monthly: saved.monthly ?? null,
        beds: saved.beds ?? null,
        area: Array.isArray(saved.area) ? saved.area : [],
      };
      if (saved.q) document.getElementById("search-box").value = saved.q;
      applyFilterStateToControls();
    }
  } catch {
    // Malformed/corrupted localStorage value -- fall through to defaults
    // rather than throw and break page load over a saved preference.
  }
}

function copyResultsLink() {
  const qs = buildFilterUrlParams().toString();
  const url = `${window.location.origin}${window.location.pathname}${qs ? "?" + qs : ""}`;
  const btn = document.getElementById("copy-link-btn");
  const done = () => {
    const original = btn.innerHTML;
    btn.textContent = "✓ Link copied!";
    setTimeout(() => { btn.innerHTML = original; }, 2000);
  };
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(url).then(done).catch(() => window.prompt("Copy this link:", url));
  } else {
    window.prompt("Copy this link:", url);
  }
}

// ---------- wiring ----------
// Filter and Sort are deliberately separate buttons/panels, per Aaron's
// explicit 2026-08-21 request -- opening one closes the other so only one
// dropdown-style panel is ever open at a time.
// Open as a tab with an X (Aaron 2026-12-14): the open button gets .tab-open
// (CSS joins it to the panel's outline) and its icon becomes an X until the
// panel closes. syncSearchTabs() reads the panels, so it is always right.
const SEARCH_TAB_X = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><line x1="6" y1="6" x2="18" y2="18"/><line x1="18" y1="6" x2="6" y2="18"/></svg>';
function syncSearchTabs() {
  for (const [btnId, panelId, label] of [["filter-toggle", "filter-panel", "Filters"], ["sort-toggle", "sort-panel", "Sort"]]) {
    const btn = document.getElementById(btnId), open = !document.getElementById(panelId).classList.contains("hidden");
    const svg = btn.querySelector("svg");
    if (!btn.dataset.icon) btn.dataset.icon = svg.outerHTML;
    if (open !== btn.classList.contains("tab-open")) svg.outerHTML = open ? SEARCH_TAB_X : btn.dataset.icon;
    btn.classList.toggle("tab-open", open);
    btn.setAttribute("aria-expanded", String(open));
    btn.setAttribute("aria-label", open ? `Close ${label.toLowerCase()}` : label);
  }
}
document.getElementById("filter-toggle").addEventListener("click", () => {
  document.getElementById("sort-panel").classList.add("hidden");
  document.getElementById("filter-panel").classList.toggle("hidden");
  syncSearchTabs();
});
document.getElementById("sort-toggle").addEventListener("click", () => {
  document.getElementById("filter-panel").classList.add("hidden");
  document.getElementById("sort-panel").classList.toggle("hidden");
  syncSearchTabs();
});
// Re-renders the card grid, and -- if the map accordion is currently open --
// the map's markers too, so the two never show a different set of listings
// from each other. Used everywhere filterState/search changes.
//
// Also keeps the URL live-synced to the current filter/search/sort state
// (via history.replaceState -- no new history entry, no reload) -- real bug
// fixed here 2026-09-17, reported by a real visitor (Leroy Tyse) whose
// filters "don't stay sticky." Root cause: restoreFilterStateFromUrl()
// already existed and worked fine, but nothing ever kept the URL updated as
// filters changed -- only the explicit "Copy Results Link" button
// (copyResultsLink()) ever wrote to it. So any normal reload/revisit of the
// plain URL (no query string) always fell back to filterState's hardcoded
// defaults, even though the restore mechanism itself was already correct.
// Fixes it by reusing copyResultsLink()'s own param-building (see
// buildFilterUrlParams()) rather than duplicating it.
function refreshCardGridAndMap() {
  renderCardGrid();
  if (isMapAccordionOpen()) renderMapMarkers();
  syncFilterStateToUrl();
}

function buildFilterUrlParams() {
  const params = new URLSearchParams();
  if (filterState.status && filterState.status !== "Available") params.set("status", filterState.status);
  if (filterState.sort && filterState.sort !== "recent") params.set("sort", filterState.sort);
  if (filterState.down) params.set("down", filterState.down);
  if (filterState.monthly) params.set("monthly", filterState.monthly);
  if (filterState.beds) params.set("beds", filterState.beds);
  if (filterState.area.length > 0) params.set("area", filterState.area.join(","));
  const q = document.getElementById("search-box").value.trim();
  if (q) params.set("q", q);
  return params;
}

function syncFilterStateToUrl() {
  const qs = buildFilterUrlParams().toString();
  const url = `${window.location.pathname}${qs ? "?" + qs : ""}`;
  // replaceState, not pushState -- a filter tweak or keystroke isn't a real
  // navigation event; using pushState here would flood the back button with
  // one entry per change instead of the page the visitor actually meant to
  // go back to.
  window.history.replaceState(null, "", url);
  persistFilterStateToLocalStorage();
}

// Cross-visit half of the 2026-09-17 fix -- see FILTER_STORAGE_KEY's own
// comment. Best-effort: localStorage can throw (private browsing, quota,
// disabled storage) -- never let a save failure break filtering itself.
function persistFilterStateToLocalStorage() {
  try {
    localStorage.setItem(
      FILTER_STORAGE_KEY,
      JSON.stringify({ ...filterState, q: document.getElementById("search-box").value.trim() }),
    );
  } catch {
    // Ignore -- see comment above.
  }
}

// Sort applies live on selection, no Apply button -- added 2026-08-29 per
// Aaron's direct request, matching the exact same live-apply pattern the
// filter controls below already use (see applyFiltersFromControls' own
// comment). Deliberately does NOT close sort-panel on change, same reason
// as filters: closing it would hide the dropdown the moment you pick an
// option, which reads as the control vanishing rather than confirming
// the choice.
document.getElementById("f-sort").addEventListener("change", () => {
  filterState.sort = document.getElementById("f-sort").value;
  refreshCardGridAndMap();
});
// Filters apply live as each control changes, per Aaron's 2026-08-22
// request -- no separate Apply button/click anymore. Deliberately does NOT
// close filter-panel on each change (unlike the old Apply flow), so
// adjusting several filters in a row doesn't require reopening the panel
// each time.
function applyFiltersFromControls() {
  filterState.status = document.getElementById("f-status").value;
  filterState.down = parseFloat(document.getElementById("f-down").value) || null;
  filterState.monthly = parseFloat(document.getElementById("f-monthly").value) || null;
  filterState.beds = parseInt(document.getElementById("f-beds").value, 10) || null;
  filterState.area = [...document.querySelectorAll("#area-checkboxes input[type=checkbox]:checked")].map((cb) => cb.value);
  updateFilterBadge();
  refreshCardGridAndMap();
}
document.getElementById("f-status").addEventListener("change", applyFiltersFromControls);
document.getElementById("f-down").addEventListener("change", applyFiltersFromControls);
document.getElementById("f-monthly").addEventListener("change", applyFiltersFromControls);
document.getElementById("f-beds").addEventListener("change", applyFiltersFromControls);
// Event delegation -- area checkboxes are (re)created dynamically by
// renderAreaCheckboxes(), so listening on the container itself (rather than
// each checkbox individually) keeps working regardless of when they were
// (re)generated.
document.getElementById("area-checkboxes").addEventListener("change", applyFiltersFromControls);

document.getElementById("filter-clear").addEventListener("click", () => {
  filterState.status = "Available"; // matches the real default again, per Aaron's 2026-08-22 request
  filterState.down = null;
  filterState.monthly = null;
  filterState.beds = null;
  filterState.area = [];
  applyFilterStateToControls();
  updateFilterBadge();
  refreshCardGridAndMap();
});
document.getElementById("copy-link-btn").addEventListener("click", copyResultsLink);
document.getElementById("search-box").addEventListener("input", refreshCardGridAndMap);
// The X in every search box (homes, Buyers, Appointments; Aaron 2027-01-02):
// empties it and sends the same "input" event typing does, so every listener
// (results, map, saved search, sync) updates as if the text had been deleted.
document.addEventListener("click", (e) => {
  const btn = e.target.closest(".search-clear");
  if (!btn) return;
  const box = btn.parentElement.querySelector('input[type="search"]');
  if (!box) return;
  box.value = "";
  box.dispatchEvent(new Event("input", { bubbles: true }));
  box.focus();
});
document.getElementById("show-map-btn").addEventListener("click", toggleMapAccordion);

// ---------- admin sign-in (Aaron only) ----------
// A small, deliberately unbranded lock icon in the header, not a visible
// "Sign in with Google" button on the public site. Real security is
// enforced server-side (the Worker verifies the token itself on every
// request) -- this is purely UI: whether to show the 5 admin-only fields
// on a listing's detail page, and whether to bother calling the admin API
// at all for a given visitor.
const ADMIN_OAUTH_CLIENT_ID = "74546128016-r0b13a553shc79gae1hf8r42nkd47t3i.apps.googleusercontent.com";
const ADMIN_API_URL = "https://super-frost-1dbb.notactuallyit.workers.dev";
const ADMIN_TOKEN_STORAGE_KEY = "admin_id_token";
// Bulk admin activity (appointments + favorites across all visitors),
// added 2026-08-29 -- see admin/worker.js job 6 (handleAdminActivity).
const ADMIN_ACTIVITY_ENDPOINT = `${ADMIN_API_URL}/admin-activity`;
// Public per-address favorite COUNTS (no auth, no identity) -- see
// admin/worker.js's handleFavoriteCounts, added right alongside
// handleAdminActivity but deliberately a separate, unauthenticated route.
const FAVORITE_COUNTS_ENDPOINT = `${ADMIN_API_URL}/favorite-counts`;

// ---------- Login gate (2026-08-27) ----------
// Same Worker as the admin API above, new route -- no auth needed, this is
// the public lead-capture gate (see admin/worker.js's handleGateLogin).
const GATE_LOGIN_ENDPOINT = `${ADMIN_API_URL}/gate-login`;
// Fire-and-forget raw safety net, added 2026-09-20 -- see
// admin/worker.js's handleGateCapture for the full incident this exists
// to survive (a visitor's real submission never even reached the server,
// due to an Origin/CORS gap the browser enforced before the main request
// could be sent). navigator.sendBeacon() never triggers a CORS preflight
// and the browser never reads its response, so this reaches the server
// and gets logged regardless of any Origin/CORS/Worker-health problem
// that could take down the real gate-login flow -- called separately, not
// as a replacement for it.
const GATE_CAPTURE_ENDPOINT = `${ADMIN_API_URL}/gate-capture`;
const UPLOAD_ID_ENDPOINT = `${ADMIN_API_URL}/upload-id`;
// Appointment scheduling, added 2026-08-29 -- see admin/worker.js's job 5
// for the full design (slots stored as "<address> | <date>" in App:
// Logins columns O-X, read live on every visit, never cached locally).
const MY_APPOINTMENTS_ENDPOINT = `${ADMIN_API_URL}/my-appointments`;
const CANCEL_APPOINTMENT_ENDPOINT = `${ADMIN_API_URL}/cancel-appointment`;
const UPDATE_APPOINTMENT_DATE_ENDPOINT = `${ADMIN_API_URL}/update-appointment-date`;
const GATE_STORAGE_KEY = "iah_gate_passed";
// Added 2026-08-29 alongside visitor filter-sync -- the gate previously
// only stored a bare "passed" flag, with no way to attribute a later
// visit/filter-change back to a specific person. Storing the email too
// (already given voluntarily at gate time) is what makes that possible.
const GATE_EMAIL_STORAGE_KEY = "iah_gate_email";
// Added 2026-08-29 alongside the Get Started page -- that page prefills
// Name/Email/Phone from whatever the visitor already gave at the gate, so
// all three need to be persisted now, not just email.
const GATE_NAME_STORAGE_KEY = "iah_gate_name";
const GATE_PHONE_STORAGE_KEY = "iah_gate_phone";

// Two steps since 2026-10-18 (see the visitor-session block at the top of
// this file): the info form below records the lead exactly as before, then
// the code form trades a texted code for a session token. The gate stays
// up until that token exists -- or Aaron's own admin sign-in does.
const SEND_LOGIN_CODE_ENDPOINT = `${ADMIN_API_URL}/send-login-code`;
const VERIFY_LOGIN_CODE_ENDPOINT = `${ADMIN_API_URL}/verify-login-code`;

function showLoginGate() {
  document.getElementById("gate-name").value = localStorage.getItem(GATE_NAME_STORAGE_KEY) || "";
  document.getElementById("gate-email").value = localStorage.getItem(GATE_EMAIL_STORAGE_KEY) || "";
  document.getElementById("gate-phone").value = localStorage.getItem(GATE_PHONE_STORAGE_KEY) || "";
  document.getElementById("gate-form").classList.remove("hidden");
  document.getElementById("gate-code-form").classList.add("hidden");
  document.getElementById("login-gate").classList.remove("hidden");
}

async function sendLoginCode(phone, statusEl) {
  try {
    const res = await fetch(SEND_LOGIN_CODE_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      // Email lets the Worker say "on file with a different number" instead
      // of looping back to the form (lessons L69).
      body: JSON.stringify({ phone, email: localStorage.getItem(GATE_EMAIL_STORAGE_KEY) || "" }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      statusEl.textContent = data.message || "We couldn't text your code. Please try again, or call/text us at 618-418-4180.";
      return false;
    }
    statusEl.textContent = "";
    return true;
  } catch (err) {
    statusEl.textContent = "We couldn't text your code. Please try again, or call/text us at 618-418-4180.";
    return false;
  }
}

function initLoginGate() {
  const gate = document.getElementById("login-gate");
  const form = document.getElementById("gate-form");
  const status = document.getElementById("gate-status");
  const codeForm = document.getElementById("gate-code-form");
  const codeStatus = document.getElementById("gate-code-status");

  function showCodeStep(phone) {
    const last4 = phone.replace(/\D/g, "").slice(-4);
    document.getElementById("gate-code-prompt").textContent = `We texted a 6-digit code to the number ending in ${last4}.`;
    document.getElementById("gate-code").value = "";
    form.classList.add("hidden");
    codeForm.classList.remove("hidden");
    document.getElementById("gate-code").focus();
  }

  codeForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    const phone = localStorage.getItem(GATE_PHONE_STORAGE_KEY) || "";
    const code = document.getElementById("gate-code").value.replace(/\D/g, "");
    codeStatus.textContent = "Checking...";
    try {
      const res = await fetch(VERIFY_LOGIN_CODE_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone, code }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok || !data.token) {
        codeStatus.textContent = data.message || "That didn't work. Please try again.";
        return;
      }
      localStorage.setItem(SESSION_TOKEN_STORAGE_KEY, data.token);
      localStorage.setItem(SESSION_EXP_STORAGE_KEY, data.expiresAt);
      localStorage.setItem(GATE_STORAGE_KEY, "1");
      // Reload rather than re-run each loader by hand: everything personal
      // (My Info, appointments, favorites sync) already ran once on this
      // page without a session and got refused, so a clean load is simplest.
      location.reload();
    } catch (err) {
      codeStatus.textContent = "Something went wrong -- please try again, or call/text us at 618-418-4180.";
    }
  });
  document.getElementById("gate-code-resend").addEventListener("click", async () => {
    codeStatus.textContent = "Sending...";
    if (await sendLoginCode(localStorage.getItem(GATE_PHONE_STORAGE_KEY) || "", codeStatus)) codeStatus.textContent = "New code sent.";
  });
  document.getElementById("gate-code-back").addEventListener("click", () => {
    codeStatus.textContent = "";
    codeForm.classList.add("hidden");
    form.classList.remove("hidden");
  });

  if (getSessionToken() || getStoredAdminToken()) {
    gate.classList.add("hidden");
  } else {
    showLoginGate();
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = document.getElementById("gate-name").value.trim();
    const email = document.getElementById("gate-email").value.trim();
    const phone = document.getElementById("gate-phone").value.trim();
    const agreed = document.getElementById("gate-agree").checked;
    const honeypot = document.getElementById("gate-hp").value;

    // Bot filled the field only a script would find -- let it "through"
    // without ever telling it it was caught, and without writing a fake
    // row to the Sheet.
    if (honeypot) {
      localStorage.setItem(GATE_STORAGE_KEY, "1");
      gate.classList.add("hidden");
      return;
    }

    // Fire the raw safety-net capture the instant they click submit --
    // deliberately independent of, and before, the real request below.
    // Best-effort: sendBeacon itself can fail to queue (returns false) on
    // some browsers under memory pressure; nothing to do about that here,
    // it's already the last-resort layer.
    try {
      navigator.sendBeacon(GATE_CAPTURE_ENDPOINT, JSON.stringify({ name, email, phone, agreed }));
    } catch (captureErr) {
      // Never let the safety net itself block the real submission.
    }

    status.textContent = "Continuing...";
    try {
      const res = await fetch(GATE_LOGIN_ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, email, phone, agreed }),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      // The lead is saved at this point (RULE-000072). Entry now waits on
      // the texted code -- see the code form handler above.
      localStorage.setItem(GATE_EMAIL_STORAGE_KEY, email);
      localStorage.setItem(GATE_NAME_STORAGE_KEY, name);
      localStorage.setItem(GATE_PHONE_STORAGE_KEY, phone);
      status.textContent = "Texting your code...";
      if (await sendLoginCode(phone, status)) showCodeStep(phone);
    } catch (err) {
      status.textContent = "Something went wrong -- please try again, or call/text us at 618-418-4180.";
    }
  });
}

// ---------- Visitor filter-sync (2026-08-29) ----------
// Keeps each returning visitor's row in App: Logins current -- Last Login
// plus their current search filters and free-text search term -- so Aaron
// can ask Nathan things like "who wants a 3-bed in East St. Louis" and get
// a real, live-queried answer. Writes directly via the Worker, no approval
// gate, no Nathan/LLM involved at all -- this is a routine, no-judgment
// refresh of an already-consented person's own preferences, not a new
// contact being created (that part still goes through the existing
// check-in-and-approve flow untouched). Silently a no-op if this browser
// never actually passed the gate (nothing to attribute the sync to).
const SYNC_VISITOR_ENDPOINT = `${ADMIN_API_URL}/sync-visitor`;

function currentFilterSyncPayload() {
  // phone added 2026-09-14, now the PRIMARY identity -- see fetchMyInfo's
  // own comment.
  return {
    phone: localStorage.getItem(GATE_PHONE_STORAGE_KEY),
    email: localStorage.getItem(GATE_EMAIL_STORAGE_KEY),
    filters: {
      sort: filterState.sort,
      down: filterState.down,
      monthly: filterState.monthly,
      beds: filterState.beds,
      area: filterState.area,
    },
    search: document.getElementById("search-box").value.trim(),
    // Favorites: only this device's taps since the last good sync (the
    // Sheet holds the main list since 2026-11-20). The very first sync on
    // this code also sends the old device list once, which the Worker only
    // adds from, so nothing a buyer saved earlier is lost.
    favoriteChanges: getFavoritePending(),
    ...(localStorage.getItem(FAVORITES_MIGRATED_KEY) ? {} : { favorites: getFavoriteAddresses() }),
    // Added 2026-09-11, same "full list every time" convention.
    viewed: getViewedAddresses(),
  };
}

// One sync at a time (2026-11-20): favorite taps now go as a queue, and two
// overlapping requests could reach the Worker out of order. A sync asked for
// while one is running waits and then runs once with the latest state.
let visitorSyncInFlight = false;
let visitorSyncAgain = false;
function syncVisitorNow() {
  if (visitorSyncInFlight) { visitorSyncAgain = true; return; }
  const payload = currentFilterSyncPayload();
  if (!payload.phone && !payload.email) return; // never passed the gate in this browser -- nothing to attribute this to
  visitorSyncInFlight = true;
  // Best-effort, fire-and-forget -- a missed sync just means slightly
  // stale filter columns until the next one, never a broken page. Never
  // surfaced to the visitor either way.
  const sentChanges = payload.favoriteChanges.length;
  const sentMigration = !!payload.favorites; // the Worker merges this list first, then applies the taps
  fetch(SYNC_VISITOR_ENDPOINT, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  })
    .then((res) => (res.ok ? res.json() : null))
    .then((data) => {
      if (!data || !data.ok || !Array.isArray(data.favorites)) return;
      if (sentMigration) localStorage.setItem(FAVORITES_MIGRATED_KEY, "1");
      if (sentChanges) localStorage.setItem(FAVORITES_PENDING_KEY, JSON.stringify(getFavoritePending().slice(sentChanges)));
      adoptServerFavorites(data.favorites);
    })
    .catch(() => {})
    .finally(() => {
      visitorSyncInFlight = false;
      if (visitorSyncAgain) { visitorSyncAgain = false; syncVisitorNow(); }
    });
}

function initVisitorSync() {
  // phone added 2026-09-14, now the PRIMARY identity -- see fetchMyInfo's
  // own comment. Checking either here since both are always set together
  // at gate time in practice.
  if (!localStorage.getItem(GATE_PHONE_STORAGE_KEY) && !localStorage.getItem(GATE_EMAIL_STORAGE_KEY)) return;

  // Once on load -- covers "just opened the app," updating Last Login even
  // if they don't touch a single filter this visit.
  syncVisitorNow();

  // Debounced on every filter/search change -- these already fire live per
  // keystroke/click (see applyFiltersFromControls and the search-box
  // "input" listener), which would mean a request per keystroke without
  // this. 1.5s of no further changes before actually sending.
  let debounceTimer = null;
  const scheduleSync = () => {
    clearTimeout(debounceTimer);
    debounceTimer = setTimeout(syncVisitorNow, 1500);
  };
  document.getElementById("f-sort").addEventListener("change", scheduleSync);
  document.getElementById("f-status").addEventListener("change", scheduleSync);
  document.getElementById("f-down").addEventListener("change", scheduleSync);
  document.getElementById("f-monthly").addEventListener("change", scheduleSync);
  document.getElementById("f-beds").addEventListener("change", scheduleSync);
  document.querySelectorAll("#area-checkboxes input[type=checkbox]").forEach((cb) => cb.addEventListener("change", scheduleSync));
  document.getElementById("search-box").addEventListener("input", scheduleSync);
}

function decodeJwtPayload(token) {
  try {
    const b64 = token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/");
    const json = decodeURIComponent(
      atob(b64).split("").map((c) => "%" + c.charCodeAt(0).toString(16).padStart(2, "0")).join("")
    );
    return JSON.parse(json);
  } catch (e) {
    return null;
  }
}

// Client-side expiry check only -- purely for UI (don't bother calling the
// admin API with a token we can already tell is stale). The Worker itself
// re-verifies the token independently on every request regardless; this
// check is never the actual security boundary.
function getStoredAdminToken() {
  const raw = localStorage.getItem(ADMIN_TOKEN_STORAGE_KEY);
  if (!raw) return null;
  const payload = decodeJwtPayload(raw);
  if (!payload || !payload.exp || payload.exp * 1000 < Date.now()) {
    localStorage.removeItem(ADMIN_TOKEN_STORAGE_KEY);
    return null;
  }
  return raw;
}

function updateAdminButtonState() {
  const btn = document.getElementById("admin-login-btn");
  const logoutBtn = document.getElementById("admin-logout-btn");
  const signedIn = !!getStoredAdminToken();
  btn.classList.toggle("signed-in", signedIn);
  logoutBtn.classList.toggle("hidden", !signedIn);
  const viewAsMenuBtn = document.getElementById("admin-view-as-btn");
  if (viewAsMenuBtn) viewAsMenuBtn.classList.toggle("hidden", !signedIn);
  // Buyers/Appointments tabs, added 2026-09-11 -- admin-only, same signedIn check.
  // "-bottom" ids added 2026-09-13 (footer copies, see index.html).
  for (const id of ["nav-buyers-top", "nav-buyers-drawer", "nav-buyers-bottom", "nav-appointments-top", "nav-appointments-drawer", "nav-appointments-bottom", "nav-templates-top", "nav-templates-drawer", "nav-templates-bottom"]) {
    const el = document.getElementById(id);
    if (el) el.classList.toggle("hidden", !signedIn);
  }
  // Footer decluttering, added 2026-09-13 per Aaron's direct request:
  // while signed in as admin, the FOOTER shows just Homes/Buyers/
  // Appointments -- the buyer-facing tabs stay reachable via .nav-drawer
  // (unaffected by this), just hidden from the footer's own row so it
  // isn't cluttered with tabs Aaron doesn't use while working the admin
  // view. Reverts the moment signedIn goes false (sign-out), same single
  // toggle either way.
  document.querySelectorAll(".bottom-nav-buyer-tab").forEach((el) => {
    el.classList.toggle("hidden", signedIn);
  });
  // Same decluttering extended to .top-tabs 2026-09-15 per Aaron's direct
  // follow-up ("in the upper menu in landscape mode, please remove all
  // the tabs, except for Homes buyers and appointments when I'm logged in
  // as an admin") -- .top-tabs is the "upper menu" he means: it's only
  // ever the visible nav (vs. the hamburger+drawer) on wider/landscape
  // viewports (see the @media max-width:700px rule in style.css), so
  // hiding these here naturally has no effect at all in portrait, where
  // .top-tabs itself isn't shown -- no separate orientation check needed.
  // .nav-drawer keeps every tab regardless (it's the ONLY nav surface at
  // all in portrait, admin or not, so it can't lose tabs the way the
  // always-visible footer and the landscape-only top bar can).
  document.querySelectorAll(".top-tabs-buyer-tab").forEach((el) => {
    el.classList.toggle("hidden", signedIn);
  });
}

// See the initialize() call's own comment (initAdminUI) for the full
// reasoning -- this is the "stay signed in while the tab is open" half of
// that fix. Guarded against double-starting (initAdminUI only ever calls
// this once per real page load today, but cheap insurance against that
// changing later).
let adminTokenRefreshTimerStarted = false;
function startAdminTokenRefreshTimer() {
  if (adminTokenRefreshTimerStarted) return;
  adminTokenRefreshTimerStarted = true;
  const FORTY_FIVE_MIN = 45 * 60 * 1000;
  setInterval(() => {
    // Only bother if actually signed in -- prompting a signed-out visitor
    // every 45 minutes would be pointless UI noise.
    if (getStoredAdminToken() && window.google && google.accounts && google.accounts.id) {
      google.accounts.id.prompt();
    }
  }, FORTY_FIVE_MIN);
}

function handleAdminCredentialResponse(response) {
  // A renewal (still signed in; the 45-minute silent prompt) only saves the new
  // token. Redrawing the open home page, buyer page or grids here wiped whatever
  // Aaron was typing (lesson L351, from HQ: "It deletes my response and hides my
  // keyboard mid-typing"; checked here 2027-01-02). The admin view is already
  // showing, and the next request picks up the new token.
  const renewal = !!getStoredAdminToken();
  localStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, response.credential);
  updateAdminButtonState();
  document.getElementById("admin-login-popover").classList.add("hidden");
  if (renewal) return;
  // Appointment/favorite badges, added 2026-08-29 -- fetch the bulk view
  // now that a real admin token exists, then re-render both grids so the
  // badges appear immediately rather than waiting for the next reload.
  refreshAdminActivity().then(() => {
    renderCardGrid();
    renderFavoritesGrid();
  });
  // If a listing detail page is already open, refresh it so the admin
  // fields appear immediately without needing to navigate away and back.
  if (!document.getElementById("view-detail").classList.contains("hidden")) {
    const match = window.location.hash.match(/^#listing\/(.+)$/);
    if (match) showDetail(match[1]);
  }
  // A buyer link was opened before Aaron was signed in -- restoreFromUrlHash()
  // (see its own comment) skipped it at page load precisely because there
  // was no admin token yet; retry now that there is one. Added 2026-09-18
  // (TASK-000690) alongside restoreFromUrlHash() itself.
  restoreFromUrlHash();
}

// Headers already shown somewhere on the public page (card/detail view) --
// The 4 original named admin fields, with their own friendly labels. Real
// header names (note "Lock box " has a trailing space -- that's the actual
// Sheet column name, confirmed against the live header row).
// 2026-08-22: reverted back to JUST these 4 -- a generic "show every other
// column" version was tried the same day, but Aaron changed his mind and
// wants only the original fields back.
const ADMIN_HEADLINE_FIELDS = [
  ["Total Price", "Total Price"],
  ["Additional Notes", "Additional Notes"],
  ["Lock box ", "Lock Box"],
  ["Seller name and link", "Seller Name/Link"],
  ["Quick Summary", "Quick Summary"], // added 2026-08-22, per Aaron's direct request
];

// Base Sheet URL for the "open the sheet" half of the copy-link-and-open
// button below -- just the whole spreadsheet, landed on the PROPERTIES tab
// (no attempt at a specific-row deep link; that was tried twice and
// confirmed broken, see the button's own comment).
const SHEET_BASE_URL = "https://docs.google.com/spreadsheets/d/1qDdTcKg2-myJVZkazVOneAAjMlFlMaGKKXlRK518WMk/edit#gid=1440969658";

function copyPhotoLinkAndOpenSheet(btn) {
  // Read the URL from a data attribute rather than inlining it into the
  // onclick string directly -- a photo link containing a stray quote
  // character could otherwise break out of the HTML attribute. Same
  // pattern already proven safe elsewhere in this file (copyResultsLink).
  const picsLink = btn.dataset.picsLink;
  if (navigator.clipboard && navigator.clipboard.writeText) {
    navigator.clipboard.writeText(picsLink).catch(() => {});
  }
  window.open(SHEET_BASE_URL, "_blank", "noopener");
}

async function saveCardBanner(listing) {
  const input = document.getElementById("admin-banner-input");
  const btn = document.getElementById("admin-banner-save");
  const status = document.querySelector(".admin-banner-status");
  const text = input.value.replace(/\s+/g, " ").trim();
  btn.disabled = true; status.textContent = "Saving…";
  try {
    const res = await fetch(`${ADMIN_API_URL}/admin/set-banner`, {
      method: "POST",
      headers: { Authorization: `Bearer ${getStoredAdminToken()}`, "Content-Type": "application/json" },
      body: JSON.stringify({ id: listing.id, text }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) throw new Error((data && (data.error || data.detail)) || res.status);
    listing.banner = data.banner || "";
    input.value = listing.banner;
    renderCardGrid();
    status.textContent = listing.banner ? "Saved. Shows for everyone in a few minutes." : "Removed. Gone for everyone in a few minutes.";
  } catch (err) {
    status.textContent = `Couldn't save: ${err.message || err}`;
  } finally {
    btn.disabled = false;
  }
}

async function setFeatured(listing, cb) {
  const want = cb.checked;
  const status = cb.parentElement.querySelector(".admin-featured-status");
  cb.disabled = true; status.textContent = "Saving…";
  try {
    const res = await fetch(`${ADMIN_API_URL}/admin/set-featured`, {
      method: "POST",
      headers: { Authorization: `Bearer ${getStoredAdminToken()}`, "Content-Type": "application/json" },
      body: JSON.stringify({ id: listing.id, featured: want }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok || data.featured !== want) throw new Error((data && (data.error || data.detail)) || res.status);
    listing.featured = want; // this page shows it now; everyone else in a few minutes
    renderFeaturedDeals();
    status.textContent = want ? "Saved. Shows for everyone in a few minutes." : "Removed. Gone for everyone in a few minutes.";
  } catch (err) {
    cb.checked = !want;
    status.textContent = `Couldn't save: ${err.message || err}`;
  } finally {
    cb.disabled = false;
  }
}

async function renderAdminSection(listing) {
  const container = document.getElementById("admin-info-section");
  const token = getStoredAdminToken();
  if (!container) return;
  if (!token) {
    container.classList.add("hidden");
    container.innerHTML = "";
    return;
  }
  container.classList.remove("hidden");
  container.innerHTML = `<div class="admin-info-title">Admin Info (only visible to you)</div><div class="admin-info-status">Loading...</div>`;
  try {
    const res = await fetch(`${ADMIN_API_URL}/?id=${encodeURIComponent(listing.id)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    if (!res.ok) {
      container.innerHTML = `<div class="admin-info-title">Admin Info (only visible to you)</div><div class="admin-info-status">Unavailable (${res.status}).</div>`;
      return;
    }
    const data = await res.json();
    const fields = data.fields || {};

    let html = `<div class="admin-info-title">Admin Info (only visible to you)</div>`;
    // Featured Deals tick box (2026-11-20). Saves on tap; the public strip
    // follows within a few minutes (the Sheet edit republishes listings).
    html += `<label class="admin-featured-row"><input type="checkbox" id="admin-featured-cb"${data.featured ? " checked" : ""}> Featured Deal <span class="admin-featured-status">${listing.status === "Available" ? "" : "(shows only while Available)"}</span></label>`;
    // Card Banner (2026-11-21): Aaron's own message on the card's photo.
    html += `<div class="admin-banner-row"><label for="admin-banner-input">Card banner</label><div class="admin-banner-edit"><input type="text" id="admin-banner-input" maxlength="22" placeholder="e.g. Move-in ready" value="${escapeAttr(data.banner || "")}"><button type="button" id="admin-banner-save" class="btn-outline">Save</button></div><span class="admin-banner-status">Up to 22 characters (one line on a phone). Leave blank and save to remove.</span></div>`;
    for (const [header, label] of ADMIN_HEADLINE_FIELDS) {
      html += detailField(label, fields[header]);
    }
    // "Open the row" links/deep-links were confirmed broken twice (iOS app
    // handoff, and the app has no way to jump to a cell at all). This
    // instead copies the Photo Link -- already unique per listing, since
    // it's a real per-property share URL -- to the clipboard and opens the
    // whole Sheet, so Aaron can paste it into the Sheet's own in-app search
    // and land on exactly one row himself.
    if (listing.picsLink && listing.picsLink.trim()) {
      html += `<button class="btn-outline btn-full" type="button" onclick="copyPhotoLinkAndOpenSheet(this)" data-pics-link="${escapeHtml(listing.picsLink)}">Copy Photo Link &amp; Open Sheet</button>`;
    }

    // Who's favorited this listing + scheduled appointments, added
    // 2026-08-29 per Aaron's direct request -- placed after the Copy Photo
    // Link button, favorites BEFORE appointments, both per his explicit
    // ordering ("put favs and then appointments AFTER the copy photo link
    // button"). Both reuse the SAME bulk-fetched
    // ADMIN_APPOINTMENTS_BY_ADDRESS/ADMIN_FAVORITES_BY_ADDRESS maps the
    // card badges already use (see refreshAdminActivity) -- no separate
    // network call needed per detail-page view.
    // Name -> straight to that buyer's own page, email -> click-to-copy,
    // phone -> click straight into the Quo conversation, added 2026-09-15
    // per Aaron's direct request ("apply the same rules that you did in
    // the Buyer pages" to this Home-page admin-only section too).
    // copyableTextHtml/phoneQuoLinkHtml need no extra wiring here --
    // initCopyableTextDelegation/initPhoneQuoLinkDelegation are already
    // document-level delegated listeners (wired once at page load via
    // initBuyersTab()), so they work on this markup regardless of which
    // tab it's rendered in. The name-link click handler is the one thing
    // that DOES need wiring below, since it's specific to this section.
    const favsForThis = ADMIN_FAVORITES_BY_ADDRESS[listing.address] || [];
    if (favsForThis.length > 0) {
      html += `<div class="admin-info-title" style="margin-top:14px">Favorited By (${favsForThis.length})</div>`;
      for (const f of favsForThis) {
        html += `<div class="admin-activity-row">
          <div><strong class="admin-activity-name${f.phone ? " admin-activity-name-link" : ""}" ${f.phone ? `data-phone="${escapeAttr(f.phone)}" title="Open this buyer's page"` : ""}>${escapeHtml(f.name || "(no name)")}</strong></div>
          <div class="admin-activity-contact">${f.email ? copyableTextHtml(f.email) : ""}${f.email && f.phone ? " · " : ""}${f.phone ? phoneQuoLinkHtml(f.phone) : ""}</div>
        </div>`;
      }
    }
    const apptsForThis = ADMIN_APPOINTMENTS_BY_ADDRESS[listing.address] || [];
    if (apptsForThis.length > 0) {
      html += `<div class="admin-info-title" style="margin-top:14px">Scheduled Appointments (${apptsForThis.length})</div>`;
      for (const a of apptsForThis) {
        html += `<div class="admin-activity-row">
          <div><strong class="admin-activity-name${a.phone ? " admin-activity-name-link" : ""}" ${a.phone ? `data-phone="${escapeAttr(a.phone)}" title="Open this buyer's page"` : ""}>${escapeHtml(a.name || "(no name)")}</strong> — ${escapeHtml(formatAppointmentDate(a.date))}</div>
          <div class="admin-activity-contact">${a.email ? copyableTextHtml(a.email) : ""}${a.email && a.phone ? " · " : ""}${a.phone ? phoneQuoLinkHtml(a.phone) : ""}</div>
        </div>`;
      }
    }

    container.innerHTML = html;
    const featuredCb = document.getElementById("admin-featured-cb");
    if (featuredCb) featuredCb.addEventListener("change", () => setFeatured(listing, featuredCb));
    const bannerSave = document.getElementById("admin-banner-save");
    if (bannerSave) bannerSave.addEventListener("click", () => saveCardBanner(listing));
    container.querySelectorAll(".admin-activity-name-link").forEach((el) => {
      el.addEventListener("click", () => goToBuyerFromAppointment(el.dataset.phone));
    });
  } catch (e) {
    container.innerHTML = `<div class="admin-info-title">Admin Info (only visible to you)</div><div class="admin-info-status">Request failed.</div>`;
  }
}

function initAdminUI() {
  document.getElementById("admin-login-btn").addEventListener("click", () => {
    document.getElementById("admin-login-popover").classList.toggle("hidden");
  });
  document.getElementById("admin-logout-btn").addEventListener("click", () => {
    localStorage.removeItem(ADMIN_TOKEN_STORAGE_KEY);
    updateAdminButtonState();
    document.getElementById("admin-login-popover").classList.add("hidden");
    if (window.google && google.accounts && google.accounts.id) google.accounts.id.disableAutoSelect();
    // Clear the bulk admin view and re-render immediately, added
    // 2026-08-29 -- the badges/detail-page info shouldn't linger visible
    // for even one more render after signing out.
    ADMIN_SEARCH_INDEX = null; // private row text never outlives the sign-in
    document.getElementById("search-box").placeholder = "Search";
    ADMIN_APPOINTMENTS_BY_ADDRESS = {};
    ADMIN_ALL_APPOINTMENTS_BY_ADDRESS = {};
    ADMIN_FAVORITES_BY_ADDRESS = {};
    renderCardGrid();
    renderFavoritesGrid();
  });
  // Google Identity Services' script loads async -- poll briefly rather
  // than assume it's ready by the time this runs.
  const tryInit = () => {
    if (window.google && google.accounts && google.accounts.id) {
      // Real constraint, not something this site's code can change: the
      // ID token Google issues is hard-capped at ~1 hour (the `exp` claim
      // Google itself sets) -- it's meant to be a one-time proof of
      // identity, not a long-lived session, and this admin flow just uses
      // it directly as one instead of exchanging it for the site's own
      // longer session. Real bug reported by Aaron 2026-09-17: gets
      // logged out "too frequently." Since the token's actual lifetime
      // can't be extended, the fix is to silently re-issue a fresh one
      // before the old one expires, so the expiry is never actually
      // noticed during a normal admin session:
      //   - auto_select: true lets Google silently return a fresh
      //     credential on page load/reload for someone who already
      //     consented, no click needed.
      //   - the timer below (startAdminTokenRefreshTimer) proactively
      //     re-prompts every 45 min (comfortably inside the ~60 min
      //     window) while the tab stays open and signed in, so an active
      //     session doesn't go stale mid-use either.
      // Honest limit: true silence depends on Google's own consent/session
      // state in that browser, not something this site can force -- if
      // Google ever needs to show its own UI (a revoked session, a
      // multi-account picker, etc.), that's Google's behavior, not a bug
      // here.
      google.accounts.id.initialize({
        client_id: ADMIN_OAUTH_CLIENT_ID,
        callback: handleAdminCredentialResponse,
        auto_select: true,
      });
      google.accounts.id.renderButton(document.getElementById("g_id_signin"), { theme: "outline", size: "medium" });
      updateAdminButtonState();
      startAdminTokenRefreshTimer();
      // Already signed in from a previous visit (valid token still in
      // localStorage) -- fetch the bulk admin view now, added 2026-08-29,
      // so badges show up without needing to sign out/in again to trigger it.
      if (getStoredAdminToken()) {
        refreshAdminActivity().then(() => {
          renderCardGrid();
          renderFavoritesGrid();
        });
      }
    } else {
      setTimeout(tryInit, 200);
    }
  };
  tryInit();
}

// ---------- Install banner (rebuilt 2026-08-29) ----------
// Before this, "Add to Home Screen" relied entirely on the browser's own
// native, easy-to-miss affordance (a small address-bar icon or a buried
// 3-dot-menu item on Android; nothing at all visible on iOS unless a
// visitor already knew to check Share), then briefly a small icon tucked
// into the profile bar. Replaced with a real top-of-page banner per
// Aaron's direct request ("a new user should have a banner... urge them
// to install the site as an app").
const INSTALL_BANNER_DISMISSED_KEY = "iah_install_banner_dismissed";
// Cooldown, not a permanent hide -- added 2026-08-29, real question from
// Aaron ("if someone clicks the X and doesn't install can the banner come
// back later?"). A one-time dismissal shouldn't mean never being offered
// this again; it just means "not right now." Stores a timestamp (not a
// bare flag) so it can re-show once enough time has passed, same as most
// real install-banner implementations elsewhere on the web.
const INSTALL_BANNER_COOLDOWN_MS = 14 * 24 * 60 * 60 * 1000; // 14 days

// Rebuilt 2026-08-29, real request from Aaron: alongside the dismissible
// banner, a persistent "Download App" item should stay in the header menu
// (top-tabs + drawer) whenever the app isn't installed -- unlike the
// banner, this ignores the dismiss/cooldown state entirely, so someone who
// dismissed the banner still has an obvious, permanent way to install
// later. Both surfaces (banner + the two menu items) now share one
// mechanism for visibility and the actual install trigger, rather than
// duplicating the platform-detection logic per surface.
function initInstallUI() {
  const banner = document.getElementById("install-banner");
  const menuBtns = [
    document.getElementById("toptabs-install-btn"),
    document.getElementById("drawer-install-btn"),
  ].filter(Boolean);
  if (!banner && menuBtns.length === 0) return;

  // Already running installed (opened from the home-screen icon) -- never
  // show ANY of this, nothing to install, for the rest of this page's life.
  const alreadyInstalled =
    window.matchMedia("(display-mode: standalone)").matches ||
    window.navigator.standalone === true; // iOS's own older standalone flag
  if (alreadyInstalled) return;

  const isIOS = /iphone|ipad|ipod/i.test(navigator.userAgent);
  let deferredPrompt = null;

  function bannerAllowedByCooldown() {
    const dismissedAt = parseInt(localStorage.getItem(INSTALL_BANNER_DISMISSED_KEY) || "0", 10);
    return !dismissedAt || Date.now() - dismissedAt >= INSTALL_BANNER_COOLDOWN_MS;
  }

  // The menu items are NOT gated by the banner's dismiss/cooldown at all --
  // that's the whole point of having them be the persistent fallback.
  function showInstallUI() {
    menuBtns.forEach((btn) => btn.classList.remove("hidden"));
    if (banner && bannerAllowedByCooldown()) banner.classList.remove("hidden");
  }
  function hideInstallUI() {
    menuBtns.forEach((btn) => btn.classList.add("hidden"));
    if (banner) banner.classList.add("hidden");
  }

  async function triggerInstall() {
    if (isIOS) {
      // iOS can never trigger a native install prompt programmatically --
      // Apple restriction, not a gap in this code. Show instructions
      // instead of doing nothing when any of the three buttons is tapped.
      document.getElementById("install-ios-popover").classList.remove("hidden");
      return;
    }
    if (!deferredPrompt) return;
    deferredPrompt.prompt();
    const choice = await deferredPrompt.userChoice;
    deferredPrompt = null;
    if (choice.outcome === "accepted") hideInstallUI(); // else leave everything showing -- they can still install later
  }

  if (banner) {
    document.getElementById("install-banner-dismiss").addEventListener("click", () => {
      localStorage.setItem(INSTALL_BANNER_DISMISSED_KEY, String(Date.now()));
      banner.classList.add("hidden"); // menu items deliberately stay visible regardless
    });
    document.getElementById("install-banner-btn").addEventListener("click", triggerInstall);
  }
  menuBtns.forEach((btn) => btn.addEventListener("click", triggerInstall));

  if (isIOS) {
    // No install-eligibility signal exists on iOS at all -- just show
    // everything now, and wire the popover's own dismiss once.
    showInstallUI();
    document.getElementById("install-ios-dismiss").addEventListener("click", () => {
      document.getElementById("install-ios-popover").classList.add("hidden");
    });
    return;
  }

  // Android/Chrome (and other Chromium browsers that support this) -- the
  // real native prompt. Only shown once the browser actually confirms the
  // site is installable by firing this event; there's no way to check in
  // advance, and on a visitor's very first action on the site this may not
  // have fired yet at all (Chrome's own engagement heuristics decide when).
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredPrompt = e;
    showInstallUI();
  });
  window.addEventListener("appinstalled", hideInstallUI);
}

// Real deep-linking, added 2026-09-18 (TASK-000690) -- neither #listing/id
// nor a buyer link worked before this: showDetail() already SET the hash
// when you navigated INTO a listing (so back/forward worked), but nothing
// ever read it back on a fresh page load -- pasting a "copied" listing
// link into a new tab just showed the default grid, hash sitting inert in
// the URL bar. Buyers had no hash at all. This is the actual fix for both,
// not just the buyer half TASK-000690 originally asked for.
//
// Buyer links are admin-gated by design (the buyers data itself is
// admin-only) -- if the hash points at a buyer and Aaron isn't signed in
// yet, this waits rather than silently failing; handleAdminCredentialResponse
// calls this again once he does sign in (see its own updated comment).
async function restoreFromUrlHash() {
  const showingMatch = window.location.hash.match(/^#showing\/([A-Za-z0-9_-]{10,40})$/);
  if (showingMatch) { openShowingFeedback(showingMatch[1]); return; }
  const listingMatch = window.location.hash.match(/^#listing\/(.+)$/);
  if (listingMatch) {
    showDetail(listingMatch[1]);
    return;
  }
  // "#buyer/<phone>/ids" also opens that buyer's ID picker (TASK-001078: the link in the
  // "already has an ID" message lands straight on the choices).
  const buyerMatch = window.location.hash.match(/^#buyer\/([^/]+)(\/ids)?$/);
  if (buyerMatch) {
    if (!getStoredAdminToken()) return; // not signed in yet -- retried after sign-in, see handleAdminCredentialResponse
    activateTab("buyers");
    await loadBuyers();
    const ph = decodeURIComponent(buyerMatch[1]);
    showBuyerDetail(ph);
    if (buyerMatch[2]) {
      const t = document.querySelector(".buyer-id-photo-clickable, .buyer-no-id-clickable");
      openIdLightbox(ph, (t && t.dataset.dropboxLink) || null);
      [...document.querySelectorAll(".id-lightbox-overlay .id-lightbox-browse-btn")].pop()?.click();
    }
  }
}

initNav();
initDrawer();
initStepTabs();
initStepSwipe();
initAdminUI();
initLoginGate();
initInstallUI();
initAppointmentsAccordionToggle();
initCoBuyerAccordionToggle();
initPullToRefresh();
initMyInfoUI();
initBuyersTab();
// initGetStartedForm() and initVisitorSync() both chained after loadData()
// resolves, not called alongside it -- both need ALL_LISTINGS (property
// dropdown / #area-checkboxes respectively) which only exist once
// loadData() has actually populated them.
loadData().then(() => {
  initGetStartedForm();
  initVisitorSync();
  restoreTabAfterPullRefresh();
  restoreFromUrlHash();
});

// PWA install support (2026-08-27) -- minimal service worker, exists mainly
// to satisfy Chrome/Android's "installable" criteria for a real Add-to-
// Home-Screen prompt. iOS has no equivalent auto-prompt regardless (Apple
// restriction, not something any site including Glide's can change) -- the
// manifest + apple-touch-icon + meta tags in index.html are what make
// iOS's manual Share > Add to Home Screen produce a proper full-screen icon.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  });
}

// ---------- Admin: Buyers tab (added 2026-09-11) ----------
// Aaron's own request: one page listing every potential term buyer (every
// real conversation on the Filling number, not just the ~half already
// tagged in Quo), sortable, click-through to a full CRM-style detail view
// (ID photo, co-buyers, favorited properties, appointments, search
// filters). Talks to the standalone iah-buyers Worker -- deliberately
// separate from ADMIN_API_URL/super-frost-1dbb, so nothing here can affect
// the live listings site or its existing admin features.
//
// This file is meant to be pasted into docs/js/app.js (its functions use
// the same globals -- getStoredAdminToken(), ADMIN_OAUTH_CLIENT_ID -- already
// defined there) and this tab's markup into docs/index.html, both spots
// marked in the README. Kept as its own file for review before merging.

// ID expiration badge for the admin Buyers list and detail, added
// 2026-10-20 (TASK-000737; Aaron: "Build column + badge"). idExp comes from
// App: Logins "ID Exp" (YYYY-MM-DD or "lifetime"), kept in sync from the ID
// filename by id-photo-watch.ts. Dates compare as local YYYY-MM-DD strings.
const ID_EXPIRING_SOON_DAYS = 30;
function idExpBadgeHtml(idExp, now = new Date()) {
  if (!idExp || idExp === "lifetime" || !/^\d{4}-\d{2}-\d{2}$/.test(idExp)) return "";
  const today = now.toLocaleDateString("en-CA");
  const soon = new Date(now.getTime() + ID_EXPIRING_SOON_DAYS * 86400000).toLocaleDateString("en-CA");
  if (idExp < today) return `<span class="buyer-badge id-expired-badge" title="ID expired ${idExp}. Ask for a current one.">⚠️ ID expired</span>`;
  if (idExp <= soon) return `<span class="buyer-badge id-expiring-badge" title="ID expires ${idExp}">ID expires ${idExp}</span>`;
  return "";
}

const BUYERS_API_URL = "https://iah-buyers.notactuallyit.workers.dev";

let BUYERS_CACHE = null; // the last /buyers response, re-sorted client-side on dropdown change

// Sort/filter persistence, added 2026-09-15 per Aaron's direct request
// ("remember the filter and sort preferences on reload") -- same
// localStorage-per-device pattern already used for BUYERS_DATE_MODE/
// BUYERS_CARD_MODE. Read once at load time (these are `let`s, not
// consts, precisely so they can be reassigned here from whatever was
// saved last); written back out every time any of them actually change
// -- see applyBuyersFilters/clearBuyersFilters and the sort/sort-dir/
// show-hidden click handlers in initBuyersTab.
const BUYERS_SORT_STORAGE_KEY = "iah_buyers_sort";
const BUYERS_SORT_DIR_STORAGE_KEY = "iah_buyers_sort_dir";
const BUYERS_SORT_SECONDARY_STORAGE_KEY = "iah_buyers_sort_secondary";
const BUYERS_FILTER_STORAGE_KEY = "iah_buyers_filter";

// Default sort, changed 2026-09-11 per Aaron's direct request ("Buyers
// should be default sorted by most recent contact/login, etc.") -- was
// "area". Restored from localStorage if a previous choice was saved.
let BUYERS_SORT = (() => {
  try { return localStorage.getItem(BUYERS_SORT_STORAGE_KEY) || "last-contact"; } catch (e) { return "last-contact"; }
})();
// Secondary ("Then by") sort, added 2026-09-14 per Aaron's direct request
// ("sorted by area... but then within all the St Louis area, sorted
// alphabetically... or by most recent"). Defaults to "last-contact" the
// very first time (no saved preference at all) so the out-of-the-box
// behavior matches what Area/Appointments already did before this existed
// (a hardcoded most-recent-first tie-break) -- fully overridable from here
// on via the new "Then by" dropdown. Empty string = no secondary at all.
let BUYERS_SORT_SECONDARY = (() => {
  try {
    const saved = localStorage.getItem(BUYERS_SORT_SECONDARY_STORAGE_KEY);
    return saved === null ? "last-contact" : saved;
  } catch (e) { return "last-contact"; }
})();
// 1 = today's real default order for whichever sort is selected, -1 =
// reversed. Reset to 1 whenever the sort TYPE changes (see initBuyersTab)
// so switching sorts always starts from its own sensible default, not
// whatever direction was left over from a different sort.
let BUYERS_SORT_DIR = (() => {
  try { return localStorage.getItem(BUYERS_SORT_DIR_STORAGE_KEY) === "-1" ? -1 : 1; } catch (e) { return 1; }
})();
// Labels are generic ("Reverse order"), not literally "A-Z"/"Z-A" --
// applies to date-based sorts too, where that framing wouldn't make
// sense. Shows the direction that CLICKING would produce, matching how
// the homes page's own sort/filter toggles read (an action, not a
// current-state readout).
function updateSortDirToggleLabel(btn) {
  btn.textContent = BUYERS_SORT_DIR === 1 ? "↓ Reverse order" : "↑ Default order";
}

// Same 5 areas admin-buyers-worker.js's own CANONICAL_AREAS canonicalizes
// onto -- kept as a plain list here (not derived live like the homes-page
// area checkboxes, which come from real property data) since this is a
// fixed taxonomy Aaron defined, not something to infer from the buyer
// population itself.
const BUYERS_CANONICAL_AREAS = ["IL - East St Louis", "MO - St. Louis", "AR - Little Rock", "AR - West Memphis", "IL - Springfield"];
// Populated fresh each renderBuyerDetail() call -- see its own comment at
// the Shown Properties section for why this replaced a native <datalist>.
let SHOWN_AVAILABLE_ADDRESSES = [];
let APPOINTMENT_AVAILABLE_ADDRESSES = []; // added 2026-09-12, same pattern, populated fresh each renderBuyerDetail() call

// Full area-checkbox list for the buyers-page filter -- the 5 canonical
// buyer-tag areas UNION every area that shows up in the Home page's own
// search filter (ALL_LISTINGS, same source renderAreaCheckboxes() reads).
// Added 2026-09-15 per Aaron's direct request ("add all of the areas
// from the Home page search filters to the buyers page filters"). A
// manual "+ Add area" input was tried the same day and dropped per his
// direct follow-up: ALL_LISTINGS itself pulls from the Filling Sheet, so
// any area added there becomes available here automatically, with no
// manual add needed.
function allBuyersFilterAreas() {
  const fromListings = (typeof ALL_LISTINGS !== "undefined" && ALL_LISTINGS) ? [...new Set(ALL_LISTINGS.map((l) => l.area).filter(Boolean))] : [];
  return [...new Set([...BUYERS_CANONICAL_AREAS, ...fromListings])].sort();
}

// Sentinel checkbox value for "Unclassified" (a buyer with no areas at
// all) -- added 2026-09-15 per Aaron's direct request ("make area
// unclassified a filter on the buyers list page"). Not a real area
// label, so it's excluded from the buyer-detail Areas edit panel
// (renderBuyerDetail reuses allBuyersFilterAreas() directly for that,
// which never includes this sentinel).
const BUYERS_UNCLASSIFIED_AREA_VALUE = "__unclassified__";

function defaultBuyersFilter() {
  return {
    down: null, monthly: null, beds: null, areas: [],
    // Added 2026-09-11 per Aaron's direct request.
    idOnFile: null, // null | "yes" | "no"
    hasFavorites: null, // null | "yes" | "no"
    loggedIn: null, // null | "yes" | "no"
    contactOp: null, // null | "before" | "after"
    contactPeriod: "week", // "week" | "month" | "quarter" | "year" -- only applied when contactOp is set
    stages: [], // added 2026-09-12
    sentiment: null, // added 2026-09-12 -- null | "smile" | "neutral" | "frown" | "none"
    // Added 2026-09-15 per Aaron's direct request -- unlike every other
    // filter above (which default to "Any"/null, unrestricted), this one
    // defaults to "not-hidden" ON PURPOSE: "just hidden or just unhidden,
    // which would be the default." Only "hidden" | "not-hidden", no "Any" --
    // a hidden buyer shouldn't silently reappear mixed in with everyone else.
    hidden: "not-hidden",
    // Added 2026-09-15 per Aaron's direct request -- only meaningful when
    // hasFavorites === "specific" (see buyerMatchesFilters below).
    favoriteAddress: null,
    // Added 2026-09-16 per Aaron's direct request ("a small button... that
    // allows for showing just the DNC list") -- unlike hidden above, this
    // DOES default to unrestricted ("any"): a DNC buyer stays visible in
    // the normal list by design (the badge on their card is the at-a-glance
    // signal), this toggle just narrows down to ONLY them when wanted.
    // null | "dnc" -- see the "Show DNC only" toggle button.
    dnc: null,
    // Aaron 2026-12-29: "I'd like to be able to click to quickly see buyers with each emoji" -- the ⚠️/👀 Operator Atlas
    // mark at the start of the buyer's Quo name (b.atlasMark, from iah-buyers). null | "⚠️" | "👀"; set by the chips by the count.
    atlasMark: null,
  };
}
// Restored from localStorage if a previous session saved one, added
// 2026-09-15 per Aaron's direct request ("remember the filter and sort
// preferences on reload") -- merged ONTO the real defaults (not used
// standalone) so a filter field added in a later update that an older
// saved blob doesn't have yet still gets a sane default instead of
// `undefined`. saveBuyersFilterState() (below) is the writer.
function loadStoredBuyersFilter() {
  const base = defaultBuyersFilter();
  try {
    const raw = localStorage.getItem(BUYERS_FILTER_STORAGE_KEY);
    if (!raw) return base;
    return Object.assign(base, JSON.parse(raw));
  } catch (e) {
    return base;
  }
}
function saveBuyersFilterState() {
  try { localStorage.setItem(BUYERS_FILTER_STORAGE_KEY, JSON.stringify(BUYERS_FILTER)); } catch (e) {}
}
let BUYERS_FILTER = loadStoredBuyersFilter();

// Pipeline stages, added 2026-09-12 per Aaron's direct request -- kept as
// a plain ordered list here (not derived from anything server-side) since
// this is a fixed taxonomy he defined, same reasoning as
// BUYERS_CANONICAL_AREAS above. Keep in sync with STAGE_VALUES in
// admin/worker.js if this list ever changes. "Full Down Received" added
// 2026-09-15 per Aaron's direct request, right after "Deposit Received"
// (stage 6) and before "Buyer".
const BUYER_STAGES = [
  "First Contact", "ID Verified", "Showing Scheduled", "First Showing Done",
  "Multiple Showings", "Deposit Received", "Full Down Received", "Buyer", "Multiple Buyer",
];

// Auto-advances a buyer's Stage whenever a showing's Outcome becomes
// "Completed" -- added 2026-09-14 per Aaron's direct request ("advance
// that person's stage either to first viewing completed or multiple
// viewings, depending on which stage they were at before"). Anything
// earlier than "First Showing Done" (including no stage set at all)
// advances to First Showing Done; already AT First Showing Done advances
// to Multiple Showings. Deliberately a one-way ratchet, never a
// downgrade -- confirmed with Aaron directly: "if they already had the
// multiple showings stage or higher, nothing would be changed." Returns
// null (no write) for that case, and for a stage BUYER_STAGES doesn't
// recognize at all (defensive -- treated as "leave it alone" rather than
// guessed at).
function stageAfterShowingCompleted(currentStage) {
  const idx = currentStage ? BUYER_STAGES.indexOf(currentStage) : -1;
  const firstShowingIdx = BUYER_STAGES.indexOf("First Showing Done");
  const multipleShowingsIdx = BUYER_STAGES.indexOf("Multiple Showings");
  if (idx === -1 && currentStage) return null; // an unrecognized stage string -- don't guess
  if (idx < firstShowingIdx) return "First Showing Done";
  if (idx === firstShowingIdx) return "Multiple Showings";
  return null; // already at or past Multiple Showings
}

// One color per stage, same order as BUYER_STAGES -- a warm-to-cool
// gradient (orange -> yellow -> green -> purple), added 2026-09-12 per
// Aaron's direct request. Used for both the progress bar's own fill (each
// segment colored by ITS stage, not one flat color) and the card outline
// color below (a buyer's current-stage color, replacing a flat red).
const STAGE_COLORS = [
  "#f97316", // First Contact -- orange
  "#f59e0b", // ID Verified -- amber
  "#eab308", // Showing Scheduled -- yellow
  "#84cc16", // First Showing Done -- lime
  "#22c55e", // Multiple Showings -- green
  "#14b8a6", // Deposit Received -- teal
  "#0ea5e9", // Full Down Received -- sky blue, added 2026-09-15 per Aaron's direct request
  "#3b82f6", // Buyer -- blue
  "#a855f7", // Multiple Buyer -- purple
];
function stageColorFor(stage) {
  const idx = stage ? BUYER_STAGES.indexOf(stage) : -1;
  return idx >= 0 ? STAGE_COLORS[idx] : null;
}

// Live availability badge for an address, added 2026-09-15 per Aaron's
// direct request -- a green check if that property is still "Available"
// (ALL_LISTINGS, same live data the Home page search itself uses), a red
// X once it's gone Pending/Sold, or nothing if the address doesn't match
// any current listing at all (can't judge availability for something not
// in the feed). "Updated in real time" here means: derived fresh from
// ALL_LISTINGS on every render, not a stored flag that could go stale --
// used on the buyer detail page's Favorited/Scheduled Showings lists and
// the Appointments-tab cards (renderApptCard).
function listingAvailabilityBadgeHtml(address) {
  const listing = (ALL_LISTINGS || []).find((l) => l.address === address);
  if (!listing) return "";
  return listing.status === "Available"
    ? `<span class="availability-badge availability-yes" title="Still available">✅</span>`
    : `<span class="availability-badge availability-no" title="No longer available (${escapeHtml(listing.status || "unavailable")})">❌</span>`;
}

// Sentiment emojis, added 2026-09-12 -- Aaron's own personal-impression
// note per buyer. Stored server-side as one of these three keys (or "" for
// unset); the emoji itself is purely a client-side rendering choice.
const SENTIMENT_EMOJI = { smile: "😊", neutral: "😐", frown: "😟" };

// Token-based name comparison -- added 2026-09-17, fixing a real bug in
// the ID-name-mismatch flag below (see its own comment for the Leroy Tyse
// incident this came from). Every word in `idName` must appear somewhere
// in `quoName`, in ANY order -- so "Tyse, Leroy" (most US IDs print
// Last, First) correctly matches Quo's "Leroy Tyse" instead of only ever
// accepting one exact word order the way a plain substring check did.
// Still tolerant of Quo having extra words (a suffix like "WMTB"), same
// as the original check.
function namesLooselyMatch(quoName, idName) {
  if (!quoName || !idName) return false;
  const tokenize = (s) => s.toLowerCase().replace(/[,.]/g, " ").split(/\s+/).filter(Boolean);
  const idTokens = tokenize(idName);
  const quoTokens = new Set(tokenize(quoName));
  return idTokens.length > 0 && idTokens.every((t) => quoTokens.has(t));
}

// Shared markup builders, added 2026-09-12 -- used on both the buyer list
// card AND the top of the buyer detail page (Aaron's direct request to be
// able to update these from either place), so both stay in sync rather
// than duplicating slightly-different copies.
function renderSentimentPickerHtml(buyer) {
  const current = buyer.sentiment || "";
  return Object.entries(SENTIMENT_EMOJI).map(([key, emoji]) => `
    <button type="button" class="sentiment-btn${current === key ? " sentiment-btn-selected" : ""}" data-phone="${escapeAttr(buyer.phone)}" data-sentiment="${key}" title="${key}">${emoji}</button>
  `).join("");
}
function renderStageSelectHtml(buyer) {
  const options = `<option value=""${!buyer.stage ? " selected" : ""}>— Stage —</option>` +
    BUYER_STAGES.map((s) => `<option value="${escapeAttr(s)}"${buyer.stage === s ? " selected" : ""}>${escapeHtml(s)}</option>`).join("");
  return `<select class="stage-select" data-phone="${escapeAttr(buyer.phone)}">${options}</select>`;
}
// Segmented progress bar across the 8 pipeline stages -- one filled
// segment per stage up to (and including) the buyer's current one. No
// stage set yet renders all segments empty rather than guessing a start.
// showLabel added 2026-09-14 per Aaron's direct request -- the compact
// card wants "simply the progress bar," no stage-name text underneath
// (the buyer detail page header and the DETAILED card both still show
// it, which is why this defaults to true rather than flipping every
// existing call site).
function renderStageProgressBarHtml(buyer, showLabel = true) {
  const currentIdx = buyer.stage ? BUYER_STAGES.indexOf(buyer.stage) : -1;
  // Each FILLED segment takes on its OWN stage's color (STAGE_COLORS),
  // not one flat fill color -- reads as a real gradient sweeping through
  // orange/yellow/green/purple as it fills, added 2026-09-12 per Aaron's
  // direct request.
  const segments = BUYER_STAGES.map((s, i) => {
    const filled = i <= currentIdx;
    const style = filled ? ` style="background:${STAGE_COLORS[i]}"` : "";
    return `<span class="stage-progress-segment${filled ? " stage-progress-filled" : ""}"${style} title="${escapeAttr(s)}"></span>`;
  }).join("");
  return `
    <div class="stage-progress-bar">${segments}</div>
    ${showLabel ? `<div class="stage-progress-label">${buyer.stage ? escapeHtml(buyer.stage) : "No stage set"}</div>` : ""}
  `;
}

// Start-of-period boundary for the Last Contact filter, in the visitor's
// own local time (matches how "this week/month/..." reads to a human,
// not a UTC-aligned boundary). Week starts Monday.
function periodStartDate(period) {
  const now = new Date();
  if (period === "week") {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate());
    const day = d.getDay(); // 0 = Sunday
    d.setDate(d.getDate() - (day === 0 ? 6 : day - 1));
    return d;
  }
  if (period === "month") return new Date(now.getFullYear(), now.getMonth(), 1);
  if (period === "quarter") return new Date(now.getFullYear(), Math.floor(now.getMonth() / 3) * 3, 1);
  if (period === "year") return new Date(now.getFullYear(), 0, 1);
  return null;
}

// Expanded 2026-09-15 -- see allBuyersFilterAreas()'s own comment above
// for why this is no longer just BUYERS_CANONICAL_AREAS.
function renderBuyersAreaCheckboxes() {
  const container = document.getElementById("buyers-area-checkboxes");
  if (!container) return;
  // "Unclassified" appended last, added 2026-09-15 per Aaron's direct
  // request -- a real, checkable filter option for buyers with no area
  // at all (see BUYERS_UNCLASSIFIED_AREA_VALUE/buyerMatchesFilters).
  container.innerHTML = allBuyersFilterAreas().map((area) => `
    <label class="area-checkbox"><input type="checkbox" value="${escapeAttr(area)}">${escapeHtml(area)}</label>
  `).join("") + `
    <label class="area-checkbox"><input type="checkbox" value="${BUYERS_UNCLASSIFIED_AREA_VALUE}">Unclassified</label>
  `;
  container.querySelectorAll("input[type=checkbox]").forEach((cb) => cb.addEventListener("change", applyBuyersFilters));
}

// Same pattern as renderBuyersAreaCheckboxes above, added 2026-09-12.
function renderBuyersStageCheckboxes() {
  const container = document.getElementById("buyers-stage-checkboxes");
  if (!container) return;
  container.innerHTML = BUYER_STAGES.map((stage) => `
    <label class="area-checkbox"><input type="checkbox" value="${escapeAttr(stage)}">${escapeHtml(stage)}</label>
  `).join("");
  container.querySelectorAll("input[type=checkbox]").forEach((cb) => cb.addEventListener("change", applyBuyersFilters));
}

// Filters the BUYER list by whether THEIR OWN saved site-search filters
// (loginsMatch.filters, written when they searched the homes list) match
// what's selected here -- mirrors the homes search UI but filters people,
// not properties. Added 2026-09-11 per Aaron's direct request.
function buyerMatchesFilters(b) {
  const f = BUYERS_FILTER;
  const lmFilters = (b.loginsMatch && b.loginsMatch.filters) || null;
  if (f.down != null && parseFloat((lmFilters && lmFilters.maxDown) || "") !== f.down) return false;
  if (f.monthly != null && parseFloat((lmFilters && lmFilters.maxMonthly) || "") !== f.monthly) return false;
  if (f.beds != null && parseInt((lmFilters && lmFilters.minBeds) || "", 10) !== f.beds) return false;
  if (f.areas.length > 0) {
    // "Unclassified," added 2026-09-15 per Aaron's direct request -- a
    // buyer with NO area at all, split out from the real-area labels
    // below since it isn't one of them and needs its own match rule.
    // Still unions with any real areas also checked, same as those union
    // with each other -- checking "Unclassified" + a real area shows
    // buyers matching EITHER.
    const wantsUnclassified = f.areas.includes(BUYERS_UNCLASSIFIED_AREA_VALUE);
    const realAreas = f.areas.filter((a) => a !== BUYERS_UNCLASSIFIED_AREA_VALUE);
    const matchesUnclassified = wantsUnclassified && !(b.areas && b.areas.length > 0);
    // A buyer counts as matching a checked REAL area either by any of
    // their own classified areas (b.areas -- can now be more than one,
    // per Aaron's 2026-09-11 request) OR by what they literally typed
    // into the site's own area search field -- either is a real signal
    // of interest in that area.
    const byTag = realAreas.length > 0 && b.areas && b.areas.length > 0 && realAreas.some((a) => b.areas.includes(a));
    const bySearch = realAreas.length > 0 && lmFilters && lmFilters.areas && realAreas.some((a) => lmFilters.areas.toLowerCase().includes(a.toLowerCase()));
    if (!matchesUnclassified && !byTag && !bySearch) return false;
  }
  const lm = b.loginsMatch;
  if (f.idOnFile === "yes" && !(lm && lm.idLink)) return false;
  if (f.idOnFile === "no" && lm && lm.idLink) return false;
  if (f.hasFavorites === "yes" && !(lm && lm.favorites && lm.favorites.length)) return false;
  if (f.hasFavorites === "no" && lm && lm.favorites && lm.favorites.length) return false;
  // "Specific favorite…" added 2026-09-15 per Aaron's direct request --
  // shows only buyers who favorited the ONE address chosen via the
  // autocomplete. Nobody matches until an address is actually picked
  // (favoriteAddress still null/empty) -- safer than silently falling
  // back to "show everyone" the moment "Specific favorite…" is selected
  // but before a real address has been typed in.
  if (f.hasFavorites === "specific") {
    if (!f.favoriteAddress) return false;
    if (!(lm && lm.favorites && lm.favorites.includes(f.favoriteAddress))) return false;
  }
  // "Logged in" means a real first-login timestamp on file, not merely
  // having a matching Sheet row (a row can exist from other activity).
  if (f.loggedIn === "yes" && !(lm && lm.firstLogin)) return false;
  if (f.loggedIn === "no" && lm && lm.firstLogin) return false;
  if (f.contactOp) {
    // Last contact = most recent of texted or called (Quo activity) --
    // deliberately NOT login, which has its own separate filter above.
    const candidates = [b.lastActivityAt, b.lastCallAt].filter(Boolean).map((d) => new Date(d));
    const boundary = periodStartDate(f.contactPeriod);
    if (candidates.length === 0) {
      // Never contacted at all -- counts as "before" any period (nothing
      // to be "after"), so this correctly fails an "after" filter and
      // passes a "before" one.
      if (f.contactOp === "after") return false;
    } else {
      const lastContact = new Date(Math.max(...candidates));
      if (f.contactOp === "before" && !(lastContact < boundary)) return false;
      if (f.contactOp === "after" && !(lastContact >= boundary)) return false;
    }
  }
  if (f.stages.length > 0 && !f.stages.includes(b.stage)) return false;
  if (f.sentiment) {
    if (f.sentiment === "none" ? !!b.sentiment : b.sentiment !== f.sentiment) return false;
  }
  // Added 2026-09-15 -- see BUYERS_FILTER's own comment on why this
  // defaults to "not-hidden" rather than "Any".
  if (f.hidden === "not-hidden" && b.hidden) return false;
  if (f.hidden === "hidden" && !b.hidden) return false;
  // Added 2026-09-16 -- see BUYERS_FILTER's own comment on why this
  // defaults to null/"any" rather than excluding DNC buyers by default.
  if (f.dnc === "dnc" && !b.dnc) return false;
  if (f.atlasMark && b.atlasMark !== f.atlasMark) return false;
  return true;
}

// Free-text search, added 2026-09-11 per Aaron's direct request -- matches
// name, phone, email, and area (both the classified tag and whatever the
// buyer typed into their own area search), same "search across the
// obviously-relevant identity fields" scope as any contact search.
let BUYERS_SEARCH = "";
function buyerMatchesSearch(b) {
  if (!BUYERS_SEARCH) return true;
  const lm = b.loginsMatch;
  const li = b.leadInfo;
  const haystack = [
    b.quoName, b.phone, b.areas && b.areas.join(" "),
    lm && lm.email, lm && lm.name, lm && lm.filters && lm.filters.areas,
    // BUYERS-tab lead info, added 2026-09-11 -- some buyers only exist via
    // this source (no Quo/App:Logins match at all), so it has to be
    // searchable too, not just displayed.
    li && li.contactName, li && li.companyName, li && li.email, li && li.city, li && li.state,
  ].filter(Boolean).join(" ").toLowerCase();
  return haystack.includes(BUYERS_SEARCH);
}

function activeBuyersFilterCount() {
  const f = BUYERS_FILTER;
  let n = 0;
  if (f.down != null) n++;
  if (f.monthly != null) n++;
  if (f.beds != null) n++;
  if (f.areas.length > 0) n++;
  if (f.idOnFile) n++;
  if (f.hasFavorites) n++;
  if (f.loggedIn) n++;
  if (f.contactOp) n++;
  if (f.stages.length > 0) n++;
  if (f.sentiment) n++;
  // Only counts as an active filter when set to "hidden" -- "not-hidden"
  // IS the default, not something Aaron actively turned on, so it
  // shouldn't inflate the badge every single time.
  if (f.hidden === "hidden") n++;
  // Same treatment as hidden above -- only counts when actively toggled on.
  if (f.dnc === "dnc") n++;
  return n;
}
function updateBuyersFilterBadge() {
  const badge = document.getElementById("buyers-filter-badge");
  if (!badge) return;
  const n = activeBuyersFilterCount();
  badge.textContent = n;
  badge.classList.toggle("hidden", n === 0);
}

function applyBuyersFilters() {
  // Hidden filter dropdown removed 2026-09-15 per Aaron's direct request
  // ("I can just toggle by clicking the button at the top of the page")
  // -- BUYERS_FILTER.hidden is now ONLY ever set by that "Show hidden"
  // toggle button (see its own click handler below), never by this
  // panel. Carried forward here rather than reset to a hardcoded default
  // every time some OTHER filter changes, since this function replaces
  // the whole BUYERS_FILTER object.
  const previousHidden = BUYERS_FILTER.hidden;
  BUYERS_FILTER = {
    down: parseFloat(document.getElementById("bf-down").value) || null,
    monthly: parseFloat(document.getElementById("bf-monthly").value) || null,
    beds: parseInt(document.getElementById("bf-beds").value, 10) || null,
    areas: [...document.querySelectorAll("#buyers-area-checkboxes input:checked")].map((cb) => cb.value),
    idOnFile: document.getElementById("bf-id").value || null,
    hasFavorites: document.getElementById("bf-favorites").value || null,
    loggedIn: document.getElementById("bf-loggedin").value || null,
    contactOp: document.getElementById("bf-contact-op").value || null,
    contactPeriod: document.getElementById("bf-contact-period").value || "week",
    stages: [...document.querySelectorAll("#buyers-stage-checkboxes input:checked")].map((cb) => cb.value),
    sentiment: document.getElementById("bf-sentiment").value || null,
    hidden: previousHidden || "not-hidden",
    favoriteAddress: (document.getElementById("bf-favorite-address") || {}).value || null,
    // Moved into this panel 2026-09-13 (was a standalone toggle button) --
    // read directly from the dropdown now, same as every other bf-* field
    // above, instead of carried forward from the previous state.
    dnc: document.getElementById("bf-dnc").value || null,
  };
  saveBuyersFilterState();
  updateBuyersFilterBadge();
  const hiddenToggleBtn = document.getElementById("buyers-show-hidden-toggle");
  if (hiddenToggleBtn) updateHiddenToggleLabel(hiddenToggleBtn);
  renderBuyersList();
}

function clearBuyersFilters() {
  document.getElementById("bf-down").value = "";
  document.getElementById("bf-monthly").value = "";
  document.getElementById("bf-beds").value = "";
  document.querySelectorAll("#buyers-area-checkboxes input:checked").forEach((cb) => { cb.checked = false; });
  document.querySelectorAll("#buyers-stage-checkboxes input:checked").forEach((cb) => { cb.checked = false; });
  document.getElementById("bf-id").value = "";
  document.getElementById("bf-favorites").value = "";
  const favAddrInput = document.getElementById("bf-favorite-address");
  if (favAddrInput) favAddrInput.value = "";
  const favAddrWrap = document.getElementById("bf-favorite-address-wrap");
  if (favAddrWrap) favAddrWrap.classList.add("hidden");
  document.getElementById("bf-loggedin").value = "";
  document.getElementById("bf-contact-op").value = "";
  document.getElementById("bf-contact-period").value = "week";
  document.getElementById("bf-sentiment").value = "";
  document.getElementById("bf-dnc").value = "";
  // Resets to "not-hidden" (the actual default) directly on BUYERS_FILTER
  // -- there's no dropdown for this anymore (removed 2026-09-15 per
  // Aaron's direct request), only the "Show hidden" toggle button, whose
  // label this also needs to refresh to match.
  BUYERS_FILTER.hidden = "not-hidden";
  const hiddenToggleBtn = document.getElementById("buyers-show-hidden-toggle");
  if (hiddenToggleBtn) updateHiddenToggleLabel(hiddenToggleBtn);
  applyBuyersFilters();
}

// Reflects the restored BUYERS_SORT/BUYERS_FILTER state (loaded from
// localStorage at page-load time, or carried over from a previous visit
// to this tab) back onto the actual form controls -- added 2026-09-15 per
// Aaron's direct request ("remember the filter and sort preferences on
// reload"). Filtering/sorting itself already works from BUYERS_SORT/
// BUYERS_FILTER directly regardless of what the controls show, but
// leaving them showing stale defaults after a real restore would be
// actively misleading if Aaron opens the filter/sort panels to check.
// Must run AFTER renderBuyersAreaCheckboxes()/renderBuyersStageCheckboxes()
// (see loadBuyers()'s own call order) -- those two rebuild the checkbox
// elements this needs to check.
function syncBuyersFilterControlsToState() {
  const sortSel = document.getElementById("buyers-sort");
  if (sortSel) sortSel.value = BUYERS_SORT;
  const sortSecondarySel = document.getElementById("buyers-sort-secondary");
  if (sortSecondarySel) sortSecondarySel.value = BUYERS_SORT_SECONDARY;
  const sortDirBtn = document.getElementById("buyers-sort-dir-toggle");
  if (sortDirBtn) updateSortDirToggleLabel(sortDirBtn);

  const f = BUYERS_FILTER;
  const setVal = (id, value) => { const el = document.getElementById(id); if (el) el.value = value == null ? "" : value; };
  setVal("bf-down", f.down);
  setVal("bf-monthly", f.monthly);
  setVal("bf-beds", f.beds);
  setVal("bf-id", f.idOnFile);
  setVal("bf-favorites", f.hasFavorites);
  setVal("bf-loggedin", f.loggedIn);
  setVal("bf-contact-op", f.contactOp);
  setVal("bf-contact-period", f.contactPeriod || "week");
  setVal("bf-sentiment", f.sentiment);
  setVal("bf-dnc", f.dnc);
  const favAddrInput = document.getElementById("bf-favorite-address");
  if (favAddrInput) favAddrInput.value = f.favoriteAddress || "";
  const favAddrWrap = document.getElementById("bf-favorite-address-wrap");
  if (favAddrWrap) favAddrWrap.classList.toggle("hidden", f.hasFavorites !== "specific");
  document.querySelectorAll("#buyers-area-checkboxes input[type=checkbox]").forEach((cb) => {
    cb.checked = f.areas.includes(cb.value);
  });
  document.querySelectorAll("#buyers-stage-checkboxes input[type=checkbox]").forEach((cb) => {
    cb.checked = f.stages.includes(cb.value);
  });
  updateBuyersFilterBadge();
  const hiddenToggleBtn = document.getElementById("buyers-show-hidden-toggle");
  if (hiddenToggleBtn) updateHiddenToggleLabel(hiddenToggleBtn);
}

async function loadBuyers() {
  const token = getStoredAdminToken();
  const listEl = document.getElementById("buyers-list");
  if (!token) { listEl.innerHTML = "<p>Sign in as admin to view buyers.</p>"; return; }

  // Real bug, fixed 2026-09-11: this used to be called eagerly from
  // initBuyersTab(), which runs at page load time -- BEFORE this file's
  // own BUYERS_CANONICAL_AREAS/BUYERS_API_URL/etc. consts (declared
  // further down, since this whole section is appended after the main
  // init sequence) have executed. That threw a TDZ ReferenceError
  // ("Cannot access 'BUYERS_API_URL' before initialization") which,
  // uncaught, aborted the ENTIRE top-level script before loadData() ever
  // ran -- taking the property listings down with it, not just Buyers.
  // Calling it here instead is safe: loadBuyers() only ever runs lazily,
  // in response to a real tab click, which happens well after the whole
  // script has finished executing once.
  renderBuyersAreaCheckboxes();
  renderBuyersStageCheckboxes();
  syncBuyersFilterControlsToState();

  listEl.innerHTML = "<p>Loading…</p>";
  try {
    const res = await fetch(`${BUYERS_API_URL}/buyers`, { headers: { Authorization: `Bearer ${token}` } });
    if (res.status === 403 || res.status === 401) {
      listEl.innerHTML = "<p>Not authorized. Sign in again.</p>";
      return;
    }
    const data = await res.json();
    // The worker returns { error, detail } (no `buyers` field) on a server
    // error (502) -- surface that plainly instead of silently falling
    // through to an empty list with "undefined total ... NaN unclassified"
    // (real bug found 2026-09-11: a Promise.all failure inside the worker's
    // /buyers handler was rendering exactly that misleading text).
    if (!res.ok || data.error) {
      listEl.innerHTML = `<p>Couldn't load buyers: ${data.error || res.status}${data.detail ? ` — ${data.detail}` : ""}</p>`;
      document.getElementById("buyers-count").textContent = "";
      return;
    }
    BUYERS_CACHE = data.buyers || [];
    document.getElementById("buyers-count").textContent =
      `${data.count} total — ${data.classifiedCount} area-tagged, ${data.count - data.classifiedCount} unclassified`;
    renderBuyersList();
  } catch (err) {
    listEl.innerHTML = `<p>Couldn't load buyers: ${err}</p>`;
  }
}

// Reversible sort, added 2026-09-11 per Aaron's direct request ("Sort
// should be able to toggle A-Z or Z-A for anything"). Each branch below
// is unchanged from before (still today's real default order at
// BUYERS_SORT_DIR's default value, 1) -- BUYERS_SORT_DIR just multiplies
// the whole comparator's result, which is enough to reverse an entire
// sort (including its own nested tie-breaks, e.g. area's own
// classified-first / most-recent-within-group ordering) without having
// to hand-flip every line individually.
// Added 2026-09-12 per Aaron's direct request -- soonest upcoming
// appointment date for a buyer, or null if they have none scheduled
// (today or later; a past appointment doesn't count, same "Scheduled vs
// Past" split the detail view already uses). Shared by the "Appointments"
// sort and the buyer-row red-outline highlight below.
function soonestUpcomingAppointmentDate(buyer) {
  const appts = buyer.loginsMatch && buyer.loginsMatch.appointments ? buyer.loginsMatch.appointments : [];
  const today = localTodayISO();
  const upcoming = appts.filter((a) => a.date >= today).map((a) => a.date).sort();
  return upcoming.length ? upcoming[0] : null;
}

// One comparator per sort field, added/refactored 2026-09-14 alongside the
// new secondary ("Then by") sort -- each returns a number in its OWN
// natural default order (ascending name, most-recent-first for dates,
// pipeline order for stage, soonest-first for appointments, etc.), with NO
// direction or tie-break logic baked in. BUYERS_SORT_DIR (the existing
// reverse toggle) is applied only to whichever one is the PRIMARY; the
// secondary always runs in its own natural order, same as how Area's own
// hardcoded "most recent within a group" tie-break always worked before
// this was made choosable -- now that behavior is just the default
// secondary rather than something only Area/Appointments got for free.
const lastContactOf = (x) => Math.max(
  new Date(x.lastActivityAt || 0),
  new Date(x.lastCallAt || 0),
  new Date((x.loginsMatch && x.loginsMatch.lastLogin) || 0),
);
const buyerNameOf = (x) => x.quoName || (x.leadInfo && x.leadInfo.contactName) || x.phone;
const BUYER_SORT_COMPARATORS = {
  appointments: (a, b) => {
    const aDate = soonestUpcomingAppointmentDate(a), bDate = soonestUpcomingAppointmentDate(b);
    if (aDate && bDate) return aDate.localeCompare(bDate);
    if (aDate !== bDate) return aDate ? -1 : 1;
    return 0; // neither has one -- no opinion, same as any other tie
  },
  name: (a, b) => buyerNameOf(a).localeCompare(buyerNameOf(b)),
  "last-contact": (a, b) => lastContactOf(b) - lastContactOf(a),
  "last-message": (a, b) => new Date(b.lastActivityAt || 0) - new Date(a.lastActivityAt || 0),
  "last-login": (a, b) => new Date((b.loginsMatch && b.loginsMatch.lastLogin) || 0) - new Date((a.loginsMatch && a.loginsMatch.lastLogin) || 0),
  "last-call": (a, b) => new Date(b.lastCallAt || 0) - new Date(a.lastCallAt || 0),
  area: (a, b) => {
    const aHas = a.areas && a.areas.length > 0, bHas = b.areas && b.areas.length > 0;
    if (aHas !== bHas) return aHas ? -1 : 1;
    if (aHas && bHas && a.areas[0] !== b.areas[0]) return a.areas[0].localeCompare(b.areas[0]);
    return 0; // same area (or both unclassified) -- no opinion, that's the secondary's job now
  },
  stage: (a, b) => {
    const stageIndex = (s) => (s ? BUYER_STAGES.indexOf(s) : -1);
    const aIdx = stageIndex(a.stage), bIdx = stageIndex(b.stage);
    if (aIdx === -1 || bIdx === -1) { if (aIdx !== bIdx) return aIdx === -1 ? 1 : -1; }
    return aIdx - bIdx;
  },
  sentiment: (a, b) => {
    const order = { frown: 0, neutral: 1, smile: 2 };
    const sentIndex = (s) => (s in order ? order[s] : 99);
    return sentIndex(a.sentiment) - sentIndex(b.sentiment);
  },
};

function sortedBuyers() {
  const buyers = (BUYERS_CACHE || []).filter((b) => buyerMatchesFilters(b) && buyerMatchesSearch(b));
  const dir = BUYERS_SORT_DIR;
  const primary = BUYER_SORT_COMPARATORS[BUYERS_SORT];
  if (!primary) return buyers;
  // Secondary only kicks in when it's actually a different field -- picking
  // the same sort for both would just be a no-op tie-break anyway.
  const secondary = BUYERS_SORT_SECONDARY && BUYERS_SORT_SECONDARY !== BUYERS_SORT
    ? BUYER_SORT_COMPARATORS[BUYERS_SORT_SECONDARY]
    : null;
  buyers.sort((a, b) => {
    const primaryResult = dir * primary(a, b);
    if (primaryResult !== 0) return primaryResult;
    return secondary ? secondary(a, b) : 0;
  });
  return buyers;
}

function renderBuyersList() {
  const dateModeBtn = document.getElementById("buyers-date-mode-toggle");
  if (dateModeBtn) updateDateModeToggleLabel(dateModeBtn);
  const sortDirBtn = document.getElementById("buyers-sort-dir-toggle");
  if (sortDirBtn) updateSortDirToggleLabel(sortDirBtn);
  const cardModeBtn = document.getElementById("buyers-card-mode-toggle");
  if (cardModeBtn) updateCardModeToggleLabel(cardModeBtn);
  const hiddenToggleBtn = document.getElementById("buyers-show-hidden-toggle");
  if (hiddenToggleBtn) updateHiddenToggleLabel(hiddenToggleBtn);
  renderBuyersAtlasChips();

  const listEl = document.getElementById("buyers-list");
  const buyers = sortedBuyers();
  if (buyers.length === 0) { listEl.innerHTML = "<p>No conversations found.</p>"; return; }

  let lastArea = undefined;
  const rows = [];
  for (const b of buyers) {
    // Group by the FIRST area when a buyer has more than one -- same
    // tie-break the area sort itself uses, so the grouping stays consistent
    // with sort order. Updated 2026-09-11: areas is now an array.
    const groupArea = b.areas && b.areas.length > 0 ? b.areas[0] : null;
    if (BUYERS_SORT === "area" && groupArea !== lastArea) {
      lastArea = groupArea;
      rows.push(`<div class="buyers-group-header">${escapeHtml(groupArea || "Unclassified")}</div>`);
    }
    // Fall back to the BUYERS-tab lead's contact name for buyers with no
    // Quo contact at all (standalone entries added 2026-09-11, see the
    // worker-side comment on why some leads never show up as a Quo
    // conversation participant).
    const realName = b.quoName || (b.leadInfo && b.leadInfo.contactName);
    const photoFlag = b.possibleIdImages && b.possibleIdImages.length ? " 📷" : "";
    // Phone-as-name fallback opens the Quo conversation directly
    // (phoneQuoLinkHtml, 2026-09-14) rather than copying to clipboard
    // (copyableTextHtml, still used for the email sub-line below) -- a
    // real name/area list isn't a phone/email at all, so that stays plain
    // text either way.
    // The Atlas mark shows first, as it does in Quo (the list's Quo name comes from the Sheet, which may not have it yet).
    const markHtml = b.atlasMark && !(realName || "").startsWith(b.atlasMark) ? b.atlasMark + " " : "";
    const labelHtml = markHtml + (realName ? escapeHtml(realName) + photoFlag : phoneQuoLinkHtml(b.phone) + photoFlag);
    const showEmailSub = !(b.areas && b.areas.length > 0 && BUYERS_SORT !== "area");
    const subEmail = showEmailSub && b.loginsMatch ? b.loginsMatch.email : "";
    const sub = showEmailSub ? "" : b.areas.join(", ");
    // Flags a mismatch between the Quo contact's own name and the name
    // actually read off their ID -- added 2026-09-12 per Aaron's direct
    // request to distinguish the two at a glance, not just on the detail
    // page. Real bug fixed 2026-09-17, reported by Aaron re: Leroy Tyse:
    // a plain substring check ("does Quo's name contain the ID name")
    // false-flagged any ID read in "Last, First" order -- the standard
    // format on most US driver's licenses -- because "tyse, leroy" is
    // never a literal substring of "leroy tyse", comma and word order
    // both breaking the match even though it's clearly the same name.
    // Confirmed as a real code bug, not a data problem: Aaron had already
    // corrected the OCR text to accurately read "Tyse, Leroy" and the
    // warning still didn't clear, since no amount of accurate data can
    // satisfy a check that only ever accepts one exact word order.
    // Fixed with a token-based comparison (namesLooselyMatch) instead --
    // every word in the ID name must appear somewhere in the Quo name,
    // in ANY order, so "Tyse, Leroy" now correctly matches "Leroy Tyse".
    // Still catches a genuine mismatch (different token content), and
    // still tolerates Quo having extra words (a suffix like "WMTB") the
    // same as the original substring check did.
    const idNameVal = b.loginsMatch && b.loginsMatch.idName;
    const idNameMismatch = idNameVal && b.quoName && !namesLooselyMatch(b.quoName, idNameVal);
    const idNameMismatchHtml = idNameMismatch
      ? `<span class="buyer-row-idname-flag" title="ID reads: ${escapeAttr(idNameVal)}">🪪⚠️ ID says "${escapeHtml(idNameVal)}"</span>`
      : "";
    // Last login (App: Logins sheet, via loginsMatch), last texted (Quo
    // conversation activity), and last called (calls_cache) -- restored
    // 2026-09-14 per Aaron's direct request: "details Cards should have
    // info about last login last call last text" (shown separately there,
    // in the restored status bar below) and "Compact Cards should have
    // the last contact info" (collapsed to one summary line just below,
    // via lastContactHtml -- the most recent of the three, regardless of
    // which channel it was).
    const lastLogin = b.loginsMatch ? b.loginsMatch.lastLogin : "";
    const loginDate = lastLogin ? formatBuyerDate(lastLogin) : "";
    const textedDate = formatBuyerDate(b.lastActivityAt);
    const calledDate = b.lastCallAt ? formatBuyerDate(b.lastCallAt) : "";
    const contactCandidates = [
      { iso: lastLogin, label: "Login" },
      { iso: b.lastActivityAt, label: "Texted" },
      { iso: b.lastCallAt, label: "Called" },
    ].filter((c) => c.iso);
    let lastContactHtml = "";
    if (contactCandidates.length > 0) {
      contactCandidates.sort((a, c) => new Date(c.iso).getTime() - new Date(a.iso).getTime());
      const mostRecent = contactCandidates[0];
      lastContactHtml = `<span class="buyer-row-compact-contact" title="Most recent of login/text/call">Last contact: ${mostRecent.label} ${formatBuyerDate(mostRecent.iso)}</span>`;
    }
    // At-a-glance signals -- ID on file, has logged in, and how many
    // showings are actually booked (today or later; a past-dated
    // appointment doesn't count as "booked" here, see the detail view's
    // Scheduled/Past split for the full history).
    const today = localTodayISO();
    const upcomingCount = (b.loginsMatch && b.loginsMatch.appointments ? b.loginsMatch.appointments : []).filter((a) => a.date >= today).length;
    const hasId = !!(b.loginsMatch && b.loginsMatch.idLink);
    const hasLoggedIn = everLoggedIn(b.loginsMatch);
    // DNC badge -- the only one of the old inline badges left; ID/login/
    // showing moved into the narrow right-side icon column below (see
    // buyerRowIconColumnHtml), added 2026-09-14 per Aaron's direct
    // request. Shown on both card types (unlike Hidden, which hides the
    // card from the default list entirely rather than badging it, DNC
    // still needs to appear at a glance since a DNC buyer's card stays
    // visible in the normal list).
    const dncBadgeHtml = b.dnc ? `<span class="buyer-badge dnc-badge" title="Do Not Contact/Call -- excluded from automated texts">🚫 DNC</span>` : "";
    const idExpBadge = idExpBadgeHtml(b.loginsMatch && b.loginsMatch.idExp);
    const badgesHtml = dncBadgeHtml || idExpBadge ? `<span class="buyer-row-badges">${dncBadgeHtml}${idExpBadge}</span>` : "";
    // Narrow right-side icon column, added 2026-09-14 per Aaron's direct
    // request ("create a narrow column on the very right of every buyer
    // card. 4 rows. Three dot, login, id, calendar icons from top to
    // bottom") -- shared between both card types, spans the card's full
    // height. The ⋮ menu button moves IN here (was its own independently
    // absolutely-positioned top-right button before) as the top row.
    // Fixed 4-slot layout, per Aaron's direct follow-up ("Space out the
    // icon so the three dot menu is always at the top right, and if
    // there is a calendar, it's always the bottom right") -- ALL FOUR
    // slots always render as real DOM elements (space-between in the
    // CSS), even when a slot has nothing to show, so the ⋮ button and
    // calendar icon stay pinned to the column's own top/bottom regardless
    // of whether the two middle slots are empty. Login/ID slots render
    // NO icon at all (not a negative/warning icon) when the signal is
    // absent, per his own follow-up ("If they've never signed in or
    // don't have id, please do not put any icon, just leave the space
    // empty") -- a real behavior change from the version this replaced,
    // which showed a ❌/⚠️ there instead of leaving it blank. Calendar
    // icon dropped to the same rule 2026-09-14 per his further follow-up
    // ("Calendar should only show if the buyer has a booked appointment")
    // -- previously always shown regardless of upcomingCount.
    const iconColHtml = `
      <div class="buyer-row-icon-col">
        <button type="button" class="buyer-row-menu-btn" data-phone="${escapeAttr(b.phone)}" aria-label="Card options" title="Card options">&#8942;</button>
        <span class="buyer-row-icon-col-item"${hasLoggedIn ? ` title="Has logged in"` : ""}>${hasLoggedIn ? "✅" : ""}</span>
        <span class="buyer-row-icon-col-item"${hasId ? ` title="ID on file"` : ""}>${hasId ? "🪪" : ""}</span>
        <span class="buyer-row-icon-col-item"${upcomingCount > 0 ? ` title="${upcomingCount} showing(s) booked"` : ""}>${upcomingCount > 0 ? "📅" : ""}</span>
      </div>
    `;
    // Card thumbnail, added 2026-09-12 per Aaron's direct request -- same
    // admin-id-photo blob-fetch as the detail view's full-size photo (a raw
    // Dropbox share link can't go straight into a plain <img src>, see
    // loadAdminIdPhoto's own comment), just rendered small via CSS. Wired
    // up below, same querySelectorAll(".admin-id-photo") pass the detail
    // view already uses.
    const idThumbHtml = b.loginsMatch && b.loginsMatch.idLink
      ? `<img class="buyer-row-thumb admin-id-photo" data-dropbox-link="${escapeAttr(b.loginsMatch.idLink)}" alt="ID on file">`
      : "";
    // Outline color, changed 2026-09-12 per Aaron's direct follow-up --
    // was a flat red for any upcoming appointment; now uses that buyer's
    // OWN current-stage color (STAGE_COLORS/stageColorFor) instead, so the
    // card border tells you roughly where they are in the pipeline at a
    // glance. Every card now gets this outline (2026-09-16 per Aaron's
    // direct request, "outline every card with the color associated with
    // its stage") -- previously only cards with an upcoming appointment
    // were outlined at all; that gate is gone, this is unconditional now.
    // Falls back to a neutral gray for a buyer with no stage set at all.
    // "Currently logged in" (added 2026-09-15 per Aaron's direct request)
    // still takes priority over the stage-color outline when both apply --
    // it's the more time-sensitive signal (they're on the site RIGHT NOW).
    const currentlyLoggedIn = isCurrentlyLoggedIn(b.loginsMatch && b.loginsMatch.lastLogin);
    const stageOutlineColor = currentlyLoggedIn
      ? CURRENTLY_LOGGED_IN_OUTLINE_COLOR
      : (stageColorFor(b.stage) || "#9ca3af");
    // Detailed-card layout, redone a third time 2026-09-12 per Aaron's
    // explicit correction -- NOT one unified grid. Two independent
    // stacked sections: top splits into two EQUAL HALVES (left = ID
    // photo, right = name/phone/badges); bottom is the sentiment/stage/
    // dates status bar, then the stage progress bar underneath it (see
    // statusBarHtml/progressBarHtml below -- both briefly replaced by just
    // the progress bar on 2026-09-14, restored the same day per Aaron's
    // follow-up: "Sentiment and stage drop down can remain on the details
    // card").
    //
    // Switched from <button> to a clickable <div> 2026-09-12 -- a <select>
    // and buttons (sentiment emoji, stage dropdown) can't validly nest
    // inside a <button>'s content model. role="button" + tabindex keep it
    // reachable/activatable via keyboard.
    const rowStyle = stageOutlineColor ? ` style="border-color:${stageOutlineColor};border-width:2px"` : "";
    // Status bar (sentiment emoji | stage dropdown | Login/Texted/Called
    // dates) -- DETAILED card only. Briefly removed from both card types
    // 2026-09-14, restored the same day for the detailed card per Aaron's
    // direct follow-up ("Sentiment and stage drop down can remain on the
    // details card... details Cards should have info about last login
    // last call last text"). Compact stays without it -- see
    // lastContactHtml (one collapsed summary line) and the label-less
    // progress bar below instead.
    // Progress bar -- both card types. showLabel is false for compact
    // (Aaron, 2026-09-14: "no need to write the name of the stage. Simply
    // show the progress bar"), true (default) for detailed, which still
    // shows the stage name underneath since that removal was never asked
    // for there. 2026-09-16: briefly moved under the stage dropdown/made
    // label-less on the DETAILED CARD specifically, per a misreading of
    // Aaron's request -- reverted the same day per his direct correction
    // ("that edit was not meant for the cards... I was talking about the
    // actual buyer page once the card has been clicked"). The real target
    // was the buyer detail page's own header -- see renderBuyerDetail's
    // detailHeaderHtml below for that version instead.
    const progressBarHtml = `<div class="buyer-row-progress">${renderStageProgressBarHtml(b)}</div>`;
    const compactProgressBarHtml = `<div class="buyer-row-progress">${renderStageProgressBarHtml(b, false)}</div>`;
    const statusBarHtml = `
      <div class="buyer-row-status-bar">
        <div class="status-bar-third status-bar-sentiment">
          <span class="sentiment-picker">${renderSentimentPickerHtml(b)}</span>
        </div>
        <div class="status-bar-third status-bar-stage">
          ${renderStageSelectHtml(b)}
        </div>
        <div class="status-bar-third status-bar-dates">
          ${loginDate ? `<span class="buyer-row-date" title="Last login">Login: ${loginDate}</span>` : ""}
          ${textedDate ? `<span class="buyer-row-date" title="Last texted">Texted: ${textedDate}</span>` : ""}
          ${calledDate ? `<span class="buyer-row-date" title="Last called">Called: ${calledDate}</span>` : ""}
        </div>
      </div>
    `;
    if (BUYERS_CARD_MODE === "compact") {
      // Compact card -- name + ID/login icons (ONLY when they actually
      // apply, added 2026-09-14 per Aaron's direct request: "I don't want
      // them taking up space if the person has never logged on and we
      // don't have ID on file" -- previously both always rendered, dimmed
      // when false) on line 1; area, email, and phone on line 2; a single
      // collapsed "last contact" line (restored 2026-09-14, most recent
      // of login/text/call -- see lastContactHtml above); the label-less
      // progress bar at the bottom.
      const areaText = b.areas && b.areas.length > 0 ? b.areas.join(", ") : "";
      const compactEmail = b.loginsMatch ? b.loginsMatch.email : "";
      // DNC-only now -- ID/login/showing icons moved into the shared
      // right-side icon column (iconColHtml above), 2026-09-14 per
      // Aaron's direct request.
      const compactIconsHtml = b.dnc
        ? `<span class="buyer-row-compact-icons"><span class="buyer-badge dnc-badge" title="Do Not Contact/Call -- excluded from automated texts">🚫 DNC</span></span>`
        : "";
      rows.push(`
        <div class="buyer-row buyer-row-compact" data-phone="${escapeHtml(b.phone)}" role="button" tabindex="0"${rowStyle}>
          ${iconColHtml}
          <div class="buyer-row-compact-line1">
            <span class="buyer-row-name">${labelHtml}</span>
            ${compactIconsHtml}
          </div>
          <div class="buyer-row-compact-line2">
            ${areaText ? `<span class="buyer-row-compact-area">${escapeHtml(areaText)}</span>` : ""}
            ${compactEmail ? `<span class="buyer-row-compact-email">${copyableTextHtml(compactEmail)}</span>` : ""}
            <span class="buyer-row-compact-phone">${phoneQuoLinkHtml(b.phone)}</span>
            ${idNameMismatchHtml}
          </div>
          ${lastContactHtml ? `<div class="buyer-row-compact-line3">${lastContactHtml}</div>` : ""}
          ${compactProgressBarHtml}
        </div>
      `);
    } else {
      rows.push(`
        <div class="buyer-row" data-phone="${escapeHtml(b.phone)}" role="button" tabindex="0"${rowStyle}>
          ${iconColHtml}
          <div class="buyer-row-top">
            <div class="buyer-row-top-half buyer-row-top-thumb-half">
              ${idThumbHtml || `<div class="buyer-row-thumb buyer-row-no-thumb"></div>`}
            </div>
            <div class="buyer-row-top-half buyer-row-top-info-half">
              <div class="buyer-row-main">
                <span class="buyer-row-name">${labelHtml}</span>
                ${badgesHtml}
                ${subEmail ? `<span class="buyer-row-sub">${copyableTextHtml(subEmail)}</span>` : sub ? `<span class="buyer-row-sub">${escapeHtml(sub)}</span>` : ""}
                ${idNameMismatchHtml}
              </div>
            </div>
          </div>
          ${statusBarHtml}
          ${progressBarHtml}
        </div>
      `);
    }
  }
  listEl.innerHTML = rows.join("");
  listEl.querySelectorAll(".buyer-row").forEach((el) => {
    el.addEventListener("click", () => showBuyerDetail(el.dataset.phone));
    el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); showBuyerDetail(el.dataset.phone); } });
  });
  listEl.querySelectorAll(".buyer-row-status-bar").forEach((el) => {
    el.addEventListener("click", (e) => e.stopPropagation());
  });
  listEl.querySelectorAll(".sentiment-btn").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const current = btn.classList.contains("sentiment-btn-selected");
      setBuyerSentiment(btn.dataset.phone, current ? "" : btn.dataset.sentiment);
    });
  });
  listEl.querySelectorAll(".stage-select").forEach((sel) => {
    sel.addEventListener("click", (e) => e.stopPropagation());
    sel.addEventListener("change", (e) => setBuyerStage(e.target.dataset.phone, e.target.value));
  });
  // Load card thumbnails lazily, same admin-id-photo wiring the detail view
  // uses -- deliberately AFTER the click-handler wiring above, so a slow
  // thumbnail fetch never blocks the list from being interactive.
  listEl.querySelectorAll(".admin-id-photo").forEach((img) => loadAdminIdPhoto(img, img.dataset.dropboxLink));
}

// Both save immediately, no confirm dialog (purely Aaron's own internal
// notes, never seen by a third party) -- update BUYERS_CACHE in place so
// the card reflects the change without waiting on the next background
// sync, then re-render.
// onDone, added 2026-09-12 -- these now also get called from the top of
// the buyer detail page (not just the list card), which needs to
// re-render ITSELF afterward, not the list underneath it. Defaults to the
// original list-card behavior when omitted.
async function setBuyerSentiment(phone, sentiment, onDone) {
  const token = getStoredAdminToken();
  try {
    const res = await fetch(`${ADMIN_API_URL}/admin/set-sentiment`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ phone, sentiment }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) { alert(`Couldn't save: ${(data && data.error) || res.status}`); return; }
    const buyer = findBuyer(phone);
    if (buyer) buyer.sentiment = sentiment;
    if (onDone) onDone(); else renderBuyersList();
  } catch (err) {
    alert(`Couldn't save: ${err}`);
  }
}

async function setBuyerStage(phone, stage, onDone) {
  const token = getStoredAdminToken();
  try {
    const res = await fetch(`${ADMIN_API_URL}/admin/set-stage`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ phone, stage }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) { alert(`Couldn't save: ${(data && data.error) || res.status}`); return; }
    const buyer = findBuyer(phone);
    if (buyer) buyer.stage = stage;
    if (onDone) onDone(); else renderBuyersList();
  } catch (err) {
    alert(`Couldn't save: ${err}`);
  }
}

// Manually corrects the OCR'd ID Name -- added 2026-09-14 per Aaron's
// direct request ("I would be able to click to edit this name if it
// doesn't look right"). Unlike sentiment/stage/hidden/dnc, idName is NOT
// hoisted onto the top-level buyer object server-side (see
// admin-buyers-worker.js's own "exposed at the TOP level" comment -- only
// those four are) -- it stays nested under loginsMatch, same as it's read
// in renderBuyerDetail, so the optimistic patch below targets
// buyer.loginsMatch.idName specifically (creating a bare loginsMatch object
// if this buyer never had one, e.g. a Quo-only contact with no App:Logins
// activity yet -- same "don't silently no-op" reasoning as the server's
// own syncBuyerToSheet auto-creating the row).
async function setIdName(phone, idName, onDone) {
  const token = getStoredAdminToken();
  try {
    const res = await fetch(`${ADMIN_API_URL}/admin/set-id-name`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ phone, idName }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) { alert(`Couldn't save: ${(data && data.error) || res.status}`); return; }
    const buyer = findBuyer(phone);
    if (buyer) {
      if (!buyer.loginsMatch) buyer.loginsMatch = {};
      buyer.loginsMatch.idName = idName;
    }
    if (onDone) onDone(); else renderBuyersList();
  } catch (err) {
    alert(`Couldn't save: ${err}`);
  }
}

// Sets (or clears) a buyer's hidden state -- added 2026-09-15 per Aaron's
// direct request. Same pattern as setBuyerSentiment/setBuyerStage above:
// optimistic BUYERS_CACHE update, then re-render (or the caller's own
// onDone, e.g. the swipe-to-hide toast's Undo action re-rendering just
// itself rather than the whole list).
async function setBuyerHidden(phone, hidden, onDone) {
  const token = getStoredAdminToken();
  try {
    const res = await fetch(`${ADMIN_API_URL}/admin/set-hidden`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ phone, hidden }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) { alert(`Couldn't save: ${(data && data.error) || res.status}`); return; }
    const buyer = findBuyer(phone);
    if (buyer) buyer.hidden = hidden;
    if (onDone) onDone(); else renderBuyersList();
  } catch (err) {
    alert(`Couldn't save: ${err}`);
  }
}

// Sets (or clears) a buyer's DNC (Do Not Contact/Call) flag -- added
// 2026-09-16 per Aaron's direct request ("label buyers as DNC... that
// will remove them from any automatic texting"). Same pattern as
// setBuyerHidden above; blocking the actual texts happens server-side
// (appointment-notifier-worker.js), this is just the write + optimistic
// cache update.
async function setBuyerDnc(phone, dnc, onDone) {
  const token = getStoredAdminToken();
  try {
    const res = await fetch(`${ADMIN_API_URL}/admin/set-dnc`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ phone, dnc }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) { alert(`Couldn't save: ${(data && data.error) || res.status}`); return; }
    const buyer = findBuyer(phone);
    if (buyer) buyer.dnc = dnc;
    if (onDone) onDone(); else renderBuyersList();
  } catch (err) {
    alert(`Couldn't save: ${err}`);
  }
}

// Links (coBuyerPhone set) or clears (coBuyerPhone "") a co-buyer slot --
// added 2026-09-15 per Aaron's direct request. No optimistic BUYERS_CACHE
// patch here (unlike setBuyerHidden/setBuyerSentiment/setBuyerStage
// above) -- the server looks the co-buyer's own name/email/idLink up
// itself from the live cache, so onDone always re-reads the buyer fresh
// via findBuyer() + a full loadBuyers() rather than trying to duplicate
// that lookup client-side.
async function setCoBuyer(phone, slot, coBuyerPhone, fullName, onDone) {
  const token = getStoredAdminToken();
  try {
    const res = await fetch(`${ADMIN_API_URL}/admin/set-co-buyer`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ phone, slot, coBuyerPhone, fullName }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) { alert(`Couldn't save: ${(data && data.error) || res.status}`); return; }
    await loadBuyers();
    if (onDone) onDone();
  } catch (err) {
    alert(`Couldn't save: ${err}`);
  }
}

// Reschedule/cancel/reactivate/outcome, added 2026-09-15 per Aaron's
// direct request ("click to reschedule or cancel existing appointments"
// on both the Appointments-tab cards and Buyer pages). One shared write
// underneath all of these (/admin/update-appointment overwrites ONE
// appointment slot's whole cell) -- see appointmentManageControlsHtml's
// own comment for the row/slot targeting.
async function updateAppointment(phone, slot, address, date, status, onDone) {
  const token = getStoredAdminToken();
  try {
    const res = await fetch(`${ADMIN_API_URL}/admin/update-appointment`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ phone, slot, address, date, status }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) { alert(`Couldn't save: ${(data && data.error) || res.status}`); return; }
    // Auto-advance Stage on a Completed outcome, added 2026-09-14 -- see
    // stageAfterShowingCompleted's own comment. Deliberately centralized
    // HERE rather than at each individual caller (the Mark-as-shown
    // checkbox AND the Outcome dropdown both end up calling this same
    // function with status: "Completed") -- one place covers both
    // present callers and any future one, rather than needing this same
    // three-line check duplicated at every call site. No onDone passed
    // to setBuyerStage -- this write's own success/failure shouldn't
    // block or double-render on top of THIS call's own onDone below;
    // best-effort with its own alert on failure is enough.
    if (status === "Completed") {
      const buyer = findBuyer(phone);
      const nextStage = stageAfterShowingCompleted(buyer ? buyer.stage : "");
      if (nextStage) await setBuyerStage(phone, nextStage, () => {});
    }
    if (onDone) onDone();
  } catch (err) {
    alert(`Couldn't save: ${err}`);
  }
}

// Real bug fix, 2026-09-16 -- Aaron reported an appointment for the 14th
// displaying as the 13th (and Alexis's 13th as the 12th): a bare
// date-only string like "2026-09-14" (no time/zone component -- exactly
// what appointment dates are) gets parsed by `new Date(...)` as UTC
// MIDNIGHT per the JS spec, then .toLocaleDateString renders it in the
// browser's LOCAL timezone -- in any zone behind UTC (Pacific included),
// UTC midnight of the 14th is still the AFTERNOON/EVENING of the 13th
// locally, so it displays one day early, every time, for everyone west
// of Greenwich. A real timestamp (has a "T", e.g. a login/message time)
// parses and displays correctly as-is -- this only ever bit bare
// calendar-date strings. Fixed by constructing the Date from its
// literal Y/M/D components (local, no UTC round-trip) whenever the
// string has no time component, leaving real timestamps untouched.
function parseLocalDateOrInstant(iso) {
  if (!iso) return null;
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (dateOnly) {
    const [, y, m, d] = dateOnly;
    return new Date(Number(y), Number(m) - 1, Number(d));
  }
  const d = new Date(iso);
  return isNaN(d.getTime()) ? null : d;
}
function formatShortDate(iso) {
  const d = parseLocalDateOrInstant(iso);
  if (!d) return "";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric" });
}

// Same as formatShortDate but WITH the year -- added 2026-09-15 per
// Aaron's direct request, specifically for the buyer detail page's own
// "Last activity (Quo)" fact (see renderBuyerDetail's facts array below).
// Kept as its own function rather than changing formatShortDate itself,
// which stays year-less everywhere else it's used (buyer-row cards,
// appointment cards) -- Aaron only asked for the year on this one line.
function formatDateWithYear(iso) {
  const d = parseLocalDateOrInstant(iso);
  if (!d) return "";
  return d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
}

// Combines formatDateWithYear + formatDaysSince (defined just below) into
// the one "Mon Day, Year (Nd ago)" format Aaron asked for on the buyer
// detail page's own Last activity (Quo) fact -- added 2026-09-15. Defined
// here even though it calls formatDaysSince (declared a few lines down) --
// function declarations are hoisted, so this is safe; only the RENDER-TIME
// call matters, not source order.
function formatDateWithYearAndSince(iso) {
  const datePart = formatDateWithYear(iso);
  return datePart ? `${datePart} (${formatDaysSince(iso)})` : "";
}

// Same idea, but ALSO keeps the time of day -- added 2026-09-15 per
// Aaron's direct follow-up, specifically for First login/Last login:
// "I would like the same format that we use for the last co-activity...
// Also keep the time of day in that first and last login info." Produces
// "Mon Day, Year, H:MMam/pm (Nd ago)".
function formatDateTimeWithYearAndSince(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const datePart = d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });
  const timePart = d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  return `${datePart}, ${timePart} (${formatDaysSince(iso)})`;
}

// "Currently logged in," added 2026-09-15 per Aaron's direct request --
// this app has no real live-session tracking (no logout/expiry concept,
// "logged in" is really just "submitted the login gate at some point"),
// so this is a recency heuristic: Last Login within the last hour reads
// as "probably still here" (confirmed with Aaron directly -- a tighter
// 15-minute window and a looser same-calendar-day window were the other
// two options considered).
const CURRENTLY_LOGGED_IN_WINDOW_MS = 60 * 60 * 1000;
function isCurrentlyLoggedIn(lastLoginIso) {
  if (!lastLoginIso) return false;
  const d = new Date(lastLoginIso);
  if (isNaN(d.getTime())) return false;
  return Date.now() - d.getTime() <= CURRENTLY_LOGGED_IN_WINDOW_MS;
}
// Light green outline for a currently-logged-in buyer's card AND their own
// detail page, added 2026-09-15 per Aaron's direct request ("highlight
// their card and their page with a light green outline").
const CURRENTLY_LOGGED_IN_OUTLINE_COLOR = "#86efac";

// "Days since" toggle for Texted/Called/Login on the buyer list, added
// 2026-09-11 per Aaron's direct request. Persisted in localStorage --
// same "remembered per-device convenience" pattern as favorites/viewed
// above, not something synced to the Sheet.
const BUYERS_DATE_MODE_STORAGE_KEY = "iah_buyers_date_mode";
let BUYERS_DATE_MODE = (() => {
  try { return localStorage.getItem(BUYERS_DATE_MODE_STORAGE_KEY) || "date"; } catch (e) { return "date"; }
})();
// "today" case changed 2026-09-14 per Aaron's direct request -- the bare
// word "today" carried no real information on a buyer card (when today?
// this morning, 5 minutes ago?). Now shows the actual time of day instead
// (no seconds), same convention formatDateTimeWithYearAndSince already
// uses elsewhere on the site -- simpler to keep consistent with than a
// separate "Nh Nm ago" relative format, and more useful at a glance.
function formatDaysSince(iso) {
  if (!iso) return "";
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  const days = Math.floor((Date.now() - d.getTime()) / 86400000);
  if (days <= 0) return d.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
  if (days === 1) return "1d ago";
  return `${days}d ago`;
}
// Picks formatShortDate or formatDaysSince based on the current toggle
// state -- single call site for every Texted/Called/Login date on a
// buyer card (briefly removed 2026-09-14, restored the same day per
// Aaron's follow-up request to bring Login/Texted/Called back on the
// detailed card, and a collapsed "last contact" summary back on compact).
function formatBuyerDate(iso) {
  return BUYERS_DATE_MODE === "days" ? formatDaysSince(iso) : formatShortDate(iso);
}

// Compact/Detailed card toggle, added 2026-09-13 per Aaron's direct
// request -- same localStorage-persisted-convenience pattern as
// BUYERS_DATE_MODE just above. "Detailed" (the pre-existing card) stays
// the default so nothing changes for anyone who hasn't touched the toggle.
const BUYERS_CARD_MODE_STORAGE_KEY = "iah_buyers_card_mode";
let BUYERS_CARD_MODE = (() => {
  try { return localStorage.getItem(BUYERS_CARD_MODE_STORAGE_KEY) || "detailed"; } catch (e) { return "detailed"; }
})();

// Compact/Detailed toggle for the Appointments tab's own cards (added
// 2026-09-14, extended from the Buyers tab's own toggle above) REMOVED
// the same day per Aaron's direct follow-up ("Remove detail view and the
// selector button") -- Compact is now the only appointment-card layout,
// no state var needed.

// Same BUYERS_DATE_MODE toggle, extended 2026-09-12 per Aaron's direct
// request to the Appointments tab's own date -- that one can be a FUTURE
// date (an upcoming showing) as often as a past one, which formatDaysSince
// above was never built for (it assumes "since", producing a nonsense
// negative-day "today" for anything not yet happened). This handles both
// directions: "Today", "in Nd", or "Nd ago".
// Real bug found and fixed 2026-09-12, Aaron caught it directly: a
// 2026-09-13 appointment showed as "Today" on 2026-09-12. Cause: `new
// Date(dateStr)` parses a bare "YYYY-MM-DD" as UTC MIDNIGHT, then this was
// diffed against Date.now() (the current precise instant) -- late enough
// in the day in a timezone behind UTC (Aaron's own America/Los_Angeles,
// UTC-7/-8), "tomorrow at UTC midnight" is only a few hours away in real
// time, and Math.round() collapsed that gap to 0 days. The fix: diff two
// CALENDAR DATE strings against each other (both parsed the same way, as
// UTC midnight), never against the live instant -- localTodayISO()
// already exists for exactly this "what's today, in the viewer's own
// timezone" concept, used elsewhere in this file for the same reason.
function daysBetweenDateStrings(fromStr, toStr) {
  const a = new Date(fromStr + "T00:00:00Z");
  const b = new Date(toStr + "T00:00:00Z");
  return Math.round((b - a) / 86400000);
}
// Spelled-out relative-day phrase, added 2026-09-14 per Aaron's direct
// request for the Buyer page's own Favorited & Scheduled list ("today or
// in one day or in two days right after the date") -- deliberately
// spelled out ("in 1 day"/"in 2 days"), not the abbreviated "in 1d"/"2d
// ago" shorthand formatApptDate's own "days" toggle mode uses elsewhere;
// shown ALONGSIDE the real date there, not as a replacement for it.
function relativeDayLabel(dateStr) {
  const days = daysBetweenDateStrings(localTodayISO(), dateStr);
  if (days === 0) return "today";
  if (days > 0) return days === 1 ? "in 1 day" : `in ${days} days`;
  return days === -1 ? "1 day ago" : `${-days} days ago`;
}
function formatApptDate(dateStr) {
  if (BUYERS_DATE_MODE !== "days") return formatShortDate(dateStr);
  const days = daysBetweenDateStrings(localTodayISO(), dateStr);
  if (days === 0) return "Today";
  if (days > 0) return days === 1 ? "in 1d" : `in ${days}d`;
  return days === -1 ? "1d ago" : `${-days}d ago`;
}

// Shared Reschedule/Cancel/Reactivate/Outcome controls for ONE
// appointment -- added 2026-09-15 per Aaron's direct request, used by
// BOTH renderApptCard (Appointments tab) and the buyer detail page's own
// Scheduled/Past Showings list, so the exact same markup+behavior shows
// up in both places rather than two separately-maintained versions.
// Requires phone+row+slot (added to the appointment object server-side
// the same day, see handleAdminActivity/admin-buyers-worker.js) to know
// which of the 10 "Appointment N" cells to target -- renders nothing at
// all if any of those are missing rather than a control that can't
// actually save anywhere.
// Both the Outcome dropdown AND Reschedule/Cancel now show on EVERY
// appointment card regardless of date -- added 2026-09-14 per Aaron's
// direct follow-up, after noticing Demi's card (date-wise not past) had
// Reschedule/Cancel but not Outcome, while Alexis's (genuinely past) had
// only Outcome: "I would actually like both of those options on all
// appointments regardless of if they were in the past or present or
// future." Previously these were mutually exclusive, gated on `isPast`
// (a.date < today) -- that gate now only decides the Outcome dropdown's
// EMPTY-value option label (still just one such option, still stored as
// "" either way -- handleAdminUpdateAppointment server-side only ever
// accepts "", "Canceled", or "Completed", so "No-show"/"Scheduled" must
// stay display-only labels on the SAME empty value, never a real distinct
// stored status; a real bug caught here before shipping: an earlier draft
// added "No-show" as its own literal option value, which the server would
// have rejected outright with "invalid status").
// Moved INSIDE the card-options (⋮) menu 2026-09-14 per Aaron's direct
// follow-up ("Move the outcomes dropdown inside the three dot menus") --
// previously rendered inline on the card face instead. Wired directly in
// openApptRowMenu now (which already has `a` in scope), so this function
// is HTML-only -- no data-* attributes needed on the <select> anymore.
function apptOutcomeSelectHtml(a) {
  if (!(a.phone && a.row && a.slot)) return "";
  const today = localTodayISO();
  const isPast = a.date < today;
  const emptyOptionLabel = isPast ? "No-show" : "Scheduled";
  return `
    <div class="appt-outcome-row">
      <label>Outcome
        <select class="appt-outcome-select">
          <option value=""${!a.status ? " selected" : ""}>${emptyOptionLabel}</option>
          <option value="Completed"${a.status === "Completed" ? " selected" : ""}>Completed</option>
          <option value="Canceled"${a.status === "Canceled" ? " selected" : ""}>Canceled</option>
        </select>
      </label>
    </div>
  `;
}

function findBuyer(phone) {
  return (BUYERS_CACHE || []).find((b) => b.phone === phone);
}

// BUYER_NAV_SNAPSHOT freezes the Prev/Next order for the duration of a
// detail-page visit -- added 2026-09-14 per Aaron's direct request: editing
// a buyer (stage, sentiment, etc.) can change where they'd now sort, and if
// Prev/Next recomputed sortedBuyers() live on every step, that edit could
// silently change what "next" even means mid-flip-through. Snapshotted
// once, when the page is actually ENTERED (from the list, a search jump, a
// co-buyer link, etc.) via the `keepSnapshot` opt being falsy; every
// showAdjacentBuyer() step reuses the same snapshot instead of taking a
// fresh one, so the position in the list only actually moves once you back
// out to the list itself (backToBuyersList -> renderBuyersList, a fresh
// sortedBuyers() call, same as always).
let BUYER_NAV_SNAPSHOT = null;
function showBuyerDetail(phone, opts = {}) {
  const buyer = findBuyer(phone);
  if (!buyer) return;
  CURRENT_BUYER_DETAIL_PHONE = phone;
  if (!opts.keepNavSnapshot) {
    BUYER_NAV_SNAPSHOT = sortedBuyers().map((b) => b.phone);
  }
  document.getElementById("buyers-list-view").classList.add("hidden");
  document.getElementById("buyers-detail-view").classList.remove("hidden");
  renderBuyerDetail(buyer);
  refreshQuoNameInBackground(phone);
  // Real link for TASK-000690 -- same pattern showDetail() already used for
  // listings (window.location.hash = `listing/${id}`), now actually
  // restorable on page load too, see restoreFromUrlHash(). encodeURIComponent
  // since phone numbers carry a literal "+".
  window.location.hash = `buyer/${encodeURIComponent(phone)}`;
}

// Fire-and-forget: checks the buyer's REAL current Quo contact name and
// self-heals the Sheet's cached copy (and this page's heading) if it's
// gone stale -- added 2026-09-14 per Aaron's direct request. Non-blocking
// (the page has already rendered with whatever name was cached) and
// silent on failure (a network hiccup here shouldn't surface an alert for
// something the buyer isn't even looking at yet). Only re-renders if the
// name actually changed AND the buyer is still the one on screen (the
// phone check guards against a slow response landing after Prev/Next
// already moved on).
async function refreshQuoNameInBackground(phone) {
  const token = getStoredAdminToken();
  try {
    const res = await fetch(`${ADMIN_API_URL}/admin/refresh-quo-name?phone=${encodeURIComponent(phone)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json();
    if (!res.ok || !data.ok || !data.changed) return;
    const buyer = findBuyer(phone);
    if (!buyer) return;
    buyer.quoName = data.quoName;
    if (CURRENT_BUYER_DETAIL_PHONE === phone) renderBuyerDetail(buyer);
  } catch (err) {
    // Silent -- see comment above.
  }
}

// Moves to the next/previous buyer, added 2026-09-12 per Aaron's direct
// request ("go to the next/previous card based on my sorting criteria").
// Originally triggered by a swipe gesture on the detail page (removed
// 2026-09-14, see the comment above showBuyerDetail) and now only by the
// Prev/Next arrow buttons -- the function itself is unchanged either way.
function showAdjacentBuyer(direction) {
  // Walks BUYER_NAV_SNAPSHOT (phones only, frozen at page-entry -- see its
  // own comment above showBuyerDetail) rather than a fresh sortedBuyers(),
  // so an edit made on the current buyer's page never reshuffles what
  // Prev/Next means mid-visit. Falls back to a fresh sort if somehow no
  // snapshot exists yet (defensive only -- showBuyerDetail always sets one).
  const list = BUYER_NAV_SNAPSHOT || sortedBuyers().map((b) => b.phone);
  if (list.length === 0) return;
  const phone = CURRENT_BUYER_DETAIL_PHONE;
  const idx = list.indexOf(phone);
  if (idx === -1) return; // current buyer got filtered out from under us -- nothing sane to step to
  const nextIdx = idx + direction;
  if (nextIdx < 0 || nextIdx >= list.length) return; // at an edge -- no wraparound
  const nextPhone = list[nextIdx];
  const next = findBuyer(nextPhone);
  if (!next) return; // buyer no longer exists in the cache at all -- nothing sane to step to
  showBuyerDetail(next.phone, { keepNavSnapshot: true });
  // Visual confirmation, added 2026-09-12 per Aaron's direct request ("I
  // have accidentally swiped before and didn't know that I was on a new
  // page") -- a brief slide-in toast naming who you just landed on and
  // which direction, plus a quick flash on the whole page content so a
  // swipe is unmistakably felt even if you don't read the toast text.
  flashSwipeIndicator(direction, next.quoName || (next.leadInfo && next.leadInfo.contactName) || next.phone);
}

function flashSwipeIndicator(direction, name) {
  const container = document.getElementById("buyers-detail-content");
  if (container) {
    container.classList.remove("swipe-flash-left", "swipe-flash-right");
    void container.offsetWidth; // force reflow so the animation restarts on back-to-back swipes
    container.classList.add(direction > 0 ? "swipe-flash-left" : "swipe-flash-right");
  }
  const existing = document.querySelector(".swipe-toast");
  if (existing) existing.remove();
  const toast = document.createElement("div");
  toast.className = "swipe-toast";
  toast.textContent = `${direction > 0 ? "→" : "←"} ${name}`;
  document.body.appendChild(toast);
  setTimeout(() => toast.remove(), 1000);
}

// Card menu (⋮ button -> small popup: Hide/Unhide) on a buyer-row card,
// replacing the old swipe-left-to-hide gesture -- 2026-09-14 per Aaron's
// direct request: swiping was throwing real "couldn't save: server error"
// alerts (most likely Google Sheets' own per-minute write-quota being hit
// by rapid/accidental repeat swipes, each one costing several sequential
// Sheets API calls -- see handleAdminSetHidden server-side; a deliberate
// tap is far less likely to trigger that than an easy-to-repeat gesture),
// and took a real gesture to discover at all. A single ⋮ button costs far
// less card space than a labeled button, per his own preference.
// Delegated on #buyers-list itself (not each .buyer-row), so this keeps
// working across every renderBuyersList() re-render without needing to be
// re-wired -- same reasoning as initCopyableTextDelegation/
// initPhoneQuoLinkDelegation above. One shared popup element (built lazily,
// reused across every card) rather than one per row, same pattern as the
// ID lightbox.
let buyerRowMenuPopupEl = null;
function getBuyerRowMenuPopup() {
  if (buyerRowMenuPopupEl) return buyerRowMenuPopupEl;
  const el = document.createElement("div");
  el.className = "buyer-row-menu-popup hidden";
  document.body.appendChild(el);
  buyerRowMenuPopupEl = el;
  return el;
}
function closeBuyerRowMenu() {
  if (buyerRowMenuPopupEl) buyerRowMenuPopupEl.classList.add("hidden");
}
function openBuyerRowMenu(btn, phone) {
  const buyer = findBuyer(phone);
  if (!buyer) return;
  const popup = getBuyerRowMenuPopup();
  const hideLabel = buyer.hidden ? "Unhide" : "Hide";
  popup.innerHTML = `<button type="button" class="buyer-row-menu-option" data-action="hide">${hideLabel}</button>`;
  const rect = btn.getBoundingClientRect();
  popup.style.top = `${rect.bottom + window.scrollY + 4}px`;
  popup.style.left = `${Math.max(8, rect.right + window.scrollX - 120)}px`;
  popup.classList.remove("hidden");
  popup.querySelector('[data-action="hide"]').addEventListener("click", (e) => {
    e.stopPropagation();
    closeBuyerRowMenu();
    toggleBuyerHidden(phone);
  });
}
function initBuyerRowMenuDelegation() {
  // Capture phase on document, NOT a bubble-phase listener on #buyers-list
  // -- same real gotcha already documented on initCopyableTextDelegation
  // above (and the same fix): the .buyer-row's own click-to-open-detail
  // listener is attached directly to the row and fires during the bubble
  // phase BEFORE a bubble-phase listener on an ancestor like #buyers-list
  // would ever see the click, so stopPropagation() there is too late.
  // Listening on document in the capture phase runs first, genuinely
  // preventing the row's own handler from ever seeing this click.
  document.addEventListener("click", (e) => {
    const btn = e.target.closest(".buyer-row-menu-btn");
    if (!btn) return;
    e.stopPropagation();
    const popup = getBuyerRowMenuPopup();
    const alreadyOpenForThis = !popup.classList.contains("hidden") && popup.dataset.forPhone === btn.dataset.phone;
    closeBuyerRowMenu();
    if (alreadyOpenForThis) return; // second click on the same button just closes it
    popup.dataset.forPhone = btn.dataset.phone;
    openBuyerRowMenu(btn, btn.dataset.phone);
  }, true);
  // Close on any click outside the popup/button, and on Escape -- same
  // dismiss behavior as every other popup/dropdown in this file. Plain
  // bubble phase is fine for these two -- nothing needs to be pre-empted.
  document.addEventListener("click", (e) => {
    if (e.target.closest(".buyer-row-menu-popup") || e.target.closest(".buyer-row-menu-btn")) return;
    closeBuyerRowMenu();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeBuyerRowMenu(); });
}

function toggleBuyerHidden(phone) {
  const buyer = findBuyer(phone);
  if (!buyer) return;
  const newHidden = !buyer.hidden;
  const name = buyer.quoName || (buyer.leadInfo && buyer.leadInfo.contactName) || buyer.phone;
  setBuyerHidden(phone, newHidden, () => {
    renderBuyersList();
    flashHiddenToast(newHidden, name, phone);
  });
}

// Toast confirming the hide/unhide, with an Undo action -- added
// 2026-09-15. A swipe is easy to trigger by accident (Aaron's own past
// feedback about the buyer-detail swipe, "I have accidentally swiped
// before and didn't know that I was on a new page," is exactly why the
// detail-page swipe got a visual confirmation too) -- hiding a buyer
// card is a more consequential accident than just landing on the wrong
// page, so this gets a real Undo button, not just a toast you glance at.
function flashHiddenToast(hidden, name, phone) {
  const existing = document.querySelector(".swipe-toast");
  if (existing) existing.remove();
  const toast = document.createElement("div");
  toast.className = "swipe-toast swipe-toast-with-undo";
  toast.innerHTML = `${hidden ? "Hidden" : "Unhidden"}: ${escapeHtml(name)} <button type="button" class="swipe-toast-undo">Undo</button>`;
  document.body.appendChild(toast);
  toast.querySelector(".swipe-toast-undo").addEventListener("click", () => {
    setBuyerHidden(phone, !hidden);
    toast.remove();
  });
  setTimeout(() => { if (toast.isConnected) toast.remove(); }, 4000);
}

let CURRENT_BUYER_DETAIL_PHONE = null;
// Removed 2026-09-14 per Aaron's direct request: swipe-to-navigate on the
// detail page (initBuyerDetailSwipe, wired in showBuyerDetail) is gone now
// that the Prev/Next arrow buttons (added 2026-09-15, buyer-nav-prev/next
// below) cover the same job without a touch gesture that could be
// triggered by accident. showAdjacentBuyer/flashSwipeIndicator are unchanged
// and still power those buttons.

// Real bug fixed 2026-09-12, found by Aaron directly: this used to just
// toggle visibility, never re-rendering the list -- so a sentiment/stage
// change made from the TOP of a buyer's detail page (setBuyerSentiment/
// setBuyerStage there mutate the shared BUYERS_CACHE object fine, but only
// re-render the detail view itself, via their onDone callback) never
// showed up on that buyer's own list card until something else happened
// to reload the whole list (switching tabs away and back). The list-card
// controls' own writes were never affected (they already call
// renderBuyersList() themselves) -- this was a one-way gap, not a data
// problem: BUYERS_CACHE was always current, the list's rendered DOM
// underneath just wasn't refreshed to match it.
// Scrolls back to the card you actually came from, added 2026-09-13 per
// Aaron's direct request -- previously this always landed back at the top
// of the list, which is disorienting on a long, sorted/filtered list when
// the buyer you were looking at is 40 cards down. Uses the SAME data-phone
// attribute the click handler below reads, and scrollIntoView's own
// "nearest"/"center" behavior rather than hand-computing an offset, so it
// stays correct regardless of card height (compact vs. detailed mode).
function backToBuyersList() {
  const phone = CURRENT_BUYER_DETAIL_PHONE;
  document.getElementById("buyers-detail-view").classList.add("hidden");
  document.getElementById("buyers-list-view").classList.remove("hidden");
  // Matches backToList()'s own pattern for listings -- clear the hash so
  // the URL bar doesn't keep pointing at a buyer page you've navigated
  // away from. Added 2026-09-18 alongside showBuyerDetail's own hash-set.
  history.replaceState(null, "", window.location.pathname);
  renderBuyersList();
  if (phone) {
    const row = document.querySelector(`.buyer-row[data-phone="${cssEscapeAttrValue(phone)}"]`);
    if (row) row.scrollIntoView({ block: "center" });
  }
}

// Minimal CSS.escape-alike for a data-attribute value used inside a
// querySelector string -- phones are already E.164 ("+15555555555"), whose
// only special CSS-selector character is the leading "+", but this escapes
// defensively rather than assuming that never changes.
function cssEscapeAttrValue(value) {
  if (window.CSS && typeof CSS.escape === "function") return CSS.escape(value);
  return String(value).replace(/[^a-zA-Z0-9_-]/g, (ch) => `\\${ch}`);
}

// Two links: the openphone:// scheme (documented at
// https://support.quo.com/core-concepts/integrations/deep-linking) opens
// that phone number's conversation directly in the Quo mobile app if
// installed. The browser ("Open in Quo (browser)") button that used to
// sit alongside this was REMOVED ENTIRELY 2026-09-14 per Aaron's direct
// request -- he has the Quo app on his desktop too, so the browser
// fallback (which also needed a saved Quo contact ID to build a URL at
// all, unlike this app link) no longer serves any purpose for him. This
// no longer takes a webUrl/quoUrl parameter at all -- see phoneQuoLinkHtml
// just below for the same app-only link used inline wherever a bare phone
// number is displayed (buyer rows, appt cards, detail-page facts), and
// this wrapped/button version for the top-of-buyer-page placement.
function quoAppLinkHtml(phone) {
  if (!phone) return "";
  return `<div class="buyer-quo-links"><a href="openphone://message?number=${encodeURIComponent(phone)}" class="btn-primary buyer-quo-link">Open in Quo app</a></div>`;
}

// Every phone number displayed anywhere (buyer rows -- compact AND
// detailed --, appointment cards, buyer detail-page facts) opens that
// number's Quo conversation directly when clicked, added 2026-09-14 per
// Aaron's direct request. This REPLACES the earlier click-to-copy
// behavior for phone numbers specifically (copyableTextHtml/
// copyTextToClipboard below are still used for EMAIL addresses, which
// have no Quo deep link) -- a real <a href="openphone://..."> needs no
// JS to navigate on click, just a capture-phase stopPropagation so it
// doesn't ALSO bubble up into whatever clickable card it sits inside (see
// initPhoneQuoLinkDelegation below, same pattern initCopyableTextDelegation
// already uses for the same reason).
// Ever signed in: either date counts (2026-11-12). A row can have a Last
// Login with a blank First Login; Eric Johnson showed ❌ right after signing in.
function everLoggedIn(lm) { return !!(lm && (lm.firstLogin || lm.lastLogin)); }

function phoneQuoLinkHtml(phone) {
  if (!phone) return "";
  return `<a href="openphone://message?number=${encodeURIComponent(phone)}" class="phone-quo-link">${escapeHtml(phone)}</a>`;
}

function renderBuyerDetail(buyer) {
  const lm = buyer.loginsMatch;
  const container = document.getElementById("buyers-detail-content");

  // Real bug, fixed 2026-09-11: a raw Dropbox shared link doesn't render
  // as an image via a plain <img src> -- it's an HTML preview page, not
  // image bytes. Same reason the visitor-facing My Info tab never does
  // this either (see loadIdPhotoThumbnail) -- render a blank <img> here
  // and fill it in via loadAdminIdPhoto() below, after this HTML is in
  // the DOM, same fetch+blob-URL pattern.
  // Click-to-view/upload, added 2026-09-12 per Aaron's direct request
  // ("click on the ID photo to update ID or add id... or see it in full
  // screen") -- replaces the plain link-to-Dropbox. Clicking the photo
  // (or the empty placeholder, if there's no ID yet) opens a lightbox
  // (openIdLightbox) with the full-size image and an "Upload new ID"
  // action in the same place, whether or not one's on file yet.
  const idPhoto = lm && lm.idLink
    ? `<img class="buyer-id-photo admin-id-photo buyer-id-photo-clickable" data-dropbox-link="${escapeAttr(lm.idLink)}" data-phone="${escapeAttr(buyer.phone)}" alt="ID on file (click to view or replace)">`
    : `<div class="buyer-no-id-clickable" data-phone="${escapeAttr(buyer.phone)}">No ID on file. Click to add one.</div>`;

  // Background image scan (see IMAGES_CACHE_KEY server-side) found images
  // in this buyer's texts and they have no ID on file yet -- flagged for
  // Aaron to actually look at, never auto-filed as their ID. Added
  // 2026-09-11 per Aaron's direct request to search Quo conversations for
  // ID photos, not just the Dropbox folder.
  const possibleIdHtml = !(lm && lm.idLink) && buyer.possibleIdImages && buyer.possibleIdImages.length
    ? `<div class="buyer-section possible-id-flag">
        <h3>📷 Possible ID sent via text</h3>
        <p>No ID on file yet, but this buyer sent ${buyer.possibleIdImages.length} image(s) in their texts. Check if one is their ID:</p>
        <div class="possible-id-images">
          ${buyer.possibleIdImages.map((url) => `<a href="${escapeAttr(url)}" target="_blank" rel="noopener"><img src="${escapeAttr(url)}" class="buyer-id-photo" alt="Possible ID from text"></a>`).join("")}
        </div>
      </div>`
    : "";

  // Three distinct name sources, added 2026-09-12 per Aaron's direct
  // request ("distinguish between the Quo name for a contact and their
  // login name for IAH and the name pulled from the ID") -- these can
  // genuinely disagree (a garbage/placeholder Quo name is a real example
  // found the same day: Angela McDonald's Quo contact was literally named
  // "WMTB CHURCH ST NO NAME" even though her real ID OCR'd cleanly).
  // "Quo Name" and "Areas" removed from this plain list 2026-09-12 --
  // Quo Name is now the page's own <h2> (click to edit, see
  // buyer-name-editable below), and Areas gets its own clickable block
  // right after it (buyer-areas-editable) -- both to save space (per
  // Aaron's direct request) and because they're editable now, unlike
  // everything else still in this read-only list.
  // Ever-logged-in indicator, added 2026-09-14 per Aaron's direct request,
  // shown right next to Login Name so it reads at a glance without having
  // to check First/Last login further down. Based on firstLogin (not
  // lastLogin, not isCurrentlyLoggedIn -- this is a lifetime "ever," not a
  // "currently online" signal, which the 🟢 on Last Login already covers).
  const hasEverLoggedIn = everLoggedIn(lm);
  const loginStatusIconHtml = hasEverLoggedIn
    ? `<span class="login-status-icon login-status-yes" title="Has logged in at least once">✅</span>`
    : `<span class="login-status-icon login-status-no" title="Never logged in">❌</span>`;

  const facts = [
    ["Phone", buyer.phone],
    ["Email", (lm && lm.email) || ""],
    ["First login", (lm && lm.firstLogin) ? formatDateTimeWithYearAndSince(lm.firstLogin) : ""],
    ["Last login", (lm && lm.lastLogin)
      ? `${formatDateTimeWithYearAndSince(lm.lastLogin)}${isCurrentlyLoggedIn(lm.lastLogin) ? " 🟢 Currently logged in" : ""}`
      : ""],
    // Cross-referenced from a Glide-app login with no phone on its own
    // App: Logins row -- added 2026-09-11 per Aaron's direct request. See
    // matchEmailToContact's own comment server-side for how the identity
    // was recovered.
    ["Login Source", lm && lm.viaGlide ? "Glide App" : ""],
    ["Agreed to terms", (lm && lm.agreed) || ""],
    // Year added 2026-09-15 per Aaron's direct request (formatShortDate,
    // used everywhere else, deliberately stays year-less -- see
    // formatDateWithYear's own comment). "Time since" (formatDaysSince,
    // already used elsewhere for the same days-since-a-date concept)
    // appended on this SAME line, also per his direct request -- he
    // first said "sentiment," then corrected himself: "I didn't mean
    // sentiment I meant the time since."
    // Switched to formatDateTimeWithYearAndSince 2026-09-14 per Aaron's
    // direct request -- same date+time+days-since format First/Last Login
    // use above, not the date-only version this used to call
    // (formatDateWithYearAndSince, now unused -- no other caller left).
    ["Last activity (Quo)", formatDateTimeWithYearAndSince(buyer.lastActivityAt)],
  ].filter(([, v]) => v);

  // Phone/Email copy-to-clipboard, added 2026-09-12 per Aaron's direct
  // request -- these two facts get the copyable-text treatment, everything
  // else in this list stays plain escaped text.
  // Phone and Email are both click-to-copy again (2026-11-12, Aaron: "When
  // clicking on the phone number on a buyer page, I'd like it to be copied
  // to clipboard, similar to how the email is now"). Reverses the
  // 2026-09-14 Quo-link split on this page only; the Quo app button at the
  // top still opens the conversation, and list/appointment rows keep
  // phoneQuoLinkHtml.
  //
  // Login Name (IAH) rendered separately, ahead of the filtered facts list,
  // so it always shows (even with no name on file) and can carry the
  // ever-logged-in checkmark/X next to it -- added 2026-09-14.
  const loginNameHtml = `<div class="detail-field"><span class="label">Login Name (IAH)</span><span class="value">${escapeHtml((lm && lm.name) || "(none)")} ${loginStatusIconHtml}</span></div>`;
  // ID Name (OCR) also rendered separately now, click-to-edit -- added
  // 2026-09-14 per Aaron's direct request ("I would be able to click to
  // edit this name if it doesn't look right"), same interaction pattern as
  // the Quo name heading (buyer-name-editable) just below. Always shown
  // (even blank) so there's a consistent place to add/correct it even
  // before an ID's been linked -- same reasoning as Login Name above.
  const idNameValue = (lm && lm.idName) || "";
  const idNameHtml = `<div class="detail-field"><span class="label">ID Name (OCR)</span><span class="value buyer-idname-editable" data-phone="${escapeAttr(buyer.phone)}" data-id-name="${escapeAttr(idNameValue)}" tabindex="0" title="Click to edit">${idNameValue ? escapeHtml(idNameValue) : "(none)"}</span></div>`;
  const factsHtml = loginNameHtml + idNameHtml + facts.map(([k, v]) => `<div class="detail-field"><span class="label">${k}</span><span class="value">${k === "Phone" || k === "Email" ? copyableTextHtml(String(v)) : escapeHtml(String(v))}</span></div>`).join("");

  // Lead Info section REMOVED 2026-09-15 per Aaron's direct request ("get
  // rid of the lead info section on the buyer page for leads that came
  // from the buyer tab of the filling sheet") -- this pulled live from
  // the Filling Sheet's separate BUYERS tab (rating, preferences, company/
  // landlord, first-contact address, date added), added 2026-09-11.
  // Every buyer who ever had this section populated is, by construction,
  // exactly a "buyer.leadInfo" match -- i.e. a BUYERS-tab-sourced lead --
  // so there's no narrower subset to preserve here; the whole section is
  // gone. Its two most useful facts already have a permanent home now:
  // First Contact Address -> App: Logins' own Viewed Properties column
  // (backfilled directly, not read from here), Date Added -> App:
  // Logins' new First Contact Date column (AL, backfilled from either
  // this same BUYERS-tab field or, preferably, a buyer's own real Quo
  // conversation history where one exists -- see SESSION_LOG.md). The
  // buyer.leadInfo object itself (and its contactName fallback used
  // elsewhere for buyers with no Quo name) is UNCHANGED -- only this
  // rendered section is gone.

  // Viewed Properties -- REMOVED from display 2026-09-14 per Aaron's
  // direct request, after confirming what it actually was: a passive log
  // of every listing detail page this buyer clicked into on the site (see
  // recordViewed() in showDetail()), not an in-person showing -- distinct
  // from Shown/Scheduled/Past below. His own framing ("I'm not sure if
  // that's really useful anymore") plus the assessment that it rarely
  // gets acted on and just adds scroll length. recordViewed() itself is
  // UNCHANGED -- still recording lm.viewed every time -- this only stops
  // rendering it here, so bringing it back is a one-line revert if ever
  // wanted, no data ever stops being collected.

  // Shown Properties -- Aaron's own admin-side record of what he's
  // personally shown/let this buyer into, added 2026-09-11 per his direct
  // request. Editable here (unlike Viewed above): a text input backed by
  // A custom JS-driven suggestion dropdown, not a native <datalist> --
  // reverted 2026-09-11 per Aaron's follow-up report that the native
  // datalist rendered its suggestions "in the keyboard" rather than as a
  // real dropdown (a known real limitation: mobile Safari/Chrome render
  // <datalist> inconsistently, sometimes as a thin strip competing with
  // the keyboard instead of a proper list). initShownPropertyAutocomplete()
  // below builds the actual dropdown, filtered live against
  // SHOWN_AVAILABLE_ADDRESSES as you type. Already-shown addresses
  // excluded so it only ever suggests something new to add. Needs lm.row
  // (the buyer's real Sheet row, added server-side 2026-09-11) -- if
  // that's somehow missing, the add control just doesn't render rather
  // than posting a request with no way to target a row.
  const alreadyShown = new Set(lm && lm.shown ? lm.shown : []);
  // Deliberately NOT Available-only, per Aaron's direct follow-up
  // (2026-09-12) -- this is a historical record of what he's actually
  // shown someone, which can genuinely include a property that's since
  // gone Pending/Sold. A same-day-earlier change had restricted this to
  // Available-only (reasonable for scheduling a NEW showing, wrong for
  // logging a past one) -- reverted here; Schedule a Showing below keeps
  // its own Available-only filter, that one's correct as-is.
  // The same box also feeds "♥ Favorite" (2026-11-20), so a toured home
  // stays suggested until it's both toured and favorited.
  const alreadyFav = new Set(lm && lm.favorites ? lm.favorites : []);
  SHOWN_AVAILABLE_ADDRESSES = (ALL_LISTINGS || [])
    .filter((l) => !(alreadyShown.has(l.address) && alreadyFav.has(l.address)))
    .map((l) => l.address);
  // Date(s) shown, added 2026-09-14 per Aaron's direct request ("I would
  // like to have the dates that it was shown displayed on the Buyer page
  // right underneath the address") -- lm.shown itself is just a flat list
  // of addresses with no date of its own (it's added to either by the
  // manual "Mark shown" control right below, or automatically when an
  // appointment gets marked Completed -- see markApptShownAndCompleted's
  // own comment), so the date comes from cross-referencing this buyer's
  // OWN appointments for that same address with status Completed. An
  // address can have more than one completed showing (re-shown later), so
  // every matching date is shown, most recent first; an address added via
  // the manual control with no matching appointment just shows no date.
  const shownDatesByAddress = new Map();
  for (const a of (lm && lm.appointments ? lm.appointments : [])) {
    if (a.status !== "Completed") continue;
    if (!shownDatesByAddress.has(a.address)) shownDatesByAddress.set(a.address, []);
    shownDatesByAddress.get(a.address).push(a.date);
  }
  for (const dates of shownDatesByAddress.values()) dates.sort((x, y) => y.localeCompare(x));
  // Deposit Property -- added 2026-11-07 per Aaron: a checkbox next to each
  // shown house marks the one the deposit was made on. One at a time:
  // checking another moves it; unchecking clears it. The notifier worker
  // copies it onto the buyer's Trello card (SF - FILLING board).
  const depositProperty = (lm && lm.depositProperty) || "";
  const shownAddHtml = lm && lm.row ? `
    <div class="shown-add-row">
      <div class="autocomplete-wrap">
        <input type="text" id="shown-property-input" placeholder="Type an address…" autocomplete="off">
        <div id="shown-property-suggestions" class="autocomplete-dropdown hidden"></div>
      </div>
      <button type="button" id="shown-add-btn" data-row="${lm.row}" class="btn-outline">Mark toured</button>
      <button type="button" id="fav-add-btn" data-row="${lm.row}" class="btn-outline" title="Favorite this home for the buyer. They'll see the heart on their phone and get its status texts.">♥ Favorite</button>
    </div>
  ` : "";

  // Split into Scheduled (today or later) vs Past, added 2026-09-11 per
  // Aaron's direct request -- previously one flat list with no distinction.
  const todayForAppts = localTodayISO();
  const scheduledAppts = (lm && lm.appointments ? lm.appointments : []).filter((a) => a.date >= todayForAppts);
  const pastAppts = (lm && lm.appointments ? lm.appointments : []).filter((a) => a.date < todayForAppts);
  // Availability badge only on UPCOMING showings (not past ones) -- added
  // 2026-09-15 per Aaron's direct request ("scheduled showings on the
  // Buyer page should have a green checkmark if they are still available
  // and automatically switch to a Red X if they have gone unavailable").
  // A past showing's current availability isn't the same actionable
  // signal, so that list stays as it was.
  // appointmentManageControlsHtml needs a.phone -- lm.appointments entries
  // don't carry it individually (scoped to this one buyer already), so
  // it's merged in here from the buyer object itself. Added 2026-09-15
  // per Aaron's direct request ("click to reschedule or cancel existing
  // appointments... on Buyer pages") -- same shared controls/wiring the
  // Appointments-tab cards use (renderApptCard/wireAppointmentManageControls).
  // linkToAppointment (Scheduled only, per Aaron's direct request: "Under
  // scheduled showings on the Buyer page when I click on that scheduled
  // showing I'd like it to take me to the Appointment page and the card
  // for the showing") -- Past showings stay non-clickable, unchanged.
  // data-address/data-date match what renderApptCard's own outer div now
  // carries, so goToAppointmentFromBuyer can find the same card there.
  // The manage controls below (Reschedule/Cancel/Outcome) already
  // stopPropagation on every one of their own click targets (see
  // wireAppointmentManageControls), so nesting this new click handler
  // around them is safe -- clicking Reschedule etc. won't ALSO navigate.
  // Switched from always-visible appointmentManageControlsHtml to the
  // same card-options (⋮) menu the Appointments tab's own cards use --
  // added 2026-09-14 per Aaron's direct request to compact this whole
  // section ("taking up less space on that page"). apptRowMenuBtnHtml
  // itself is unchanged (position:absolute by default, for a real
  // appt-card) -- .buyer-list-item .appt-row-menu-btn in style.css
  // overrides that to sit inline at the end of this flat row instead;
  // same class, same delegation, same popup either way.
  // (apptItem, the old Past Showings row, removed 2026-11-13: folded into the Properties list below.)
  // Schedule a showing, added 2026-09-12 per Aaron's direct request ("set
  // an appointment for a buyer for a property from their Buyer page
  // myself"). Same autocomplete pattern as Shown Properties above, but
  // against every Available listing (not excluding already-shown ones --
  // a second showing at the same property is a normal thing to schedule).
  // Available-only filter added same day per Aaron's follow-up ("only
  // display available properties there") -- matches the same filter the
  // visitor-facing Get Started page already applies
  // (getStartedAvailableListings). Writes through /admin/add-appointment
  // into the SAME Appointment 1-10 columns the public booking flow uses,
  // so the property-card admin badge and this same buyer's own Scheduled
  // Showings list above both pick it up automatically, no separate
  // rendering needed.
  APPOINTMENT_AVAILABLE_ADDRESSES = (ALL_LISTINGS || []).filter((l) => l.status === "Available").map((l) => l.address);
  // Collapsed to just an open-a-lightbox button, 2026-09-16 per Aaron's
  // direct request ("save space on the Buyer page by just having
  // schedule a showing via button and a lightbox opens up to choose the
  // property and date") -- the address-autocomplete + date-select +
  // Schedule form itself moved into openScheduleApptLightbox below,
  // unchanged otherwise (same /admin/add-appointment write, same
  // Available-only address list).
  const scheduleApptHtml = lm && lm.row ? `
    <div class="buyer-section">
      <button type="button" class="btn-outline schedule-appt-open-btn" data-phone="${escapeAttr(buyer.phone)}" data-row="${lm.row}">+ Schedule a Showing</button>
    </div>
  ` : "";

  // Favorited + Scheduled combined into ONE list, added 2026-09-14 per
  // Aaron's direct request, refined the same day to a real two-line-per-
  // property format ("each property to take up two lines. On the first
  // line would be a heart if favorited and the green checkmark or the red
  // X depending on availability and then the address... if there is a
  // viewing scheduled, on the second line would be a calendar icon and
  // details about the viewing"). Unlike the first pass, a property that's
  // BOTH favorited and scheduled now shows BOTH facts on its own single
  // entry (heart on line 1, calendar line 2) rather than one fact winning
  // over the other -- keyed by address, `favorited` and `appt` tracked
  // independently per property rather than a single type. Past Showings
  // stays its OWN separate list below, not folded in here -- a completed
  // viewing is a different fact than "still interested/booked."
  // ONE Properties list, 2026-11-13 (Aaron: "Combine them"). Replaces
  // Favorited & Scheduled, Past Showings and Shown Properties. Each house
  // shows once: heart if favorited, the availability check/X, the address,
  // the Deposit box; then a line per fact: next showing (📅), a past
  // showing with no outcome ("needs outcome", so it isn't lost when the
  // slot is cleared by the next booking), and toured (👀; Aaron: "don't use
  // the green check if viewed. Because checks and exes are used to show the
  // houses current availability"). Toured = in Shown Properties or a
  // Completed showing, the same rule the Reserve button uses.
  const shownSet = new Set(lm && lm.shown ? lm.shown : []);
  const propMap = new Map();
  const prop = (address) => {
    if (!propMap.has(address)) propMap.set(address, { address, favorited: false, next: null, needsOutcome: [], toured: false });
    return propMap.get(address);
  };
  if (lm && lm.favorites) for (const address of lm.favorites) prop(address).favorited = true;
  for (const a of scheduledAppts) { const p = prop(a.address); if (!p.next || a.date < p.next.date) p.next = a; }
  for (const a of pastAppts) { if (!a.status) prop(a.address).needsOutcome.push(a); }
  for (const address of shownSet) prop(address).toured = true;
  for (const address of shownDatesByAddress.keys()) prop(address).toured = true;
  if (depositProperty) prop(depositProperty);
  const propRank = (p) => (p.next ? 0 : p.needsOutcome.length ? 1 : p.toured ? 2 : 3);
  const propItems = [...propMap.values()].sort((x, y) => {
    const r = propRank(x) - propRank(y);
    if (r) return r;
    if (x.next && y.next) return x.next.date.localeCompare(y.next.date);
    return x.address.localeCompare(y.address);
  });
  const propItemHtml = (item) => {
    // Address -> that property's own page (2026-11-12, Aaron). The rest of
    // a row with a coming showing opens its appointment card.
    const listing = (ALL_LISTINGS || []).find((l) => l.address === item.address);
    const addressHtml = listing
      ? `<span class="buyer-property-link" data-open-listing="${escapeAttr(listing.id)}" role="link" tabindex="0" title="Open this property">${escapeHtml(item.address)}</span>`
      : escapeHtml(item.address);
    const depositBox = `<label class="deposit-property-check" title="The house this buyer's deposit is for (fills their Trello card)"><input type="checkbox" class="deposit-property-cb" data-address="${escapeAttr(item.address)}"${depositProperty === item.address ? " checked" : ""}> Deposit</label>`;
    const lines = [];
    if (item.next) lines.push(`📅 ${escapeHtml(formatApptDate(item.next.date))} (${relativeDayLabel(item.next.date)})${item.next.status === "Canceled" ? " · Canceled" : ""}${apptRowMenuBtnHtml({ ...item.next, phone: buyer.phone })}`);
    for (const a of item.needsOutcome.sort((x, y) => y.date.localeCompare(x.date))) lines.push(`<span class="needs-outcome">📅 ${escapeHtml(formatApptDate(a.date))}, needs outcome</span>${apptRowMenuBtnHtml({ ...a, phone: buyer.phone })}`);
    if (item.toured) {
      const dates = shownDatesByAddress.get(item.address) || [];
      const remove = shownSet.has(item.address) && lm && lm.row ? `<button type="button" class="shown-remove-btn" data-row="${lm.row}" data-address="${escapeAttr(item.address)}" title="Remove from toured (Shown Properties)">Remove</button>` : "";
      lines.push(`<span>👀 Toured${dates.length ? ` ${dates.map((d) => escapeHtml(formatApptDate(d))).join(", ")}` : ""}</span>${remove}`);
    }
    if (!lines.length && depositProperty === item.address && !item.favorited) lines.push("Deposit property");
    const clickable = item.next ? ` data-address="${escapeAttr(item.address)}" data-date="${escapeAttr(item.next.date)}" role="button" tabindex="0"` : "";
    return `<div class="buyer-list-item buyer-property-item${item.next ? " buyer-appt-item-clickable" : ""}"${clickable}>
      <div class="buyer-list-item-line1">${item.favorited ? (lm && lm.row ? `<span class="fav-remove-btn" data-row="${lm.row}" data-address="${escapeAttr(item.address)}" role="button" tabindex="0" title="Remove this favorite">❤️</span> ` : "❤️ ") : ""}${listingAvailabilityBadgeHtml(item.address)} ${addressHtml}${depositBox}</div>
      ${lines.map((l) => `<div class="buyer-list-item-line2">${l}</div>`).join("")}
    </div>`;
  };
  const propertiesHtml = `<div class="buyer-section"><h3>Properties${propItems.length ? ` (${propItems.length})` : ""}</h3>${propItems.map(propItemHtml).join("")}${shownAddHtml}</div>`;

  // Always 2 slots now (empty ones kept, not filtered out server-side --
  // see admin-buyers-worker.js's own comment), added 2026-09-15 per
  // Aaron's direct request: "there should be co-buyers line where
  // co-buyers they have added from their UI will be listed, or I can
  // click to associate and link co-buyers, which will then be displayed
  // in their UI." Linking here writes the SAME Z/AA columns the buyer's
  // own My Info tab reads/writes (handleAdminSetCoBuyer, admin/worker.js
  // -- same buildCoBuyerCell format), so it shows up there too. A
  // populated slot whose phone matches an EXISTING tracked buyer
  // (findBuyer) is clickable straight to that buyer's own page, per
  // Aaron's same-day follow-up ("When I click on each existing co-buyer
  // in a Buyer page it'll go straight to that buyer's page").
  const coBuyerSlots = (lm && lm.coBuyers && lm.coBuyers.length === 2) ? lm.coBuyers : [{ slot: 1, empty: true }, { slot: 2, empty: true }];
  // Wrapped in a native <details>/<summary> accordion, added 2026-09-14
  // per Aaron's direct request ("the co-buyers would be inside an
  // accordion to take up less space") -- collapsed by default, no JS
  // needed to toggle it (native element), and doesn't interfere with the
  // per-slot search/change/remove interactions inside, which only ever
  // depend on their OWN local visibility state, not this outer one.
  // populatedCoBuyerCount shown in the summary so it's visible at a
  // glance even collapsed (e.g. "Co-Buyers (1)"), same "count in the
  // heading" convention every other section on this page already uses.
  const populatedCoBuyerCount = coBuyerSlots.filter((c) => !c.empty).length;
  const coBuyersHtml = `
    <details class="buyer-section buyer-cobuyers-section">
      <summary>Co-Buyers${populatedCoBuyerCount ? ` (${populatedCoBuyerCount})` : ""}</summary>
      ${coBuyerSlots.map((c) => {
        if (c.empty) {
          return `
            <div class="co-buyer-block co-buyer-empty" data-phone="${escapeAttr(buyer.phone)}" data-slot="${c.slot}">
              <span class="co-buyer-add-prompt">+ Add co-buyer</span>
              <div class="co-buyer-search-wrap autocomplete-wrap hidden">
                <input type="text" class="co-buyer-search-input" placeholder="Search buyers…" autocomplete="off">
                <div class="co-buyer-search-suggestions autocomplete-dropdown hidden"></div>
              </div>
            </div>`;
        }
        const matched = c.phone ? findBuyer(c.phone) : null;
        return `
          <div class="co-buyer-block${matched ? " co-buyer-linked" : ""}" data-phone="${escapeAttr(buyer.phone)}" data-slot="${c.slot}"${matched ? ` data-linked-phone="${escapeAttr(matched.phone)}"` : ""}>
            <div class="detail-field"><span class="label">Name</span><span class="value">${escapeHtml(c.name)}${matched ? ` <span class="co-buyer-goto-hint">(view their page →)</span>` : ""}</span></div>
            ${c.phone ? `<div class="detail-field"><span class="label">Phone</span><span class="value">${copyableTextHtml(c.phone)}</span></div>` : ""}
            ${c.email ? `<div class="detail-field"><span class="label">Email</span><span class="value">${escapeHtml(c.email)}</span></div>` : ""}
            ${c.idLink ? `<img class="buyer-id-photo admin-id-photo" data-dropbox-link="${escapeAttr(c.idLink)}" alt="Co-buyer ID">` : `<p class="buyer-no-id">No ID on file.</p>`}
            <div class="co-buyer-actions">
              <button type="button" class="btn-outline co-buyer-change-btn">Change</button>
              <button type="button" class="btn-outline co-buyer-remove-btn">Remove</button>
            </div>
            <div class="co-buyer-search-wrap autocomplete-wrap hidden">
              <input type="text" class="co-buyer-search-input" placeholder="Search buyers…" autocomplete="off">
              <div class="co-buyer-search-suggestions autocomplete-dropdown hidden"></div>
            </div>
          </div>`;
      }).join("")}
    </details>
  `;

  const filtersHtml = lm && lm.filters && (lm.filters.maxDown || lm.filters.maxMonthly || lm.filters.minBeds || lm.filters.areas)
    ? `<div class="buyer-section"><h3>Search Filters Used</h3>
        ${lm.filters.areas ? `<div class="detail-field"><span class="label">Area(s)</span><span class="value">${escapeHtml(lm.filters.areas)}</span></div>` : ""}
        ${lm.filters.maxDown ? `<div class="detail-field"><span class="label">Max Down</span><span class="value">${escapeHtml(lm.filters.maxDown)}</span></div>` : ""}
        ${lm.filters.maxMonthly ? `<div class="detail-field"><span class="label">Max Monthly</span><span class="value">${escapeHtml(lm.filters.maxMonthly)}</span></div>` : ""}
        ${lm.filters.minBeds ? `<div class="detail-field"><span class="label">Min Beds</span><span class="value">${escapeHtml(lm.filters.minBeds)}</span></div>` : ""}
        ${lm.lastSearch ? `<div class="detail-field"><span class="label">Last Search</span><span class="value">${escapeHtml(lm.lastSearch)}</span></div>` : ""}
      </div>`
    : "";

  // Just the app link now -- the browser button that used to sit next to
  // this was removed 2026-09-14 per Aaron's direct request ("I have quo
  // app even on my desktop computer, so let's just remove the quo browser
  // link altogether from all pages"). See quoAppLinkHtml's own comment.
  const quoLinkHtml = quoAppLinkHtml(buyer.phone);

  // Standalone Edit section + Messages section both REMOVED 2026-09-12 per
  // Aaron's direct request, to save space on the page:
  // - Name is now editable by clicking the <h2> itself (see
  //   buyer-name-editable below) -- Quo-rename only, no longer bundled
  //   with areas.
  // - Areas are now editable by clicking the Areas fact row itself (see
  //   buyer-areas-editable below) -- set-areas only, no longer bundled
  //   with a Quo rename.
  // - ID upload/view is now the ID photo itself, click to open a
  //   fullscreen lightbox with an "Upload new ID" action in it (see
  //   idPhoto below and openIdLightbox).
  // - Messages/compose section removed outright -- "since I now have the
  //   Quo app button, which takes me directly to a conversation, I don't
  //   even think that I need to be able to render the quo conversations
  //   at the bottom of every Buyer page anymore." loadBuyerMessages/
  //   sendBuyerMessage are left defined but unwired, same as the ID-match
  //   buttons removed earlier today -- trivial to bring back a button if
  //   ever wanted.
  const personalName = stripAreaTagsFromName(buyer.quoName || (buyer.leadInfo && buyer.leadInfo.contactName) || "");

  // Header block, added 2026-09-12 per Aaron's direct request: the Quo
  // link (just the app button now, see quoAppLinkHtml's comment), a stage
  // progress bar, and the SAME sentiment/stage controls the list card
  // has -- all updatable from the top of the page, not just from the list.
  // Left/right arrows flanking the Quo app button, added 2026-09-15 per
  // Aaron's direct request -- steps to the previous/next buyer
  // (showAdjacentBuyer). Originally alongside a swipe gesture (removed
  // 2026-09-14, see the comment above showBuyerDetail); now the only way to
  // navigate. Disabled (not hidden) at either end of the list -- same
  // "nothing sane to step to" behavior showAdjacentBuyer already has, just
  // visible here rather than silently doing nothing.
  // Uses BUYER_NAV_SNAPSHOT (frozen at page-entry, see showBuyerDetail's own
  // comment) rather than a fresh sortedBuyers(), so the enabled/disabled
  // state at the edges stays consistent with what Prev/Next will actually
  // do mid-visit, not a live-resorted position.
  const adjacentPhones = BUYER_NAV_SNAPSHOT || sortedBuyers().map((b) => b.phone);
  const currentBuyerIdx = adjacentPhones.indexOf(buyer.phone);
  const hasPrevBuyer = currentBuyerIdx > 0;
  const hasNextBuyer = currentBuyerIdx >= 0 && currentBuyerIdx < adjacentPhones.length - 1;
  const detailHeaderHtml = `
    <div class="buyer-detail-header">
      <div class="buyer-nav-row">
        <button type="button" class="buyer-nav-arrow" id="buyer-nav-prev" aria-label="Previous buyer"${hasPrevBuyer ? "" : " disabled"}>&larr;</button>
        ${quoLinkHtml}
        <button type="button" class="buyer-nav-arrow" id="buyer-nav-next" aria-label="Next buyer"${hasNextBuyer ? "" : " disabled"}>&rarr;</button>
      </div>
      <div class="buyer-detail-quick-status">
        <span class="sentiment-picker">${renderSentimentPickerHtml(buyer)}</span>
        <!-- DNC button moved up next to the sentiment emojis 2026-09-16
             per Aaron's direct correction -- the stage dropdown/progress
             bar moved OUT of this row entirely (see stageBlockHtml below,
             now its own section right above the ID photo). -->
        ${lm && lm.row ? `<button type="button" class="view-as-btn" data-phone="${escapeAttr(buyer.phone)}" title="Browse the site exactly as this buyer sees it, read-only">👁 See site as</button>` : ""}
        <button type="button" class="dnc-toggle-btn${buyer.dnc ? " dnc-toggle-btn-active" : ""}" data-phone="${escapeAttr(buyer.phone)}" title="${buyer.dnc ? "Remove Do Not Contact/Call" : "Mark Do Not Contact/Call -- excludes them from automated texts"}">🚫 ${buyer.dnc ? "DNC" : "Mark DNC"}</button>
      </div>
    </div>
  `;

  // Stage dropdown + progress bar, pulled OUT of detailHeaderHtml's own
  // quick-status row 2026-09-16 per Aaron's direct correction -- now its
  // own full-width section, placed right above the ID photo (see
  // container.innerHTML's own assembly below).
  const stageBlockHtml = `
    <div class="buyer-detail-stage-block">
      ${renderStageSelectHtml(buyer)}
      <div class="buyer-row-progress">${renderStageProgressBarHtml(buyer, false)}</div>
    </div>
  `;

  // Click-to-edit name, added 2026-09-12 per Aaron's direct request ("just
  // be able to click on the Quo name to edit it") -- replaces the
  // standalone Edit section's Name field + Save button. Click the
  // heading, it becomes a text input pre-filled with the name (tag
  // stripped, same as before); Enter or blur saves via
  // /admin/update-contact-name (Quo rename only -- areas are their own
  // click target now, see below, not bundled into this write anymore).
  const nameHeadingHtml = `
    <h2 class="buyer-name-editable" data-phone="${escapeAttr(buyer.phone)}" data-personal-name="${escapeAttr(personalName)}" tabindex="0" title="Click to edit">
      ${escapeHtml(buyer.quoName || (buyer.leadInfo && buyer.leadInfo.contactName) || buyer.phone)}
    </h2>
  `;

  // Click-to-edit areas, added 2026-09-12 per Aaron's direct request
  // ("click on the area to add areas") -- replaces the Edit section's
  // area checkboxes. Click the fact, it becomes the same checkbox list
  // inline; each checkbox saves immediately via /admin/set-areas (no
  // separate Save button, no Quo-name bundling -- that's the name click
  // target's own job now).
  const areasDisplayHtml = (buyer.areas && buyer.areas.length > 0) ? escapeHtml(buyer.areas.join(", ")) : "Not yet classified";
  // Uses allBuyersFilterAreas() (the 5 canonical buyer-tag areas UNION
  // every area from the Home page's own listings), not just
  // BUYERS_CANONICAL_AREAS -- fixed 2026-09-15, real bug found by Aaron
  // directly: "It doesn't have the full array of all areas yet" (this
  // panel was still on the old 5-area list even after the buyers-list
  // filter panel was expanded to the full set the same day).
  const areasCheckboxesHtml = allBuyersFilterAreas().map((area) => `
    <label class="edit-area-checkbox">
      <input type="checkbox" class="buyer-areas-checkbox" value="${escapeAttr(area)}" ${buyer.areas && buyer.areas.includes(area) ? "checked" : ""}>
      ${escapeHtml(area)}
    </label>
  `).join("");
  const areasBlockHtml = `
    <div class="detail-field buyer-areas-editable" data-phone="${escapeAttr(buyer.phone)}" tabindex="0" title="Click to edit">
      <span class="label">Areas</span>
      <span class="value buyer-areas-display">${areasDisplayHtml}</span>
      <div class="buyer-areas-edit-panel hidden">${areasCheckboxesHtml}</div>
    </div>
  `;

  // Messages, restored 2026-11-08 under a collapsed section (Aaron: "bring
  // that back, but just put it under an accordion"). The thread loads only
  // when opened. Sending still asks for confirmation; DNC buyers can't be sent to.
  const snippetCtx = buyerSnippetContext(buyer, lm, localTodayISO());
  const snippetFirstName = (personalName || "").split(/\s+/)[0] || "";
  const suggested = MESSAGE_SNIPPETS.filter((s) => s.when(snippetCtx));
  const messagesHtml = `
    <details class="buyer-section buyer-messages-section" data-phone="${escapeAttr(buyer.phone)}">
      <summary><h3>💬 Messages</h3></summary>
      <div id="buyer-messages-list"></div>
      <div class="buyer-compose">
        ${suggested.length ? `<div class="buyer-snippet-chips">${suggested.map((s) => `<button type="button" class="btn-outline buyer-snippet-chip" data-snippet="${escapeAttr(s.id)}">⭐ ${escapeHtml(s.label)}</button>`).join("")}</div>` : ""}
        <button type="button" class="btn-outline buyer-snippet-edit">✏️ Edit snippets</button>
        <select id="buyer-snippet-select"><option value="">More snippets…</option>${MESSAGE_SNIPPETS.map((s) => `<option value="${escapeAttr(s.id)}" data-snippet="${escapeAttr(s.id)}">${escapeHtml(s.label)}</option>`).join("")}</select>
        <textarea id="buyer-compose-text" rows="3" placeholder="Type a message…">${escapeHtml(readComposeDraft(buyer.phone))}</textarea>
        ${buyer.dnc ? `<p class="buyer-send-blocked">Marked Do Not Contact: sending is off for this buyer.</p>` : `<button id="buyer-send-btn" data-phone="${escapeAttr(buyer.phone)}" class="btn-primary">Send</button>`}
        <div id="buyer-send-status"></div>
      </div>
    </details>`;

  container.innerHTML = `
    ${nameHeadingHtml}
    ${detailHeaderHtml}
    ${stageBlockHtml}
    <div class="buyer-id-section">${idPhoto}${idExpBadgeHtml(lm && lm.idExp)}</div>
    ${possibleIdHtml}
    ${messagesHtml}
    ${areasBlockHtml}
    ${factsHtml}
    ${propertiesHtml}
    ${scheduleApptHtml}
    ${coBuyersHtml}
    ${filtersHtml}
  `;

  {
    const section = container.querySelector(".buyer-messages-section");
    let loaded = false;
    // Names edited on the Text Templates page replace the code labels.
    const relabel = () => loadSnippetTexts().then((saved) => {
      container.querySelectorAll("[data-snippet]").forEach((el) => {
        const name = saved[el.dataset.snippet] && saved[el.dataset.snippet].label;
        if (name) el.textContent = el.tagName === "OPTION" ? name : `⭐ ${name}`;
      });
    });
    relabel();
    section.addEventListener("toggle", () => { if (section.open) { loadSnippetTexts(true); relabel(); if (!loaded) { loaded = true; loadBuyerMessages(buyer.phone); } } });
    const textEl = container.querySelector("#buyer-compose-text");
    // Kept on this device until the send is confirmed, so a redraw of this page can't lose it (L355).
    textEl.addEventListener("input", () => saveComposeDraft(buyer.phone, textEl.value));
    const insert = async (id) => {
      const s = MESSAGE_SNIPPETS.find((x) => x.id === id);
      if (!s) return;
      const saved = (await loadSnippetTexts())[id];
      textEl.value = fillSnippet((saved && saved.text) || s.text, snippetFirstName, snippetCtx);
      saveComposeDraft(buyer.phone, textEl.value);
      textEl.focus();
    };
    container.querySelector(".buyer-snippet-edit").addEventListener("click", () => {
      activateTab("templates");
    });
    container.querySelectorAll(".buyer-snippet-chip").forEach((b) => b.addEventListener("click", () => insert(b.dataset.snippet)));
    container.querySelector("#buyer-snippet-select").addEventListener("change", (e) => { insert(e.target.value); e.target.value = ""; });
    const sendBtn = container.querySelector("#buyer-send-btn");
    if (sendBtn) sendBtn.addEventListener("click", () => sendBuyerMessage(buyer.phone));
  }

  // Light green outline for the whole page when this buyer is currently
  // logged in, added 2026-09-15 per Aaron's direct request -- same
  // isCurrentlyLoggedIn()/CURRENTLY_LOGGED_IN_OUTLINE_COLOR the buyer-row
  // card outline uses (see renderBuyersList), applied here as a real CSS
  // outline (not border) so it doesn't shift this container's own layout.
  container.style.outline = isCurrentlyLoggedIn(lm && lm.lastLogin) ? `3px solid ${CURRENTLY_LOGGED_IN_OUTLINE_COLOR}` : "";
  container.style.outlineOffset = isCurrentlyLoggedIn(lm && lm.lastLogin) ? "6px" : "";

  // Click-to-edit name -- click the heading, it becomes a text input;
  // Enter or blur saves (Escape cancels without saving). Renders back to
  // plain text either way afterward.
  const nameHeading = container.querySelector(".buyer-name-editable");
  if (nameHeading) {
    const startEditingName = () => {
      const input = document.createElement("input");
      input.type = "text";
      input.className = "buyer-name-edit-input";
      input.value = nameHeading.dataset.personalName;
      nameHeading.replaceWith(input);
      input.focus();
      input.select();
      let done = false;
      const finish = async (save) => {
        if (done) return;
        done = true;
        const newName = input.value.trim();
        if (save && newName && newName !== nameHeading.dataset.personalName) {
          await saveBuyerName(nameHeading.dataset.phone, newName, () => renderBuyerDetail(findBuyer(nameHeading.dataset.phone)));
        } else {
          renderBuyerDetail(findBuyer(nameHeading.dataset.phone));
        }
      };
      input.addEventListener("blur", () => finish(true));
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") { e.preventDefault(); finish(true); }
        if (e.key === "Escape") { e.preventDefault(); finish(false); }
      });
    };
    nameHeading.addEventListener("click", startEditingName);
    nameHeading.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); startEditingName(); } });
  }

  // Click-to-edit ID Name (OCR) -- same interaction pattern as the Quo name
  // heading just above, added 2026-09-14 per Aaron's direct request.
  const idNameField = container.querySelector(".buyer-idname-editable");
  if (idNameField) {
    const startEditingIdName = () => {
      const input = document.createElement("input");
      input.type = "text";
      input.className = "buyer-idname-edit-input";
      input.value = idNameField.dataset.idName;
      idNameField.replaceWith(input);
      input.focus();
      input.select();
      let done = false;
      const finish = async (save) => {
        if (done) return;
        done = true;
        const newName = input.value.trim();
        if (save && newName !== idNameField.dataset.idName) {
          await setIdName(idNameField.dataset.phone, newName, () => renderBuyerDetail(findBuyer(idNameField.dataset.phone)));
        } else {
          renderBuyerDetail(findBuyer(idNameField.dataset.phone));
        }
      };
      input.addEventListener("blur", () => finish(true));
      input.addEventListener("keydown", (e) => {
        if (e.key === "Enter") { e.preventDefault(); finish(true); }
        if (e.key === "Escape") { e.preventDefault(); finish(false); }
      });
    };
    idNameField.addEventListener("click", startEditingIdName);
    idNameField.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); startEditingIdName(); } });
  }

  // Click-to-edit areas -- click the fact row, its checkbox panel opens
  // inline; each checkbox saves immediately on change.
  const areasField = container.querySelector(".buyer-areas-editable");
  if (areasField) {
    areasField.addEventListener("click", (e) => {
      if (e.target.closest(".buyer-areas-checkbox")) return; // let the checkbox click do its own thing below
      areasField.querySelector(".buyer-areas-edit-panel").classList.toggle("hidden");
    });
    areasField.querySelectorAll(".buyer-areas-checkbox").forEach((cb) => {
      cb.addEventListener("click", (e) => e.stopPropagation());
      cb.addEventListener("change", () => {
        const checked = [...areasField.querySelectorAll(".buyer-areas-checkbox:checked")].map((c) => c.value);
        saveBuyerAreas(areasField.dataset.phone, checked, () => renderBuyerDetail(findBuyer(areasField.dataset.phone)));
      });
    });
  }

  // Click-to-view/upload ID -- see openIdLightbox for the lightbox itself.
  const idClickTarget = container.querySelector(".buyer-id-photo-clickable, .buyer-no-id-clickable");
  if (idClickTarget) {
    idClickTarget.addEventListener("click", () => openIdLightbox(idClickTarget.dataset.phone, idClickTarget.dataset.dropboxLink || null));
  }

  // Sentiment/stage controls at the top of the page, added 2026-09-12 --
  // same handlers as the list card, but re-render THIS page afterward
  // (onDone), not the list underneath it.
  // Prev/Next arrows, added 2026-09-15 per Aaron's direct request --
  // showAdjacentBuyer(), same function a swipe gesture used to call before
  // it was removed 2026-09-14, still with the same swipe-toast confirmation
  // (flashSwipeIndicator) on every step.
  const prevBtn = container.querySelector("#buyer-nav-prev");
  if (prevBtn) prevBtn.addEventListener("click", () => showAdjacentBuyer(-1));
  const nextBtn = container.querySelector("#buyer-nav-next");
  if (nextBtn) nextBtn.addEventListener("click", () => showAdjacentBuyer(1));

  // Reschedule/Cancel/Outcome controls on Favorited & Scheduled/Past
  // Showings no longer render inline in `container` at all (moved into
  // the shared card-options popup, 2026-09-14 -- see apptRowMenuBtnHtml/
  // openApptRowMenu) -- refreshAfterApptAction (defined alongside those)
  // is context-aware and re-renders THIS page correctly when the popup's
  // action is triggered from here, so no separate wiring call is needed
  // on `container` itself anymore; a stale wireAppointmentManageControls
  // call here would just be a no-op (nothing left inline to find).

  // Scheduled Showing -> its own card on the Appointments tab, added
  // 2026-09-16 per Aaron's direct request. Manage-controls clicks inside
  // this same item already stopPropagation (wireAppointmentManageControls
  // above), so they never reach this handler.
  container.querySelectorAll(".buyer-property-link").forEach((el) => {
    const open = (e) => { e.stopPropagation(); showDetail(el.dataset.openListing); };
    el.addEventListener("click", open);
    el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); open(e); } });
  });
  container.querySelectorAll(".buyer-appt-item-clickable").forEach((el) => {
    const go = () => goToAppointmentFromBuyer({ phone: buyer.phone, address: el.dataset.address, date: el.dataset.date });
    // The Deposit box and Remove sit inside the row (combined list, 11/13).
    el.addEventListener("click", (e) => { if (e.target.closest(".deposit-property-check, .shown-remove-btn")) return; go(); });
    el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } });
  });

  // Co-Buyers, added 2026-09-15 per Aaron's direct request.
  container.querySelectorAll(".co-buyer-block").forEach((block) => {
    const phone = block.dataset.phone;
    const slot = Number(block.dataset.slot);
    const searchWrap = block.querySelector(".co-buyer-search-wrap");

    // Clicking a LINKED slot (matched to an existing tracked buyer) goes
    // straight to that buyer's own page -- "When I click on each existing
    // co-buyer in a Buyer page it'll go straight to that buyer's page."
    // Everything else in this block (Change/Remove buttons, the phone/
    // email copy targets, the search input) stops propagation so it
    // doesn't ALSO trigger this navigation.
    if (block.classList.contains("co-buyer-linked") && block.dataset.linkedPhone) {
      block.classList.add("co-buyer-clickable");
      block.addEventListener("click", () => showBuyerDetail(block.dataset.linkedPhone));
    }
    const openSearch = (e) => {
      e.stopPropagation();
      searchWrap.classList.toggle("hidden");
      if (!searchWrap.classList.contains("hidden")) searchWrap.querySelector(".co-buyer-search-input").focus();
    };
    const addPrompt = block.querySelector(".co-buyer-add-prompt");
    if (addPrompt) addPrompt.addEventListener("click", openSearch);
    const changeBtn = block.querySelector(".co-buyer-change-btn");
    if (changeBtn) changeBtn.addEventListener("click", openSearch);
    const removeBtn = block.querySelector(".co-buyer-remove-btn");
    if (removeBtn) removeBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      if (!confirm("Remove this co-buyer?")) return;
      setCoBuyer(phone, slot, "", personalName, () => renderBuyerDetail(findBuyer(phone)));
    });
    if (searchWrap) {
      searchWrap.addEventListener("click", (e) => e.stopPropagation());
      initCoBuyerSearchAutocomplete(searchWrap, phone, slot, personalName);
    }
  });

  container.querySelectorAll(".sentiment-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const selected = btn.classList.contains("sentiment-btn-selected");
      setBuyerSentiment(btn.dataset.phone, selected ? "" : btn.dataset.sentiment, () => renderBuyerDetail(findBuyer(btn.dataset.phone)));
    });
  });
  container.querySelectorAll(".stage-select").forEach((sel) => {
    sel.addEventListener("change", (e) => {
      setBuyerStage(e.target.dataset.phone, e.target.value, () => renderBuyerDetail(findBuyer(e.target.dataset.phone)));
    });
  });
  const viewAsBtn = container.querySelector(".view-as-btn");
  if (viewAsBtn) viewAsBtn.addEventListener("click", () => startViewAs(viewAsBtn.dataset.phone));
  const dncBtn = container.querySelector(".dnc-toggle-btn");
  if (dncBtn) dncBtn.addEventListener("click", () => {
    const phone = dncBtn.dataset.phone;
    const current = !!findBuyer(phone).dnc;
    if (!current && !confirm("Mark this buyer Do Not Contact/Call? They'll be excluded from every automated text this system sends (day-of reminders, availability-change updates).")) return;
    setBuyerDnc(phone, !current, () => renderBuyerDetail(findBuyer(phone)));
  });

  // Fill in the placeholder <img> elements -- see idPhoto's own comment
  // above for why this can't just be a plain src= attribute.
  container.querySelectorAll(".admin-id-photo").forEach((img) => loadAdminIdPhoto(img, img.dataset.dropboxLink));
  initShownPropertyAutocomplete();

  const shownAddBtn = document.getElementById("shown-add-btn");
  if (shownAddBtn) shownAddBtn.addEventListener("click", () => {
    const input = document.getElementById("shown-property-input");
    const address = input.value.trim();
    if (!address) return;
    markShown(Number(shownAddBtn.dataset.row), address, "add", buyer.phone);
  });

  // Schedule a Showing now opens a lightbox (2026-09-16, see
  // openScheduleApptLightbox) instead of an inline form -- this just
  // opens it, same data-phone the old inline button carried.
  const scheduleApptOpenBtn = container.querySelector(".schedule-appt-open-btn");
  if (scheduleApptOpenBtn) scheduleApptOpenBtn.addEventListener("click", () => openScheduleApptLightbox(scheduleApptOpenBtn.dataset.phone));
  const favAddBtn = document.getElementById("fav-add-btn");
  if (favAddBtn) favAddBtn.addEventListener("click", () => {
    const typed = document.getElementById("shown-property-input").value.trim().toLowerCase();
    if (!typed) return;
    const listing = (ALL_LISTINGS || []).find((l) => l.address.toLowerCase() === typed);
    if (!listing) { alert("Pick the address from the list so it matches the listing exactly."); return; }
    adminSetFavorite(Number(favAddBtn.dataset.row), listing.address, "add", buyer.phone);
  });
  container.querySelectorAll(".fav-remove-btn").forEach((el) => {
    el.addEventListener("click", (e) => {
      e.stopPropagation(); // the row itself may open an appointment card
      if (!confirm(`Remove ${el.dataset.address} from this buyer's favorites?`)) return;
      adminSetFavorite(Number(el.dataset.row), el.dataset.address, "remove", buyer.phone);
    });
  });
  container.querySelectorAll(".shown-remove-btn").forEach((btn) => {
    btn.addEventListener("click", () => markShown(Number(btn.dataset.row), btn.dataset.address, "remove", buyer.phone));
  });  container.querySelectorAll(".deposit-property-cb").forEach((cb) => {
    cb.addEventListener("change", () => setDepositProperty(buyer, cb.checked ? cb.dataset.address : ""));
  });
}

// Saves the Deposit Property (2026-11-07). Re-renders from the saved value,
// so a failed save shows the box back the way it was.
async function setDepositProperty(buyer, address) {
  const token = getStoredAdminToken();
  try {
    const res = await fetch(`${ADMIN_API_URL}/admin/set-deposit-property`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ phone: buyer.phone, address }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) { alert(`Couldn't save deposit property: ${(data && data.error) || res.status}`); }
    else {
      if (!buyer.loginsMatch) buyer.loginsMatch = {};
      buyer.loginsMatch.depositProperty = address;
    }
  } catch (err) {
    alert(`Couldn't save deposit property: ${err}`);
  }
  const refreshed = findBuyer(buyer.phone) || buyer;
  renderBuyerDetail(refreshed);
}

// Calls the PRODUCTION admin worker (needs Sheets write) -- see
// handleMarkShown in admin/worker.js. Re-renders the buyer detail view
// from the refreshed buyer list on success, so the list stays the source
// of truth rather than hand-patching the DOM.
// Custom autocomplete dropdown for the Shown Properties input -- see that
// section's own comment for why this replaced a native <datalist>. Shows
// up to 8 matching addresses as the visitor types, click (or Enter on the
// first match) to select. No-op if the input isn't on the page (e.g. this
// buyer has no lm.row, so the add control never rendered).
const AUTOCOMPLETE_MAX_RESULTS = 8;
function initShownPropertyAutocomplete() {
  const input = document.getElementById("shown-property-input");
  const dropdown = document.getElementById("shown-property-suggestions");
  if (!input || !dropdown) return;

  function renderSuggestions(query) {
    const q = query.trim().toLowerCase();
    if (!q) { dropdown.classList.add("hidden"); dropdown.innerHTML = ""; return; }
    const matches = SHOWN_AVAILABLE_ADDRESSES.filter((a) => a.toLowerCase().includes(q)).slice(0, AUTOCOMPLETE_MAX_RESULTS);
    if (matches.length === 0) { dropdown.classList.add("hidden"); dropdown.innerHTML = ""; return; }
    dropdown.innerHTML = matches.map((a) => `<div class="autocomplete-option" data-address="${escapeAttr(a)}">${escapeHtml(a)}</div>`).join("");
    dropdown.classList.remove("hidden");
    dropdown.querySelectorAll(".autocomplete-option").forEach((opt) => {
      // mousedown, not click -- fires before the input's blur handler
      // below would otherwise hide the dropdown first and swallow the tap.
      opt.addEventListener("mousedown", (e) => {
        e.preventDefault();
        input.value = opt.dataset.address;
        dropdown.classList.add("hidden");
        dropdown.innerHTML = "";
      });
    });
  }

  input.addEventListener("input", () => renderSuggestions(input.value));
  input.addEventListener("focus", () => { if (input.value.trim()) renderSuggestions(input.value); });
  input.addEventListener("blur", () => { dropdown.classList.add("hidden"); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { dropdown.classList.add("hidden"); return; }
    if (e.key === "Enter") {
      const first = dropdown.querySelector(".autocomplete-option");
      if (first && !dropdown.classList.contains("hidden")) {
        e.preventDefault();
        input.value = first.dataset.address;
        dropdown.classList.add("hidden");
      }
    }
  });
}

// Same pattern as initShownPropertyAutocomplete above, against
// APPOINTMENT_AVAILABLE_ADDRESSES instead (every listing, not just
// not-yet-shown ones) -- added 2026-09-12 for the new Schedule a Showing
// control.
function initApptPropertyAutocomplete() {
  const input = document.getElementById("appt-property-input");
  const dropdown = document.getElementById("appt-property-suggestions");
  if (!input || !dropdown) return;

  function renderSuggestions(query) {
    const q = query.trim().toLowerCase();
    if (!q) { dropdown.classList.add("hidden"); dropdown.innerHTML = ""; return; }
    const matches = APPOINTMENT_AVAILABLE_ADDRESSES.filter((a) => a.toLowerCase().includes(q)).slice(0, AUTOCOMPLETE_MAX_RESULTS);
    if (matches.length === 0) { dropdown.classList.add("hidden"); dropdown.innerHTML = ""; return; }
    dropdown.innerHTML = matches.map((a) => `<div class="autocomplete-option" data-address="${escapeAttr(a)}">${escapeHtml(a)}</div>`).join("");
    dropdown.classList.remove("hidden");
    dropdown.querySelectorAll(".autocomplete-option").forEach((opt) => {
      opt.addEventListener("mousedown", (e) => {
        e.preventDefault();
        input.value = opt.dataset.address;
        dropdown.classList.add("hidden");
        dropdown.innerHTML = "";
      });
    });
  }

  input.addEventListener("input", () => renderSuggestions(input.value));
  input.addEventListener("focus", () => { if (input.value.trim()) renderSuggestions(input.value); });
  input.addEventListener("blur", () => { dropdown.classList.add("hidden"); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { dropdown.classList.add("hidden"); return; }
    if (e.key === "Enter") {
      const first = dropdown.querySelector(".autocomplete-option");
      if (first && !dropdown.classList.contains("hidden")) {
        e.preventDefault();
        input.value = first.dataset.address;
        dropdown.classList.add("hidden");
      }
    }
  });
}

// Address list for the "Specific favorite…" filter, added 2026-09-15 --
// union of every listing address AND every address any buyer has ever
// favorited (BUYERS_CACHE), so an address that's since gone off-market
// but is still someone's saved favorite stays selectable here, unlike
// ALL_LISTINGS alone.
function allFavoritableAddresses() {
  const fromListings = (typeof ALL_LISTINGS !== "undefined" && ALL_LISTINGS) ? ALL_LISTINGS.map((l) => l.address) : [];
  const fromFavorites = (BUYERS_CACHE || []).flatMap((b) => (b.loginsMatch && b.loginsMatch.favorites) || []);
  return [...new Set([...fromListings, ...fromFavorites].filter(Boolean))].sort();
}

// Same pattern as the autocompletes above, for the buyers-page "Specific
// favorite…" filter -- added 2026-09-15 per Aaron's direct request.
// Selecting a suggestion (or pressing Enter with one showing) applies the
// filter immediately, not just fills the input -- picking an address IS
// the point of this control, there's nothing else to submit.
function initFavoriteAddressAutocomplete() {
  const input = document.getElementById("bf-favorite-address");
  const dropdown = document.getElementById("bf-favorite-address-suggestions");
  if (!input || !dropdown) return;

  function renderSuggestions(query) {
    const q = query.trim().toLowerCase();
    if (!q) { dropdown.classList.add("hidden"); dropdown.innerHTML = ""; return; }
    const matches = allFavoritableAddresses().filter((a) => a.toLowerCase().includes(q)).slice(0, AUTOCOMPLETE_MAX_RESULTS);
    if (matches.length === 0) { dropdown.classList.add("hidden"); dropdown.innerHTML = ""; return; }
    dropdown.innerHTML = matches.map((a) => `<div class="autocomplete-option" data-address="${escapeAttr(a)}">${escapeHtml(a)}</div>`).join("");
    dropdown.classList.remove("hidden");
    dropdown.querySelectorAll(".autocomplete-option").forEach((opt) => {
      opt.addEventListener("mousedown", (e) => {
        e.preventDefault();
        input.value = opt.dataset.address;
        dropdown.classList.add("hidden");
        dropdown.innerHTML = "";
        applyBuyersFilters();
      });
    });
  }

  input.addEventListener("input", () => renderSuggestions(input.value));
  input.addEventListener("focus", () => { if (input.value.trim()) renderSuggestions(input.value); });
  input.addEventListener("blur", () => { dropdown.classList.add("hidden"); applyBuyersFilters(); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { dropdown.classList.add("hidden"); return; }
    if (e.key === "Enter") {
      e.preventDefault();
      const first = dropdown.querySelector(".autocomplete-option");
      if (first && !dropdown.classList.contains("hidden")) { input.value = first.dataset.address; dropdown.classList.add("hidden"); }
      applyBuyersFilters();
    }
  });
}

// Hidden/DNC pill labels for a matched buyer in a search-autocomplete
// dropdown, added 2026-09-16 per Aaron's direct request ("if I start
// typing the first few letters of a buyer name... if any of them are
// hidden I would like them to be labeled as such" / "DNC labeling should
// also be shown"). Shared by both buyer-name autocompletes below
// (initCoBuyerSearchAutocomplete, initBuyerDetailSearch) so the two don't
// drift out of sync with each other.
function buyerAutocompleteBadgesHtml(b) {
  return `${b.hidden ? `<span class="buyer-search-badge buyer-search-badge-hidden">Hidden</span>` : ""}${b.dnc ? `<span class="buyer-search-badge buyer-search-badge-dnc">DNC</span>` : ""}`;
}

// Buyer-search autocomplete for linking a co-buyer, added 2026-09-15 per
// Aaron's direct request -- wired fresh each renderBuyerDetail() call
// (one per empty/populated co-buyer slot in the DOM at any time), unlike
// the other autocompletes in this file which wire once at page load,
// since these elements themselves only exist while a buyer detail page
// is showing. Excludes the buyer whose own page this is -- they can't be
// their own co-buyer.
function initCoBuyerSearchAutocomplete(searchWrap, phone, slot, fullName) {
  const input = searchWrap.querySelector(".co-buyer-search-input");
  const dropdown = searchWrap.querySelector(".co-buyer-search-suggestions");
  if (!input || !dropdown) return;

  function renderSuggestions(query) {
    const q = query.trim().toLowerCase();
    if (!q) { dropdown.classList.add("hidden"); dropdown.innerHTML = ""; return; }
    const matches = (BUYERS_CACHE || [])
      .filter((b) => b.phone !== phone)
      .filter((b) => {
        const name = b.quoName || (b.leadInfo && b.leadInfo.contactName) || "";
        return name.toLowerCase().includes(q) || b.phone.includes(q);
      })
      .slice(0, AUTOCOMPLETE_MAX_RESULTS);
    if (matches.length === 0) { dropdown.classList.add("hidden"); dropdown.innerHTML = ""; return; }
    dropdown.innerHTML = matches.map((b) => `
      <div class="autocomplete-option" data-phone="${escapeAttr(b.phone)}">
        ${escapeHtml(b.quoName || (b.leadInfo && b.leadInfo.contactName) || b.phone)}${buyerAutocompleteBadgesHtml(b)}
        <span class="buyer-search-option-sub">${escapeHtml(b.phone)}</span>
      </div>
    `).join("");
    dropdown.classList.remove("hidden");
    dropdown.querySelectorAll(".autocomplete-option").forEach((opt) => {
      opt.addEventListener("mousedown", (e) => {
        e.preventDefault();
        dropdown.classList.add("hidden");
        input.value = "";
        setCoBuyer(phone, slot, opt.dataset.phone, fullName, () => renderBuyerDetail(findBuyer(phone)));
      });
    });
  }

  input.addEventListener("input", () => renderSuggestions(input.value));
  input.addEventListener("focus", () => { if (input.value.trim()) renderSuggestions(input.value); });
  input.addEventListener("blur", () => { dropdown.classList.add("hidden"); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { dropdown.classList.add("hidden"); return; }
    if (e.key === "Enter") {
      e.preventDefault();
      const first = dropdown.querySelector(".autocomplete-option");
      if (first && !dropdown.classList.contains("hidden")) {
        dropdown.classList.add("hidden");
        input.value = "";
        setCoBuyer(phone, slot, first.dataset.phone, fullName, () => renderBuyerDetail(findBuyer(phone)));
      }
    }
  });
}

// Quick-jump search at the top of the buyer detail page, added 2026-09-12
// per Aaron's direct request. initBuyersTab() (the sole caller) only runs
// once at page load, so this only needs to wire its listeners once too --
// BUYERS_CACHE is read fresh on every keystroke, not captured once, so this
// works correctly no matter which buyer you're currently viewing or how
// BUYERS_CACHE has changed since the page first loaded.
function initBuyerDetailSearch() {
  const input = document.getElementById("buyer-detail-search-input");
  const dropdown = document.getElementById("buyer-detail-search-suggestions");
  if (!input || !dropdown) return;

  function matchesFor(query) {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return (BUYERS_CACHE || [])
      .filter((b) => {
        const name = b.quoName || (b.leadInfo && b.leadInfo.contactName) || "";
        const email = (b.loginsMatch && b.loginsMatch.email) || "";
        return name.toLowerCase().includes(q) || b.phone.includes(q) || email.toLowerCase().includes(q);
      })
      .slice(0, AUTOCOMPLETE_MAX_RESULTS);
  }
  function renderSuggestions(query) {
    const matches = matchesFor(query);
    if (matches.length === 0) { dropdown.classList.add("hidden"); dropdown.innerHTML = ""; return; }
    dropdown.innerHTML = matches.map((b) => `
      <div class="autocomplete-option" data-phone="${escapeAttr(b.phone)}">
        ${escapeHtml(b.quoName || (b.leadInfo && b.leadInfo.contactName) || b.phone)}${buyerAutocompleteBadgesHtml(b)}
        <span class="buyer-search-option-sub">${escapeHtml(b.phone)}</span>
      </div>
    `).join("");
    dropdown.classList.remove("hidden");
    dropdown.querySelectorAll(".autocomplete-option").forEach((opt) => {
      opt.addEventListener("mousedown", (e) => {
        e.preventDefault();
        input.value = "";
        dropdown.classList.add("hidden");
        dropdown.innerHTML = "";
        showBuyerDetail(opt.dataset.phone);
      });
    });
  }
  input.addEventListener("input", () => renderSuggestions(input.value));
  input.addEventListener("focus", () => { if (input.value.trim()) renderSuggestions(input.value); });
  input.addEventListener("blur", () => { dropdown.classList.add("hidden"); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { dropdown.classList.add("hidden"); return; }
    if (e.key === "Enter") {
      const first = dropdown.querySelector(".autocomplete-option");
      if (first && !dropdown.classList.contains("hidden")) {
        e.preventDefault();
        input.value = "";
        dropdown.classList.add("hidden");
        showBuyerDetail(first.dataset.phone);
      }
    }
  });
}

// Autofill suggestions on the BUYERS-LIST search box, added 2026-09-14 per
// Aaron's direct request ("I would like it to auto fill when I start typing
// similar to the way it does on the search bar at the top of every Buyer
// page") -- same matchesFor/render shape as initBuyerDetailSearch above,
// just against #buyers-search-box instead. Picking a suggestion jumps
// straight to that buyer's detail page, same as the detail-page search;
// the list underneath keeps its own existing live-filter-on-every-keystroke
// behavior unchanged (BUYERS_SEARCH, wired separately in initBuyersTab) --
// this dropdown is an additional faster path, not a replacement for it.
function initBuyersListSearchAutocomplete() {
  const input = document.getElementById("buyers-search-box");
  const dropdown = document.getElementById("buyers-search-suggestions");
  if (!input || !dropdown) return;

  function matchesFor(query) {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return (BUYERS_CACHE || [])
      .filter((b) => {
        const name = b.quoName || (b.leadInfo && b.leadInfo.contactName) || "";
        const email = (b.loginsMatch && b.loginsMatch.email) || "";
        return name.toLowerCase().includes(q) || b.phone.includes(q) || email.toLowerCase().includes(q);
      })
      .slice(0, AUTOCOMPLETE_MAX_RESULTS);
  }
  function renderSuggestions(query) {
    const matches = matchesFor(query);
    if (matches.length === 0) { dropdown.classList.add("hidden"); dropdown.innerHTML = ""; return; }
    dropdown.innerHTML = matches.map((b) => `
      <div class="autocomplete-option" data-phone="${escapeAttr(b.phone)}">
        ${escapeHtml(b.quoName || (b.leadInfo && b.leadInfo.contactName) || b.phone)}${buyerAutocompleteBadgesHtml(b)}
        <span class="buyer-search-option-sub">${escapeHtml(b.phone)}</span>
      </div>
    `).join("");
    dropdown.classList.remove("hidden");
    dropdown.querySelectorAll(".autocomplete-option").forEach((opt) => {
      opt.addEventListener("mousedown", (e) => {
        e.preventDefault();
        dropdown.classList.add("hidden");
        dropdown.innerHTML = "";
        showBuyerDetail(opt.dataset.phone);
      });
    });
  }
  input.addEventListener("input", () => renderSuggestions(input.value));
  input.addEventListener("focus", () => { if (input.value.trim()) renderSuggestions(input.value); });
  input.addEventListener("blur", () => { dropdown.classList.add("hidden"); });
  input.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { dropdown.classList.add("hidden"); return; }
    if (e.key === "Enter") {
      const first = dropdown.querySelector(".autocomplete-option");
      if (first && !dropdown.classList.contains("hidden")) {
        e.preventDefault();
        dropdown.classList.add("hidden");
        showBuyerDetail(first.dataset.phone);
      }
    }
  });
}

// onDone, added 2026-09-16 -- called after a successful schedule (only),
// so openScheduleApptLightbox below can close itself and refresh the
// buyer page underneath. Optional/no-op when omitted, so nothing else
// calling this needs to change.
async function scheduleAppointment(phone, onDone) {
  const addressInput = document.getElementById("appt-property-input");
  const dateInput = document.getElementById("appt-date-input");
  const statusEl = document.getElementById("appt-schedule-status");
  const address = addressInput.value.trim();
  const date = dateInput.value;
  if (!address) { statusEl.textContent = "Type or pick an address first."; return; }
  if (!date) { statusEl.textContent = "Pick a date first."; return; }
  const buyer = findBuyer(phone);
  const fullName = buyer ? (buyer.quoName || (buyer.leadInfo && buyer.leadInfo.contactName) || "") : "";
  if (!confirm(`Schedule a showing at "${address}" on ${date}?`)) return;
  statusEl.textContent = "Scheduling…";
  const token = getStoredAdminToken();
  try {
    const res = await fetch(`${ADMIN_API_URL}/admin/add-appointment`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ phone, fullName, address, date }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) { statusEl.textContent = `Couldn't schedule: ${(data && data.error) || res.status}`; return; }
    statusEl.textContent = "Scheduled. (Shows up here and on the property card within ~15-20 min, once the background sync re-reads the Sheet.)";
    addressInput.value = "";
    dateInput.value = "";
    if (onDone) onDone();
  } catch (err) {
    statusEl.textContent = `Couldn't schedule: ${err}`;
  }
}

// Schedule a Showing, moved into a lightbox 2026-09-16 per Aaron's direct
// request ("save space on the Buyer page... a lightbox opens up to
// choose the property and date") -- same form/fields/write the old
// inline .schedule-appt-card used, just not permanently taking up space
// on the page. Same overlay pattern as openIdLightbox.
function openScheduleApptLightbox(phone) {
  const buyer = findBuyer(phone);
  const fullName = buyer ? (buyer.quoName || (buyer.leadInfo && buyer.leadInfo.contactName) || "") : "";
  const apptDateOptionsHtml = buildDateOptions()
    .map(({ value, label }) => `<option value="${value}">${escapeHtml(label)}</option>`)
    .join("");
  const overlay = document.createElement("div");
  overlay.className = "id-lightbox-overlay";
  overlay.innerHTML = `
    <div class="id-lightbox-content schedule-appt-lightbox-content">
      <h3 class="schedule-appt-lightbox-title">Schedule a Showing${fullName ? ` for ${escapeHtml(fullName)}` : ""}</h3>
      <label>Property Address
        <div class="autocomplete-wrap">
          <input type="text" id="appt-property-input" placeholder="Type an address…" autocomplete="off">
          <div id="appt-property-suggestions" class="autocomplete-dropdown hidden"></div>
        </div>
      </label>
      <label>Date
        <select id="appt-date-input">
          <option value="" disabled selected>Choose a date</option>
          ${apptDateOptionsHtml}
        </select>
      </label>
      <div class="id-lightbox-actions">
        <button type="button" id="appt-schedule-btn" class="btn-primary">Schedule</button>
        <button type="button" class="btn-outline id-lightbox-close">Close</button>
      </div>
      <div class="id-lightbox-status" id="appt-schedule-status"></div>
    </div>
  `;
  document.body.appendChild(overlay);
  const close = () => overlay.remove();
  overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
  overlay.querySelector(".id-lightbox-close").addEventListener("click", close);
  // Freshest available-listing list at the moment the lightbox actually
  // opens, same filter the old inline form used.
  APPOINTMENT_AVAILABLE_ADDRESSES = (ALL_LISTINGS || []).filter((l) => l.status === "Available").map((l) => l.address);
  initApptPropertyAutocomplete();
  overlay.querySelector("#appt-schedule-btn").addEventListener("click", () => {
    scheduleAppointment(phone, () => { close(); const refreshed = findBuyer(phone); if (refreshed) renderBuyerDetail(refreshed); });
  });
}

// onDone, added 2026-09-12 -- optional override for what to re-render
// after a successful change, since this is now also called from the
// Appointments overview (marking an appointment "shown" from there should
// re-render THAT list, not the buyer detail page underneath it). Defaults
// to the original buyer-detail-page behavior when omitted.
// Admin "♥ Favorite" for a buyer (2026-11-20). Same refresh as markShown.
async function adminSetFavorite(row, address, action, phone) {
  const token = getStoredAdminToken();
  try {
    const res = await fetch(`${ADMIN_API_URL}/admin-favorite`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ buyerRow: row, phone, address, action }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) { alert(`Couldn't update favorites: ${(data && data.error) || res.status}`); return; }
    await loadBuyers();
    const refreshed = findBuyer(phone);
    if (refreshed) renderBuyerDetail(refreshed);
  } catch (err) {
    alert(`Couldn't update favorites: ${err}`);
  }
}

async function markShown(row, address, action, phone, onDone) {
  const token = getStoredAdminToken();
  try {
    const res = await fetch(`${ADMIN_API_URL}/mark-shown`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ buyerRow: row, address, action }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) { alert(`Couldn't update shown properties: ${(data && data.error) || res.status}`); return; }
    await loadBuyers(); // refresh BUYERS_CACHE so the change is reflected
    if (onDone) { onDone(); return; }
    const refreshed = findBuyer(phone);
    if (refreshed) renderBuyerDetail(refreshed);
  } catch (err) {
    alert(`Couldn't update shown properties: ${err}`);
  }
}

// Admin equivalent of loadIdPhotoThumbnail (My Info tab) -- see idPhoto's
// own comment above for the real bug this fixes (a raw Dropbox link
// doesn't render via a plain <img src>). Same fetch+POST+blob-URL
// pattern, just against /admin-id-photo with Google OAuth instead of
// /id-photo's email gate.
// A few at a time, one retry (2026-12-28): the Buyers list asked for ~75 ID photos at once on 12/24 and 30 failed together.
// At most ADMIN_ID_PHOTO_AT_ONCE requests are in flight; a 429 or 5xx is tried once more after a short wait.
const ADMIN_ID_PHOTO_AT_ONCE = 4;
let adminIdPhotoActive = 0;
const adminIdPhotoQueue = [];
async function adminIdPhotoSlot(job) {
  if (adminIdPhotoActive >= ADMIN_ID_PHOTO_AT_ONCE) await new Promise((go) => adminIdPhotoQueue.push(go));
  adminIdPhotoActive++;
  try { return await job(); } finally { adminIdPhotoActive--; const next = adminIdPhotoQueue.shift(); if (next) next(); }
}
async function loadAdminIdPhoto(imgEl, dropboxLink) {
  if (!dropboxLink) return;
  const token = getStoredAdminToken();
  try {
    const ask = () => fetch(`${ADMIN_API_URL}/admin-id-photo`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ dropboxLink }),
    });
    let res = await adminIdPhotoSlot(ask);
    if (res.status === 429 || res.status >= 500) {
      await new Promise((ok) => setTimeout(ok, 1500));
      res = await adminIdPhotoSlot(ask);
    }
    if (!res.ok) return; // leave the <img> blank rather than break the page
    const blob = await res.blob();
    const objectUrl = URL.createObjectURL(blob);
    imgEl.dataset.blobUrl = objectUrl;
    imgEl.src = objectUrl;
  } catch (e) {
    // network hiccup -- same "leave it blank" fallback
  }
}

// ---------- Buyer editing (name / areas / ID upload), added 2026-09-12 ----------
// Area labels resolve onto the same fused "<CITY>TB" tokens the server's
// own CANONICAL_AREAS regexes look for (parseAreasFromName, admin-buyers-
// worker.js) -- keep this map in sync with that list if either changes.
const AREA_TAG_TOKENS = {
  "IL - East St Louis": "ESTLTB",
  "MO - St. Louis": "STLTB",
  "AR - Little Rock": "LRTB",
  "AR - West Memphis": "WMTB",
  "IL - Springfield": "SPRINGFIELDTB",
};

// Strips any trailing area-tag tokens (and any bare "TB") from a Quo
// display name so the edit field shows just the person's actual name --
// the area checkboxes re-add the right tag(s) on save, so re-typing a name
// never means re-typing "WMTB" by hand too.
function stripAreaTagsFromName(name) {
  const tagTokens = new Set(Object.values(AREA_TAG_TOKENS).map((t) => t.toLowerCase()));
  const parts = (name || "").trim().split(/\s+/);
  while (parts.length && (tagTokens.has(parts[parts.length - 1].toLowerCase()) || /^tb$/i.test(parts[parts.length - 1]))) {
    parts.pop();
  }
  return parts.join(" ");
}

// Click-to-edit versions, added 2026-09-12 per Aaron's direct request to
// save page space -- replace the old standalone Edit section's combined
// Save button (saveBuyerNameAreas) and Upload button (uploadBuyerId).
// Name and Areas are now two SEPARATE triggers/writes (click the heading,
// click the Areas fact), so there's no more "also update Quo" checkbox to
// gate the name write -- clicking the name always means "rename this Quo
// contact," clicking Areas always means "set the area override," and
// neither touches the other anymore.
async function saveBuyerName(phone, fullName, onDone) {
  if (!confirm(`Rename this Quo contact to "${fullName}"?`)) { onDone(); return; }
  const token = getStoredAdminToken();
  try {
    const res = await fetch(`${ADMIN_API_URL}/admin/update-contact-name`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ phone, fullName }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) { alert(`Couldn't rename: ${(data && data.error) || res.status}`); onDone(); return; }
    const buyer = findBuyer(phone);
    if (buyer) buyer.quoName = fullName;
    onDone();
  } catch (err) {
    alert(`Couldn't rename: ${err}`);
    onDone();
  }
}

async function saveBuyerAreas(phone, areas, onDone) {
  const token = getStoredAdminToken();
  try {
    const res = await fetch(`${ADMIN_API_URL}/admin/set-areas`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ phone, fullName: "", areas }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) { alert(`Couldn't save areas: ${(data && data.error) || res.status}`); return; }
    const buyer = findBuyer(phone);
    if (buyer) buyer.areas = areas;
    onDone();
  } catch (err) {
    alert(`Couldn't save areas: ${err}`);
  }
}

// Fullscreen ID lightbox + upload, added 2026-09-12 per Aaron's direct
// request ("click on the ID photo to update ID or add id... or see it in
// full screen") -- one click target does both: view the current ID
// full-size (if there is one), or go straight to picking a replacement.
// Skips OCR entirely, same reasoning as the old upload button did -- the
// buyer is already known (that's which page this is), so the file gets
// named directly via /admin/upload-id.
function openIdLightbox(phone, dropboxLink) {
  const buyer = findBuyer(phone);
  const fullName = buyer ? (buyer.quoName || (buyer.leadInfo && buyer.leadInfo.contactName) || "") : "";
  const overlay = document.createElement("div");
  overlay.className = "id-lightbox-overlay";
  overlay.innerHTML = `
    <div class="id-lightbox-content">
      ${dropboxLink ? `<img class="id-lightbox-img admin-id-photo" data-dropbox-link="${escapeAttr(dropboxLink)}" alt="ID full size">` : `<p class="buyer-no-id">No ID on file yet.</p>`}
      <div class="id-lightbox-actions">
        <label class="btn-primary id-lightbox-upload-label">
          Upload new ID
          <input type="file" accept="image/*" class="id-lightbox-file-input hidden">
        </label>
        <!-- "Browse existing IDs," added 2026-09-15 per Aaron's direct
             request -- an alternative to uploading a fresh file, for a
             photo already sitting in the Buyer IDs Dropbox folder (e.g.
             something OCR-renamed but never auto-matched to a buyer). -->
        <button type="button" class="btn-outline id-lightbox-browse-btn">Browse existing IDs</button>
        <button type="button" class="btn-outline id-lightbox-close">Close</button>
      </div>
      <div class="id-lightbox-status"></div>
      <div class="id-lightbox-browse-panel hidden"></div>
    </div>
  `;
  document.body.appendChild(overlay);
  if (dropboxLink) {
    const img = overlay.querySelector(".id-lightbox-img");
    loadAdminIdPhoto(img, dropboxLink);
  }
  const close = () => overlay.remove();
  overlay.addEventListener("click", (e) => { if (e.target === overlay) close(); });
  overlay.querySelector(".id-lightbox-close").addEventListener("click", close);
  overlay.querySelector(".id-lightbox-file-input").addEventListener("change", async (e) => {
    const file = e.target.files[0];
    if (!file) return;
    const statusEl = overlay.querySelector(".id-lightbox-status");
    if (!confirm(`Upload this photo as ${fullName || phone}'s ID?`)) return;
    statusEl.textContent = "Uploading…";
    const token = getStoredAdminToken();
    try {
      const form = new FormData();
      form.set("phone", phone);
      form.set("fullName", fullName);
      form.set("idPhoto", file);
      const res = await fetch(`${ADMIN_API_URL}/admin/upload-id`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
        body: form,
      });
      const data = await res.json();
      if (!res.ok || !data.ok) { statusEl.textContent = `Couldn't upload: ${(data && data.error) || res.status}`; return; }
      statusEl.textContent = "Uploaded and linked.";
      await loadBuyers();
      close();
      const refreshed = findBuyer(phone);
      if (refreshed) renderBuyerDetail(refreshed);
    } catch (err) {
      statusEl.textContent = `Couldn't upload: ${err}`;
    }
  });
  overlay.querySelector(".id-lightbox-browse-btn").addEventListener("click", () => {
    loadBrowseIdPhotosPanel(overlay, phone, fullName, close);
  });
}

// Lists every unassociated file in the Buyer IDs Dropbox folder for the
// "Browse existing IDs" panel, added 2026-09-15 per Aaron's direct
// request. Thumbnails are lazy -- one /admin/id-photo-preview-link call
// per row actually rendered, not fetched all up front for the whole
// folder (see handleAdminBrowseIdPhotos's own comment server-side for why).
// "Last, First - 1234 - exp 2030-01-02.jpg" -> "2030-01-02" (or "lifetime").
function idExpOf(fileName) {
  const m = /[\s_-]exp[\s_-]+(\d{4}-\d{2}-\d{2}|lifetime)/i.exec(fileName || "");
  return m ? m[1].toLowerCase() : "";
}
// Name to pre-fill the edit box: the OCR'd name if any, else the filename's name part.
function idEditNameOf(f) {
  if (f.idName) return f.idName;
  const base = (f.name || "").replace(/\.[A-Za-z0-9]+$/, "").split(" - ")[0];
  return /^IMG|^\d|^JPEG|^Screenshot/i.test(base) ? "" : base;
}
async function loadBrowseIdPhotosPanel(overlay, phone, fullName, closeLightbox) {
  const panel = overlay.querySelector(".id-lightbox-browse-panel");
  const statusEl = overlay.querySelector(".id-lightbox-status");
  panel.classList.remove("hidden");
  panel.innerHTML = "<p>Loading unassociated ID photos…</p>";
  const token = getStoredAdminToken();
  try {
    const res = await fetch(`${ADMIN_API_URL}/admin/browse-id-photos`, { headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json();
    if (!res.ok || data.error) { panel.innerHTML = `<p>Couldn't load: ${escapeHtml((data && (data.detail || data.error)) || String(res.status))}</p>`; return; }
    const files = data.files || [];
    if (files.length === 0) { panel.innerHTML = "<p>No unassociated ID photos found in the Dropbox folder.</p>"; return; }

    // OCR search box, added 2026-09-14 per Aaron's direct request ("OCR
    // search once the IDs load so that I don't have to scroll through them
    // visually if OCR has already picked up the name I'm looking for") --
    // the whole file list already loaded above in one request, so this
    // filters entirely client-side on every keystroke, no server round
    // trip. Matches against the OCR'd text (f.ocrText -- see
    // handleAdminBrowseIdPhotos/handleInternalCacheOcrText server-side for
    // where that comes from), the best-guess extracted ID name (f.idName),
    // and the plain filename, so it still works for a file id-photo-watch.ts
    // hasn't OCR'd yet (or OCR'd before this cache existed) as long as the
    // name happens to be in the filename itself.
    panel.innerHTML = `
      <input type="search" class="id-browse-search-input" placeholder="Search by name (OCR)…" autocomplete="off">
      <div class="id-browse-grid"></div>
    `;
    const grid = panel.querySelector(".id-browse-grid");
    const searchInput = panel.querySelector(".id-browse-search-input");
    const last4 = String(phone || "").replace(/\D/g, "").slice(-4);
    function fromThisNumber(f) { return last4.length === 4 && new RegExp(`^(?:Quo|Pick) ${last4} | - ${last4}(?: |\\.|$)`).test(f.name || "") ? 1 : 0; }

    function renderGrid(list) {
      grid.innerHTML = list.length ? list.map((f) => `
        <div class="id-browse-item" data-path="${escapeAttr(f.path)}">
          <img class="id-browse-thumb" alt="${escapeAttr(f.name)}">
          <span class="id-browse-name">${escapeHtml(f.name)}</span>
          ${f.idName ? `<span class="id-browse-ocr-name">OCR: ${escapeHtml(f.idName)}</span>` : ""}
          ${f.date ? `<span class="id-browse-date">Added ${escapeHtml(formatDateWithYear(f.date))}</span>` : ""}
          ${fromThisNumber(f) ? `<span class="id-browse-from-here">Texted from this number</span>
          <span class="id-browse-choices">
            <button type="button" class="btn-primary id-browse-use-btn">Their ID</button>
            <button type="button" class="btn-outline id-browse-cobuyer-btn">Co-buyer's ID</button>
            <button type="button" class="btn-outline id-browse-skip-btn">Skip</button>
          </span>` : ""}
          <button type="button" class="id-browse-edit-btn">Edit name / exp</button>
          <form class="id-browse-edit hidden">
            <input type="text" class="id-browse-edit-name" placeholder="First Last" value="${escapeAttr(idEditNameOf(f))}" autocomplete="off">
            <input type="date" class="id-browse-edit-exp" value="${escapeAttr(/^\d{4}-\d{2}-\d{2}$/.test(idExpOf(f.name)) ? idExpOf(f.name) : "")}">
            <label class="id-browse-edit-life"><input type="checkbox" class="id-browse-edit-lifetime"${idExpOf(f.name) === "lifetime" ? " checked" : ""}> Lifetime</label>
            <button type="submit" class="btn-outline">Save</button>
            <span class="id-browse-edit-status"></span>
          </form>
        </div>
      `).join("") : `<p>No ID photos match "${escapeHtml(searchInput.value)}".</p>`;
      // Lazy per-thumbnail load -- one preview-link request per item
      // actually rendered here (there's no long scrollable virtualization
      // to worry about; this panel's own item count is small enough to
      // just load all of them once rendered, still far cheaper than the
      // server creating every link up front on the SAME request as the
      // list itself).
      grid.querySelectorAll(".id-browse-item").forEach(async (item) => {
        const img = item.querySelector(".id-browse-thumb");
        try {
          const linkRes = await fetch(`${ADMIN_API_URL}/admin/id-photo-preview-link?path=${encodeURIComponent(item.dataset.path)}`, {
            headers: { Authorization: `Bearer ${token}` },
          });
          const linkData = await linkRes.json();
          if (linkRes.ok && linkData.idLink) loadAdminIdPhoto(img, linkData.idLink);
        } catch (e) {
          // Best-effort -- a thumbnail that fails to load just stays blank; the filename label is still there to pick by.
        }
        // Edit name / expiration in place (Aaron, 2026-11-19). The server
        // renames the Dropbox file, updates the OCR record that search and
        // linking read, and any buyer already linked to the file.
        const editBtn = item.querySelector(".id-browse-edit-btn");
        const form = item.querySelector(".id-browse-edit");
        editBtn.addEventListener("click", (e) => { e.stopPropagation(); form.classList.toggle("hidden"); item.classList.toggle("editing", !form.classList.contains("hidden")); });
        form.addEventListener("click", (e) => e.stopPropagation());
        form.addEventListener("submit", async (e) => {
          e.preventDefault(); e.stopPropagation();
          const st = form.querySelector(".id-browse-edit-status");
          const name = form.querySelector(".id-browse-edit-name").value.trim();
          const exp = form.querySelector(".id-browse-edit-lifetime").checked ? "lifetime" : form.querySelector(".id-browse-edit-exp").value;
          st.textContent = "Saving…";
          try {
            const r = await fetch(`${ADMIN_API_URL}/admin/edit-id-file`, {
              method: "POST",
              headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
              body: JSON.stringify({ path: item.dataset.path, name, exp }),
            });
            const d = await r.json();
            if (!r.ok || !d.ok) { st.textContent = `Couldn't save: ${(d && (d.error || d.detail)) || r.status}`; return; }
            const f = files.find((x) => x.path === item.dataset.path);
            if (f) { f.path = d.path; f.name = d.name; f.idName = d.idName; }
            renderGrid(currentList());
          } catch (err) {
            st.textContent = `Couldn't save: ${err}`;
          }
        });
        // TASK-001078 choices for an ID texted from this number: Their ID (same as tapping the
        // card: replaces the one on file), a co-buyer's ID, or Skip (moved out of this list).
        const choice = async (pathName, okText, ask) => {
          if (ask && !confirm(ask)) return;
          statusEl.textContent = "Saving…";
          try {
            const r = await fetch(`${ADMIN_API_URL}${pathName}`, { method: "POST", headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" }, body: JSON.stringify({ dropboxPath: item.dataset.path, phone }) });
            const d = await r.json();
            if (!r.ok || !d.ok) { statusEl.textContent = `Couldn't save: ${(d && (d.error || d.detail)) || r.status}`; return; }
            statusEl.textContent = okText(d);
            await loadBuyers();
            closeLightbox();
            const refreshed = findBuyer(phone);
            if (refreshed) renderBuyerDetail(refreshed);
          } catch (err) { statusEl.textContent = `Couldn't save: ${err}`; }
        };
        item.querySelector(".id-browse-use-btn")?.addEventListener("click", (e) => { e.stopPropagation(); item.click(); });
        item.querySelector(".id-browse-cobuyer-btn")?.addEventListener("click", (e) => { e.stopPropagation(); choice("/admin/id-file-co-buyer", (d) => `Linked as co-buyer ${d.slot}'s ID (${d.name}).`); });
        item.querySelector(".id-browse-skip-btn")?.addEventListener("click", (e) => { e.stopPropagation(); choice("/admin/id-file-skip", () => "Skipped. It's in Buyer IDs/Skipped if you need it back."); });
        item.addEventListener("click", async () => {
          if (!confirm(`Link "${item.querySelector(".id-browse-name").textContent}" as ${fullName || phone}'s ID?`)) return;
          statusEl.textContent = "Linking…";
          try {
            const linkResult = await fetch(`${ADMIN_API_URL}/confirm-id-match`, {
              method: "POST",
              headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
              body: JSON.stringify({ dropboxPath: item.dataset.path, buyerPhone: phone, buyerName: fullName }),
            });
            const linkData = await linkResult.json();
            if (!linkResult.ok || !linkData.ok) { statusEl.textContent = `Couldn't link: ${(linkData && linkData.error) || linkResult.status}`; return; }
            statusEl.textContent = "Linked.";
            await loadBuyers();
            closeLightbox();
            const refreshed = findBuyer(phone);
            if (refreshed) renderBuyerDetail(refreshed);
          } catch (err) {
            statusEl.textContent = `Couldn't link: ${err}`;
          }
        });
      });
    }

    // Newest first (Aaron, 2026-11-19); the server sorts too. IDs texted from this buyer's
    // number come first (TASK-001078): the Mac names them "Quo <last 4> ..." or "... - <last 4>".
    files.sort((a, b) => (fromThisNumber(b) - fromThisNumber(a)) || String(b.date || "").localeCompare(String(a.date || "")));
    function currentList() {
      const q = searchInput.value.trim().toLowerCase();
      if (!q) return files;
      return files.filter((f) =>
        (f.name || "").toLowerCase().includes(q) ||
        (f.idName || "").toLowerCase().includes(q) ||
        (f.ocrText || "").toLowerCase().includes(q)
      );
    }
    renderGrid(files);
    searchInput.addEventListener("input", () => renderGrid(currentList()));
  } catch (err) {
    panel.innerHTML = `<p>Couldn't load: ${err}</p>`;
  }
}

async function loadBuyerMessages(phone) {
  const token = getStoredAdminToken();
  const el = document.getElementById("buyer-messages-list");
  el.innerHTML = "<p>Loading…</p>";
  try {
    const res = await fetch(`${BUYERS_API_URL}/buyer-messages?participant=${encodeURIComponent(phone)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json();
    if (!data.messages || data.messages.length === 0) { el.innerHTML = "<p>No messages found.</p>"; return; }
    // API returns newest-first; show oldest-first so it reads like a real
    // conversation thread, most recent message at the bottom. Each event is
    // either a text (`kind: "message"`, may carry `media` image URLs) or a
    // call (`kind: "call"`, may carry an `aiSummary` when Quo's plan has
    // one) -- added 2026-09-11 per Aaron's direct request to show calls in
    // the thread and surface the AI summary when available.
    el.innerHTML = [...data.messages].reverse().map((m) => {
      if (m.kind === "call") {
        const durationStr = typeof m.duration === "number" ? `${Math.floor(m.duration / 60)}:${String(m.duration % 60).padStart(2, "0")}` : "";
        return `
          <div class="buyer-message buyer-call ${m.direction === "incoming" ? "incoming" : "outgoing"}">
            <span class="buyer-call-label">📞 ${m.direction === "incoming" ? "Incoming call" : "Outgoing call"}${m.status ? ` — ${escapeHtml(m.status)}` : ""}${durationStr ? ` (${durationStr})` : ""}</span>
            ${m.aiSummary ? `<div class="buyer-call-summary"><strong>AI summary:</strong> ${escapeHtml(m.aiSummary)}</div>` : ""}
            <span class="buyer-message-date">${formatShortDate(m.createdAt)}</span>
          </div>`;
      }
      const mediaHtml = (m.media || []).map((url) => `<a href="${escapeAttr(url)}" target="_blank" rel="noopener"><img src="${escapeAttr(url)}" class="buyer-message-image" alt="Attached image"></a>`).join("");
      return `
        <div class="buyer-message ${m.direction === "incoming" ? "incoming" : "outgoing"}">
          ${m.text ? `<span class="buyer-message-text">${escapeHtml(m.text)}</span>` : ""}
          ${mediaHtml}
          <span class="buyer-message-date">${formatShortDate(m.createdAt)}</span>
        </div>`;
    }).join("");
  } catch (err) {
    el.innerHTML = `<p>Couldn't load messages: ${err}</p>`;
  }
}

// Buyer-page message snippets. Redrafted 2026-11-08 for check-ins and
// follow-ups only (Aaron: "most conversations will be happening in the
// interface. So if I see something like some site activity ... that's when
// I would just send a quick check in or quick follow up"). "ID expiring"
// stays because it answers the buyer site's own expiring-ID notice.
// `when` decides whether a snippet is starred for this buyer; every snippet
// stays available under "More". Names and wording come from the Text
// Templates tab (snippet_<id> rows); the label/text here are the fallback.
// Tokens: {name} first name, {exp} ID expiry, {address}/{date} next viewing
// (or the most recent one, if none is coming up).
// Pure (no DOM) so tests/snippets-test.mjs can check it.
const MESSAGE_SNIPPETS = [
  { id: "id-expiring", label: "ID expiring", when: (c) => c.hasId && c.idExpiresSoon,
    text: "Hi {name}, it's Aaron with Instant Approval Homes. Quick heads up: the ID we have on file expires {exp}. When you get a chance, just text me a photo of your new one." },
  { id: "saw-favorites", label: "Saw your favorites", when: (c) => c.hasFavorites && !c.nextViewing,
    text: "Hi {name}, it's Aaron with Instant Approval Homes. I saw you saved a few homes on our site. Want me to set up a time to see any of them?" },
  { id: "saw-you-online", label: "Saw you on the site", when: (c) => c.activeRecently && !c.hasFavorites && !c.nextViewing,
    text: "Hi {name}, it's Aaron with Instant Approval Homes. Saw you were looking at homes on our site. Anything catch your eye? Happy to help." },
  { id: "after-viewing", label: "After your viewing", when: (c) => c.viewedRecently && !c.nextViewing,
    text: "Hi {name}, thanks for coming out to see {address}. What did you think? Happy to answer any questions." },
  { id: "checking-in", label: "Checking in", when: (c) => c.signedIn && c.quiet && !c.nextViewing,
    text: "Hi {name}, it's Aaron with Instant Approval Homes, just checking in. Are you still looking for a home? Let me know if I can help." },
  { id: "finish-signing-in", label: "Finish signing in", when: (c) => !c.signedIn,
    text: "Hi {name}, it's Aaron with Instant Approval Homes. Just following up: you can see all our homes, with prices and photos, at instantapprovalhomes.com. Sign in with this phone number to get started." },
];

function buyerSnippetContext(buyer, lm, todayIso) {
  const day = (iso) => new Date(`${iso}T00:00:00`);
  const daysFromToday = (iso) => (day(iso) - day(todayIso)) / 86400000;
  const exp = lm && lm.idExp && /^\d{4}-\d{2}-\d{2}$/.test(lm.idExp) ? lm.idExp : "";
  const appts = ((lm && lm.appointments) || []).filter((a) => a.date && a.status !== "Canceled");
  const next = appts.filter((a) => a.date >= todayIso && a.status !== "Completed").sort((x, y) => x.date.localeCompare(y.date))[0] || null;
  const last = appts.filter((a) => a.date < todayIso || a.status === "Completed").sort((x, y) => y.date.localeCompare(x.date))[0] || null;
  const login = lm && lm.lastLogin ? new Date(lm.lastLogin) : null;
  const loginDays = login && !isNaN(login.getTime()) ? (day(todayIso) - login) / 86400000 : null;
  return {
    hasId: !!(lm && lm.idLink),
    idExpiresSoon: exp ? daysFromToday(exp) <= 30 : false,
    exp,
    signedIn: !!(lm && lm.lastLogin),
    activeRecently: loginDays !== null && loginDays <= 3,
    quiet: loginDays !== null && loginDays > 14,
    hasFavorites: !!(lm && lm.favorites && lm.favorites.length),
    nextViewing: next,
    lastViewing: last,
    viewedRecently: !!last && daysFromToday(last.date) >= -7,
  };
}

// Snippet names and wording live in the Text Templates tab (keys
// "snippet_<id>"), so Aaron edits both on the Text Templates page with no
// deploy (2026-11-08: "I'd like to pre-edit a handful of snippets"; "I also
// wanted to be able to update the names of the snippets"). The code values
// above are the fallback if the Sheet can't be read. Re-read each time
// Messages opens.
let snippetTextsPromise = null;
// Sheet labels read "Snippet: <name>"; the name is what Aaron edits.
function snippetLabelFromSheet(label) { return (label || "").replace(/^\s*snippet:\s*/i, "").trim(); }
function loadSnippetTexts(refresh = false) {
  if (refresh || !snippetTextsPromise) {
    snippetTextsPromise = fetch(`${ADMIN_API_URL}/admin/text-templates`, { headers: { Authorization: `Bearer ${getStoredAdminToken()}` } })
      .then((r) => r.json())
      .then((d) => Object.fromEntries((d.templates || []).filter((x) => x.key.startsWith("snippet_")).map((x) => [x.key.slice(8), { text: x.text.trim() ? x.text : "", label: snippetLabelFromSheet(x.label) }])))
      .catch(() => ({}));
  }
  return snippetTextsPromise;
}

function fillSnippet(text, firstName, c) {
  const nice = (iso) => { if (!iso) return ""; const d = new Date(`${iso}T12:00:00`); return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }); };
  const viewing = c.nextViewing || c.lastViewing;
  // {{field}} (Text Templates style) and {field} both work.
  return text
    .replace(/\{\{?name\}\}?/g, firstName || "there")
    .replace(/\{\{?exp\}\}?/g, nice(c.exp) || "soon")
    .replace(/\{\{?address\}\}?/g, (viewing && viewing.address) || "the home")
    .replace(/\{\{?date\}\}?/g, nice(viewing && viewing.date) || "the scheduled day");
}

// A typed message to a buyer is kept on this device (per phone) from the first keystroke until
// the server confirms the send (lesson L355): the buyer page redraws often (a Quo name refresh, a
// stage or DNC change), and a redraw must never lose words Aaron typed.
const COMPOSE_DRAFT_PREFIX = "iah_compose_draft:";
function readComposeDraft(phone) {
  try { return localStorage.getItem(COMPOSE_DRAFT_PREFIX + phone) || ""; } catch (e) { return ""; }
}
function saveComposeDraft(phone, text) {
  try {
    if (String(text || "").trim()) localStorage.setItem(COMPOSE_DRAFT_PREFIX + phone, text);
    else localStorage.removeItem(COMPOSE_DRAFT_PREFIX + phone);
  } catch (e) { /* storage off: the box still holds it */ }
}

async function sendBuyerMessage(phone) {
  const token = getStoredAdminToken();
  const textEl = document.getElementById("buyer-compose-text");
  const statusEl = document.getElementById("buyer-send-status");
  const content = textEl.value.trim();
  if (!content) { statusEl.textContent = "Type a message first."; return; }

  const buyer = findBuyer(phone);
  const label = (buyer && (buyer.quoName || buyer.phone)) || phone;
  if (!confirm(`Send this text to ${label} (${phone})?\n\n"${content}"`)) return;

  saveComposeDraft(phone, textEl.value); // kept until the send is confirmed (L355)
  // The page may redraw while this is sending: write the result to whatever status line is showing now.
  const say = (t) => { const el = document.getElementById("buyer-send-status"); if (el) el.textContent = t; else statusEl.textContent = t; };
  statusEl.textContent = "Sending…";
  try {
    const res = await fetch(`${BUYERS_API_URL}/send-message`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ to: phone, content }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) { say(`Failed: ${(data && (data.error || JSON.stringify(data.detail))) || "unknown error"}. Your message is kept.`); return; }
    saveComposeDraft(phone, ""); // confirmed: only now is the kept copy dropped
    const box = document.getElementById("buyer-compose-text");
    if (box && CURRENT_BUYER_DETAIL_PHONE === phone) {
      if (box.value.trim() === content) box.value = "";
      else saveComposeDraft(phone, box.value); // typed more while it was sending: keep that
    }
    say("Sent.");
    loadBuyerMessages(phone); // refresh the feed so the new message shows immediately
  } catch (err) {
    say(`Failed: ${err}. Your message is kept.`);
  }
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
}
function escapeAttr(s) { return escapeHtml(s).replace(/`/g, "&#96;"); }

// Wired up once, on load -- sort dropdown, back button, the filter panel
// (added 2026-09-11), and the Dropbox-folder ID-match checker.
// Copy-to-clipboard for phone numbers/emails, added 2026-09-12 per Aaron's
// direct request -- "anywhere ... on the buyers page or the appointments
// page." Delegated (one listener, wired once here rather than re-wired on
// every render) so it survives renderBuyersList()/renderAppointmentsOverview()
// re-rendering their containers constantly -- matches copyableTextHtml's
// own markup wherever it's used across both tabs.
function copyableTextHtml(value) {
  if (!value) return "";
  return `<span class="copyable-text" data-copy-value="${escapeAttr(value)}" title="Click to copy">${escapeHtml(value)}</span>`;
}
async function copyTextToClipboard(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch (e) {
    // Fallback for a browser/webview with no Clipboard API (or one that
    // refuses it outside a fully-trusted context) -- same old-school
    // textarea+execCommand trick, good enough as a last resort.
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      document.execCommand("copy");
      document.body.removeChild(ta);
      return true;
    } catch (e2) {
      return false;
    }
  }
}
function initCopyableTextDelegation() {
  // Capture phase (the `true` third arg), NOT the default bubble phase --
  // real bug caught before ever shipping this: a copyable-text span
  // usually sits INSIDE a clickable buyer-row/appt-card, whose own
  // click-to-navigate listener is attached directly to that card element.
  // In the bubble phase, the card's OWN listener fires first (bubbling
  // goes target -> ... -> document, so document is always LAST), so
  // calling stopPropagation() there is too late -- navigation would have
  // already happened. Listening on document in the CAPTURE phase runs
  // before the event ever reaches the card, so stopPropagation() there
  // genuinely prevents the card's own handler from ever seeing the click.
  document.addEventListener("click", async (e) => {
    const el = e.target.closest(".copyable-text");
    if (!el) return;
    e.stopPropagation();
    const ok = await copyTextToClipboard(el.dataset.copyValue);
    const original = el.textContent;
    el.textContent = ok ? "Copied!" : "Couldn't copy";
    setTimeout(() => { el.textContent = original; }, 1200);
  }, true);
}

// Same capture-phase stopPropagation pattern as initCopyableTextDelegation
// just above, and for the exact same reason (a phone-quo-link usually sits
// inside a clickable buyer-row/appt-card) -- but this does NOT call
// preventDefault(): the whole point is for the <a href="openphone://...">
// itself to still navigate and open the Quo conversation, this just stops
// that click from ALSO bubbling up into the card's own navigate-elsewhere
// handler. Added 2026-09-14 per Aaron's direct request.
function initPhoneQuoLinkDelegation() {
  document.addEventListener("click", (e) => {
    const el = e.target.closest(".phone-quo-link");
    if (!el) return;
    e.stopPropagation();
  }, true);
}

function initBuyersTab() {
  initCopyableTextDelegation();
  initPhoneQuoLinkDelegation();
  initBuyerRowMenuDelegation();
  initApptRowMenuDelegation();
  initBuyerDetailSearch();
  // Sort choice + direction persisted on every change, added 2026-09-15
  // per Aaron's direct request ("remember the filter and sort preferences
  // on reload") -- see BUYERS_SORT_STORAGE_KEY/BUYERS_SORT_DIR_STORAGE_KEY
  // above.
  const sortSel = document.getElementById("buyers-sort");
  if (sortSel) sortSel.addEventListener("change", () => {
    BUYERS_SORT = sortSel.value;
    BUYERS_SORT_DIR = 1;
    try { localStorage.setItem(BUYERS_SORT_STORAGE_KEY, BUYERS_SORT); localStorage.setItem(BUYERS_SORT_DIR_STORAGE_KEY, "1"); } catch (e) {}
    renderBuyersList();
  });
  // Secondary ("Then by") sort, added 2026-09-14 -- see
  // BUYER_SORT_COMPARATORS/sortedBuyers' own comment for how this composes
  // with the primary above.
  const sortSecondarySel = document.getElementById("buyers-sort-secondary");
  if (sortSecondarySel) sortSecondarySel.addEventListener("change", () => {
    BUYERS_SORT_SECONDARY = sortSecondarySel.value;
    try { localStorage.setItem(BUYERS_SORT_SECONDARY_STORAGE_KEY, BUYERS_SORT_SECONDARY); } catch (e) {}
    renderBuyersList();
  });
  const sortDirBtn = document.getElementById("buyers-sort-dir-toggle");
  if (sortDirBtn) sortDirBtn.addEventListener("click", () => {
    BUYERS_SORT_DIR *= -1;
    try { localStorage.setItem(BUYERS_SORT_DIR_STORAGE_KEY, String(BUYERS_SORT_DIR)); } catch (e) {}
    renderBuyersList();
  });
  const backBtn = document.getElementById("buyers-back-btn");
  if (backBtn) backBtn.addEventListener("click", backToBuyersList);

  // Search box + filter/sort toggle buttons -- mirrors the homes page's
  // own search-row wiring (filter-toggle/sort-toggle, mutually exclusive
  // panels) exactly, added 2026-09-11 per Aaron's direct request for
  // layout consistency with the homes search.
  const searchBox = document.getElementById("buyers-search-box");
  if (searchBox) searchBox.addEventListener("input", () => {
    BUYERS_SEARCH = searchBox.value.trim().toLowerCase();
    renderBuyersList();
  });
  initBuyersListSearchAutocomplete();
  const filterToggle = document.getElementById("buyers-filter-toggle");
  const sortToggle = document.getElementById("buyers-sort-toggle");
  const filterPanel = document.getElementById("buyers-filter-panel");
  const sortPanel = document.getElementById("buyers-sort-panel");
  if (filterToggle && filterPanel && sortPanel) filterToggle.addEventListener("click", () => {
    sortPanel.classList.add("hidden");
    filterPanel.classList.toggle("hidden");
  });
  if (sortToggle && filterPanel && sortPanel) sortToggle.addEventListener("click", () => {
    filterPanel.classList.add("hidden");
    sortPanel.classList.toggle("hidden");
  });

  // renderBuyersAreaCheckboxes() is deliberately NOT called here -- see the
  // comment at its call site in loadBuyers() for why calling it eagerly at
  // page-load time (this function runs before this section's own consts
  // are initialized) is what broke the whole page on 2026-09-11.
  ["bf-down", "bf-monthly", "bf-beds", "bf-id", "bf-favorites", "bf-loggedin", "bf-contact-op", "bf-contact-period", "bf-sentiment", "bf-dnc"].forEach((id) => {
    const el = document.getElementById(id);
    if (el) el.addEventListener("change", applyBuyersFilters);
  });
  const clearBtn = document.getElementById("buyers-filter-clear");
  if (clearBtn) clearBtn.addEventListener("click", clearBuyersFilters);

  // "Specific favorite…" address autocomplete, added 2026-09-15 per
  // Aaron's direct request. Show/hide is separate from the generic
  // change->applyBuyersFilters wiring just above (both fire on the same
  // event, this one's purely a UI concern).
  const favoritesSel = document.getElementById("bf-favorites");
  const favoriteAddressWrap = document.getElementById("bf-favorite-address-wrap");
  if (favoritesSel && favoriteAddressWrap) {
    favoritesSel.addEventListener("change", () => {
      favoriteAddressWrap.classList.toggle("hidden", favoritesSel.value !== "specific");
    });
  }
  initFavoriteAddressAutocomplete();

  // "Check for ID photo matches" / "Rename ID files in Dropbox" button
  // wiring removed 2026-09-12 -- see the removal comment in index.html for
  // why (superseded by id-photo-watch.ts's automated OCR matching).

  // updateDateModeToggleLabel() is deliberately NOT called here -- this
  // function runs at page-load time, before BUYERS_DATE_MODE (declared
  // further down, since this whole section is appended after the main
  // init sequence) has initialized. Same TDZ shape as the
  // renderBuyersAreaCheckboxes() bug fixed earlier -- caught this time by
  // the same jsdom check before ever deploying it. The label gets set
  // from renderBuyersList() instead, which -- like every other buyers-tab
  // entry point -- only ever runs lazily, well after the whole script has
  // finished executing once.
  // Shared BUYERS_DATE_MODE toggle -- both this button (buyers list) and
  // the Appointments tab's own button (added 2026-09-12) flip the SAME
  // state and re-render BOTH views, so whichever one you're not currently
  // looking at is still correct the next time you switch to it, and the
  // two never drift out of sync with each other.
  function toggleDateMode() {
    BUYERS_DATE_MODE = BUYERS_DATE_MODE === "days" ? "date" : "days";
    try { localStorage.setItem(BUYERS_DATE_MODE_STORAGE_KEY, BUYERS_DATE_MODE); } catch (e) {}
    renderBuyersList();
    renderAppointmentsOverview();
  }
  const dateModeBtn = document.getElementById("buyers-date-mode-toggle");
  if (dateModeBtn) dateModeBtn.addEventListener("click", toggleDateMode);
  const apptDateModeBtn = document.getElementById("appointments-date-mode-toggle");
  if (apptDateModeBtn) apptDateModeBtn.addEventListener("click", toggleDateMode);

  // Appointments-tab search box, added 2026-09-14 per Aaron's direct
  // request -- live filter across Today/Upcoming/Past at once, see
  // appointmentMatchesSearch/renderAppointmentsOverview's own comments.
  const apptSearchBox = document.getElementById("appointments-search-box");
  if (apptSearchBox) apptSearchBox.addEventListener("input", () => {
    APPOINTMENTS_SEARCH = apptSearchBox.value;
    renderAppointmentsOverview();
  });

  // Compact/Detailed card toggle, added 2026-09-13 per Aaron's direct
  // request -- same persisted-toggle pattern as toggleDateMode above.
  const cardModeBtn = document.getElementById("buyers-card-mode-toggle");
  if (cardModeBtn) cardModeBtn.addEventListener("click", () => {
    BUYERS_CARD_MODE = BUYERS_CARD_MODE === "compact" ? "detailed" : "compact";
    try { localStorage.setItem(BUYERS_CARD_MODE_STORAGE_KEY, BUYERS_CARD_MODE); } catch (e) {}
    renderBuyersList();
  });

  // "Show hidden" quick toggle, added 2026-09-15 -- the ONLY control for
  // BUYERS_FILTER.hidden now (the filter-panel dropdown was removed the
  // same day per Aaron's direct follow-up: "I can just toggle by
  // clicking the button at the top of the page and that will work just
  // fine").
  const atlasChips = document.getElementById("buyers-atlas-chips");
  if (atlasChips) atlasChips.addEventListener("click", (e) => {
    const chip = e.target.closest("[data-mark]");
    if (chip) toggleBuyersAtlasMark(chip.dataset.mark);
  });

  const showHiddenBtn = document.getElementById("buyers-show-hidden-toggle");
  if (showHiddenBtn) showHiddenBtn.addEventListener("click", () => {
    BUYERS_FILTER.hidden = BUYERS_FILTER.hidden === "hidden" ? "not-hidden" : "hidden";
    saveBuyersFilterState();
    updateBuyersFilterBadge();
    updateHiddenToggleLabel(showHiddenBtn);
    renderBuyersList();
  });

  // "Show DNC only" standalone toggle button, and the one-time
  // "Set First Contact for blank stages" backfill button, both removed
  // 2026-09-13 per Aaron's direct request -- the toolbar row of buttons
  // was causing layout/responsivity problems on mobile. DNC moved into
  // the filter panel (see bf-dnc wiring above); the backfill was a
  // one-time action (see handleAdminBackfillStage in admin/worker.js for
  // the server-side logic, still there if ever needed again by hand) --
  // by 2026-09-13 it had already run and there were zero blank-stage rows
  // left, so there was nothing left for the button to do.
}

// The ⚠️ and 👀 chips by the count (Aaron 2026-12-29): each shows how many buyers carry that mark; a tap shows only them,
// a second tap shows everyone. A chip with no buyers is not shown, unless it is the one switched on.
const BUYERS_ATLAS_MARKS = ["⚠️", "👀"];
function renderBuyersAtlasChips() {
  const el = document.getElementById("buyers-atlas-chips");
  if (!el) return;
  const all = BUYERS_CACHE || [];
  el.innerHTML = BUYERS_ATLAS_MARKS.map((m) => {
    const n = all.filter((b) => b.atlasMark === m).length, on = BUYERS_FILTER.atlasMark === m;
    return n || on ? `<button type="button" class="buyers-atlas-chip${on ? " on" : ""}" data-mark="${m}" aria-pressed="${on}">${m} ${n}</button>` : "";
  }).join("");
}
function toggleBuyersAtlasMark(mark) {
  BUYERS_FILTER.atlasMark = BUYERS_FILTER.atlasMark === mark ? null : mark;
  saveBuyersFilterState();
  renderBuyersList();
}

function updateDateModeToggleLabel(btn) {
  btn.textContent = BUYERS_DATE_MODE === "days" ? "Show dates" : "Show days since";
}

function updateCardModeToggleLabel(btn) {
  btn.textContent = BUYERS_CARD_MODE === "compact" ? "Detailed view" : "Compact view";
}

// "Show hidden" toggle label, added 2026-09-15 -- the ONLY control for
// BUYERS_FILTER.hidden (a filter-panel dropdown for the same state was
// tried the same day and removed per Aaron's direct follow-up).
function updateHiddenToggleLabel(btn) {
  btn.textContent = BUYERS_FILTER.hidden === "hidden" ? "Show active" : "Show hidden";
}


// ---------- Upcoming Appointments (all buyers, one page) -- added 2026-09-11 ----------
// Deliberately reuses data ALREADY fetched by the existing, live
// refreshAdminActivity() (ADMIN_APPOINTMENTS_BY_ADDRESS, grouped by
// property address) -- no new Worker, no new endpoint, this is purely a
// different rendering of data the site already pulls for the admin
// favorite/appointment badges. Flattens the by-address grouping into one
// list sorted by date, filtered to today-or-later (same "only show
// upcoming" rule already used for those badges).
// Builds one appt-card's HTML. `showMarkShown` controls whether the
// "Mark as shown" checkbox renders -- only on the Upcoming list, added
// 2026-09-12 per Aaron's direct request: clicking it marks that showing
// done (adds the address to the buyer's own Shown Properties, the SAME
// write the buyer-detail page's own "Mark shown" button already makes --
// no new endpoint), which is also what moves the card down into Past
// below on the next render, no separate "done" flag needed anywhere.
// Card-options (⋮) popup menu on an appt-card -- added 2026-09-14 per
// Aaron's direct request, refined the same day to a plain three-word menu
// ("the three dot menu will have three words: completed, reschedule,
// cancel -- no need to put actual buttons inside the three dot menu")
// with the Outcome dropdown deliberately kept OUT of it, rendered inline
// on the card instead where that's offered (currently just the Detailed
// layout -- see apptOutcomeSelectHtml above). Same shared-singleton-
// popup, capture-phase-click pattern as the Buyers list's own
// buyer-row-menu-popup (see initBuyerRowMenuDelegation's own comment for
// the full "why" -- identical here).
let apptRowMenuPopupEl = null;
function getApptRowMenuPopup() {
  if (apptRowMenuPopupEl) return apptRowMenuPopupEl;
  const el = document.createElement("div");
  el.className = "appt-row-menu-popup hidden";
  document.body.appendChild(el);
  apptRowMenuPopupEl = el;
  return el;
}
function closeApptRowMenu() {
  if (apptRowMenuPopupEl) apptRowMenuPopupEl.classList.add("hidden");
}
// Outcome dropdown moved IN HERE 2026-09-14 per Aaron's direct follow-up
// ("Move the outcomes dropdown inside the three dot menus") -- previously
// rendered inline on the card face (apptOutcomeSelectHtml is reused as-is,
// just relocated), with a plain "Completed"/"Reschedule"/"Cancel"/
// "Reactivate" word-button menu alongside it. The word buttons are gone
// now that the dropdown itself covers all three outcome states in one
// control; Reschedule (a date change, not an outcome value) stays its own
// button, swapping the popup's own content to a date-picker in place.
// Selecting "Completed" still runs the FULL mark-as-shown action (Shown
// Properties ledger + status, via markApptShownAndCompleted) rather than
// the dropdown's own bare status flip, same as the old "Completed" button
// did -- and selecting "Canceled" still confirms first, same as the old
// "Cancel" button did (reverting the select back to its prior value if
// declined).
function openApptRowMenu(btn, a) {
  const popup = getApptRowMenuPopup();
  const hasControls = !!(a.phone && a.row && a.slot);
  popup.innerHTML = hasControls
    ? `${apptOutcomeSelectHtml(a)}<button type="button" class="appt-row-menu-option appt-menu-reschedule-btn">Reschedule</button>`
    : `<div class="appt-row-menu-empty">Nothing to do here yet.</div>`;
  const rect = btn.getBoundingClientRect();
  popup.style.top = `${rect.bottom + window.scrollY + 4}px`;
  popup.style.left = `${Math.max(8, rect.right + window.scrollX - 240)}px`;
  popup.classList.remove("hidden");
  if (!hasControls) return;
  const outcomeSelect = popup.querySelector(".appt-outcome-select");
  if (outcomeSelect) {
    outcomeSelect.addEventListener("click", (e) => e.stopPropagation());
    outcomeSelect.addEventListener("change", async (e) => {
      e.stopPropagation();
      const newValue = outcomeSelect.value;
      if (newValue === "Canceled") {
        if (!confirm(`Cancel the appointment at ${a.address}? No text will be sent the morning of.`)) {
          outcomeSelect.value = a.status || "";
          return;
        }
      }
      if (newValue === "Completed") {
        await markApptShownAndCompleted({ row: a.row, slot: a.slot, address: a.address, date: a.date, phone: a.phone }, refreshAfterApptAction);
      } else {
        await updateAppointment(a.phone, a.slot, a.address, a.date, newValue, refreshAfterApptAction);
      }
    });
  }
  const rescheduleBtn = popup.querySelector(".appt-menu-reschedule-btn");
  if (rescheduleBtn) rescheduleBtn.addEventListener("click", (e) => {
    e.stopPropagation();
    // Swaps the popup's own content in place -- a real date-select needs
    // more than a plain word, but this still isn't a "button on the
    // card," it's the same popup just showing a different single step.
    popup.innerHTML = `
      <select class="appt-reschedule-date-select">
        <option value="" disabled selected>Choose a new date</option>
        ${buildDateOptions().map(({ value, label }) => `<option value="${value}">${escapeHtml(label)}</option>`).join("")}
      </select>
      <button type="button" class="btn-primary appt-reschedule-save-btn">Save</button>
    `;
    popup.querySelector(".appt-reschedule-save-btn").addEventListener("click", async (ev) => {
      ev.stopPropagation();
      const newDate = popup.querySelector(".appt-reschedule-date-select").value;
      if (!newDate) { alert("Choose a date first."); return; }
      await updateAppointment(a.phone, a.slot, a.address, newDate, "", refreshAfterApptAction);
    });
  });
}
function initApptRowMenuDelegation() {
  // Capture phase on document -- same real gotcha as
  // initBuyerRowMenuDelegation: the card's own click-to-open-buyer
  // listener is attached directly to the card and fires during the
  // bubble phase before an ancestor's own bubble-phase listener ever
  // would, so stopPropagation() there is too late.
  document.addEventListener("click", (e) => {
    const btn = e.target.closest(".appt-row-menu-btn");
    if (!btn) return;
    e.stopPropagation();
    const popup = getApptRowMenuPopup();
    const alreadyOpenForThis = !popup.classList.contains("hidden") && popup.dataset.forKey === btn.dataset.apptKey;
    closeApptRowMenu();
    if (alreadyOpenForThis) return;
    popup.dataset.forKey = btn.dataset.apptKey;
    const a = {
      phone: btn.dataset.apptPhone || "",
      row: btn.dataset.apptRow ? Number(btn.dataset.apptRow) : null,
      slot: btn.dataset.apptSlot ? Number(btn.dataset.apptSlot) : null,
      date: btn.dataset.apptDate || "",
      status: btn.dataset.apptStatus || "",
      address: btn.dataset.apptAddress || "",
    };
    openApptRowMenu(btn, a);
  }, true);
  // Close on any click outside the popup/button, and on Escape.
  document.addEventListener("click", (e) => {
    if (e.target.closest(".appt-row-menu-popup") || e.target.closest(".appt-row-menu-btn")) return;
    closeApptRowMenu();
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape") closeApptRowMenu(); });
}
function apptRowMenuBtnHtml(a) {
  const hasControls = !!(a.phone && a.row && a.slot);
  if (!hasControls) return "";
  // data-appt-key, added 2026-09-14 -- identifies which button's menu is
  // currently open, so a second click on the SAME button toggles it closed
  // instead of just closing-then-reopening it (initApptRowMenuDelegation
  // compares this against the popup's own remembered forKey).
  const key = `${a.phone}|${a.row}|${a.slot}|${a.date}`;
  return `<button type="button" class="appt-row-menu-btn" data-appt-key="${escapeAttr(key)}" data-appt-phone="${escapeAttr(a.phone)}" data-appt-row="${a.row}" data-appt-slot="${a.slot}" data-appt-date="${escapeAttr(a.date)}" data-appt-status="${escapeAttr(a.status || "")}" data-appt-address="${escapeAttr(a.address)}" aria-label="Card options" title="Card options">&#8942;</button>`;
}

// Groups a section's appointment entries by buyer, added 2026-09-14 per
// Aaron's direct request ("appointments grouped by Buyer. The buyer name
// can be justified center above whatever appointments they have"). Keyed
// by phone (the same reliable per-buyer identity apptRowMenuBtnHtml/
// goToBuyerFromAppointment already use) -- an appointment with no phone on
// file gets its own singleton group (address+date as a fallback key) so
// two different phoneless visitors never get merged into one heading.
// Insertion order is preserved within a group; callers sort the GROUPS
// themselves afterward (today/upcoming/past each want a different order).
// Name preference switched to Login-name-first 2026-09-14 per Aaron's
// direct follow-up ("Use the login name, not the quo name above the id
// picture") -- was quoName-first.
function groupApptEntriesByBuyer(entries) {
  const groups = new Map();
  for (const a of entries) {
    const key = a.phone || `__nophone__:${a.address}:${a.date}`;
    let group = groups.get(key);
    if (!group) {
      const name = a.name || a.quoName || a.idName || (a.phone ? a.phone : "Unknown visitor");
      group = { key, name, phone: a.phone || "", idLink: a.idLink || "", entries: [] };
      groups.set(key, group);
    } else if (!group.idLink && a.idLink) {
      group.idLink = a.idLink; // in case one appointment's own idLink lookup missed but another's didn't
    }
    group.entries.push(a);
  }
  return [...groups.values()];
}
// ID photo (or warning icon) moved here, 2026-09-14, per Aaron's direct
// follow-up request -- it now shows ONCE per buyer, centered below their
// name, rather than repeated on every one of their individual cards (see
// renderApptCardCompact's own comment on what was removed from it).
// .admin-id-photo is wired up generically for the whole container in
// renderAppointmentsOverview's own loop already, so no extra fetch wiring
// is needed here. Clickable through to the buyer's own page, added the
// same day per Aaron's follow-up ("link it to the buyer page") -- wired
// via .appt-buyer-group-id-clickable in renderAppointmentsOverview's own
// loop, same goToBuyerFromAppointment every other click-through here uses.
function renderApptGroupsHtml(groups) {
  return groups.map((g) => {
    const idHtml = g.idLink
      ? `<img class="appt-buyer-group-photo admin-id-photo" data-dropbox-link="${escapeAttr(g.idLink)}" alt="ID on file">`
      : `<span class="appt-buyer-group-id-warning" title="No ID on file">⚠️</span>`;
    const idClickable = !!g.phone;
    return `
    <div class="appt-buyer-group">
      <h4 class="appt-buyer-group-name">${escapeHtml(g.name)}</h4>
      <div class="appt-buyer-group-id${idClickable ? " appt-buyer-group-id-clickable" : ""}"${idClickable ? ` data-phone="${escapeAttr(g.phone)}" role="button" tabindex="0"` : ""}>${idHtml}</div>
      ${g.entries.map((a) => renderApptCardCompact(a)).join("")}
    </div>
  `;
  }).join("");
}

// Appointment card. This used to be one of two layouts (Compact/Detailed,
// with a toggle button) -- Detailed was REMOVED 2026-09-14 per Aaron's
// direct follow-up ("Remove detail view and the selector button"), so
// this is now the only layout, REBUILT the same day per his own spec:
// - Name line dropped from the card face entirely -- it already shows
//   once per buyer in the group heading above (renderApptGroupsHtml).
// - Availability check/X badge added (was Detailed-only before).
// - Phone number moved UP next to the date.
// - Lockbox code moved to the same top line, right of the phone number.
// - Address links through to the property page (matches the OLD Detailed
//   card's own address-link behavior, wired the same way in
//   renderAppointmentsOverview's loop).
// - ID photo removed here (see renderApptGroupsHtml above).
// The Outcome dropdown itself moved OUT of the card face and INTO the
// card-options (⋮) menu 2026-09-14 per Aaron's later direct follow-up
// ("Move the outcomes dropdown inside the three dot menus") -- see
// openApptRowMenu below.
function renderApptCardCompact(a) {
  const clickable = !!a.phone;
  const matchingListing = ALL_LISTINGS.find((l) => l.address === a.address);
  const availabilityBadgeHtml = matchingListing
    ? `<span class="appt-card-availability-badge ${matchingListing.status === "Available" ? "availability-yes" : "availability-no"}" title="${matchingListing.status === "Available" ? "Still available" : `No longer available (${escapeAttr(matchingListing.status || "unavailable")})`}">${matchingListing.status === "Available" ? "✅" : "❌"}</span>`
    : "";
  const lockboxCode = ADMIN_LOCKBOX_BY_ADDRESS[a.address] || ""; // do NOT quote a real value from this anywhere in this file -- see verify_no_sensitive_data.py's own note in SESSION_LOG.md
  const lockboxHtml = lockboxCode ? `<span class="appt-card-compact-lockbox">🔑 ${escapeHtml(lockboxCode)}</span>` : "";
  return `
    <div class="appt-card appt-card-compact${clickable ? " appt-card-clickable" : ""}"${clickable ? ` data-phone="${escapeAttr(a.phone)}" role="button" tabindex="0"` : ""} data-address="${escapeAttr(a.address)}" data-date="${escapeAttr(a.date)}">
      ${availabilityBadgeHtml}
      ${apptRowMenuBtnHtml(a)}
      <div class="appt-card-compact-line1">
        <span class="appt-card-compact-date">${escapeHtml(formatApptDate(a.date))}</span>
        ${a.phone ? `<span class="appt-card-compact-phone">${phoneQuoLinkHtml(a.phone)}</span>` : ""}
        ${lockboxHtml}
      </div>
      <div class="appt-card-address appt-card-compact-address${matchingListing ? " appt-card-address-link" : ""}"${matchingListing ? ` data-listing-id="${escapeAttr(matchingListing.id)}" role="link" tabindex="0" title="Open this property"` : ""}>${escapeHtml(a.address)}</div>
    </div>
  `;
}

// Matches the live search box (APPOINTMENTS_SEARCH) against every name
// field an appt-card shows, plus address/phone/email -- added 2026-09-14
// per Aaron's direct request ("a search bar so that I can search by Buyer
// name, home address, or any other thing like that"). Same substring,
// case-insensitive shape as every other search in this file.
function appointmentMatchesSearch(a, q) {
  if (!q) return true;
  const haystack = [a.address, a.quoName, a.name, a.idName, a.phone, a.email].filter(Boolean).join(" ").toLowerCase();
  return haystack.includes(q);
}

function renderAppointmentsOverview() {
  const todayContainer = document.getElementById("appointments-today-list");
  const todayHeading = document.getElementById("appointments-today-heading");
  const container = document.getElementById("appointments-list");
  const upcomingHeading = document.getElementById("appointments-upcoming-heading");
  const pastContainer = document.getElementById("appointments-past-list");
  const pastHeading = document.getElementById("appointments-past-heading");
  if (!container) return;
  const apptDateModeBtn = document.getElementById("appointments-date-mode-toggle");
  if (apptDateModeBtn) updateDateModeToggleLabel(apptDateModeBtn);
  const today = localTodayISO(); // already defined in app.js
  const q = (APPOINTMENTS_SEARCH || "").trim().toLowerCase();

  // Today/Upcoming/Past split, added 2026-09-14 per Aaron's direct request
  // ("three sections at the top: today's appointments, upcoming
  // appointments, past appointments") -- Today used to be silently folded
  // into Upcoming (any date >= today). Past-bucketing logic for a
  // today-dated appointment was also fixed the same day -- see the
  // "Real bug fix" comment just below.
  const todayList = [];
  const upcoming = [];
  const past = [];
  for (const [address, appts] of Object.entries(ADMIN_ALL_APPOINTMENTS_BY_ADDRESS || {})) {
    for (const a of appts) {
      const buyer = a.phone ? findBuyer(a.phone) : null;
      const row = buyer && buyer.loginsMatch ? buyer.loginsMatch.row : null;
      // quoName, added 2026-09-13 -- see renderApptCard's own comment on
      // why this and a.name (the login name) are shown separately.
      // idName + hasEverLoggedIn, added 2026-09-14 per Aaron's direct
      // request ("bring these names to show onto each appointments card as
      // well") -- same three-name-field set the buyer detail page shows
      // (Quo/Login/ID), now on the appointment card too, plus the same
      // ever-logged-in check/X next to Login. Both pulled straight off
      // this buyer's own loginsMatch, same source renderBuyerDetail reads.
      const entry = {
        address, ...a, row,
        quoName: buyer ? buyer.quoName : null,
        idName: buyer && buyer.loginsMatch ? buyer.loginsMatch.idName : null,
        hasEverLoggedIn: everLoggedIn(buyer && buyer.loginsMatch),
      };
      if (!appointmentMatchesSearch(entry, q)) continue;
      // Real bug fix, 2026-09-14 -- Aaron reported a TODAY'S appointment
      // (Demi's) landing under "Past Appointments." Root cause: this used
      // to force a today-or-earlier appointment to Past whenever
      // `alreadyShown` was true -- a flat per-ADDRESS list on the buyer
      // (Shown Properties), not a per-APPOINTMENT flag. Demi's Shown
      // Properties genuinely already listed this exact address, from a
      // PAST visit -- but she'd since been re-booked for a brand-new
      // showing at the SAME address today, and the stale address-level
      // flag couldn't tell "shown once before" apart from "today's
      // specific booking already happened," so it force-moved the new one
      // to Past too. (A 2026-09-16 fix already narrowed this same flaw
      // once, for a FUTURE-dated re-booking -- this closes the remaining
      // today-dated case it deliberately left alone, since back then nothing
      // yet marked a re-booking's own appointment status.) Fixed by
      // dropping the address-level signal for this decision entirely,
      // in favor of the appointment's own status field -- "Mark as shown"
      // has stamped the SPECIFIC appointment slot Completed (not just the
      // Shown Properties ledger) since 2026-09-15, so that status is now a
      // reliable, per-booking source of truth this can check directly.
      const outcomeRecorded = a.status === "Completed" || a.status === "Canceled";
      if (a.date < today || (a.date === today && outcomeRecorded)) past.push(entry);
      else if (a.date === today) todayList.push(entry);
      else upcoming.push(entry);
    }
  }
  todayList.sort((a, b) => a.address.localeCompare(b.address)); // no time-of-day on these -- alphabetical by address is as good an order as any
  upcoming.sort((a, b) => a.date.localeCompare(b.date));
  past.sort((a, b) => b.date.localeCompare(a.date)); // most-recently-past first

  // Grouped by buyer, added 2026-09-14 per Aaron's direct request -- see
  // groupApptEntriesByBuyer's own comment. Entries within each group keep
  // the per-section sort just applied above; the GROUPS themselves then
  // get their own section-appropriate order: alphabetical by name for
  // Today (mirrors the old flat alphabetical-by-address order), soonest
  // upcoming date first for Upcoming, most-recently-past first for Past --
  // each using the min/max date across that buyer's own entries in this
  // section.
  const minDate = (g) => g.entries.reduce((m, a) => (a.date < m ? a.date : m), g.entries[0].date);
  const maxDate = (g) => g.entries.reduce((m, a) => (a.date > m ? a.date : m), g.entries[0].date);
  const todayGroups = groupApptEntriesByBuyer(todayList)
    .sort((x, y) => x.name.localeCompare(y.name));
  const upcomingGroups = groupApptEntriesByBuyer(upcoming)
    .sort((x, y) => minDate(x).localeCompare(minDate(y)));
  const pastGroups = groupApptEntriesByBuyer(past)
    .sort((x, y) => maxDate(y).localeCompare(maxDate(x))); // most-recently-past first

  // Headings ALWAYS show now, with a plain "none" line when a section is
  // empty -- changed 2026-09-14 per Aaron's direct report ("the sections
  // for past appointments and today's appointments have disappeared").
  // Root cause turned out not to be a bug: right then there genuinely
  // were zero today-dated and zero past-dated appointments anywhere
  // (confirmed live) -- the old hide-when-empty behavior (inherited from
  // Past Appointments' own original convention) was doing exactly what
  // it was built to do, but a vanishing section reads as broken even when
  // it's accurate. All three sections now behave the same way, not just
  // Today/Past, for consistency. Search still gets its own single
  // "no appointments match" message across all three when a search is
  // active and every section is empty, rather than three separate empty
  // per-section lines that would all say the same thing.
  const searchActive = !!q;
  const allEmpty = todayList.length === 0 && upcoming.length === 0 && past.length === 0;
  if (todayHeading) todayHeading.classList.remove("hidden");
  todayContainer.innerHTML = todayList.length
    ? renderApptGroupsHtml(todayGroups)
    : (searchActive ? "" : "<p>None today.</p>");
  if (upcomingHeading) upcomingHeading.classList.remove("hidden");
  container.innerHTML = upcoming.length
    ? renderApptGroupsHtml(upcomingGroups)
    : (searchActive ? "" : "<p>No upcoming appointments.</p>");
  if (pastContainer) {
    pastHeading.classList.remove("hidden");
    pastContainer.innerHTML = past.length
      ? renderApptGroupsHtml(pastGroups)
      : (searchActive ? "" : "<p>No past appointments.</p>");
  }
  if (searchActive && allEmpty) {
    container.innerHTML = `<p>No appointments match "${escapeHtml(APPOINTMENTS_SEARCH)}".</p>`;
  }

  const both = [todayContainer, container, pastContainer].filter(Boolean);
  for (const c of both) {
    // Same blob-fetch as everywhere else an admin-id-photo placeholder
    // appears -- a raw Dropbox share link can't go straight into <img src>.
    c.querySelectorAll(".admin-id-photo").forEach((img) => loadAdminIdPhoto(img, img.dataset.dropboxLink));
    c.querySelectorAll(".appt-card-clickable").forEach((el) => {
      el.addEventListener("click", () => goToBuyerFromAppointment(el.dataset.phone));
      el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); goToBuyerFromAppointment(el.dataset.phone); } });
    });
    // Address -> that property's own page, added 2026-09-13 per Aaron's
    // direct request. stopPropagation keeps this from ALSO bubbling up to
    // the card's own click handler above (which would otherwise navigate
    // to the buyer's page right after/instead).
    c.querySelectorAll(".appt-card-address-link").forEach((el) => {
      el.addEventListener("click", (e) => { e.stopPropagation(); showDetail(el.dataset.listingId); });
      el.addEventListener("keydown", (e) => {
        if (e.key === "Enter" || e.key === " ") { e.preventDefault(); e.stopPropagation(); showDetail(el.dataset.listingId); }
      });
    });
    // Buyer-group ID photo/warning icon -> buyer page, added 2026-09-14
    // per Aaron's direct follow-up ("link it to the buyer page") -- same
    // click-through goToBuyerFromAppointment every other click-through on
    // this page already uses.
    c.querySelectorAll(".appt-buyer-group-id-clickable").forEach((el) => {
      el.addEventListener("click", () => goToBuyerFromAppointment(el.dataset.phone));
      el.addEventListener("keydown", (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); goToBuyerFromAppointment(el.dataset.phone); } });
    });
  }
}

// Card-options menu popup is shared across two different pages (the
// Appointments tab's own cards, and the Buyer detail page's Favorited &
// Scheduled/Past lists, both added/moved here 2026-09-14) -- this picks
// the right refresh+re-render for whichever one is ACTUALLY visible right
// now, so an action taken from the buyer page doesn't leave that page
// showing stale data while refreshing a hidden Appointments tab instead
// (or vice versa). Buyer detail view visibility is the deciding check
// since it's the more specific/nested context.
async function refreshAfterApptAction() {
  closeApptRowMenu();
  const buyersDetailView = document.getElementById("buyers-detail-view");
  if (CURRENT_BUYER_DETAIL_PHONE && buyersDetailView && !buyersDetailView.classList.contains("hidden")) {
    await loadBuyers();
    const buyer = findBuyer(CURRENT_BUYER_DETAIL_PHONE);
    if (buyer) renderBuyerDetail(buyer);
  } else {
    await refreshAppointmentsAndRerender();
  }
}

// Shared by both the old inline checkbox (retired 2026-09-14, see the
// card-menu comment below) and the new "Mark as shown" menu item --
// pulled into its own function so the popup menu can call it directly
// without needing a live checkbox element to read dataset attrs off of.
// onDone left to the caller (added 2026-09-14, alongside
// refreshAfterApptAction above) rather than hardcoded here, since this is
// now called from two different page contexts that need different
// refreshes.
async function markApptShownAndCompleted({ row, slot, address, date, phone }, onDone) {
  // Real bug fix, 2026-09-14 -- Aaron reported clicking this not advancing
  // Stage even though the appointment status write itself succeeded. Root
  // cause: markShown and updateAppointment used to fire CONCURRENTLY, each
  // with its own onDone -- both eventually touch BUYERS_CACHE (markShown
  // via its own loadBuyers(), updateAppointment's Completed branch via
  // findBuyer()+setBuyerStage()), with no ordering guarantee between them.
  // Fixed by running both writes sequentially (awaited, no onDone of their
  // own) and refreshing exactly once at the end, after both have
  // genuinely finished.
  await markShown(row, address, "add", phone, () => {});
  // Also sets this SPECIFIC appointment's own status to Completed (not
  // just the general Shown Properties ledger) -- added 2026-09-15, so it
  // reads consistently with the Reschedule/Cancel/Outcome controls.
  if (slot) await updateAppointment(phone, slot, address, date, "Completed", () => {});
  if (onDone) await onDone();
}

// Real bug fix, 2026-09-14 -- Aaron reported that checking "Mark as shown"
// or picking an Outcome did nothing visible on the page. Root cause: every
// appointment-write path's own onDone was just renderAppointmentsOverview
// itself -- a pure re-render of whatever's ALREADY in
// ADMIN_ALL_APPOINTMENTS_BY_ADDRESS, which the write never touches (that's
// only ever refreshed by refreshAdminActivity(), a separate fetch). So the
// write genuinely succeeded server-side, but the card kept showing
// whatever it showed before the click, because nothing ever asked the
// server for the new state. (This is very likely also the real explanation
// for a to-be-confirmed report of a card showing "NaNd ago"/no date after
// some sequence of edits -- a stale, no-longer-accurate copy of an
// appointment object being re-rendered indefinitely, not a genuine data
// problem; the Sheet's own row was verified clean.) Fixed by making every
// appointment-write onDone actually refetch first.
async function refreshAppointmentsAndRerender() {
  await refreshAdminActivity();
  renderAppointmentsOverview();
}

// Jumps from an appointment card straight to that buyer's own page --
// added 2026-09-12 per Aaron's direct request. Switches to the Buyers tab
// first (loading the list if it hasn't been already) so
// showBuyerDetail/findBuyer have BUYERS_CACHE to look the phone up in.
async function goToBuyerFromAppointment(phone) {
  activateTab("buyers");
  if (!BUYERS_CACHE) await loadBuyers();
  const buyer = findBuyer(phone);
  if (!buyer) { alert("Couldn't find this buyer's own card (they may not have a matching Quo contact or BUYERS-tab lead)."); return; }
  showBuyerDetail(phone);
}

// The reverse trip -- from a Scheduled Showing on the Buyer page straight
// to that showing's own card on the Appointments tab, added 2026-09-16
// per Aaron's direct request. activateTab("appointments") returns the
// fetch+render promise for that tab (see its own comment above); this
// chains the scroll onto THAT same render rather than firing a second,
// redundant fetch of its own.
function goToAppointmentFromBuyer(a) {
  const pending = activateTab("appointments");
  (pending || Promise.resolve()).then(() => scrollToApptCard(a));
}

function scrollToApptCard(a) {
  // phone+address+date together -- address+date alone could theoretically
  // collide if two different buyers booked showings at the same property
  // on the same date.
  const card = document.querySelector(
    `.appt-card[data-phone="${cssEscapeAttrValue(a.phone || "")}"][data-address="${cssEscapeAttrValue(a.address)}"][data-date="${cssEscapeAttrValue(a.date)}"]`
  );
  if (!card) return;
  card.scrollIntoView({ block: "center" });
  // Brief highlight flash so it's obvious which card this landed on,
  // same idea as the buyer-list's own scroll-back (backToBuyersList)
  // but with a visible pulse since this crosses tabs, not just a scroll
  // position within the same list.
  card.classList.add("appt-card-highlight-flash");
  setTimeout(() => card.classList.remove("appt-card-highlight-flash"), 1600);
}

// ---------- Text Templates tab, added 2026-09-14 ----------
// Per Aaron's direct request: view/edit the wording of the automated text
// messages appointment-notifier-worker.js sends, with merge fields, no
// code deploy needed. Backed by the "Text Templates" Sheet tab (same
// Filling Sheet) via /admin/text-templates (GET) and /admin/set-text-
// template (POST) -- see admin/worker.js's own comment on that tab for
// the full picture. That Worker reads the same Sheet fresh every run, so
// a save here is live the next time it ticks (every 5 minutes at most).
async function loadTextTemplates() {
  const list = document.getElementById("templates-list");
  const statusEl = document.getElementById("templates-status");
  if (!list) return;
  list.innerHTML = "<p>Loading…</p>";
  statusEl.textContent = "";
  const token = getStoredAdminToken();
  try {
    const res = await fetch(`${ADMIN_API_URL}/admin/text-templates`, { headers: { Authorization: `Bearer ${token}` } });
    const data = await res.json();
    if (!res.ok || data.error) { list.innerHTML = `<p>Couldn't load: ${(data && data.error) || res.status}</p>`; return; }
    renderTextTemplates(data.templates || []);
  } catch (err) {
    list.innerHTML = `<p>Couldn't load: ${err}</p>`;
  }
}

const AUTO_MODE_HELP = {
  Auto: "Texts the buyer automatically.",
  Approve: "Comes to you on Telegram to approve; you send it by hand.",
  Off: "Nothing is sent, and nothing comes to you.",
};
function renderTextTemplates(templates) {
  const list = document.getElementById("templates-list");
  if (templates.length === 0) { list.innerHTML = "<p>No templates found.</p>"; return; }
  list.innerHTML = templates.map((t) => `
    <div class="template-card" data-key="${escapeAttr(t.key)}">
      ${t.key.startsWith("snippet_")
        ? `<label class="template-name-row">Snippet name <input type="text" class="template-name-input" maxlength="40" value="${escapeAttr(snippetLabelFromSheet(t.label))}"></label>`
        : `<h3 class="template-label">${escapeHtml(t.label || t.key)}</h3>`}
      ${t.autoSend
        ? `<div class="template-auto-row" role="radiogroup" aria-label="When this text is due">
            ${["Auto", "Approve", "Off"].map((m) => `<label class="template-auto-opt"><input type="radio" name="auto-${escapeAttr(t.key)}" class="template-auto-radio" data-key="${escapeAttr(t.key)}" value="${m}"${t.autoSend === m ? " checked" : ""}> ${m}</label>`).join("")}
            <span class="template-auto-status"></span>
            <div class="template-auto-help">${escapeHtml(AUTO_MODE_HELP[t.autoSend] || "")}</div>
          </div>`
        : `<div class="template-auto-row template-auto-none">Not sent automatically</div>`}
      <textarea class="template-textarea" rows="5">${escapeHtml(t.text)}</textarea>
      ${t.mergeFields ? `<div class="template-merge-fields">Merge fields: <code>${escapeHtml(t.mergeFields)}</code></div>` : ""}
      <div class="template-save-row">
        <button type="button" class="btn-primary template-save-btn" data-key="${escapeAttr(t.key)}">Save</button>
        <span class="template-save-status"></span>
      </div>
      ${t.lastUpdated ? `<div class="template-last-updated">Last updated: ${escapeHtml(formatDateTimeWithYearAndSince(t.lastUpdated))}</div>` : ""}
    </div>
  `).join("");
  // Auto / Approve / Off for each automatic text (2026-11-20, Aaron: "Can we do
  // threeway toggles to set auto/off/check?"). Saves on tap; on failure the
  // choice goes back to what's really saved.
  list.querySelectorAll(".template-auto-row[role=radiogroup]").forEach((group) => {
    let saved = (group.querySelector(".template-auto-radio:checked") || {}).value;
    const status = group.querySelector(".template-auto-status"), help = group.querySelector(".template-auto-help");
    group.querySelectorAll(".template-auto-radio").forEach((radio) => {
      radio.addEventListener("change", async () => {
        const want = radio.value;
        const putBack = () => { const r = group.querySelector(`.template-auto-radio[value="${saved}"]`); if (r) r.checked = true; };
        if (want === "Auto" && !confirm("Set this text to Auto? Buyers will start getting it with no review from you.")) { putBack(); return; }
        group.querySelectorAll("input").forEach((i) => { i.disabled = true; });
        status.textContent = "Saving…";
        try {
          const res = await fetch(`${ADMIN_API_URL}/admin/set-text-template`, {
            method: "POST",
            headers: { Authorization: `Bearer ${getStoredAdminToken()}`, "Content-Type": "application/json" },
            body: JSON.stringify({ key: radio.dataset.key, autoSend: want }),
          });
          const data = await res.json();
          if (!res.ok || !data.ok || data.autoSend !== want) throw new Error((data && (data.error || data.detail)) || res.status);
          saved = want;
          help.textContent = AUTO_MODE_HELP[want];
          status.textContent = "Saved.";
          setTimeout(() => { if (status.isConnected) status.textContent = ""; }, 2500);
        } catch (err) {
          putBack();
          status.textContent = `Couldn't save: ${err.message || err}`;
        } finally {
          group.querySelectorAll("input").forEach((i) => { i.disabled = false; });
        }
      });
    });
  });
  list.querySelectorAll(".template-save-btn").forEach((btn) => {
    btn.addEventListener("click", () => {
      const card = btn.closest(".template-card");
      const textarea = card.querySelector(".template-textarea");
      const nameInput = card.querySelector(".template-name-input");
      saveTextTemplate(btn.dataset.key, textarea.value, card.querySelector(".template-save-status"), nameInput ? nameInput.value.trim() : undefined);
    });
  });
}

async function saveTextTemplate(key, text, statusEl, name) {
  statusEl.textContent = "Saving…";
  const token = getStoredAdminToken();
  try {
    const res = await fetch(`${ADMIN_API_URL}/admin/set-text-template`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify(name === undefined ? { key, text } : { key, text, label: `Snippet: ${name}` }),
    });
    const data = await res.json();
    if (!res.ok || !data.ok) { statusEl.textContent = `Couldn't save: ${(data && data.error) || res.status}`; return; }
    // An older worker ignores the name; say so instead of a false "Saved."
    if (name !== undefined && !data.labelSaved) { statusEl.textContent = "Wording saved, but the name didn't save."; return; }
    statusEl.textContent = "Saved.";
    setTimeout(() => { if (statusEl.isConnected) statusEl.textContent = ""; }, 2500);
  } catch (err) {
    statusEl.textContent = `Couldn't save: ${err}`;
  }
}
