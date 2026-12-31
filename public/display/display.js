
const viewport = document.getElementById('display-viewport');
const contentContainer = document.getElementById('display-content');
const linesContainer = document.getElementById('lines-container');
const displayRef = document.getElementById('display-ref');
const socketDot = document.getElementById('display-socket-dot');
const statusText = document.getElementById('display-status-text');
const statusWidget = document.getElementById('display-status-widget');
const buttonToggleFullscreen = document.getElementById('btn-toggle-fs');
let lastRenderedDisplayState = null;
let displayResizeTimeout = null;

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

function renderDisplayState(state)
{
  if (!state) return;
  lastRenderedDisplayState = state;

  // Handle Blank & Clear Statuses
  if (state.status === 'blank')
  {
    viewport.classList.add('blank-mode');
    viewport.classList.remove('clear-mode');
  }
  else if (state.status === 'clear')
  {
    viewport.classList.remove('blank-mode');
    viewport.classList.add('clear-mode');
  }
  else
  {
    viewport.classList.remove('blank-mode');
    viewport.classList.remove('clear-mode');
  }

  // Render text lines
  const rawLines = Array.isArray(state.lines) ? state.lines : (state.rawSlide ? state.rawSlide.split('<BR>') : []);
  const lines = rawLines;
  linesContainer.innerHTML = '';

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
    linesContainer.style.fontFamily = `"${targetFont}", 'Baloo Thambi 2', 'Baloo Thambi', 'Mukta Malar', 'Noto Sans Tamil', var(--font-display)`;
  }
  else
  {
    linesContainer.style.fontFamily = `'Baloo Thambi 2', 'Baloo Thambi', 'Mukta Malar', 'Noto Sans Tamil', var(--font-display)`;
  }

  const rawSlide = state.rawSlide || (Array.isArray(state.lines) ? state.lines.join('<BR>') : '');
  const hasSlideTable = (typeof window.SlideTable !== 'undefined') && window.SlideTable.isTable(rawSlide);

  if (hasSlideTable)
  {
    const tableStats = window.SlideTable.renderSlide(rawSlide, linesContainer, {
      lineClassName: 'display-line',
      gapClassName: 'display-line-gap'
    });
    adjustTableTypography(tableStats);
  }
  else if (lines.length === 0)
  {
    const emptyLine = document.createElement('div');
    emptyLine.className = 'display-line';
    emptyLine.innerHTML = '&nbsp;';
    linesContainer.appendChild(emptyLine);
    adjustTypography(lines);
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
      const combinedItems = combineDisplayLines(rawItems);

      if (combinedItems.length === 0)
      {
        const emptyLine = document.createElement('div');
        emptyLine.className = 'display-line';
        emptyLine.innerHTML = '&nbsp;';
        linesContainer.appendChild(emptyLine);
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
          linesContainer.appendChild(lineEl);
        });
      }
      const plainLines = combinedItems.map(item => (item.isGap ? '' : item.plain));
      const secText = appendSecondaryBibleIfPresent(state);
      adjustTypography(plainLines.length > 0 ? plainLines : lines, secText, state.type === 'song');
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
      const combinedItems = combineDisplayLines(rawItems);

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
        linesContainer.appendChild(lineEl);
      });
      // Adjust font scaling based on line count and max characters
      const plainLines = combinedItems.map(item => (item.isGap ? '' : item.plain));
      const secText = appendSecondaryBibleIfPresent(state);
      adjustTypography(plainLines, secText, state.type === 'song');
    }
  }

  // Render Footer Reference
  if (state.reference)
  {
    displayRef.textContent = state.reference;
    displayRef.style.display = 'block';
  }
  else
  {
    displayRef.style.display = 'none';
  }
}

function appendSecondaryBibleIfPresent(state)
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
  linesContainer.appendChild(secEl);
  return secText;
}

function adjustTableTypography(stats)
{
  const tableEl = linesContainer.querySelector('.slide-table');
  const lineEls = linesContainer.querySelectorAll('.display-line');
  if (!tableEl && lineEls.length === 0) return;

  // Measure available vertical space inside viewport
  const comp = window.getComputedStyle(viewport);
  const padY = (parseFloat(comp.paddingTop) || 20) + (parseFloat(comp.paddingBottom) || 20);
  const refH = (displayRef && displayRef.style.display !== 'none') ? (displayRef.offsetHeight || 36) : 0;
  const maxH = Math.max(80, viewport.clientHeight - padY - refH - 16);

  let low = 14;
  let high = 76;
  let best = 24;

  // Binary search for maximum font size that fits without clipping or overflowing
  while (low <= high)
  {
    const mid = Math.floor((low + high) / 2);
    linesContainer.style.fontSize = mid + 'px';
    if (tableEl) tableEl.style.fontSize = mid + 'px';
    lineEls.forEach((el) => { el.style.fontSize = mid + 'px'; });

    // Vertical overflow: total content height exceeds available height
    const isOverflowH = (contentContainer ? contentContainer.scrollHeight : linesContainer.scrollHeight) > maxH;

    // Horizontal overflow: content cells exceed table's allocated width
    const isOverflowW = tableEl
      ? (tableEl.scrollWidth > tableEl.clientWidth + 2)
      : (linesContainer.scrollWidth > linesContainer.clientWidth + 2);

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
  linesContainer.style.fontSize = best + 'px';
  if (tableEl) tableEl.style.fontSize = best + 'px';
  lineEls.forEach((el) => { el.style.fontSize = best + 'px'; });
}

function combineDisplayLines(items)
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

  const vpComp = window.getComputedStyle(viewport);
  const padX = (parseFloat(vpComp.paddingLeft) || 0) + (parseFloat(vpComp.paddingRight) || 0);
  const padY = (parseFloat(vpComp.paddingTop) || 0) + (parseFloat(vpComp.paddingBottom) || 0);
  const availW = Math.max(120, Math.min(viewport.clientWidth - padX, window.innerWidth * 0.90));
  const availH = Math.max(120, viewport.clientHeight - padY);

  const vwFontSize = Math.min(76, Math.max(28, window.innerWidth * 0.052));
  const vhFontSize = Math.min(76, Math.max(28, availH * 0.075));
  const refFontSize = Math.max(vwFontSize, vhFontSize);

  return window.TextEmphasis.combineShortLinesForViewport(items, {
    maxWidth: availW * 0.94,
    fontSize: refFontSize,
    fontFamily: linesContainer.style.fontFamily,
    fontWeight: '700',
    letterSpacing: '-0.01em'
  });
}

function adjustTypography(lines, secondaryText = '', isSong = false)
{
  const lineCount = lines.length;
  let maxLineLength = 0;
  for (const l of lines)
  {
    if (l.length > maxLineLength) maxLineLength = l.length;
  }

  const lineEls = linesContainer.querySelectorAll('.display-line');
  const secEl = linesContainer.querySelector('.display-secondary-bible');

  if (secEl && secondaryText)
  {
    // Fit both primary and secondary Bible verses comfortably inside the display viewport
    const comp = window.getComputedStyle(viewport);
    const padY = (parseFloat(comp.paddingTop) || 20) + (parseFloat(comp.paddingBottom) || 20);
    const refH = (displayRef && displayRef.style.display !== 'none') ? (displayRef.offsetHeight || 40) : 40;
    const maxH = Math.max(120, viewport.clientHeight - padY - refH - 24);

    let low = 18;
    let high = 64;
    let best = 24;
    while (low <= high)
    {
      const mid = Math.floor((low + high) / 2);
      const secPx = Math.max(16, Math.round(mid * 0.82));
      lineEls.forEach((el) => { el.style.fontSize = mid + 'px'; });
      secEl.style.fontSize = secPx + 'px';

      const isOverflowH = (contentContainer ? contentContainer.scrollHeight : linesContainer.scrollHeight) > maxH;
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
    const vpComp = window.getComputedStyle(viewport);
    const padX = (parseFloat(vpComp.paddingLeft) || 0) + (parseFloat(vpComp.paddingRight) || 0);
    const availW = Math.max(120, Math.min(viewport.clientWidth - padX, window.innerWidth * 0.90));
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
    if (data && data.config && typeof window.applyAppSettings === 'function')
    {
      window.applyAppSettings(data.config);
      if (lastRenderedDisplayState)
      {
        renderDisplayState(lastRenderedDisplayState);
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

// Swipe & mouse drag navigation (left = next, right = previous)
const SWIPE_THRESHOLD_PX = 50;
const SWIPE_HORIZONTAL_RATIO = 1.2;
let touchSwipeStart = null;
let mouseSwipeStart = null;
let lastTouchEndTime = 0;

function isSwipeIgnoredTarget(target)
{
  if (!target || typeof target.closest !== 'function') return false;
  return Boolean(target.closest('#display-status-widget, button, a, input, select, textarea'));
}

function handleSwipeComplete(start, endX, endY)
{
  if (!start || !socket || !socket.connected) return;
  if (!lastRenderedDisplayState || lastRenderedDisplayState.status !== 'live' || lastRenderedDisplayState.type === 'none') return;

  const deltaX = endX - start.x;
  const deltaY = endY - start.y;
  const absX = Math.abs(deltaX);
  const absY = Math.abs(deltaY);

  if (absX < SWIPE_THRESHOLD_PX || absX <= absY * SWIPE_HORIZONTAL_RATIO) return;

  if (deltaX < 0)
  {
    socket.emit('action:next');
  }
  else
  {
    socket.emit('action:previous');
  }
}

document.body.addEventListener('touchstart', (e) =>
{
  if (e.touches.length !== 1 || isSwipeIgnoredTarget(e.target))
  {
    touchSwipeStart = null;
    return;
  }
  const touch = e.touches[0];
  touchSwipeStart = { x: touch.clientX, y: touch.clientY };
}, { passive: true });

document.body.addEventListener('touchcancel', () =>
{
  touchSwipeStart = null;
}, { passive: true });

document.body.addEventListener('touchend', (e) =>
{
  lastTouchEndTime = Date.now();
  if (!touchSwipeStart || !e.changedTouches || e.changedTouches.length === 0)
  {
    touchSwipeStart = null;
    return;
  }
  const start = touchSwipeStart;
  touchSwipeStart = null;
  const touch = e.changedTouches[0];
  handleSwipeComplete(start, touch.clientX, touch.clientY);
}, { passive: true });

document.body.addEventListener('mousedown', (e) =>
{
  if (e.button !== 0 || Date.now() - lastTouchEndTime < 500 || isSwipeIgnoredTarget(e.target))
  {
    mouseSwipeStart = null;
    return;
  }
  mouseSwipeStart = { x: e.clientX, y: e.clientY };
});

window.addEventListener('mouseup', (e) =>
{
  if (!mouseSwipeStart || e.button !== 0)
  {
    mouseSwipeStart = null;
    return;
  }
  const start = mouseSwipeStart;
  mouseSwipeStart = null;
  handleSwipeComplete(start, e.clientX, e.clientY);
});

window.addEventListener('blur', () =>
{
  touchSwipeStart = null;
  mouseSwipeStart = null;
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
