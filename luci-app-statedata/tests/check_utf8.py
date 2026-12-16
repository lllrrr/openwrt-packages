#!/usr/bin/env python3
"""Fail if repository text files are not UTF-8 or contain a BOM."""

from pathlib import Path
import sys

ROOT = Path(__file__).resolve().parent.parent
SKIP_DIRS = {".git", "node_modules", "dist", "out", "__pycache__"}
TEXT_SUFFIXES = {
    ".md", ".sh", ".py", ".js", ".json", ".po", ".uc", ".css",
    ".yml", ".yaml", ".txt", ".conf", ".config", ".lua",
}
TEXT_NAMES = {"Makefile", ".gitignore"}


def iter_files():
    for path in ROOT.rglob("*"):
        if not path.is_file():
            continue
        if any(part in SKIP_DIRS for part in path.parts):
            continue
        if path.name in TEXT_NAMES or path.suffix in TEXT_SUFFIXES:
            yield path


def main():
    failures = []
    for path in sorted(iter_files()):
        data = path.read_bytes()
        rel = path.relative_to(ROOT)
        if data.startswith(b"\xef\xbb\xbf"):
            failures.append(f"{rel}: UTF-8 BOM found")
            continue
        try:
            data.decode("utf-8")
        except UnicodeDecodeError as exc:
            failures.append(f"{rel}: not valid UTF-8 ({exc})")

    if failures:
        for item in failures:
            print(f"ERROR: {item}", file=sys.stderr)
        return 1
    print("UTF-8 no-BOM checks passed")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
