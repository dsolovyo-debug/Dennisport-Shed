// 26 Edwards Rd Shed - Family Review Portal configuration
// WEBHOOK_URL: the Google Apps Script web app (apps-script/Code.gs) bound to the
// "26 Edwards Rd Shed - Family Review Log" Google Sheet. Empty = notes stay on each device.
window.SHED_REVIEW_CONFIG = {
  PROJECT_TITLE: "26 Edwards Rd Shed — Family Drawing Review",
  PROJECT_SUBTITLE: "14' x 14' shed with dormer and storage loft • Rev B.1 + loft access options",
  BATCH_REV: "Rev B.1",
  WEBHOOK_URL: "https://script.google.com/macros/s/AKfycbyGmRGpdYkkdbrS_tROuCaAhX72i7EqaIEC3u62a-dERl-Ri3ypq-UvJudJWZ-WN1w0/exec",
  LEDGER_SHEET_URL: "https://docs.google.com/spreadsheets/d/1zS4C3xCZT-Yf-qOpc89iYdmHynuVFFET26QzfJkI9bo/edit",
  DEFAULT_REVIEWERS: ["Aunt", "Uncle", "Dmitry"]
};
