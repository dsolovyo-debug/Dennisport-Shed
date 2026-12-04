# 26 Edwards Rd Shed — Family Drawing Review

A one-page website where family can look through the shed drawings, drop numbered marks on them (pin, box or highlight), and type or speak a note, question or change request. Notes go to Dmitry's **26 Edwards Rd Shed - Family Review Log** Google Sheet, and his replies show up under each note on the site.

Live site (GitHub Pages): https://dsolovyo-debug.github.io/Dennisport-Shed/

## What is in here

| Path | What it is |
|---|---|
| `index.html`, `styles.css`, `app.js` | The site. Plain HTML/CSS/JS, no build step. |
| `config.js` | Title, revision label, reviewer names, and the `WEBHOOK_URL` of the Google Apps Script web app. |
| `sheets/` | The 23 drawing sheets as WebP images (3060 × 1980) plus `manifest.json` (IDs, titles, groups). |
| `pdf/` | The two printable PDFs: Rev B.1 drawing set (19 sheets) and the loft access options (4 sheets). |
| `apps-script/Code.gs` | The script that receives notes and writes them into the review log Sheet. |

## How notes are stored

- Each note becomes one row in the `Review Comments` tab of the review log Sheet: sheet ID, markup number and shape, reviewer, tag, note text, status, reply.
- **Reply to a note:** type in column **M (Project Response)** and set column **L (Status)** to `Answered`, `Incorporated` or `Resolved`. The site shows it the next time the page refreshes (it checks every minute and when someone presses Refresh).
- **Removing a note:** the person who wrote it can delete it from the same phone or computer. That only sets Status to `Deleted`; the row stays in the Sheet. Nobody else can delete it from the site.
- Column **O (Device key)** is a scrambled ID of the device that wrote the note. It is what lets only the author delete it. Leave it alone.
- If the connection drops, notes wait on the device ("Sending…") and go out automatically when it's back.
- With no `WEBHOOK_URL` set, the site still works but notes stay on that one device ("Saved on this device only"). Once the URL is set, those notes are sent automatically the next time that person opens the page.

## Setting up the Google Sheet connection (one time, about 3 minutes)

1. Open the **26 Edwards Rd Shed - Family Review Log** Sheet → **Extensions → Apps Script**.
2. Replace everything in the editor with the contents of `apps-script/Code.gs` → **Save**.
3. **Deploy → New deployment → Web app**: Execute as **Me**, Who has access **Anyone** → **Deploy**.
4. Google will warn that it "hasn't verified this app" — that is normal for your own script. **Advanced → Go to … (unsafe) → Allow.** The script is marked `@OnlyCurrentDoc`, so it can only touch this one Sheet.
5. Copy the web app URL (ends in `/exec`) into `WEBHOOK_URL` in `config.js` and push.

**After changing `config.js`, `app.js` or `styles.css`:** bump the `?v=` date in the three tags in `index.html` so returning visitors get the new files (GitHub Pages lets browsers keep old copies for about 10 minutes).

**Changing the script later:** use **Deploy → Manage deployments → Edit (pencil) → Version: New version → Deploy**. That keeps the same URL. A "New deployment" makes a new URL and the site would stop sending until `config.js` is updated.

## Safety notes

- The repo and site are public (GitHub Pages on a free account needs a public repo). The page asks search engines not to index it, but anyone with the link can open it. The drawings show the street address.
- The script accepts notes from anyone who has the link. It caps text length, limits bursts of writes, and stores note text so the Sheet never treats it as a formula.
- No passwords, keys or tokens belong in this repo. The `/exec` URL is not a secret.

## Next revision (Rev C)

Replace the images in `sheets/` (same IDs, update `manifest.json` if the sheet list changes), replace the PDFs, and change `BATCH_REV` in `config.js`. Marks are stored as fractions of the sheet, so old marks will sit in the same spot on the new sheets; resolve or reply to Rev B.1 notes before switching if the layout moved.

## History

- 2026-12-04: First version built by Gemini (layout, markup tools, voice notes, Sheet sync). Reviewed and hardened by Claude: safe display of note text, server-side checks and locking, author-only delete, offline queue, tap-to-pin on phones, welcome/how-to screen, sharper drawings, PDF downloads.
