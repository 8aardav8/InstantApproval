// Listings refresh for instantapprovalhomes.com.
//
// This script lives in your own Google account, not inside the Filling Sheet,
// so people who can edit the sheet cannot open it or read its token.
// When the Filling Sheet changes, it asks GitHub to rebuild the listings,
// at most once every 30 seconds. It replaces the script inside the sheet.
//
// Setup (once): paste this file as Code.gs, add the Script Property
// GITHUB_PAT (the "Listings refresh" token), then run installTrigger
// and allow access when Google asks.

const FILLING_SHEET_ID = '1qDdTcKg2-myJVZkazVOneAAjMlFlMaGKKXlRK518WMk';
const GH_OWNER = '8aardav8';
const GH_REPO = 'InstantApproval';
const GH_EVENT_TYPE = 'sheet-updated';
const MIN_DISPATCH_INTERVAL_SECONDS = 30;

// Run once from the editor. Removes this project's old triggers, then adds
// one "on change" trigger for the Filling Sheet that runs as you.
function installTrigger() {
  ScriptApp.getProjectTriggers().forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('onSheetChange').forSpreadsheet(FILLING_SHEET_ID).onChange().create();
  console.log('Trigger installed for the Filling Sheet.');
}

function onSheetChange(e) {
  dispatchToGitHub();
}

function dispatchToGitHub() {
  const props = PropertiesService.getScriptProperties();
  const last = Number(props.getProperty('LAST_DISPATCH_TIME') || 0);
  const now = Date.now();
  if (last && (now - last) / 1000 < MIN_DISPATCH_INTERVAL_SECONDS) {
    console.log('Throttled: a dispatch in the last 30 seconds already covers this change.');
    return;
  }
  const pat = props.getProperty('GITHUB_PAT');
  if (!pat) {
    console.error('Missing Script Property GITHUB_PAT; dispatch skipped.');
    return;
  }
  const resp = UrlFetchApp.fetch(`https://api.github.com/repos/${GH_OWNER}/${GH_REPO}/dispatches`, {
    method: 'post',
    contentType: 'application/json',
    headers: { Authorization: `Bearer ${pat}`, Accept: 'application/vnd.github+json' },
    payload: JSON.stringify({ event_type: GH_EVENT_TYPE, client_payload: { timestamp: new Date().toISOString() } }),
    muteHttpExceptions: true,
  });
  const code = resp.getResponseCode();
  if (code >= 200 && code < 300) {
    console.log(`Dispatch succeeded (${code})`);
    props.setProperty('LAST_DISPATCH_TIME', String(now));
  } else {
    console.error(`Dispatch failed (${code}): ${resp.getContentText()}`);
  }
}

// Manual test: run from the editor to send one dispatch now.
function testDispatch() {
  PropertiesService.getScriptProperties().deleteProperty('LAST_DISPATCH_TIME');
  dispatchToGitHub();
}
