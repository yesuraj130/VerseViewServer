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
  let manageDialogEl = null;
  let manageOpen = false;
  let manageFetchId = 0;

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
  let activeStyle = {
    color: 'blue',
    fg: null,
    bold: false,
    italic: false,
    underline: false
  };
  let openColorPicker = null; // 'bg' | 'fg' | null
  let localPartial = null;      // { start, end } | null
  let localHighlights = new Map(); // wordIndex -> normalized style object
  let partialAnchorIdx = null;
  let totalWordCount = 0;
  let wasLiveWhenOpened = false;
  let remoteSlideChangedTo = null; // liveState when another presenter switched away

  // Pointer drag painting state (Highlight mode)
  let isPainting = false;
  let paintAction = 'add'; // 'add' | 'remove'
  let paintTouched = false;
  let lastPaintedWordIdx = -1;
  let touchTapState = null;
  let hlSelectMode = 'tap'; // 'tap' | 'range'
  let hlRangeAnchorIdx = null;

  // Server-synced in-memory session emphasis map: { [slideKey]: emphasis }
  let sessionEmphasisMap = {};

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

  function getSavedEmphasisForKey(key)
  {
    if (!key || !sessionEmphasisMap) return null;
    const emph = sessionEmphasisMap[key] || null;
    const TE = getTE();
    return (emph && TE && TE.hasEmphasis(emph)) ? emph : null;
  }

  function getSavedEmphasisCount()
  {
    if (!sessionEmphasisMap || typeof sessionEmphasisMap !== 'object') return 0;
    return Object.keys(sessionEmphasisMap).length;
  }

  function getEffectiveEmphasisForTarget(target)
  {
    const key = getTargetKey(target);
    const saved = getSavedEmphasisForKey(key);
    if (saved) return saved;
    if (isTargetCurrentlyLive(target))
    {
      const live = getCurrentLiveState();
      const TE = getTE();
      if (live && live.emphasis && TE && TE.hasEmphasis(live.emphasis))
      {
        return live.emphasis;
      }
    }
    return null;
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
        const style = TE.normalizeStyle(r);
        if (!style) return;
        for (let w = r.start; w <= r.end; w++)
        {
          localHighlights.set(w, { ...style });
        }
      });
    }
  }

  function emitEmphasisUpdate(target, emphasis)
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
    if (!targetKey) return false;
    window.socket.emit('action:emphasis', {
      targetKey,
      emphasis: emphasis || null
    });
    return true;
  }

  function emitClearAllEmphasis()
  {
    if (typeof window.isServerConnected === 'function' && !window.isServerConnected())
    {
      if (typeof window.showOfflineToast === 'function')
      {
        window.showOfflineToast('Offline — clear all focus ignored');
      }
      return false;
    }
    if (!window.socket || !window.socket.connected)
    {
      if (typeof window.showOfflineToast === 'function')
      {
        window.showOfflineToast('Offline — clear all focus ignored');
      }
      return false;
    }

    window.socket.emit('action:emphasis:clear-all');
    return true;
  }

  function updateClearAllTopButton()
  {
    const btn = document.getElementById('btn-clear-all-emphasis');
    const countEl = document.getElementById('clear-all-emphasis-count');
    if (!btn) return;
    const count = getSavedEmphasisCount();
    if (count > 0)
    {
      btn.style.display = 'inline-flex';
      btn.title = `Clear All Saved Highlights & Partial Focus (${count})`;
      if (countEl) countEl.textContent = String(count);
    }
    else
    {
      btn.style.display = 'none';
      if (countEl) countEl.textContent = '0';
    }
  }

  function applyEmphasisPreviewToCard(card, deckType)
  {
    const TE = getTE();
    if (!TE || !card || !card._vvEmphasisSource) return;

    const src = card._vvEmphasisSource;
    if (isTableTarget(src)) return;

    const contentEl = (deckType === 'bible-search' || deckType === 'recent-bible')
      ? card.querySelector('.bible-slide-text')
      : (deckType === 'recent-song')
        ? card.querySelector('.slide-card-snippet-content')
        : card.querySelector('.slide-card-content');
    if (!contentEl) return;

    const emph = getEffectiveEmphasisForTarget(src);
    if (emph && TE.hasEmphasis(emph))
    {
      if (contentEl._vvOrigHtml === undefined)
      {
        contentEl._vvOrigHtml = contentEl.innerHTML;
      }

      const previewLines = TE.renderPresenterPreviewLines(src.lines || [], emph);
      if (deckType === 'song' || deckType === 'recent-song')
      {
        contentEl.innerHTML = previewLines.map((line) => (
          line ? `<div>${line}</div>` : `<div class="slide-line-gap">&nbsp;</div>`
        )).join('');
      }
      else if (deckType === 'bible-chapter')
      {
        const vNum = src.verseInfo ? src.verseInfo.verseNum : '';
        const verseHtml = previewLines.filter(Boolean).join(' ');
        contentEl.innerHTML = `<span class="verse-number">${TE.escapeHtml(String(vNum))}</span>${verseHtml}`;
      }
      else if (deckType === 'bible-search' || deckType === 'recent-bible')
      {
        contentEl.innerHTML = previewLines.filter(Boolean).join(' ');
      }
      card.classList.add('has-emphasis');
    }
    else
    {
      if (contentEl._vvOrigHtml !== undefined)
      {
        contentEl.innerHTML = contentEl._vvOrigHtml;
        delete contentEl._vvOrigHtml;
      }
      card.classList.remove('has-emphasis');
    }
  }

  function refreshDeckEmphasisPreviews()
  {
    const decks = [
      { id: 'slide-deck-songs', type: 'song' },
      { id: 'slide-deck-bible', type: 'bible-chapter' },
      { id: 'bible-search-tab-results-list', type: 'bible-search' },
      { id: 'slide-deck-queue', type: 'auto' },
      { id: 'recents-timeline-list', type: 'recent-auto' }
    ];

    for (let i = 0; i < decks.length; i++)
    {
      const container = document.getElementById(decks[i].id);
      if (!container) continue;
      const cards = container.querySelectorAll('.slide-card');
      for (let j = 0; j < cards.length; j++)
      {
        const card = cards[j];
        let deckType = decks[i].type;
        if (deckType === 'auto')
        {
          deckType = (card._vvEmphasisSource && card._vvEmphasisSource.type === 'bible')
            ? 'bible-chapter'
            : 'song';
        }
        else if (deckType === 'recent-auto')
        {
          deckType = (card._vvEmphasisSource && card._vvEmphasisSource.type === 'bible')
            ? 'recent-bible'
            : 'recent-song';
        }
        applyEmphasisPreviewToCard(card, deckType);
      }
    }
  }

  // -------------------------------------------------------------------------
  // Resolve Target Slide/Verse from DOM Element
  // -------------------------------------------------------------------------
  function resolveTargetFromElement(el)
  {
    if (!el) return null;

    // Slide Cards (Songs, Bible Chapter, Bible Search, Recents)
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

    // Left-pane Song List item (for "Add to Queue")
    const songRow = el.closest ? el.closest('.song-searchresult') : null;
    if (songRow && songRow.closest('#song-list-container'))
    {
      const songId = Number(songRow.getAttribute('data-id'));
      if (songId)
      {
        const songObj = (typeof songsCache !== 'undefined' && Array.isArray(songsCache))
          ? songsCache.find(s => Number(s.id) === songId)
          : null;
        const nameEl = songRow.querySelector('.song-searchresult-name');
        const previewEl = songRow.querySelector('.song-searchresult-previewfirstline');
        return {
          type: 'song-item',
          songId,
          title: (songObj && songObj.name) || (nameEl ? nameEl.textContent.trim() : `Song #${songId}`),
          subtitle: (songObj && songObj.firstLine) || (previewEl ? previewEl.textContent.trim() : ''),
          font: (songObj && songObj.font) || ''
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
    contextMenuEl.style.display = 'none';
    menuTarget = null;
  }

  function openContextMenu(target, clientX, clientY)
  {
    if (!contextMenuEl || !target) return;
    menuTarget = target;

    const isSongListItem = target.type === 'song-item';
    const isLive = !isSongListItem && isTargetCurrentlyLive(target);
    const TE = getTE();
    const activeEmph = isSongListItem ? null : getEffectiveEmphasisForTarget(target);
    const hasHl = Boolean(activeEmph && Array.isArray(activeEmph.highlights) && activeEmph.highlights.length > 0);
    const hasPartial = Boolean(activeEmph && activeEmph.partial);
    const totalSavedCount = getSavedEmphasisCount();
    const isTable = !isSongListItem && isTableTarget(target);

    const safeTitle = TE ? TE.escapeHtml(target.title || 'Slide') : (target.title || 'Slide');

    let html = `
      <div class="em-ctx-header">
        <span class="em-ctx-title" title="${safeTitle}">${safeTitle}</span>
        ${isLive ? '<span class="em-ctx-live-tag">LIVE</span>' : ''}
      </div>
    `;

    if (isSongListItem)
    {
      html += `
        <button type="button" class="em-ctx-item" data-em-action="add-to-queue">
          <span class="em-ctx-icon">+</span>
          <span>Add to Queue</span>
        </button>
      `;
    }
    else
    {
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

        if (hasHl || hasPartial)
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
              <button type="button" class="em-ctx-item em-ctx-item-danger" data-em-action="clear-slide">
                <span class="em-ctx-icon">↺</span>
                <span>Clear Slide Focus</span>
              </button>
            `;
          }
        }
      }

      if (typeof window.addTargetToQueue === 'function' && (target.type === 'song' || target.type === 'bible'))
      {
        html += `<div class="em-ctx-divider"></div>`;
        html += `
          <button type="button" class="em-ctx-item" data-em-action="add-to-queue">
            <span class="em-ctx-icon">+</span>
            <span>Add to Queue</span>
          </button>
        `;
      }

      if (totalSavedCount > 0)
      {
        html += `<div class="em-ctx-divider"></div>`;
        html += `
          <button type="button" class="em-ctx-item em-ctx-item-danger" data-em-action="clear-all-session">
            <span class="em-ctx-icon">⌫</span>
            <span>Clear All Focus (${totalSavedCount})</span>
          </button>
        `;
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
  }

  function handleContextMenuAction(action)
  {
    const target = menuTarget;
    closeContextMenu();
    if (!target) return;

    const activeEmph = getEffectiveEmphasisForTarget(target);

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
      emitEmphasisUpdate(target, next);
    }
    else if (action === 'clear-partial')
    {
      const next = (activeEmph && Array.isArray(activeEmph.highlights) && activeEmph.highlights.length > 0)
        ? { partial: null, highlights: activeEmph.highlights }
        : null;
      emitEmphasisUpdate(target, next);
    }
    else if (action === 'clear-slide' || action === 'clear-all')
    {
      emitEmphasisUpdate(target, null);
    }
    else if (action === 'clear-all-session')
    {
      openManageEmphasisDialog();
    }
    else if (action === 'add-to-queue')
    {
      if (typeof window.addTargetToQueue === 'function')
      {
        window.addTargetToQueue(target);
      }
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

    const existingEmph = getEffectiveEmphasisForTarget(target);
    loadEmphasisIntoLocal(existingEmph, totalWordCount);

    modalOpen = true;
    dialogEl.style.display = 'flex';
    renderModalContents();
    const dialogBody = dialogEl.querySelector('.em-dialog-body');
    if (dialogBody) dialogBody.scrollTop = 0;

    if (window.DialogBackManager)
    {
      window.DialogBackManager.push('emphasis-focus-dialog', closeEmphasisDialog);
    }
  }

  let applyFeedbackTimer = null;

  function clearApplyFeedback()
  {
    if (applyFeedbackTimer)
    {
      clearTimeout(applyFeedbackTimer);
      applyFeedbackTimer = null;
    }
    const btnApplyFocus = document.getElementById('em-btn-apply-focus');
    if (btnApplyFocus) btnApplyFocus.textContent = 'Apply';
  }

  function closeEmphasisDialog()
  {
    if (!dialogEl) return;
    const wasOpen = modalOpen;
    modalOpen = false;
    isPainting = false;
    touchTapState = null;
    partialAnchorIdx = null;
    hlRangeAnchorIdx = null;
    openColorPicker = null;
    remoteSlideChangedTo = null;
    updateColorPickerMenusVisibility();
    clearApplyFeedback();
    dialogEl.style.display = 'none';
    if (wasOpen && window.DialogBackManager)
    {
      window.DialogBackManager.pop('emphasis-focus-dialog');
    }
  }

  function updateColorPickerMenusVisibility()
  {
    const bgMenu = document.getElementById('em-bg-picker-menu');
    const fgMenu = document.getElementById('em-fg-picker-menu');
    const bgBtn = document.getElementById('em-bg-picker-btn');
    const fgBtn = document.getElementById('em-fg-picker-btn');
    const bgOpen = openColorPicker === 'bg';
    const fgOpen = openColorPicker === 'fg';
    if (bgMenu) bgMenu.style.display = bgOpen ? 'grid' : 'none';
    if (fgMenu) fgMenu.style.display = fgOpen ? 'grid' : 'none';
    if (bgBtn) bgBtn.setAttribute('aria-expanded', bgOpen ? 'true' : 'false');
    if (fgBtn) fgBtn.setAttribute('aria-expanded', fgOpen ? 'true' : 'false');
  }

  function buildColorPickerMenus()
  {
    const TE = getTE();
    if (!TE) return;

    const bgMenu = document.getElementById('em-bg-picker-menu');
    if (bgMenu)
    {
      let html = `<button type="button" class="em-picker-option is-none" data-bg="" role="menuitem" title="No background">
        <span class="em-picker-option-swatch is-none"></span>
        <span class="em-picker-option-label">None</span>
      </button>`;
      TE.COLOR_PALETTE.forEach((c) =>
      {
        const sw = c.swatch || c.bg;
        const borderCls = c.id === 'white' ? ' is-light' : '';
        html += `<button type="button" class="em-picker-option" data-bg="${TE.escapeHtml(c.id)}" role="menuitem" title="${TE.escapeHtml(c.label)}">
          <span class="em-picker-option-swatch${borderCls}" style="background-color: ${sw};"></span>
          <span class="em-picker-option-label">${TE.escapeHtml(c.label)}</span>
        </button>`;
      });
      bgMenu.innerHTML = html;
      bgMenu.querySelectorAll('.em-picker-option').forEach((btn) =>
      {
        btn.addEventListener('click', (e) =>
        {
          e.stopPropagation();
          const val = btn.getAttribute('data-bg');
          activeStyle.color = val ? val : null;
          openColorPicker = null;
          updateColorPickerMenusVisibility();
          renderModalContents();
        });
      });
    }

    const fgMenu = document.getElementById('em-fg-picker-menu');
    if (fgMenu)
    {
      let html = `<button type="button" class="em-picker-option is-none" data-fg="" role="menuitem" title="Default text color (white)">
        <span class="em-picker-option-swatch is-default-fg">A</span>
        <span class="em-picker-option-label">Default</span>
      </button>`;
      TE.FG_COLOR_PALETTE.forEach((c) =>
      {
        const darkBgCls = c.id === 'black' ? ' is-dark-text' : '';
        html += `<button type="button" class="em-picker-option" data-fg="${TE.escapeHtml(c.id)}" role="menuitem" title="${TE.escapeHtml(c.label)}">
          <span class="em-picker-option-swatch is-fg${darkBgCls}" style="color: ${c.color};">A</span>
          <span class="em-picker-option-label">${TE.escapeHtml(c.label)}</span>
        </button>`;
      });
      fgMenu.innerHTML = html;
      fgMenu.querySelectorAll('.em-picker-option').forEach((btn) =>
      {
        btn.addEventListener('click', (e) =>
        {
          e.stopPropagation();
          const val = btn.getAttribute('data-fg');
          activeStyle.fg = val ? val : null;
          openColorPicker = null;
          updateColorPickerMenusVisibility();
          renderModalContents();
        });
      });
    }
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

    // BG & FG picker trigger states + active swatch markers
    const bgSwatchEl = document.getElementById('em-bg-picker-swatch');
    const bgLabelEl = document.getElementById('em-bg-picker-label');
    if (activeStyle.color)
    {
      const foundBg = TE.COLOR_PALETTE.find((c) => c.id === activeStyle.color);
      if (bgSwatchEl)
      {
        bgSwatchEl.className = activeStyle.color === 'white' ? 'em-picker-swatch is-light' : 'em-picker-swatch';
        bgSwatchEl.style.backgroundColor = foundBg ? (foundBg.swatch || foundBg.bg) : '';
      }
      if (bgLabelEl) bgLabelEl.textContent = foundBg ? foundBg.label : activeStyle.color;
    }
    else
    {
      if (bgSwatchEl)
      {
        bgSwatchEl.className = 'em-picker-swatch is-none';
        bgSwatchEl.style.backgroundColor = '';
      }
      if (bgLabelEl) bgLabelEl.textContent = 'None';
    }

    const fgSwatchEl = document.getElementById('em-fg-picker-swatch');
    const fgLabelEl = document.getElementById('em-fg-picker-label');
    if (activeStyle.fg)
    {
      const foundFg = TE.FG_COLOR_PALETTE.find((c) => c.id === activeStyle.fg);
      if (fgSwatchEl)
      {
        fgSwatchEl.className = activeStyle.fg === 'black' ? 'em-picker-swatch is-fg is-dark-text' : 'em-picker-swatch is-fg';
        fgSwatchEl.style.color = foundFg ? foundFg.color : '#ffffff';
      }
      if (fgLabelEl) fgLabelEl.textContent = foundFg ? foundFg.label : activeStyle.fg;
    }
    else
    {
      if (fgSwatchEl)
      {
        fgSwatchEl.className = 'em-picker-swatch is-default';
        fgSwatchEl.style.color = '';
      }
      if (fgLabelEl) fgLabelEl.textContent = 'Default';
    }

    const bgMenu = document.getElementById('em-bg-picker-menu');
    if (bgMenu)
    {
      const curBg = activeStyle.color || '';
      bgMenu.querySelectorAll('.em-picker-option').forEach((btn) =>
      {
        btn.classList.toggle('active', (btn.getAttribute('data-bg') || '') === curBg);
      });
    }
    const fgMenu = document.getElementById('em-fg-picker-menu');
    if (fgMenu)
    {
      const curFg = activeStyle.fg || '';
      fgMenu.querySelectorAll('.em-picker-option').forEach((btn) =>
      {
        btn.classList.toggle('active', (btn.getAttribute('data-fg') || '') === curFg);
      });
    }

    // Bold / Italic / Underline toggle states
    const btnBold = document.getElementById('em-style-bold');
    const btnItalic = document.getElementById('em-style-italic');
    const btnUnderline = document.getElementById('em-style-underline');
    if (btnBold)
    {
      btnBold.classList.toggle('active', Boolean(activeStyle.bold));
      btnBold.setAttribute('aria-pressed', activeStyle.bold ? 'true' : 'false');
    }
    if (btnItalic)
    {
      btnItalic.classList.toggle('active', Boolean(activeStyle.italic));
      btnItalic.setAttribute('aria-pressed', activeStyle.italic ? 'true' : 'false');
    }
    if (btnUnderline)
    {
      btnUnderline.classList.toggle('active', Boolean(activeStyle.underline));
      btnUnderline.setAttribute('aria-pressed', activeStyle.underline ? 'true' : 'false');
    }
    updateColorPickerMenusVisibility();

    if (btnClearHl) btnClearHl.disabled = hlCount === 0;
    if (btnResetFull) btnResetFull.disabled = !localPartial && partialAnchorIdx === null;
    if (btnUseHlForPartial) btnUseHlForPartial.disabled = hlCount === 0;
    if (btnClearAll) btnClearAll.disabled = (hlCount === 0 && !localPartial && partialAnchorIdx === null && hlRangeAnchorIdx === null);

    // Highlight Tap / Range toggle buttons & hint
    const btnHlTap = document.getElementById('em-hl-mode-tap');
    const btnHlRange = document.getElementById('em-hl-mode-range');
    const hlRangeHintEl = document.getElementById('em-hl-range-hint');
    if (btnHlTap) btnHlTap.classList.toggle('active', hlSelectMode === 'tap');
    if (btnHlRange) btnHlRange.classList.toggle('active', hlSelectMode === 'range');
    if (hlRangeHintEl)
    {
      if (modalMode === 'highlight' && hlSelectMode === 'range')
      {
        hlRangeHintEl.style.display = 'block';
        if (hlRangeAnchorIdx !== null)
        {
          hlRangeHintEl.textContent = 'Now tap the ending word to highlight/clear the range (or tap the same word again).';
          hlRangeHintEl.classList.add('is-picking');
        }
        else
        {
          hlRangeHintEl.textContent = 'Range mode: tap start word, then end word to highlight or clear the span.';
          hlRangeHintEl.classList.remove('is-picking');
        }
      }
      else
      {
        hlRangeHintEl.style.display = 'none';
        hlRangeHintEl.classList.remove('is-picking');
      }
    }

    // Save & Go Live button: visible only when editing a slide that is NOT currently live
    const btnSaveAndLive = document.getElementById('em-btn-save-and-live');
    if (btnSaveAndLive)
    {
      btnSaveAndLive.style.display = isLive ? 'none' : 'inline-flex';
    }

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
        const hlStyle = localHighlights.get(idx);
        if (hlStyle)
        {
          classes.push(...TE.getStyleClasses(hlStyle, 'em-word-hl'));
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
        if (partialAnchorIdx === idx || hlRangeAnchorIdx === idx)
        {
          classes.push('em-partial-anchor');
        }

        lineHtml += `<span class="${classes.join(' ')}" data-word-idx="${idx}">${TE.escapeHtml(tok.text)}</span>`;
      }

      html += `<div class="em-word-line">${lineHtml}</div>`;
    }

    const dialogBody = dialogEl ? dialogEl.querySelector('.em-dialog-body') : null;
    const prevScrollTop = dialogBody ? dialogBody.scrollTop : 0;
    canvas.innerHTML = html;
    if (dialogBody) dialogBody.scrollTop = prevScrollTop;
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
    const TE = getTE();
    if (!TE || wordIdx < 0 || wordIdx >= totalWordCount) return;
    if (wordIdx === lastPaintedWordIdx) return;
    lastPaintedWordIdx = wordIdx;

    const normActive = TE.normalizeStyle(activeStyle);
    if (paintAction === 'remove' || !normActive)
    {
      if (localHighlights.has(wordIdx))
      {
        localHighlights.delete(wordIdx);
        paintTouched = true;
      }
    }
    else
    {
      if (!TE.stylesEqual(localHighlights.get(wordIdx), normActive))
      {
        localHighlights.set(wordIdx, { ...normActive });
        paintTouched = true;
      }
    }

    renderModalContents();
  }

  function handleHighlightRangeTap(wordIdx)
  {
    const TE = getTE();
    if (!TE || wordIdx < 0 || wordIdx >= totalWordCount) return;

    if (hlRangeAnchorIdx === null)
    {
      hlRangeAnchorIdx = wordIdx;
      renderModalContents();
      return;
    }

    const start = Math.min(hlRangeAnchorIdx, wordIdx);
    const end = Math.max(hlRangeAnchorIdx, wordIdx);
    const normActive = TE.normalizeStyle(activeStyle);
    const activeKey = normActive ? TE.getStyleKey(normActive) : '';
    const shouldRemove = !activeKey || (
      TE.getStyleKey(localHighlights.get(hlRangeAnchorIdx)) === activeKey &&
      TE.getStyleKey(localHighlights.get(wordIdx)) === activeKey
    );
    hlRangeAnchorIdx = null;

    for (let i = start; i <= end; i++)
    {
      if (shouldRemove)
      {
        localHighlights.delete(i);
      }
      else
      {
        localHighlights.set(i, { ...normActive });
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

        // On touch devices, allow native vertical scrolling and only toggle on tap if finger did not scroll
        if (e.pointerType === 'touch')
        {
          touchTapState = {
            pointerId: e.pointerId,
            wordIdx,
            startX: e.clientX,
            startY: e.clientY,
            moved: false
          };
          return;
        }

        e.preventDefault();

        if (modalMode === 'partial')
        {
          handlePartialWordTap(wordIdx);
          return;
        }

        if (hlSelectMode === 'range')
        {
          handleHighlightRangeTap(wordIdx);
          return;
        }

        // Highlight mode (mouse/pen): drag-to-paint or click-to-toggle
        const TE = getTE();
        const activeKey = TE ? TE.getStyleKey(activeStyle) : '';
        isPainting = true;
        paintTouched = false;
        lastPaintedWordIdx = -1;
        paintAction = (!activeKey || (TE && TE.getStyleKey(localHighlights.get(wordIdx)) === activeKey)) ? 'remove' : 'add';
        applyPaintToWord(wordIdx);
      });

      window.addEventListener('pointermove', (e) =>
      {
        if (touchTapState && e.pointerId === touchTapState.pointerId)
        {
          if (Math.hypot(e.clientX - touchTapState.startX, e.clientY - touchTapState.startY) > 10)
          {
            touchTapState.moved = true;
          }
          return;
        }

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
        paintTouched = false;
      };

      window.addEventListener('pointerup', (e) =>
      {
        if (touchTapState && e.pointerId === touchTapState.pointerId)
        {
          const tap = touchTapState;
          touchTapState = null;
          if (!tap.moved && modalOpen)
          {
            if (modalMode === 'partial')
            {
              handlePartialWordTap(tap.wordIdx);
            }
            else if (hlSelectMode === 'range')
            {
              handleHighlightRangeTap(tap.wordIdx);
            }
            else
            {
              const TE = getTE();
              const activeKey = TE ? TE.getStyleKey(activeStyle) : '';
              paintAction = (!activeKey || (TE && TE.getStyleKey(localHighlights.get(tap.wordIdx)) === activeKey)) ? 'remove' : 'add';
              lastPaintedWordIdx = -1;
              applyPaintToWord(tap.wordIdx);
            }
          }
          return;
        }
        finishPainting();
      });

      window.addEventListener('pointercancel', (e) =>
      {
        if (touchTapState && e.pointerId === touchTapState.pointerId)
        {
          touchTapState = null;
        }
        finishPainting();
      });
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
        openColorPicker = null;
        renderModalContents();
      });
    }
    if (tabPartial)
    {
      tabPartial.addEventListener('click', () =>
      {
        modalMode = 'partial';
        hlRangeAnchorIdx = null;
        openColorPicker = null;
        renderModalContents();
      });
    }

    // Highlight Selection Mode Toggle (Tap vs Range)
    const btnHlTap = document.getElementById('em-hl-mode-tap');
    const btnHlRange = document.getElementById('em-hl-mode-range');
    if (btnHlTap)
    {
      btnHlTap.addEventListener('click', () =>
      {
        hlSelectMode = 'tap';
        hlRangeAnchorIdx = null;
        renderModalContents();
      });
    }
    if (btnHlRange)
    {
      btnHlRange.addEventListener('click', () =>
      {
        hlSelectMode = 'range';
        hlRangeAnchorIdx = null;
        renderModalContents();
      });
    }

    // BG & FG Dropdown Color Pickers
    buildColorPickerMenus();

    const bgPickerBtn = document.getElementById('em-bg-picker-btn');
    const fgPickerBtn = document.getElementById('em-fg-picker-btn');
    if (bgPickerBtn)
    {
      bgPickerBtn.addEventListener('click', (e) =>
      {
        e.stopPropagation();
        openColorPicker = openColorPicker === 'bg' ? null : 'bg';
        updateColorPickerMenusVisibility();
      });
    }
    if (fgPickerBtn)
    {
      fgPickerBtn.addEventListener('click', (e) =>
      {
        e.stopPropagation();
        openColorPicker = openColorPicker === 'fg' ? null : 'fg';
        updateColorPickerMenusVisibility();
      });
    }

    dialogEl.addEventListener('click', (e) =>
    {
      if (openColorPicker && !e.target.closest('.em-color-picker'))
      {
        openColorPicker = null;
        updateColorPickerMenusVisibility();
      }
    });

    // Independent Bold / Italic / Underline Toggles
    const btnBold = document.getElementById('em-style-bold');
    const btnItalic = document.getElementById('em-style-italic');
    const btnUnderline = document.getElementById('em-style-underline');
    if (btnBold)
    {
      btnBold.addEventListener('click', () =>
      {
        activeStyle.bold = !activeStyle.bold;
        renderModalContents();
      });
    }
    if (btnItalic)
    {
      btnItalic.addEventListener('click', () =>
      {
        activeStyle.italic = !activeStyle.italic;
        renderModalContents();
      });
    }
    if (btnUnderline)
    {
      btnUnderline.addEventListener('click', () =>
      {
        activeStyle.underline = !activeStyle.underline;
        renderModalContents();
      });
    }

    // Clear Highlights
    const btnClearHl = document.getElementById('em-btn-clear-hl');
    if (btnClearHl)
    {
      btnClearHl.addEventListener('click', () =>
      {
        localHighlights.clear();
        renderModalContents();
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
        hlRangeAnchorIdx = null;
        renderModalContents();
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

    // Apply Focus (saves & updates live screen if live, keeping dialog open)
    const btnApplyFocus = document.getElementById('em-btn-apply-focus');
    if (btnApplyFocus)
    {
      btnApplyFocus.addEventListener('click', () =>
      {
        if (!modalTarget) return;
        const payload = buildEmphasisPayload();
        const sent = emitEmphasisUpdate(modalTarget, payload);
        if (sent)
        {
          clearApplyFeedback();
          btnApplyFocus.textContent = 'Applied';
          applyFeedbackTimer = setTimeout(() =>
          {
            applyFeedbackTimer = null;
            btnApplyFocus.textContent = 'Apply';
          }, 1100);
        }
      });
    }

    // Save Focus (saves & updates live screen if live, then closes dialog)
    const btnSaveFocus = document.getElementById('em-btn-save-focus');
    if (btnSaveFocus)
    {
      btnSaveFocus.addEventListener('click', () =>
      {
        if (!modalTarget) return;
        const payload = buildEmphasisPayload();
        const sent = emitEmphasisUpdate(modalTarget, payload);
        if (sent)
        {
          closeEmphasisDialog();
        }
      });
    }

    // Save & Go Live (shown when slide is NOT currently live; confirms before projecting live)
    const btnSaveAndLive = document.getElementById('em-btn-save-and-live');
    if (btnSaveAndLive)
    {
      btnSaveAndLive.addEventListener('click', async () =>
      {
        if (!modalTarget) return;
        if (typeof window.isServerConnected === 'function' && !window.isServerConnected())
        {
          if (typeof window.showOfflineToast === 'function')
          {
            window.showOfflineToast('Offline — cannot project live');
          }
          return;
        }
        if (!window.socket || !window.socket.connected)
        {
          if (typeof window.showOfflineToast === 'function')
          {
            window.showOfflineToast('Offline — cannot project live');
          }
          return;
        }

        const confirmed = (typeof window.showPresenterConfirm === 'function')
          ? await window.showPresenterConfirm({
            title: 'Save & Go Live?',
            message: `Save focus changes and project "${modalTarget.title || 'this slide'}" live on screen now?`,
            confirmText: 'Go Live',
            confirmVariant: 'primary'
          })
          : true;

        if (!confirmed || !modalTarget) return;

        const emphasisPayload = buildEmphasisPayload();
        let presentPayload = null;
        if (modalTarget.type === 'song' && modalTarget.songId)
        {
          presentPayload = {
            type: 'song',
            songId: Number(modalTarget.songId),
            slideIndex: Number(modalTarget.slideIndex) || 1,
            emphasis: emphasisPayload
          };
        }
        else if (modalTarget.type === 'bible' && modalTarget.verseInfo)
        {
          presentPayload = {
            type: 'bible',
            verseInfo: { ...modalTarget.verseInfo },
            emphasis: emphasisPayload
          };
        }

        if (presentPayload)
        {
          window.socket.emit('action:present', presentPayload);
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
  // Saved Highlights & Partial Slides Review / Clear All Confirmation Dialog
  // -------------------------------------------------------------------------
  function closeManageEmphasisDialog()
  {
    if (!manageDialogEl) return;
    const wasOpen = manageOpen;
    manageOpen = false;
    manageDialogEl.style.display = 'none';
    if (wasOpen && window.DialogBackManager)
    {
      window.DialogBackManager.pop('emphasis-manage-dialog');
    }
  }

  function renderManageEmphasisItems(items)
  {
    const listEl = document.getElementById('em-manage-list');
    const countBadge = document.getElementById('em-manage-count-badge');
    const confirmBtn = document.getElementById('em-manage-btn-confirm-clear');
    const TE = getTE();
    if (!listEl || !TE) return;

    const safeItems = Array.isArray(items) ? items : [];
    if (countBadge) countBadge.textContent = String(safeItems.length);
    if (confirmBtn)
    {
      confirmBtn.disabled = safeItems.length === 0;
      confirmBtn.textContent = safeItems.length > 0 ? `Clear All (${safeItems.length})` : 'Clear All';
    }

    if (safeItems.length === 0)
    {
      listEl.innerHTML = `<div class="em-manage-empty">No highlighted or partial slides right now.</div>`;
      return;
    }

    let html = '';
    for (let i = 0; i < safeItems.length; i++)
    {
      const item = safeItems[i];
      const safeKey = TE.escapeHtml(item.key || '');
      const safeTitle = TE.escapeHtml(item.title || item.key || 'Slide');
      const isBible = item.type === 'bible';
      const titleClass = isBible ? 'em-manage-card-title is-bible' : 'em-manage-card-title is-song';
      const verHtml = (isBible && item.versionName)
        ? `<span class="em-manage-card-ver">(${TE.escapeHtml(item.versionName)})</span>`
        : '';
      const liveTagHtml = item.isLive
        ? `<span class="em-ctx-live-tag">LIVE</span>`
        : '';

      const previewLines = TE.renderPresenterPreviewLines(item.lines || [], item.emphasis);
      let bodyHtml = '';
      if (isBible)
      {
        const vNum = item.verseInfo && item.verseInfo.verseNum ? item.verseInfo.verseNum : '';
        const verseHtml = previewLines.filter(Boolean).join(' ');
        bodyHtml = vNum
          ? `<span class="verse-number">${TE.escapeHtml(String(vNum))}</span>${verseHtml}`
          : verseHtml;
      }
      else
      {
        bodyHtml = previewLines.map((line) => (
          line ? `<div>${line}</div>` : `<div class="slide-line-gap">&nbsp;</div>`
        )).join('');
      }

      const fontFam = resolveFontFamily(item);
      const cardClass = item.isLive ? 'slide-card live has-emphasis' : 'slide-card has-emphasis';

      html += `
        <div class="${cardClass}" data-em-key="${safeKey}">
          <div class="em-manage-card-header">
            <div class="em-manage-card-title-group">
              <span class="${titleClass}" title="${safeTitle}">${safeTitle}</span>
              ${verHtml}
              ${liveTagHtml}
            </div>
            <div class="em-manage-card-actions">
              <button type="button" class="em-manage-btn-clear-one" data-clear-key="${safeKey}" title="Clear focus from this slide">Clear</button>
            </div>
          </div>
          <div class="slide-card-content" style="font-family: ${fontFam};">${bodyHtml}</div>
        </div>
      `;
    }

    listEl.innerHTML = html;
  }

  async function refreshManageEmphasisDialog()
  {
    if (!manageOpen || !manageDialogEl) return;
    const myFetchId = ++manageFetchId;
    const listEl = document.getElementById('em-manage-list');

    try
    {
      const res = await fetch('/api/emphasis/details');
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      if (!manageOpen || myFetchId !== manageFetchId) return;
      renderManageEmphasisItems(data && Array.isArray(data.items) ? data.items : []);
    }
    catch (err)
    {
      if (!manageOpen || myFetchId !== manageFetchId) return;
      console.warn('Could not load saved emphasis details:', err);
      if (listEl)
      {
        listEl.innerHTML = `<div class="em-manage-empty">Could not load highlighted slides.</div>`;
      }
    }
  }

  function openManageEmphasisDialog()
  {
    if (!manageDialogEl) return;
    const listEl = document.getElementById('em-manage-list');
    const countBadge = document.getElementById('em-manage-count-badge');
    const confirmBtn = document.getElementById('em-manage-btn-confirm-clear');
    const count = getSavedEmphasisCount();

    if (countBadge) countBadge.textContent = String(count);
    if (confirmBtn)
    {
      confirmBtn.disabled = count === 0;
      confirmBtn.textContent = count > 0 ? `Clear All (${count})` : 'Clear All';
    }
    if (listEl)
    {
      listEl.innerHTML = `<div class="em-manage-empty">Loading highlighted slides...</div>`;
    }

    const wasOpen = manageOpen;
    manageOpen = true;
    manageDialogEl.style.display = 'flex';

    if (!wasOpen && window.DialogBackManager)
    {
      window.DialogBackManager.push('emphasis-manage-dialog', closeManageEmphasisDialog);
    }

    refreshManageEmphasisDialog();
  }

  function bindManageDialogEvents()
  {
    if (!manageDialogEl) return;

    const btnClose = document.getElementById('em-manage-btn-close');
    const btnCancel = document.getElementById('em-manage-btn-cancel');
    const btnConfirm = document.getElementById('em-manage-btn-confirm-clear');
    const listEl = document.getElementById('em-manage-list');

    if (btnClose) btnClose.addEventListener('click', closeManageEmphasisDialog);
    if (btnCancel) btnCancel.addEventListener('click', closeManageEmphasisDialog);

    if (btnConfirm)
    {
      btnConfirm.addEventListener('click', () =>
      {
        const sent = emitClearAllEmphasis();
        if (sent)
        {
          closeManageEmphasisDialog();
        }
      });
    }

    if (listEl)
    {
      listEl.addEventListener('click', (e) =>
      {
        const clearBtn = e.target.closest('[data-clear-key]');
        if (!clearBtn) return;
        const targetKey = clearBtn.getAttribute('data-clear-key');
        if (!targetKey) return;

        if (typeof window.isServerConnected === 'function' && !window.isServerConnected())
        {
          if (typeof window.showOfflineToast === 'function')
          {
            window.showOfflineToast('Offline — emphasis update ignored');
          }
          return;
        }
        if (!window.socket || !window.socket.connected)
        {
          if (typeof window.showOfflineToast === 'function')
          {
            window.showOfflineToast('Offline — emphasis update ignored');
          }
          return;
        }

        window.socket.emit('action:emphasis', {
          targetKey,
          emphasis: null
        });
      });
    }

    manageDialogEl.addEventListener('click', (e) =>
    {
      if (e.target === manageDialogEl) closeManageEmphasisDialog();
    });
  }

  // -------------------------------------------------------------------------
  // Multi-User Real-Time Synchronization Hooks (called from socket.js)
  // -------------------------------------------------------------------------
  function onEmphasisMapUpdate(mapObj)
  {
    sessionEmphasisMap = (mapObj && typeof mapObj === 'object') ? { ...mapObj } : {};
    updateClearAllTopButton();
    refreshDeckEmphasisPreviews();

    if (manageOpen)
    {
      if (getSavedEmphasisCount() === 0)
      {
        closeManageEmphasisDialog();
      }
      else
      {
        refreshManageEmphasisDialog();
      }
    }
  }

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
      renderModalContents();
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
    const songRow = el.closest('.song-searchresult');
    if (songRow && songRow.closest('#song-list-container'))
    {
      return true;
    }
    const card = el.closest('.slide-card');
    if (!card) return false;
    return Boolean(
      card.closest('#slide-deck-songs') ||
      card.closest('#slide-deck-bible') ||
      card.closest('#bible-search-tab-results-list') ||
      card.closest('#recents-timeline-list') ||
      card.closest('#slide-deck-queue')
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
    manageDialogEl = document.getElementById('emphasis-manage-dialog');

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
        else if (manageOpen)
        {
          closeManageEmphasisDialog();
        }
        else if (modalOpen)
        {
          closeEmphasisDialog();
        }
      }
    });

    // Top bar conditional Clear All Saved Focus button (opens review/confirm dialog)
    const btnClearAllTop = document.getElementById('btn-clear-all-emphasis');
    if (btnClearAllTop)
    {
      btnClearAllTop.addEventListener('click', () =>
      {
        openManageEmphasisDialog();
      });
    }
    updateClearAllTopButton();

    bindModalEvents();
    bindManageDialogEvents();
  }

  window.initEmphasis = initEmphasis;
  window.openEmphasisDialog = openEmphasisDialog;
  window.openManageEmphasisDialog = openManageEmphasisDialog;
  window.onEmphasisLiveStateUpdate = onEmphasisLiveStateUpdate;
  window.onEmphasisMapUpdate = onEmphasisMapUpdate;
  window.refreshDeckEmphasisPreviews = refreshDeckEmphasisPreviews;
  window.getSavedEmphasisForKey = getSavedEmphasisForKey;
  window.getSavedEmphasisCount = getSavedEmphasisCount;
})();
