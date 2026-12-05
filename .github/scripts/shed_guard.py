#!/usr/bin/env python3
"""Safety guard for the Dennisport-Shed review site (Claude, 2026-12-05).

Runs before anything is committed by "Sync from Google Drive", and on every push to main.
A failure prints FAIL lines and exits 1, so a bad drop never reaches the live site.

    python3 .github/scripts/shed_guard.py [--previous path/to/old/version.json]

Checks:
  1. Required files are present; app.js and config.js parse (node --check).
  2. Every local file index.html links to exists; every sheet in sheets/manifest.json exists,
     and its ID matches the form the review log accepts (e.g. A-201).
  3. config.js still points at the deployed Apps Script web app (a blank URL would quietly
     keep family notes on their own phones).
  4. Earlier fixes are still in the code (safe markup types, author-only delete, offline
     outbox, Russian voice picker, About popup, pointer-capture guard, Code.gs hardening).
  5. version.json is a proper version, stamped by tools/stamp_build.py, and not lower than
     the version that was live before (no rollback).
  6. No keys, passwords, service-account files or signing keys anywhere in the site.
The behaviour tests (tests/test_site.py, tests/test_voice_lang.py) run as a separate step.
"""
import argparse
import json
import pathlib
import re
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parents[2]
failures = []


def fail(msg):
    failures.append(msg)
    print("FAIL " + msg)


def ok(msg):
    print("ok   " + msg)


def read(rel):
    return (ROOT / rel).read_text(encoding="utf-8")


def ver_tuple(v):
    return tuple(int(x) for x in v.split("."))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--previous", help="version.json of the build that was live before this change")
    args = ap.parse_args()

    # 1. required files + syntax
    required = ["index.html", "app.js", "styles.css", "config.js", "version.json",
                "sheets/manifest.json", "apps-script/Code.gs", "README.md", "tools/stamp_build.py"]
    missing = [f for f in required if not (ROOT / f).is_file()]
    if missing:
        fail("missing files: " + ", ".join(missing))
        return
    for js in ("app.js", "config.js"):
        r = subprocess.run(["node", "--check", str(ROOT / js)], capture_output=True, text=True)
        (ok if r.returncode == 0 else fail)(f"{js} parses" if r.returncode == 0 else f"{js} does not parse: {r.stderr.strip()[:300]}")

    # 2. links and sheets
    html = read("index.html")
    refs = re.findall(r'(?:src|href)="([^"#:?]+)(?:\?[^"]*)?"', html)
    bad = [r for r in refs if not r.startswith(("data:", "//")) and not (ROOT / r).exists()]
    (fail(f"index.html links to missing files: {bad}") if bad else ok(f"{len(refs)} local links in index.html exist"))
    try:
        sheets = json.loads(read("sheets/manifest.json"))
        sheets = sheets["sheets"] if isinstance(sheets, dict) else sheets
        missing = [s.get("file") for s in sheets if not (ROOT / s.get("file", "")).is_file()]
        bad_ids = [s.get("id") for s in sheets if not re.fullmatch(r"[A-Z]{1,2}-\d{3}", str(s.get("id", "")))]
        dupes = sorted({s["id"] for s in sheets if [t["id"] for t in sheets].count(s["id"]) > 1})
        if missing: fail(f"sheet images missing: {missing}")
        if bad_ids: fail(f"sheet IDs the review log would reject (need e.g. A-201): {bad_ids}")
        if dupes: fail(f"duplicate sheet IDs: {dupes}")
        if not (missing or bad_ids or dupes): ok(f"{len(sheets)} sheets, all images present, IDs valid")
    except Exception as e:  # noqa: BLE001
        fail(f"sheets/manifest.json unreadable: {e}")

    # 3. connection to the review log
    cfg = read("config.js")
    m = re.search(r'WEBHOOK_URL:\s*"([^"]*)"', cfg)
    if not m or not re.fullmatch(r"https://script\.google\.com/macros/s/[A-Za-z0-9_-]{20,}/exec", m.group(1)):
        fail("config.js WEBHOOK_URL is not the Apps Script /exec URL; family notes would stay on their devices")
    else:
        ok("config.js points at the Apps Script web app")

    # 4. earlier fixes still present
    app = read("app.js")
    gs = read("apps-script/Code.gs")
    markers = [
        (app, "safeType(", "app.js: markup type whitelisted before it reaches HTML"),
        (app, "state.mine.has(", "app.js: Delete only on the author's own notes"),
        (app, "STORAGE_OUTBOX_KEY", "app.js: unsent notes kept in an outbox"),
        (app, "STORAGE_SPEECH_LANG_KEY", "app.js: English / Russian voice picker"),
        (app, "try { vp.setPointerCapture", "app.js: pointer-capture guard"),
        (app, "function openAbout", "app.js: About popup"),
        (app, "function escapeHtml", "app.js: HTML escaping"),
        (html, 'id="btnAbout"', "index.html: top-left icon opens About"),
        (html, 'id="speechLangRow"', "index.html: voice language picker"),
        (html, 'name="robots" content="noindex', "index.html: noindex"),
        (gs, "@OnlyCurrentDoc", "Code.gs: limited to this one Sheet"),
        (gs, "LockService", "Code.gs: write lock"),
        (gs, "function cell_(", "Code.gs: formula-injection guard"),
        (gs, "hash_(", "Code.gs: author-only delete key"),
    ]
    lost = [label for text, needle, label in markers if needle not in text]
    (fail("earlier fixes missing: " + "; ".join(lost)) if lost else ok(f"{len(markers)} earlier fixes still present"))
    if re.search(r"class=\"[^\"]*'\s*\+\s*c\.markupType", app):
        fail("app.js puts the raw markup type into a class attribute again (XSS)")

    # 5. version
    try:
        info = json.loads(read("version.json"))
        v = str(info.get("version", ""))
        if not re.fullmatch(r"\d+\.\d+\.\d+", v):
            fail(f"version.json version {v!r} is not like 2.2.0")
        elif not re.fullmatch(r"\d{4}-\d{2}-\d{2} \d{2}:\d{2} ET", str(info.get("built", ""))) or "built_iso" not in info:
            fail("version.json has no build stamp; run tools/stamp_build.py")
        else:
            tag = re.findall(r'app\.js\?v=([^"]+)"', html)
            if not tag or not tag[0].startswith(v + "-"):
                fail(f"index.html ?v= tags {tag} do not match version {v}; run tools/stamp_build.py")
            else:
                ok(f"version {v}, built {info['built']}")
            if args.previous and pathlib.Path(args.previous).is_file():
                prev = json.loads(pathlib.Path(args.previous).read_text()).get("version", "0.0.0")
                if ver_tuple(v) < ver_tuple(prev):
                    fail(f"version rollback: {v} is lower than the live {prev}")
                else:
                    ok(f"no rollback (live was {prev})")
    except Exception as e:  # noqa: BLE001
        fail(f"version.json unreadable: {e}")

    # 6. secrets / keys
    blocked_ext = (".pem", ".key", ".p12", ".pfx", ".jks", ".keystore", ".env")
    patterns = [
        r"-----BEGIN [A-Z ]*PRIVATE KEY-----", r'"private_key"\s*:', r"AKIA[0-9A-Z]{16}",
        r"AIza[0-9A-Za-z_-]{35}", r"gh[pousr]_[A-Za-z0-9]{36}", r"sk-[A-Za-z0-9]{32,}",
        r"xox[baprs]-[A-Za-z0-9-]{10,}",
    ]
    hits = []
    for f in ROOT.rglob("*"):
        if not f.is_file() or ".git" in f.parts or f.suffix.lower() in (".webp", ".png", ".jpg", ".pdf"):
            continue
        rel = f.relative_to(ROOT).as_posix()
        if f.suffix.lower() in blocked_ext:
            hits.append(f"{rel} (key file)")
            continue
        try:
            text = f.read_text(encoding="utf-8", errors="ignore")
        except OSError:
            continue
        for p in patterns:
            if re.search(p, text):
                hits.append(f"{rel} ({p[:20]}...)")
    (fail("possible secrets: " + ", ".join(hits)) if hits else ok("no keys or secrets found"))


if __name__ == "__main__":
    main()
    print(f"\n{'FAILED' if failures else 'PASSED'}: {len(failures)} problem(s)")
    sys.exit(1 if failures else 0)
