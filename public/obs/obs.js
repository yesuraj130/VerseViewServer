// ===========================================================================
// OBS Browser Source Controller (/obs/obs.js)
// Ultra-lightweight, resilient real-time renderer for OBS Studio CEF
// ===========================================================================

// ===========================================================================
// OBS CONFIGURATION (Easy Customization)
// Change margins, font sizes, line heights, spacing, background color & blur here
// ===========================================================================
const CONFIG = {
  // -------------------------------------------------------------------------
  // MODE 1 & 3: FULLSCREEN OVERLAYS (1 = Transparent Centered, 3 = Black Top)
  // -------------------------------------------------------------------------
  fullScreen: {
    minFontSize: 28,             // Minimum font size in pixels (e.g. 24, 28, 36)
    maxFontSize: 140,            // Maximum font size in pixels (e.g. 110, 140, 180)
    lineHeight: 1.35,            // Line height multiplier (e.g. 1.2, 1.35, 1.5)
    lineGap: '0.2em',            // Spacing between lines (e.g. '0.2em' or '12px')
    refFontSize: '1em',          // Bible reference size ('1em' = same as Bible text)
    refMarginBottom: '0.25em',   // Space below the top Bible reference header
    // Outer screen margins / padding:
    paddingTop: '1.5vh',         // Top screen margin
    paddingBottom: '1.5vh',      // Bottom screen margin
    paddingLeft: '2vw',          // Left screen margin
    paddingRight: '2vw'          // Right screen margin
  },

  // -------------------------------------------------------------------------
  // MODE 2: LOWER THIRD / BOTTOM DOCK
  // In OBS, size this source directly (30%, 50%, or 100% height as you prefer).
  // The semi-transparent background hugs ONLY the text area and aligns to bottom.
  // -------------------------------------------------------------------------
  lowerThird: {
    minFontSize: 24,             // Minimum font size in pixels
    maxFontSize: 58,             // Maximum font size in pixels
    lineHeight: 1.35,            // Line height multiplier
    lineGap: '0.2em',            // Spacing between lines
    refFontSize: '1em',          // Bible reference size ('1em' = same as Bible text)
    // Box padding around text:
    paddingTop: '8px',           // Padding above text inside dock
    paddingBottom: '8px',        // Padding below text inside dock
    paddingLeft: '16px',         // Padding left inside dock
    paddingRight: '16px',        // Padding right inside dock
    // Background color & transparency:
    // Examples:
    // 'rgba(10, 15, 29, 0.82)'  -> 82% dark navy/slate
    // 'rgba(0, 0, 0, 0.70)'     -> 70% black
    // 'rgba(0, 0, 0, 0.90)'     -> 90% black
    backgroundColor: 'rgba(10, 15, 29, 0.82)',
    backdropBlur: '12px',        // Glass blur ('0px' to turn off blur)
    borderTop: '1px solid rgba(255, 255, 255, 0.16)', // Top border line ('none' to remove)
  }
};

(function() {
  'use strict';

  // Identify OBS page mode (1, 2, or 3)
  const mode = parseInt(document.body.dataset.obsMode || '1', 10);
  const viewport = document.getElementById('obs-viewport');
  const contentEl = document.getElementById('obs-content');
  const cardEl = document.getElementById('obs-card') || contentEl;

  // Track latest authoritative state
  let lastState = null;
  let lastVisible = false;
  let lastSlideKey = null;
  let crossfadeOverlay = null;
  let crossfadeTimer = null;
  let crossfadeRaf = null;
  let resizeTimeout = null;
  let obsFadeMs = 250;
  let obsCrossfadeMs = 250;

  function applyObsFadeDuration(config) {
    if (!config || typeof config !== 'object') return;
    if (config.fadeDurationMs !== undefined) {
      const parsed = Number(config.fadeDurationMs);
      if (Number.isFinite(parsed)) {
        obsFadeMs = Math.max(0, Math.min(5000, Math.round(parsed)));
        if (document.documentElement && document.documentElement.style) {
          document.documentElement.style.setProperty('--obs-fade-ms', obsFadeMs + 'ms');
        }
        if (config.crossfadeDurationMs === undefined) {
          obsCrossfadeMs = obsFadeMs;
        }
      }
    }
    if (config.crossfadeDurationMs !== undefined) {
      const parsedCross = Number(config.crossfadeDurationMs);
      if (Number.isFinite(parsedCross)) {
        obsCrossfadeMs = Math.max(0, Math.min(5000, Math.round(parsedCross)));
      }
    }
  }

  async function fetchObsFadeSetting() {
    try {
      const res = await fetch('/api/settings', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (data && data.config) {
        applyObsFadeDuration(data.config);
      }
    } catch (e) {
      // Keep default 250ms if settings endpoint is unavailable
    }
  }

  function getObsSlideKey(state) {
    if (!state || state.status === 'clear' || state.status === 'blank' || state.type === 'none') return null;
    if (state.type === 'song' && state.songId) {
      return `song:${Number(state.songId)}:${Math.max(1, Number(state.slideIndex) || 1)}`;
    }
    if (state.type === 'bible' && state.verseInfo) {
      const v = state.verseInfo;
      const ver = String(v.versionId || v.version || 'tamil').replace(/\.db$/i, '').trim().toLowerCase();
      return `bible:${ver}:${Number(v.bookNum) || 1}:${Number(v.chNum) || 1}:${Number(v.verseNum) || 1}`;
    }
    const contentFallback = Array.isArray(state.lines) ? state.lines.join('\n') : (state.rawSlide || '');
    return `${state.type || 'slide'}|${state.title || ''}|${state.reference || ''}|${contentFallback}`;
  }

  function stripObsCloneIds(root) {
    if (!root) return;
    if (root.removeAttribute) root.removeAttribute('id');
    if (root.querySelectorAll) {
      root.querySelectorAll('[id]').forEach(el => el.removeAttribute('id'));
    }
  }

  function cleanupObsCrossfade() {
    if (crossfadeRaf) {
      cancelAnimationFrame(crossfadeRaf);
      crossfadeRaf = null;
    }
    if (crossfadeTimer) {
      clearTimeout(crossfadeTimer);
      crossfadeTimer = null;
    }
    if (crossfadeOverlay && crossfadeOverlay.parentNode) {
      crossfadeOverlay.parentNode.removeChild(crossfadeOverlay);
    }
    crossfadeOverlay = null;
    if (contentEl) {
      contentEl.style.transition = '';
      contentEl.style.opacity = '';
    }
    if (mode === 2 && cardEl) {
      cardEl.style.minHeight = '';
    }
  }

  // Apply JavaScript configuration into CSS variables dynamically
  function applyConfig() {
    const root = document.documentElement;
    if (mode === 1 || mode === 3) {
      const fs = CONFIG.fullScreen;
      root.style.setProperty('--obs-line-height', String(fs.lineHeight));
      root.style.setProperty('--obs-line-gap', fs.lineGap);
      root.style.setProperty('--obs-ref-font-size', fs.refFontSize);
      root.style.setProperty('--obs-ref-margin-bottom', fs.refMarginBottom);
      root.style.setProperty('--obs-fs-padding-top', fs.paddingTop);
      root.style.setProperty('--obs-fs-padding-bottom', fs.paddingBottom);
      root.style.setProperty('--obs-fs-padding-left', fs.paddingLeft);
      root.style.setProperty('--obs-fs-padding-right', fs.paddingRight);
    } else if (mode === 2) {
      const lt = CONFIG.lowerThird;
      root.style.setProperty('--obs-line-height', String(lt.lineHeight));
      root.style.setProperty('--obs-line-gap', lt.lineGap);
      root.style.setProperty('--obs-ref-font-size', lt.refFontSize);
      root.style.setProperty('--obs-dock-bg', lt.backgroundColor);
      root.style.setProperty('--obs-dock-blur', lt.backdropBlur);
      root.style.setProperty('--obs-dock-border-top', lt.borderTop);
      root.style.setProperty('--obs-dock-pad-top', lt.paddingTop);
      root.style.setProperty('--obs-dock-pad-bottom', lt.paddingBottom);
      root.style.setProperty('--obs-dock-pad-left', lt.paddingLeft);
      root.style.setProperty('--obs-dock-pad-right', lt.paddingRight);
    }
  }

  // Connect via direct low-latency WebSocket
  const socket = (typeof io !== 'undefined') ? io({
    transports: ['websocket'],
    autoConnect: true,
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 400,
    reconnectionDelayMax: 1500,
    timeout: 8000
  }) : null;

  // Clean lines helper
  function extractLines(state) {
    if (Array.isArray(state.lines) && state.lines.length > 0) {
      return state.lines;
    }
    if (state.rawSlide) {
      return state.rawSlide.split(/<BR>|\r?\n/i).map(l => l.replace(/<[^>]*>/g, '').trim()).filter(Boolean);
    }
    return [];
  }

  // Get clean Bible reference
  function getBibleRef(state) {
    if (state.title && state.title.trim()) {
      return state.title.trim();
    }
    if (state.reference && state.reference.trim()) {
      return state.reference.trim();
    }
    if (state.verseInfo) {
      const v = state.verseInfo;
      return `Book ${v.bookNum || 1} ${v.chNum || 1}:${v.verseNum || 1}`;
    }
    return '';
  }

  // Combine adjacent short lines into one line depending on OBS client display dimensions
  function combineObsLines(items) {
    if (
      !Array.isArray(items) ||
      items.length < 2 ||
      typeof window.TextEmphasis === 'undefined' ||
      typeof window.TextEmphasis.combineShortLinesForViewport !== 'function'
    ) {
      return items;
    }

    let availW = 0;
    let refFontSize = 0;

    if (mode === 1 || mode === 3) {
      const comp = window.getComputedStyle(viewport);
      const padX = (parseFloat(comp.paddingLeft) || 0) + (parseFloat(comp.paddingRight) || 0);
      const padY = (parseFloat(comp.paddingTop) || 0) + (parseFloat(comp.paddingBottom) || 0);
      availW = Math.max(100, viewport.clientWidth - padX);
      const availH = Math.max(60, viewport.clientHeight - padY);
      const cfg = CONFIG.fullScreen;
      refFontSize = Math.min(cfg.maxFontSize, Math.max(cfg.minFontSize, availH * 0.095));
    } else {
      availW = Math.max(100, window.innerWidth - 32);
      const availH = Math.max(40, window.innerHeight - 16);
      const cfg = CONFIG.lowerThird;
      refFontSize = Math.min(cfg.maxFontSize, Math.max(cfg.minFontSize, availH * 0.24));
    }

    return window.TextEmphasis.combineShortLinesForViewport(items, {
      maxWidth: availW * 0.94,
      fontSize: refFontSize,
      fontFamily: contentEl ? contentEl.style.fontFamily : '',
      fontWeight: '700',
      letterSpacing: '-0.01em'
    });
  }

  function appendObsLineItems(linesWrapper, lines, emphasis, useEmphasis) {
    let rawItems = [];
    if (useEmphasis) {
      const emphasized = window.TextEmphasis.buildEmphasizedOutput(lines, emphasis);
      rawItems = emphasized.htmlLines.map((lineHtml, idx) => ({
        isGap: !lineHtml,
        isHtml: true,
        html: lineHtml || '',
        plain: emphasized.plainLines[idx] || ''
      }));
    } else {
      rawItems = lines.map(lineText => {
        const trimmed = lineText ? lineText.trim() : '';
        return {
          isGap: !trimmed,
          isHtml: false,
          html: '',
          plain: trimmed ? lineText : ''
        };
      });
    }

    const combinedItems = combineObsLines(rawItems);
    combinedItems.forEach(item => {
      const lineEl = document.createElement('div');
      lineEl.className = 'obs-line';
      if (item.isGap) {
        lineEl.innerHTML = '&nbsp;';
        lineEl.classList.add('obs-line-gap');
      } else if (item.isHtml) {
        lineEl.innerHTML = item.html;
      } else {
        lineEl.textContent = item.plain;
      }
      linesWrapper.appendChild(lineEl);
    });
  }

  // Auto-fit font size algorithm for Mode 1 and Mode 3 (Full Screen)
  function autoFitFullScreen(container, content, isSong = false) {
    if (!container || !content) return;
    const cfg = CONFIG.fullScreen;

    const comp = window.getComputedStyle(container);
    const padY = (parseFloat(comp.paddingTop) || 0) + (parseFloat(comp.paddingBottom) || 0);
    const padX = (parseFloat(comp.paddingLeft) || 0) + (parseFloat(comp.paddingRight) || 0);
    const maxH = Math.max(60, container.clientHeight - padY);
    const maxW = Math.max(100, container.clientWidth - padX);
    if (maxH <= 0 || maxW <= 0) return;

    const tableEl = content.querySelector && content.querySelector('.slide-table');
    const lineEls = content.querySelectorAll ? content.querySelectorAll('.obs-line') : [];
    const refEl = content.querySelector ? content.querySelector('.obs-bible-top-ref') : null;
    const hasTable = Boolean(tableEl);

    function fitTopRefSingleLine(maxPx) {
      if (!refEl) return;
      const capPx = Math.max(10, Math.floor(maxPx));
      refEl.style.fontSize = capPx + 'px';
      if (refEl.scrollWidth <= maxW + 1) return;

      let rLow = 10;
      let rHigh = capPx;
      let rBest = rLow;
      while (rLow <= rHigh) {
        const rMid = Math.floor((rLow + rHigh) / 2);
        refEl.style.fontSize = rMid + 'px';
        if (refEl.scrollWidth <= maxW + 1) {
          rBest = rMid;
          rLow = rMid + 1;
        } else {
          rHigh = rMid - 1;
        }
      }
      refEl.style.fontSize = rBest + 'px';
    }

    // For tables, cap maxFontSize at 76px (matching Display output screen)
    // so table cells don't expand excessively, while allowing full range for normal lyrics
    const minSize = hasTable ? 10 : cfg.minFontSize;
    const maxSize = hasTable ? Math.min(cfg.maxFontSize, 76) : cfg.maxFontSize;

    let low = minSize;
    let high = maxSize;
    let best = minSize;

    function applyFontSize(sizePx) {
      const s = sizePx + 'px';
      content.style.fontSize = s;
      if (tableEl) tableEl.style.fontSize = s;
      lineEls.forEach(el => { el.style.fontSize = s; });
      if (refEl) fitTopRefSingleLine(sizePx);
    }

    // Binary search for pixel-perfect font size
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      applyFontSize(mid);

      // Check overflow:
      // Vertical: content exceeds available height, or container has vertical overflow
      const isOverflowH = (content.scrollHeight > maxH + 1) || (container.scrollHeight > container.clientHeight + 1);

      // Horizontal: content or table exceeds available content width, or container has horizontal overflow
      // Allow +2px tolerance for browser subpixel rounding
      const isOverflowW = (content.scrollWidth > maxW + 2) || 
                         (tableEl ? tableEl.scrollWidth > maxW + 2 : false) ||
                         (container.scrollWidth > container.clientWidth + 2);

      const isOverflow = isOverflowH || isOverflowW;

      if (!isOverflow) {
        best = mid;
        low = mid + 1; // Try larger
      } else {
        high = mid - 1; // Try smaller
      }
    }

    applyFontSize(best);

    if (
      isSong &&
      !hasTable &&
      lineEls.length > 0 &&
      typeof window.TextEmphasis !== 'undefined' &&
      typeof window.TextEmphasis.shrinkOrphanWrappedLines === 'function'
    ) {
      window.TextEmphasis.shrinkOrphanWrappedLines(lineEls, {
        maxWidth: maxW,
        orphanMaxRatio: 0.15,
        minScale: 0.80
      });
    }
  }

  // Auto-fit for Mode 2 (Lower Third / Bottom Dock)
  // Aligns to bottom with min and max font size, NO % calculation.
  function autoFitLowerThird(card, content, isSong = false) {
    if (!card || !content) return;
    const cfg = CONFIG.lowerThird;

    const maxH = window.innerHeight - 8;
    if (maxH <= 0) return;

    const tableEl = content.querySelector && content.querySelector('.slide-table');
    const lineEls = content.querySelectorAll ? content.querySelectorAll('.obs-line') : [];
    const hasTable = Boolean(tableEl);
    let low = hasTable ? 10 : cfg.minFontSize;
    let high = cfg.maxFontSize;
    let best = low;

    function applyFontSize(sizePx) {
      const s = sizePx + 'px';
      content.style.fontSize = s;
      if (tableEl) tableEl.style.fontSize = s;
      lineEls.forEach(el => { el.style.fontSize = s; });
    }

    // Binary search between minFontSize and maxFontSize
    while (low <= high) {
      const mid = Math.floor((low + high) / 2);
      applyFontSize(mid);

      // Overflow occurs if text exceeds available window height or unbroken word exceeds width
      const isOverflow = (card.scrollHeight > maxH) || (content.scrollWidth > window.innerWidth - 32);
      if (!isOverflow) {
        best = mid;
        low = mid + 1; // Try larger font
      } else {
        high = mid - 1; // Try smaller font
      }
    }

    applyFontSize(best);

    if (
      isSong &&
      !hasTable &&
      lineEls.length > 0 &&
      typeof window.TextEmphasis !== 'undefined' &&
      typeof window.TextEmphasis.shrinkOrphanWrappedLines === 'function'
    ) {
      window.TextEmphasis.shrinkOrphanWrappedLines(lineEls, {
        maxWidth: content.clientWidth || Math.max(100, window.innerWidth - 32),
        orphanMaxRatio: 0.15,
        minScale: 0.80
      });
    }
  }
  



  // Main Render Routine
  function render(state) {
    if (!state) return;
    lastState = state;

    const prevVisible = lastVisible;
    const prevKey = lastSlideKey;

    // 1. Handle Clear / Blank / None States (fade out existing content)
    if (state.status === 'clear' || state.status === 'blank' || state.type === 'none') {
      cleanupObsCrossfade();
      if (viewport) {
        viewport.classList.remove('obs-visible');
        viewport.classList.add('obs-hidden');
      }
      if (cardEl && cardEl !== viewport && cardEl !== contentEl) {
        cardEl.classList.remove('obs-visible');
        cardEl.classList.add('obs-hidden');
      }
      lastVisible = false;
      lastSlideKey = null;
      return;
    }

    const incomingKey = getObsSlideKey(state);
    const shouldCrossfade = Boolean(obsCrossfadeMs > 0 && prevVisible && prevKey && incomingKey && incomingKey !== prevKey && viewport);
    let ghostOverlay = null;
    let prevDockHeight = 0;

    if (shouldCrossfade) {
      cleanupObsCrossfade();
      if (mode === 2 && cardEl) {
        prevDockHeight = cardEl.offsetHeight || 0;
      }
      const ghostContent = contentEl.cloneNode(true);
      stripObsCloneIds(ghostContent);
      ghostContent.style.transition = 'none';
      ghostContent.style.opacity = '1';

      ghostOverlay = document.createElement('div');
      ghostOverlay.className = 'obs-crossfade-overlay';
      ghostOverlay.style.opacity = '1';
      ghostOverlay.style.transition = 'none';
      ghostOverlay.appendChild(ghostContent);
    } else {
      cleanupObsCrossfade();
    }

    // 2. Make visible (triggers fade-in when transitioning from nil -> slide)
    if (viewport) {
      viewport.classList.remove('obs-hidden');
      viewport.classList.add('obs-visible');
    }
    if (cardEl && cardEl !== viewport && cardEl !== contentEl) {
      cardEl.classList.remove('obs-hidden');
      cardEl.classList.add('obs-visible');
    }

    if (shouldCrossfade) {
      contentEl.style.transition = 'none';
      contentEl.style.opacity = '0';
    }

    const lines = extractLines(state);
    contentEl.innerHTML = '';

    if (state.font) {
      contentEl.style.fontFamily = `"${state.font}", var(--font-obs)`;
    } else {
      contentEl.style.fontFamily = 'var(--font-obs)';
    }

    const useEmphasis = (typeof window.TextEmphasis !== 'undefined') && window.TextEmphasis.hasEmphasis(state.emphasis);

    // 3. Render according to Mode and Type
    if (mode === 1 || mode === 3) {
      // ---------------------------------------------------------------------
      // MODE 1 & 3:
      // For song: only slide text enough.
      // For bible: reference in top line, and content in second onwards.
      // Bible reference has same font size as bible text.
      // ---------------------------------------------------------------------
      if (state.type === 'bible') {
        const refText = getBibleRef(state);
        if (refText) {
          const refEl = document.createElement('div');
          refEl.className = 'obs-bible-top-ref';
          refEl.textContent = refText;
          contentEl.appendChild(refEl);
        }

        const linesWrapper = document.createElement('div');
        linesWrapper.className = 'obs-lines';
        appendObsLineItems(linesWrapper, lines, state.emphasis, useEmphasis);
        contentEl.appendChild(linesWrapper);

        if (state.secondaryBible && state.secondaryBible.text) {
          const secEl = document.createElement('div');
          secEl.className = 'obs-secondary-bible';
          if (state.secondaryBible.font) {
            secEl.style.fontFamily = `"${state.secondaryBible.font}", var(--font-obs)`;
          }
          secEl.textContent = state.secondaryBible.text;
          contentEl.appendChild(secEl);
        }
      } else {
        // Song or other slide: Check for table or plain lines
        const rawSlide = state.rawSlide || (Array.isArray(state.lines) ? state.lines.join('<BR>') : '');
        const hasTable = (typeof window.SlideTable !== 'undefined') && window.SlideTable.isTable(rawSlide);

        const linesWrapper = document.createElement('div');
        linesWrapper.className = 'obs-lines';

        if (hasTable) {
          window.SlideTable.renderSlide(rawSlide, linesWrapper, {
            lineClassName: 'obs-line',
            gapClassName: 'obs-line-gap'
          });
        } else if (lines.length === 0) {
          const empty = document.createElement('div');
          empty.className = 'obs-line';
          empty.innerHTML = '&nbsp;';
          linesWrapper.appendChild(empty);
        } else {
          appendObsLineItems(linesWrapper, lines, state.emphasis, useEmphasis);
        }
        contentEl.appendChild(linesWrapper);
      }

      // Auto fit font size for full page
      autoFitFullScreen(viewport, contentEl, state.type === 'song');

    } else if (mode === 2) {
      // ---------------------------------------------------------------------
      // MODE 2:
      // For song: slide text in bottom dock card.
      // For bible: bibleversetext (reference) in same paragraph!
      // Aligned to bottom, hugs text strictly, no % calculation.
      // ---------------------------------------------------------------------
      if (state.type === 'bible') {
        const refText = getBibleRef(state);

        const p = document.createElement('p');
        p.className = 'obs-bible-paragraph';

        if (useEmphasis) {
          const textSpan = document.createElement('span');
          textSpan.innerHTML = window.TextEmphasis.renderEmphasizedInline(lines, state.emphasis);
          p.appendChild(textSpan);
          p.appendChild(document.createTextNode(' '));
        } else {
          const verseText = lines.join(' ').replace(/\s+/g, ' ').trim();
          const textNode = document.createTextNode(verseText + ' ');
          p.appendChild(textNode);
        }

        if (refText) {
          const refSpan = document.createElement('span');
          refSpan.className = 'obs-bible-inline-ref';
          refSpan.textContent = `(${refText})`;
          p.appendChild(refSpan);
        }

        contentEl.appendChild(p);

        if (state.secondaryBible && state.secondaryBible.text) {
          const secP = document.createElement('p');
          secP.className = 'obs-bible-secondary-paragraph';
          if (state.secondaryBible.font) {
            secP.style.fontFamily = `"${state.secondaryBible.font}", var(--font-obs)`;
          }
          secP.textContent = state.secondaryBible.text;
          contentEl.appendChild(secP);
        }
      } else {
        // Song slide in bottom dock: Check for table or plain lines
        const rawSlide = state.rawSlide || (Array.isArray(state.lines) ? state.lines.join('<BR>') : '');
        const hasTable = (typeof window.SlideTable !== 'undefined') && window.SlideTable.isTable(rawSlide);

        const linesWrapper = document.createElement('div');
        linesWrapper.className = 'obs-lines obs-dock-song-lines';

        if (hasTable) {
          window.SlideTable.renderSlide(rawSlide, linesWrapper, {
            lineClassName: 'obs-line',
            gapClassName: 'obs-line-gap'
          });
        } else {
          appendObsLineItems(linesWrapper, lines, state.emphasis, useEmphasis);
        }
        contentEl.appendChild(linesWrapper);
      }

      // Auto fit font size between minFontSize and maxFontSize for lower third
      autoFitLowerThird(cardEl, contentEl, state.type === 'song');
    }

    if (shouldCrossfade && ghostOverlay) {
      if (mode === 2 && cardEl && prevDockHeight > 0) {
        cardEl.style.minHeight = prevDockHeight + 'px';
      }
      viewport.appendChild(ghostOverlay);
      crossfadeOverlay = ghostOverlay;

      // Trigger simultaneous fade out (old) and fade in (new)
      void contentEl.offsetWidth;
      crossfadeRaf = requestAnimationFrame(() => {
        crossfadeRaf = null;
        if (crossfadeOverlay === ghostOverlay) {
          ghostOverlay.style.transition = `opacity ${obsCrossfadeMs}ms ease`;
          ghostOverlay.style.opacity = '0';
        }
        if (contentEl) {
          contentEl.style.transition = `opacity ${obsCrossfadeMs}ms ease`;
          contentEl.style.opacity = '1';
        }
      });

      crossfadeTimer = setTimeout(() => {
        cleanupObsCrossfade();
      }, obsCrossfadeMs + 30);
    }

    lastVisible = true;
    lastSlideKey = incomingKey;
  }

  // Fetch REST API state fallback
  async function fetchState() {
    try {
      const res = await fetch('/api/state', { cache: 'no-store' });
      if (res.ok) {
        const state = await res.json();
        render(state);
      }
    } catch (e) {
      // Ignore network errors in OBS during startup
    }
  }

  // Socket.io event bindings
  if (socket) {
    socket.on('connect', () => {
      socket.emit('role:register', {
        role: 'display',
        screen: `${window.innerWidth}x${window.innerHeight} (OBS-${mode})`
      });
    });

    socket.on('display:update', (state) => {
      render(state);
    });

    socket.on('settings:changed', (data) => {
      if (data && data.config) {
        applyObsFadeDuration(data.config);
      }
    });
  } else {
    setInterval(fetchState, 500);
  }

  // Reconnection and wake-up listeners (crucial for OBS scene switches)
  function handleWakeup() {
    if (socket) {
      if (!socket.connected) {
        socket.connect();
      } else {
        socket.emit('get:state');
      }
    }
    fetchState();
  }

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') handleWakeup();
  });
  window.addEventListener('pageshow', handleWakeup);
  window.addEventListener('focus', handleWakeup);
  window.addEventListener('online', handleWakeup);

  // Window resize handler with debounce
  window.addEventListener('resize', () => {
    if (resizeTimeout) clearTimeout(resizeTimeout);
    resizeTimeout = setTimeout(() => {
      if (lastState) render(lastState);
    }, 80);
  });

  // Initial config apply & fallback load if socket is unavailable
  applyConfig();
  fetchObsFadeSetting();
  if (!socket) fetchState();
})();
