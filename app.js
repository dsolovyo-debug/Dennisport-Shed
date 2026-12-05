(function () {
  'use strict';

  const STORAGE_COMMENTS_KEY = 'shed_review_comments_v1';
  const STORAGE_WEBHOOK_KEY = 'shed_review_webhook_v1';
  const STORAGE_REVIEWER_KEY = 'shed_review_reviewer_v1';
  const STORAGE_OUTBOX_KEY = 'shed_review_outbox_v2';
  const STORAGE_MINE_KEY = 'shed_review_mine_v2';
  const STORAGE_DEVICE_KEY = 'shed_review_device_v2';
  const STORAGE_WELCOME_KEY = 'shed_review_welcomed_v2';
  const STORAGE_SPEECH_LANG_KEY = 'shed_review_speech_lang_v1';
  const SPEECH_LANGS = { 'en-US': 'English', 'ru-RU': 'Русский' };
  const TYPES = ['pin', 'box', 'highlight', 'none'];
  const CATEGORIES = ['Question', 'Change Request', 'Looks Good', 'Note'];
  const safeType = (t) => (TYPES.indexOf(t) >= 0 ? t : 'none');

  const cfg = window.SHED_REVIEW_CONFIG || {
    PROJECT_TITLE: '26 Edwards Rd Shed — Family Drawing Review',
    PROJECT_SUBTITLE: "14' x 14' Shed-Dormer Loft Shed • Rev B.1 + Loft Access Options",
    BATCH_REV: 'Rev B.1',
    WEBHOOK_URL: ''
  };

  let state = {
    sheets: [],
    currentIndex: 0,
    mode: 'pan', // 'pan' | 'pin' | 'box' | 'highlight'
    comments: [],
    selectedId: null,
    draftMarkup: null, // { type, num, geometry }
    activeTab: 'sheet', // 'sheet' | 'all'
    reviewer: '',
    outbox: [],          // pending writes: { op: 'add'|'delete', id, item? }
    mine: new Set(),     // ids of notes written on this device (only these can be deleted here)
    deviceKey: '',
    flushing: false,
    tap: null,           // pin-mode tap tracking
    category: 'Question',
    webhookUrl: '',
    // Viewport transform
    scale: 1,
    tx: 0,
    ty: 0,
    imgW: 2000,
    imgH: 1294,
    // Pointer tracking
    pointers: new Map(),
    isPanning: false,
    panStartX: 0,
    panStartY: 0,
    panOrigTx: 0,
    panOrigTy: 0,
    pinchStartDist: 0,
    pinchStartScale: 1,
    pinchMidX: 0,
    pinchMidY: 0,
    // Drawing gesture
    isDrawing: false,
    drawStart: null,
    drawPoints: [],
    // Speech
    recognition: null,
    isRecording: false,
    speechBaseText: ''
  };

  // DOM helpers
  const $ = (id) => document.getElementById(id);

  function safeStorageGet(k, fallback) {
    try { const v = localStorage.getItem(k); return v !== null ? v : fallback; }
    catch (e) { return fallback; }
  }
  function safeStorageSet(k, v) {
    try { localStorage.setItem(k, v); } catch (e) {}
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    el.textContent = msg;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2800);
  }

  function currentSheet() {
    return state.sheets[state.currentIndex] || null;
  }

  function activeWebhookUrl() {
    // config.js wins; the modal override is only for testing before config.js is filled in
    return (cfg.WEBHOOK_URL || state.webhookUrl || '').trim();
  }

  function randomId(n) {
    const a = new Uint8Array(n);
    (window.crypto || window.msCrypto).getRandomValues(a);
    return Array.from(a, (b) => 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'[b % 32]).join('');
  }

  function saveOutbox() {
    safeStorageSet(STORAGE_OUTBOX_KEY, JSON.stringify(state.outbox));
    safeStorageSet(STORAGE_MINE_KEY, JSON.stringify(Array.from(state.mine)));
  }

  function nextMarkupNumber(sheetId) {
    let maxNum = 0;
    for (const c of state.comments) {
      if (c.sheetId === sheetId && typeof c.markupNum === 'number' && c.markupNum > maxNum) {
        maxNum = c.markupNum;
      }
    }
    return maxNum + 1;
  }

  function saveLocalComments() {
    safeStorageSet(STORAGE_COMMENTS_KEY, JSON.stringify(state.comments));
  }

  function rerenderAll() {
    renderSheetList();
    renderMarkups();
    renderComments();
    updateSelectedBar();
  }

  function updateSyncBadge() {
    const pill = $('btnSyncModal');
    const lbl = $('syncLabel');
    const pending = state.outbox.length;
    if (activeWebhookUrl()) {
      pill.classList.toggle('live', !pending);
      lbl.textContent = pending ? ('Sending ' + pending + '...') : 'Notes shared';
      pill.title = pending ? 'Some notes are waiting to reach the review log; they retry automatically.' : 'Your notes go straight to the shared review log.';
    } else {
      pill.classList.remove('live');
      lbl.textContent = 'Saved on this device only';
      pill.title = 'The shared review log is not connected yet.';
    }
  }

  // --- Sheet Loading ---
  async function loadSheets() {
    if (Array.isArray(window.EMBEDDED_SHEETS) && window.EMBEDDED_SHEETS.length) {
      state.sheets = window.EMBEDDED_SHEETS;
    } else {
      const res = await fetch('sheets/manifest.json');
      state.sheets = await res.json();
    }
    $('sheetTotalCount').textContent = String(state.sheets.length);
    renderSheetList();
    selectSheet(0);
  }

  function renderSheetList() {
    const container = $('sheetList');
    container.innerHTML = '';
    const counts = {};
    for (const c of state.comments) {
      counts[c.sheetId] = (counts[c.sheetId] || 0) + 1;
    }
    let lastGroup = '';
    state.sheets.forEach((sh, idx) => {
      if (sh.group !== lastGroup) {
        lastGroup = sh.group;
        const gl = document.createElement('div');
        gl.className = 'sheet-group-label';
        gl.textContent = sh.group;
        container.appendChild(gl);
      }
      const btn = document.createElement('button');
      btn.className = 'sheet-item' + (idx === state.currentIndex ? ' active' : '');
      btn.innerHTML =
        '<div class="sheet-item-left">' +
          '<div class="sheet-code">' + escapeHtml(sh.id) + '</div>' +
          '<div class="sheet-name">' + escapeHtml(sh.title) + '</div>' +
        '</div>' +
        (counts[sh.id] ? '<span class="sheet-count">' + counts[sh.id] + '</span>' : '');
      btn.addEventListener('click', () => {
        selectSheet(idx);
        $('sheetSidebar').classList.remove('open');
      });
      container.appendChild(btn);
    });
  }

  function selectSheet(idx) {
    if (idx < 0 || idx >= state.sheets.length) return;
    state.currentIndex = idx;
    state.selectedId = null;
    state.draftMarkup = null;
    const sh = currentSheet();
    $('currentSheetBadge').textContent = sh.id;
    $('sheetTitleHint').textContent = sh.id + ' — ' + sh.title;
    state.imgW = sh.width || 2000;
    state.imgH = sh.height || 1294;

    const frame = $('sheetFrame');
    frame.style.width = state.imgW + 'px';
    frame.style.height = state.imgH + 'px';
    $('markupSvg').setAttribute('viewBox', '0 0 ' + state.imgW + ' ' + state.imgH);

    const img = $('sheetImg');
    img.onload = () => fitSheetToViewport();
    img.src = sh.file;
    fitSheetToViewport();

    renderSheetList();
    renderMarkups();
    renderComments();
    updateComposerContext();
    updateSelectedBar();
  }

  // --- Pan & Zoom ---
  function applyTransform() {
    $('stageTransform').style.transform =
      'translate3d(' + state.tx + 'px,' + state.ty + 'px,0) scale(' + state.scale + ')';
    $('zoomPct').textContent = Math.round(state.scale * 100) + '%';
  }

  function fitSheetToViewport() {
    const vp = $('stageViewport');
    const rect = vp.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const pad = 28;
    const s = Math.min((rect.width - pad) / state.imgW, (rect.height - pad) / state.imgH);
    state.scale = Math.max(0.1, Math.min(2.5, s));
    state.tx = (rect.width - state.imgW * state.scale) / 2;
    state.ty = (rect.height - state.imgH * state.scale) / 2;
    applyTransform();
  }

  function zoomAt(factor, clientX, clientY) {
    const vp = $('stageViewport');
    const rect = vp.getBoundingClientRect();
    const cx = (clientX !== undefined ? clientX - rect.left : rect.width / 2);
    const cy = (clientY !== undefined ? clientY - rect.top : rect.height / 2);
    const oldScale = state.scale;
    const newScale = Math.max(0.15, Math.min(4.5, oldScale * factor));
    const ratio = newScale / oldScale;
    state.tx = cx - (cx - state.tx) * ratio;
    state.ty = cy - (cy - state.ty) * ratio;
    state.scale = newScale;
    applyTransform();
  }

  function clientToSheetPoint(clientX, clientY) {
    const vp = $('stageViewport');
    const rect = vp.getBoundingClientRect();
    const x = (clientX - rect.left - state.tx) / state.scale;
    const y = (clientY - rect.top - state.ty) / state.scale;
    return {
      x: Math.max(0, Math.min(state.imgW, x)),
      y: Math.max(0, Math.min(state.imgH, y)),
      nx: Math.max(0, Math.min(1, x / state.imgW)),
      ny: Math.max(0, Math.min(1, y / state.imgH))
    };
  }

  // --- Mode Switching ---
  function setMode(mode) {
    state.mode = mode;
    document.querySelectorAll('.tool-btn').forEach((b) => {
      b.classList.toggle('active', b.dataset.mode === mode);
    });
    const vp = $('stageViewport');
    vp.className = 'stage-viewport mode-' + mode;
    const hints = {
      pan: '<strong>Move Mode:</strong> Drag to pan, pinch or scroll to zoom. Tap any numbered markup to inspect or delete.',
      pin: '<strong>Pin Mode:</strong> Tap or click anywhere on the plan to drop a numbered pin.',
      box: '<strong>Draw Box Mode:</strong> Press and drag with your finger or mouse to draw a numbered box around an area.',
      highlight: '<strong>Highlight Mode:</strong> Press and drag across any label or wall to highlight it with a number.'
    };
    $('modeHintText').innerHTML = hints[mode] || hints.pan;
  }

  // --- SVG Markup Rendering ---
  function renderMarkups() {
    const svg = $('markupSvg');
    const sh = currentSheet();
    if (!sh) return;
    const items = state.comments.filter((c) => c.sheetId === sh.id && c.geometry);
    const W = state.imgW;
    const H = state.imgH;
    const badgeR = Math.max(18, Math.round(W * 0.013));
    const strokeW = Math.max(4, Math.round(W * 0.0028));

    let html = '';

    function drawItem(item, isDraft) {
      const g = item.geometry;
      const num = item.markupNum;
      const sel = !isDraft && item.id === state.selectedId;
      const type = safeType(item.markupType || (g && g.type));
      if (!g) return;
      const cls = isDraft ? '' : 'markup-interactive';
      const dataAttr = isDraft ? '' : ' data-id="' + escapeAttr(item.id) + '"';
      const dash = isDraft ? ' stroke-dasharray="10 6"' : '';
      const ring = sel ? '<circle cx="__BX__" cy="__BY__" r="' + (badgeR + 7) + '" fill="none" stroke="#ffffff" stroke-width="5" />' : '';

      let bx = 0, by = 0, shape = '', color = '#ea580c';

      if (type === 'pin') {
        bx = g.x * W;
        by = g.y * H;
        color = '#ea580c';
        shape =
          '<circle cx="' + bx + '" cy="' + by + '" r="' + (badgeR + 4) + '" fill="rgba(234,88,12,0.22)" />' +
          '<circle cx="' + bx + '" cy="' + by + '" r="' + badgeR + '" fill="' + color + '" stroke="#ffffff" stroke-width="3.5" />';
      } else if (type === 'box') {
        const x = g.x * W, y = g.y * H, w = g.w * W, h = g.h * H;
        bx = x;
        by = y;
        color = '#0284c7';
        shape =
          '<rect x="' + x + '" y="' + y + '" width="' + w + '" height="' + h + '" rx="6" fill="rgba(2,132,199,0.14)" stroke="' + color + '" stroke-width="' + strokeW + '"' + dash + ' />' +
          '<circle cx="' + bx + '" cy="' + by + '" r="' + badgeR + '" fill="' + color + '" stroke="#ffffff" stroke-width="3.5" />';
      } else if (type === 'highlight' && Array.isArray(g.points) && g.points.length) {
        const pts = g.points.map((p) => (p[0] * W).toFixed(1) + ',' + (p[1] * H).toFixed(1)).join(' ');
        bx = g.points[0][0] * W;
        by = g.points[0][1] * H;
        color = '#ca8a04';
        shape =
          '<polyline points="' + pts + '" fill="none" stroke="rgba(250,204,21,0.52)" stroke-width="' + Math.round(W * 0.018) + '" stroke-linecap="round" stroke-linejoin="round" />' +
          '<circle cx="' + bx + '" cy="' + by + '" r="' + badgeR + '" fill="' + color + '" stroke="#ffffff" stroke-width="3.5" />';
      }

      const txtColor = type === 'highlight' ? '#0f172a' : '#ffffff';
      if (!shape) return;
      const label =
        '<text x="' + bx + '" y="' + (by + Math.round(badgeR * 0.36)) + '" text-anchor="middle" font-size="' + Math.round(badgeR * 1.05) + '" font-weight="800" fill="' + txtColor + '" font-family="sans-serif">' + (Number(num) || '') + '</text>';

      html += '<g class="' + cls + '"' + dataAttr + '>' +
        ring.replace('__BX__', bx).replace('__BY__', by) +
        shape + label +
        '</g>';
    }

    for (const c of items) drawItem(c, false);
    if (state.draftMarkup) {
      drawItem({
        id: '__draft__',
        markupNum: state.draftMarkup.num,
        markupType: state.draftMarkup.type,
        geometry: state.draftMarkup.geometry
      }, true);
    }

    svg.innerHTML = html;

    svg.querySelectorAll('.markup-interactive').forEach((el) => {
      el.addEventListener('pointerdown', (e) => e.stopPropagation());
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        selectComment(el.getAttribute('data-id'));
      });
    });
  }

  function selectComment(id) {
    state.selectedId = id;
    renderMarkups();
    renderComments();
    updateSelectedBar();
    const card = document.querySelector('.comment-card[data-id="' + CSS.escape(id) + '"]');
    if (card) card.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  }

  function updateSelectedBar() {
    const bar = $('selectedBar');
    const c = state.comments.find((x) => x.id === state.selectedId);
    if (c && c.sheetId === (currentSheet() && currentSheet().id)) {
      const label = c.markupNum ? ('Markup #' + c.markupNum + ' (' + safeType(c.markupType) + ')') : 'Sheet Comment';
      $('selectedBarLabel').textContent = label + ' — ' + c.reviewer;
      $('btnDeleteSelected').style.display = state.mine.has(c.id) ? '' : 'none';
      bar.classList.add('visible');
    } else {
      bar.classList.remove('visible');
    }
  }

  // --- Pointer / Touch Handling on Viewport ---
  function setupPointerEvents() {
    const vp = $('stageViewport');

    vp.addEventListener('wheel', (e) => {
      e.preventDefault();
      const factor = e.deltaY < 0 ? 1.14 : 0.88;
      zoomAt(factor, e.clientX, e.clientY);
    }, { passive: false });

    vp.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.selected-bar')) return;
      try { vp.setPointerCapture(e.pointerId); } catch (err) { /* pointer already gone */ }
      state.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      // Two-finger pinch zoom always works in any mode
      if (state.pointers.size === 2) {
        if (state.isDrawing) {
          state.isDrawing = false;
          state.draftMarkup = null;
          renderMarkups();
          updateComposerContext();
        }
        state.tap = null;
        state.isPanning = false;
        const pts = Array.from(state.pointers.values());
        state.pinchStartDist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
        state.pinchStartScale = state.scale;
        state.pinchMidX = (pts[0].x + pts[1].x) / 2;
        state.pinchMidY = (pts[0].y + pts[1].y) / 2;
        return;
      }

      if (state.mode === 'pan') {
        state.isPanning = true;
        state.panStartX = e.clientX;
        state.panStartY = e.clientY;
        state.panOrigTx = state.tx;
        state.panOrigTy = state.ty;
        return;
      }

      const pt = clientToSheetPoint(e.clientX, e.clientY);
      const sh = currentSheet();
      if (!sh) return;

      if (state.mode === 'pin') {
        // place the pin on release, so a drag pans and a pinch zooms without dropping pins
        state.tap = { x: e.clientX, y: e.clientY, moved: false };
        state.panStartX = e.clientX;
        state.panStartY = e.clientY;
        state.panOrigTx = state.tx;
        state.panOrigTy = state.ty;
        return;
      }

      if (state.mode === 'box' || state.mode === 'highlight') {
        state.isDrawing = true;
        state.drawStart = pt;
        state.drawPoints = [[Number(pt.nx.toFixed(4)), Number(pt.ny.toFixed(4))]];
        const num = nextMarkupNumber(sh.id);
        state.draftMarkup = {
          type: state.mode,
          num: num,
          geometry: state.mode === 'box'
            ? { type: 'box', x: pt.nx, y: pt.ny, w: 0.005, h: 0.005 }
            : { type: 'highlight', points: state.drawPoints }
        };
        renderMarkups();
      }
    });

    vp.addEventListener('pointermove', (e) => {
      if (!state.pointers.has(e.pointerId)) return;
      state.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });

      if (state.pointers.size === 2) {
        const pts = Array.from(state.pointers.values());
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
        const factor = (dist / state.pinchStartDist) * state.pinchStartScale / state.scale;
        zoomAt(factor, (pts[0].x + pts[1].x) / 2, (pts[0].y + pts[1].y) / 2);
        return;
      }

      if (state.tap) {
        if (Math.hypot(e.clientX - state.tap.x, e.clientY - state.tap.y) > 8) state.tap.moved = true;
        if (state.tap.moved) {
          state.tx = state.panOrigTx + (e.clientX - state.panStartX);
          state.ty = state.panOrigTy + (e.clientY - state.panStartY);
          applyTransform();
        }
        return;
      }

      if (state.isPanning) {
        state.tx = state.panOrigTx + (e.clientX - state.panStartX);
        state.ty = state.panOrigTy + (e.clientY - state.panStartY);
        applyTransform();
        return;
      }

      if (state.isDrawing && state.draftMarkup) {
        const pt = clientToSheetPoint(e.clientX, e.clientY);
        if (state.mode === 'box') {
          const x = Math.min(state.drawStart.nx, pt.nx);
          const y = Math.min(state.drawStart.ny, pt.ny);
          const w = Math.abs(pt.nx - state.drawStart.nx);
          const h = Math.abs(pt.ny - state.drawStart.ny);
          state.draftMarkup.geometry = {
            type: 'box',
            x: Number(x.toFixed(4)),
            y: Number(y.toFixed(4)),
            w: Number(Math.max(0.01, w).toFixed(4)),
            h: Number(Math.max(0.01, h).toFixed(4))
          };
        } else if (state.mode === 'highlight') {
          const last = state.drawPoints[state.drawPoints.length - 1];
          if (Math.hypot(pt.nx - last[0], pt.ny - last[1]) > 0.006) {
            state.drawPoints.push([Number(pt.nx.toFixed(4)), Number(pt.ny.toFixed(4))]);
            state.draftMarkup.geometry = { type: 'highlight', points: state.drawPoints };
          }
        }
        renderMarkups();
      }
    });

    function endPointer(e) {
      state.pointers.delete(e.pointerId);
      if (state.isPanning) state.isPanning = false;
      if (state.tap) {
        const t = state.tap;
        state.tap = null;
        const sh = currentSheet();
        if (e.type === 'pointerup' && !t.moved && sh && state.mode === 'pin') {
          const pt = clientToSheetPoint(e.clientX, e.clientY);
          const num = nextMarkupNumber(sh.id);
          state.draftMarkup = {
            type: 'pin',
            num: num,
            geometry: { type: 'pin', x: Number(pt.nx.toFixed(4)), y: Number(pt.ny.toFixed(4)) }
          };
          state.selectedId = null;
          renderMarkups();
          updateComposerContext();
          updateSelectedBar();
          openComposerOnMobile();
          showToast('Pin #' + num + ' placed. Now speak or type your note and press Save.');
        }
        return;
      }
      if (state.isDrawing && state.draftMarkup) {
        state.isDrawing = false;
        const dm = state.draftMarkup;
        // Guard tiny accidental box tap -> turn into clean small box
        if (dm.type === 'box' && dm.geometry.w < 0.02 && dm.geometry.h < 0.02) {
          dm.geometry.w = 0.08;
          dm.geometry.h = 0.06;
        }
        renderMarkups();
        updateComposerContext();
        openComposerOnMobile();
        showToast((dm.type === 'box' ? 'Box #' : 'Highlight #') + dm.num + ' ready. Now speak or type your note and press Save.');
      }
    }

    vp.addEventListener('pointerup', endPointer);
    vp.addEventListener('pointercancel', endPointer);
  }

  function openComposerOnMobile() {
    if (window.innerWidth <= 980) {
      $('commentsPanel').classList.add('open');
    }
    $('commentInput').focus();
  }

  // --- Composer & Comments ---
  function updateComposerContext() {
    const sh = currentSheet();
    if (!sh) return;
    const cancelBtn = $('btnCancelDraft');
    if (state.draftMarkup) {
      const t = state.draftMarkup.type === 'pin' ? 'Pin' : (state.draftMarkup.type === 'box' ? 'Box' : 'Highlight');
      $('composerTarget').textContent = sh.id + ' • ' + t + ' #' + state.draftMarkup.num;
      cancelBtn.style.display = 'inline-flex';
    } else {
      $('composerTarget').textContent = 'General note on ' + sh.id;
      cancelBtn.style.display = 'none';
    }
  }

  function renderComments() {
    const sh = currentSheet();
    const sheetComments = sh ? state.comments.filter((c) => c.sheetId === sh.id) : [];
    $('tabSheetCount').textContent = String(sheetComments.length);
    $('tabAllCount').textContent = String(state.comments.length);
    $('mobileNotesCount').textContent = String(state.comments.length);

    const list = state.activeTab === 'sheet' ? sheetComments : state.comments;
    const container = $('commentsList');

    if (!list.length) {
      container.innerHTML =
        '<div class="empty-state">' +
        (state.activeTab === 'sheet'
          ? 'No notes on <strong>' + (sh ? escapeHtml(sh.id) : '') + '</strong> yet.<br/>Pick <strong>Pin #</strong>, <strong>Draw Box</strong>, or <strong>Highlight</strong> above, or tap <strong>Speak Note</strong>.'
          : 'No review notes logged yet. Add your first voice note or markup!') +
        '</div>';
      return;
    }

    container.innerHTML = '';
    list.slice().reverse().forEach((c) => {
      const card = document.createElement('div');
      card.className = 'comment-card' + (c.id === state.selectedId ? ' selected' : '');
      card.setAttribute('data-id', c.id);
      const typeClass = 'type-' + safeType(c.markupType);
      const numBadge = c.markupNum
        ? '<span class="badge-num ' + typeClass + '">#' + (Number(c.markupNum) || '') + ' ' + escapeHtml(safeType(c.markupType)) + '</span>'
        : '<span class="badge-num type-none">Sheet</span>';
      const sheetTag = state.activeTab === 'all'
        ? '<span class="badge-cat" style="background:#1e3a8a;color:#bfdbfe;">' + escapeHtml(c.sheetId) + '</span>'
        : '';
      const isPending = state.outbox.some((o) => o.op === 'add' && o.id === c.id);
      const statusBadge = isPending
        ? '<span class="badge-status pending">Sending...</span>'
        : (c.status && c.status !== 'New' ? '<span class="badge-status">' + escapeHtml(c.status) + '</span>' : '');
      const canDelete = state.mine.has(c.id);
      const replyHtml = c.response
        ? '<div class="project-reply"><strong>Project Reply (' + escapeHtml(c.targetBuild || 'Rev C') + ')</strong>' + escapeHtml(c.response) + '</div>'
        : '';

      card.innerHTML =
        '<div class="comment-head">' +
          '<div class="comment-badges">' + sheetTag + numBadge + '<span class="badge-cat">' + escapeHtml(c.category) + '</span>' + statusBadge + '</div>' +
          (canDelete ? '<button class="btn btn-danger btn-sm btn-del-card" title="Delete my note" style="padding:2px 7px;font-size:11px;">Delete</button>' : '') +
        '</div>' +
        '<div class="comment-body">' + escapeHtml(c.text) + '</div>' +
        '<div class="comment-meta"><span>' + escapeHtml(c.reviewer) + '</span><span>' + escapeHtml(c.timestamp || 'Just now') + '</span></div>' +
        replyHtml;

      card.addEventListener('click', (e) => {
        if (e.target.closest('.btn-del-card')) return;
        const targetIdx = state.sheets.findIndex((s) => s.id === c.sheetId);
        if (targetIdx !== -1 && targetIdx !== state.currentIndex) {
          selectSheet(targetIdx);
        }
        selectComment(c.id);
      });

      const del = card.querySelector('.btn-del-card');
      if (del) {
        del.addEventListener('click', (e) => {
          e.stopPropagation();
          deleteComment(c.id);
        });
      }

      container.appendChild(card);
    });
  }

  async function saveComment() {
    const sh = currentSheet();
    if (!sh) return;
    const text = $('commentInput').value.trim();
    if (!text) {
      showToast('Please speak or type a note first.');
      $('commentInput').focus();
      return;
    }
    if (!currentReviewer()) {
      openWelcome(true);
      showToast('Pick your name first, then press Save again.');
      return;
    }
    if (state.isRecording && state.recognition) {
      try { state.recognition.stop(); } catch (e) {}
    }
    const reviewer = currentReviewer();
    safeStorageSet(STORAGE_REVIEWER_KEY, reviewer);

    const id = 'CMT-' + randomId(8);
    const nowStr = new Date().toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const newItem = {
      id: id,
      timestamp: nowStr,
      batchRev: cfg.BATCH_REV || 'Rev B.1',
      sheetId: sh.id,
      sheetTitle: sh.title,
      markupNum: state.draftMarkup ? state.draftMarkup.num : null,
      markupType: state.draftMarkup ? state.draftMarkup.type : 'none',
      reviewer: reviewer,
      category: CATEGORIES.indexOf(state.category) >= 0 ? state.category : 'Note',
      text: text,
      geometry: state.draftMarkup ? state.draftMarkup.geometry : null,
      status: 'New',
      response: '',
      targetBuild: 'Rev C'
    };

    state.comments.push(newItem);
    state.mine.add(id);
    state.selectedId = id;
    state.draftMarkup = null;
    $('commentInput').value = '';
    if (activeWebhookUrl()) state.outbox.push({ op: 'add', id: id, item: newItem });
    else newItem.localOnly = true; // sent later if the review log gets connected
    saveLocalComments();
    saveOutbox();
    rerenderAll();
    updateComposerContext();
    updateSyncBadge();
    if (state.mode !== 'pan') setMode('pan');
    if (window.innerWidth <= 980) $('commentsPanel').classList.remove('open');

    if (activeWebhookUrl()) {
      const ok = await flushOutbox();
      showToast(ok ? 'Saved. Dmitry will see it in the review log.' : 'Saved on this device; it will be sent when the connection is back.');
    } else {
      showToast('Saved on this device.');
    }
  }

  async function deleteComment(id) {
    const c = state.comments.find((x) => x.id === id);
    if (!c || !state.mine.has(id)) return;
    const what = c.markupNum ? ('markup #' + c.markupNum + ' and its note') : 'this note';
    if (!window.confirm('Delete ' + what + '?')) return;
    const pendingAdd = state.outbox.findIndex((o) => o.op === 'add' && o.id === id);
    if (pendingAdd >= 0) {
      state.outbox.splice(pendingAdd, 1);       // never reached the log: just drop it
    } else if (activeWebhookUrl()) {
      state.outbox.push({ op: 'delete', id: id });
    }
    state.comments = state.comments.filter((x) => x.id !== id);
    if (state.selectedId === id) state.selectedId = null;
    saveLocalComments();
    saveOutbox();
    rerenderAll();
    updateSyncBadge();
    showToast('Deleted.');
    flushOutbox();
  }

  async function postJson(url, body) {
    const resp = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify(body)
    });
    return resp.json();
  }

  // Sends queued notes/deletes in order. Returns true when the queue is empty.
  async function flushOutbox() {
    const url = activeWebhookUrl();
    if (!url) return false;
    if (state.flushing) return false;
    state.flushing = true;
    try {
      while (state.outbox.length) {
        const job = state.outbox[0];
        let data;
        try {
          data = job.op === 'add'
            ? await postJson(url, Object.assign({ action: 'add', deviceKey: state.deviceKey }, job.item))
            : await postJson(url, { action: 'delete', id: job.id, deviceKey: state.deviceKey });
        } catch (err) {
          return false; // offline or blocked: keep the queue, retry later
        }
        if (data && data.ok) {
          if (job.op === 'add') {
            const c = state.comments.find((x) => x.id === job.id);
            if (c) {
              if (data.timestamp) c.timestamp = data.timestamp;
              if (data.markupNum !== undefined && data.markupNum !== null) c.markupNum = Number(data.markupNum);
            }
          }
        } else if (data && /busy|too many/i.test(String(data.error || ''))) {
          return false; // server asked us to wait
        } else {
          // rejected for good (bad data, not the author): drop it so the queue cannot jam
          console.warn('Review log rejected a change', job, data);
        }
        state.outbox.shift();
        saveOutbox();
        saveLocalComments();
      }
      return true;
    } finally {
      state.flushing = false;
      updateSyncBadge();
      rerenderAll();
    }
  }

  async function syncFromLedger(quiet) {
    const url = activeWebhookUrl();
    if (!url) {
      if (!quiet) showToast('The shared review log is not connected yet; notes stay on this device.');
      return;
    }
    await flushOutbox();
    try {
      const res = await fetch(url + (url.includes('?') ? '&' : '?') + 't=' + Date.now());
      const data = await res.json();
      if (data && data.ok && Array.isArray(data.comments)) {
        const server = data.comments.filter((c) => c && c.id && c.sheetId);
        const ids = new Set(server.map((c) => c.id));
        // keep notes still waiting in the outbox
        const waiting = state.comments.filter((c) => !ids.has(c.id) && state.outbox.some((o) => o.op === 'add' && o.id === c.id));
        const deleting = new Set(state.outbox.filter((o) => o.op === 'delete').map((o) => o.id));
        state.comments = server.filter((c) => !deleting.has(c.id)).concat(waiting);
        if (state.selectedId && !state.comments.some((c) => c.id === state.selectedId)) state.selectedId = null;
        saveLocalComments();
        rerenderAll();
        if (!quiet) showToast('Up to date: ' + state.comments.length + ' notes.');
      }
    } catch (err) {
      if (!quiet) showToast('Could not reach the review log right now.');
    }
  }

  function currentReviewer() {
    const custom = $('customReviewerInput').value.trim();
    return (custom || state.reviewer || '').slice(0, 60);
  }

  function setReviewer(name) {
    state.reviewer = name;
    document.querySelectorAll('#reviewerPills .choice-pill').forEach((p) => {
      p.classList.toggle('active', p.dataset.reviewer === name);
    });
    const known = Array.from(document.querySelectorAll('#reviewerPills .choice-pill')).some((p) => p.dataset.reviewer === name);
    $('customReviewerInput').value = known ? '' : name;
    safeStorageSet(STORAGE_REVIEWER_KEY, name);
  }

  function openWelcome(force) {
    if (!force && safeStorageGet(STORAGE_WELCOME_KEY, '') && currentReviewer()) return;
    const box = $('welcomeNames');
    box.innerHTML = '';
    (cfg.DEFAULT_REVIEWERS || ['Aunt', 'Uncle', 'Dmitry']).forEach((n) => {
      const b = document.createElement('button');
      b.className = 'choice-pill big' + (currentReviewer() === n ? ' active' : '');
      b.textContent = n;
      b.addEventListener('click', () => {
        box.querySelectorAll('.choice-pill').forEach((x) => x.classList.remove('active'));
        b.classList.add('active');
        $('welcomeOther').value = '';
      });
      box.appendChild(b);
    });
    $('welcomeOther').value = '';
    $('welcomeModal').classList.add('open');
  }

  function closeWelcome() {
    const other = $('welcomeOther').value.trim();
    const picked = document.querySelector('#welcomeNames .choice-pill.active');
    const name = other || (picked ? picked.textContent : '');
    if (!name) {
      showToast('Please tap your name (or type it) first.');
      return;
    }
    setReviewer(name.slice(0, 60));
    safeStorageSet(STORAGE_WELCOME_KEY, '1');
    $('welcomeModal').classList.remove('open');
    showToast('Hi ' + name + '! Pick a sheet ' + (window.innerWidth <= 980 ? 'with the Sheets button' : 'on the left') + ' and start marking up.');
  }

  // --- About popup (top-left icon): version, build date, deploy time ---
  function fmtEastern(d) {
    try {
      return new Intl.DateTimeFormat('en-US', {
        timeZone: 'America/New_York', year: 'numeric', month: 'short', day: 'numeric',
        hour: 'numeric', minute: '2-digit'
      }).format(d) + ' ET';
    } catch (e) { return d.toISOString(); }
  }

  async function openAbout() {
    $('aboutModal').classList.add('open');
    $('aboutDrawings').textContent = (cfg.BATCH_REV || '') + ' • ' + state.sheets.length + ' sheets';
    $('aboutNotes').textContent = activeWebhookUrl() ? "Dmitry's shared review log" : 'This device only (not connected)';
    try {
      const res = await fetch('version.json?ts=' + Date.now(), { cache: 'no-store' });
      if (!res.ok) throw new Error('HTTP ' + res.status);
      const info = await res.json();
      $('aboutVersion').textContent = 'v' + String(info.version || '?');
      $('aboutBuilt').textContent = info.built_iso ? fmtEastern(new Date(info.built_iso)) : String(info.built || '—');
      // GitHub Pages sends Last-Modified = when this build was published.
      const lm = res.headers.get('Last-Modified');
      $('aboutDeployed').textContent = lm ? fmtEastern(new Date(lm)) : 'not available';
    } catch (e) {
      $('aboutVersion').textContent = 'unknown';
      $('aboutBuilt').textContent = '—';
      $('aboutDeployed').textContent = 'not available (offline?)';
    }
  }

  // --- Voice Dictation (Web Speech API) ---
  function defaultSpeechLang() {
    try {
      const saved = localStorage.getItem(STORAGE_SPEECH_LANG_KEY);
      if (saved && SPEECH_LANGS[saved]) return saved;
    } catch (e) {}
    const langs = (navigator.languages && navigator.languages.length ? navigator.languages : [navigator.language || '']).join(',').toLowerCase();
    return /(^|,)ru/.test(langs) ? 'ru-RU' : 'en-US';
  }

  function renderSpeechLang() {
    document.querySelectorAll('#speechLangRow .choice-pill').forEach((p) => {
      p.classList.toggle('active', p.dataset.lang === state.speechLang);
    });
  }

  function setupSpeech() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    const btn = $('btnMic');
    state.speechLang = defaultSpeechLang();
    renderSpeechLang();
    document.querySelectorAll('#speechLangRow .choice-pill').forEach((p) => {
      p.addEventListener('click', () => {
        if (!SPEECH_LANGS[p.dataset.lang]) return;
        state.speechLang = p.dataset.lang;
        try { localStorage.setItem(STORAGE_SPEECH_LANG_KEY, state.speechLang); } catch (e) {}
        renderSpeechLang();
        if (state.isRecording && state.recognition) {
          try { state.recognition.stop(); } catch (e) {}
          showToast(SPEECH_LANGS[state.speechLang] + ' — tap the microphone again.');
        }
      });
    });
    if (!SR) {
      $('speechLangRow').style.display = 'none';
      $('micLabel').textContent = 'Use Keyboard Mic or Type';
      btn.addEventListener('click', () => {
        $('commentInput').focus();
        showToast('Tap the microphone key on your phone keyboard to dictate. To speak Russian, switch the keyboard to Russian first.');
      });
      return;
    }

    const rec = new SR();
    rec.continuous = true;
    rec.interimResults = true;
    state.recognition = rec;

    rec.onstart = () => {
      state.isRecording = true;
      state.speechBaseText = $('commentInput').value.trim();
      btn.classList.add('recording');
      $('micIcon').textContent = '⏹';
      $('micLabel').textContent = (rec.lang === 'ru-RU' ? 'Слушаю… нажмите, чтобы остановить' : 'Listening... Tap to Stop');
    };

    rec.onresult = (e) => {
      let finalStr = '';
      let interimStr = '';
      for (let i = 0; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (e.results[i].isFinal) finalStr += t + ' ';
        else interimStr += t;
      }
      const prefix = state.speechBaseText ? (state.speechBaseText + ' ') : '';
      $('commentInput').value = (prefix + finalStr + interimStr).trim();
    };

    rec.onerror = (e) => {
      state.isRecording = false;
      btn.classList.remove('recording');
      $('micIcon').textContent = '🎤';
      $('micLabel').textContent = 'Tap to Speak Note';
      if (e.error === 'not-allowed') {
        showToast('Microphone permission blocked — please allow mic access in browser settings.');
      }
    };

    rec.onend = () => {
      state.isRecording = false;
      btn.classList.remove('recording');
      $('micIcon').textContent = '🎤';
      $('micLabel').textContent = 'Tap to Speak Note';
    };

    btn.addEventListener('click', () => {
      if (state.isRecording) {
        rec.stop();
      } else {
        rec.lang = state.speechLang || 'en-US';
        try { rec.start(); } catch (e) {}
      }
    });
  }

  // --- Export Helpers ---
  function downloadBlob(filename, mime, content) {
    const blob = new Blob([content], { type: mime });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 200);
  }

  function escapeHtml(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function escapeAttr(s) {
    return String(s || '').replace(/"/g, '&quot;');
  }

  // --- Init ---
  function init() {
    if (cfg.PROJECT_TITLE) $('appTitle').textContent = cfg.PROJECT_TITLE;
    if (cfg.PROJECT_SUBTITLE) $('appSubtitle').textContent = cfg.PROJECT_SUBTITLE;

    state.webhookUrl = safeStorageGet(STORAGE_WEBHOOK_KEY, '');
    state.deviceKey = safeStorageGet(STORAGE_DEVICE_KEY, '');
    if (!state.deviceKey) {
      state.deviceKey = randomId(24);
      safeStorageSet(STORAGE_DEVICE_KEY, state.deviceKey);
    }
    try {
      const ob = JSON.parse(safeStorageGet(STORAGE_OUTBOX_KEY, '[]'));
      if (Array.isArray(ob)) state.outbox = ob;
      const mine = JSON.parse(safeStorageGet(STORAGE_MINE_KEY, '[]'));
      if (Array.isArray(mine)) state.mine = new Set(mine);
    } catch (e) {}
    try {
      const saved = JSON.parse(safeStorageGet(STORAGE_COMMENTS_KEY, '[]'));
      if (Array.isArray(saved)) state.comments = saved;
    } catch (e) {}
    // Notes written before the review log was connected: queue them now.
    if (activeWebhookUrl()) {
      let queued = 0;
      state.comments.forEach((c) => {
        if (!c.localOnly) return;
        delete c.localOnly;
        if (!state.mine.has(c.id) || state.outbox.some((o) => o.id === c.id)) return;
        state.outbox.push({ op: 'add', id: c.id, item: Object.assign({}, c) });
        queued++;
      });
      if (queued) { saveOutbox(); saveLocalComments(); }
    }

    const savedRev = safeStorageGet(STORAGE_REVIEWER_KEY, '');
    if (savedRev) setReviewer(savedRev);
    else document.querySelectorAll('#reviewerPills .choice-pill').forEach((p) => p.classList.remove('active'));

    updateSyncBadge();
    setupPointerEvents();
    setupSpeech();

    // Wire buttons
    $('btnPrevSheet').addEventListener('click', () => selectSheet(state.currentIndex - 1));
    $('btnNextSheet').addEventListener('click', () => selectSheet(state.currentIndex + 1));
    $('btnZoomIn').addEventListener('click', () => zoomAt(1.25));
    $('btnZoomOut').addEventListener('click', () => zoomAt(0.8));
    $('btnZoomFit').addEventListener('click', () => fitSheetToViewport());

    document.querySelectorAll('.tool-btn').forEach((b) => {
      b.addEventListener('click', () => setMode(b.dataset.mode));
    });

    document.querySelectorAll('#reviewerPills .choice-pill').forEach((p) => {
      p.addEventListener('click', () => setReviewer(p.dataset.reviewer));
    });

    document.querySelectorAll('#categoryPills .choice-pill').forEach((p) => {
      p.addEventListener('click', () => {
        document.querySelectorAll('#categoryPills .choice-pill').forEach((x) => x.classList.remove('active'));
        p.classList.add('active');
        state.category = p.dataset.cat;
      });
    });

    $('btnSaveComment').addEventListener('click', saveComment);
    $('btnClearText').addEventListener('click', () => { $('commentInput').value = ''; });
    $('btnCancelDraft').addEventListener('click', () => {
      state.draftMarkup = null;
      renderMarkups();
      updateComposerContext();
    });

    $('btnDeleteSelected').addEventListener('click', () => {
      if (state.selectedId) deleteComment(state.selectedId);
    });
    $('btnClearSelection').addEventListener('click', () => {
      state.selectedId = null;
      renderMarkups();
      renderComments();
      updateSelectedBar();
    });

    $('tabSheetComments').addEventListener('click', () => {
      state.activeTab = 'sheet';
      $('tabSheetComments').classList.add('active');
      $('tabAllComments').classList.remove('active');
      renderComments();
    });
    $('tabAllComments').addEventListener('click', () => {
      state.activeTab = 'all';
      $('tabAllComments').classList.add('active');
      $('tabSheetComments').classList.remove('active');
      renderComments();
    });

    $('btnRefresh').addEventListener('click', () => syncFromLedger(false));
    $('btnToggleSheets').addEventListener('click', () => $('sheetSidebar').classList.toggle('open'));
    $('btnCloseSheets').addEventListener('click', () => $('sheetSidebar').classList.remove('open'));
    $('btnToggleComments').addEventListener('click', () => $('commentsPanel').classList.toggle('open'));
    $('btnCloseComments').addEventListener('click', () => $('commentsPanel').classList.remove('open'));

    // Sync Modal
    $('btnSyncModal').addEventListener('click', () => {
      $('webhookUrlInput').value = activeWebhookUrl();
      $('webhookUrlInput').disabled = !!cfg.WEBHOOK_URL;
      $('syncModal').classList.add('open');
    });
    $('btnCloseModal').addEventListener('click', () => $('syncModal').classList.remove('open'));
    $('btnAbout').addEventListener('click', openAbout);
    $('btnCloseAbout').addEventListener('click', () => $('aboutModal').classList.remove('open'));
    $('aboutModal').addEventListener('click', (e) => { if (e.target === $('aboutModal')) $('aboutModal').classList.remove('open'); });
    $('btnHelp').addEventListener('click', () => openWelcome(true));
    $('btnWelcomeStart').addEventListener('click', closeWelcome);
    $('welcomeOther').addEventListener('input', () => {
      if ($('welcomeOther').value.trim()) document.querySelectorAll('#welcomeNames .choice-pill').forEach((x) => x.classList.remove('active'));
    });
    $('btnSaveWebhook').addEventListener('click', () => {
      const val = $('webhookUrlInput').value.trim();
      state.webhookUrl = val;
      safeStorageSet(STORAGE_WEBHOOK_KEY, val);
      updateSyncBadge();
      $('syncModal').classList.remove('open');
      syncFromLedger(false);
    });
    $('btnExportJson').addEventListener('click', () => {
      downloadBlob('26_edwards_rd_review_comments.json', 'application/json', JSON.stringify(state.comments, null, 2));
    });
    $('btnExportCsv').addEventListener('click', () => {
      const header = ['Comment ID','Timestamp','Batch','Sheet ID','Markup #','Markup Type','Reviewer','Category','Comment','Status','Project Response'];
      const rows = state.comments.map((c) => [
        c.id, c.timestamp, c.batchRev, c.sheetId, c.markupNum || '', c.markupType, c.reviewer, c.category, c.text, c.status, c.response
      ].map((v) => '"' + String(v || '').replace(/"/g, '""') + '"').join(','));
      downloadBlob('26_edwards_rd_review_comments.csv', 'text/csv;charset=utf-8', '\uFEFF' + [header.join(',')].concat(rows).join('\n'));
    });

    window.addEventListener('resize', fitSheetToViewport);
    window.addEventListener('online', () => flushOutbox());
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible' && activeWebhookUrl()) syncFromLedger(true);
    });
    setInterval(() => {
      if (document.visibilityState === 'visible' && activeWebhookUrl()) syncFromLedger(true);
    }, 60000);

    const ledgerLink = $('ledgerLink');
    if (ledgerLink && cfg.LEDGER_SHEET_URL) ledgerLink.href = cfg.LEDGER_SHEET_URL;

    loadSheets().then(() => {
      if (activeWebhookUrl()) syncFromLedger(true);
      openWelcome(false);
    });
  }

  window.addEventListener('DOMContentLoaded', init);
})();
