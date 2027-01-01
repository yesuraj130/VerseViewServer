
const viewport = document.getElementById('display-viewport');
const swipeTrack = document.getElementById('display-swipe-track');
const contentContainer = document.getElementById('display-content');
const linesContainer = document.getElementById('lines-container');
const displayRef = document.getElementById('display-ref');
const prevContentContainer = document.getElementById('display-content-prev');
const prevLinesContainer = document.getElementById('lines-container-prev');
const prevDisplayRef = document.getElementById('display-ref-prev');
const nextContentContainer = document.getElementById('display-content-next');
const nextLinesContainer = document.getElementById('lines-container-next');
const nextDisplayRef = document.getElementById('display-ref-next');
const socketDot = document.getElementById('display-socket-dot');
const statusText = document.getElementById('display-status-text');
const statusWidget = document.getElementById('display-status-widget');
const buttonToggleFullscreen = document.getElementById('btn-toggle-fs');
let lastRenderedDisplayState = null;
let currentNeighbors = { prev: null, next: null };
let displayResizeTimeout = null;
let isSwipeSettling = false;
let deferredServerState = null;
let pendingOptimisticKey = null;
let pendingOptimisticEmphasisJson = null;
let lastDisplayWasLive = false;
let lastDisplaySlideKey = null;
let displayCrossfadeOverlay = null;
let displayCrossfadeTimer = null;
let displayCrossfadeRaf = null;
let displayFadeMs = 250;
let displayCrossfadeMs = 250;

function applyDisplayFadeDuration(config)
{
  if (!config || typeof config !== 'object') return;
  if (config.fadeDurationMs !== undefined)
  {
    const parsed = Number(config.fadeDurationMs);
    if (Number.isFinite(parsed))
    {
      displayFadeMs = Math.max(0, Math.min(5000, Math.round(parsed)));
      if (document.documentElement && document.documentElement.style)
      {
        document.documentElement.style.setProperty('--display-fade-ms', displayFadeMs + 'ms');
      }
      if (config.crossfadeDurationMs === undefined)
      {
        displayCrossfadeMs = displayFadeMs;
      }
    }
  }
  if (config.crossfadeDurationMs !== undefined)
  {
    const parsedCross = Number(config.crossfadeDurationMs);
    if (Number.isFinite(parsedCross))
    {
      displayCrossfadeMs = Math.max(0, Math.min(5000, Math.round(parsedCross)));
    }
  }
}

async function fetchDisplayFadeSetting()
{
  try
  {
    const res = await fetch('/api/settings', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (data && data.config)
    {
      applyDisplayFadeDuration(data.config);
    }
  }
  catch (e)
  {
    // Keep default 250ms if settings endpoint is unavailable
  }
}
fetchDisplayFadeSetting();

// Initialize Socket.io with direct WebSocket transport and rapid reconnection
const socket = (typeof io !== 'undefined') ? io({
  transports: ['websocket'],
  autoConnect: true,
  reconnection: true,
  reconnectionAttempts: Infinity,
  reconnectionDelay: 500,
  reconnectionDelayMax: 2000,
  timeout: 10000
}) : null;
window.socket = socket;
window.displaySocket = socket;

function getSlideIdentityKey(state)
{
  if (!state || state.status !== 'live' || state.type === 'none') return null;
  if (state.type === 'song' && state.songId)
  {
    return `song:${Number(state.songId)}:${Math.max(1, Number(state.slideIndex) || 1)}`;
  }
  if (state.type === 'bible' && state.verseInfo)
  {
    const v = state.verseInfo;
    const ver = String(v.versionId || v.version || 'tamil').replace(/\.db$/i, '').trim().toLowerCase();
    return `bible:${ver}:${Number(v.bookNum) || 1}:${Number(v.chNum) || 1}:${Number(v.verseNum) || 1}`;
  }
  return null;
}

function getTransitionSlideKey(state)
{
  if (!state || state.status !== 'live' || state.type === 'none') return null;
  const idKey = getSlideIdentityKey(state);
  if (idKey) return idKey;
  const contentFallback = Array.isArray(state.lines) ? state.lines.join('\n') : (state.rawSlide || '');
  return `${state.type || 'slide'}|${state.title || ''}|${state.reference || ''}|${contentFallback}`;
}

function stripCloneIds(root)
{
  if (!root) return;
  if (root.removeAttribute) root.removeAttribute('id');
  if (root.querySelectorAll)
  {
    root.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
  }
}

function cleanupDisplayCrossfade()
{
  if (displayCrossfadeRaf)
  {
    cancelAnimationFrame(displayCrossfadeRaf);
    displayCrossfadeRaf = null;
  }
  if (displayCrossfadeTimer)
  {
    clearTimeout(displayCrossfadeTimer);
    displayCrossfadeTimer = null;
  }
  if (displayCrossfadeOverlay && displayCrossfadeOverlay.parentNode)
  {
    displayCrossfadeOverlay.parentNode.removeChild(displayCrossfadeOverlay);
  }
  displayCrossfadeOverlay = null;
  if (contentContainer)
  {
    contentContainer.style.transition = '';
    contentContainer.style.opacity = '';
  }
}

function getPanelPaddingHost(panelContent)
{
  return (panelContent && panelContent.parentElement) ? panelContent.parentElement : viewport;
}

function clearPanel(panelLines, panelRef)
{
  if (panelLines) panelLines.innerHTML = '';
  if (panelRef)
  {
    panelRef.textContent = '';
    panelRef.style.display = 'none';
  }
}

function renderSlideIntoPanel(state, panelContent, panelLines, panelRef)
{
  if (!panelLines || !panelRef) return;
  if (!state || state.status !== 'live' || state.type === 'none')
  {
    clearPanel(panelLines, panelRef);
    return;
  }

  // Render text lines
  const rawLines = Array.isArray(state.lines) ? state.lines : (state.rawSlide ? state.rawSlide.split('<BR>') : []);
  const lines = rawLines;
  panelLines.innerHTML = '';

  // Apply font family using central font mapper
  let targetFont = '';
  if (state.type === 'bible' && state.verseInfo)
  {
    const verId = state.verseInfo.versionId || state.verseInfo.version;
    targetFont = (typeof window.getEffectiveBibleFont === 'function')
      ? window.getEffectiveBibleFont(verId)
      : (state.font || 'Baloo Thambi 2');
  }
  else
  {
    targetFont = (typeof window.getEffectiveSongFont === 'function')
      ? window.getEffectiveSongFont(state.font)
      : (state.font || 'Baloo Thambi 2');
  }

  if (targetFont)
  {
    panelLines.style.fontFamily = `"${targetFont}", 'Baloo Thambi 2', 'Baloo Thambi', 'Mukta Malar', 'Noto Sans Tamil', var(--font-display)`;
  }
  else
  {
    panelLines.style.fontFamily = `'Baloo Thambi 2', 'Baloo Thambi', 'Mukta Malar', 'Noto Sans Tamil', var(--font-display)`;
  }

  const rawSlide = state.rawSlide || (Array.isArray(state.lines) ? state.lines.join('<BR>') : '');
  const hasSlideTable = (typeof window.SlideTable !== 'undefined') && window.SlideTable.isTable(rawSlide);

  if (hasSlideTable)
  {
    const tableStats = window.SlideTable.renderSlide(rawSlide, panelLines, {
      lineClassName: 'display-line',
      gapClassName: 'display-line-gap'
    });
    adjustTableTypography(tableStats, panelContent, panelLines, panelRef);
  }
  else if (lines.length === 0)
  {
    const emptyLine = document.createElement('div');
    emptyLine.className = 'display-line';
    emptyLine.innerHTML = '&nbsp;';
    panelLines.appendChild(emptyLine);
    adjustTypography(lines, '', false, panelContent, panelLines, panelRef);
  }
  else
  {
    const useEmphasis = (typeof window.TextEmphasis !== 'undefined') && window.TextEmphasis.hasEmphasis(state.emphasis);
    if (useEmphasis)
    {
      const emphasized = window.TextEmphasis.buildEmphasizedOutput(lines, state.emphasis);
      const rawItems = emphasized.htmlLines.map((lineHtml, idx) => ({
        isGap: !lineHtml,
        isHtml: true,
        html: lineHtml || '',
        plain: emphasized.plainLines[idx] || ''
      }));
      const combinedItems = combineDisplayLines(rawItems, panelContent, panelLines);

      if (combinedItems.length === 0)
      {
        const emptyLine = document.createElement('div');
        emptyLine.className = 'display-line';
        emptyLine.innerHTML = '&nbsp;';
        panelLines.appendChild(emptyLine);
      }
      else
      {
        combinedItems.forEach((item) =>
        {
          const lineEl = document.createElement('div');
          lineEl.className = 'display-line';
          if (!item.isGap && item.html)
          {
            lineEl.innerHTML = item.html;
          }
          else
          {
            lineEl.innerHTML = '&nbsp;';
            lineEl.classList.add('display-line-gap');
          }
          panelLines.appendChild(lineEl);
        });
      }
      const plainLines = combinedItems.map(item => (item.isGap ? '' : item.plain));
      const secText = appendSecondaryBibleIfPresent(state, panelLines);
      adjustTypography(plainLines.length > 0 ? plainLines : lines, secText, state.type === 'song', panelContent, panelLines, panelRef);
    }
    else
    {
      const rawItems = lines.map((line) =>
      {
        const trimmed = line ? line.trim() : '';
        return {
          isGap: !trimmed,
          isHtml: false,
          html: '',
          plain: trimmed ? line : ''
        };
      });
      const combinedItems = combineDisplayLines(rawItems, panelContent, panelLines);

      combinedItems.forEach((item) =>
      {
        const lineEl = document.createElement('div');
        lineEl.className = 'display-line';
        if (!item.isGap)
        {
          lineEl.textContent = item.plain;
        }
        else
        {
          lineEl.innerHTML = '&nbsp;';
          lineEl.classList.add('display-line-gap');
        }
        panelLines.appendChild(lineEl);
      });
      // Adjust font scaling based on line count and max characters
      const plainLines = combinedItems.map(item => (item.isGap ? '' : item.plain));
      const secText = appendSecondaryBibleIfPresent(state, panelLines);
      adjustTypography(plainLines, secText, state.type === 'song', panelContent, panelLines, panelRef);
    }
  }

  // Render Footer Reference
  if (state.reference)
  {
    panelRef.textContent = state.reference;
    panelRef.style.display = 'block';
    fitSingleLineRef(panelRef, panelContent, panelLines);
  }
  else
  {
    panelRef.style.display = 'none';
    panelRef.style.fontSize = '';
  }
}

function fitSingleLineRef(panelRef, panelContent, panelLines)
{
  if (!panelRef || panelRef.style.display === 'none') return;
  panelRef.style.fontSize = '';

  const padHost = getPanelPaddingHost(panelContent);
  const comp = window.getComputedStyle(padHost);
  const padX = (parseFloat(comp.paddingLeft) || 0) + (parseFloat(comp.paddingRight) || 0);
  const maxW = Math.max(80, Math.min(padHost.clientWidth - padX, window.innerWidth * 0.90));

  const cssRefPx = parseFloat(window.getComputedStyle(panelRef).fontSize) || 24;
  const firstLine = panelLines ? panelLines.querySelector('.display-line') : null;
  const versePx = firstLine ? (parseFloat(window.getComputedStyle(firstLine).fontSize) || cssRefPx) : cssRefPx;
  const maxPx = Math.max(8, Math.floor(Math.min(cssRefPx, versePx)));

  panelRef.style.fontSize = maxPx + 'px';
  if (panelRef.scrollWidth <= maxW + 1) return;

  let low = 8;
  let high = maxPx;
  let best = low;
  while (low <= high)
  {
    const mid = Math.floor((low + high) / 2);
    panelRef.style.fontSize = mid + 'px';
    if (panelRef.scrollWidth <= maxW + 1)
    {
      best = mid;
      low = mid + 1;
    }
    else
    {
      high = mid - 1;
    }
  }
  panelRef.style.fontSize = best + 'px';
}

function renderNeighborPanels(neighbors)
{
  const safe = (neighbors && typeof neighbors === 'object') ? neighbors : { prev: null, next: null };
  currentNeighbors = {
    prev: safe.prev || null,
    next: safe.next || null
  };
  renderSlideIntoPanel(currentNeighbors.prev, prevContentContainer, prevLinesContainer, prevDisplayRef);
  renderSlideIntoPanel(currentNeighbors.next, nextContentContainer, nextLinesContainer, nextDisplayRef);
}

function resetSwipeTrackPosition()
{
  if (!swipeTrack) return;
  swipeTrack.classList.remove('animating');
  swipeTrack.style.transform = 'translate3d(0, 0, 0)';
}

function renderDisplayState(state)
{
  if (!state) return;

  // Defer live updates while a swipe animation is settling to avoid flicker
  if (isSwipeSettling)
  {
    deferredServerState = state;
    return;
  }

  lastRenderedDisplayState = state;

  const prevWasLive = lastDisplayWasLive;
  const prevSlideKey = lastDisplaySlideKey;
  const isNowHidden = (state.status === 'blank' || state.status === 'clear' || state.type === 'none');
  const transitionKey = isNowHidden ? null : getTransitionSlideKey(state);

  // Handle Blank, Clear & None Statuses (fade out existing content)
  if (state.status === 'blank')
  {
    cleanupDisplayCrossfade();
    viewport.classList.add('blank-mode');
    viewport.classList.remove('clear-mode');
    lastDisplayWasLive = false;
    lastDisplaySlideKey = null;
    pendingOptimisticKey = null;
    pendingOptimisticEmphasisJson = null;
    resetSwipeTrackPosition();
    renderNeighborPanels(state.neighbors);
    return;
  }
  else if (state.status === 'clear' || state.type === 'none')
  {
    cleanupDisplayCrossfade();
    viewport.classList.remove('blank-mode');
    viewport.classList.add('clear-mode');
    lastDisplayWasLive = false;
    lastDisplaySlideKey = null;
    pendingOptimisticKey = null;
    pendingOptimisticEmphasisJson = null;
    resetSwipeTrackPosition();
    renderNeighborPanels(state.neighbors);
    return;
  }

  const incomingKey = getSlideIdentityKey(state);
  const incomingEmphasisJson = JSON.stringify(state.emphasis || null);
  const matchesOptimistic = Boolean(
    pendingOptimisticKey &&
    incomingKey &&
    incomingKey === pendingOptimisticKey &&
    incomingEmphasisJson === pendingOptimisticEmphasisJson
  );

  pendingOptimisticKey = null;
  pendingOptimisticEmphasisJson = null;

  resetSwipeTrackPosition();

  const shouldCrossfade = Boolean(
    displayCrossfadeMs > 0 &&
    prevWasLive &&
    prevSlideKey &&
    transitionKey &&
    transitionKey !== prevSlideKey &&
    !matchesOptimistic &&
    contentContainer &&
    contentContainer.parentElement
  );

  if (shouldCrossfade)
  {
    cleanupDisplayCrossfade();
    const panelHost = contentContainer.parentElement;
    const ghostContent = contentContainer.cloneNode(true);
    stripCloneIds(ghostContent);
    ghostContent.style.transition = 'none';
    ghostContent.style.opacity = '1';

    const overlay = document.createElement('div');
    overlay.className = 'display-crossfade-overlay';
    overlay.style.opacity = '1';
    overlay.style.transition = 'none';
    overlay.appendChild(ghostContent);

    viewport.classList.remove('blank-mode');
    viewport.classList.remove('clear-mode');

    contentContainer.style.transition = 'none';
    contentContainer.style.opacity = '0';
    renderSlideIntoPanel(state, contentContainer, linesContainer, displayRef);
    panelHost.appendChild(overlay);
    displayCrossfadeOverlay = overlay;

    // Trigger simultaneous fade out (old) and fade in (new)
    void contentContainer.offsetWidth;
    displayCrossfadeRaf = requestAnimationFrame(() =>
    {
      displayCrossfadeRaf = null;
      if (displayCrossfadeOverlay === overlay)
      {
        overlay.style.transition = `opacity ${displayCrossfadeMs}ms ease`;
        overlay.style.opacity = '0';
      }
      if (contentContainer)
      {
        contentContainer.style.transition = `opacity ${displayCrossfadeMs}ms ease`;
        contentContainer.style.opacity = '1';
      }
    });

    displayCrossfadeTimer = setTimeout(() =>
    {
      cleanupDisplayCrossfade();
    }, displayCrossfadeMs + 30);
  }
  else
  {
    cleanupDisplayCrossfade();
    if (!matchesOptimistic)
    {
      renderSlideIntoPanel(state, contentContainer, linesContainer, displayRef);
    }
    viewport.classList.remove('blank-mode');
    viewport.classList.remove('clear-mode');
  }

  lastDisplayWasLive = true;
  lastDisplaySlideKey = transitionKey;
  renderNeighborPanels(state.neighbors);
}

function appendSecondaryBibleIfPresent(state, panelLines = linesContainer)
{
  if (!state || state.type !== 'bible' || !state.secondaryBible || !state.secondaryBible.text)
  {
    return '';
  }
  const sec = state.secondaryBible;
  const secText = String(sec.text || '').trim();
  if (!secText) return '';

  const secEl = document.createElement('div');
  secEl.className = 'display-secondary-bible';
  const secFont = (sec.versionId && typeof window.getEffectiveBibleFont === 'function')
    ? window.getEffectiveBibleFont(sec.versionId)
    : (sec.font || 'Baloo Thambi 2');
  secEl.style.fontFamily = `"${secFont}", 'Baloo Thambi 2', 'Baloo Thambi', 'Mukta Malar', 'Noto Sans Tamil', var(--font-display)`;
  secEl.textContent = secText;
  panelLines.appendChild(secEl);
  return secText;
}

function adjustTableTypography(stats, panelContent = contentContainer, panelLines = linesContainer, panelRef = displayRef)
{
  const tableEl = panelLines.querySelector('.slide-table');
  const lineEls = panelLines.querySelectorAll('.display-line');
  if (!tableEl && lineEls.length === 0) return;

  // Measure available vertical space inside panel
  const padHost = getPanelPaddingHost(panelContent);
  const comp = window.getComputedStyle(padHost);
  const padY = (parseFloat(comp.paddingTop) || 20) + (parseFloat(comp.paddingBottom) || 20);
  const refH = (panelRef && panelRef.style.display !== 'none') ? (panelRef.offsetHeight || 36) : 0;
  const maxH = Math.max(80, padHost.clientHeight - padY - refH - 16);

  let low = 14;
  let high = 76;
  let best = 24;

  // Binary search for maximum font size that fits without clipping or overflowing
  while (low <= high)
  {
    const mid = Math.floor((low + high) / 2);
    panelLines.style.fontSize = mid + 'px';
    if (tableEl) tableEl.style.fontSize = mid + 'px';
    lineEls.forEach((el) => { el.style.fontSize = mid + 'px'; });

    // Vertical overflow: total content height exceeds available height
    const isOverflowH = (panelContent ? panelContent.scrollHeight : panelLines.scrollHeight) > maxH;

    // Horizontal overflow: content cells exceed table's allocated width
    const isOverflowW = tableEl
      ? (tableEl.scrollWidth > tableEl.clientWidth + 2)
      : (panelLines.scrollWidth > panelLines.clientWidth + 2);

    if (!isOverflowH && !isOverflowW)
    {
      best = mid;
      low = mid + 1; // Fits comfortably, try larger font
    }
    else
    {
      high = mid - 1; // Overflowed, try smaller font
    }
  }

  // Apply maximum fitted font size
  panelLines.style.fontSize = best + 'px';
  if (tableEl) tableEl.style.fontSize = best + 'px';
  lineEls.forEach((el) => { el.style.fontSize = best + 'px'; });
}

function combineDisplayLines(items, panelContent = contentContainer, panelLines = linesContainer)
{
  if (
    !Array.isArray(items) ||
    items.length < 2 ||
    typeof window.TextEmphasis === 'undefined' ||
    typeof window.TextEmphasis.combineShortLinesForViewport !== 'function'
  )
  {
    return items;
  }

  const padHost = getPanelPaddingHost(panelContent);
  const vpComp = window.getComputedStyle(padHost);
  const padX = (parseFloat(vpComp.paddingLeft) || 0) + (parseFloat(vpComp.paddingRight) || 0);
  const padY = (parseFloat(vpComp.paddingTop) || 0) + (parseFloat(vpComp.paddingBottom) || 0);
  const availW = Math.max(120, Math.min(padHost.clientWidth - padX, window.innerWidth * 0.90));
  const availH = Math.max(120, padHost.clientHeight - padY);

  const vwFontSize = Math.min(76, Math.max(28, window.innerWidth * 0.052));
  const vhFontSize = Math.min(76, Math.max(28, availH * 0.075));
  const refFontSize = Math.max(vwFontSize, vhFontSize);

  return window.TextEmphasis.combineShortLinesForViewport(items, {
    maxWidth: availW * 0.94,
    fontSize: refFontSize,
    fontFamily: panelLines.style.fontFamily,
    fontWeight: '700',
    letterSpacing: '-0.01em'
  });
}

function adjustTypography(lines, secondaryText = '', isSong = false, panelContent = contentContainer, panelLines = linesContainer, panelRef = displayRef)
{
  const lineCount = lines.length;
  let maxLineLength = 0;
  for (const l of lines)
  {
    if (l.length > maxLineLength) maxLineLength = l.length;
  }

  const lineEls = panelLines.querySelectorAll('.display-line');
  const secEl = panelLines.querySelector('.display-secondary-bible');

  if (secEl && secondaryText)
  {
    // Fit both primary and secondary Bible verses comfortably inside the panel
    const padHost = getPanelPaddingHost(panelContent);
    const comp = window.getComputedStyle(padHost);
    const padY = (parseFloat(comp.paddingTop) || 20) + (parseFloat(comp.paddingBottom) || 20);
    const refH = (panelRef && panelRef.style.display !== 'none') ? (panelRef.offsetHeight || 40) : 40;
    const maxH = Math.max(120, padHost.clientHeight - padY - refH - 24);

    let low = 18;
    let high = 64;
    let best = 24;
    while (low <= high)
    {
      const mid = Math.floor((low + high) / 2);
      const secPx = Math.max(16, Math.round(mid * 0.82));
      lineEls.forEach((el) => { el.style.fontSize = mid + 'px'; });
      secEl.style.fontSize = secPx + 'px';

      const isOverflowH = (panelContent ? panelContent.scrollHeight : panelLines.scrollHeight) > maxH;
      if (!isOverflowH)
      {
        best = mid;
        low = mid + 1;
      }
      else
      {
        high = mid - 1;
      }
    }
    const finalSecPx = Math.max(16, Math.round(best * 0.82));
    lineEls.forEach((el) => { el.style.fontSize = best + 'px'; });
    secEl.style.fontSize = finalSecPx + 'px';
    return;
  }

  let fontSize = 'clamp(28px, 5.2vw, 76px)';
  if (lineCount >= 6 || maxLineLength > 60)
  {
    fontSize = 'clamp(20px, 3.4vw, 48px)';
  }
  else if (lineCount >= 4 || maxLineLength > 45)
  {
    fontSize = 'clamp(24px, 4.2vw, 60px)';
  }

  lineEls.forEach((el) =>
  {
    el.style.fontSize = fontSize;
  });

  if (
    isSong &&
    lineEls.length > 0 &&
    typeof window.TextEmphasis !== 'undefined' &&
    typeof window.TextEmphasis.shrinkOrphanWrappedLines === 'function'
  )
  {
    const padHost = getPanelPaddingHost(panelContent);
    const vpComp = window.getComputedStyle(padHost);
    const padX = (parseFloat(vpComp.paddingLeft) || 0) + (parseFloat(vpComp.paddingRight) || 0);
    const availW = Math.max(120, Math.min(padHost.clientWidth - padX, window.innerWidth * 0.90));
    window.TextEmphasis.shrinkOrphanWrappedLines(lineEls, {
      maxWidth: availW,
      orphanMaxRatio: 0.15,
      minScale: 0.80
    });
  }
}

// Fallback fetch in case socket hasn't emitted yet
async function fetchCurrentState()
{
  try
  {
    const res = await fetch('/api/state');
    if (res.ok)
    {
      const state = await res.json();
      renderDisplayState(state);
    }
  }
  catch (err)
  {
    console.warn('Could not fetch state via REST:', err);
  }
}

let displaySocketLatency = null;
let displayPingInterval = null;
let displayPingTimeout = null;
let displayWakeupDebounce = null;

function markDisplayOfflineUI(text = 'Offline — Reconnecting...')
{
  if (displayPingInterval) clearInterval(displayPingInterval);
  if (displayPingTimeout) clearTimeout(displayPingTimeout);
  displaySocketLatency = null;
  if (socketDot)
  {
    socketDot.classList.add('disconnected');
    applyLatencyClassToDot(socketDot, null, false);
    socketDot.title = 'Disconnected from server';
  }
  if (statusWidget) statusWidget.title = 'Disconnected from server';
  if (statusText) statusText.textContent = text;
}

function applyLatencyClassToDot(dotElement, latency, isOnline)
{
  if (!dotElement) return;
  dotElement.classList.remove('latency-good', 'latency-fair', 'latency-warn', 'latency-high', 'latency-critical', 'disconnected');
  if (!isOnline)
  {
    dotElement.classList.add('disconnected');
    return;
  }
  dotElement.classList.remove('disconnected');
  if (typeof latency !== 'number' || latency < 0)
  {
    dotElement.classList.add('latency-good');
    return;
  }

  // < 50ms: green, 50-100ms: light green, 100-200ms: orange, 200-700ms: vibrant orange, >= 700ms: deep coral
  if (latency >= 700)
  {
    dotElement.classList.add('latency-critical');
  }
  else if (latency >= 200)
  {
    dotElement.classList.add('latency-high');
  }
  else if (latency >= 100)
  {
    dotElement.classList.add('latency-warn');
  }
  else if (latency >= 50)
  {
    dotElement.classList.add('latency-fair');
  }
  else
  {
    dotElement.classList.add('latency-good');
  }
}

function measureDisplayLatency()
{
  if (!socket || !socket.connected) return;
  if (displayPingTimeout) clearTimeout(displayPingTimeout);
  const start = Date.now();
  let acked = false;

  displayPingTimeout = setTimeout(() =>
  {
    if (!acked && socket && socket.connected)
    {
      markDisplayOfflineUI('Reconnecting...');
      try
      {
        socket.disconnect();
        socket.connect();
      }
      catch (e) {}
    }
  }, 5500);

  socket.emit('client:ping', start, () =>
  {
    acked = true;
    if (displayPingTimeout)
    {
      clearTimeout(displayPingTimeout);
      displayPingTimeout = null;
    }
    displaySocketLatency = Math.max(0, Date.now() - start);
    window.displaySocketLatency = displaySocketLatency;
    applyLatencyClassToDot(socketDot, displaySocketLatency, true);
    if (socketDot) socketDot.title = `Connected to Server (${displaySocketLatency} ms)`;
    if (statusWidget) statusWidget.title = `Connected to Server (${displaySocketLatency} ms)`;
  });
}

if (socket)
{
  socket.on('connect', () =>
  {
    socketDot.classList.remove('disconnected');
    socketDot.title = 'Connected to Server';
    statusText.textContent = 'Live Connected';
    applyLatencyClassToDot(socketDot, displaySocketLatency, true);
    measureDisplayLatency();
    if (displayPingInterval) clearInterval(displayPingInterval);
    displayPingInterval = setInterval(measureDisplayLatency, 4000);
    socket.emit('role:register', {
      role: 'display',
      screen: `${window.screen.width || window.innerWidth}x${window.screen.height || window.innerHeight}`
    });
    if (typeof window.refreshAppSettings === 'function')
    {
      window.refreshAppSettings();
    }
  });

  socket.on('disconnect', () =>
  {
    markDisplayOfflineUI('Reconnecting...');
  });

  socket.on('display:update', (state) =>
  {
    renderDisplayState(state);
  });

  socket.on('settings:changed', (data) =>
  {
    if (data && data.config)
    {
      applyDisplayFadeDuration(data.config);
      if (typeof window.applyAppSettings === 'function')
      {
        window.applyAppSettings(data.config);
        if (lastRenderedDisplayState)
        {
          renderDisplayState(lastRenderedDisplayState);
        }
      }
    }
  });
}
else
{
  // If socket.io is unavailable, poll every 500ms as fallback
  setInterval(fetchCurrentState, 500);
}

// Debounced immediate wake-up reconnection handler for Projector/Display
function handleDisplayWakeup()
{
  if (typeof navigator !== 'undefined' && navigator.onLine === false)
  {
    markDisplayOfflineUI('Offline');
    return;
  }

  if (displayWakeupDebounce) clearTimeout(displayWakeupDebounce);
  displayWakeupDebounce = setTimeout(() =>
  {
    displayWakeupDebounce = null;
    if (socket)
    {
      if (!socket.connected)
      {
        socket.connect();
      }
      else
      {
        socket.emit('get:state');
      }
    }
    fetchCurrentState();
  }, 250);
}

// 1. Detect when tab/screen wakes up or becomes visible
document.addEventListener('visibilitychange', () =>
{
  if (document.visibilityState === 'visible')
  {
    handleDisplayWakeup();
  }
});

// 2. Handle page restoration from memory/bfcache or standard page show
window.addEventListener('pageshow', (event) =>
{
  if (event.persisted)
  {
    if (statusText)
    {
      statusText.textContent = 'Syncing...';
    }
  }
  handleDisplayWakeup();
});

// 3. Window focus
window.addEventListener('focus', () =>
{
  handleDisplayWakeup();
});

// 4. Device network restored / lost
window.addEventListener('online', () =>
{
  handleDisplayWakeup();
});

window.addEventListener('offline', () =>
{
  markDisplayOfflineUI('Offline');
});

// 5. Timer drift detection (detects OS sleep / freeze even without visibility event)
let lastDisplayHeartbeat = Date.now();
setInterval(() =>
{
  const now = Date.now();
  const elapsed = now - lastDisplayHeartbeat;
  lastDisplayHeartbeat = now;
  if (elapsed > 7000)
  {
    handleDisplayWakeup();
  }
}, 2000);

// Fullscreen controls
function toggleFullscreen()
{
  if (!document.fullscreenElement)
  {
    document.documentElement.requestFullscreen().catch((err) =>
    {
      console.warn('Error attempting to enable fullscreen:', err.message);
    });
  }
  else
  {
    if (document.exitFullscreen)
    {
      document.exitFullscreen();
    }
  }
}

if (buttonToggleFullscreen)
{
  buttonToggleFullscreen.addEventListener('click', (e) =>
  {
    e.stopPropagation();
    toggleFullscreen();
  });
}

document.body.addEventListener('dblclick', toggleFullscreen);

// Interactive 1:1 swipe & mouse drag carousel (left = next, right = previous)
const SWIPE_AXIS_LOCK_PX = 8;
const SWIPE_HORIZONTAL_RATIO = 1.1;
const SWIPE_VELOCITY_THRESHOLD = 0.45;
const SWIPE_RUBBER_BAND_FACTOR = 0.25;
let touchSwipeState = null;
let mouseSwipeState = null;
let lastTouchEndTime = 0;

function isSwipeIgnoredTarget(target)
{
  if (!target || typeof target.closest !== 'function') return false;
  return Boolean(target.closest('#display-status-widget, button, a, input, select, textarea'));
}

function canStartSwipe()
{
  if (isSwipeSettling || !swipeTrack) return false;
  if (!socket || !socket.connected) return false;
  return Boolean(lastRenderedDisplayState && lastRenderedDisplayState.status === 'live' && lastRenderedDisplayState.type !== 'none');
}

function updateSwipeTrackDrag(state, currentX, currentY)
{
  if (!state || !swipeTrack) return;
  const deltaX = currentX - state.startX;
  const deltaY = currentY - state.startY;
  const absX = Math.abs(deltaX);
  const absY = Math.abs(deltaY);

  if (!state.lockedAxis)
  {
    if (absX < SWIPE_AXIS_LOCK_PX && absY < SWIPE_AXIS_LOCK_PX) return;
    if (absY > absX * SWIPE_HORIZONTAL_RATIO)
    {
      state.lockedAxis = 'y';
      return;
    }
    state.lockedAxis = 'x';
  }

  if (state.lockedAxis !== 'x') return;

  const canGoNext = Boolean(currentNeighbors.next);
  const canGoPrev = Boolean(currentNeighbors.prev);
  const isBlocked = (deltaX < 0 && !canGoNext) || (deltaX > 0 && !canGoPrev);
  const visualOffset = isBlocked ? (deltaX * SWIPE_RUBBER_BAND_FACTOR) : deltaX;

  state.lastX = currentX;
  swipeTrack.classList.remove('animating');
  swipeTrack.style.transform = `translate3d(${visualOffset}px, 0, 0)`;
}

function runTrackSettle(targetTransform, onDone)
{
  if (!swipeTrack)
  {
    onDone();
    return;
  }

  let finished = false;
  let fallbackTimer = null;

  const finish = () =>
  {
    if (finished) return;
    finished = true;
    if (fallbackTimer) clearTimeout(fallbackTimer);
    swipeTrack.removeEventListener('transitionend', onTransitionEnd);
    onDone();
  };

  const onTransitionEnd = (e) =>
  {
    if (e.target === swipeTrack && e.propertyName === 'transform')
    {
      finish();
    }
  };

  swipeTrack.addEventListener('transitionend', onTransitionEnd);
  swipeTrack.classList.add('animating');
  // Force style flush so transition always triggers cleanly from dragged offset
  void swipeTrack.offsetWidth;
  swipeTrack.style.transform = targetTransform;
  fallbackTimer = setTimeout(finish, 280);
}

function finishSwipeGesture(state, endX)
{
  if (!state || state.lockedAxis !== 'x' || !swipeTrack) return;

  const deltaX = endX - state.startX;
  const elapsed = Math.max(1, Date.now() - state.startTime);
  const velocity = Math.abs(deltaX) / elapsed;
  const width = viewport.clientWidth || window.innerWidth || 360;
  const threshold = Math.min(120, Math.max(48, width * 0.18));

  const wantsNext = deltaX < 0 && Boolean(currentNeighbors.next);
  const wantsPrev = deltaX > 0 && Boolean(currentNeighbors.prev);
  const shouldCommit = (wantsNext || wantsPrev) && (
    Math.abs(deltaX) >= threshold ||
    (Math.abs(deltaX) >= 32 && velocity >= SWIPE_VELOCITY_THRESHOLD)
  );

  if (!shouldCommit)
  {
    isSwipeSettling = true;
    runTrackSettle('translate3d(0, 0, 0)', () =>
    {
      resetSwipeTrackPosition();
      isSwipeSettling = false;
      if (deferredServerState)
      {
        const nextState = deferredServerState;
        deferredServerState = null;
        renderDisplayState(nextState);
      }
    });
    return;
  }

  const direction = wantsNext ? 'next' : 'prev';
  const targetSlide = direction === 'next' ? currentNeighbors.next : currentNeighbors.prev;
  const targetTransform = direction === 'next' ? 'translate3d(-100%, 0, 0)' : 'translate3d(100%, 0, 0)';

  isSwipeSettling = true;
  deferredServerState = null;
  pendingOptimisticKey = getSlideIdentityKey(targetSlide);
  pendingOptimisticEmphasisJson = JSON.stringify((targetSlide && targetSlide.emphasis) || null);

  socket.emit(direction === 'next' ? 'action:next' : 'action:previous');

  runTrackSettle(targetTransform, () =>
  {
    // Promote the completed slide into center immediately with no flicker
    cleanupDisplayCrossfade();
    renderSlideIntoPanel(targetSlide, contentContainer, linesContainer, displayRef);
    lastRenderedDisplayState = targetSlide;
    lastDisplayWasLive = true;
    lastDisplaySlideKey = getTransitionSlideKey(targetSlide);
    clearPanel(prevLinesContainer, prevDisplayRef);
    clearPanel(nextLinesContainer, nextDisplayRef);
    currentNeighbors = { prev: null, next: null };
    resetSwipeTrackPosition();
    isSwipeSettling = false;

    if (deferredServerState)
    {
      const nextState = deferredServerState;
      deferredServerState = null;
      renderDisplayState(nextState);
    }
  });
}

document.body.addEventListener('touchstart', (e) =>
{
  if (e.touches.length !== 1 || !canStartSwipe() || isSwipeIgnoredTarget(e.target))
  {
    touchSwipeState = null;
    return;
  }
  const touch = e.touches[0];
  touchSwipeState = {
    startX: touch.clientX,
    startY: touch.clientY,
    lastX: touch.clientX,
    startTime: Date.now(),
    lockedAxis: null
  };
}, { passive: true });

document.body.addEventListener('touchmove', (e) =>
{
  if (!touchSwipeState || e.touches.length !== 1) return;
  const touch = e.touches[0];
  updateSwipeTrackDrag(touchSwipeState, touch.clientX, touch.clientY);
  if (touchSwipeState.lockedAxis === 'x' && e.cancelable)
  {
    e.preventDefault();
  }
}, { passive: false });

document.body.addEventListener('touchcancel', () =>
{
  if (touchSwipeState && touchSwipeState.lockedAxis === 'x')
  {
    const state = touchSwipeState;
    touchSwipeState = null;
    finishSwipeGesture({ ...state, startX: state.lastX }, state.lastX);
    return;
  }
  touchSwipeState = null;
}, { passive: true });

document.body.addEventListener('touchend', (e) =>
{
  lastTouchEndTime = Date.now();
  if (!touchSwipeState || !e.changedTouches || e.changedTouches.length === 0)
  {
    touchSwipeState = null;
    return;
  }
  const state = touchSwipeState;
  touchSwipeState = null;
  const touch = e.changedTouches[0];
  finishSwipeGesture(state, touch.clientX);
}, { passive: true });

document.body.addEventListener('mousedown', (e) =>
{
  if (e.button !== 0 || Date.now() - lastTouchEndTime < 500 || !canStartSwipe() || isSwipeIgnoredTarget(e.target))
  {
    mouseSwipeState = null;
    return;
  }
  mouseSwipeState = {
    startX: e.clientX,
    startY: e.clientY,
    lastX: e.clientX,
    startTime: Date.now(),
    lockedAxis: null
  };
});

window.addEventListener('mousemove', (e) =>
{
  if (!mouseSwipeState) return;
  updateSwipeTrackDrag(mouseSwipeState, e.clientX, e.clientY);
});

window.addEventListener('mouseup', (e) =>
{
  if (!mouseSwipeState || e.button !== 0)
  {
    mouseSwipeState = null;
    return;
  }
  const state = mouseSwipeState;
  mouseSwipeState = null;
  finishSwipeGesture(state, e.clientX);
});

window.addEventListener('blur', () =>
{
  if (touchSwipeState && touchSwipeState.lockedAxis === 'x')
  {
    resetSwipeTrackPosition();
  }
  if (mouseSwipeState && mouseSwipeState.lockedAxis === 'x')
  {
    resetSwipeTrackPosition();
  }
  touchSwipeState = null;
  mouseSwipeState = null;
});

window.addEventListener('resize', () =>
{
  if (displayResizeTimeout) clearTimeout(displayResizeTimeout);
  displayResizeTimeout = setTimeout(() =>
  {
    displayResizeTimeout = null;
    if (lastRenderedDisplayState)
    {
      renderDisplayState(lastRenderedDisplayState);
    }
  }, 80);
});

if (typeof window.initWakeLockAutoManage === 'function')
{
  window.initWakeLockAutoManage();
}
