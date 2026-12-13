// ===========================================================================
// Presenter Console — Real-Time Socket.io Communications
// ===========================================================================

// Latency and Status Management
let currentSocketLatency = null;
if (typeof window !== 'undefined') {
  window.currentSocketLatency = null;
}
let latencyPingTimer = null;
let latencyPingTimeoutTimer = null;
let socketPingTimedOut = false;

function isServerConnected()
{
  const browserOnline = (typeof navigator === 'undefined') ? true : (navigator.onLine !== false);
  return Boolean(browserOnline && socket && socket.connected && !socketPingTimedOut);
}
window.isServerConnected = isServerConnected;

function getConnectedStatusText()
{
  if (typeof currentSocketLatency === 'number' && currentSocketLatency >= 0)
  {
    return `Connected to Server (${currentSocketLatency} ms)`;
  }
  return 'Connected to Server';
}

function getConnectedTooltipText()
{
  if (typeof currentSocketLatency === 'number' && currentSocketLatency >= 0)
  {
    return `● Connected to Server (${currentSocketLatency} ms)`;
  }
  return '● Connected to Server';
}

function getLatencyClass(latency, isOnline)
{
  if (!isOnline) return 'disconnected';
  if (typeof latency !== 'number' || latency < 0) return 'latency-good';
  if (latency >= 700) return 'latency-critical'; // Deep Coral Red-Orange >= 700ms
  if (latency >= 200) return 'latency-high';     // Vibrant Pure Orange >= 200ms
  if (latency >= 100) return 'latency-warn';     // Golden Amber >= 100ms
  if (latency >= 50) return 'latency-fair';      // Light Green >= 50ms
  return 'latency-good';                         // Emerald Green < 50ms
}

function applyLatencyClassToDot(dotElement, latency, isOnline)
{
  if (!dotElement) return;
  dotElement.classList.remove('latency-good', 'latency-fair', 'latency-warn', 'latency-high', 'latency-critical', 'disconnected');
  const cls = getLatencyClass(latency, isOnline);
  dotElement.classList.add(cls);
}

function updateStatusDotAndTooltip()
{
  const isOnline = isServerConnected() && (!serverStatusDot || !serverStatusDot.classList.contains('disconnected'));
  if (serverStatusDot)
  {
    serverStatusDot.title = isOnline ? getConnectedStatusText() : 'Disconnected from server';
    applyLatencyClassToDot(serverStatusDot, currentSocketLatency, isOnline);
  }
  if (typeof window.updateServerStatusTooltipIfVisible === 'function')
  {
    window.updateServerStatusTooltipIfVisible(getConnectedTooltipText(), isOnline, currentSocketLatency);
  }
}

function markPresenterOfflineUI(tooltipText = '● Offline — Waiting for network...')
{
  stopLatencyPings();
  currentSocketLatency = null;
  if (typeof window !== 'undefined') window.currentSocketLatency = null;
  if (serverStatusDot)
  {
    serverStatusDot.classList.add('disconnected');
    serverStatusDot.title = 'Disconnected from server';
    applyLatencyClassToDot(serverStatusDot, null, false);
  }
  showStatusTooltip(tooltipText, false);
}

function measureSocketLatency(callback)
{
  if (!socket || !socket.connected) return;
  if (latencyPingTimeoutTimer) clearTimeout(latencyPingTimeoutTimer);

  const startTime = Date.now();
  let ackReceived = false;

  latencyPingTimeoutTimer = setTimeout(() =>
  {
    if (!ackReceived && socket && socket.connected)
    {
      socketPingTimedOut = true;
      markPresenterOfflineUI('● Connection stalled — Reconnecting...');
      try
      {
        socket.disconnect();
        socket.connect();
      }
      catch (e) {}
    }
  }, 5500);

  socket.emit('client:ping', startTime, () =>
  {
    ackReceived = true;
    if (latencyPingTimeoutTimer)
    {
      clearTimeout(latencyPingTimeoutTimer);
      latencyPingTimeoutTimer = null;
    }
    socketPingTimedOut = false;
    const latency = Math.max(0, Date.now() - startTime);
    currentSocketLatency = latency;
    if (typeof window !== 'undefined') window.currentSocketLatency = latency;
    if (serverStatusDot) serverStatusDot.classList.remove('disconnected');
    updateStatusDotAndTooltip();
    if (typeof callback === 'function') callback(latency);
  });
}

function startLatencyPings()
{
  if (latencyPingTimer) clearInterval(latencyPingTimer);
  measureSocketLatency();
  latencyPingTimer = setInterval(() =>
  {
    if (socket && socket.connected && (typeof navigator === 'undefined' || navigator.onLine !== false))
    {
      measureSocketLatency();
    }
  }, 3000);
}

function stopLatencyPings()
{
  if (latencyPingTimer)
  {
    clearInterval(latencyPingTimer);
    latencyPingTimer = null;
  }
  if (latencyPingTimeoutTimer)
  {
    clearTimeout(latencyPingTimeoutTimer);
    latencyPingTimeoutTimer = null;
  }
}

// Status Tooltip Popup Manager
function showStatusTooltip(message, isOnline)
{
  if (typeof window.showServerStatusTooltip === 'function')
  {
    window.showServerStatusTooltip(serverStatusDot, message, isOnline, currentSocketLatency);
    return;
  }
}

function handleDotUserInteraction(e)
{
  const isOnline = socket && socket.connected && (!serverStatusDot || !serverStatusDot.classList.contains('disconnected'));
  if (typeof window.showServerStatusTooltip === 'function')
  {
    window.showServerStatusTooltip(serverStatusDot, null, isOnline, currentSocketLatency);
  }
  if (isOnline)
  {
    measureSocketLatency((lat) =>
    {
      if (typeof window.showServerStatusTooltip === 'function')
      {
        window.showServerStatusTooltip(serverStatusDot, null, true, lat);
      }
    });
  }
}

if (serverStatusDot)
{
  serverStatusDot.addEventListener('mouseenter', handleDotUserInteraction);
  serverStatusDot.addEventListener('click', handleDotUserInteraction);
  serverStatusDot.addEventListener('touchstart', handleDotUserInteraction, { passive: true });

  serverStatusDot.addEventListener('mouseleave', () =>
  {
    if (typeof window.hideServerStatusTooltip === 'function')
    {
      window.hideServerStatusTooltip();
    }
    else
    {
      const tooltip = document.getElementById('server-status-tooltip');
      if (tooltip) tooltip.classList.remove('visible');
    }
  });
}

// Sync presenter state with server (authoritative REST fallback)
async function syncPresenterState()
{
  try
  {
    const res = await fetch('/api/state');
    if (res.ok)
    {
      const state = await res.json();
      liveState = state;
      window.liveState = state;
      updateLiveMonitor(state);
      highlightActiveInDecks(state);
      if (typeof window.onEmphasisLiveStateUpdate === 'function')
      {
        window.onEmphasisLiveStateUpdate(state);
      }
      if (typeof updateVirtualSongList === 'function')
      {
        updateVirtualSongList(true);
      }
    }
  }
  catch (err)
  {
    console.warn('Could not sync presenter state:', err);
  }
}

// Debounced instant wake-up reconnection handler
let wakeupDebounceTimer = null;

function recoverUninitializedCatalogs()
{
  if (typeof window.ensureSongsInitialized === 'function')
  {
    window.ensureSongsInitialized();
  }
  if (typeof window.ensureBibleInitialized === 'function')
  {
    window.ensureBibleInitialized();
  }
  if (typeof window.ensureRecentsInitialized === 'function')
  {
    window.ensureRecentsInitialized();
  }
}

function handlePresenterWakeup()
{
  if (typeof navigator !== 'undefined' && navigator.onLine === false)
  {
    markPresenterOfflineUI('● Offline — Waiting for network...');
    return;
  }

  if (wakeupDebounceTimer) clearTimeout(wakeupDebounceTimer);
  wakeupDebounceTimer = setTimeout(() =>
  {
    wakeupDebounceTimer = null;
    if (!socket) return;

    if (!socket.connected)
    {
      socket.connect();
    }
    else
    {
      // Verify link, pull fresh slide and sync metadata
      socket.emit('get:state');
    }

    syncPresenterState();
    recoverUninitializedCatalogs();
  }, 250);
}

// 1. Detect when tab/phone screen wakes up or becomes visible
document.addEventListener('visibilitychange', () =>
{
  if (document.visibilityState === 'visible')
  {
    handlePresenterWakeup();
  }
});

// 2. Handle page restoration from bfcache or standard page show
window.addEventListener('pageshow', (event) =>
{
  handlePresenterWakeup();
});

// 3. Window focus (user returns to browser or app window)
window.addEventListener('focus', () =>
{
  handlePresenterWakeup();
});

// 4. Device network restored / lost (instant offline feedback)
window.addEventListener('online', () =>
{
  handlePresenterWakeup();
});

window.addEventListener('offline', () =>
{
  markPresenterOfflineUI('● Offline — Waiting for network...');
  showPresenterToast('You are offline', 'offline');
});

// 5. Timer drift detection (detects OS sleep / freeze even without a visibility event)
let lastPresenterHeartbeat = Date.now();
setInterval(() =>
{
  const now = Date.now();
  const elapsed = now - lastPresenterHeartbeat;
  lastPresenterHeartbeat = now;
  if (elapsed > 7000)
  {
    handlePresenterWakeup();
  }
}, 2000);

if (socket)
{
  socket.on('connect', () =>
  {
    socketPingTimedOut = false;
    if (serverStatusDot)
    {
      serverStatusDot.classList.remove('disconnected');
      serverStatusDot.title = getConnectedStatusText();
    }
    updateStatusDotAndTooltip();
    showStatusTooltip(getConnectedTooltipText(), true);
    startLatencyPings();
    socket.emit('role:register', {
      role: 'presenter',
      screen: `${window.innerWidth}x${window.innerHeight}`
    });
    recoverUninitializedCatalogs();
    if (typeof window.resyncActiveSongEditPresence === 'function')
    {
      window.resyncActiveSongEditPresence();
    }
  });

  socket.on('disconnect', () =>
  {
    markPresenterOfflineUI('● Reconnecting to Server...');
  });

  socket.on('server:pong', (sentTime) =>
  {
    const start = Number(sentTime) || Date.now();
    currentSocketLatency = Math.max(0, Date.now() - start);
    updateStatusDotAndTooltip();
  });

  socket.on('display:update', (state) =>
  {
    const prevSongId = lastLiveSongId;
    liveState = state;
    window.liveState = state;
    updateLiveMonitor(state);
    highlightActiveInDecks(state);
    if (typeof window.onEmphasisLiveStateUpdate === 'function')
    {
      window.onEmphasisLiveStateUpdate(state);
    }

    // If the live song changed or switched between song and scripture/clear, refresh the virtual list
    const currentSongId = (state && state.status === 'live' && state.type === 'song') ? Number(state.songId) : null;
    if (typeof updateVirtualSongList === 'function' && prevSongId !== currentSongId)
    {
      updateVirtualSongList(true);
    }
  });

  socket.on('emphasis:map', (mapObj) =>
  {
    if (typeof window.onEmphasisMapUpdate === 'function')
    {
      window.onEmphasisMapUpdate(mapObj);
    }
  });

  socket.on('queues:update', (queuesData) =>
  {
    if (typeof window.onQueuesUpdate === 'function')
    {
      window.onQueuesUpdate(queuesData);
    }
  });

  socket.on('sync:meta', (meta) =>
  {
    if (!meta) return;
    if (typeof window.handleSongsSyncMeta === 'function')
    {
      window.handleSongsSyncMeta(meta.songsVersion);
    }
    if (typeof window.handleRecentsSyncMeta === 'function')
    {
      window.handleRecentsSyncMeta(meta.latestRecentId);
    }
  });

  socket.on('recents:added', (data) =>
  {
    if (typeof window.handleRecentAdded === 'function')
    {
      window.handleRecentAdded(data);
    }
  });

  socket.on('stats:update', (stats) =>
  {
    handleStatsUpdate(stats);
  });

  socket.on('boundary:reached', (data) =>
  {
    const msg = (data && data.message) || (data && data.boundary === 'end' ? 'End reached' : 'Start reached');
    showBoundaryToast(msg);
  });

  socket.on('songs:changed', (change) =>
  {
    if (typeof window.handleSongsChanged === 'function')
    {
      window.handleSongsChanged(change);
    }
    else if (typeof reloadSongsCache === 'function')
    {
      reloadSongsCache();
    }
    if (typeof window.handleSongChangedInEditor === 'function')
    {
      window.handleSongChangedInEditor(change);
    }
    if (typeof window.handleSongsChangedForRecents === 'function')
    {
      window.handleSongsChangedForRecents(change);
    }
  });

  socket.on('song:editors', (data) =>
  {
    if (typeof window.handleSongEditorsUpdate === 'function')
    {
      window.handleSongEditorsUpdate(data);
    }
  });

  socket.on('settings:changed', (data) =>
  {
    if (data && data.config && typeof window.applyAppSettings === 'function')
    {
      window.applyAppSettings(data.config);
    }
    if (typeof window.rerenderCurrentSongDeck === 'function')
    {
      window.rerenderCurrentSongDeck();
    }
    if (typeof window.rerenderCurrentBibleDeck === 'function')
    {
      window.rerenderCurrentBibleDeck();
    }
  });
}

let boundaryToastEl = null;
let boundaryToastTimer = null;

function showPresenterToast(message, type = 'info', duration = 2200)
{
  if (!boundaryToastEl)
  {
    boundaryToastEl = document.createElement('div');
    boundaryToastEl.id = 'boundary-toast-notification';
    boundaryToastEl.style.cssText = `
      position: fixed;
      top: 54px;
      left: 50%;
      transform: translateX(-50%) translateY(-8px);
      background: rgba(15, 23, 42, 0.96);
      color: #f8fafc;
      border: 1px solid rgba(255, 255, 255, 0.2);
      border-radius: 20px;
      padding: 7px 16px;
      font-size: 13px;
      font-weight: 600;
      letter-spacing: 0.2px;
      box-shadow: 0 10px 25px -5px rgba(0,0,0,0.45);
      z-index: 99999;
      pointer-events: none;
      transition: opacity 0.2s ease, transform 0.2s ease;
      opacity: 0;
      max-width: 90vw;
      text-align: center;
    `;
    document.body.appendChild(boundaryToastEl);
  }

  if (type === 'offline')
  {
    boundaryToastEl.style.background = 'rgba(127, 29, 29, 0.96)';
    boundaryToastEl.style.borderColor = 'rgba(248, 113, 113, 0.55)';
  }
  else if (type === 'success')
  {
    boundaryToastEl.style.background = 'rgba(6, 78, 59, 0.96)';
    boundaryToastEl.style.borderColor = 'rgba(52, 211, 153, 0.5)';
  }
  else if (type === 'warn')
  {
    boundaryToastEl.style.background = 'rgba(120, 53, 15, 0.96)';
    boundaryToastEl.style.borderColor = 'rgba(251, 191, 36, 0.5)';
  }
  else
  {
    boundaryToastEl.style.background = 'rgba(15, 23, 42, 0.94)';
    boundaryToastEl.style.borderColor = 'rgba(255, 255, 255, 0.2)';
  }

  boundaryToastEl.textContent = message;
  boundaryToastEl.style.opacity = '1';
  boundaryToastEl.style.transform = 'translateX(-50%) translateY(0)';

  if (boundaryToastTimer) clearTimeout(boundaryToastTimer);
  boundaryToastTimer = setTimeout(() =>
  {
    if (boundaryToastEl)
    {
      boundaryToastEl.style.opacity = '0';
      boundaryToastEl.style.transform = 'translateX(-50%) translateY(-8px)';
    }
  }, duration);
}

function showBoundaryToast(message)
{
  showPresenterToast(message, 'info', 1600);
}

function showOfflineToast(message = 'You are offline — action ignored')
{
  showPresenterToast(message, 'offline', 2200);
}

window.showPresenterToast = showPresenterToast;
window.showBoundaryToast = showBoundaryToast;
window.showOfflineToast = showOfflineToast;

function handleStatsUpdate(stats)
{
  if (!stats) return;
  const presenterCountEl = document.getElementById('count-presenters');
  const displayCountEl = document.getElementById('count-displays');
  if (presenterCountEl) presenterCountEl.textContent = stats.presenters || 0;
  if (displayCountEl) displayCountEl.textContent = stats.displays || 0;
}

function updateLiveMonitor(state)
{
  if (!state || !liveStatusBadge) return;

  const isNoSlide = state.status === 'clear' || state.type === 'none' || !state.lines || state.lines.length === 0;

  if (isNoSlide)
  {
    liveStatusBadge.className = 'live-badge badge-clear';
    liveStatusBadge.textContent = 'NO SLIDE';
    if (liveTitleText) liveTitleText.textContent = 'No slide presented';
    if (liveLineText) liveLineText.textContent = 'Select a slide or verse to present';
  }
  else
  {
    const hasEmph = Boolean(window.TextEmphasis && window.TextEmphasis.hasEmphasis(state.emphasis));
    if (hasEmph)
    {
      const hasPartial = Boolean(state.emphasis && state.emphasis.partial);
      const hasHl = Boolean(state.emphasis && Array.isArray(state.emphasis.highlights) && state.emphasis.highlights.length > 0);
      liveStatusBadge.className = 'live-badge badge-focus';
      liveStatusBadge.textContent = (hasPartial && hasHl)
        ? 'LIVE • FOCUS'
        : (hasPartial ? 'LIVE • PARTIAL' : 'LIVE • HL');
    }
    else
    {
      liveStatusBadge.className = 'live-badge badge-live';
      liveStatusBadge.textContent = 'LIVE';
    }
    if (liveTitleText)
    {
      if (state.type === 'bible')
      {
        if (state.verseInfo && state.verseInfo.chNum && state.verseInfo.verseNum)
        {
          const baseBook = (state.title || '').replace(/\s+\d+:\d+.*$/, '').trim() || 'Scripture';
          const formattedTitle = `${baseBook} ${state.verseInfo.chNum}:${state.verseInfo.verseNum}`;
          liveTitleText.textContent = formattedTitle;
          liveTitleText.title = formattedTitle;
        }
        else
        {
          liveTitleText.textContent = state.title || 'Live Scripture';
          liveTitleText.title = state.title || 'Live Scripture';
        }
      }
      else
      {
        liveTitleText.textContent = state.title || 'Live Presentation';
        liveTitleText.title = state.title || 'Live Presentation';
      }
    }
    let firstLine = (state.lines && state.lines.length > 0) ? state.lines[0] : (state.reference || '');
    if (hasEmph && window.TextEmphasis && Array.isArray(state.lines) && state.lines.length > 0)
    {
      const empLines = window.TextEmphasis.getEmphasizedPlainLines(state.lines, state.emphasis);
      if (empLines && empLines.length > 0 && empLines[0])
      {
        firstLine = empLines[0];
      }
    }
    if (liveLineText)
    {
      liveLineText.textContent = firstLine || 'Ready for presentation';
      liveLineText.title = firstLine || 'Ready for presentation';
    }
  }

  if (typeof window.updateUndoClearButton === 'function')
  {
    window.updateUndoClearButton(state);
  }
}

function isSameBibleVersion(v1, v2)
{
  if (!v1 || !v2) return false;
  const clean1 = String(v1).replace(/\.db$/i, '').trim().toLowerCase();
  const clean2 = String(v2).replace(/\.db$/i, '').trim().toLowerCase();
  return clean1 === clean2;
}

// Direct active element references for ultra-fast O(1) DOM updates without layout thrashing
let lastLiveSongCard = null;
let lastLiveBibleCard = null;
let lastLiveVerseBtn = null;
let lastLiveBookBtn = null;
let lastLiveChapterBtn = null;
let lastLiveSongItem = null;
let lastLiveSongId = null;
let lastLiveVerseKey = null;

function highlightActiveInDecks(state)
{
  if (!state) return;

  const isLive = state.status === 'live' && state.type !== 'none';
  const liveVerse = (isLive && state.type === 'bible' && state.verseInfo) ? state.verseInfo : null;

  // 1. Song Slide Deck: direct index toggle and clean any non-active live cards
  const slideDeckSongsEl = document.getElementById('slide-deck-songs') || (typeof slideDeckContainer !== 'undefined' ? slideDeckContainer : null);
  if (slideDeckSongsEl)
  {
    const isThisSong = isLive && selectedSongId && Number(state.songId) === Number(selectedSongId);
    const targetIndex = isThisSong ? (Number(state.slideIndex) - 1) : -1;
    const targetCard = (isThisSong && targetIndex >= 0 && targetIndex < slideDeckSongsEl.children.length)
      ? slideDeckSongsEl.children[targetIndex]
      : null;

    if (lastLiveSongCard && lastLiveSongCard !== targetCard)
    {
      lastLiveSongCard.classList.remove('live');
      const badge = lastLiveSongCard.querySelector('.slide-card-badge');
      if (badge) badge.style.display = 'none';
      lastLiveSongCard = null;
    }

    if (targetCard)
    {
      targetCard.classList.add('live');
      const badge = targetCard.querySelector('.slide-card-badge');
      if (badge) badge.style.display = 'inline-block';
      lastLiveSongCard = targetCard;
    }
  }

  // 2. Song Item in left list (search results and songs list)
  const currentSongId = (isLive && state.type === 'song') ? Number(state.songId) : null;
  const songListContainer = document.getElementById('song-list-container');
  if (songListContainer)
  {
    if (lastLiveSongItem && (!currentSongId || Number(lastLiveSongItem.getAttribute('data-id')) !== currentSongId))
    {
      lastLiveSongItem.classList.remove('live');
      lastLiveSongItem = null;
    }

    if (currentSongId)
    {
      const targetItem = songListContainer.querySelector(`.song-searchresult[data-id="${currentSongId}"], .song-item[data-id="${currentSongId}"]`);
      if (targetItem && !targetItem.classList.contains('live'))
      {
        targetItem.classList.add('live');
      }
      lastLiveSongItem = targetItem || null;
    }
  }
  lastLiveSongId = currentSongId;

  // 3. Bible Chapter Slide Deck: direct index toggle and clean any non-active live cards
  const curVersion = (typeof selectedBibleVersionId !== 'undefined' && selectedBibleVersionId)
    ? selectedBibleVersionId
    : (typeof window !== 'undefined' ? window.selectedBibleVersionId : null);
  const liveVersion = liveVerse ? (liveVerse.versionId || liveVerse.version) : null;
  const isSameVersion = isSameBibleVersion(liveVersion, curVersion);

  if (typeof slideDeckBible !== 'undefined' && slideDeckBible)
  {
    const isCurrentChapter = isSameVersion && liveVerse &&
      Number(liveVerse.bookNum) === Number(selectedBookNumber) &&
      Number(liveVerse.chNum) === Number(selectedChapterNumber);

    const targetVerseIndex = isCurrentChapter ? (Number(liveVerse.verseNum) - 1) : -1;
    const targetBibleCard = (isCurrentChapter && targetVerseIndex >= 0 && targetVerseIndex < slideDeckBible.children.length)
      ? slideDeckBible.children[targetVerseIndex]
      : null;

    if (lastLiveBibleCard && lastLiveBibleCard !== targetBibleCard)
    {
      lastLiveBibleCard.classList.remove('live');
      const badge = lastLiveBibleCard.querySelector('.slide-card-badge');
      if (badge) badge.style.display = 'none';
      lastLiveBibleCard = null;
    }

    if (targetBibleCard)
    {
      targetBibleCard.classList.add('live');
      const badge = targetBibleCard.querySelector('.slide-card-badge');
      if (badge) badge.style.display = 'inline-block';
      lastLiveBibleCard = targetBibleCard;
    }
  }

  // 4. Bible Navigation Buttons (Book, Chapter, Verse): update when key changes or DOM was regenerated
  const currentVerseKey = (isSameVersion && liveVerse)
    ? `${liveVersion}:${liveVerse.bookNum}:${liveVerse.chNum}:${liveVerse.verseNum}`
    : null;
  const isNavDomDetached = (lastLiveVerseBtn && !document.contains(lastLiveVerseBtn)) ||
    (lastLiveChapterBtn && !document.contains(lastLiveChapterBtn)) ||
    (lastLiveBookBtn && !document.contains(lastLiveBookBtn));

  if (currentVerseKey !== lastLiveVerseKey || isNavDomDetached || !currentVerseKey)
  {
    // Verse button
    if (typeof bibleVersesList !== 'undefined' && bibleVersesList)
    {
      if (lastLiveVerseBtn)
      {
        lastLiveVerseBtn.classList.remove('live');
        lastLiveVerseBtn = null;
      }
      if (!isSameVersion)
      {
        bibleVersesList.querySelectorAll('.number-button.live').forEach(btn => btn.classList.remove('live'));
      }
      else
      {
        const isLiveCh = liveVerse &&
          Number(liveVerse.bookNum) === Number(selectedBookNumber) &&
          Number(liveVerse.chNum) === Number(selectedChapterNumber);
        if (isLiveCh)
        {
          const vIdx = Number(liveVerse.verseNum) - 1;
          if (vIdx >= 0 && vIdx < bibleVersesList.children.length)
          {
            const btn = bibleVersesList.children[vIdx];
            btn.classList.add('live');
            lastLiveVerseBtn = btn;
          }
        }
      }
    }

    // Chapter button
    if (typeof bibleChaptersList !== 'undefined' && bibleChaptersList)
    {
      if (lastLiveChapterBtn)
      {
        lastLiveChapterBtn.classList.remove('live');
        lastLiveChapterBtn = null;
      }
      if (!isSameVersion)
      {
        bibleChaptersList.querySelectorAll('.number-button.live').forEach(btn => btn.classList.remove('live'));
      }
      else
      {
        const isLiveBk = liveVerse && Number(liveVerse.bookNum) === Number(selectedBookNumber);
        if (isLiveBk)
        {
          const chIdx = Number(liveVerse.chNum) - 1;
          if (chIdx >= 0 && chIdx < bibleChaptersList.children.length)
          {
            const btn = bibleChaptersList.children[chIdx];
            btn.classList.add('live');
            lastLiveChapterBtn = btn;
          }
        }
      }
    }

    // Book button
    if (typeof bibleBooksList !== 'undefined' && bibleBooksList)
    {
      if (lastLiveBookBtn)
      {
        lastLiveBookBtn.classList.remove('live');
        lastLiveBookBtn = null;
      }
      if (!isSameVersion)
      {
        bibleBooksList.querySelectorAll('.book-button.live').forEach(btn => btn.classList.remove('live'));
      }
      else if (liveVerse)
      {
        const bIdx = Number(liveVerse.bookNum) - 1;
        if (bIdx >= 0 && bIdx < bibleBooksList.children.length)
        {
          const btn = bibleBooksList.children[bIdx];
          btn.classList.add('live');
          lastLiveBookBtn = btn;
        }
      }
    }

    lastLiveVerseKey = currentVerseKey;
  }

  // 5. Bible Search Results List live highlighting synchronization
  const bibleSearchResultsList = document.getElementById('bible-search-tab-results-list');
  if (bibleSearchResultsList)
  {
    bibleSearchResultsList.querySelectorAll('.slide-card').forEach((card) =>
    {
      const cardBook = card.getAttribute('data-book-num');
      const cardCh = card.getAttribute('data-ch-num');
      const cardVerse = card.getAttribute('data-verse-num');

      const isMatch = isLive && liveVerse && isSameVersion &&
        cardBook && Number(cardBook) === Number(liveVerse.bookNum) &&
        cardCh && Number(cardCh) === Number(liveVerse.chNum) &&
        cardVerse && Number(cardVerse) === Number(liveVerse.verseNum);

      if (isMatch)
      {
        if (!card.classList.contains('live')) card.classList.add('live');
      }
      else
      {
        if (card.classList.contains('live')) card.classList.remove('live');
      }
    });
  }

  // 6. Sync Service Queue deck & list live highlights
  if (typeof window.syncQueueLiveState === 'function')
  {
    window.syncQueueLiveState(state);
  }

  // 7. Refresh slide-list emphasis previews across all decks
  if (typeof window.refreshDeckEmphasisPreviews === 'function')
  {
    window.refreshDeckEmphasisPreviews();
  }
}
