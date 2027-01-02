#!/bin/bash
# Deploy the site's admin Worker (super-frost-1dbb), refusing to ship from a
# stale local copy. Added 2026-10-18 (lessons-learned L50): this repo had
# sat 5 real commits behind GitHub, including the 9/20 gate capture beacon,
# and a plain `wrangler deploy` from it would have silently removed that
# lead-protection code from the live Worker.
#
# Usage: scripts/deploy-worker.sh
set -euo pipefail
# The script's own folder is read before the first cd, so any way of starting the committed script works.
SELF_DIR="$(cd "$(dirname "$0")" && pwd -P)"; SELF_NAME="$(basename "$0")"
cd "$SELF_DIR/.."

# Run only the committed script at its own path (lesson L304): a copy with the L50 stale-copy check cut out once
# deployed to production. A renamed, moved or edited copy refuses here, before anything else runs.
[ "$SELF_NAME" = "deploy-worker.sh" ] && [ "$SELF_DIR" = "$(pwd -P)/scripts" ] \
  || { echo "REFUSING: run scripts/deploy-worker.sh itself, not a copy or another name." >&2; exit 1; }
git ls-files --error-unmatch scripts/deploy-worker.sh >/dev/null 2>&1 && git diff --quiet HEAD -- scripts/deploy-worker.sh \
  || { echo "REFUSING: scripts/deploy-worker.sh is untracked or has uncommitted changes. Deploy with the committed script." >&2; exit 1; }

git fetch -q origin
behind=$(git rev-list --count HEAD..origin/main)
if [ "$behind" -gt 0 ]; then
  # Usually just the hourly "Auto-update listings data" commits. Fast-forward
  # (keeps uncommitted edits); if that can't apply cleanly, stop.
  git pull -q --ff-only origin main || { echo "REFUSING: $behind commit(s) behind origin/main and they don't fast-forward cleanly. Sort that out first." >&2; exit 1; }
fi
[ "$(git rev-list --count HEAD..origin/main)" -eq 0 ] || { echo "REFUSING: still behind origin/main." >&2; exit 1; }
python3 scripts/check_no_private_links.py
node --check admin/worker.js
# Refuse code that uses a name declared nowhere, even in a branch that only runs on a tap (L279; shared check in the OS folder).
UNDEF="$HOME/Desktop/OS/lib/undef-check.mjs"
[ -f "$UNDEF" ] || { echo "REFUSING: undefined-name check not found at $UNDEF" >&2; exit 1; }
# The check's path goes in an env var, not argv[1]: as argv[1] its own command-line mode would run and exit 0 first.
UNDEF="$UNDEF" node -e 'import(process.env.UNDEF).then(({undefInFiles})=>{const b=undefInFiles(process.argv.slice(1));if(!process.argv.slice(1).length||b.length){console.error("REFUSING: names used but never declared:\n"+b.join("\n"));process.exit(1)}console.log("undefined-name check: ok")})' admin/*.js
grep -A1 '^\[observability\]' wrangler-admin.toml | grep -q 'enabled = true' || { echo "REFUSING: wrangler-admin.toml must keep [observability] enabled = true (L152: logs went dark after a deploy)" >&2; exit 1; }
node tests/login-gate-test.mjs >/dev/null 2>&1 || { echo "REFUSING: sign-in gate tests failed. Run: node tests/login-gate-test.mjs" >&2; exit 1; }
node tests/browse-ids-test.mjs >/dev/null 2>&1 || { echo "REFUSING: browse-IDs tests failed. Run: node tests/browse-ids-test.mjs" >&2; exit 1; }
node tests/id-file-choices-test.mjs >/dev/null 2>&1 || { echo "REFUSING: ID choices test failed. Run: node tests/id-file-choices-test.mjs" >&2; exit 1; }
node tests/admin-id-photo-load-test.mjs >/dev/null 2>&1 || { echo "REFUSING: ID thumbnails must share one Dropbox sign-in (2026-12-24: 30 failed at once). Run: node tests/admin-id-photo-load-test.mjs" >&2; exit 1; }
node tests/buyers-atlas-chips-test.mjs >/dev/null 2>&1 || { echo "REFUSING: the Buyers list ⚠️/👀 chips must show and filter (2026-12-29). Run: node tests/buyers-atlas-chips-test.mjs" >&2; exit 1; }
node tests/telegram-alert-test.mjs >/dev/null 2>&1 || { echo "REFUSING: site alerts must go through admin/telegram.js (checked, FILLING group, fallback; 2026-12-30). Run: node tests/telegram-alert-test.mjs" >&2; exit 1; }
node tests/showing-feedback-test.mjs >/dev/null 2>&1 || { echo "REFUSING: the after-showing text or feedback page is broken. Run: node tests/showing-feedback-test.mjs" >&2; exit 1; }
node tests/page-width-test.mjs >/dev/null 2>&1 || { echo "REFUSING: the top bar or install banner is no longer as wide as the page. Run: node tests/page-width-test.mjs" >&2; exit 1; }
node tests/search-clear-test.mjs >/dev/null 2>&1 || { echo "REFUSING: a search box lost its clear (X) button. Run: node tests/search-clear-test.mjs" >&2; exit 1; }
node tests/compose-draft-test.mjs >/dev/null 2>&1 || { echo "REFUSING: a typed buyer text must be kept until the send is confirmed (L355). Run: node tests/compose-draft-test.mjs" >&2; exit 1; }
node tests/carousel-swipe-test.mjs >/dev/null 2>&1 || { echo "REFUSING: the carousel swipe rules broke (pull-to-refresh, tap flash or blur). Run: node tests/carousel-swipe-test.mjs" >&2; exit 1; }
node tests/signin-renew-test.mjs >/dev/null 2>&1 || { echo "REFUSING: a sign-in renewal could redraw what Aaron is typing (L351). Run: node tests/signin-renew-test.mjs" >&2; exit 1; }
node tests/reduced-banner-test.mjs >/dev/null 2>&1 || { echo "REFUSING: the price-drop banner wording changed. Run: node tests/reduced-banner-test.mjs" >&2; exit 1; }
node tests/activity-stamp-test.mjs >/dev/null 2>&1 || { echo "REFUSING: activity-stamp test failed. Run: node tests/activity-stamp-test.mjs" >&2; exit 1; }
node tests/id-filename-test.mjs >/dev/null 2>&1 || { echo "REFUSING: ID filename test failed. Run: node tests/id-filename-test.mjs" >&2; exit 1; }
node tests/snippet-names-test.mjs >/dev/null 2>&1 || { echo "REFUSING: snippet-name test failed. Run: node tests/snippet-names-test.mjs" >&2; exit 1; }
node tests/first-login-test.mjs >/dev/null 2>&1 || { echo "REFUSING: First Login test failed. Run: node tests/first-login-test.mjs" >&2; exit 1; }
node tests/reserve-test.mjs >/dev/null 2>&1 || { echo "REFUSING: Reserve/deposit tests failed. Run: node tests/reserve-test.mjs" >&2; exit 1; }
node tests/layout-test.mjs >/dev/null 2>&1 || { echo "REFUSING: column-tag layout test failed (TASK-000844). Run: node tests/layout-test.mjs" >&2; exit 1; }
node tests/repeat-booking-test.mjs >/dev/null 2>&1 || { echo "REFUSING: repeat-booking test failed. Run: node tests/repeat-booking-test.mjs" >&2; exit 1; }
node tests/trello-shown-test.mjs >/dev/null 2>&1 || { echo "REFUSING: Trello shown write-back test failed. Run: node tests/trello-shown-test.mjs" >&2; exit 1; }
node tests/no-append-logins-test.mjs >/dev/null 2>&1 || { echo "REFUSING: App: Logins append guard failed (L127). Run: node tests/no-append-logins-test.mjs" >&2; exit 1; }
node tests/gate-capture-test.mjs >/dev/null 2>&1 || { echo "REFUSING: gate capture landing check failed (L127). Run: node tests/gate-capture-test.mjs" >&2; exit 1; }
node tests/quo-lookup-cap-test.mjs >/dev/null 2>&1 || { echo "REFUSING: Quo lookup cap test failed (lookups must reach every contact). Run: node tests/quo-lookup-cap-test.mjs" >&2; exit 1; }
node tests/favorites-sheet-first-test.mjs >/dev/null 2>&1 || { echo "REFUSING: favorites test failed (a buyer visit must never wipe a favorite). Run: node tests/favorites-sheet-first-test.mjs" >&2; exit 1; }
node tests/template-autosend-test.mjs >/dev/null 2>&1 || { echo "REFUSING: Templates On/Off switch test failed. Run: node tests/template-autosend-test.mjs" >&2; exit 1; }
node tests/appointment-texts-test.mjs >/dev/null 2>&1 || { echo "REFUSING: showing booked/canceled text test failed. Run: node tests/appointment-texts-test.mjs" >&2; exit 1; }
node tests/featured-test.mjs >/dev/null 2>&1 || { echo "REFUSING: Featured tick box test failed. Run: node tests/featured-test.mjs" >&2; exit 1; }
node tests/admin-search-test.mjs >/dev/null 2>&1 || { echo "REFUSING: admin search test failed. Run: node tests/admin-search-test.mjs" >&2; exit 1; }
node tests/view-as-test.mjs >/dev/null 2>&1 || { echo "REFUSING: See-site-as (view-only) test failed. Run: node tests/view-as-test.mjs" >&2; exit 1; }
node tests/quo-webhook-fast-ack-test.mjs >/dev/null 2>&1 || { echo "REFUSING: Quo webhook must answer at once (Quo disables it after 10s timeouts, 2026-11-26). Run: node tests/quo-webhook-fast-ack-test.mjs" >&2; exit 1; }
node tests/quo-call-adds-buyer-test.mjs >/dev/null 2>&1 || { echo "REFUSING: Filling-line callers (answered or missed) must become buyers (2026-12-16). Run: node tests/quo-call-adds-buyer-test.mjs" >&2; exit 1; }
node tests/followups-test.mjs >/dev/null 2>&1 || { echo "REFUSING: missed calls must reach the follow-ups tab (L94). Run: node tests/followups-test.mjs" >&2; exit 1; }
node tests/followups-sheet-test.mjs >/dev/null 2>&1 || { echo "REFUSING: missed calls must go to the IAH Follow-ups sheet, not the Agent System Database. Run: node tests/followups-sheet-test.mjs" >&2; exit 1; }
node tests/deploy-guard-test.mjs >/dev/null 2>&1 || { echo "REFUSING: the deploy script no longer refuses copies or edited versions of itself. Run: node tests/deploy-guard-test.mjs" >&2; exit 1; }
node tests/filling-status-test.mjs >/dev/null 2>&1 || { echo "REFUSING: Filling Status link test failed (status/address only, never lockbox or contacts). Run: node tests/filling-status-test.mjs" >&2; exit 1; }
node tests/hq-panel-test.mjs >/dev/null 2>&1 || { echo "REFUSING: HQ Inbox appointment panel test failed (only offered choices, texts follow the Templates page). Run: node tests/hq-panel-test.mjs" >&2; exit 1; }
npx wrangler deploy -c wrangler-admin.toml
