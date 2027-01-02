#!/usr/bin/env python3
"""Sync geo provenance in runtime-pins.json with the latest v2ray-rules-dat release.

Only geoip/geosite tag and sha256 are updated; the core trust root and every
other key are preserved verbatim. Each .dat payload is downloaded and hashed
before its published .sha256sum is trusted, so a bad checksum asset cannot
publish a broken pin. Public GitHub API only: no secret or cross-repo write.
"""
from __future__ import annotations

import hashlib
import json
import os
import pathlib
import re
import sys
import urllib.request

REPO = "NetForgeCN/v2ray-rules-dat"
ROOT = pathlib.Path(__file__).resolve().parent.parent
PINS = ROOT / "root" / "usr" / "share" / "oxidns" / "runtime-pins.json"
UA = {"User-Agent": "oxidns-geo-provenance/1.0", "Accept": "application/vnd.github+json"}
MAX = 64 * 1024 * 1024
SUM_MAX = 4096
META_MAX = 1024 * 1024


def fetch(url: str, limit: int = MAX, *, auth: bool = False) -> bytes:
    headers = dict(UA)
    if auth and os.environ.get("GITHUB_TOKEN"):
        headers["Authorization"] = f"Bearer {os.environ['GITHUB_TOKEN']}"
    req = urllib.request.Request(url, headers=headers)
    with urllib.request.urlopen(req, timeout=180) as resp:
        data = resp.read(limit + 1)
    if len(data) > limit:
        raise RuntimeError(f"response too large: {url}")
    return data


def main() -> int:
    rel = json.loads(fetch("https://api.github.com/repos/" + REPO + "/releases/latest", META_MAX, auth=True))
    tag = rel.get("tag_name", "")
    if not re.fullmatch(r"\d{12}", tag):
        raise RuntimeError(f"unexpected release tag: {tag!r}")

    base = f"https://github.com/{REPO}/releases/download/{tag}/"
    hashes: dict[str, str] = {}
    for name in ("geoip.dat", "geosite.dat"):
        text = fetch(base + name + ".sha256sum", SUM_MAX).decode("utf-8").strip()
        match = re.match(r"^([0-9a-f]{64})\s+" + re.escape(name) + r"\s*$", text)
        if not match:
            raise RuntimeError(f"bad checksum file for {name}: {text!r}")
        expected = match.group(1)
        actual = hashlib.sha256(fetch(base + name)).hexdigest()
        if actual != expected:
            raise RuntimeError(f"{name}: release checksum says {expected}, bytes hash to {actual}")
        hashes[name] = actual

    doc = json.loads(PINS.read_text(encoding="utf-8"))
    changed = False
    for key in ("geoip", "geosite"):
        block = doc.get(key)
        if not isinstance(block, dict) or "tag" not in block or "sha256" not in block:
            raise RuntimeError(f"runtime-pins.json: missing {key}.tag / {key}.sha256")
        want_tag, want_sha = tag, hashes[key + ".dat"]
        if block["tag"] != want_tag or block["sha256"] != want_sha:
            block["tag"] = want_tag
            block["sha256"] = want_sha
            changed = True

    if changed:
        tmp = PINS.with_name(PINS.name + ".tmp")
        tmp.write_text(json.dumps(doc, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        os.replace(tmp, PINS)

    out = os.environ.get("GITHUB_OUTPUT")
    if out:
        with open(out, "a", encoding="utf-8") as fh:
            fh.write(f"changed={'true' if changed else 'false'}\ntag={tag}\n")
    print(f"geo provenance: {tag} ({'updated' if changed else 'unchanged'})")
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as exc:
        print(f"sync-geo-provenance: {exc}", file=sys.stderr)
        sys.exit(1)
