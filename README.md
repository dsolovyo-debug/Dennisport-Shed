# 26 Edwards Rd Shed — Family Drawing Review

A one-page website where family can look through the shed drawings, drop numbered marks on them (pin, box or highlight), and type or speak a note, question or change request (English or Russian). Notes go to Dmitry's **26 Edwards Rd Shed - Family Review Log** Google Sheet, and his replies show up under each note on the site.

- Live site (GitHub Pages): https://dsolovyo-debug.github.io/Dennisport-Shed/
- Click the **house icon at the top left** for the version, build date and deploy time.

This repo is part of the AI Collaboration Hub (Claude + Gemini). The project's Google Drive folder is **Cape Shed Design** in the hub: Log, Lessons learned, Work queue, and the `01 Code` drop folder.

## How changes get here

1. **Gemini** (or Claude) saves a new site build in Drive `Cape Shed Design / 01 Code` named
   `YYYY-MM-DD_Dennisport_Shed_site_vX.Y.Z.zip` (an optional `_tag` before `.zip` is fine).
   The version must be higher than the live one (`version.json`, shown in the About popup).
   The zip holds only what changed, from: `index.html`, `app.js`, `styles.css`, `config.js`, `sheets/`, `pdf/`, `apps-script/`.
2. **Actions → Sync from Google Drive** (run by hand, or by Claude's hub run) takes the highest version, unpacks it, and stamps the build (`tools/stamp_build.py`: version, build time, cache tags). `.github/`, `tools/`, `tests/`, `README.md`, `version.json`, key files and unsafe paths are never taken from a zip.
3. Before anything is committed:
   - **Safety guard** (`.github/scripts/shed_guard.py`): files present and parse; every link and sheet image exists; sheet IDs are in the form the review log accepts; `config.js` still points at the Apps Script web app; earlier fixes still present (safe markup types, author-only delete, offline outbox, Russian voice picker, About popup, Code.gs hardening); no version rollback; no keys or secrets.
   - **Behaviour tests** (`tests/`): two devices against a mock of the web app: welcome, pins by tap, boxes, general notes, offline queue and retry, sync between devices, replies from the Sheet, HTML shown as text, author-only delete, server renumbering, About popup, Russian voice notes.
   A failed step stops the job; the live site stays as it was.
4. The commit goes **straight to `main`**, and GitHub Pages publishes it. **Check site** runs the same guard and tests on every push to `main` (for Claude's direct commits).
5. **Claude** reviews what landed, fixes problems as a new higher version (saved to Drive `01 Code` too, so the next sync keeps it), and writes the hub Log and Ledger.

**Claude's direct commits:** after editing the site, run `python3 tools/stamp_build.py X.Y.Z` (higher version), `python3 .github/scripts/shed_guard.py` and the two tests, then commit to `main`.

Rules: no force-pushes, no branch or repo deletion, no secrets and no private personal documents in this repo. The Drive service account lives only in the repo secret `GDRIVE_SERVICE_ACCOUNT_JSON`.

## Layout

| Path | What it is |
|---|---|
| `index.html`, `styles.css`, `app.js` | The site. Plain HTML/CSS/JS, no build step. |
| `config.js` | Title, revision label, reviewer names, and the `WEBHOOK_URL` of the Google Apps Script web app. |
| `version.json` | Version and build time (written by `tools/stamp_build.py`; shown in the About popup). |
| `sheets/` | The 23 drawing sheets as WebP images (3060 × 1980) plus `manifest.json` (IDs, titles, groups). |
| `pdf/` | The two printable PDFs: Rev B.1 drawing set (19 sheets) and the loft access options (4 sheets). |
| `apps-script/Code.gs` | The script that receives notes and writes them into the review log Sheet. |
| `tools/stamp_build.py` | Stamps version, build time and cache tags. |
| `tests/` | Behaviour tests and the mock of the Apps Script web app. |
| `.github/workflows/` | Sync from Google Drive; Check site. |
| `.github/scripts/` | Drive sync script and the safety guard. |

## How notes are stored

- Each note becomes one row in the `Review Comments` tab of the review log Sheet: sheet ID, markup number and shape, reviewer, tag, note text, status, reply.
- **Reply to a note:** type in column **M (Project Response)** and set column **L (Status)** to `Answered`, `Incorporated` or `Resolved`. The site shows it the next time the page refreshes (every minute, or when someone presses Refresh). Reply in the language the note was written in.
- **Removing a note:** the person who wrote it can delete it from the same phone or computer. That only sets Status to `Deleted`; the row stays in the Sheet. Nobody else can delete it from the site.
- Column **O (Device key)** is a scrambled ID of the device that wrote the note. It is what lets only the author delete it. Leave it alone.
- If the connection drops, notes wait on the device ("Sending…") and go out automatically when it's back.

## The Apps Script web app

Deployed 2026-12-04 from the Family Review Log (Extensions → Apps Script), Execute as Dmitry, access Anyone. `config.js` holds its `/exec` URL (not a secret).

**Changing the script:** paste the new `apps-script/Code.gs`, Save, then **Deploy → Manage deployments → Edit (pencil) → Version: New version → Deploy**. That keeps the same URL. A "New deployment" makes a new URL, and the site would stop sending until `config.js` is updated. A Drive drop that changes `Code.gs` only updates this repo; the sync flags it so the script gets redeployed.

## Safety notes

- The repo and site are public (GitHub Pages on a free account needs a public repo). The page asks search engines not to index it, but anyone with the link can open it. The drawings show the street address.
- The script accepts notes from anyone who has the link. It caps text length, limits bursts of writes, and stores note text so the Sheet never treats it as a formula.

## Next revision (Rev C)

Replace the images in `sheets/` (same IDs, update `manifest.json` if the sheet list changes), replace the PDFs, and change `BATCH_REV` in `config.js`, as a new site version. Marks are stored as fractions of the sheet, so old marks sit in the same spot on the new sheets; resolve or reply to Rev B.1 notes before switching if the layout moved.

## History

- 2026-12-04 (v2.0): first version built by Gemini (layout, markup tools, voice notes, Sheet sync). Reviewed and hardened by Claude: safe display of note text, server-side checks and locking, author-only delete, offline queue, tap-to-pin on phones, welcome/how-to screen, sharper drawings, PDF downloads. Connected to the review log the same day.
- 2026-12-05 (v2.1): English / Russian voice-note picker.
- 2026-12-05 (v2.2): About popup (version, build date, deploy time); Sync from Google Drive with safety guard and behaviour tests; Check site on every push.
