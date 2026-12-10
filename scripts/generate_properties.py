#!/usr/bin/env python3
"""
Reads the Filling Sheet's PROPERTIES tab and writes docs/data/properties.json --
the only file this whole pipeline is allowed to produce for public consumption.

Design principles (see the approved plan, /Users/aarondavid/.claude/plans/woolly-sniffing-moon.md):
  - Look up columns by HEADER NAME, never by index. If an expected column goes
    missing/renamed, fail loudly rather than silently mis-map -- this is the
    primary defense against ever accidentally exposing `Lock box ` after the
    Sheet gets reorganized.
  - Available, Pending, Sold, and Off Market are all INCLUDED (status
    filtering happens in the front end, not here) -- only genuinely
    unrecognized values (typos, future statuses no one's approved yet) are
    excluded. Off Market was added 2026-09-17 per Aaron's direct request to
    show it as a front-end filter option; the raw Sheet has two real
    spellings for it ("Off-Market" and "Off- market", confirmed via a live
    snapshot: 31 + 17 rows) which normalize_status() below collapses into
    one canonical "Off Market" so the front end only ever sees one value.
  - Only the confirmed-public columns are ever written to the output. Sensitive
    columns (Lock box, Seller name and link, Row ID, PHOTO Error, We're
    Marketing, TT Our Link) are read only by the separate admin backend, never
    by this script.
  - Geocoding (for the map) happens here, server-side, once per run -- not
    client-side per page-load.

Usage:
  GCP_SA_KEY_JSON=<service-account json>  python3 generate_properties.py
  # or, for local testing:
  GCP_SA_KEY_FILE=~/.config/agent-system/service-account.json python3 generate_properties.py
"""
import json
import os
import re
import sys
import time
import urllib.request
import urllib.parse
from datetime import datetime, timezone

import gspread
from google.oauth2.service_account import Credentials

SHEET_ID = "1qDdTcKg2-myJVZkazVOneAAjMlFlMaGKKXlRK518WMk"
TAB_NAME = "PROPERTIES"  # display only; the tab is opened by gid (TASK-000844)
PROPS_GID = 1440969658

# TASK-000844 (RULE-000155): every PROPERTIES column carries developer
# metadata "iah.prop.<key>". Positions come from those tags, so Aaron can move
# or rename columns. The header row is relabelled with these canonical names
# before anything reads it (here and in verify_no_sensitive_data.py via the
# snapshot), so all the existing header-name checks keep working.
CANONICAL_BY_TAG = {
    "status": "Available?", "livability": "Livability", "photoError": "PHOTO Error", "address": "Address",
    "quickSummary": "Quick Summary", "pics1": "Pics 1", "lockbox": "Lock box ", "onMarketDate": "On Market Date",
    "lastUpdate": "Last Update", "area": "Area", "marketing": "We're Marketing", "notes": "Additional Notes",
    "down": "Down", "monthly": "Monthly", "total": "Total Price", "seller": "Seller name and link",
    "skool": "Skool Link", "ttOurLink": "TT Our Link", "ttBuyerLink": "TT Buyer Link", "zillow": "Zillow Link",
    "years": "Years", "includesTaxes": "Includes Taxes", "includesInsurance": "Includes Insurance",
    "shareLink": "Share Link", "pics2": "Pics 2", "pics3": "Pics 3", "beds": "Beds", "baths": "Baths",
    "sqft": "Sq Ft", "type": "Type", "basement": "Basement", "garage": "Garage", "driveway": "Driveway",
    "rowid": "🔒 Row ID",
}


# Optional tagged columns (2026-11-20): read when present, never required, so a
# missing tag can't block a publish. "Featured" is Aaron's checkbox for the
# Featured Deals strip ("I'd like to build a featured deals section at the top
# of the site so that I can feature my own vacancies").
OPTIONAL_TAGS = {"featured", "banner"}


def optional_tag_positions(matched_metadata):
    out = {}
    for m in matched_metadata:
        d = m.get("developerMetadata", m)
        r = d.get("location", {}).get("dimensionRange", {})
        k = d.get("metadataKey", "")
        if r.get("sheetId") == PROPS_GID and k.startswith("iah.prop.") and k[len("iah.prop."):] in OPTIONAL_TAGS:
            out.setdefault(k[len("iah.prop."):], []).append(r["startIndex"])
    return {k: v[0] for k, v in out.items() if len(v) == 1}


def is_checked(value):
    return str(value).strip().upper() == "TRUE"


# Card Banner (2026-11-21): Aaron's own short message on the card's photo
# ("have a text field for adding a banner message to the properties card face").
BANNER_MAX = 22  # one line on a phone card (Aaron 2026-11-21: "Max 22, one line")


def clean_banner(value):
    text = " ".join(str(value or "").split())[:BANNER_MAX]
    # A checkbox value is never a message: on 2026-11-21 Google copied the
    # Featured checkboxes into the new Card Banner column and every home got
    # "FALSE" (the publish check blocked it; lesson L140).
    return "" if text.upper() in ("TRUE", "FALSE") else text


# "Price reduced [date]" (Aaron 2026-11-21: "Put a 'price reduced' [date] banner
# automatically on cards after price reductions"; "14 days"). Compared with the
# last published file: a drop is the upfront or monthly going down while
# neither goes up. The date carries forward until 14 days pass or the price
# rises again. Dates are Central (YYYY-MM-DD).
PRICE_REDUCED_DAYS = 14


def money(v):
    m = re.search(r"\d+(?:\.\d+)?", str(v or "").replace(",", ""))
    return float(m.group(0)) if m else None


def price_reduced_on(prev, cur_down, cur_monthly, today):
    """prev: last published listing (or None). Returns a YYYY-MM-DD or None."""
    if not prev:
        return None
    od, om, cd, cm = money(prev.get("down")), money(prev.get("monthly")), money(cur_down), money(cur_monthly)
    if None not in (od, om, cd, cm):
        if cd > od or cm > om:
            return None  # went up: the old reduction no longer applies
        if cd < od or cm < om:
            return today
    since = prev.get("priceReducedOn")
    if since:
        try:
            age = (datetime.strptime(today, "%Y-%m-%d") - datetime.strptime(since, "%Y-%m-%d")).days
        except ValueError:
            return None
        return since if 0 <= age < PRICE_REDUCED_DAYS else None
    return None


def canonical_header_row(live_headers, matched_metadata):
    """Header row relabelled from column tags. Fails loudly if a tag is
    missing or found twice (a column was deleted or copied)."""
    positions = {}
    for m in matched_metadata:
        d = m.get("developerMetadata", m)
        r = d.get("location", {}).get("dimensionRange", {})
        k = d.get("metadataKey", "")
        if r.get("sheetId") != PROPS_GID or not k.startswith("iah.prop."):
            continue
        positions.setdefault(k[len("iah.prop."):], []).append(r["startIndex"])
    bad = [k for k in CANONICAL_BY_TAG if len(positions.get(k, [])) != 1]
    if bad:
        raise SystemExit(f"FATAL: PROPERTIES column tag(s) missing or duplicated: {bad}. "
                         "A tagged column was probably deleted or copied. Refusing to publish.")
    width = max(len(live_headers), max(p[0] for p in positions.values()) + 1)
    out = [(live_headers[i] if i < len(live_headers) else "") for i in range(width)]
    canon = set(CANONICAL_BY_TAG.values())
    out = [("" if h in canon else h) for h in out]  # a stale live name can't shadow a tagged one
    for key, (idx,) in positions.items():
        if key in CANONICAL_BY_TAG:
            out[idx] = CANONICAL_BY_TAG[key]
    return out

# Real bug fixed here (2026-09-01): this script and verify_no_sensitive_data.py
# used to each independently re-read the live Sheet. Both run in the same CI
# job, seconds apart -- but the Sheet is actively edited as someone's real job
# (lockbox codes, pricing), so a real edit landing in that gap could make the
# two reads disagree, producing a spurious sensitive-data mismatch that blocks
# an otherwise-clean publish (confirmed happening for real, 3 days running).
# Fix: write the exact raw rows used here to a shared snapshot file: verify
# reads THIS, not a fresh Sheet query, guaranteeing both scripts see identical
# data. Never committed -- not under docs/, and listed in .gitignore.
RAW_SNAPSHOT_PATH_NAME = ".raw_properties_snapshot.json"

# Repo-relative output path (script is expected to run from repo root in CI;
# resolve relative to this file so local runs from any cwd still work).
REPO_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
OUTPUT_PATH = os.path.join(REPO_ROOT, "docs", "data", "properties.json")
RAW_SNAPSHOT_PATH = os.path.join(REPO_ROOT, RAW_SNAPSHOT_PATH_NAME)

# Maps every recognized raw "Available?" cell value (normalized: lowercased,
# spaces/hyphens stripped) to its canonical display status. Anything not in
# this map (typos, future values no one's approved yet) is excluded and
# logged -- see normalize_status().
STATUS_MAP = {
    "available": "Available",
    "pending": "Pending",
    "sold": "Sold",
    "offmarket": "Off Market",  # covers both "Off-Market" and "Off- market"
}


def normalize_status(raw):
    """Canonicalize a raw Available? cell to its display status, or None if
    unrecognized. See STATUS_MAP above for exactly what's recognized."""
    key = raw.strip().lower().replace(" ", "").replace("-", "")
    return STATUS_MAP.get(key)

# Confirmed-public columns (see the approved plan's "Public data" section).
PUBLIC_COLUMNS = [
    "Address", "On Market Date", "Last Update", "Area", "Down", "Monthly",
    "Pics 1", "Beds", "Baths", "Sq Ft", "Available?", "Livability",
]

# Columns that must NEVER be read into the public output at all -- not just
# omitted, actively never touched by this script's field mapping.
SENSITIVE_COLUMNS = [
    "Lock box ", "Seller name and link", "🔒 Row ID",
    "PHOTO Error", "We're Marketing", "TT Our Link",
]

# All 34 real columns, used only to validate the header row hasn't drifted.
EXPECTED_HEADERS = [
    "Available?", "Livability", "PHOTO Error", "Address", "Quick Summary",
    "Pics 1", "Lock box ", "On Market Date", "Last Update", "Area",
    "We're Marketing", "Additional Notes", "Down", "Monthly", "Total Price",
    "Seller name and link", "Skool Link", "TT Our Link", "TT Buyer Link",
    "Zillow Link", "Years", "Includes Taxes", "Includes Insurance",
    "Share Link", "Pics 2", "Pics 3", "Beds", "Baths", "Sq Ft", "Type",
    "Basement", "Garage", "Driveway", "🔒 Row ID",
]


def log(msg):
    print(f"[generate_properties] {msg}", file=sys.stderr)


def get_client():
    key_json = os.environ.get("GCP_SA_KEY_JSON")
    key_file = os.environ.get("GCP_SA_KEY_FILE")
    scopes = ["https://www.googleapis.com/auth/spreadsheets.readonly",
              "https://www.googleapis.com/auth/drive.readonly"]
    if key_json:
        info = json.loads(key_json)
        creds = Credentials.from_service_account_info(info, scopes=scopes)
    elif key_file:
        creds = Credentials.from_service_account_file(
            os.path.expanduser(key_file), scopes=scopes
        )
    else:
        raise SystemExit(
            "FATAL: neither GCP_SA_KEY_JSON nor GCP_SA_KEY_FILE is set. "
            "Refusing to guess at credentials."
        )
    return gspread.authorize(creds), creds


def livability_to_number(raw):
    """Livability is stored as a star string (e.g. '★★☆☆☆'), not a number.

    CORRECTED 2026-08-21: an earlier pass here treated 'all empty stars'
    (☆☆☆☆☆) as meaning "unrated" (rendered as blank parens '()'). That was
    wrong -- confirmed two ways: (1) every single Available row actually has
    a full 5-character star string, never a genuinely blank cell, so there's
    no real "unrated" state in this data at all; (2) a direct screenshot of
    the real live Glide site shows a literal '(0)' for exactly this
    all-empty-stars case, not blank parens. So this just returns the raw
    filled-star count (0-5) always. None is kept only for the genuinely
    blank-cell case (empty string), which doesn't appear to occur in
    practice today but is a reasonable fallback if it ever does."""
    if not raw.strip():
        return None
    return raw.count("★")


def slugify(address):
    """Stable public id from Address -- never the internal Row ID."""
    s = address.strip().lower()
    s = re.sub(r"[^a-z0-9]+", "-", s)
    return s.strip("-") or "listing"


def geocode(address, api_key, cache):
    """Server-side geocode, cached across the run. Returns (lat, lng) or None.
    Never raises -- a geocoding failure should degrade (no map pin) not fail
    the whole pipeline."""
    if address in cache:
        return cache[address]
    if not api_key:
        return None
    try:
        url = (
            "https://maps.googleapis.com/maps/api/geocode/json?"
            + urllib.parse.urlencode({"address": address, "key": api_key})
        )
        with urllib.request.urlopen(url, timeout=10) as resp:
            data = json.loads(resp.read().decode())
        if data.get("status") == "OK" and data.get("results"):
            loc = data["results"][0]["geometry"]["location"]
            result = {"lat": loc["lat"], "lng": loc["lng"]}
            cache[address] = result
            return result
        log(f"WARNING: geocoding non-OK status for {address!r}: {data.get('status')}")
    except Exception as e:
        log(f"WARNING: geocoding failed for {address!r}: {e}")
    cache[address] = None
    return None


def load_previous_output():
    if os.path.exists(OUTPUT_PATH):
        try:
            with open(OUTPUT_PATH) as f:
                return json.load(f)
        except Exception:
            return None
    return None


def load_geocode_cache_from_previous(previous):
    """Reuse lat/lng from the last run for addresses that already have it,
    so we don't re-geocode everything on every single edit."""
    cache = {}
    if not previous:
        return cache
    for listing in previous.get("listings", []):
        if listing.get("lat") is not None and listing.get("lng") is not None:
            cache[listing["address"]] = {"lat": listing["lat"], "lng": listing["lng"]}
    return cache


# Pics 1 is published as the listing's photo link. Only a web link may go
# out: on 2026-10-27 a seller's name was typed into Pics 1 by mistake and
# went live, because nothing checked what kind of value the column held
# (lessons L71). The cell's first link is published on its own (labels like
# "Photo:" or "INTERIOR" are dropped; a bare "photos.app.goo.gl/..." gets
# https:// added). A cell with no link at all is left off the site, and the
# log names only the listing, never the value -- Actions logs on this
# public repo are public too.
_URL_IN_CELL = re.compile(r"https?://[^\s<>\"']+")
_BARE_URL = re.compile(r"^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+/[^\s<>\"']*$", re.I)


def pics_link_or_blank(value, listing_id):
    v = value.strip()
    if not v:
        return ""
    m = _URL_IN_CELL.search(v)
    if m:
        return m.group(0).rstrip(".,;)")
    if _BARE_URL.match(v):
        return "https://" + v
    log(f"WARNING: listing {listing_id!r}: Pics 1 has no web link -- left off the site (fix the Sheet cell).")
    return ""


# Google allows a limited number of Sheet reads per minute, shared with other
# jobs on the same service account. On 2026-12-10 one refusal (429) failed the
# whole run and emailed Aaron. Same waits as watch-scripts/sheets.ts.
RETRY_WAITS = (15, 30, 60)
RETRY_STATUSES = {429, 500, 502, 503}


class TagLookupError(Exception):
    def __init__(self, status):
        super().__init__(f"column tag lookup failed ({status})")
        self.status = status


def is_temporary(e):
    if isinstance(e, TagLookupError):
        return e.status in RETRY_STATUSES
    if isinstance(e, gspread.exceptions.APIError):
        return e.response.status_code in RETRY_STATUSES
    return False


def with_retry(read, sleep=time.sleep):
    """Runs read(); waits and runs ALL of it again on a temporary Google error.
    Anything else (permission, missing tab, bad layout) fails at once."""
    for wait in (*RETRY_WAITS, None):
        try:
            return read()
        except (TagLookupError, gspread.exceptions.APIError) as e:
            if wait is None or not is_temporary(e):
                raise
            log(f"Google Sheets is busy or over its read limit; trying again in {wait}s.")
            sleep(wait)


def read_sheet(client, creds):
    """Values and column tags, read together: a retry repeats both, so a column
    moved during the wait can't pair old values with new positions."""
    sh = client.open_by_key(SHEET_ID)
    ws = sh.get_worksheet_by_id(PROPS_GID)  # by gid, so a renamed tab still works (TASK-000844)
    all_values = ws.get_all_values()
    if not all_values:
        raise SystemExit("FATAL: PROPERTIES tab returned no data at all.")
    from google.auth.transport.requests import AuthorizedSession
    # Column tags via a plain read (developerMetadata:search needs edit
    # permission; this job stays read-only).
    title = ws.title.replace("'", "''")
    meta = AuthorizedSession(creds).get(
        f"https://sheets.googleapis.com/v4/spreadsheets/{SHEET_ID}",
        params={"ranges": f"'{title}'!1:1",
                "fields": "sheets(properties(sheetId),data(columnMetadata(developerMetadata(metadataKey,location))))"},
    )
    if meta.status_code != 200:
        raise TagLookupError(meta.status_code)
    tags = [{"developerMetadata": dm}
            for sheet in meta.json().get("sheets", [])
            for d in sheet.get("data", [])
            for cm in d.get("columnMetadata", [])
            for dm in cm.get("developerMetadata", [])]
    return all_values, tags


def main():
    client, creds = get_client()
    all_values, tags = with_retry(lambda: read_sheet(client, creds))
    all_values[0] = canonical_header_row(all_values[0], tags)
    optional_idx = optional_tag_positions(tags)
    featured_idx = optional_idx.get("featured")
    banner_idx = optional_idx.get("banner")

    # Shared snapshot for verify_no_sensitive_data.py -- see the comment by
    # RAW_SNAPSHOT_PATH_NAME above for why this exists. Written as early as
    # possible, right after the read, so the two scripts' data is identical
    # regardless of anything else that happens later in this function.
    with open(RAW_SNAPSHOT_PATH, "w") as f:
        json.dump(all_values, f)

    headers = all_values[0]
    header_idx = {h: i for i, h in enumerate(headers)}

    # Fail loudly on any header drift -- the single most important guard
    # against silently mis-mapping a column (e.g. Lock box shifting into a
    # public slot after someone reorders the sheet).
    missing = [h for h in EXPECTED_HEADERS if h not in header_idx]
    if missing:
        raise SystemExit(
            f"FATAL: expected column(s) not found in PROPERTIES header row: {missing}. "
            "Refusing to proceed -- the sheet has likely been reorganized. "
            "Update EXPECTED_HEADERS/PUBLIC_COLUMNS/SENSITIVE_COLUMNS only after "
            "manually confirming the new layout."
        )
    for col in PUBLIC_COLUMNS:
        if col not in header_idx:
            raise SystemExit(f"FATAL: public column {col!r} not found in header row.")

    api_key = os.environ.get("GOOGLE_MAPS_API_KEY", "")
    if not api_key:
        log("WARNING: GOOGLE_MAPS_API_KEY not set -- listings will be written without lat/lng (no map pins).")

    previous = load_previous_output()
    geocode_cache = load_geocode_cache_from_previous(previous)

    previous_by_id = {l.get("id"): l for l in (previous or {}).get("listings", [])}
    from zoneinfo import ZoneInfo
    today_central = datetime.now(ZoneInfo("America/Chicago")).strftime("%Y-%m-%d")

    status_idx = header_idx["Available?"]
    seen_ids = set()
    listings = []
    unrecognized_statuses = {}
    dupe_ids = 0

    for row in all_values[1:]:
        # Defensive: rows can be shorter than the header row if trailing
        # cells are empty.
        def cell(col_name):
            i = header_idx[col_name]
            return row[i] if i < len(row) else ""

        raw_status = cell("Available?").strip()
        status = normalize_status(raw_status)
        if status is None:
            if raw_status:
                unrecognized_statuses[raw_status] = unrecognized_statuses.get(raw_status, 0) + 1
            continue

        address = cell("Address").strip()
        if not address:
            continue  # can't build an id or a usable listing without an address

        listing_id = slugify(address)
        if listing_id in seen_ids:
            # Duplicate address -- disambiguate rather than silently overwrite.
            dupe_ids += 1
            listing_id = f"{listing_id}-{dupe_ids}"
        seen_ids.add(listing_id)

        listing = {
            "id": listing_id,
            "address": address,
            "onMarketDate": cell("On Market Date").strip(),
            "lastUpdate": cell("Last Update").strip(),
            "area": cell("Area").strip(),
            "down": cell("Down").strip(),
            "monthly": cell("Monthly").strip(),
            "picsLink": pics_link_or_blank(cell("Pics 1"), listing_id),
            "beds": cell("Beds").strip(),
            "baths": cell("Baths").strip(),
            "sqft": cell("Sq Ft").strip(),
            "status": status,  # canonical, e.g. "Available" or "Off Market" -- see normalize_status()
            "livability": livability_to_number(cell("Livability")),
        }
        if featured_idx is not None and featured_idx < len(row) and is_checked(row[featured_idx]):
            listing["featured"] = True
        if banner_idx is not None and banner_idx < len(row) and clean_banner(row[banner_idx]):
            listing["banner"] = clean_banner(row[banner_idx])
        reduced = price_reduced_on(previous_by_id.get(listing_id), listing["down"], listing["monthly"], today_central)
        if reduced:
            listing["priceReducedOn"] = reduced

        # Geocode every included listing (Available/Pending/Sold/Off Market),
        # not just Available -- fixed 2026-08-22. The map used to hard-code
        # "Available only" so only those needed coordinates; now the map
        # mirrors whatever status filter is active on the page (including
        # Pending/Sold/Off Market), so all of them need real lat/lng or those
        # filters would show zero pins. Caching (see
        # load_geocode_cache_from_previous) means this is a one-time cost for
        # existing rows -- new runs only geocode addresses that weren't
        # already cached.
        coords = geocode(address, api_key, geocode_cache)
        listing["lat"] = coords["lat"] if coords else None
        listing["lng"] = coords["lng"] if coords else None

        listings.append(listing)

    if unrecognized_statuses:
        log(f"WARNING: unrecognized Available? values found (excluded): {unrecognized_statuses}")

    available_count = sum(1 for l in listings if l["status"].strip().lower() == "available")

    # Sanity check against the previous run.
    if previous:
        prev_available = sum(
            1 for l in previous.get("listings", [])
            if l.get("status", "").strip().lower() == "available"
        )
        if prev_available > 0:
            if available_count == 0:
                raise SystemExit(
                    f"FATAL: available-listing count dropped to 0 (was {prev_available}). "
                    "This almost certainly signals a structural Sheet problem, not a real "
                    "inventory swing. Refusing to publish."
                )
            drop_pct = (prev_available - available_count) / prev_available
            if drop_pct > 0.5:
                log(f"WARNING: available-listing count dropped {drop_pct:.0%} "
                    f"({prev_available} -> {available_count}) -- worth a human look.")

    output = {
        "generatedAt": datetime.now(timezone.utc).isoformat(),
        "listings": listings,
    }

    os.makedirs(os.path.dirname(OUTPUT_PATH), exist_ok=True)
    with open(OUTPUT_PATH, "w") as f:
        json.dump(output, f, indent=2)

    log(f"Wrote {len(listings)} listings ({available_count} available) to {OUTPUT_PATH}")


if __name__ == "__main__":
    main()
