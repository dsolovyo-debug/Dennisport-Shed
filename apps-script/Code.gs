/**
 * @OnlyCurrentDoc
 *
 * 26 Edwards Rd Shed - Family Review Log webhook (Google Apps Script, bound to the
 * "26 Edwards Rd Shed - Family Review Log" Google Sheet).
 *
 * v2 (Claude, 2026-12-04) - hardened version of Gemini's v1:
 *  - @OnlyCurrentDoc: the script can only touch this one spreadsheet.
 *  - LockService around writes, so two reviewers saving at once cannot collide.
 *  - Input validation (sheet id, markup type, category, lengths, geometry in 0..1).
 *  - Text that starts with = + - @ is stored as plain text, never as a formula.
 *  - Markup numbers are unique per sheet: the server re-numbers a clash and returns the number.
 *  - Delete only works for the device that created the note (hashed device key in column O),
 *    and only soft-deletes (Status = Deleted). Dmitry can still delete anything in the Sheet.
 *  - Simple flood guard (max 120 writes per 10 minutes).
 *
 * Deploy: Extensions > Apps Script > paste this file > Save > Deploy > New deployment >
 *         Web app, Execute as: Me, Who has access: Anyone > Deploy > copy the /exec URL
 *         into config.js (WEBHOOK_URL).  After editing this file later, use
 *         Deploy > Manage deployments > Edit (pencil) > Version: New version, so the URL stays the same.
 */

const SHEET_NAME = 'Review Comments';
const TIMEZONE = 'America/New_York';
const HEADERS = [
  'Comment ID', 'Timestamp (ET)', 'Batch / Rev', 'Sheet ID', 'Sheet Title', 'Markup #',
  'Markup Type', 'Reviewer', 'Category', 'Comment / Voice Transcript', 'Geometry JSON',
  'Status', 'Project Response (Dmitry / AI)', 'Target Build', 'Device key (hash, do not edit)'
];
const NCOL = HEADERS.length; // 15
const TYPES = ['pin', 'box', 'highlight', 'none'];
const CATEGORIES = ['Question', 'Change Request', 'Looks Good', 'Note'];
const MAX_TEXT = 4000;

function getOrCreateSheet_() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sh = ss.getSheetByName(SHEET_NAME);
  if (!sh) sh = ss.insertSheet(SHEET_NAME);
  if (sh.getLastRow() === 0) {
    sh.appendRow(HEADERS);
    sh.setFrozenRows(1);
  } else if (sh.getRange(1, NCOL).getValue() === '') {
    sh.getRange(1, NCOL).setValue(HEADERS[NCOL - 1]);
  }
  return sh;
}

function jsonOut_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}

function str_(v, max) {
  let s = String(v === null || v === undefined ? '' : v).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '');
  if (s.length > max) s = s.slice(0, max);
  return s;
}

function cell_(s) {
  // Never let user text become a formula in the Sheet.
  return /^[=+\-@]/.test(s) ? "'" + s : s;
}

function num01_(v) {
  const n = Number(v);
  if (!isFinite(n)) return 0;
  return Math.max(0, Math.min(1, Math.round(n * 10000) / 10000));
}

function cleanGeometry_(g, type) {
  if (!g || typeof g !== 'object') return null;
  if (type === 'pin') return { type: 'pin', x: num01_(g.x), y: num01_(g.y) };
  if (type === 'box') return { type: 'box', x: num01_(g.x), y: num01_(g.y), w: num01_(g.w), h: num01_(g.h) };
  if (type === 'highlight' && Array.isArray(g.points)) {
    const pts = g.points.slice(0, 400).map(function (p) { return [num01_(p && p[0]), num01_(p && p[1])]; });
    return pts.length ? { type: 'highlight', points: pts } : null;
  }
  return null;
}

function hash_(s) {
  const b = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, 'shed-review:' + s, Utilities.Charset.UTF_8);
  return b.map(function (x) { return ('0' + (x & 0xff).toString(16)).slice(-2); }).join('').slice(0, 32);
}

function floodGuard_() {
  const cache = CacheService.getScriptCache();
  const n = Number(cache.get('writes') || 0) + 1;
  cache.put('writes', String(n), 600);
  return n <= 120;
}

function readRows_(sh) {
  const last = sh.getLastRow();
  return last >= 2 ? sh.getRange(2, 1, last - 1, NCOL).getValues() : [];
}

/** GET: all non-deleted notes, with Dmitry/AI replies, for the viewer. */
function doGet(e) {
  try {
    const sh = getOrCreateSheet_();
    const rows = readRows_(sh);
    const out = [];
    rows.forEach(function (r) {
      const id = String(r[0] || '').trim();
      const status = String(r[11] || 'New').trim() || 'New';
      if (!id || status.toLowerCase() === 'deleted') return;
      let geom = null;
      try { geom = r[10] ? JSON.parse(String(r[10])) : null; } catch (err) { geom = null; }
      const type = TYPES.indexOf(String(r[6])) >= 0 ? String(r[6]) : 'none';
      let ts = r[1];
      if (ts instanceof Date) ts = Utilities.formatDate(ts, TIMEZONE, 'yyyy-MM-dd HH:mm') + ' ET';
      out.push({
        id: id,
        timestamp: String(ts || ''),
        batchRev: String(r[2] || ''),
        sheetId: String(r[3] || ''),
        sheetTitle: String(r[4] || ''),
        markupNum: r[5] === '' || r[5] === null ? null : Number(r[5]),
        markupType: type,
        reviewer: String(r[7] || 'Family'),
        category: String(r[8] || 'Note'),
        text: String(r[9] || ''),
        geometry: cleanGeometry_(geom, type),
        status: status,
        response: String(r[12] || ''),
        targetBuild: String(r[13] || '')
      });
    });
    return jsonOut_({ ok: true, count: out.length, comments: out });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err) });
  }
}

/** POST (text/plain JSON, so the browser sends no CORS preflight): add or delete a note. */
function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(20000);
  } catch (err) {
    return jsonOut_({ ok: false, error: 'busy, try again' });
  }
  try {
    const raw = (e && e.postData && e.postData.contents) ? e.postData.contents : '{}';
    if (raw.length > 60000) return jsonOut_({ ok: false, error: 'too large' });
    const data = JSON.parse(raw);
    const action = String(data.action || 'add').toLowerCase();
    if (!floodGuard_()) return jsonOut_({ ok: false, error: 'too many notes right now, try again later' });
    const sh = getOrCreateSheet_();
    const rows = readRows_(sh);
    const deviceKey = str_(data.deviceKey, 80);

    if (action === 'delete') {
      const target = str_(data.id, 40).trim();
      if (!target) return jsonOut_({ ok: false, error: 'missing id' });
      for (let i = 0; i < rows.length; i++) {
        if (String(rows[i][0]).trim() === target) {
          if (!deviceKey || String(rows[i][14]) !== hash_(deviceKey)) {
            return jsonOut_({ ok: false, error: 'only the person who wrote a note can delete it' });
          }
          sh.getRange(i + 2, 12).setValue('Deleted');
          return jsonOut_({ ok: true, deleted: target });
        }
      }
      return jsonOut_({ ok: true, deleted: target, note: 'not found' });
    }

    // add
    let id = str_(data.id, 40).replace(/[^A-Za-z0-9-]/g, '');
    if (!id) id = 'CMT-' + Utilities.getUuid().slice(0, 8).toUpperCase();
    for (let i = 0; i < rows.length; i++) {
      if (String(rows[i][0]).trim() === id) {
        // already stored (a retry after a lost response): report what is there
        return jsonOut_({ ok: true, id: id, duplicate: true, markupNum: rows[i][5] === '' ? null : Number(rows[i][5]) });
      }
    }
    const sheetId = str_(data.sheetId, 12).toUpperCase();
    if (!/^[A-Z]{1,2}-\d{3}$/.test(sheetId)) return jsonOut_({ ok: false, error: 'bad sheet id' });
    const type = TYPES.indexOf(String(data.markupType)) >= 0 ? String(data.markupType) : 'none';
    const geometry = type === 'none' ? null : cleanGeometry_(data.geometry, type);
    const category = CATEGORIES.indexOf(String(data.category)) >= 0 ? String(data.category) : 'Note';
    const text = str_(data.text, MAX_TEXT).trim();
    if (!text) return jsonOut_({ ok: false, error: 'empty note' });

    let markupNum = '';
    if (type !== 'none' && geometry) {
      const used = {};
      let max = 0;
      rows.forEach(function (r) {
        if (String(r[3]) === sheetId && String(r[11]).toLowerCase() !== 'deleted' && r[5] !== '') {
          used[Number(r[5])] = true;
          max = Math.max(max, Number(r[5]) || 0);
        }
      });
      const want = Math.floor(Number(data.markupNum));
      markupNum = (want > 0 && !used[want]) ? want : max + 1;
    }

    const ts = Utilities.formatDate(new Date(), TIMEZONE, 'yyyy-MM-dd HH:mm') + ' ET';
    const row = [
      id, ts, cell_(str_(data.batchRev, 30) || 'Rev B.1'), sheetId, cell_(str_(data.sheetTitle, 120)),
      markupNum, type, cell_(str_(data.reviewer, 60).trim() || 'Family'), category, cell_(text),
      geometry ? JSON.stringify(geometry) : '', 'New', '', 'Rev C', deviceKey ? hash_(deviceKey) : ''
    ];
    sh.getRange(sh.getLastRow() + 1, 1, 1, NCOL).setValues([row]);
    return jsonOut_({ ok: true, id: id, timestamp: ts, markupNum: markupNum === '' ? null : markupNum });
  } catch (err) {
    return jsonOut_({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}
