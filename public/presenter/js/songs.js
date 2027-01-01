// ===========================================================================
// Presenter Console — Songs Browser & Slide Deck Presentation (Virtualized)
// Supports Instant Tamil Phonetic Title Search & Server Content/Lyrics Search
// ===========================================================================

let songsCache = null;
let lastKnownSongsVersion = null;
let isSongsInitializing = false;
let isSongEventsBound = false;
let selectedSongId = 0;
let selectedSongSlide = 0;
const songSlidesTextCache = new Map(); // Cached from /api/songs/${songId}
const maxSongSlidesTextCache = 50; // Caps in-memory song cache to ~50 songs
let currentSongSlidesFetchId = 0;

// Virtual List Constants and State
const BASE_SONG_ITEM_HEIGHT = 42; // Default height in px matching .song-searchresult
let SONG_ITEM_HEIGHT = BASE_SONG_ITEM_HEIGHT; // Scaled height in px matching .song-searchresult
const PRESENTER_FONT_SCALE_KEY = 'vv_presenter_font_scale';
const PRESENTER_FONT_SCALE_MIN = 80;
const PRESENTER_FONT_SCALE_MAX = 160;
const PRESENTER_FONT_SCALE_STEP = 10;
let presenterFontScalePercent = 100;
const SONG_BUFFER_COUNT = 8; // Number of buffer items above and below viewport
let currentFilteredSongs = [];
let currentSearchQuery = '';
let isContentSearchMode = false;
let virtualScrollAnimationId = null;
let virtualLastRenderRange = { start: -1, end: -1 };
let songSearchDebounceTimer = null;
const songNameCollator = new Intl.Collator();

// Song DOM References
let songListContainer = null;
let songSearchInput = null;
let buttonClearSongSearch = null;
let buttonExecuteSongSearch = null;
let songSearchStatusBar = null;
let songSearchStatusSpinner = null;
let songSearchStatusText = null;
let slideDeckSongs = null;
let slideDeckContainer = null;
let activeSongTitle = null;
let buttonDeckEditSong = null;
let contentSearchAbortController = null;

function clampPresenterFontScale(percent)
{
  const num = Number(percent);
  if (!Number.isFinite(num)) return 100;
  const stepped = Math.round(num / PRESENTER_FONT_SCALE_STEP) * PRESENTER_FONT_SCALE_STEP;
  return Math.max(PRESENTER_FONT_SCALE_MIN, Math.min(PRESENTER_FONT_SCALE_MAX, stepped));
}

function loadPresenterFontScale()
{
  try
  {
    const saved = localStorage.getItem(PRESENTER_FONT_SCALE_KEY);
    if (saved !== null) return clampPresenterFontScale(saved);
  }
  catch (e) {}
  return 100;
}

function updateDeckFontButtonsUI()
{
  const btnDec = document.getElementById('btn-deck-font-dec');
  const btnReset = document.getElementById('btn-deck-font-reset');
  const btnInc = document.getElementById('btn-deck-font-inc');

  if (btnDec) btnDec.disabled = presenterFontScalePercent <= PRESENTER_FONT_SCALE_MIN;
  if (btnInc) btnInc.disabled = presenterFontScalePercent >= PRESENTER_FONT_SCALE_MAX;
  if (btnReset)
  {
    btnReset.textContent = `${presenterFontScalePercent}%`;
    btnReset.disabled = presenterFontScalePercent === 100;
  }
}

function applyPresenterFontScale(percent, persist = true)
{
  presenterFontScalePercent = clampPresenterFontScale(percent);
  const scale = presenterFontScalePercent / 100;
  SONG_ITEM_HEIGHT = Math.max(34, Math.round(BASE_SONG_ITEM_HEIGHT * scale));

  document.documentElement.style.setProperty('--presenter-font-scale', String(scale));
  document.documentElement.style.setProperty('--song-item-height', `${SONG_ITEM_HEIGHT}px`);

  if (persist)
  {
    try
    {
      localStorage.setItem(PRESENTER_FONT_SCALE_KEY, String(presenterFontScalePercent));
    }
    catch (e) {}
  }

  updateDeckFontButtonsUI();
  if (songListContainer && currentFilteredSongs && currentFilteredSongs.length > 0)
  {
    updateVirtualSongList(true);
  }
}

function initDeckFontControls()
{
  const btnDec = document.getElementById('btn-deck-font-dec');
  const btnReset = document.getElementById('btn-deck-font-reset');
  const btnInc = document.getElementById('btn-deck-font-inc');

  if (btnDec)
  {
    btnDec.addEventListener('click', () =>
    {
      applyPresenterFontScale(presenterFontScalePercent - PRESENTER_FONT_SCALE_STEP, true);
    });
  }
  if (btnReset)
  {
    btnReset.addEventListener('click', () =>
    {
      applyPresenterFontScale(100, true);
    });
  }
  if (btnInc)
  {
    btnInc.addEventListener('click', () =>
    {
      applyPresenterFontScale(presenterFontScalePercent + PRESENTER_FONT_SCALE_STEP, true);
    });
  }

  updateDeckFontButtonsUI();
}

// Apply saved presenter font scale immediately on script load
applyPresenterFontScale(loadPresenterFontScale(), false);

function loadSongLocalStorage()
{
  try
  {
    selectedSongId = Number(getStorageItem('selectedSongId', 0)) || 0;
  }
  catch (e) {}
}

function prepareSongsIndex(songs)
{
  if (!Array.isArray(songs)) return;
  const hasTP = !!window.TamilPhonetic;
  for (let i = 0; i < songs.length; i++)
  {
    const song = songs[i];
    if (song._indexed) continue;

    const rawName = song.name || '';
    const rawTitle2 = (song.title2 || '').trim();
    const title2 = (rawTitle2 && rawTitle2.toLowerCase() !== 'null') ? rawTitle2 : '';
    const rawFirstLine = song.firstLine || '';

    song._nameLower = rawName.toLowerCase();
    song._title2Lower = title2 ? title2.toLowerCase() : '';
    song._firstLineLower = rawFirstLine.toLowerCase();

    if (hasTP)
    {
      const nameTokens = window.TamilPhonetic.tokenizeText(rawName);
      song._nameTokenInfos = window.TamilPhonetic.buildTargetTokenInfos(nameTokens);
      song._nameTokens = nameTokens;

      if (title2)
      {
        const title2Tokens = window.TamilPhonetic.tokenizeText(title2);
        song._title2TokenInfos = window.TamilPhonetic.buildTargetTokenInfos(title2Tokens);
        song._title2Tokens = title2Tokens;
      }
      else
      {
        song._title2TokenInfos = null;
        song._title2Tokens = null;
      }

      if (rawFirstLine)
      {
        const firstLineTokens = window.TamilPhonetic.tokenizeText(rawFirstLine);
        song._firstLineTokenInfos = window.TamilPhonetic.buildTargetTokenInfos(firstLineTokens);
        song._firstLineTokens = firstLineTokens;
      }
      else
      {
        song._firstLineTokenInfos = null;
        song._firstLineTokens = null;
      }
    }

    song._indexed = true;
  }
}

let songsIndexIdleId = null;
let songsIndexTimerId = null;

function cancelScheduledSongsIndex()
{
  if (songsIndexIdleId !== null && typeof window.cancelIdleCallback === 'function')
  {
    window.cancelIdleCallback(songsIndexIdleId);
    songsIndexIdleId = null;
  }
  if (songsIndexTimerId !== null)
  {
    clearTimeout(songsIndexTimerId);
    songsIndexTimerId = null;
  }
}

function scheduleSongsIndex(songs)
{
  cancelScheduledSongsIndex();
  if (!Array.isArray(songs) || songs.length === 0) return;

  const run = () =>
  {
    songsIndexIdleId = null;
    songsIndexTimerId = null;
    if (songs !== songsCache) return;
    prepareSongsIndex(songs);
  };

  if (typeof window.requestIdleCallback === 'function')
  {
    songsIndexIdleId = window.requestIdleCallback(run, { timeout: 2500 });
  }
  else
  {
    songsIndexTimerId = setTimeout(run, 1000);
  }
}

function parseSongsVersionFromResponse(res)
{
  try
  {
    const etag = res && res.headers && res.headers.get('etag');
    if (etag)
    {
      const m = etag.match(/songs-(\d+)/);
      if (m) return Number(m[1]);
    }
  }
  catch (e) {}
  return null;
}

async function initSongs()
{
  if (isSongsInitializing) return;
  isSongsInitializing = true;

  // Assign Songs DOM elements
  songSearchInput = document.getElementById('song-search-input');
  buttonClearSongSearch = document.getElementById('btn-clear-song-search');
  buttonExecuteSongSearch = document.getElementById('btn-execute-song-search');
  songSearchStatusBar = document.getElementById('song-search-status-bar');
  songSearchStatusSpinner = document.getElementById('song-search-status-spinner');
  songSearchStatusText = document.getElementById('song-search-status-text');
  songListContainer = document.getElementById('song-list-container');
  slideDeckSongs = document.getElementById('slide-deck-songs');
  slideDeckContainer = slideDeckSongs;
  activeSongTitle = document.getElementById('active-song-title');
  buttonDeckEditSong = document.getElementById('btn-deck-edit-song');

  // Read Song configuration from LocalStorage
  loadSongLocalStorage();

  // Attach search, virtual list, font scale, and editor event listeners once
  if (!isSongEventsBound)
  {
    isSongEventsBound = true;
    initDeckFontControls();
    initSongSearchEvents();
    initSongEditorEvents();
    initVirtualSongListEvents();
  }

  try
  {
    const localFetchId = ++currentSongSlidesFetchId;
    const targetSongId = selectedSongId;

    // Concurrently fetch songs catalog and pre-fetch initial song slides in parallel
    const [songsResult, targetSongData] = await Promise.all([
      fetch('/api/songs').then(async (r) =>
      {
        if (!r.ok) return { list: null, version: null };
        return { list: await r.json(), version: parseSongsVersionFromResponse(r) };
      }).catch(() => ({ list: null, version: null })),
      targetSongId ? fetch(`/api/songs/${targetSongId}`, { cache: 'no-store' }).then(r => (r.ok ? r.json() : null)).catch(() => null) : Promise.resolve(null)
    ]);

    const songsFetchResultJson = songsResult.list;
    if (songsResult.version) lastKnownSongsVersion = songsResult.version;

    if (songsFetchResultJson && songsFetchResultJson.length > 0)
    {
      songsCache = songsFetchResultJson;
      if (selectedSongId === 0 || !songsCache.some(s => Number(s.id) === Number(selectedSongId)))
      {
        selectedSongId = songsFetchResultJson[0].id;
      }
    }

    if (targetSongData && targetSongData.id)
    {
      songSlidesTextCache.set(Number(targetSongData.id), targetSongData);
    }

    if (localFetchId === currentSongSlidesFetchId && songsCache)
    {
      loadSongsList();

      if (selectedSongId)
      {
        scrollToSongInList(selectedSongId);
      }

      await loadSongSlides();
      scheduleSongsIndex(songsCache);
    }
  }
  catch (err)
  {
    console.error('Error initializing Songs system:', err);
  }
  finally
  {
    isSongsInitializing = false;
  }
}

function clearSelectedSongDeck(message = 'Select a song from the library on the left.')
{
  selectedSongId = 0;
  setStorageItem('selectedSongId', null);
  if (slideDeckSongs)
  {
    slideDeckSongs.innerHTML = `<div style="grid-column: 1/-1; text-align: center; color: var(--text-muted); padding: 48px;">${escapeHtml(message)}</div>`;
  }
  if (activeSongTitle) activeSongTitle.textContent = 'Select a Song';
  if (buttonDeckEditSong) buttonDeckEditSong.style.display = 'none';
}

async function reloadSongsCache()
{
  try
  {
    const songsFetchResult = await fetch('/api/songs');
    if (!songsFetchResult.ok) return false;
    const parsedVersion = parseSongsVersionFromResponse(songsFetchResult);
    if (parsedVersion) lastKnownSongsVersion = parsedVersion;
    const songsFetchResultJson = await songsFetchResult.json();

    if (Array.isArray(songsFetchResultJson))
    {
      songsCache = songsFetchResultJson;
      if (!isContentSearchMode)
      {
        loadSongsList(currentSearchQuery, false);
      }
      scheduleSongsIndex(songsCache);
      return true;
    }
  }
  catch (err)
  {
    console.error('Error reloading songs cache:', err);
  }
  return false;
}

async function handleSongsChanged(change)
{
  const action = (change && change.action) || 'bulk';
  const changedId = (change && change.songId) ? Number(change.songId) : null;
  const changedIds = (change && Array.isArray(change.songIds)) ? change.songIds.map(Number) : null;

  if (change && change.version)
  {
    lastKnownSongsVersion = Number(change.version);
  }

  // Invalidate local slide cache for affected song(s)
  if (changedId)
  {
    songSlidesTextCache.delete(changedId);
  }
  else if (changedIds && changedIds.length > 0)
  {
    changedIds.forEach(id => songSlidesTextCache.delete(id));
  }
  else
  {
    songSlidesTextCache.clear();
  }

  await reloadSongsCache();

  // Keep lyrics content search results fresh if currently in content search mode
  if (isContentSearchMode && currentSearchQuery)
  {
    executeContentSearch(true);
  }

  // Refresh or clear currently open slide deck if the selected song was affected
  const curId = Number(selectedSongId) || 0;
  if (!curId) return;

  const isSelectedAffected = (changedId && changedId === curId) ||
    (changedIds && changedIds.includes(curId)) ||
    (!changedId && !changedIds);

  if (!isSelectedAffected) return;

  const stillExists = songsCache ? songsCache.some(s => Number(s.id) === curId) : true;
  if (action === 'delete' || !stillExists)
  {
    clearSelectedSongDeck('This song was deleted. Select another song from the library.');
    if (typeof window.showPresenterToast === 'function')
    {
      window.showPresenterToast('Selected song was deleted', 'warn', 2400);
    }
    return;
  }

  const prevScrollTop = slideDeckSongs ? slideDeckSongs.scrollTop : 0;
  const reloaded = await fetchAndLoadSongSlides(curId, true);
  if (reloaded && slideDeckSongs)
  {
    slideDeckSongs.scrollTop = prevScrollTop;
  }
}

async function handleSongsSyncMeta(serverVersion)
{
  if (!songsCache)
  {
    await initSongs();
    return;
  }

  const srvVer = Number(serverVersion) || 0;
  if (!srvVer) return;

  if (!lastKnownSongsVersion)
  {
    lastKnownSongsVersion = srvVer;
    return;
  }

  if (srvVer !== Number(lastKnownSongsVersion))
  {
    lastKnownSongsVersion = srvVer;
    songSlidesTextCache.clear();
    await reloadSongsCache();

    if (isContentSearchMode && currentSearchQuery)
    {
      executeContentSearch(true);
    }

    const curId = Number(selectedSongId) || 0;
    if (curId)
    {
      const stillExists = songsCache ? songsCache.some(s => Number(s.id) === curId) : true;
      if (!stillExists)
      {
        clearSelectedSongDeck('This song was deleted while offline. Select another song.');
      }
      else
      {
        const prevScrollTop = slideDeckSongs ? slideDeckSongs.scrollTop : 0;
        const reloaded = await fetchAndLoadSongSlides(curId, true);
        if (reloaded && slideDeckSongs)
        {
          slideDeckSongs.scrollTop = prevScrollTop;
        }
      }
    }
  }
}

function ensureSongsInitialized()
{
  if (!songsCache && !isSongsInitializing)
  {
    initSongs();
  }
}

function rerenderCurrentSongDeck()
{
  const curId = Number(selectedSongId) || 0;
  if (!curId) return;
  const cachedSong = songSlidesTextCache.get(curId);
  if (cachedSong)
  {
    const prevScrollTop = slideDeckSongs ? slideDeckSongs.scrollTop : 0;
    renderSongSlides(cachedSong);
    if (slideDeckSongs) slideDeckSongs.scrollTop = prevScrollTop;
  }
  updateVirtualSongList(true);
}

window.handleSongsChanged = handleSongsChanged;
window.handleSongsSyncMeta = handleSongsSyncMeta;
window.ensureSongsInitialized = ensureSongsInitialized;
window.rerenderCurrentSongDeck = rerenderCurrentSongDeck;

//#region Virtualized Songs List Engine
function loadSongsList(songSearchQuery, resetScroll = false)
{
  if (contentSearchAbortController)
  {
    contentSearchAbortController.abort();
    contentSearchAbortController = null;
  }

  if (!songsCache)
  {
    console.warn('Songs cache not available');
    return;
  }

  isContentSearchMode = false;
  if (songSearchStatusBar) songSearchStatusBar.style.display = 'none';
  if (songSearchStatusSpinner) songSearchStatusSpinner.style.display = 'none';

  const rawQuery = (songSearchQuery !== undefined ? songSearchQuery : (songSearchInput ? songSearchInput.value : '')).trim();
  currentSearchQuery = rawQuery;

  if (rawQuery.length > 0)
  {
    prepareSongsIndex(songsCache);
    const queryLower = rawQuery.toLowerCase();
    const hasWildcard = rawQuery.includes('*');
    const queryNoWildcard = hasWildcard ? queryLower.replace(/\*/g, '') : queryLower;
    const qPattern = window.TamilPhonetic ? window.TamilPhonetic.compileQueryPattern(rawQuery) : null;
    const hasPattern = !!(window.TamilPhonetic && qPattern && qPattern.wordItems.length > 0);

    const queryClean = queryNoWildcard.trim();

    const getTitleTier = (textLower, tokenInfos, tokens, origText) =>
    {
      if (!textLower) return 99;
      const trimmedLower = textLower.trimStart();

      // Rank 1 / 2: direct non-phonetic text match (when query has no wildcard)
      if (!hasWildcard)
      {
        if (trimmedLower.startsWith(queryLower)) return 1;
        if (trimmedLower.includes(queryLower)) return 2;
      }

      // Rank 3 / 4: phonetic match (start vs middle)
      if (hasPattern)
      {
        const phoneticResult = tokenInfos
          ? window.TamilPhonetic.matchTokenInfosWithKeys(tokenInfos, tokens, textLower, qPattern, queryLower)
          : window.TamilPhonetic.matchWithPrecomputedKeys(origText, qPattern, rawQuery);

        if (phoneticResult.matched)
        {
          const isFallbackTextMatch = Boolean(
            phoneticResult.matchedTokens &&
            phoneticResult.matchedTokens.length === 1 &&
            phoneticResult.matchedTokens[0] === queryLower &&
            (!queryClean || !trimmedLower.startsWith(queryClean))
          );
          return (!isFallbackTextMatch && phoneticResult.matchStartIndex === 0) ? 3 : 4;
        }
      }

      return 99;
    };

    const getFieldMatchKind = (textLower, tokenInfos, tokens, origText) =>
    {
      if (!textLower) return null;
      const trimmedLower = textLower.trimStart();

      // 1. Direct fast substring match
      if (!hasWildcard)
      {
        if (trimmedLower.startsWith(queryLower)) return 'start';
      }

      // 2. High-performance phonetic match using precomputed token infos
      if (hasPattern)
      {
        const phoneticResult = tokenInfos
          ? window.TamilPhonetic.matchTokenInfosWithKeys(tokenInfos, tokens, textLower, qPattern, queryLower)
          : window.TamilPhonetic.matchWithPrecomputedKeys(origText, qPattern, rawQuery);

        if (phoneticResult.matched)
        {
          const isFallbackTextMatch = Boolean(
            phoneticResult.matchedTokens &&
            phoneticResult.matchedTokens.length === 1 &&
            phoneticResult.matchedTokens[0] === queryLower &&
            (!queryClean || !trimmedLower.startsWith(queryClean))
          );
          return (!isFallbackTextMatch && phoneticResult.matchStartIndex === 0) ? 'start' : 'mid';
        }
      }

      if (!hasWildcard && textLower.includes(queryLower))
      {
        return 'mid';
      }

      return null;
    };

    const scoredSongs = [];

    for (let i = 0; i < songsCache.length; i++)
    {
      const song = songsCache[i];
      const nameLower = song._nameLower !== undefined ? song._nameLower : (song.name || '').toLowerCase();
      const title2Lower = song._title2Lower !== undefined ? song._title2Lower : ((song.title2 && song.title2.toLowerCase() !== 'null') ? song.title2.toLowerCase() : '');
      const firstLineLower = song._firstLineLower !== undefined ? song._firstLineLower : (song.firstLine || '').toLowerCase();

      // Ranks 1-2: non-phonetic title match; Ranks 3-4: phonetic title match
      let tier = getTitleTier(nameLower, song._nameTokenInfos, song._nameTokens, song.name);
      if (tier > 1 && title2Lower)
      {
        tier = Math.min(tier, getTitleTier(title2Lower, song._title2TokenInfos, song._title2Tokens, song.title2));
      }

      // Ranks 5-6: first slide regular or phonetic match
      if (tier > 4 && firstLineLower)
      {
        const firstLineMatchKind = getFieldMatchKind(firstLineLower, song._firstLineTokenInfos, song._firstLineTokens, song.firstLine);
        if (firstLineMatchKind === 'start')
        {
          tier = 5;
        }
        else if (firstLineMatchKind === 'mid')
        {
          tier = 6;
        }
      }

      if (tier <= 6)
      {
        scoredSongs.push({ song, tier, nameLower });
      }
    }

    // Sort by priority rank (1-6), then alphabetically by song title (Name)
    scoredSongs.sort((a, b) =>
    {
      if (a.tier !== b.tier) return a.tier - b.tier;
      return songNameCollator.compare(a.nameLower, b.nameLower);
    });

    currentFilteredSongs = scoredSongs.map(item => item.song);
  }
  else
  {
    currentFilteredSongs = songsCache.slice();
  }

  if (resetScroll && songListContainer)
  {
    songListContainer.scrollTop = 0;
  }

  updateVirtualSongList(true);
}

function updateVirtualSongList(force = false)
{
  if (!songListContainer) return;

  const totalCount = currentFilteredSongs.length;

  if (totalCount === 0)
  {
    songListContainer.innerHTML = '<div style="padding: 24px 16px; font-size: 13px; color: var(--color-font-muted); text-align: center;">No songs found</div>';
    virtualLastRenderRange = { start: -1, end: -1 };
    return;
  }

  const viewportHeight = songListContainer.clientHeight;
  if (viewportHeight === 0) return;

  const scrollTop = songListContainer.scrollTop;
  const rawStartIndex = Math.floor(scrollTop / SONG_ITEM_HEIGHT);
  const rawEndIndex = Math.ceil((scrollTop + viewportHeight) / SONG_ITEM_HEIGHT);

  const startIndex = Math.max(0, rawStartIndex - SONG_BUFFER_COUNT);
  const endIndex = Math.min(totalCount, rawEndIndex + SONG_BUFFER_COUNT);

  if (!force && startIndex === virtualLastRenderRange.start && endIndex === virtualLastRenderRange.end)
  {
    return;
  }

  virtualLastRenderRange = { start: startIndex, end: endIndex };

  const topPadding = startIndex * SONG_ITEM_HEIGHT;
  const bottomPadding = Math.max(0, (totalCount - endIndex) * SONG_ITEM_HEIGHT);

  const songFontFamily = `'Baloo Thambi 2', 'Baloo Thambi', 'Mukta Malar', 'Noto Sans Tamil', var(--font-display)`;

  const currentLiveSongId = (window.liveState && window.liveState.status === 'live' && window.liveState.type === 'song')
    ? Number(window.liveState.songId)
    : (typeof liveState !== 'undefined' && liveState && liveState.status === 'live' && liveState.type === 'song')
      ? Number(liveState.songId)
      : null;

  let html = `<div class="virtual-spacer-top" style="height: ${topPadding}px;"></div>`;

  for (let i = startIndex; i < endIndex; i++)
  {
    const song = currentFilteredSongs[i];
    const isSelected = selectedSongId && Number(selectedSongId) === Number(song.id);
    const isLive = currentLiveSongId && currentLiveSongId === Number(song.id);

    const rawFont = song.font;
    const effectiveFont = (typeof window.getEffectiveSongFont === 'function')
      ? window.getEffectiveSongFont(rawFont)
      : (rawFont || 'Baloo Thambi 2');
    const itemFontFamily = `"${effectiveFont}", 'Baloo Thambi 2', 'Baloo Thambi', 'Mukta Malar', 'Noto Sans Tamil', var(--font-display)`;

    const classes = ['song-searchresult'];
    if (isSelected) classes.push('selected');
    if (isLive) classes.push('live');

    const displayName = song.name || '';
    
    // Highlight matched characters in song title
    const highlightedName = (currentSearchQuery && window.TamilPhonetic)
      ? window.TamilPhonetic.highlightMatchedCharacters(displayName, currentSearchQuery)
      : escapeHtml(displayName);

    // In content search mode, show matched line with highlights; in title/firstLine search mode, show clean first line with highlights if matched
    let previewLineHtml = '&nbsp;';
    if (isContentSearchMode && song.matchedLine)
    {
      const slideBadge = song.matchedSlideIndex ? `<span style="opacity: 0.75; font-size: 10px; margin-right: 4px;">[S${song.matchedSlideIndex}]</span>` : '';
      const badgeText = song.matchedSlideIndex ? `[S${song.matchedSlideIndex}] ` : '';
      const containerW = songListContainer.clientWidth || 0;
      const badgeW = badgeText ? measurePreviewTextWidth(badgeText, `10px ${songFontFamily}`) : 0;
      const availPreviewW = Math.max(80, containerW - 20 - badgeW);
      const highlightedMatch = (currentSearchQuery && window.TamilPhonetic)
        ? formatSearchPreviewLineHtml(song.matchedLine, currentSearchQuery, availPreviewW, songFontFamily)
        : escapeHtml(song.matchedLine);
      previewLineHtml = `${slideBadge}${highlightedMatch}`;
    }
    else if (song.firstLine)
    {
      previewLineHtml = (currentSearchQuery && window.TamilPhonetic)
        ? window.TamilPhonetic.highlightMatchedCharacters(song.firstLine, currentSearchQuery)
        : escapeHtml(song.firstLine);
    }

    const titleAttr = escapeHtml(song.matchedLine || song.firstLine || song.name || '');

    html += `
      <div class="${classes.join(' ')}" data-id="${song.id}" data-matched-slide="${song.matchedSlideIndex || 1}">
        <div class="song-searchresult-name" style="font-family: ${songFontFamily};">
          ${highlightedName}
        </div>
        <div class="song-searchresult-previewfirstline" style="font-family: ${songFontFamily};" title="${titleAttr}">
          ${previewLineHtml}
        </div>
      </div>
    `;
  }

  html += `<div class="virtual-spacer-bottom" style="height: ${bottomPadding}px;"></div>`;

  songListContainer.innerHTML = html;
}

window.updateVirtualSongList = updateVirtualSongList;

function initVirtualSongListEvents()
{
  if (!songListContainer) return;

  songListContainer.addEventListener('scroll', () =>
  {
    if (virtualScrollAnimationId) cancelAnimationFrame(virtualScrollAnimationId);
    virtualScrollAnimationId = requestAnimationFrame(() =>
    {
      updateVirtualSongList(false);
    });
  }, { passive: true });

  songListContainer.addEventListener('click', async (event) =>
  {
    const item = event.target.closest('.song-searchresult');
    if (!item) return;

    const targetSongId = Number(item.getAttribute('data-id'));
    const matchedSlide = Number(item.getAttribute('data-matched-slide')) || 1;
    if (!targetSongId) return;

    selectSong(targetSongId, false);
    const isLoaded = await loadSongSlides();
    if (isLoaded && slideDeckSongs)
    {
      // If user clicked a content search result with a matched slide index, jump to it
      if (isContentSearchMode && matchedSlide > 1)
      {
        selectSongSlide(matchedSlide);
        scrollToIndexInList(slideDeckSongs, matchedSlide - 1);
      }
      else
      {
        selectSongSlide(0);
      }
    }
  });

  if (window.ResizeObserver)
  {
    let resizeRafId = null;
    const songListResizeObserver = new ResizeObserver(() =>
    {
      if (resizeRafId) cancelAnimationFrame(resizeRafId);
      resizeRafId = requestAnimationFrame(() =>
      {
        if (songListContainer && songListContainer.clientHeight > 0)
        {
          updateVirtualSongList(true);
        }
      });
    });
    songListResizeObserver.observe(songListContainer);
  }
}

function scrollToSongInList(targetSongId)
{
  if (!songListContainer || !currentFilteredSongs || currentFilteredSongs.length === 0) return;

  const index = currentFilteredSongs.findIndex(s => Number(s.id) === Number(targetSongId));
  if (index >= 0)
  {
    const itemTop = index * SONG_ITEM_HEIGHT;
    const viewportHeight = songListContainer.clientHeight || 400;
    const targetScroll = Math.max(0, itemTop - (viewportHeight / 2) + (SONG_ITEM_HEIGHT / 2));
    songListContainer.scrollTop = targetScroll;
    updateVirtualSongList(true);
  }
}

window.scrollToSongInList = scrollToSongInList;
//#endregion

async function loadSongSlides()
{
  const cachedSong = songSlidesTextCache.get(selectedSongId);
  if (cachedSong && cachedSong.slides && cachedSong.slides.length > 0)
  {
    renderSongSlides(cachedSong);
    return true;
  }
  else
  {
    return await fetchAndLoadSongSlides(selectedSongId, false);
  }
}

async function fetchAndLoadSongSlides(targetSongId, silentRefresh = false)
{
  const localSongId = Number(targetSongId);
  if (!localSongId) return false;
  const localFetchId = ++currentSongSlidesFetchId;

  try
  {
    const songFetchResult = await fetch(`/api/songs/${localSongId}`, { cache: 'no-store' });

    if (localFetchId !== currentSongSlidesFetchId) return false;

    if (!songFetchResult.ok)
    {
      if (songFetchResult.status === 404)
      {
        songSlidesTextCache.delete(localSongId);
        if (Number(selectedSongId) === localSongId)
        {
          clearSelectedSongDeck('This song is no longer available.');
        }
        return false;
      }
      if (!silentRefresh && slideDeckSongs)
      {
        slideDeckSongs.innerHTML = '<div style="grid-column: 1/-1; text-align: center; color: var(--text-muted); padding: 36px;">Error loading song slides.</div>';
      }
      console.error(`Failed to fetch song ${localSongId}:`, songFetchResult.statusText);
      return false;
    }

    const song = await songFetchResult.json();
    if (song && song.slides && song.slides.length > 0)
    {
      if (songSlidesTextCache.size >= maxSongSlidesTextCache)
      {
        const oldestKey = songSlidesTextCache.keys().next().value;
        if (oldestKey) songSlidesTextCache.delete(oldestKey);
      }
      songSlidesTextCache.set(localSongId, song);

      renderSongSlides(song);
      return true;
    }
    else
    {
      if (slideDeckSongs) slideDeckSongs.innerHTML = '<div style="grid-column: 1/-1; text-align: center; color: var(--text-muted); padding: 36px;">No slides available.</div>';
      return false;
    }
  }
  catch (err)
  {
    console.error('Error fetching song slides:', err);
    if (!silentRefresh && slideDeckSongs && localFetchId === currentSongSlidesFetchId)
    {
      slideDeckSongs.innerHTML = `
        <div style="grid-column: 1/-1; text-align: center; color: var(--color-font-muted); padding: 40px 16px;">
          <div style="margin-bottom: 10px;">Offline — could not load slides for this song.</div>
          <button type="button" class="btn-secondary" onclick="loadSongSlides()" style="padding: 6px 14px; font-size: 12px;">Retry</button>
        </div>
      `;
    }
    return false;
  }
}

//#region Selection
function selectSong(targetSongId, scrollIntoView = false)
{
  selectedSongId = Number(targetSongId);
  setStorageItem('selectedSongId', selectedSongId);

  updateVirtualSongList(true);

  if (scrollIntoView)
  {
    scrollToSongInList(selectedSongId);
  }
}

function selectSongSlide(targetSlideIndex)
{
  selectedSongSlide = targetSlideIndex;
  setSelectedIndexInList(slideDeckSongs, targetSlideIndex - 1);
}
//#endregion

//#region Slide Deck Rendering
function renderSongSlides(song)
{
  slideDeckSongs.innerHTML = '';

  const rawFont = song.font;
  const effectiveFont = (typeof window.getEffectiveSongFont === 'function')
    ? window.getEffectiveSongFont(rawFont)
    : (rawFont || 'Baloo Thambi 2');
  const songFontFamily = `"${effectiveFont}", 'Baloo Thambi 2', 'Baloo Thambi', 'Mukta Malar', 'Noto Sans Tamil', var(--font-display)`;
  const standardTitleFontFamily = `'Baloo Thambi 2', 'Baloo Thambi', 'Mukta Malar', 'Noto Sans Tamil', var(--font-display)`;

  activeSongTitle.textContent = song.name;
  activeSongTitle.style.fontFamily = standardTitleFontFamily;
  
  if (buttonDeckEditSong) buttonDeckEditSong.style.display = 'inline-flex';

  const slides = song.slides;

  if (slides.length === 0)
  {
    slideDeckSongs.innerHTML = 'This song has no slides.';
    return;
  }

  slides.forEach((slide) =>
  {
    const card = document.createElement('div');
    card.className = 'slide-card';
    card.setAttribute('data-slide-index', slide.slideIndex);

    const isLiveSong = window.liveState && window.liveState.status === 'live' && window.liveState.type === 'song';
    const isThisSlideLive = isLiveSong &&
      Number(window.liveState.songId) === Number(song.id) &&
      Number(window.liveState.slideIndex) === Number(slide.slideIndex);

    if (isThisSlideLive)
    {
      card.classList.add('live');
    }

    const rawSlide = slide.rawSlide || slide.cleanSlide || (Array.isArray(slide.lines) ? slide.lines.join('<BR>') : '');
    const hasTable = (typeof window.SlideTable !== 'undefined') && window.SlideTable.isTable(rawSlide);

    let cardContentHtml = '';
    if (hasTable)
    {
      const tempDiv = document.createElement('div');
      window.SlideTable.renderSlide(rawSlide, tempDiv, {
        lineClassName: 'slide-line',
        gapClassName: 'slide-line-gap',
        searchQuery: currentSearchQuery
      });
      cardContentHtml = tempDiv.innerHTML;
    }
    else
    {
      const lines = slide.lines || [];
      const highlightedLines = (currentSearchQuery && window.TamilPhonetic)
        ? highlightSlideLines(lines, currentSearchQuery)
        : lines.map(l => escapeHtml(l));
      cardContentHtml = lines.map((line, idx) => {
        const trimmed = line ? line.trim() : '';
        if (!trimmed) return `<div class="slide-line-gap">&nbsp;</div>`;
        return `<div>${highlightedLines[idx]}</div>`;
      }).join('');
    }

    card.innerHTML = `
      <span class="slide-card-badge" style="display: ${isThisSlideLive ? 'inline-block' : 'none'};">LIVE</span>
      <div class="slide-card-content" style="font-family: ${songFontFamily};">
        ${cardContentHtml}
      </div>
    `;

    card._vvEmphasisSource = {
      type: 'song',
      songId: Number(song.id),
      slideIndex: Number(slide.slideIndex),
      title: `${song.name || 'Song'} • Slide ${slide.slideIndex}`,
      lines: Array.isArray(slide.lines) ? slide.lines.slice() : [],
      rawSlide: rawSlide,
      font: rawFont || ''
    };

    card.addEventListener('click', () =>
    {
      selectSongSlide(slide.slideIndex);
      presentSlide(slide);
    });

    slideDeckSongs.appendChild(card);
  });

  if (typeof highlightActiveInDecks === 'function' && window.liveState)
  {
    highlightActiveInDecks(window.liveState);
  }
  else if (typeof window.refreshDeckEmphasisPreviews === 'function')
  {
    window.refreshDeckEmphasisPreviews();
  }
}

function presentSlide(slide, slideIndexOverride)
{
  if (typeof window.isServerConnected === 'function' && !window.isServerConnected())
  {
    if (typeof window.showOfflineToast === 'function')
    {
      window.showOfflineToast('Offline — slide not sent to display');
    }
    return;
  }

  const targetSongId = slide ? (slide.songId || slide.songid || slide.id || selectedSongId) : selectedSongId;
  const targetSlideIndex = slideIndexOverride !== undefined ? slideIndexOverride : (slide ? slide.slideIndex : 1);
  const payload = {
    type: 'song',
    songId: targetSongId,
    slideIndex: targetSlideIndex
  };

  if (socket && socket.connected)
  {
    socket.emit('action:present', payload);
  }
  else if (typeof window.showOfflineToast === 'function')
  {
    window.showOfflineToast('Offline — slide not sent to display');
  }
}
//#endregion

//#region List Scrolling and Selection Helpers
function scrollToIndexInList(container, index)
{
  if (!container || !container.children) return;
  if (index === 0) container.scrollTop = 0;
  else 
  {
    const activeItem = container.children[index];
    if (activeItem) activeItem.scrollIntoView({ block: 'nearest', behavior: 'auto' }); 
  }
}

function setSelectedIndexInList(container, activeIndex)
{
  if (!container || !container.children) return;
  const items = container.children;
  for (let i = 0; i < items.length; i++)
  {
    items[i].classList.toggle('selected', i === activeIndex);
  }
}

function setSelectedDataItemInList(container, attributeName, attributeValue)
{
  if (container === songListContainer && attributeName === 'data-id')
  {
    selectedSongId = Number(attributeValue);
    updateVirtualSongList(true);
    return;
  }
  const items = container.children;
  for (let i = 0; i < items.length; i++)
  {
    const item = items[i];
    const isMatch = Number(item.getAttribute(attributeName)) === Number(attributeValue);
    item.classList.toggle('selected', isMatch);
  }
}

function scrollToDataItemInList(container, attributeName, attributeValue)
{
  if (container === songListContainer && attributeName === 'data-id')
  {
    scrollToSongInList(attributeValue);
    return;
  }
  const items = container.children;
  for (let i = 0; i < items.length; i++)
  {
    const item = items[i];
    const isMatch = Number(item.getAttribute(attributeName)) === Number(attributeValue);
    if (isMatch)
    {
      item.scrollIntoView({ block: 'nearest', behavior: 'auto' });
      break;
    }
  }
}
//#endregion

//#region Server-Side Song Content Search Engine
async function executeContentSearch(preserveSelection = false)
{
  const query = (songSearchInput ? songSearchInput.value : '').trim();
  if (!query)
  {
    loadSongsList('', true);
    return;
  }

  // Cancel any existing search in progress
  if (contentSearchAbortController)
  {
    contentSearchAbortController.abort();
    contentSearchAbortController = null;
  }

  contentSearchAbortController = new AbortController();
  const currentController = contentSearchAbortController;
  currentSearchQuery = query;

  if (buttonExecuteSongSearch)
  {
    buttonExecuteSongSearch.classList.add('active');
  }

  if (!songSearchStatusBar) songSearchStatusBar = document.getElementById('song-search-status-bar');
  if (!songSearchStatusSpinner) songSearchStatusSpinner = document.getElementById('song-search-status-spinner');
  if (!songSearchStatusText) songSearchStatusText = document.getElementById('song-search-status-text');

  if (!preserveSelection && songSearchStatusBar)
  {
    songSearchStatusBar.style.display = 'flex';
    if (songSearchStatusSpinner)
    {
      songSearchStatusSpinner.style.display = 'inline-flex';
    }
    if (songSearchStatusText)
    {
      songSearchStatusText.textContent = `Searching lyrics for "${query}"...`;
    }
  }

  isContentSearchMode = true;
  if (!preserveSelection)
  {
    currentFilteredSongs = [];
    if (songListContainer)
    {
      songListContainer.scrollTop = 0;
    }
    updateVirtualSongList(true);
  }

  try
  {
    const response = await fetch(`/api/songs/search?q=${encodeURIComponent(query)}`, {
      signal: currentController.signal
    });

    if (!response.ok)
    {
      throw new Error(`Search failed with HTTP ${response.status}`);
    }

    const totalHeader = Number(response.headers.get('X-Total-Matches'));
    const isTruncated = response.headers.get('X-Results-Truncated') === 'true';
    const results = await response.json();
    currentFilteredSongs = Array.isArray(results) ? results : [];

    if (songSearchStatusSpinner)
    {
      songSearchStatusSpinner.style.display = 'none';
    }

    if (songSearchStatusBar && songSearchStatusText)
    {
      const count = currentFilteredSongs.length;
      if (isTruncated && Number.isFinite(totalHeader) && totalHeader > count)
      {
        songSearchStatusText.textContent = `Showing top ${count} of ${totalHeader} matching songs for "${query}" — refine search to see more`;
      }
      else
      {
        songSearchStatusText.textContent = `${count} ${count === 1 ? 'song' : 'songs'} matched lyrics for "${query}"`;
      }
    }

    updateVirtualSongList(true);

    // Auto-select first result if available (only on user-initiated search)
    if (!preserveSelection && currentFilteredSongs.length > 0)
    {
      const first = currentFilteredSongs[0];
      selectSong(first.id, false);
      loadSongSlides().then(isLoaded =>
      {
        if (isLoaded && first.matchedSlideIndex > 1 && slideDeckSongs)
        {
          selectSongSlide(first.matchedSlideIndex);
          scrollToIndexInList(slideDeckSongs, first.matchedSlideIndex - 1);
        }
      });
    }
  }
  catch (err)
  {
    if (err.name === 'AbortError')
    {
      return; // gracefully cancelled by another user action
    }
    console.error('Error executing song lyrics search:', err);
    if (songSearchStatusSpinner)
    {
      songSearchStatusSpinner.style.display = 'none';
    }
    if (songSearchStatusText)
    {
      songSearchStatusText.textContent = `Search error: ${err.message}`;
    }
  }
  finally
  {
    if (buttonExecuteSongSearch)
    {
      buttonExecuteSongSearch.classList.remove('active');
    }
    if (contentSearchAbortController === currentController)
    {
      contentSearchAbortController = null;
    }
  }
}
//#endregion

//#region Song Search Input Events
function initSongSearchEvents()
{
  if (!songSearchInput) return;

  const updateClearButtonVisibility = () =>
  {
    if (buttonClearSongSearch)
    {
      buttonClearSongSearch.style.display = songSearchInput.value ? 'flex' : 'none';
    }
  };

  updateClearButtonVisibility();

  // Lazy-index on search focus if background idle indexing hasn't run yet
  songSearchInput.addEventListener('focus', () =>
  {
    if (songsCache)
    {
      cancelScheduledSongsIndex();
      prepareSongsIndex(songsCache);
    }
  });

  // 1. Live Client-Side Filtering as user types (Title & Phonetic Title matching)
  songSearchInput.addEventListener('input', () =>
  {
    const query = songSearchInput.value;
    updateClearButtonVisibility();

    if (songSearchDebounceTimer)
    {
      clearTimeout(songSearchDebounceTimer);
    }

    // Debounce rapid typing by 120ms to eliminate UI jitter while remaining instant
    if (!query)
    {
      loadSongsList('', true);
    }
    else
    {
      songSearchDebounceTimer = setTimeout(() =>
      {
        loadSongsList(query, true);
      }, 120);
    }
  });

  // 2. Keyboard shortcuts (Enter triggers server lyrics search, Escape clears)
  songSearchInput.addEventListener('keydown', (e) =>
  {
    if (e.key === 'Enter')
    {
      e.preventDefault();
      if (songSearchDebounceTimer) clearTimeout(songSearchDebounceTimer);
      executeContentSearch();
    }
    else if (e.key === 'Escape' && songSearchInput.value)
    {
      e.preventDefault();
      if (songSearchDebounceTimer) clearTimeout(songSearchDebounceTimer);
      songSearchInput.value = '';
      updateClearButtonVisibility();
      loadSongsList('', true);
    }
  });

  // 3. Clear button click
  if (buttonClearSongSearch)
  {
    buttonClearSongSearch.addEventListener('click', () =>
    {
      if (songSearchDebounceTimer) clearTimeout(songSearchDebounceTimer);
      songSearchInput.value = '';
      songSearchInput.focus();
      updateClearButtonVisibility();
      loadSongsList('', true);
    });
  }

  // 4. Search submit button click (Server-side lyrics content search)
  if (buttonExecuteSongSearch)
  {
    buttonExecuteSongSearch.addEventListener('click', (e) =>
    {
      e.preventDefault();
      executeContentSearch();
    });
  }
}
//#endregion

const SEARCH_TOKEN_SEP_REGEX_SOURCE = '[\\s,;:.!?"\'()\\[\\]{}<>\\/\\\\|\\-_=+~`@#$%^&]+';
let previewMeasureCanvasCtx = null;

function measurePreviewTextWidth(text, fontSpec)
{
  if (!text) return 0;
  try
  {
    if (!previewMeasureCanvasCtx)
    {
      const canvas = document.createElement('canvas');
      previewMeasureCanvasCtx = canvas.getContext('2d');
    }
    if (!previewMeasureCanvasCtx) return 0;
    previewMeasureCanvasCtx.font = fontSpec;
    return previewMeasureCanvasCtx.measureText(text).width;
  }
  catch (e)
  {
    return 0;
  }
}

function escapeRegexChars(str)
{
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function findSearchHighlightRanges(text, query)
{
  const ranges = [];
  if (!text || !query || !query.trim() || !window.TamilPhonetic) return ranges;

  const matchRes = window.TamilPhonetic.matchContiguousPhoneticPhrase(text, query);
  if (!matchRes.matched) return ranges;

  if (matchRes.matchedTokens && matchRes.matchedTokens.length > 0)
  {
    const cleanTokens = matchRes.matchedTokens
      .map(tok => String(tok).replace(/<[^>]*>/g, '').trim())
      .filter(Boolean)
      .map(escapeRegexChars);

    if (cleanTokens.length > 0)
    {
      try
      {
        const phraseRegex = new RegExp(cleanTokens.join(SEARCH_TOKEN_SEP_REGEX_SOURCE), 'gi');
        let m;
        while ((m = phraseRegex.exec(text)) !== null)
        {
          if (m[0].length === 0) break;
          ranges.push([m.index, m.index + m[0].length]);
        }
        if (ranges.length > 0) return ranges;
      }
      catch (e) {}
    }
  }

  const wordTokens = (matchRes.matchedWordTokens && matchRes.matchedWordTokens.length > 0)
    ? matchRes.matchedWordTokens
    : matchRes.matchedTokens;

  if (wordTokens && wordTokens.length > 0)
  {
    const cleanWords = wordTokens
      .map(tok => String(tok).replace(/<[^>]*>/g, '').trim())
      .filter(Boolean)
      .map(escapeRegexChars);

    if (cleanWords.length > 0)
    {
      try
      {
        const wordRegex = new RegExp(cleanWords.join('|'), 'gi');
        let m;
        while ((m = wordRegex.exec(text)) !== null)
        {
          if (m[0].length === 0) break;
          ranges.push([m.index, m.index + m[0].length]);
        }
        if (ranges.length > 0) return ranges;
      }
      catch (e) {}
    }
  }

  try
  {
    const qClean = escapeRegexChars(query.trim());
    const directRegex = new RegExp(qClean, 'gi');
    let m;
    while ((m = directRegex.exec(text)) !== null)
    {
      if (m[0].length === 0) break;
      ranges.push([m.index, m.index + m[0].length]);
    }
  }
  catch (e) {}

  return ranges;
}

function mergeHighlightRanges(ranges)
{
  if (ranges.length <= 1) return ranges;
  const sorted = ranges.slice().sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged = [sorted[0].slice()];
  for (let i = 1; i < sorted.length; i++)
  {
    const prev = merged[merged.length - 1];
    const cur = sorted[i];
    if (cur[0] <= prev[1])
    {
      prev[1] = Math.max(prev[1], cur[1]);
    }
    else
    {
      merged.push(cur.slice());
    }
  }
  return merged;
}

function applyHighlightRangesToSlice(fullText, sliceStart, sliceEnd, mergedRanges)
{
  let html = '';
  let cursor = sliceStart;

  for (let i = 0; i < mergedRanges.length; i++)
  {
    let rStart = Math.max(sliceStart, mergedRanges[i][0]);
    let rEnd = Math.min(sliceEnd, mergedRanges[i][1]);
    if (rStart >= rEnd) continue;

    while (rStart < rEnd && /\s/.test(fullText[rStart])) rStart++;
    while (rEnd > rStart && /\s/.test(fullText[rEnd - 1])) rEnd--;
    if (rStart >= rEnd) continue;

    if (rStart > cursor)
    {
      html += escapeHtml(fullText.slice(cursor, rStart));
    }
    html += `<mark class="search-match-hl">${escapeHtml(fullText.slice(rStart, rEnd))}</mark>`;
    cursor = rEnd;
  }

  if (cursor < sliceEnd)
  {
    html += escapeHtml(fullText.slice(cursor, sliceEnd));
  }

  return html;
}

function formatSearchPreviewLineHtml(text, query, availWidthPx, fontFamily)
{
  if (!text) return '';
  if (!query || !window.TamilPhonetic) return escapeHtml(text);

  const merged = mergeHighlightRanges(findSearchHighlightRanges(text, query));
  if (merged.length === 0)
  {
    return escapeHtml(text);
  }

  const firstStart = merged[0][0];
  const firstEnd = merged[0][1];
  const prefix = text.slice(0, firstStart);
  const beforeWords = prefix.trim() ? prefix.trim().split(/\s+/).filter(Boolean) : [];

  if (beforeWords.length > 1 && availWidthPx > 0)
  {
    const widthUpToMatch = measurePreviewTextWidth(text.slice(0, firstEnd), `11px ${fontFamily}`);
    if (widthUpToMatch > availWidthPx)
    {
      const oneWordBefore = beforeWords[beforeWords.length - 1];
      const matchTailHtml = applyHighlightRangesToSlice(text, firstStart, text.length, merged);
      return `... ${escapeHtml(oneWordBefore)} ${matchTailHtml}`;
    }
  }

  return applyHighlightRangesToSlice(text, 0, text.length, merged);
}

function highlightSlideLines(lines, query)
{
  if (!Array.isArray(lines) || lines.length === 0) return [];
  if (!query || !window.TamilPhonetic) return lines.map(l => escapeHtml(l));

  const lineRanges = [];
  const parts = [];
  let offset = 0;

  for (let i = 0; i < lines.length; i++)
  {
    const lineStr = lines[i] ? String(lines[i]) : '';
    if (!lineStr.trim())
    {
      lineRanges.push(null);
      continue;
    }
    if (parts.length > 0)
    {
      parts.push('\n');
      offset += 1;
    }
    const start = offset;
    parts.push(lineStr);
    offset += lineStr.length;
    lineRanges.push([start, offset]);
  }

  const joined = parts.join('');
  if (!joined) return lines.map(l => escapeHtml(l));

  const merged = mergeHighlightRanges(findSearchHighlightRanges(joined, query));
  if (merged.length === 0)
  {
    return lines.map(l => escapeHtml(l));
  }

  return lines.map((line, i) =>
  {
    const lr = lineRanges[i];
    if (!lr) return escapeHtml(line);
    return applyHighlightRangesToSlice(joined, lr[0], lr[1], merged);
  });
}

function escapeHtml(str)
{
  if (!str) return '';
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

window.selectSong = selectSong;
window.selectSongSlide = selectSongSlide;
window.loadSongSlides = loadSongSlides;
window.scrollToIndexInList = scrollToIndexInList;
