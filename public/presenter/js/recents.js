// ===========================================================================
// Presenter Console — Recents Timeline System
// ===========================================================================

let recentsDays = [];
let recentsHasMore = false;
let recentsNextBeforeDate = null;
let recentsIsLoading = false;
let recentsHasLoadedOnce = false;
let recentsLastKnownId = 0;
let recentsNeedsSongRefresh = false;
let recentsTodayDateStr = new Date().toISOString().slice(0, 10);
const recentsCollapsedDates = new Set();
const recentDayNameFormatter = new Intl.DateTimeFormat(undefined, { weekday: 'long' });
const recentMonthDayFormatter = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const recentFullDateFormatter = new Intl.DateTimeFormat(undefined, { weekday: 'long', month: 'short', day: 'numeric', year: 'numeric' });
const recentTimeFormatter = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });

function syncLastKnownRecentIdFromDays()
{
  let maxId = recentsLastKnownId;
  for (const day of recentsDays)
  {
    if (!day || !Array.isArray(day.items)) continue;
    for (const item of day.items)
    {
      const id = Number(item && item.id) || 0;
      if (id > maxId) maxId = id;
    }
  }
  recentsLastKnownId = maxId;
}

function upsertRecentItem(item, todayDate)
{
  if (!item || !item.id) return false;

  if (todayDate && todayDate !== recentsTodayDateStr)
  {
    recentsTodayDateStr = todayDate;
    recentsDays.forEach((d) =>
    {
      d.isToday = (d.date === recentsTodayDateStr);
    });
  }

  const itemId = Number(item.id);
  // Prevent duplicates across live recents:added and after_id catch-up
  for (const day of recentsDays)
  {
    if (day.items && day.items.some(existing => Number(existing.id) === itemId))
    {
      if (itemId > recentsLastKnownId) recentsLastKnownId = itemId;
      return false;
    }
  }

  const targetDate = item.date_str || recentsTodayDateStr;
  let dayGroup = recentsDays.find(d => d.date === targetDate);
  if (!dayGroup)
  {
    dayGroup = {
      date: targetDate,
      isToday: (targetDate === recentsTodayDateStr),
      items: []
    };
    recentsDays.unshift(dayGroup);
    recentsDays.sort((a, b) => (b.date || '').localeCompare(a.date || ''));
    if (dayGroup.isToday)
    {
      recentsCollapsedDates.delete(targetDate);
    }
  }

  dayGroup.items.unshift(item);
  dayGroup.items.sort((a, b) => Number(b.id) - Number(a.id));
  if (itemId > recentsLastKnownId) recentsLastKnownId = itemId;
  return true;
}

function formatRecentDateHeader(dateStr, isToday)
{
  if (isToday)
  {
    try
    {
      const d = new Date(dateStr + 'T00:00:00');
      const dayName = d.toLocaleDateString(undefined, { weekday: 'long' });
      const monthDay = d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
      return `Today — ${dayName}, ${monthDay}`;
    }
    catch (e)
    {
      return 'Today';
    }
  }

  try
  {
    const d = new Date(dateStr + 'T00:00:00');
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const target = new Date(dateStr + 'T00:00:00');
    const diffDays = Math.round((today.getTime() - target.getTime()) / (1000 * 60 * 60 * 24));

    if (diffDays === 1)
    {
      const dayName = recentDayNameFormatter.format(d);
      const monthDay = recentMonthDayFormatter.format(d);
      return `Yesterday — ${dayName}, ${monthDay}`;
    }

    return recentFullDateFormatter.format(d);
  }
  catch (e)
  {
    return dateStr;
  }
}

function formatRecentTime(timeStr, createdAt)
{
  if (timeStr)
  {
    try
    {
      const parts = timeStr.split(':');
      if (parts.length >= 2)
      {
        let hours = Number(parts[0]);
        const minutes = parts[1];
        const ampm = hours >= 12 ? 'PM' : 'AM';
        hours = hours % 12 || 12;
        return `${hours}:${minutes} ${ampm}`;
      }
    }
    catch (e) {}
  }

  if (createdAt)
  {
    try
    {
      const d = new Date(createdAt);
      if (!isNaN(d.getTime()))
      {
        return recentTimeFormatter.format(d);
      }
    }
    catch (e) {}
  }

  return '';
}

async function fetchRecents(beforeDate = null, preserveCollapseState = false)
{
  if (recentsIsLoading) return;
  recentsIsLoading = true;

  const loadMoreBtn = document.getElementById('btn-recents-load-more');
  if (loadMoreBtn && beforeDate)
  {
    loadMoreBtn.disabled = true;
    loadMoreBtn.textContent = 'Loading days...';
  }

  try
  {
    const url = `/api/recents${beforeDate ? `?before_date=${encodeURIComponent(beforeDate)}` : ''}`;
    const res = await fetch(url, { cache: 'no-store' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();

    if (data.todayDate)
    {
      recentsTodayDateStr = data.todayDate;
    }

    if (!beforeDate)
    {
      const prevCollapsed = preserveCollapseState ? new Set(recentsCollapsedDates) : null;
      recentsDays = data.days || [];
      recentsHasLoadedOnce = true;
      recentsNeedsSongRefresh = false;

      if (!preserveCollapseState)
      {
        // Today is expanded, previous days collapsed by default
        recentsCollapsedDates.clear();
        recentsDays.forEach((d) =>
        {
          if (!d.isToday)
          {
            recentsCollapsedDates.add(d.date);
          }
        });
      }
      else if (prevCollapsed)
      {
        recentsCollapsedDates.clear();
        recentsDays.forEach((d) =>
        {
          if (prevCollapsed.has(d.date)) recentsCollapsedDates.add(d.date);
        });
      }
    }
    else
    {
      const newDays = data.days || [];
      newDays.forEach((nd) =>
      {
        const existingIdx = recentsDays.findIndex(d => d.date === nd.date);
        if (existingIdx >= 0)
        {
          recentsDays[existingIdx] = nd;
        }
        else
        {
          recentsDays.push(nd);
          recentsCollapsedDates.add(nd.date);
        }
      });
    }

    syncLastKnownRecentIdFromDays();
    recentsHasMore = Boolean(data.hasMore);
    recentsNextBeforeDate = data.nextBeforeDate || null;

    renderRecentsTimeline();
  }
  catch (err)
  {
    console.error('Failed to load recents:', err);
  }
  finally
  {
    recentsIsLoading = false;
    if (loadMoreBtn)
    {
      loadMoreBtn.disabled = false;
      loadMoreBtn.textContent = 'Load More Days';
    }
  }
}

async function fetchMissedRecentsAfter(afterId)
{
  if (recentsIsLoading) return;
  recentsIsLoading = true;
  try
  {
    const res = await fetch(`/api/recents?after_id=${encodeURIComponent(afterId)}`, { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    const missed = Array.isArray(data.items) ? data.items : [];
    if (data.todayDate && data.todayDate !== recentsTodayDateStr)
    {
      recentsTodayDateStr = data.todayDate;
      recentsDays.forEach((d) => { d.isToday = (d.date === recentsTodayDateStr); });
    }
    let changed = false;
    for (let i = missed.length - 1; i >= 0; i--)
    {
      if (upsertRecentItem(missed[i], data.todayDate)) changed = true;
    }
    if (data.latestId && Number(data.latestId) > recentsLastKnownId)
    {
      recentsLastKnownId = Number(data.latestId);
    }
    if (changed)
    {
      renderRecentsTimeline();
    }
  }
  catch (err)
  {
    console.error('Failed to sync missed recents:', err);
  }
  finally
  {
    recentsIsLoading = false;
  }
}

function projectRecentSong(item)
{
  if (typeof window.isServerConnected === 'function' && !window.isServerConnected())
  {
    if (typeof window.showOfflineToast === 'function')
    {
      window.showOfflineToast('Offline — slide not sent to display');
    }
    return;
  }

  const songId = Number(item.song_id);
  const slideIndex = Math.max(1, Number(item.slide_index) || 1);

  const payload = {
    type: 'song',
    songId: songId,
    slideIndex: slideIndex
  };

  if (typeof socket !== 'undefined' && socket && socket.connected)
  {
    socket.emit('action:present', payload);
  }
  else if (typeof window.showOfflineToast === 'function')
  {
    window.showOfflineToast('Offline — slide not sent to display');
    return;
  }

  // Synchronize song selection in songs browser if loaded
  if (typeof window.selectSong === 'function')
  {
    try
    {
      window.selectSong(songId, true);
      if (typeof window.loadSongSlides === 'function')
      {
        window.loadSongSlides().then((loaded) =>
        {
          if (loaded && typeof window.selectSongSlide === 'function')
          {
            window.selectSongSlide(slideIndex);
          }
        });
      }
    }
    catch (e) {}
  }
}

function projectRecentBible(item)
{
  if (typeof window.isServerConnected === 'function' && !window.isServerConnected())
  {
    if (typeof window.showOfflineToast === 'function')
    {
      window.showOfflineToast('Offline — verse not sent to display');
    }
    return;
  }

  const versionId = item.bible_version || 'tamil';
  const bookNum = Number(item.book_num) || 1;
  const chNum = Number(item.chapter_num) || 1;
  const verseNum = Number(item.verse_num) || 1;

  const payload = {
    type: 'bible',
    title: item.title || `Book ${bookNum} ${chNum}:${verseNum}`,
    verseInfo: {
      version: versionId,
      bookNum: bookNum,
      chNum: chNum,
      verseNum: verseNum
    }
  };

  if (typeof socket !== 'undefined' && socket && socket.connected)
  {
    socket.emit('action:present', payload);
  }
  else if (typeof window.showOfflineToast === 'function')
  {
    window.showOfflineToast('Offline — verse not sent to display');
    return;
  }

  // Synchronize bible version and selection in scripture browser if available
  try
  {
    const curVer = (typeof selectedBibleVersionId !== 'undefined' && selectedBibleVersionId)
      ? selectedBibleVersionId
      : (window.selectedBibleVersionId || 'tamil');
    if (versionId && curVer && String(versionId).toLowerCase() !== String(curVer).toLowerCase() && typeof window.loadBibleBooks === 'function')
    {
      window.loadBibleBooks(versionId, bookNum, chNum, verseNum);
    }
    else if (typeof selectBibleBook === 'function')
    {
      selectBibleBook(bookNum, chNum, verseNum);
    }
  }
  catch (e) {}
}

function isRecentItemLive(item, state)
{
  if (!state || state.status !== 'live' || !state.type) return false;

  if (item.item_type === 'song' && state.type === 'song')
  {
    const stateSongId = Number(state.songId);
    const stateSlideIndex = Number(state.slideIndex) || 1;
    return stateSongId === Number(item.song_id) && stateSlideIndex === Number(item.slide_index);
  }

  if (item.item_type === 'bible' && state.type === 'bible' && state.verseInfo)
  {
    const v = state.verseInfo;
    const vVersion = String(v.version || v.versionId || '').replace(/\.db$/i, '').trim().toLowerCase();
    const itemVersion = String(item.bible_version || '').replace(/\.db$/i, '').trim().toLowerCase();

    return Number(v.bookNum) === Number(item.book_num) &&
           Number(v.chNum) === Number(item.chapter_num) &&
           Number(v.verseNum) === Number(item.verse_num) &&
           (!vVersion || !itemVersion || vVersion === itemVersion);
  }

  return false;
}

function renderRecentsTimeline()
{
  const container = document.getElementById('recents-timeline-list');
  const totalBadge = document.getElementById('recents-total-badge');
  const footerBar = document.getElementById('recents-footer-bar');
  const toggleAllBtn = document.getElementById('btn-recents-toggle-all');

  if (!container) return;

  const totalItemsCount = recentsDays.reduce((acc, d) => acc + (d.items ? d.items.length : 0), 0);
  if (totalBadge)
  {
    totalBadge.textContent = `${totalItemsCount} item${totalItemsCount === 1 ? '' : 's'}`;
  }

  if (footerBar)
  {
    footerBar.style.display = recentsHasMore ? 'flex' : 'none';
  }

  if (recentsDays.length === 0 || totalItemsCount === 0)
  {
    container.innerHTML = `
      <div class="recents-empty-state">
        <svg class="vv-icon recents-empty-icon" viewBox="0 0 24 24" width="40" height="40" stroke="currentColor" stroke-width="1.6" fill="none" stroke-linecap="round" stroke-linejoin="round">
          <circle cx="12" cy="12" r="10"></circle>
          <polyline points="12 6 12 12 16 14"></polyline>
        </svg>
        <div class="recents-empty-title">No Recent Projections</div>
        <div class="recents-empty-text">Songs and scripture verses you present will automatically appear here grouped by day for instant recall.</div>
      </div>
    `;
    if (toggleAllBtn) toggleAllBtn.style.display = 'none';
    return;
  }

  if (toggleAllBtn) toggleAllBtn.style.display = 'inline-flex';

  const currentLive = window.liveState || (typeof liveState !== 'undefined' ? liveState : null);

  let html = '';

  recentsDays.forEach((dayGroup) =>
  {
    const dateStr = dayGroup.date;
    const isCollapsed = recentsCollapsedDates.has(dateStr);
    const items = dayGroup.items || [];
    const dateTitle = formatRecentDateHeader(dateStr, dayGroup.isToday);

    html += `
      <section class="recents-day-section ${isCollapsed ? 'collapsed' : 'expanded'}" data-date="${escapeHtml(dateStr)}" id="recents-day-${escapeHtml(dateStr)}">
        <button type="button" class="recents-day-header" data-toggle-date="${escapeHtml(dateStr)}" title="Click to collapse / expand">
          <div class="recents-day-header-left">
            <svg class="vv-icon recents-chevron-icon" viewBox="0 0 24 24" width="16" height="16" stroke="currentColor" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round">
              <polyline points="6 9 12 15 18 9"></polyline>
            </svg>
            <span class="recents-day-title">${escapeHtml(dateTitle)}</span>
          </div>
          <span class="recents-day-count-badge">${items.length} item${items.length === 1 ? '' : 's'}</span>
        </button>

        <div class="recents-day-items" style="${isCollapsed ? 'display: none;' : ''}">
    `;

    items.forEach((item) =>
    {
      const isSong = item.item_type === 'song';
      let cardInnerHtml = '';
      const timeDisplay = formatRecentTime(item.time_str, item.created_at);
      const timeHtml = timeDisplay ? `<span class="slide-card-time">${escapeHtml(timeDisplay)}</span>` : '';

      if (isSong)
      {
        const titleWithSecondary = item.title2 ? `${item.title} (${item.title2})` : item.title;
        const slideNum = item.slide_index || 1;
        const songTitle = titleWithSecondary ? `${titleWithSecondary} - Slide ${slideNum}` : `Slide ${slideNum}`;

        // Song in recent: title firstline bold with distinct color, content second line onwards
        const rawSnippet = item.snippet || '';
        const lines = rawSnippet.split(/\r?\n|<br\s*\/?>/i).map(l => l.trim()).filter(Boolean);
        const contentLinesHtml = lines.length > 0
          ? lines.map(line => `<div>${escapeHtml(line)}</div>`).join('')
          : '';

        const effectiveFont = (typeof window.getEffectiveSongFont === 'function')
          ? window.getEffectiveSongFont(item.font)
          : (item.font || 'Baloo Thambi 2');
        const fontStyle = ` style="font-family: '${escapeHtml(effectiveFont)}', 'Baloo Thambi 2', 'Baloo Thambi', 'Mukta Malar', 'Noto Sans Tamil', var(--font-display);"`;
        const titleFontStyle = ` style="font-family: 'Baloo Thambi 2', 'Baloo Thambi', 'Mukta Malar', 'Noto Sans Tamil', var(--font-display);"`;

        cardInnerHtml = `
          <div class="slide-card-content">
            <div class="slide-card-header-row">
              <div class="verse-number song-recent-title"${titleFontStyle}>${escapeHtml(songTitle)}</div>
              ${timeHtml}
            </div>
            <div class="slide-card-snippet-content"${fontStyle}>${contentLinesHtml}</div>
          </div>
        `;
      }
      else
      {
        // Bible verse: remove version suffix like "(Tamil (BSI))", reference on first line with distinct color
        let ref = item.title || item.reference || `${item.book_name || 'Scripture'} ${item.chapter_num}:${item.verse_num}`;
        ref = ref.replace(/\s*\([^)]*\)\s*$/, '').trim();

        const snippetText = item.snippet ? escapeHtml(item.snippet) : '';

        cardInnerHtml = `
          <div class="slide-card-content">
            <div class="slide-card-header-row">
              <div class="verse-number bible-slide-reference">${escapeHtml(ref)}</div>
              ${timeHtml}
            </div>
            <div class="bible-slide-text">${snippetText}</div>
          </div>
        `;
      }

      html += `
        <div class="slide-card"
             data-recent-id="${item.id}"
             data-item-type="${item.item_type}"
             title="Click to present live immediately"
             tabindex="0"
             role="button">
          ${cardInnerHtml}
        </div>
      `;
    });

    html += `
        </div>
      </section>
    `;
  });

  container.innerHTML = html;

  // Attach click listeners
  // 1. Accordion Header Toggle
  const headerButtons = container.querySelectorAll('[data-toggle-date]');
  headerButtons.forEach((btn) =>
  {
    btn.addEventListener('click', (e) =>
    {
      e.stopPropagation();
      const dateStr = btn.getAttribute('data-toggle-date');
      toggleDateSection(dateStr);
    });
  });

  // 2. Card click: Go Live directly without selection or live highlight!
  const cards = container.querySelectorAll('.slide-card');
  cards.forEach((card) =>
  {
    const cardId = Number(card.getAttribute('data-recent-id'));
    const cardItem = findRecentItemById(cardId);
    if (cardItem)
    {
      if (cardItem.item_type === 'song' && cardItem.song_id)
      {
        const slideIdx = Math.max(1, Number(cardItem.slide_index) || 1);
        const snippetLines = (cardItem.snippet || '').split(/\r?\n|<br\s*\/?>/i).map(l => l.trim()).filter(Boolean);
        card._vvEmphasisSource = {
          type: 'song',
          songId: Number(cardItem.song_id),
          slideIndex: slideIdx,
          title: `${cardItem.title || 'Song'} • Slide ${slideIdx}`,
          lines: snippetLines,
          font: cardItem.font || '',
          needsFullFetch: true
        };
      }
      else if (cardItem.item_type === 'bible' && cardItem.book_num && cardItem.chapter_num && cardItem.verse_num)
      {
        const ref = (cardItem.title || cardItem.reference || `${cardItem.book_name || 'Scripture'} ${cardItem.chapter_num}:${cardItem.verse_num}`)
          .replace(/\s*\([^)]*\)\s*$/, '').trim();
        card._vvEmphasisSource = {
          type: 'bible',
          title: ref,
          verseInfo: {
            version: cardItem.bible_version || 'tamil',
            versionId: cardItem.bible_version || 'tamil',
            bookNum: Number(cardItem.book_num),
            chNum: Number(cardItem.chapter_num),
            verseNum: Number(cardItem.verse_num)
          },
          lines: cardItem.snippet ? [cardItem.snippet] : [],
          needsFullFetch: true
        };
      }
    }

    card.addEventListener('click', () =>
    {
      const id = Number(card.getAttribute('data-recent-id'));
      const item = findRecentItemById(id);
      if (!item) return;

      if (item.item_type === 'song')
      {
        projectRecentSong(item);
      }
      else if (item.item_type === 'bible')
      {
        projectRecentBible(item);
      }
    });

    card.addEventListener('keydown', (e) =>
    {
      if (e.key === 'Enter' || e.key === ' ')
      {
        e.preventDefault();
        card.click();
      }
    });
  });

  if (typeof window.refreshDeckEmphasisPreviews === 'function')
  {
    window.refreshDeckEmphasisPreviews();
  }
}

function findRecentItemById(id)
{
  for (const day of recentsDays)
  {
    if (day.items)
    {
      const match = day.items.find(i => Number(i.id) === Number(id));
      if (match) return match;
    }
  }
  return null;
}
window.getRecentItemById = findRecentItemById;

function toggleDateSection(dateStr)
{
  if (recentsCollapsedDates.has(dateStr))
  {
    recentsCollapsedDates.delete(dateStr);
  }
  else
  {
    recentsCollapsedDates.add(dateStr);
  }

  const section = document.getElementById(`recents-day-${dateStr}`);
  if (section)
  {
    const isCollapsed = recentsCollapsedDates.has(dateStr);
    section.classList.toggle('collapsed', isCollapsed);
    section.classList.toggle('expanded', !isCollapsed);
    const itemsContainer = section.querySelector('.recents-day-items');
    if (itemsContainer)
    {
      itemsContainer.style.display = isCollapsed ? 'none' : '';
    }
  }
}

function toggleAllDates()
{
  const toggleBtn = document.getElementById('btn-recents-toggle-all');
  const allCollapsed = recentsDays.every(d => recentsCollapsedDates.has(d.date));

  if (allCollapsed)
  {
    recentsCollapsedDates.clear();
    if (toggleBtn) toggleBtn.textContent = 'Collapse All';
  }
  else
  {
    recentsDays.forEach(d => recentsCollapsedDates.add(d.date));
    if (toggleBtn) toggleBtn.textContent = 'Expand All';
  }

  renderRecentsTimeline();
}

// Receive authoritative newly-inserted recent item from server (zero ghost duplicates)
function handleRecentAdded(data)
{
  if (!data || !data.item) return;
  if (upsertRecentItem(data.item, data.todayDate))
  {
    renderRecentsTimeline();
  }
}

function handleRecentsSyncMeta(serverLatestRecentId)
{
  const srvLatest = Number(serverLatestRecentId) || 0;
  if (!recentsHasLoadedOnce)
  {
    fetchRecents();
    return;
  }
  if (srvLatest > recentsLastKnownId)
  {
    fetchMissedRecentsAfter(recentsLastKnownId);
  }
}

function ensureRecentsInitialized()
{
  if (!recentsHasLoadedOnce && !recentsIsLoading)
  {
    fetchRecents();
  }
}

function handleSongsChangedForRecents(change)
{
  if (!recentsHasLoadedOnce || recentsDays.length === 0) return;
  const changedId = (change && change.songId) ? Number(change.songId) : null;
  const changedIds = (change && Array.isArray(change.songIds)) ? change.songIds.map(Number) : null;

  const hasAffectedItem = recentsDays.some((day) =>
    Array.isArray(day.items) && day.items.some((it) =>
    {
      if (it.item_type !== 'song') return false;
      const sid = Number(it.song_id);
      if (changedId) return sid === changedId;
      if (changedIds) return changedIds.includes(sid);
      return true;
    })
  );

  if (!hasAffectedItem) return;

  const recentsWorkspace = document.getElementById('workspace-recents');
  const isRecentsVisible = recentsWorkspace && recentsWorkspace.classList.contains('active');
  if (isRecentsVisible)
  {
    fetchRecents(null, true);
  }
  else
  {
    recentsNeedsSongRefresh = true;
  }
}

function highlightActiveInRecents(state)
{
  // Live highlight, selection, and live badge/pill are not required for recent tab
}

function initRecents()
{
  const loadMoreBtn = document.getElementById('btn-recents-load-more');
  if (loadMoreBtn)
  {
    loadMoreBtn.addEventListener('click', () =>
    {
      if (recentsNextBeforeDate)
      {
        fetchRecents(recentsNextBeforeDate);
      }
    });
  }

  const toggleAllBtn = document.getElementById('btn-recents-toggle-all');
  if (toggleAllBtn)
  {
    toggleAllBtn.addEventListener('click', toggleAllDates);
  }

  // Initial fetch of recents
  fetchRecents();
}

function onRecentsTabOpened()
{
  if (!recentsHasLoadedOnce && !recentsIsLoading)
  {
    fetchRecents();
    return;
  }
  if (recentsNeedsSongRefresh && !recentsIsLoading)
  {
    fetchRecents(null, true);
    return;
  }
  // Check local midnight rollover while tab was open
  const now = new Date();
  const localToday = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  if (recentsTodayDateStr && localToday !== recentsTodayDateStr && !recentsIsLoading)
  {
    fetchRecents(null, true);
  }
}

window.initRecents = initRecents;
window.fetchRecents = fetchRecents;
window.handleRecentAdded = handleRecentAdded;
window.handleRecentsSyncMeta = handleRecentsSyncMeta;
window.ensureRecentsInitialized = ensureRecentsInitialized;
window.handleSongsChangedForRecents = handleSongsChangedForRecents;
window.highlightActiveInRecents = highlightActiveInRecents;
window.onRecentsTabOpened = onRecentsTabOpened;
