#!/usr/bin/env python3
"""Google Drive -> repo sync for Dennisport-Shed (Claude, 2026-12-05; same pattern as the other hub repos).

Gemini (or Claude) stages a site build in the hub folder "Cape Shed Design / 01 Code" as

    YYYY-MM-DD_Dennisport_Shed_site_vX.Y.Z[_tag].zip

holding any of: index.html, app.js, styles.css, config.js, sheets/**, pdf/**, apps-script/**
(at the zip root, or inside one top folder). The highest version wins (Drive modified time only
breaks ties). It is unpacked only if it is newer than version.json, then tools/stamp_build.py
stamps the version and build time. .github/, tools/, tests/, README.md and version.json are never
taken from a zip, and neither are key files or paths that would escape the repo.

Authenticates read-only with the GDRIVE_SERVICE_ACCOUNT_JSON repository secret.
Writes changed=true|false and script_changed=true|false to $GITHUB_OUTPUT.
"""
from __future__ import annotations

import io
import json
import os
import pathlib
import re
import subprocess
import sys
import zipfile

FOLDER_ID = "1-CrtqW4meTWd_OPzknnAhUdcuzuNgV9Z"  # Cape Shed Design / 01 Code
PATTERN = re.compile(r"^\d{4}-\d{2}-\d{2}_Dennisport_Shed_site_v(\d+\.\d+\.\d+)(_[A-Za-z0-9]+)?\.zip$", re.IGNORECASE)
ALLOWED_FILES = {"index.html", "app.js", "styles.css", "config.js"}
ALLOWED_DIRS = ("sheets/", "pdf/", "apps-script/")
BLOCKED_SUFFIXES = (".pem", ".key", ".p12", ".pfx", ".jks", ".keystore", ".env")


def ver(s: str) -> tuple:
    return tuple(int(x) for x in s.split("."))


def drive():
    from google.oauth2 import service_account
    from googleapiclient.discovery import build

    raw = os.environ.get("GDRIVE_SERVICE_ACCOUNT_JSON", "").strip()
    if not raw:
        raise SystemExit("Missing GDRIVE_SERVICE_ACCOUNT_JSON secret (repo Settings > Secrets and variables > Actions).")
    creds = service_account.Credentials.from_service_account_info(
        json.loads(raw), scopes=["https://www.googleapis.com/auth/drive.readonly"])
    return build("drive", "v3", credentials=creds, cache_discovery=False)


def list_files(svc) -> list[dict]:
    items, token = [], None
    q = f"'{FOLDER_ID}' in parents and trashed = false and mimeType != 'application/vnd.google-apps.folder'"
    while True:
        resp = svc.files().list(q=q, fields="nextPageToken, files(id, name, modifiedTime)",
                                pageSize=100, pageToken=token).execute()
        items += resp.get("files", [])
        token = resp.get("nextPageToken")
        if not token:
            return items


def download(svc, file_id: str) -> bytes:
    from googleapiclient.http import MediaIoBaseDownload

    buf = io.BytesIO()
    dl = MediaIoBaseDownload(buf, svc.files().get_media(fileId=file_id))
    done = False
    while not done:
        _, done = dl.next_chunk()
    return buf.getvalue()


def unpack(data: bytes, root: pathlib.Path) -> list[str]:
    written = []
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        names = [i.filename for i in z.infolist() if not i.is_dir()]
        tops = {n.split("/", 1)[0] for n in names}
        strip = ""
        if len(tops) == 1 and all("/" in n for n in names):  # everything inside one top folder
            strip = next(iter(tops)) + "/"
        for info in z.infolist():
            if info.is_dir():
                continue
            raw_parts = pathlib.PurePosixPath(info.filename).parts
            if info.filename.startswith("/") or ".." in raw_parts or "\\" in info.filename:
                raise SystemExit(f"Unsafe path in zip, refusing the whole drop: {info.filename}")
            name = info.filename[len(strip):] if strip and info.filename.startswith(strip) else info.filename
            parts = pathlib.PurePosixPath(name).parts
            if name.startswith("/") or ".." in parts:
                raise SystemExit(f"Unsafe path in zip, refusing the whole drop: {info.filename}")
            if name.lower().endswith(BLOCKED_SUFFIXES):
                raise SystemExit(f"Key or secrets file in zip, refusing the whole drop: {info.filename}")
            if not (name in ALLOWED_FILES or name.startswith(ALLOWED_DIRS)):
                print(f"  skipping {name} (not part of the site)")
                continue
            target = (root / name).resolve()
            if root not in target.parents:
                raise SystemExit(f"Unsafe destination, refusing: {name}")
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(z.read(info))
            written.append(name)
    return written


def main() -> int:
    root = pathlib.Path(".").resolve()
    live = json.loads((root / "version.json").read_text())["version"]
    svc = drive()
    drops = [f for f in list_files(svc) if PATTERN.match(f["name"])]
    out = {"changed": "false", "script_changed": "false"}
    if not drops:
        print("No site build in Drive 01 Code (expected YYYY-MM-DD_Dennisport_Shed_site_vX.Y.Z.zip).")
    else:
        newest = max(drops, key=lambda f: (ver(PATTERN.match(f["name"]).group(1)), f["modifiedTime"]))
        v = PATTERN.match(newest["name"]).group(1)
        if ver(v) <= ver(live):
            print(f"{newest['name']} is not newer than the live v{live}; nothing to do.")
        else:
            before = (root / "apps-script/Code.gs").read_bytes()
            print(f"Unpacking {newest['name']} (v{v}, live is v{live})")
            written = unpack(download(svc, newest["id"]), root)
            print(f"  wrote {len(written)} files")
            subprocess.run([sys.executable, "tools/stamp_build.py", v], check=True)
            out["changed"] = "true"
            if (root / "apps-script/Code.gs").read_bytes() != before:
                out["script_changed"] = "true"
                print("::warning::apps-script/Code.gs changed. The live web app keeps the old code until "
                      "Dmitry redeploys it (Apps Script: Deploy > Manage deployments > Edit > New version).")
    gh_out = os.environ.get("GITHUB_OUTPUT")
    if gh_out:
        with open(gh_out, "a") as fh:
            for k, val in out.items():
                fh.write(f"{k}={val}\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
