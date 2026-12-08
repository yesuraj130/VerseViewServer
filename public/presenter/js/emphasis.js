// ===========================================================================
// Presenter Console — Context Menu & Interactive Highlight / Partial Focus
// Supports Desktop Right-Click, Mobile Long-Press, Multi-User Real-Time Sync,
// and Simultaneous Word Highlighting + Partial Excerpt (... text ...)
// ===========================================================================

(function ()
{
  'use strict';

  const LONG_PRESS_MS = 450;
  const LONG_PRESS_MOVE_TOLERANCE = 10;

  let isInitialized = false;
  let contextMenuEl = null;
  let dialogEl = null;

  // Context menu target & touch long-press state
  let menuTarget = null;
  let longPressTimer = null;
  let longPressStartX = 0;
  let longPressStartY = 0;
  let suppressClickUntil = 0;

  // Active modal state
  let modalOpen = false;
  let modalTarget = null;       // { type, songId?, slideIndex?, verseInfo?, title, lines, rawSlide?, fontFamily? }
  let modalMode = 'highlight';  // 'highlight' | 'partial'
  let activeColor = 'blue';
  let localPartial = null;      // { start, end } | null
  let localHighlights = new Map(); // wordIndex -> color
  let partialAnchorIdx = null;
  let totalWordCount = 0;
  let wasLiveWhenOpened = false;
  let remoteSlideChangedTo = null; // liveState when another presenter switched away

  // Pointer drag painting state (Highlight mode)
  let isPainting = false;
  let paintAction = 'add'; // 'add' | 'remove'
  let paintTouched = false;
  let lastPaintedWordIdx = -1;

  function getTE()
  {
    return window.TextEmphasis || null;
  }

  function getCurrentLiveState()
  {
    return window.liveState || (typeof liveState !== 'undefined' ? liveState : null);
  }

  function getTargetKey(target)
  {
    const TE = getTE();
    if (!TE || !target) return null;
    return TE.getSlideKey(target);
  }

  function isTargetCurrentlyLive(target)
  {
    const live = getCurrentLiveState();
    if (!live || live.status !== 'live' || live.type === 'none') return false;
    const tKey = getTargetKey(target);
    const lKey = getTargetKey(live);
    return Boolean(tKey && lKey && tKey === lKey);
  }

  function isTableTarget(target)
  {
    if (!target || typeof window.SlideTable === 'undefined') return false;
    const raw = target.rawSlide || (Array.isArray(target.lines) ? target.lines.join('<BR>') : '');
    return window.SlideTable.isTable(raw);
  }

  function resolveFontFamily(target)
  {
    if (!target) return `'Baloo Thambi 2', 'Baloo Thambi', 'Mukta Malar', 'Noto Sans Tamil', var(--font-display)`;
    if (target.fontFamily) return target.fontFamily;
    let fontName = target.font || '';
    if (target.type === 'bible' && target.verseInfo)
    {
      const verId = target.verseInfo.versionId || target.verseInfo.version;
      if (typeof window.getEffectiveBibleFont === 'function')
      {
        fontName = window.getEffectiveBibleFont(verId);
      }
    }
    else if (target.type === 'song' && typeof window.getEffectiveSongFont === 'function')
    {
      fontName = window.getEffectiveSongFont(fontName);
    }
    if (fontName)
    {
      return `"${fontName}", 'Baloo Thambi 2', 'Baloo Thambi', 'Mukta Malar', 'Noto Sans Tamil', var(--font-display)`;
    }
    return `'Baloo Thambi 2', 'Baloo Thambi', 'Mukta Malar', 'Noto Sans Tamil', var(--font-display)`;
  }

  function buildEmphasisPayload()
  {
    const TE = getTE();
    if (!TE) return null;
    const highlights = TE.compressWordColorMap(localHighlights, totalWordCount);
    return TE.normalizeEmphasis({
      partial: localPartial,
      highlights
    }, totalWordCount);
  }

  function loadEmphasisIntoLocal(emphasis, wordCount)
  {
    const TE = getTE();
    localPartial = null;
    localHighlights = new Map();
    partialAnchorIdx = null;
    if (!TE || !emphasis) return;
    const norm = TE.normalizeEmphasis(emphasis, wordCount);
    if (!norm) return;
    if (norm.partial)
    {
      localPartial = { start: norm.partial.start, end: norm.partial.end };
    }
    if (Array.isArray(norm.highlights))
    {
      norm.highlights.forEach((r) =>
      {
        for (let w = r.start; w <= r.end; w++)
        {
          localHighlights.set(w, r.color);
        }
      });
    }
  }

  function emitLiveEmphasis(target, emphasis)
  {
    if (typeof window.isServerConnected === 'function' && !window.isServerConnected())
    {
      if (typeof window.showOfflineToast === 'function')
      {
        window.showOfflineToast('Offline — emphasis update ignored');
      }
      return false;
    }
    if (!window.socket || !window.socket.connected)
    {
      if (typeof window.showOfflineToast === 'function')
      {
        window.showOfflineToast('Offline — emphasis update ignored');
      }
      return false;
    }

    const targetKey = getTargetKey(target);
    window.socket.emit('action:emphasis', {
      targetKey,
      emphasis: emphasis || null
    });
    return true;
  }

  function emitPresentWithEmphasis(target, emphasis)
  {
    if (typeof window.isServerConnected === 'function' && !window.isServerConnected())
    {
      if (typeof window.showOfflineToast === 'function')
      {
        window.showOfflineToast('Offline — slide not sent to display');
      }
      return false;
    }
    if (!window.socket || !window.socket.connected)
    {
      if (typeof window.showOfflineToast === 'function')
      {
        window.showOfflineToast('Offline — slide not sent to display');
      }
      return false;
    }

    if (target.type === 'song' && target.songId)
    {
      window.socket.emit('action:present', {
        type: 'song',
        songId: Number(target.songId),
        slideIndex: Math.max(1, Number(target.slideIndex) || 1),
        emphasis: emphasis || null
      });
      return true;
    }
    if (target.type === 'bible' && target.verseInfo)
    {
      window.socket.emit('action:present', {
        type: 'bible',
        title: target.title || '',
        verseInfo: {
          version: target.verseInfo.version || target.verseInfo.versionId || 'tamil',
          bookNum: Number(target.verseInfo.bookNum) || 1,
          chNum: Number(target.verseInfo.chNum) || 1,
          verseNum: Number(target.verseInfo.verseNum) || 1
        },
        emphasis: emphasis || null
      });
      return true;
    }
    return false;
  }

  // -------------------------------------------------------------------------
  // Resolve Target Slide/Verse from DOM Element
  // -------------------------------------------------------------------------
  function resolveTargetFromElement(el)
  {
    if (!el) return null;

    // 1. Top LIVE Indicator Pill
    const livePill = el.closest('#live-indicator-pill');
    if (livePill)
    {
      const live = getCurrentLiveState();
      if (!live || live.status !== 'live' || live.type === 'none') return null;
      return {
        type: live.type,
        songId: live.songId || null,
        slideIndex: live.slideIndex || 1,
        verseInfo: live.verseInfo ? { ...live.verseInfo } : null,
        title: live.type === 'song'
          ? `${live.title || 'Song'} • Slide ${live.slideIndex || 1}`
          : (live.title || live.reference || 'Live Scripture'),
        lines: Array.isArray(live.lines) ? live.lines.slice() : [],
        rawSlide: live.rawSlide || '',
        font: live.font || '',
        fromLivePill: true
      };
    }

    // 2. Slide Cards (Songs, Bible Chapter, Bible Search, Recents)
    const card = el.closest('.slide-card');
    if (!card) return null;

    if (card._vvEmphasisSource)
    {
      const src = card._vvEmphasisSource;
      return {
        ...src,
        verseInfo: src.verseInfo ? { ...src.verseInfo } : null,
        lines: Array.isArray(src.lines) ? src.lines.slice() : []
      };
    }

    // 3. Recents Card
    const recentIdAttr = card.getAttribute('data-recent-id');
    if (recentIdAttr && typeof window.getRecentItemById === 'function')
    {
      const item = window.getRecentItemById(Number(recentIdAttr));
      if (!item) return null;

      if (item.item_type === 'song' && item.song_id)
      {
        const slideIdx = Math.max(1, Number(item.slide_index) || 1);
        const snippetLines = (item.snippet || '').split(/\r?\n|<br\s*\/?>/i).map(l => l.trim()).filter(Boolean);
        return {
          type: 'song',
          songId: Number(item.song_id),
          slideIndex: slideIdx,
          title: `${item.title || 'Song'} • Slide ${slideIdx}`,
          lines: snippetLines,
          font: item.font || '',
          needsFullFetch: true
        };
      }
      if (item.item_type === 'bible' && item.book_num && item.chapter_num && item.verse_num)
      {
        const ref = (item.title || item.reference || `${item.book_name || 'Scripture'} ${item.chapter_num}:${item.verse_num}`)
          .replace(/\s*\([^)]*\)\s*$/, '').trim();
        return {
          type: 'bible',
          title: ref,
          verseInfo: {
            version: item.bible_version || 'tamil',
            versionId: item.bible_version || 'tamil',
            bookNum: Number(item.book_num),
            chNum: Number(item.chapter_num),
            verseNum: Number(item.verse_num)
          },
          lines: item.snippet ? [item.snippet] : [],
          needsFullFetch: true
        };
      }
    }

    return null;
  }

  async function hydrateTargetLinesIfNeeded(target)
  {
    if (!target) return target;

    // If this exact slide is already live, authoritative lines are already in liveState
    if (isTargetCurrentlyLive(target))
    {
      const live = getCurrentLiveState();
      if (live && Array.isArray(live.lines) && live.lines.length > 0)
      {
        target.lines = live.lines.slice();
        target.rawSlide = live.rawSlide || target.rawSlide || '';
        target.font = live.font || target.font || '';
        target.needsFullFetch = false;
        return target;
      }
    }

    if (!target.needsFullFetch) return target;

    try
    {
      if (target.type === 'song' && target.songId)
      {
        const res = await fetch(`/api/songs/${target.songId}`);
        if (res.ok)
        {
          const songData = await res.json();
          if (songData && Array.isArray(songData.slides))
          {
            const s = songData.slides[Math.max(0, (target.slideIndex || 1) - 1)];
            if (s)
            {
              target.lines = Array.isArray(s.lines) ? s.lines.slice() : target.lines;
              target.rawSlide = s.rawSlide || s.cleanSlide || '';
              target.font = songData.font || target.font || '';
            }
          }
        }
      }
      else if (target.type === 'bible' && target.verseInfo)
      {
        const v = target.verseInfo;
        const verId = v.versionId || v.version || 'tamil';
        const res = await fetch(`/api/bible/versions?versionId=${encodeURIComponent(verId)}&bookNumber=${v.bookNum}&chapterNumber=${v.chNum}`);
        if (res.ok)
        {
          const data = await res.json();
          const verses = data && data.chapterTexts && data.chapterTexts.verses;
          if (Array.isArray(verses))
          {
            const found = verses.find(x => Number(x.verseNum) === Number(v.verseNum));
            if (found && found.word)
            {
              target.lines = [found.word];
            }
          }
        }
      }
    }
    catch (err)
    {
      console.warn('Could not hydrate full slide text for emphasis:', err);
    }

    target.needsFullFetch = false;
    return target;
  }

  // -------------------------------------------------------------------------
  // Context Menu Rendering & Lifecycle
  // -------------------------------------------------------------------------
  function closeContextMenu()
  {
    if (!contextMenuEl) return;
    const wasVisible = contextMenuEl.style.display !== 'none';
    contextMenuEl.style.display = 'none';
    menuTarget = null;
    if (wasVisible && window.DialogBackManager)
    {
      window.DialogBackManager.pop('emphasis-context-menu');
    }
  }

  function openContextMenu(target, clientX, clientY)
  {
    if (!contextMenuEl || !target) return;
    menuTarget = target;

    const isLive = isTargetCurrentlyLive(target);
    const live = isLive ? getCurrentLiveState() : null;
    const TE = getTE();
    const activeEmph = (isLive && live && live.emphasis && TE && TE.hasEmphasis(live.emphasis)) ? live.emphasis : null;
    const hasHl = Boolean(activeEmph && Array.isArray(activeEmph.highlights) && activeEmph.highlights.length > 0);
    const hasPartial = Boolean(activeEmph && activeEmph.partial);
    const isTable = isTableTarget(target);

    const safeTitle = TE ? TE.escapeHtml(target.title || 'Slide') : (target.title || 'Slide');

    let html = `
      <div class="em-ctx-header">
        <span class="em-ctx-title" title="${safeTitle}">${safeTitle}</span>
        ${isLive ? '<span class="em-ctx-live-tag">LIVE</span>' : ''}
      </div>
    `;

    if (isTable)
    {
      html += `<div class="em-ctx-disabled">Highlight &amp; Partial are not available for table slides</div>`;
    }
    else
    {
      html += `
        <button type="button" class="em-ctx-item" data-em-action="open-highlight">
          <span class="em-ctx-icon em-ctx-icon-hl"></span>
          <span>Highlight Words…</span>
          ${hasHl ? '<span class="em-ctx-active-dot">ON</span>' : ''}
        </button>
        <button type="button" class="em-ctx-item" data-em-action="open-partial">
          <span class="em-ctx-icon em-ctx-icon-partial">…</span>
          <span>Partial Text (… words …)</span>
          ${hasPartial ? '<span class="em-ctx-active-dot">ON</span>' : ''}
        </button>
      `;

      if (isLive && (hasHl || hasPartial))
      {
        html += `<div class="em-ctx-divider"></div>`;
        if (hasHl)
        {
          html += `
            <button type="button" class="em-ctx-item em-ctx-item-muted" data-em-action="clear-highlights">
              <span class="em-ctx-icon">✕</span>
              <span>Clear Highlights</span>
            </button>
          `;
        }
        if (hasPartial)
        {
          html += `
            <button type="button" class="em-ctx-item em-ctx-item-muted" data-em-action="clear-partial">
              <span class="em-ctx-icon">↔</span>
              <span>Show Full Text</span>
            </button>
          `;
        }
        if (hasHl && hasPartial)
        {
          html += `
            <button type="button" class="em-ctx-item em-ctx-item-danger" data-em-action="clear-all">
              <span class="em-ctx-icon">↺</span>
              <span>Clear All Focus</span>
            </button>
          `;
        }
      }
    }

    contextMenuEl.innerHTML = html;
    contextMenuEl.style.display = 'block';
    contextMenuEl.style.visibility = 'hidden';
    contextMenuEl.style.left = '0px';
    contextMenuEl.style.top = '0px';

    const rect = contextMenuEl.getBoundingClientRect();
    const pad = 10;
    let x = clientX;
    let y = clientY;

    if (x + rect.width + pad > window.innerWidth)
    {
      x = Math.max(pad, window.innerWidth - rect.width - pad);
    }
    if (y + rect.height + pad > window.innerHeight)
    {
      y = Math.max(pad, window.innerHeight - rect.height - pad);
    }
    x = Math.max(pad, x);
    y = Math.max(pad, y);

    contextMenuEl.style.left = `${x}px`;
    contextMenuEl.style.top = `${y}px`;
    contextMenuEl.style.visibility = 'visible';

    if (window.DialogBackManager)
    {
      window.DialogBackManager.push('emphasis-context-menu', closeContextMenu);
    }
  }

  function handleContextMenuAction(action)
  {
    const target = menuTarget;
    closeContextMenu();
    if (!target) return;

    const live = getCurrentLiveState();
    const activeEmph = (isTargetCurrentlyLive(target) && live && live.emphasis) ? live.emphasis : null;

    if (action === 'open-highlight')
    {
      openEmphasisDialog(target, 'highlight');
    }
    else if (action === 'open-partial')
    {
      openEmphasisDialog(target, 'partial');
    }
    else if (action === 'clear-highlights')
    {
      const next = (activeEmph && activeEmph.partial)
        ? { partial: activeEmph.partial, highlights: [] }
        : null;
      emitLiveEmphasis(target, next);
    }
    else if (action === 'clear-partial')
    {
      const next = (activeEmph && Array.isArray(activeEmph.highlights) && activeEmph.highlights.length > 0)
        ? { partial: null, highlights: activeEmph.highlights }
        : null;
      emitLiveEmphasis(target, next);
    }
    else if (action === 'clear-all')
    {
      emitLiveEmphasis(target, null);
    }
  }

  // -------------------------------------------------------------------------
  // Interactive Highlight & Partial Focus Modal
  // -------------------------------------------------------------------------
  async function openEmphasisDialog(target, initialMode = 'highlight')
  {
    if (!dialogEl || !target) return;

    await hydrateTargetLinesIfNeeded(target);
    if (isTableTarget(target))
    {
      if (typeof window.showPresenterToast === 'function')
      {
        window.showPresenterToast('Highlight & Partial are not available for table slides', 'warn');
      }
      return;
    }

    const TE = getTE();
    if (!TE) return;

    modalTarget = target;
    modalMode = initialMode === 'partial' ? 'partial' : 'highlight';
    wasLiveWhenOpened = isTargetCurrentlyLive(target);
    remoteSlideChangedTo = null;

    const tokenized = TE.tokenizeLines(target.lines || []);
    totalWordCount = tokenized.totalWords;

    if (totalWordCount === 0)
    {
      if (typeof window.showPresenterToast === 'function')
      {
        window.showPresenterToast('No words available to highlight on this slide', 'warn');
      }
      return;
    }

    if (wasLiveWhenOpened)
    {
      const live = getCurrentLiveState();
      loadEmphasisIntoLocal(live ? live.emphasis : null, totalWordCount);
    }
    else
    {
      loadEmphasisIntoLocal(null, totalWordCount);
    }

    modalOpen = true;
    dialogEl.style.display = 'flex';
    renderModalContents();

    if (window.DialogBackManager)
    {
      window.DialogBackManager.push('emphasis-focus-dialog', closeEmphasisDialog);
    }
  }

  function closeEmphasisDialog()
  {
    if (!dialogEl) return;
    const wasOpen = modalOpen;
    modalOpen = false;
    isPainting = false;
    partialAnchorIdx = null;
    remoteSlideChangedTo = null;
    dialogEl.style.display = 'none';
    if (wasOpen && window.DialogBackManager)
    {
      window.DialogBackManager.pop('emphasis-focus-dialog');
    }
  }

  function pushLocalEmphasisIfLive()
  {
    if (!modalOpen || !modalTarget) return;
    if (!isTargetCurrentlyLive(modalTarget)) return;
    const payload = buildEmphasisPayload();
    emitLiveEmphasis(modalTarget, payload);
  }

  function renderModalContents()
  {
    if (!dialogEl || !modalTarget) return;
    const TE = getTE();
    if (!TE) return;

    const isLive = isTargetCurrentlyLive(modalTarget);
    const titleEl = document.getElementById('em-dialog-title');
    const liveTagEl = document.getElementById('em-dialog-live-tag');
    const remoteBannerEl = document.getElementById('em-remote-change-banner');
    const remoteTextEl = document.getElementById('em-remote-change-text');
    const tabHlBtn = document.getElementById('em-mode-tab-highlight');
    const tabPartialBtn = document.getElementById('em-mode-tab-partial');
    const hlCountBadge = document.getElementById('em-hl-count-badge');
    const partialBadge = document.getElementById('em-partial-status-badge');
    const hlToolsRow = document.getElementById('em-tools-highlight');
    const partialToolsRow = document.getElementById('em-tools-partial');
    const partialHintEl = document.getElementById('em-partial-hint');
    const btnUseHlForPartial = document.getElementById('em-btn-use-hl-partial');
    const btnResetFull = document.getElementById('em-btn-reset-full');
    const btnClearHl = document.getElementById('em-btn-clear-hl');
    const btnClearAll = document.getElementById('em-btn-clear-all');
    const footerSyncNote = document.getElementById('em-footer-sync-note');
    const btnPresentFocus = document.getElementById('em-btn-present-focus');
    const btnDone = document.getElementById('em-btn-done');

    if (titleEl) titleEl.textContent = modalTarget.title || 'Highlight & Partial Focus';
    if (liveTagEl)
    {
      liveTagEl.textContent = isLive ? 'LIVE' : 'PREVIEW';
      liveTagEl.className = isLive ? 'em-dialog-status-badge is-live' : 'em-dialog-status-badge is-preview';
    }

    // Multi-user banner if another presenter changed the live screen while editing
    if (remoteBannerEl && remoteTextEl)
    {
      if (remoteSlideChangedTo && !isLive)
      {
        const newTitle = remoteSlideChangedTo.title || remoteSlideChangedTo.reference || 'another slide';
        remoteTextEl.textContent = `Live screen switched to "${newTitle}".`;
        remoteBannerEl.style.display = 'flex';
      }
      else
      {
        remoteBannerEl.style.display = 'none';
      }
    }

    // Mode tabs
    if (tabHlBtn) tabHlBtn.classList.toggle('active', modalMode === 'highlight');
    if (tabPartialBtn) tabPartialBtn.classList.toggle('active', modalMode === 'partial');
    if (hlToolsRow) hlToolsRow.style.display = modalMode === 'highlight' ? 'flex' : 'none';
    if (partialToolsRow) partialToolsRow.style.display = modalMode === 'partial' ? 'flex' : 'none';

    const hlCount = localHighlights.size;
    if (hlCountBadge)
    {
      hlCountBadge.textContent = hlCount > 0 ? String(hlCount) : '';
      hlCountBadge.style.display = hlCount > 0 ? 'inline-flex' : 'none';
    }
    if (partialBadge)
    {
      partialBadge.textContent = localPartial ? 'ON' : '';
      partialBadge.style.display = localPartial ? 'inline-flex' : 'none';
    }

    // Color swatch active states
    dialogEl.querySelectorAll('.em-color-swatch').forEach((btn) =>
    {
      btn.classList.toggle('active', btn.getAttribute('data-color') === activeColor);
    });

    if (btnClearHl) btnClearHl.disabled = hlCount === 0;
    if (btnResetFull) btnResetFull.disabled = !localPartial && partialAnchorIdx === null;
    if (btnUseHlForPartial) btnUseHlForPartial.disabled = hlCount === 0;
    if (btnClearAll) btnClearAll.disabled = (hlCount === 0 && !localPartial && partialAnchorIdx === null);

    if (partialHintEl)
    {
      if (partialAnchorIdx !== null)
      {
        partialHintEl.textContent = 'Now tap the ending word (or tap the same word again).';
        partialHintEl.classList.add('is-picking');
      }
      else if (localPartial)
      {
        const count = (localPartial.end - localPartial.start) + 1;
        partialHintEl.textContent = `Showing ${count} of ${totalWordCount} words. Tap two words to change range.`;
        partialHintEl.classList.remove('is-picking');
      }
      else
      {
        partialHintEl.textContent = 'Tap start word, then end word to show ... selected text ...';
        partialHintEl.classList.remove('is-picking');
      }
    }

    // Footer buttons
    if (footerSyncNote) footerSyncNote.style.display = isLive ? 'inline-flex' : 'none';
    if (btnPresentFocus) btnPresentFocus.style.display = isLive ? 'none' : 'inline-flex';
    if (btnDone) btnDone.textContent = isLive ? 'Done' : 'Cancel';

    renderWordCanvas();
    renderLivePreviewStrip();
  }

  function renderWordCanvas()
  {
    const canvas = document.getElementById('em-word-canvas');
    const TE = getTE();
    if (!canvas || !modalTarget || !TE) return;

    const tokenized = TE.tokenizeLines(modalTarget.lines || []);
    canvas.style.fontFamily = resolveFontFamily(modalTarget);
    canvas.setAttribute('data-mode', modalMode);

    let html = '';
    for (let li = 0; li < tokenized.lines.length; li++)
    {
      const lineObj = tokenized.lines[li];
      if (lineObj.isGap)
      {
        html += `<div class="em-word-line em-word-line-gap">&nbsp;</div>`;
        continue;
      }

      let lineHtml = '';
      for (let ti = 0; ti < lineObj.tokens.length; ti++)
      {
        const tok = lineObj.tokens[ti];
        if (tok.wordIndex < 0)
        {
          lineHtml += `<span class="em-space">${TE.escapeHtml(tok.text)}</span>`;
          continue;
        }

        const idx = tok.wordIndex;
        const classes = ['em-word'];
        const hlColor = localHighlights.get(idx);
        if (hlColor)
        {
          classes.push('em-word-hl', `vv-hl-${hlColor}`);
        }
        if (localPartial)
        {
          if (idx < localPartial.start || idx > localPartial.end)
          {
            classes.push('em-word-outside');
          }
          else
          {
            classes.push('em-word-in-partial');
            if (idx === localPartial.start) classes.push('em-partial-edge-start');
            if (idx === localPartial.end) classes.push('em-partial-edge-end');
          }
        }
        if (partialAnchorIdx === idx)
        {
          classes.push('em-partial-anchor');
        }

        lineHtml += `<span class="${classes.join(' ')}" data-word-idx="${idx}">${TE.escapeHtml(tok.text)}</span>`;
      }

      html += `<div class="em-word-line">${lineHtml}</div>`;
    }

    canvas.innerHTML = html;
  }

  function renderLivePreviewStrip()
  {
    const previewEl = document.getElementById('em-live-preview-text');
    const TE = getTE();
    if (!previewEl || !modalTarget || !TE) return;

    previewEl.style.fontFamily = resolveFontFamily(modalTarget);
    const emphasis = buildEmphasisPayload();
    if (emphasis)
    {
      const htmlLines = TE.renderEmphasizedLines(modalTarget.lines || [], emphasis);
      previewEl.innerHTML = htmlLines.map(l => l ? `<div>${l}</div>` : `<div class="em-preview-gap">&nbsp;</div>`).join('');
    }
    else
    {
      const lines = modalTarget.lines || [];
      previewEl.innerHTML = lines.map(l => (l && l.trim()) ? `<div>${TE.escapeHtml(l)}</div>` : `<div class="em-preview-gap">&nbsp;</div>`).join('');
    }
  }

  function applyPaintToWord(wordIdx)
  {
    if (wordIdx < 0 || wordIdx >= totalWordCount) return;
    if (wordIdx === lastPaintedWordIdx) return;
    lastPaintedWordIdx = wordIdx;

    if (paintAction === 'remove')
    {
      if (localHighlights.has(wordIdx))
      {
        localHighlights.delete(wordIdx);
        paintTouched = true;
      }
    }
    else
    {
      if (localHighlights.get(wordIdx) !== activeColor)
      {
        localHighlights.set(wordIdx, activeColor);
        paintTouched = true;
      }
    }

    renderModalContents();
  }

  function handlePartialWordTap(wordIdx)
  {
    if (wordIdx < 0 || wordIdx >= totalWordCount) return;

    if (partialAnchorIdx === null)
    {
      partialAnchorIdx = wordIdx;
      renderModalContents();
      return;
    }

    const start = Math.min(partialAnchorIdx, wordIdx);
    const end = Math.max(partialAnchorIdx, wordIdx);
    partialAnchorIdx = null;

    if (start === 0 && end === totalWordCount - 1)
    {
      localPartial = null;
    }
    else
    {
      localPartial = { start, end };
    }

    renderModalContents();
    pushLocalEmphasisIfLive();
  }

  function bindModalEvents()
  {
    if (!dialogEl) return;

    const canvas = document.getElementById('em-word-canvas');
    if (canvas)
    {
      canvas.addEventListener('pointerdown', (e) =>
      {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        const wordEl = e.target.closest('.em-word');
        if (!wordEl) return;
        const wordIdx = parseInt(wordEl.getAttribute('data-word-idx'), 10);
        if (!Number.isFinite(wordIdx)) return;

        e.preventDefault();

        if (modalMode === 'partial')
        {
          handlePartialWordTap(wordIdx);
          return;
        }

        // Highlight mode: drag-to-paint or tap-to-toggle
        isPainting = true;
        paintTouched = false;
        lastPaintedWordIdx = -1;
        paintAction = (localHighlights.get(wordIdx) === activeColor) ? 'remove' : 'add';
        applyPaintToWord(wordIdx);
      });

      window.addEventListener('pointermove', (e) =>
      {
        if (!isPainting || !modalOpen || modalMode !== 'highlight') return;
        const hit = document.elementFromPoint(e.clientX, e.clientY);
        if (!hit) return;
        const wordEl = hit.closest('.em-word');
        if (!wordEl || !canvas.contains(wordEl)) return;
        const wordIdx = parseInt(wordEl.getAttribute('data-word-idx'), 10);
        if (Number.isFinite(wordIdx))
        {
          applyPaintToWord(wordIdx);
        }
      });

      const finishPainting = () =>
      {
        if (!isPainting) return;
        isPainting = false;
        lastPaintedWordIdx = -1;
        if (paintTouched)
        {
          paintTouched = false;
          pushLocalEmphasisIfLive();
        }
      };

      window.addEventListener('pointerup', finishPainting);
      window.addEventListener('pointercancel', finishPainting);
    }

    // Mode Tabs
    const tabHl = document.getElementById('em-mode-tab-highlight');
    const tabPartial = document.getElementById('em-mode-tab-partial');
    if (tabHl)
    {
      tabHl.addEventListener('click', () =>
      {
        modalMode = 'highlight';
        partialAnchorIdx = null;
        renderModalContents();
      });
    }
    if (tabPartial)
    {
      tabPartial.addEventListener('click', () =>
      {
        modalMode = 'partial';
        renderModalContents();
      });
    }

    // Color Swatches
    dialogEl.querySelectorAll('.em-color-swatch').forEach((btn) =>
    {
      btn.addEventListener('click', () =>
      {
        const color = btn.getAttribute('data-color');
        if (color)
        {
          activeColor = color;
          renderModalContents();
        }
      });
    });

    // Clear Highlights
    const btnClearHl = document.getElementById('em-btn-clear-hl');
    if (btnClearHl)
    {
      btnClearHl.addEventListener('click', () =>
      {
        localHighlights.clear();
        renderModalContents();
        pushLocalEmphasisIfLive();
      });
    }

    // Use Highlighted Span as Partial
    const btnUseHl = document.getElementById('em-btn-use-hl-partial');
    if (btnUseHl)
    {
      btnUseHl.addEventListener('click', () =>
      {
        if (localHighlights.size === 0) return;
        let minIdx = totalWordCount;
        let maxIdx = -1;
        for (const w of localHighlights.keys())
        {
          if (w < minIdx) minIdx = w;
          if (w > maxIdx) maxIdx = w;
        }
        if (maxIdx >= minIdx)
        {
          partialAnchorIdx = null;
          localPartial = (minIdx === 0 && maxIdx === totalWordCount - 1) ? null : { start: minIdx, end: maxIdx };
          renderModalContents();
          pushLocalEmphasisIfLive();
        }
      });
    }

    // Reset Partial to Full Text
    const btnResetFull = document.getElementById('em-btn-reset-full');
    if (btnResetFull)
    {
      btnResetFull.addEventListener('click', () =>
      {
        localPartial = null;
        partialAnchorIdx = null;
        renderModalContents();
        pushLocalEmphasisIfLive();
      });
    }

    // Clear All
    const btnClearAll = document.getElementById('em-btn-clear-all');
    if (btnClearAll)
    {
      btnClearAll.addEventListener('click', () =>
      {
        localHighlights.clear();
        localPartial = null;
        partialAnchorIdx = null;
        renderModalContents();
        pushLocalEmphasisIfLive();
      });
    }

    // Switch to new live slide (Multi-user banner button)
    const btnSwitchToLive = document.getElementById('em-btn-switch-to-live');
    if (btnSwitchToLive)
    {
      btnSwitchToLive.addEventListener('click', () =>
      {
        const live = getCurrentLiveState();
        if (!live || live.status !== 'live' || live.type === 'none')
        {
          closeEmphasisDialog();
          return;
        }
        const target = {
          type: live.type,
          songId: live.songId || null,
          slideIndex: live.slideIndex || 1,
          verseInfo: live.verseInfo ? { ...live.verseInfo } : null,
          title: live.type === 'song'
            ? `${live.title || 'Song'} • Slide ${live.slideIndex || 1}`
            : (live.title || live.reference || 'Live Scripture'),
          lines: Array.isArray(live.lines) ? live.lines.slice() : [],
          rawSlide: live.rawSlide || '',
          font: live.font || ''
        };
        openEmphasisDialog(target, modalMode);
      });
    }

    // Present with Focus (for non-live target)
    const btnPresentFocus = document.getElementById('em-btn-present-focus');
    if (btnPresentFocus)
    {
      btnPresentFocus.addEventListener('click', () =>
      {
        if (!modalTarget) return;
        const payload = buildEmphasisPayload();
        const sent = emitPresentWithEmphasis(modalTarget, payload);
        if (sent)
        {
          wasLiveWhenOpened = true;
          remoteSlideChangedTo = null;
          closeEmphasisDialog();
        }
      });
    }

    // Close & Backdrop click
    const btnClose = document.getElementById('em-btn-close-dialog');
    const btnDone = document.getElementById('em-btn-done');
    if (btnClose) btnClose.addEventListener('click', closeEmphasisDialog);
    if (btnDone) btnDone.addEventListener('click', closeEmphasisDialog);

    dialogEl.addEventListener('click', (e) =>
    {
      if (e.target === dialogEl) closeEmphasisDialog();
    });
  }

  // -------------------------------------------------------------------------
  // Multi-User Real-Time Synchronization Hook (called from socket.js)
  // -------------------------------------------------------------------------
  function onEmphasisLiveStateUpdate(state)
  {
    if (!modalOpen || !modalTarget) return;

    const TE = getTE();
    if (!TE) return;

    const modalKey = getTargetKey(modalTarget);
    const liveKey = (state && state.status === 'live' && state.type !== 'none') ? getTargetKey(state) : null;

    if (modalKey && liveKey && modalKey === liveKey)
    {
      wasLiveWhenOpened = true;
      remoteSlideChangedTo = null;
      if (!isPainting)
      {
        loadEmphasisIntoLocal(state.emphasis, totalWordCount);
        renderModalContents();
      }
    }
    else if (wasLiveWhenOpened)
    {
      // Another presenter moved to a different slide or cleared screen
      remoteSlideChangedTo = (state && state.status === 'live' && state.type !== 'none') ? state : null;
      renderModalContents();
    }
  }

  // -------------------------------------------------------------------------
  // Event Delegation for Right-Click (Desktop) & Long-Press (Mobile/Touch)
  // -------------------------------------------------------------------------
  function isEligibleTriggerTarget(el)
  {
    if (!el || !el.closest) return false;
    if (el.closest('#live-indicator-pill')) return true;
    const card = el.closest('.slide-card');
    if (!card) return false;
    return Boolean(
      card.closest('#slide-deck-songs') ||
      card.closest('#slide-deck-bible') ||
      card.closest('#bible-search-tab-results-list') ||
      card.closest('#recents-timeline-list')
    );
  }

  function clearLongPressTimer()
  {
    if (longPressTimer)
    {
      clearTimeout(longPressTimer);
      longPressTimer = null;
    }
  }

  function initEmphasis()
  {
    if (isInitialized) return;
    isInitialized = true;

    contextMenuEl = document.getElementById('emphasis-context-menu');
    dialogEl = document.getElementById('emphasis-focus-dialog');

    if (contextMenuEl)
    {
      contextMenuEl.addEventListener('click', (e) =>
      {
        const btn = e.target.closest('[data-em-action]');
        if (!btn) return;
        e.stopPropagation();
        handleContextMenuAction(btn.getAttribute('data-em-action'));
      });
    }

    // Desktop right-click
    document.addEventListener('contextmenu', (e) =>
    {
      if (!isEligibleTriggerTarget(e.target)) return;
      const target = resolveTargetFromElement(e.target);
      if (!target) return;
      e.preventDefault();
      e.stopPropagation();
      openContextMenu(target, e.clientX, e.clientY);
    });

    // Mobile / Tablet long-press (~450ms)
    document.addEventListener('touchstart', (e) =>
    {
      clearLongPressTimer();
      if (!e.touches || e.touches.length !== 1) return;
      if (!isEligibleTriggerTarget(e.target)) return;

      const touch = e.touches[0];
      const startTarget = e.target;
      longPressStartX = touch.clientX;
      longPressStartY = touch.clientY;

      longPressTimer = setTimeout(() =>
      {
        longPressTimer = null;
        const resolved = resolveTargetFromElement(startTarget);
        if (!resolved) return;
        suppressClickUntil = Date.now() + 450;
        try
        {
          if (navigator.vibrate) navigator.vibrate(15);
        }
        catch (err) {}
        openContextMenu(resolved, longPressStartX, longPressStartY);
      }, LONG_PRESS_MS);
    }, { passive: true });

    document.addEventListener('touchmove', (e) =>
    {
      if (!longPressTimer || !e.touches || e.touches.length !== 1) return;
      const dx = Math.abs(e.touches[0].clientX - longPressStartX);
      const dy = Math.abs(e.touches[0].clientY - longPressStartY);
      if (dx > LONG_PRESS_MOVE_TOLERANCE || dy > LONG_PRESS_MOVE_TOLERANCE)
      {
        clearLongPressTimer();
      }
    }, { passive: true });

    document.addEventListener('touchend', clearLongPressTimer, { passive: true });
    document.addEventListener('touchcancel', clearLongPressTimer, { passive: true });

    // Suppress click immediately following a long-press trigger
    document.addEventListener('click', (e) =>
    {
      if (Date.now() < suppressClickUntil)
      {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      if (contextMenuEl && contextMenuEl.style.display !== 'none')
      {
        if (!contextMenuEl.contains(e.target))
        {
          closeContextMenu();
        }
      }
    }, true);

    // Close menu on scroll or window resize
    window.addEventListener('scroll', closeContextMenu, true);
    window.addEventListener('resize', closeContextMenu);
    window.addEventListener('keydown', (e) =>
    {
      if (e.key === 'Escape')
      {
        if (contextMenuEl && contextMenuEl.style.display !== 'none')
        {
          closeContextMenu();
        }
        else if (modalOpen)
        {
          closeEmphasisDialog();
        }
      }
    });

    bindModalEvents();
  }

  window.initEmphasis = initEmphasis;
  window.openEmphasisDialog = openEmphasisDialog;
  window.onEmphasisLiveStateUpdate = onEmphasisLiveStateUpdate;
})();
