#!/usr/bin/env python3
"""Run: python3 scripts/test_no_private_links.py. Made-up values, assembled here so this file holds no key-shaped text."""
from check_no_private_links import find_secrets

A = "aB3dE5fG7hJ9kL1mN3pQ5rS7tU9vW1xY3zA5bC7"
BAD = {
    "GitHub token": "gh" + "p_" + A, "Anthropic key": "sk-" + "ant-api03-" + A + "-" + A, "OpenAI-style key": "sk-" + "proj-" + A,
    "Google API key": "AI" + "za" + A[:35], "Google login file": '"private_key' + '_id": "' + "ab12" * 10 + '"',
    "Bearer token": "Bea" + "rer " + A, "signed token (JWT)": "ey" + "J" + A[:20] + ".ey" + "J" + A[:20] + "." + A[:20],
    "Telegram bot token": "123456789" + ":AA" + A, "AWS key": "AK" + "IA" + "Q7" * 8, "Slack token": "xo" + "xb-" + A,
}
GOOD = ["Authorization: Bearer ${token}", "'Bearer ' + env.TOKEN", "task-list-item-checkbox-container", "sk-" + "ant-EXAMPLE-" + A, "risk-assessmentframeworkdocument"]
bad = [k for k, v in BAD.items() if k not in [kind for kind, _ in find_secrets("x\n" + v)]]
noisy = [g for g in GOOD if list(find_secrets(g))]
shown = [k for k, v in BAD.items() if any(v[:12] in str(r) for r in find_secrets(v))]
assert not bad, f"missed: {bad}"
assert not noisy, f"false alarm: {noisy}"
assert not shown, f"value shown: {shown}"
print(f"ok: {len(BAD)} kinds caught, {len(GOOD)} harmless lines pass, no value shown")
