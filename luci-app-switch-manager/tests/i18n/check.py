#!/usr/bin/env python3
"""Static i18n check for Switch Manager.

Verifies that:
  * pot, en and zh_Hans catalogs have the same non-empty msgid set;
  * every zh_Hans msgstr is translated;
  * printf placeholders match between msgid and msgstr;
  * every _('...')/_("...") string in the shipped JS exists in the catalogs;
  * the menu title and ACL description are present.

Run from anywhere: python3 tests/i18n/check.py
Exit code 0 = pass.
"""

import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PO = ROOT / "po"
JS_ROOTS = [
    ROOT / "htdocs/luci-static/resources/view/switch-manager",
    ROOT / "htdocs/luci-static/resources/switch-manager/js",
]

REQUIRED = {
    "Switch Manager",
    "Grant access to Switch Manager status and configuration",
}


def parse_po(path):
    text = path.read_text(encoding="utf-8")
    text = re.sub(r"(?m)^#.*\n", "", text)
    out = {}
    for block in re.split(r"\n\s*\n", text):
        m = re.search(r'(?ms)^msgid\s+((?:"(?:[^"\\]|\\.)*"\s*)+)', block)
        if not m:
            continue
        msgid = "".join(re.findall(r'"((?:[^"\\]|\\.)*)"', m.group(1)))
        m = re.search(r'(?ms)^msgstr\s+((?:"(?:[^"\\]|\\.)*"\s*)+)', block)
        msgstr = "".join(re.findall(r'"((?:[^"\\]|\\.)*)"', m.group(1))) if m else None
        out[msgid] = msgstr
    return out


def extract_source(paths):
    msgids = set()
    # Both quote styles, no interpolation: switch-manager code uses literals.
    for root in paths:
        for path in sorted(root.rglob("*.js")):
            text = path.read_text(encoding="utf-8")
            for m in re.finditer(r"_\(\s*('(?:[^'\\]|\\.)*'|\"(?:[^\"\\]|\\.)*\")", text):
                raw = m.group(1)[1:-1]
                raw = raw.replace("\\'", "'").replace('\\"', '"').replace("\\\\", "\\")
                msgids.add(raw)
    return msgids


def placeholders(text):
    return sorted(re.findall(r"%[sd]", text or ""))


def main():
    errors = []

    catalogs = {
        name: parse_po(PO / name / "switch-manager.po")
        for name in ("en", "zh_Hans")
    }
    catalogs["templates"] = parse_po(PO / "templates" / "switch-manager.pot")

    sets = {name: {k for k in c if k} for name, c in catalogs.items()}
    base = sets["templates"]

    for name, ids in sets.items():
        diff = base ^ ids
        if diff:
            errors.append(f"{name}: msgid set differs: {sorted(diff)}")

    for msgid, msgstr in catalogs["zh_Hans"].items():
        if not msgid:
            continue
        if not msgstr:
            errors.append(f"zh_Hans: empty msgstr for {msgid!r}")
        elif placeholders(msgid) != placeholders(msgstr):
            errors.append(f"zh_Hans: placeholder mismatch for {msgid!r}")

    source = extract_source(JS_ROOTS) | REQUIRED
    missing = sorted(source - sets["templates"])
    if missing:
        errors.append(f"source strings missing from catalog: {missing}")

    if errors:
        for error in errors:
            print(f"FAIL {error}")
        return 1

    print(f"i18n check: OK ({len(base)} msgids, {len(source)} source strings)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
