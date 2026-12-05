#!/usr/bin/env python3
"""Stamp a build of the review site.

    python3 tools/stamp_build.py 2.2.0     # set the version and stamp the build time
    python3 tools/stamp_build.py           # keep the version, re-stamp the build time

Writes version.json ({"version", "built", "built_iso"}) with the current Eastern time and
points the ?v= cache tags in index.html at the new build, so returning visitors load it.
The About popup (top-left icon) shows the version and build time from version.json and
the deploy time from the server's Last-Modified header. Nobody types dates by hand.
"""
import json
import pathlib
import re
import sys
from datetime import datetime
from zoneinfo import ZoneInfo

ROOT = pathlib.Path(__file__).resolve().parent.parent
VERSION_FILE = ROOT / "version.json"
INDEX = ROOT / "index.html"


def main() -> int:
    current = json.loads(VERSION_FILE.read_text()) if VERSION_FILE.exists() else {}
    version = sys.argv[1].lstrip("v") if len(sys.argv) > 1 else current.get("version", "0.0.0")
    if not re.fullmatch(r"\d+\.\d+\.\d+", version):
        print(f"Version must look like 2.2.0, got {version!r}")
        return 1
    now = datetime.now(ZoneInfo("America/New_York"))
    info = {
        "version": version,
        "built": now.strftime("%Y-%m-%d %H:%M ET"),
        "built_iso": now.isoformat(timespec="seconds"),
    }
    VERSION_FILE.write_text(json.dumps(info, indent=2) + "\n")
    tag = f"{version}-{now.strftime('%Y%m%d%H%M')}"
    html = INDEX.read_text(encoding="utf-8")
    html, n = re.subn(r'((?:styles\.css|config\.js|app\.js)\?v=)[^"\']+', lambda m: m.group(1) + tag, html)
    if n != 3:
        print(f"Expected 3 ?v= tags in index.html, found {n}")
        return 1
    INDEX.write_text(html, encoding="utf-8")
    print(f"Stamped v{version}, built {info['built']}, cache tag {tag}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
