#!/usr/bin/env python3
import json
import re
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
MAIN_JS = ROOT / "htdocs" / "luci-static" / "resources" / "view" / "statedata" / "main.js"
MENU = ROOT / "root" / "usr" / "share" / "luci" / "menu.d" / "luci-app-statedata.json"
PO = ROOT / "i18n" / "zh_Hans.po"

ENTRY_RE = re.compile(r'^msgid "(.*)"\nmsgstr "(.*)"$', re.M)
SPACE_RE = re.compile(r"[ \t\n]+")


def luci_key(value):
    return SPACE_RE.sub(" ", value).strip()


def main():
    raw = PO.read_bytes()
    if raw.startswith(b"\xef\xbb\xbf"):
        raise SystemExit(f"{PO}: UTF-8 BOM is not allowed")
    text = raw.decode("utf-8").replace("\r\n", "\n").replace("\r", "\n")
    if 'Language: zh_Hans\\n' not in text:
        raise SystemExit("zh_Hans catalog is missing Language: zh_Hans header")

    entries = ENTRY_RE.findall(text)
    msgids = [msgid for msgid, _ in entries if msgid]
    duplicates = sorted({msgid for msgid in msgids if msgids.count(msgid) > 1})
    if duplicates:
        raise SystemExit(f"{PO}: duplicate msgids: {duplicates}")

    unmatchable = sorted(msgid for msgid in msgids if msgid != luci_key(msgid))
    if unmatchable:
        raise SystemExit(
            f"{PO}: msgids contain whitespace that LuCI removes before lookup: {unmatchable}"
        )

    untranslated = sorted(msgid for msgid, msgstr in entries if msgid and not msgstr)
    if untranslated:
        raise SystemExit(f"zh_Hans catalog has untranslated entries: {untranslated}")

    source = MAIN_JS.read_text(encoding="utf-8")
    if re.search(r"[\u4e00-\u9fff]", source):
        raise SystemExit("main.js contains Chinese source strings; source must be English")

    for path in [ROOT / "Makefile"] + sorted((ROOT / "root").rglob("*")):
        if not path.is_file():
            continue
        try:
            text = path.read_text(encoding="utf-8")
        except UnicodeDecodeError as exc:
            raise SystemExit(f"{path}: source file is not valid UTF-8: {exc}")
        if re.search(r"[\u4e00-\u9fff]", text):
            raise SystemExit(
                f"{path}: default/source files must use English source strings; "
                "put Chinese only in i18n/zh_Hans.po"
            )

    used = [luci_key(s) for s in re.findall(r"_\('([^'\\]*)'\)", source)]
    menu_title = json.loads(MENU.read_text(encoding="utf-8"))["admin/status/statedata"]["title"]
    if not menu_title.strip():
        raise SystemExit("menu title must not be empty")
    if re.search(r"[\u4e00-\u9fff]", menu_title):
        raise SystemExit("menu title must use an English source string")
    source_strings = used + [luci_key(menu_title)]
    used_set = set(source_strings)
    catalog = dict(entries)
    missing = sorted(used_set - set(catalog))
    if missing:
        raise SystemExit(f"UI strings missing from zh_Hans catalog: {missing}")

    unused = sorted(msgid for msgid in catalog if msgid and msgid not in used_set)
    if unused:
        raise SystemExit(f"zh_Hans catalog has unused msgids: {unused}")

    print(f"po checks passed: {len(msgids)} translated msgids, {len(used)} UI occurrences, 1 menu title")


if __name__ == "__main__":
    main()
