#!/usr/bin/env python3
"""
Fail-closed check: no Dropbox link or credential may appear in any tracked
file except the listing-photo links the site publishes on purpose.

Added 2026-10-19 (lessons-learned L51). This repo is PUBLIC. On 2026-08-29 a
Claude Code change hard-coded a public share link to the whole Buyer IDs
folder (~113 driver's licenses) into admin/worker.js, and it sat in public
git history for seven weeks. verify_no_sensitive_data.py only ever scanned
the generated listing data under docs/, never code, so nothing caught it.

Runs three places: the publish workflow, the git pre-commit hook (see
scripts/install-hooks.sh), and scripts/deploy-worker.sh.

Allowed: Dropbox links inside docs/data/properties.json -- the listing
photo folders Aaron publishes deliberately, generated from the PROPERTIES
tab. Anywhere else, any Dropbox link fails. Editable links ("rlkey" with
an edit share, or any /scl/ link Dropbox marks editable) can't be told
apart from the URL alone, so the allowlist is by file, not by link.

Usage: python3 scripts/check_no_private_links.py [--staged]
"""
import hashlib
import re
import subprocess
import sys

ALLOWED_LINK_FILES = {"docs/data/properties.json"}
DROPBOX = re.compile(r"dropbox\.com/(scl/f[io]|s|sh)/[A-Za-z0-9]+", re.I)
# Code that would create a public Dropbox link (lessons L51/L53). IDs are
# stored as private file ids and served through the Worker; nothing here may
# mint "anyone with the link" access again.
FORBIDDEN_CODE = re.compile(r"sharing/create_shared_link")
SELF = "scripts/check_no_private_links.py"
# Named patterns, so a report says which kind it is and never shows the value
# (this output lands in a PUBLIC Actions log). Widened 2026-12-19: the old list
# missed today's Anthropic, OpenAI and Google formats, tokens and logins.
SECRETS = {
    "private key": r"-----BEGIN [A-Z ]*PRIVATE KEY-----[A-Za-z0-9+/=\s]{40,}",  # an actual key body, not code that strips the header
    "GitHub token": r"\bgh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}",
    "Anthropic key": r"\bsk-ant-[A-Za-z0-9_-]{20,}",
    "OpenAI-style key": r"\bsk-(?:proj-|svcacct-|or-v1-)?[A-Za-z0-9_]{20,}",
    "Slack token": r"\bxox[abposr]-[A-Za-z0-9-]{20,}",
    "Google client secret": r"GOCSPX-[A-Za-z0-9_-]{20,}",
    "Google API key": r"\bAIza[0-9A-Za-z_-]{35}",
    "Google login file": r"\"private_key_id\"\s*:\s*\"[0-9a-f]{20,}\"",
    "Telegram bot token": r"\b[0-9]{8,10}:AA[A-Za-z0-9_-]{30,}",
    "Dropbox token": r"\bsl\.[A-Za-z0-9_-]{60,}",
    "AWS key": r"\b(?:AKIA|ASIA)[0-9A-Z]{16}\b",
    "signed token (JWT)": r"\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}",
    "Bearer token": r"\bBearer\s+(?=[A-Za-z0-9._~+/=-]*[0-9])[A-Za-z0-9._~+/=-]{24,}",
}
SECRETS = {k: re.compile(v) for k, v in SECRETS.items()}
# Google Maps keys the site shows visitors' browsers on purpose. Listed by
# fingerprint, so any other Google key is still blocked, in any file.
PUBLIC_KEYS = {
    "6bc9cece26f38fab6b2fe1b62019c62417aa1dc3e802f2b0417d89954c5eca38",
}
FAKE = re.compile(r"example|dummy|placeholder|redacted|fake|xxxx|0000000", re.I)


def find_secrets(text):
    """(kind, line number) for each credential in text. Never the value."""
    for kind, rx in SECRETS.items():
        for m in rx.finditer(text):
            v = m.group(0)
            if FAKE.search(v) or hashlib.sha256(v.encode()).hexdigest() in PUBLIC_KEYS:
                continue
            yield kind, text.count("\n", 0, m.start()) + 1


def files_to_check(staged):
    if staged:
        out = subprocess.run(["git", "diff", "--cached", "--name-only", "--diff-filter=ACMR"], capture_output=True, text=True, check=True).stdout
    else:
        out = subprocess.run(["git", "ls-files"], capture_output=True, text=True, check=True).stdout
    return [f for f in out.splitlines() if f]


def read(path, staged):
    if staged:
        res = subprocess.run(["git", "show", f":{path}"], capture_output=True)
        return res.stdout.decode("utf-8", "ignore")
    try:
        with open(path, encoding="utf-8", errors="ignore") as fh:
            return fh.read()
    except (IsADirectoryError, FileNotFoundError):
        return ""


def main():
    staged = "--staged" in sys.argv
    problems = []
    for path in files_to_check(staged):
        text = read(path, staged)
        if path not in ALLOWED_LINK_FILES:
            for m in DROPBOX.finditer(text):
                problems.append(f"{path}: Dropbox link (line {text.count(chr(10), 0, m.start()) + 1})")
        if path != SELF and FORBIDDEN_CODE.search(text):
            problems.append(f"{path}: creates a public Dropbox share link (sharing/create_shared_link)")
        for kind, line in find_secrets(text):
            problems.append(f"{path}:{line}: looks like a credential ({kind})")
    if problems:
        print("BLOCKED: private links or credentials in a PUBLIC repo:")
        for p in problems:
            print("  " + p)
        print("Remove them (keep links/secrets in Worker secrets or the Sheet, never in code).")
        sys.exit(1)
    print("check_no_private_links: clean")


if __name__ == "__main__":
    main()
