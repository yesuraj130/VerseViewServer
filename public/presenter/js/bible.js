// ===========================================================================
// Presenter Console — Bible 3-Column Browser & Scripture Presentation
// ===========================================================================

let bibleVersionsCache = null;
const bibleStructureCache = new Map();
const bibleChapterTextCache = new Map();
const maxBibleChapterTextCache = 20;

// DOM Elements
let bibleVersionSelectionDropdown = null;
let bibleRecentStrip = null;
let bibleBooksList = null;
let bibleChaptersList = null;
let bibleVersesList = null;
let slideDeckBible = null;

let currentBibleChapterTextFetchId = 0;
let bibleVersionChangeHandlerAttached = false;
let isBibleInitializing = false;

// ---------------------------------------------------------------------------
// LocalStorage Helpers (Reading & Writing with Safe Fallbacks)
// ---------------------------------------------------------------------------
function getStorageItem(key, defaultValue = null)
{
  try
  {
    const sessionVal = sessionStorage.getItem(key);
    if (sessionVal !== null && sessionVal !== undefined && sessionVal !== 'null' && sessionVal !== 'undefined')
    {
      return sessionVal;
    }
  }
  catch (e) {}

  try
  {
    const localVal = localStorage.getItem(key);
    if (localVal !== null && localVal !== undefined && localVal !== 'null' && localVal !== 'undefined')
    {
      try { sessionStorage.setItem(key, localVal); } catch (e) {}
      return localVal;
    }
  }
  catch (e) {}

  return defaultValue;
}

function getNumericStorageItem(key, defaultValue = 1)
{
  const val = Number(getStorageItem(key, defaultValue));
  return (val && val > 0) ? val : defaultValue;
}

function setStorageItem(key, value)
{
  if (value === null || value === undefined)
  {
    try { sessionStorage.removeItem(key); } catch (e) {}
    try { localStorage.removeItem(key); } catch (e) {}
  }
  else
  {
    const strVal = String(value);
    try { sessionStorage.setItem(key, strVal); } catch (e) {}
    try { localStorage.setItem(key, strVal); } catch (e) {}
  }
}

function loadBibleLocalStorage()
{
  selectedBibleVersionId = getStorageItem('selectedBibleVersionId', 'tamil_ovr');
  selectedBookNumber = getNumericStorageItem('selectedBookNumber', 1);
  selectedChapterNumber = getNumericStorageItem('selectedChapterNumber', 1);
  selectedVerseNumber = getNumericStorageItem('selectedVerseNumber', 1);
}

async function ensureBibleStructure(versionId)
{
  if (!versionId) return null;
  if (bibleStructureCache.has(versionId))
  {
    return bibleStructureCache.get(versionId);
  }

  try
  {
    const res = await fetch(`/api/bible/versions?returnBibleStructure=true&versionId=${encodeURIComponent(versionId)}`);
    if (!res.ok) return null;
    const data = await res.json();
    if (data && data.bibleStructure)
    {
      bibleStructureCache.set(versionId, data.bibleStructure);
      return data.bibleStructure;
    }
  }
  catch (err)
  {
    console.error(`Error fetching Bible structure for ${versionId}:`, err);
  }
  return null;
}

async function initBible()
{
  if (isBibleInitializing) return;
  isBibleInitializing = true;

  bibleVersionSelectionDropdown = document.getElementById('bibleVersionSelectionDropdown');
  bibleRecentStrip = document.getElementById('bible-recent-strip');
  bibleBooksList = document.getElementById('bible-books-list');
  bibleChaptersList = document.getElementById('bible-chapters-list');
  bibleVersesList = document.getElementById('bible-verses-list');
  slideDeckBible = document.getElementById('slide-deck-bible');

  loadBibleLocalStorage();
  initBibleQuickJump();

  try
  {
    const localVersionId = selectedBibleVersionId || 'tamil_ovr';
    const localBookNumber = selectedBookNumber || 1;
    const localChapterNumber = selectedChapterNumber || 1;
    const localVerseNumber = selectedVerseNumber || 1;
    const localFetchId = ++currentBibleChapterTextFetchId;

    // Fast unified roundtrip: fetch versions list, structure, and current chapter text all at once
    const bibleFetchUrl = `/api/bible/versions?returnVersion=true&returnBibleStructure=true&versionId=${encodeURIComponent(localVersionId)}&bookNumber=${localBookNumber}&chapterNumber=${localChapterNumber}`;
    const bibleFetchResult = await fetch(bibleFetchUrl);
    const bibleFetchResultJson = await bibleFetchResult.json();

    bibleVersionsCache = bibleFetchResultJson.versions || [];

    let activeVersion = bibleVersionsCache.find(v => v.id === selectedBibleVersionId);
    if (!activeVersion || !activeVersion.available)
    {
      const availableVer = bibleVersionsCache.find(v => v.available);
      if (availableVer)
      {
        selectedBibleVersionId = availableVer.id;
        activeVersion = availableVer;
      }
      else if (activeVersion)
      {
        selectedBibleVersionId = activeVersion.id;
      }
      else if (bibleVersionsCache[0])
      {
        selectedBibleVersionId = bibleVersionsCache[0].id;
      }
      else
      {
        selectedBibleVersionId = 'tamil_ovr';
      }
    }

    loadBibleVersions();
    addChangeEventToBibleVersionDropdown();
    selectBibleVersion(selectedBibleVersionId);

    if (bibleFetchResultJson.bibleStructure)
    {
      bibleStructureCache.set(localVersionId, bibleFetchResultJson.bibleStructure);
    }
    if (bibleFetchResultJson.chapterTexts)
    {
      bibleChapterTextCache.set(`${localVersionId}:${localBookNumber}:${localChapterNumber}`, bibleFetchResultJson.chapterTexts);
    }

    // If activeVersion changed from localVersionId because local was unavailable, pre-fetch structure
    if (selectedBibleVersionId !== localVersionId && !bibleStructureCache.has(selectedBibleVersionId))
    {
      ensureBibleStructure(selectedBibleVersionId);
    }

    if (localFetchId === currentBibleChapterTextFetchId)
    {
      loadBibleBooks();
      setSelectedIndexInList(bibleBooksList, localBookNumber - 1);
      scrollToIndexInList(bibleBooksList, localBookNumber - 1);

      loadBibleChapter();
      setSelectedIndexInList(bibleChaptersList, localChapterNumber - 1);
      scrollToIndexInList(bibleChaptersList, localChapterNumber - 1);

      loadBibleVersesList();
      setSelectedIndexInList(bibleVersesList, localVerseNumber - 1);
      scrollToIndexInList(bibleVersesList, localVerseNumber - 1);

      const isLoaded = await loadBibleVersesSlide();
      if (isLoaded)
      {
        setSelectedIndexInList(slideDeckBible, localVerseNumber - 1);
        scrollToIndexInList(slideDeckBible, localVerseNumber - 1);
      }
    }

    initBibleSearchTabEvents();
  }
  catch (err)
  {
    console.error('Error initializing Bible system:', err);
  }
  finally
  {
    isBibleInitializing = false;
  }
}

function ensureBibleInitialized()
{
  if ((!bibleVersionsCache || bibleVersionsCache.length === 0) && !isBibleInitializing)
  {
    initBible();
  }
}

function rerenderCurrentBibleDeck()
{
  const cacheKey = `${selectedBibleVersionId}:${selectedBookNumber}:${selectedChapterNumber}`;
  const cached = bibleChapterTextCache.get(cacheKey);
  if (cached && cached.verses && cached.verses.length > 0)
  {
    const prevScrollTop = slideDeckBible ? slideDeckBible.scrollTop : 0;
    renderBibleVersesSlides(cached.verses);
    if (slideDeckBible) slideDeckBible.scrollTop = prevScrollTop;
  }
}

// ---------------------------------------------------------------------------
// Bible Scripture Search Tab Logic
// ---------------------------------------------------------------------------
let currentBibleSearchAbortCtrl = null;
let isBibleSearchTabEventsInitialized = false;
let bibleSearchCurrentQuery = '';
let bibleSearchFromBook = 1;
let bibleSearchToBook = 66;

function populateBibleSearchBookFilters(booksNames)
{
  const fromSelect = document.getElementById('bible-filter-from-book');
  const toSelect = document.getElementById('bible-filter-to-book');
  if (!fromSelect || !toSelect || !booksNames || booksNames.length === 0) return;

  const currentFrom = parseInt(fromSelect.value, 10) || 1;
  const currentTo = parseInt(toSelect.value, 10) || booksNames.length;

  fromSelect.innerHTML = '';
  toSelect.innerHTML = '';

  booksNames.forEach((name, idx) =>
  {
    const num = idx + 1;
    const optFrom = document.createElement('option');
    optFrom.value = String(num);
    optFrom.textContent = `${num}. ${name}`;
    fromSelect.appendChild(optFrom);

    const optTo = document.createElement('option');
    optTo.value = String(num);
    optTo.textContent = `${num}. ${name}`;
    toSelect.appendChild(optTo);
  });

  fromSelect.value = String(Math.min(currentFrom, booksNames.length));
  toSelect.value = String(Math.min(currentTo, booksNames.length));
}

function initBibleSearchTabEvents()
{
  if (isBibleSearchTabEventsInitialized) return;
  isBibleSearchTabEventsInitialized = true;

  const input = document.getElementById('bible-search-tab-input');
  const btnClear = document.getElementById('btn-clear-bible-tab-search');
  const btnExecute = document.getElementById('btn-execute-bible-tab-search');
  const fromSelect = document.getElementById('bible-filter-from-book');
  const toSelect = document.getElementById('bible-filter-to-book');
  const btnResetFilter = document.getElementById('btn-reset-bible-filter');
  const btnShowAll = document.getElementById('btn-bible-search-show-all');

  if (btnClear && input)
  {
    btnClear.addEventListener('click', () =>
    {
      input.value = '';
      btnClear.style.display = 'none';
      input.focus();
      renderBibleTabSearchResults([], '');
    });
  }

  if (input)
  {
    input.addEventListener('input', () =>
    {
      const query = input.value;
      if (btnClear)
      {
        btnClear.style.display = query.length > 0 ? 'inline-flex' : 'none';
      }
    });

    input.addEventListener('keydown', (e) =>
    {
      if (e.key === 'Enter')
      {
        e.preventDefault();
        const query = input.value.trim();
        if (query)
        {
          executeBibleTabSearch(query, false);
        }
      }
    });
  }

  if (btnExecute && input)
  {
    btnExecute.addEventListener('click', () =>
    {
      const query = input.value.trim();
      if (query)
      {
        executeBibleTabSearch(query, false);
      }
    });
  }

  if (fromSelect)
  {
    fromSelect.addEventListener('change', () =>
    {
      const fromVal = parseInt(fromSelect.value, 10) || 1;
      const toVal = parseInt(toSelect.value, 10) || 66;
      if (fromVal > toVal && toSelect)
      {
        toSelect.value = String(fromVal);
      }
      bibleSearchFromBook = parseInt(fromSelect.value, 10) || 1;
      bibleSearchToBook = toSelect ? (parseInt(toSelect.value, 10) || 66) : 66;
      const q = (input?.value || '').trim();
      if (q) executeBibleTabSearch(q, false);
    });
  }

  if (toSelect)
  {
    toSelect.addEventListener('change', () =>
    {
      const fromVal = parseInt(fromSelect.value, 10) || 1;
      const toVal = parseInt(toSelect.value, 10) || 66;
      if (toVal < fromVal && fromSelect)
      {
        fromSelect.value = String(toVal);
      }
      bibleSearchFromBook = fromSelect ? (parseInt(fromSelect.value, 10) || 1) : 1;
      bibleSearchToBook = parseInt(toSelect.value, 10) || 66;
      const q = (input?.value || '').trim();
      if (q) executeBibleTabSearch(q, false);
    });
  }

  if (btnResetFilter)
  {
    btnResetFilter.addEventListener('click', () =>
    {
      if (fromSelect) fromSelect.value = '1';
      if (toSelect) toSelect.value = String(toSelect.options.length || 66);
      bibleSearchFromBook = 1;
      bibleSearchToBook = 66;
      const q = (input?.value || '').trim();
      if (q) executeBibleTabSearch(q, false);
    });
  }

  if (btnShowAll)
  {
    btnShowAll.addEventListener('click', () =>
    {
      const q = (input?.value || '').trim();
      if (q) executeBibleTabSearch(q, true);
    });
  }
}

async function executeBibleTabSearch(query, fetchAll = false)
{
  const resultsList = document.getElementById('bible-search-tab-results-list');
  const statusBar = document.getElementById('bible-search-tab-status-bar');
  const spinIcon = document.getElementById('bible-tab-search-spin-icon');
  const showAllWrap = document.getElementById('bible-search-show-all-wrap');
  const btnShowAll = document.getElementById('btn-bible-search-show-all');

  if (!query)
  {
    if (statusBar) statusBar.style.display = 'none';
    if (showAllWrap) showAllWrap.style.display = 'none';
    if (resultsList)
    {
      resultsList.innerHTML = `<div class="bible-search-empty-state" style="padding: 48px 16px; text-align: center; color: var(--color-font-muted); font-size: 13px; line-height: 1.6;">Type a word in Tamil or English phonetics (e.g. <em>anbu</em>, <em>visuvasam</em>) and click 🔍 or press Enter to search.</div>`;
    }
    return;
  }

  if (currentBibleSearchAbortCtrl)
  {
    currentBibleSearchAbortCtrl.abort();
  }
  currentBibleSearchAbortCtrl = new AbortController();

  if (spinIcon) spinIcon.classList.add('spinning');
  if (fetchAll && btnShowAll)
  {
    btnShowAll.classList.add('loading');
    btnShowAll.textContent = 'Loading all...';
  }

  try
  {
    const fromSelect = document.getElementById('bible-filter-from-book');
    const toSelect = document.getElementById('bible-filter-to-book');
    const fromBook = fromSelect ? (parseInt(fromSelect.value, 10) || 1) : 1;
    const toBook = toSelect ? (parseInt(toSelect.value, 10) || 66) : 66;
    const limit = fetchAll ? 'all' : 100;

    const url = `/api/bible/search?q=${encodeURIComponent(query)}&versionId=${encodeURIComponent(selectedBibleVersionId)}&fromBook=${fromBook}&toBook=${toBook}&limit=${limit}&format=v2`;
    const res = await fetch(url, { signal: currentBibleSearchAbortCtrl.signal });
    if (!res.ok) throw new Error('Search failed');
    const resData = await res.json();

    const results = Array.isArray(resData) ? resData : (resData.results || []);
    const totalMatches = typeof resData.totalMatches === 'number' ? resData.totalMatches : results.length;
    const hasMore = Boolean(resData.hasMore);

    bibleSearchCurrentQuery = query;

    if (spinIcon) spinIcon.classList.remove('spinning');
    if (btnShowAll)
    {
      btnShowAll.classList.remove('loading');
      btnShowAll.textContent = 'Show All Results';
    }

    renderBibleTabSearchResults(results, query, { totalMatches, hasMore, isAll: fetchAll });
  }
  catch (err)
  {
    if (err.name === 'AbortError') return;
    if (spinIcon) spinIcon.classList.remove('spinning');
    if (btnShowAll)
    {
      btnShowAll.classList.remove('loading');
      btnShowAll.textContent = 'Show All Results';
    }
    console.error('Error during Bible search:', err);
    if (resultsList)
    {
      resultsList.innerHTML = `<div class="bible-search-empty-state" style="padding: 24px; color: var(--color-red);">Error: ${escapeHtml(err.message)}</div>`;
    }
  }
}

function renderBibleTabSearchResults(results, query, meta = {})
{
  const resultsList = document.getElementById('bible-search-tab-results-list');
  const statusBar = document.getElementById('bible-search-tab-status-bar');
  const countText = document.getElementById('bible-search-tab-count-text');
  const showAllWrap = document.getElementById('bible-search-show-all-wrap');

  if (!resultsList) return;

  resultsList.innerHTML = '';

  if (!results || results.length === 0)
  {
    if (statusBar) statusBar.style.display = 'none';
    if (showAllWrap) showAllWrap.style.display = 'none';
    resultsList.innerHTML = `<div class="bible-search-empty-state" style="padding: 48px 16px; text-align: center; color: var(--color-font-muted); font-size: 13px;">No matching verses found for "${escapeHtml(query)}". Try a different Tamil phonetic spelling or word.</div>`;
    return;
  }

  if (statusBar) statusBar.style.display = 'flex';
  if (countText)
  {
    const hasMore = meta.hasMore || (results.length >= 100 && !meta.isAll);
    const totalMatches = meta.totalMatches || results.length;

    if (meta.isAll)
    {
      countText.textContent = `${results.length} verse${results.length === 1 ? '' : 's'} found (all results)`;
    }
    else if (hasMore)
    {
      countText.textContent = `${totalMatches > results.length ? totalMatches + '+' : '100+'} verses found (showing top ${results.length})`;
    }
    else
    {
      countText.textContent = `${results.length} verse${results.length === 1 ? '' : 's'} found`;
    }
  }

  if (showAllWrap)
  {
    const hasMore = meta.hasMore || (results.length >= 100 && !meta.isAll);
    showAllWrap.style.display = hasMore ? 'inline-block' : 'none';
  }

  results.forEach((verse) =>
  {
    const refText = verse.reference || `${verse.bookName} ${verse.chNum}:${verse.verseNum}`;
    let highlightedVerseText = escapeHtml(verse.word);

    if (window.TamilPhonetic && typeof window.TamilPhonetic.highlightMatchedCharacters === 'function')
    {
      highlightedVerseText = window.TamilPhonetic.highlightMatchedCharacters(verse.word, query);
    }

    const verseSlide = document.createElement('div');
    verseSlide.className = 'slide-card';
    if (verse.versionId) verseSlide.setAttribute('data-version-id', verse.versionId);
    if (verse.bookNum) verseSlide.setAttribute('data-book-num', verse.bookNum);
    if (verse.chNum) verseSlide.setAttribute('data-ch-num', verse.chNum);
    if (verse.verseNum) verseSlide.setAttribute('data-verse-num', verse.verseNum);

    verseSlide.innerHTML = `
      <span class="slide-card-badge">LIVE</span>
      <div class="slide-card-content">
        <div class="verse-number bible-slide-reference">${escapeHtml(refText)}</div>
        <div class="bible-slide-text">${highlightedVerseText}</div>
      </div>
    `;

    verseSlide._vvEmphasisSource = {
      type: 'bible',
      title: refText,
      verseInfo: {
        version: verse.versionId || selectedBibleVersionId,
        versionId: verse.versionId || selectedBibleVersionId,
        bookNum: Number(verse.bookNum),
        chNum: Number(verse.chNum),
        verseNum: Number(verse.verseNum)
      },
      lines: verse.word ? [verse.word] : []
    };

    verseSlide.addEventListener('click', () =>
    {
      presentBibleVerse({
        versionId: verse.versionId,
        bookNum: verse.bookNum,
        chNum: verse.chNum,
        verseNum: verse.verseNum,
        word: verse.word
      });
    });

    resultsList.appendChild(verseSlide);
  });

  if (typeof highlightActiveInDecks === 'function' && (window.liveState || (typeof liveState !== 'undefined' ? liveState : null)))
  {
    highlightActiveInDecks(window.liveState || liveState);
  }
  else if (typeof window.refreshDeckEmphasisPreviews === 'function')
  {
    window.refreshDeckEmphasisPreviews();
  }
}

//#region Loading
function loadBibleVersions()
{
  if (!bibleVersionSelectionDropdown) return;
  if (bibleVersionsCache)
  {
    renderBibleVersionsDropdown(bibleVersionsCache);
  }
  else
  {
    console.warn('Bible versions cache not available');
  }
}

async function loadBibleBooks(targetVersionId, targetBookNum, targetChNum, targetVerseNum)
{
  if (targetVersionId && targetVersionId !== selectedBibleVersionId)
  {
    await changeBibleVersion(targetVersionId);
    if (targetBookNum)
    {
      await selectBibleBook(targetBookNum, targetChNum || 1, targetVerseNum || 1);
    }
    return;
  }

  const selectedVersion = bibleVersionsCache ? bibleVersionsCache.find(v => v.id === selectedBibleVersionId) : null;
  let bookNames = selectedVersion ? (selectedVersion.booknames || selectedVersion.books) : null;

  if (!bookNames || bookNames.length === 0)
  {
    const selectedBibleVersionStructure = bibleStructureCache.get(selectedBibleVersionId);
    if (selectedBibleVersionStructure && selectedBibleVersionStructure.bookNames)
    {
      bookNames = selectedBibleVersionStructure.bookNames;
    }
  }

  if (bookNames && bookNames.length > 0)
  {
    selectedBibleVersionBooks = bookNames.map((name, idx) => ({ bookNum: idx + 1, name }));
    window.selectedBibleVersionBooks = selectedBibleVersionBooks;
    renderBibleBooksList(bookNames);
    setSelectedIndexInList(bibleBooksList, (selectedBookNumber || 1) - 1);
  }
  else
  {
    console.warn(`Book names not available for version ${selectedBibleVersionId}`);
  }

  if (targetBookNum)
  {
    await selectBibleBook(targetBookNum, targetChNum || 1, targetVerseNum || 1);
  }
}

function loadBibleChapter()
{
  const selectedBibleVersionStructure = bibleStructureCache.get(selectedBibleVersionId);
  const books = selectedBibleVersionStructure?.books || (Array.isArray(selectedBibleVersionStructure) ? selectedBibleVersionStructure : null);

  if (books && books[selectedBookNumber - 1])
  {
    const chaptersCount = books[selectedBookNumber - 1].length;
    renderBibleChaptersList(chaptersCount);
  }
  else
  {
    if (bibleChaptersList) bibleChaptersList.innerHTML = '';
    console.warn(`Bible structure not available for version ${selectedBibleVersionId} book ${selectedBookNumber}`);
  }
}

function loadBibleVersesList()
{
  const selectedBibleVersionStructure = bibleStructureCache.get(selectedBibleVersionId);
  const books = selectedBibleVersionStructure?.books || (Array.isArray(selectedBibleVersionStructure) ? selectedBibleVersionStructure : null);

  if (books && books[selectedBookNumber - 1] && books[selectedBookNumber - 1][selectedChapterNumber - 1])
  {
    const verseCount = books[selectedBookNumber - 1][selectedChapterNumber - 1];
    renderBibleVersesList(verseCount);
  }
  else
  {
    if (bibleVersesList) bibleVersesList.innerHTML = '';
    console.warn(`Bible structure not available for version ${selectedBibleVersionId} book ${selectedBookNumber} chapter ${selectedChapterNumber}`);
  }
}

async function loadBibleVersesSlide()
{
  const cacheKey = `${selectedBibleVersionId}:${selectedBookNumber}:${selectedChapterNumber}`;
  const cachedBibleChapterText = bibleChapterTextCache.get(cacheKey);

  if (cachedBibleChapterText && cachedBibleChapterText.verses && cachedBibleChapterText.verses.length > 0)
  {
    renderBibleVersesSlides(cachedBibleChapterText.verses);
    return true;
  }
  else
  {
    return await fetchAndloadVerseSlides(selectedBibleVersionId, selectedBookNumber, selectedChapterNumber);
  }
}

async function fetchAndloadVerseSlides(targetVersionId, targetBookNumber, targetChapterNumber)
{
  const localBibleVersionId = targetVersionId;
  const localBookNumber = targetBookNumber;
  const localChapterNumber = targetChapterNumber;
  const localFetchId = ++currentBibleChapterTextFetchId;

  try
  {
    const chapterTextFetchResult = await fetch(`/api/bible/versions?versionId=${encodeURIComponent(localBibleVersionId)}&bookNumber=${localBookNumber}&chapterNumber=${localChapterNumber}`);

    if (localFetchId !== currentBibleChapterTextFetchId) return false;

    if (!chapterTextFetchResult.ok)
    {
      if (slideDeckBible) slideDeckBible.innerHTML = '<div style="padding: 24px; text-align: center; color: var(--color-font-muted);">Error loading verses</div>';
      console.error(`Failed to fetch Bible text for ${localBibleVersionId} book ${localBookNumber} chapter ${localChapterNumber}`);
      return false;
    }

    const json = await chapterTextFetchResult.json();
    const chapterTexts = json.chapterTexts;

    if (chapterTexts && chapterTexts.verses && chapterTexts.verses.length > 0)
    {
      if (bibleChapterTextCache.size >= maxBibleChapterTextCache)
      {
        const oldestKey = bibleChapterTextCache.keys().next().value;
        if (oldestKey) bibleChapterTextCache.delete(oldestKey);
      }

      const cacheKey = `${localBibleVersionId}:${localBookNumber}:${localChapterNumber}`;
      bibleChapterTextCache.set(cacheKey, chapterTexts);

      renderBibleVersesSlides(chapterTexts.verses);
      return true;
    }
    else
    {
      if (slideDeckBible) slideDeckBible.innerHTML = '<div style="padding: 24px; text-align: center; color: var(--color-font-muted);">No verses available for this chapter</div>';
      return false;
    }
  }
  catch (err)
  {
    console.error('Error fetching Bible text:', err);
    if (slideDeckBible && localFetchId === currentBibleChapterTextFetchId)
    {
      slideDeckBible.innerHTML = `
        <div style="grid-column: 1/-1; padding: 36px 16px; text-align: center; color: var(--color-font-muted);">
          <div style="margin-bottom: 10px;">Offline — could not load chapter verses.</div>
          <button type="button" class="btn-secondary" onclick="loadBibleVersesSlide()" style="padding: 6px 14px; font-size: 12px;">Retry</button>
        </div>
      `;
    }
    return false;
  }
}
//#endregion

//#region Selection & Navigation
function selectBibleVersion(targetVersionId)
{
  selectedBibleVersionId = targetVersionId;
  window.selectedBibleVersionId = targetVersionId;
  setStorageItem('selectedBibleVersionId', selectedBibleVersionId);

  if (bibleVersionSelectionDropdown)
  {
    bibleVersionSelectionDropdown.value = targetVersionId;
  }
}

async function changeBibleVersion(targetVersionId)
{
  if (!targetVersionId) return;
  selectedBibleVersionId = targetVersionId;
  window.selectedBibleVersionId = targetVersionId;
  setStorageItem('selectedBibleVersionId', selectedBibleVersionId);

  if (bibleVersionSelectionDropdown)
  {
    bibleVersionSelectionDropdown.value = targetVersionId;
  }

  const tabInput = document.getElementById('bible-search-tab-input');
  if (tabInput && tabInput.value.trim())
  {
    executeBibleTabSearch(tabInput.value.trim());
  }

  await ensureBibleStructure(targetVersionId);
  await loadBibleBooks();

  const struct = bibleStructureCache.get(targetVersionId);
  const books = struct?.books || (Array.isArray(struct) ? struct : null);

  if (books && books.length > 0)
  {
    if (selectedBookNumber > books.length || selectedBookNumber < 1)
    {
      selectedBookNumber = 1;
      window.selectedBookNumber = selectedBookNumber;
      setStorageItem('selectedBookNumber', selectedBookNumber);
    }
    setSelectedIndexInList(bibleBooksList, selectedBookNumber - 1);
    scrollToIndexInList(bibleBooksList, selectedBookNumber - 1);

    loadBibleChapter();
    const chCount = books[selectedBookNumber - 1]?.length || 1;
    if (selectedChapterNumber > chCount || selectedChapterNumber < 1)
    {
      selectedChapterNumber = 1;
      window.selectedChapterNumber = selectedChapterNumber;
      setStorageItem('selectedChapterNumber', selectedChapterNumber);
    }
    setSelectedIndexInList(bibleChaptersList, selectedChapterNumber - 1);
    scrollToIndexInList(bibleChaptersList, selectedChapterNumber - 1);

    loadBibleVersesList();
    const vCount = books[selectedBookNumber - 1]?.[selectedChapterNumber - 1] || 1;
    if (selectedVerseNumber > vCount || selectedVerseNumber < 1)
    {
      selectedVerseNumber = 1;
      window.selectedVerseNumber = selectedVerseNumber;
      setStorageItem('selectedVerseNumber', selectedVerseNumber);
    }
    setSelectedIndexInList(bibleVersesList, selectedVerseNumber - 1);
    scrollToIndexInList(bibleVersesList, selectedVerseNumber - 1);

    const isLoaded = await loadBibleVersesSlide();
    if (isLoaded)
    {
      setSelectedIndexInList(slideDeckBible, selectedVerseNumber - 1);
      scrollToIndexInList(slideDeckBible, selectedVerseNumber - 1);
    }

    if (typeof highlightActiveInDecks === 'function' && (window.liveState || (typeof liveState !== 'undefined' ? liveState : null)))
    {
      highlightActiveInDecks(window.liveState || liveState);
    }
  }
  else
  {
    if (bibleChaptersList) bibleChaptersList.innerHTML = '<div style="padding: 8px; font-size: 11px; color: var(--color-font-muted);">DB missing</div>';
    if (bibleVersesList) bibleVersesList.innerHTML = '';
    if (slideDeckBible) slideDeckBible.innerHTML = '<div style="padding: 24px; text-align: center; color: var(--color-font-muted);">This Bible version database is not available on the server.</div>';
  }
}

async function selectBibleBook(targetBookNumber, targetChapterNumber = 1, targetVerseNumber = 1)
{
  selectedBookNumber = Number(targetBookNumber);
  window.selectedBookNumber = selectedBookNumber;
  setStorageItem('selectedBookNumber', selectedBookNumber);

  setSelectedIndexInList(bibleBooksList, selectedBookNumber - 1);
  scrollToIndexInList(bibleBooksList, selectedBookNumber - 1);

  loadBibleChapter();
  await selectBibleChapter(targetChapterNumber, targetVerseNumber);
}

async function selectBibleChapter(targetChapterNumber, targetVerseNumber = 1)
{
  selectedChapterNumber = Number(targetChapterNumber);
  window.selectedChapterNumber = selectedChapterNumber;
  setStorageItem('selectedChapterNumber', selectedChapterNumber);

  setSelectedIndexInList(bibleChaptersList, selectedChapterNumber - 1);
  scrollToIndexInList(bibleChaptersList, selectedChapterNumber - 1);

  loadBibleVersesList();
  selectBibleVerse(targetVerseNumber, true);
  scrollToIndexInList(bibleVersesList, targetVerseNumber - 1);

  const isLoaded = await loadBibleVersesSlide();
  if (isLoaded)
  {
    setSelectedIndexInList(slideDeckBible, targetVerseNumber - 1);
    smoothScrollToIndexInList(slideDeckBible, targetVerseNumber - 1);
  }
}

function selectBibleVerse(targetVerseNumber, syncSlide = true)
{
  selectedVerseNumber = Number(targetVerseNumber);
  window.selectedVerseNumber = selectedVerseNumber;
  setStorageItem('selectedVerseNumber', selectedVerseNumber);

  setSelectedIndexInList(bibleVersesList, selectedVerseNumber - 1);
  if (syncSlide)
  {
    selectVerseSlide(selectedVerseNumber);
  }
}

function selectVerseSlide(targetVerseNumber)
{
  setSelectedIndexInList(slideDeckBible, targetVerseNumber - 1);
}
//#endregion

//#region Rendering
function renderBibleVersionsDropdown(bibleVersions)
{
  if (!bibleVersionSelectionDropdown) return;
  bibleVersionSelectionDropdown.innerHTML = '';

  bibleVersions.forEach((bibleVersion) =>
  {
    const bibleVersionOption = document.createElement('option');
    bibleVersionOption.value = bibleVersion.id;
    bibleVersionOption.textContent = bibleVersion.available ? bibleVersion.name : `${bibleVersion.name} (DB missing)`;
    bibleVersionSelectionDropdown.appendChild(bibleVersionOption);
  });

  if (selectedBibleVersionId)
  {
    bibleVersionSelectionDropdown.value = selectedBibleVersionId;
  }
}

function addChangeEventToBibleVersionDropdown()
{
  if (!bibleVersionSelectionDropdown || bibleVersionChangeHandlerAttached) return;

  bibleVersionSelectionDropdown.addEventListener('change', async (e) =>
  {
    if (selectedBibleVersionId === e.target.value) return;
    await changeBibleVersion(e.target.value);
  });

  bibleVersionChangeHandlerAttached = true;
}

function isSameBibleVersion(v1, v2)
{
  if (!v1 || !v2) return false;
  const clean1 = String(v1).replace(/\.db$/i, '').trim().toLowerCase();
  const clean2 = String(v2).replace(/\.db$/i, '').trim().toLowerCase();
  return clean1 === clean2;
}

function getLiveBibleVerseInfo()
{
  const state = window.liveState || (typeof liveState !== 'undefined' ? liveState : null);
  if (state && state.status === 'live' && state.type === 'bible' && state.verseInfo)
  {
    return state.verseInfo;
  }
  return null;
}

function renderBibleBooksList(booksNames)
{
  populateBibleSearchBookFilters(booksNames);
  if (!bibleBooksList) return;
  bibleBooksList.innerHTML = '';

  const liveVerse = getLiveBibleVerseInfo();
  const isVersionLive = liveVerse && isSameBibleVersion(liveVerse.versionId || liveVerse.version, selectedBibleVersionId);

  const totalBooks = booksNames.length;
  const fallbackPerCol = Math.max(1, Math.ceil(totalBooks / 3));

  for (let i = 0; i < totalBooks; i++)
  {
    const bookNumber = i + 1;
    const bookName = booksNames[i];
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'book-button book-item';
    button.title = `${bookName}`;
    button.innerHTML = `${escapeHtml(bookName.trim())}`;

    let bookCol = 1;
    let bookRow = i + 1;
    if (totalBooks === 66)
    {
      if (i < 18)
      {
        bookCol = 1;
        bookRow = i + 1;
      }
      else if (i < 39)
      {
        bookCol = 2;
        bookRow = (i - 18) + 1;
      }
      else
      {
        bookCol = 3;
        bookRow = (i - 39) + 1;
      }
    }
    else
    {
      bookCol = Math.floor(i / fallbackPerCol) + 1;
      bookRow = (i % fallbackPerCol) + 1;
    }
    button.style.setProperty('--book-col', String(bookCol));
    button.style.setProperty('--book-row', String(bookRow));

    if (isVersionLive && Number(liveVerse.bookNum) === bookNumber)
    {
      button.classList.add('live');
    }

    button.addEventListener('click', async () =>
    {
      if (selectedBookNumber === bookNumber) return;
      await selectBibleBook(bookNumber, 1, 1);
    });

    bibleBooksList.appendChild(button);
  }
}

function renderBibleChaptersList(chaptersCount)
{
  if (!bibleChaptersList) return;
  bibleChaptersList.innerHTML = '';

  const liveVerse = getLiveBibleVerseInfo();
  const isVersionLive = liveVerse && isSameBibleVersion(liveVerse.versionId || liveVerse.version, selectedBibleVersionId);
  const isCurrentBookLive = isVersionLive && Number(liveVerse.bookNum) === Number(selectedBookNumber);

  for (let chapterNumber = 1; chapterNumber <= chaptersCount; chapterNumber++)
  {
    const chapterButton = document.createElement('button');
    chapterButton.type = 'button';
    chapterButton.className = 'number-button';
    chapterButton.textContent = chapterNumber;

    if (isCurrentBookLive && Number(liveVerse.chNum) === chapterNumber)
    {
      chapterButton.classList.add('live');
    }

    chapterButton.addEventListener('click', async () =>
    {
      if (selectedChapterNumber === chapterNumber) return;
      await selectBibleChapter(chapterNumber, 1);
    });

    bibleChaptersList.appendChild(chapterButton);
  }
}

let versePresentPopup = null;
let versePresentPopupVerseNum = 0;
let versePresentPopupIgnoreScrollUntil = 0;
let isVersePresentPopupDocListenersBound = false;

function hideVersePresentPopup()
{
  if (versePresentPopup)
  {
    versePresentPopup.style.display = 'none';
  }
  versePresentPopupVerseNum = 0;
}

function ensureVersePresentPopup()
{
  if (!versePresentPopup)
  {
    versePresentPopup = document.createElement('div');
    versePresentPopup.id = 'bible-verse-present-popup';
    versePresentPopup.className = 'bible-verse-present-popup';
    versePresentPopup.setAttribute('role', 'dialog');
    versePresentPopup.setAttribute('aria-label', 'Present verse');

    const presentBtn = document.createElement('button');
    presentBtn.type = 'button';
    presentBtn.className = 'bible-verse-present-btn';
    presentBtn.textContent = 'Present';
    presentBtn.addEventListener('click', (e) =>
    {
      e.stopPropagation();
      const vNum = versePresentPopupVerseNum;
      hideVersePresentPopup();
      if (vNum > 0)
      {
        presentBibleVerse({
          versionId: selectedBibleVersionId,
          bookNum: Number(selectedBookNumber) || 1,
          chNum: Number(selectedChapterNumber) || 1,
          verseNum: vNum
        });
      }
    });

    versePresentPopup.appendChild(presentBtn);
    document.body.appendChild(versePresentPopup);
  }

  if (!isVersePresentPopupDocListenersBound)
  {
    isVersePresentPopupDocListenersBound = true;

    document.addEventListener('pointerdown', (e) =>
    {
      if (!versePresentPopup || versePresentPopup.style.display === 'none') return;
      if (e.target && e.target.closest && (
        e.target.closest('#bible-verse-present-popup') ||
        e.target.closest('#bible-verses-list .number-button')
      ))
      {
        return;
      }
      // Hide without blocking or preventing the target element's click (e.g. slide deck cards)
      hideVersePresentPopup();
    }, true);

    document.addEventListener('keydown', (e) =>
    {
      if (e.key === 'Escape' && versePresentPopup && versePresentPopup.style.display !== 'none')
      {
        hideVersePresentPopup();
      }
    });

    window.addEventListener('resize', () =>
    {
      if (versePresentPopup && versePresentPopup.style.display !== 'none')
      {
        hideVersePresentPopup();
      }
    });
  }

  if (bibleVersesList && !bibleVersesList._vvPopupScrollBound)
  {
    bibleVersesList._vvPopupScrollBound = true;
    bibleVersesList.addEventListener('scroll', () =>
    {
      if (Date.now() > versePresentPopupIgnoreScrollUntil)
      {
        hideVersePresentPopup();
      }
    }, { passive: true });
  }

  return versePresentPopup;
}

function showVersePresentPopup(anchorBtn, verseNumber)
{
  if (!anchorBtn) return;
  const popup = ensureVersePresentPopup();
  versePresentPopupVerseNum = Number(verseNumber) || 0;
  versePresentPopupIgnoreScrollUntil = Date.now() + 200;

  popup.style.visibility = 'hidden';
  popup.style.display = 'inline-flex';

  const rect = anchorBtn.getBoundingClientRect();
  const popW = popup.offsetWidth || 78;
  const popH = popup.offsetHeight || 34;

  let left = rect.right + 8;
  if (left + popW > window.innerWidth - 8)
  {
    left = rect.left - popW - 8;
  }
  left = Math.max(8, Math.min(left, window.innerWidth - popW - 8));

  let top = rect.top + (rect.height / 2) - (popH / 2);
  top = Math.max(8, Math.min(top, window.innerHeight - popH - 8));

  popup.style.left = `${Math.round(left)}px`;
  popup.style.top = `${Math.round(top)}px`;
  popup.style.visibility = 'visible';
}

function renderBibleVersesList(versesCount)
{
  if (!bibleVersesList) return;
  hideVersePresentPopup();
  bibleVersesList.innerHTML = '';

  const liveVerse = getLiveBibleVerseInfo();
  const isVersionLive = liveVerse && isSameBibleVersion(liveVerse.versionId || liveVerse.version, selectedBibleVersionId);
  const isCurrentChapterLive = isVersionLive &&
    Number(liveVerse.bookNum) === Number(selectedBookNumber) &&
    Number(liveVerse.chNum) === Number(selectedChapterNumber);

  for (let verseNumber = 1; verseNumber <= versesCount; verseNumber++)
  {
    const verseButton = document.createElement('button');
    verseButton.type = 'button';
    verseButton.className = 'number-button';
    verseButton.textContent = verseNumber;

    if (isCurrentChapterLive && Number(liveVerse.verseNum) === verseNumber)
    {
      verseButton.classList.add('live');
    }

    verseButton.addEventListener('click', () =>
    {
      if (selectedVerseNumber !== verseNumber)
      {
        selectBibleVerse(verseNumber, true);
        scrollToIndexInList(bibleVersesList, verseNumber - 1);
        smoothScrollToIndexInList(slideDeckBible, verseNumber - 1);
      }
      showVersePresentPopup(verseButton, verseNumber);
    });

    bibleVersesList.appendChild(verseButton);
  }
}

function renderBibleVersesSlides(bibleChapterVersesText)
{
  if (!slideDeckBible) return;
  slideDeckBible.innerHTML = '';

  const effectiveBibleFont = (typeof window.getEffectiveBibleFont === 'function')
    ? window.getEffectiveBibleFont(selectedBibleVersionId)
    : 'Baloo Thambi 2';
  const bibleFontFamily = `"${effectiveBibleFont}", 'Baloo Thambi 2', 'Baloo Thambi', 'Mukta Malar', 'Noto Sans Tamil', var(--font-display)`;

  const liveVerse = getLiveBibleVerseInfo();
  const isVersionLive = liveVerse && isSameBibleVersion(liveVerse.versionId || liveVerse.version, selectedBibleVersionId);
  const isCurrentChapterLive = isVersionLive &&
    Number(liveVerse.bookNum) === Number(selectedBookNumber) &&
    Number(liveVerse.chNum) === Number(selectedChapterNumber);

  bibleChapterVersesText.forEach((verseText) =>
  {
    const verseSlide = document.createElement('div');
    verseSlide.className = 'slide-card';

    const isThisVerseLive = isCurrentChapterLive && Number(liveVerse.verseNum) === Number(verseText.verseNum);
    if (isThisVerseLive)
    {
      verseSlide.classList.add('live');
    }

    verseSlide.innerHTML = `
      <span class="slide-card-badge" style="display: ${isThisVerseLive ? 'inline-block' : 'none'};">LIVE</span>
      <div class="slide-card-content" style="font-family: ${bibleFontFamily};"><span class="verse-number">${verseText.verseNum}</span>${escapeHtml(verseText.word)}</div>
    `;

    const bookNameForCard = (typeof selectedBibleVersionBooks !== 'undefined' && selectedBibleVersionBooks && selectedBibleVersionBooks[(Number(selectedBookNumber) || 1) - 1])
      ? selectedBibleVersionBooks[(Number(selectedBookNumber) || 1) - 1].name
      : `Book ${selectedBookNumber || 1}`;

    verseSlide._vvEmphasisSource = {
      type: 'bible',
      title: `${bookNameForCard} ${selectedChapterNumber}:${verseText.verseNum}`,
      verseInfo: {
        version: selectedBibleVersionId,
        versionId: selectedBibleVersionId,
        bookNum: Number(selectedBookNumber) || 1,
        chNum: Number(selectedChapterNumber) || 1,
        verseNum: Number(verseText.verseNum) || 1
      },
      lines: verseText.word ? [verseText.word] : []
    };

    verseSlide.addEventListener('click', () =>
    {
      selectBibleVerse(verseText.verseNum, false);
      scrollToIndexInList(bibleVersesList, verseText.verseNum - 1);
      presentBibleVerse(verseText);
    });

    slideDeckBible.appendChild(verseSlide);
  });

  if (typeof highlightActiveInDecks === 'function' && (window.liveState || (typeof liveState !== 'undefined' ? liveState : null)))
  {
    highlightActiveInDecks(window.liveState || liveState);
  }
  else if (typeof window.refreshDeckEmphasisPreviews === 'function')
  {
    window.refreshDeckEmphasisPreviews();
  }
}
//#endregion

function presentBibleVerse(bibleVerse)
{
  if (typeof window.isServerConnected === 'function' && !window.isServerConnected())
  {
    if (typeof window.showOfflineToast === 'function')
    {
      window.showOfflineToast('Offline — verse not sent to display');
    }
    return;
  }

  selectVerseSlide(bibleVerse.verseNum);
  const versionId = bibleVerse.versionId || selectedBibleVersionId;
  const bookNum = Number(bibleVerse.bookNum || selectedBookNumber || 1);
  const chNum = Number(bibleVerse.chNum || selectedChapterNumber || 1);
  const verseNum = Number(bibleVerse.verseNum || 1);

  let bookName = `Book ${bookNum}`;
  if (typeof selectedBibleVersionBooks !== 'undefined' && selectedBibleVersionBooks && selectedBibleVersionBooks[bookNum - 1])
  {
    bookName = selectedBibleVersionBooks[bookNum - 1].name;
  }

  const payload = {
    type: 'bible',
    title: `${bookName} ${chNum}:${verseNum}`,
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
  }
}

//#region List Scrolling and Selection
function scrollToIndexInList(container, index)
{
  if (!container) return;
  if (index <= 0)
  {
    container.scrollTop = 0;
    container.scrollLeft = 0;
  }
  else
  {
    const activeItem = container.children[index];
    if (activeItem)
    {
      activeItem.scrollIntoView({ block: 'nearest', inline: 'nearest', behavior: 'auto' });
    }
  }
}

function smoothScrollToIndexInList(container, index)
{
  if (!container) return;
  const targetChild = container.children[index];
  if (targetChild && typeof smoothScrollToElement === 'function')
  {
    smoothScrollToElement(container, targetChild, 200, true);
  }
}

function setSelectedIndexInList(container, activeIndex)
{
  if (!container) return;
  const children = container.children;
  for (let i = 0; i < children.length; i++)
  {
    children[i].classList.toggle('selected', i === activeIndex);
  }
}
//#endregion

// ---------------------------------------------------------------------------
// Quick Bible Reference Jump Bar (Tamil, Tanglish, English) — Optional Device Pref
// ---------------------------------------------------------------------------
const BIBLE_BOOK_ALIASES = [
  ['genesis', 'gen', 'ge', 'gn', 'aathiyagamam', 'athiyagamam', 'athi', 'aathi'],
  ['exodus', 'exod', 'ex', 'exo', 'yathiragamam', 'yaathiragamam', 'yathira'],
  ['leviticus', 'lev', 'le', 'lv', 'leviyarkam', 'leviyaragamam', 'levi'],
  ['numbers', 'num', 'nu', 'nm', 'nb', 'ennagamam', 'enn'],
  ['deuteronomy', 'deut', 'de', 'dt', 'ubagamam', 'upagamam', 'uba'],
  ['joshua', 'josh', 'jos', 'jsh', 'yosuva', 'yoshuva'],
  ['judges', 'judg', 'jdg', 'jg', 'jdgs', 'niyayathipathigal', 'niyaya'],
  ['ruth', 'rth', 'ru', 'rooth', 'ruthu'],
  ['1 samuel', '1sam', '1sa', '1s', '1 sam', '1 samuvel', '1samuvel', '1 shamuvel'],
  ['2 samuel', '2sam', '2sa', '2s', '2 sam', '2 samuvel', '2samuvel', '2 shamuvel'],
  ['1 kings', '1kgs', '1ki', '1k', '1 king', '1 rajakkal', '1rajakkal', '1 iraajakkal'],
  ['2 kings', '2kgs', '2ki', '2k', '2 king', '2 rajakkal', '2rajakkal', '2 iraajakkal'],
  ['1 chronicles', '1chr', '1ch', '1chron', '1 nalagamam', '1nalagamam', '1 naalagamam'],
  ['2 chronicles', '2chr', '2ch', '2chron', '2 nalagamam', '2nalagamam', '2 naalagamam'],
  ['ezra', 'ezr', 'ez', 'esra', 'ezra'],
  ['nehemiah', 'neh', 'ne', 'negemiya', 'nehemiya', 'nehemia'],
  ['esther', 'esth', 'est', 'es', 'esther', 'esthar'],
  ['job', 'jb', 'yobu', 'yopu'],
  ['psalms', 'psalm', 'psa', 'ps', 'psm', 'sangeetham', 'sangitham', 'sang', 'sangeetha'],
  ['proverbs', 'prov', 'pro', 'prv', 'pr', 'neethimozhigal', 'needhimozhi', 'neethi', 'needhi'],
  ['ecclesiastes', 'eccl', 'ecc', 'ec', 'qoh', 'prasangi', 'pirasangi'],
  ['song of solomon', 'song', 'sos', 'so', 'cant', 'unnathapattu', 'unnatha', 'unnathappaattu'],
  ['isaiah', 'isa', 'is', 'yesaya', 'yesaiya', 'esaya', 'yeshaya'],
  ['jeremiah', 'jer', 'je', 'jr', 'eremiya', 'yeremiya', 'jeremiya'],
  ['lamentations', 'lam', 'la', 'pulambal', 'pulampal'],
  ['ezekiel', 'ezek', 'eze', 'ezk', 'esekkiyel', 'ezekiyel', 'yesekkiyel'],
  ['daniel', 'dan', 'da', 'dn', 'thaniyel', 'daniyel', 'daniel'],
  ['hosea', 'hos', 'ho', 'osiya', 'hosea', 'hosiya'],
  ['joel', 'joe', 'jl', 'yovel', 'yoel'],
  ['amos', 'amo', 'am', 'amos', 'aamos'],
  ['obadiah', 'obad', 'ob', 'obathiya', 'obadiya'],
  ['jonah', 'jon', 'jnh', 'yona', 'yonaa'],
  ['micah', 'mic', 'mc', 'meega', 'miga', 'meeka'],
  ['nahum', 'nah', 'na', 'nagum', 'nahum'],
  ['habakkuk', 'hab', 'hb', 'abakuk', 'habakuk', 'habakkuk'],
  ['zephaniah', 'zeph', 'zep', 'zp', 'seppaniya', 'zephaniya'],
  ['haggai', 'hag', 'hg', 'agai', 'hagai', 'aggai'],
  ['zechariah', 'zech', 'zec', 'zc', 'sakariya', 'sagariya', 'zakariya'],
  ['malachi', 'mal', 'ml', 'malgiya', 'malaki', 'malagiya'],
  ['matthew', 'matt', 'mat', 'mt', 'mathai', 'matheyu', 'mathayu', 'mathew'],
  ['mark', 'mrk', 'mar', 'mk', 'mr', 'marku', 'maarku', 'mark'],
  ['luke', 'luk', 'lk', 'lu', 'lukka', 'looka', 'luka'],
  ['john', 'joh', 'jn', 'jhn', 'yovan', 'yovaan', 'yohan'],
  ['acts', 'act', 'ac', 'apposthalar', 'aposthalar', 'appo', 'apostalar'],
  ['romans', 'rom', 'ro', 'rm', 'romar', 'roma'],
  ['1 corinthians', '1cor', '1co', '1 cor', '1 korinthiyar', '1korinthiyar', '1 kori', '1corinthians'],
  ['2 corinthians', '2cor', '2co', '2 cor', '2 korinthiyar', '2korinthiyar', '2 kori', '2corinthians'],
  ['galatians', 'gal', 'ga', 'galathiyar', 'galathiar', 'kala'],
  ['ephesians', 'eph', 'ep', 'epesiyar', 'ebesiyar', 'ephesiyar'],
  ['philippians', 'phil', 'php', 'pp', 'pilipiyar', 'pilippiyar', 'philipiyar'],
  ['colossians', 'col', 'co', 'koloseyar', 'kolosaiyar', 'coloseyar'],
  ['1 thessalonians', '1thess', '1thes', '1th', '1 thes', '1 thesalonikkeyar', '1thesalonikkeyar', '1 thesa'],
  ['2 thessalonians', '2thess', '2thes', '2th', '2 thes', '2 thesalonikkeyar', '2thesalonikkeyar', '2 thesa'],
  ['1 timothy', '1tim', '1ti', '1 tim', '1 thimotheyu', '1thimotheyu', '1 thimo', '1timotheyu'],
  ['2 timothy', '2tim', '2ti', '2 tim', '2 thimotheyu', '2thimotheyu', '2 thimo', '2timotheyu'],
  ['titus', 'tit', 'ti', 'theethu', 'theetu', 'titu', 'thithu'],
  ['philemon', 'phlm', 'phm', 'pm', 'pilemon', 'philemon'],
  ['hebrews', 'heb', 'he', 'ebireyar', 'epireyar', 'hebireyar', 'ebir'],
  ['james', 'jas', 'jm', 'jam', 'yakkobu', 'yakobu', 'yakob', 'yaakkobu'],
  ['1 peter', '1pet', '1pe', '1pt', '1p', '1 pet', '1 pethuru', '1pethuru', '1 pedhuru'],
  ['2 peter', '2pet', '2pe', '2pt', '2p', '2 pet', '2 pethuru', '2pethuru', '2 pedhuru'],
  ['1 john', '1jn', '1joh', '1jhn', '1jo', '1j', '1 jn', '1 yovan', '1yovan', '1 yovaan'],
  ['2 john', '2jn', '2joh', '2jhn', '2jo', '2j', '2 jn', '2 yovan', '2yovan', '2 yovaan'],
  ['3 john', '3jn', '3joh', '3jhn', '3jo', '3j', '3 jn', '3 yovan', '3yovan', '3 yovaan'],
  ['jude', 'jud', 'jd', 'yutha', 'yootha', 'yuda', 'yooda'],
  ['revelation', 'rev', 're', 'rv', 'velipaduthal', 'velippaduthal', 'veli', 'velipaduthina']
];

let bibleQuickJumpInitialized = false;

function normalizeQuickJumpText(str)
{
  return String(str || '').toLowerCase().replace(/[.,]/g, ' ').replace(/\s+/g, ' ').trim();
}

function getAllVersionBookNamesForBook(bookNum)
{
  const names = [];
  if (!Array.isArray(bibleVersionsCache)) return names;
  const currentVer = bibleVersionsCache.find(v => v.id === selectedBibleVersionId);
  const currentLang = currentVer && currentVer.name
    ? String(currentVer.name).split('(')[0].trim().toLowerCase()
    : '';
  for (let i = 0; i < bibleVersionsCache.length; i++)
  {
    const v = bibleVersionsCache[i];
    if (!v || !Array.isArray(v.books) || !v.books[bookNum - 1]) continue;
    const vLang = v.name ? String(v.name).split('(')[0].trim().toLowerCase() : '';
    const isEnglish = /^english\b/i.test(String(v.name || '')) || /^(kjv|niv)/i.test(String(v.id || ''));
    const isCurrent = currentVer && v.id === currentVer.id;
    const isCurrentLang = Boolean(currentLang) && vLang === currentLang;
    if (isCurrent || isCurrentLang || isEnglish)
    {
      const name = v.books[bookNum - 1];
      if (!names.includes(name))
      {
        names.push(name);
      }
    }
  }
  return names;
}

function matchBibleBookNumber(bookQuery)
{
  const raw = String(bookQuery || '').trim();
  if (!raw) return null;

  const norm = normalizeQuickJumpText(raw);
  const compact = norm.replace(/\s+/g, '');

  // If user typed a pure book number 1-66
  if (/^\d{1,2}$/.test(compact))
  {
    const n = parseInt(compact, 10);
    if (n >= 1 && n <= 66) return n;
  }

  let bestBook = null;
  let bestScore = 0;

  const currentVer = Array.isArray(bibleVersionsCache)
    ? bibleVersionsCache.find(v => v.id === selectedBibleVersionId)
    : null;
  const hasTP = Boolean(window.TamilPhonetic && typeof window.TamilPhonetic.scoreMatch === 'function');
  const queryPhoneticTokens = hasTP ? window.TamilPhonetic.tokenizeText(raw) : null;

  for (let bookNum = 1; bookNum <= 66; bookNum++)
  {
    let score = 0;
    const aliases = BIBLE_BOOK_ALIASES[bookNum - 1] || [];
    const versionNames = getAllVersionBookNamesForBook(bookNum);
    const activeBookName = (currentVer && Array.isArray(currentVer.books) && currentVer.books[bookNum - 1])
      ? currentVer.books[bookNum - 1]
      : '';

    // 1. Check built-in English & Tanglish aliases
    for (let i = 0; i < aliases.length; i++)
    {
      const alias = aliases[i];
      const aliasCompact = alias.replace(/\s+/g, '');
      if (norm === alias || compact === aliasCompact)
      {
        score = Math.max(score, 1000);
      }
      else if (alias.startsWith(norm) || aliasCompact.startsWith(compact))
      {
        score = Math.max(score, 850 - Math.min(200, aliasCompact.length - compact.length));
      }
      else if (compact.length >= 3 && aliasCompact.includes(compact))
      {
        score = Math.max(score, 500);
      }
    }

    // 2. Check actual book names from current & installed Bible versions (Tamil / English / etc.)
    const candidateNames = activeBookName ? [activeBookName, ...versionNames] : versionNames;
    for (let i = 0; i < candidateNames.length; i++)
    {
      const cand = candidateNames[i];
      if (!cand) continue;
      const candNorm = normalizeQuickJumpText(cand);
      const candCompact = candNorm.replace(/\s+/g, '');
      const bonus = (i === 0 && activeBookName) ? 20 : 0;

      if (norm === candNorm || compact === candCompact)
      {
        score = Math.max(score, 1020 + bonus);
      }
      else if (candNorm.startsWith(norm) || candCompact.startsWith(compact))
      {
        score = Math.max(score, 880 + bonus - Math.min(180, candCompact.length - compact.length));
      }
      else if (compact.length >= 2 && candCompact.includes(compact))
      {
        score = Math.max(score, 540 + bonus);
      }

      // 3. Phonetic / Tanglish matching against Tamil book names via window.TamilPhonetic
      if (hasTP && queryPhoneticTokens && queryPhoneticTokens.length > 0 && /[\u0B80-\u0BFF]/.test(cand))
      {
        try
        {
          const targetTokens = window.TamilPhonetic.tokenizeText(cand);
          const targetInfos = window.TamilPhonetic.buildTargetTokenInfos(targetTokens);
          const tpScore = window.TamilPhonetic.scoreMatch(queryPhoneticTokens, targetTokens, targetInfos);
          if (tpScore > 0)
          {
            score = Math.max(score, 620 + Math.min(300, tpScore) + bonus);
          }
        }
        catch (e) {}
      }
    }

    if (score > bestScore)
    {
      bestScore = score;
      bestBook = bookNum;
    }
  }

  return bestScore >= 450 ? bestBook : null;
}

function parseQuickBibleReference(inputText)
{
  const trimmed = String(inputText || '').trim();
  if (!trimmed) return null;

  // Match: <book part> [chapter] [:/./space verse]
  // Handles leading number for numbered books like "1 cor 13 4", "2tim 3:16", "1 யோவான் 4 8"
  const m = trimmed.match(/^([1-3]?\s*[^\d:]+?)(?:\s+(\d+)(?:[\s:.]+(\d+))?)?$/);
  let bookPart = '';
  let chNum = 1;
  let verseNum = 1;

  if (m)
  {
    bookPart = (m[1] || '').trim();
    if (m[2] !== undefined) chNum = parseInt(m[2], 10);
    if (m[3] !== undefined) verseNum = parseInt(m[3], 10);
  }
  else
  {
    // Fallback for compact input like "jn3:16" or "1cor13:4"
    const mCompact = trimmed.match(/^([1-3]?[^\d:\s]+)\s*(\d+)(?:[\s:.]+(\d+))?$/);
    if (!mCompact) return null;
    bookPart = (mCompact[1] || '').trim();
    chNum = parseInt(mCompact[2], 10);
    verseNum = mCompact[3] !== undefined ? parseInt(mCompact[3], 10) : 1;
  }

  const bookNum = matchBibleBookNumber(bookPart);
  if (!bookNum) return null;

  const currentVer = Array.isArray(bibleVersionsCache)
    ? bibleVersionsCache.find(v => v.id === selectedBibleVersionId)
    : null;
  const displayBookName = (currentVer && Array.isArray(currentVer.books) && currentVer.books[bookNum - 1])
    ? currentVer.books[bookNum - 1]
    : `Book ${bookNum}`;

  // Validate chapter & verse against current version's structure if available
  const structure = bibleStructureCache.get(selectedBibleVersionId);
  const books = structure?.books || (Array.isArray(structure) ? structure : null);
  if (books && Array.isArray(books[bookNum - 1]))
  {
    const chapterVerses = books[bookNum - 1];
    const maxCh = chapterVerses.length;
    if (Number.isNaN(chNum) || chNum < 1 || chNum > maxCh)
    {
      const chLabel = maxCh === 1 ? 'chapter' : 'chapters';
      return {
        invalid: true,
        error: `${displayBookName}: Chapter ${chNum} does not exist (only ${maxCh} ${chLabel})`
      };
    }
    const maxV = Number(chapterVerses[chNum - 1]) || 0;
    if (Number.isNaN(verseNum) || verseNum < 1 || (maxV > 0 && verseNum > maxV))
    {
      const vLabel = maxV === 1 ? 'verse' : 'verses';
      return {
        invalid: true,
        error: `${displayBookName} ${chNum}: Verse ${verseNum} does not exist (only ${maxV} ${vLabel})`
      };
    }
  }

  return {
    bookNum,
    chNum,
    verseNum,
    displayName: `${displayBookName} ${chNum}:${verseNum}`
  };
}

function syncBibleQuickJumpVisibility()
{
  const bar = document.getElementById('bible-quick-jump-bar');
  if (!bar) return;
  const prefs = (typeof window.getDevicePrefs === 'function') ? window.getDevicePrefs() : { quickBibleJump: true };
  bar.style.display = prefs.quickBibleJump ? 'block' : 'none';
}

function initBibleQuickJump()
{
  syncBibleQuickJumpVisibility();
  if (bibleQuickJumpInitialized) return;
  bibleQuickJumpInitialized = true;

  const form = document.getElementById('bible-quick-jump-form');
  const input = document.getElementById('bible-quick-jump-input');
  const preview = document.getElementById('bible-quick-jump-preview');

  window.addEventListener('vv:device-prefs-changed', syncBibleQuickJumpVisibility);

  if (!form || !input) return;

  const updatePreview = () =>
  {
    if (!preview) return;
    const val = input.value.trim();
    if (!val)
    {
      preview.style.display = 'none';
      preview.textContent = '';
      return;
    }
    const parsed = parseQuickBibleReference(val);
    if (parsed && !parsed.invalid)
    {
      preview.style.display = 'block';
      preview.classList.remove('is-invalid');
      preview.textContent = `→ ${parsed.displayName}  (Enter: jump, Shift+Enter: go live)`;
    }
    else
    {
      preview.style.display = 'block';
      preview.classList.add('is-invalid');
      preview.textContent = (parsed && parsed.error) ? parsed.error : 'No matching Bible book found';
    }
  };

  const executeJump = async (goLive = false) =>
  {
    const parsed = parseQuickBibleReference(input.value);
    if (!parsed || parsed.invalid)
    {
      if (typeof window.showPresenterToast === 'function')
      {
        window.showPresenterToast((parsed && parsed.error) ? parsed.error : 'Could not match Bible reference', 'warn');
      }
      return;
    }

    await selectBibleBook(parsed.bookNum, parsed.chNum, parsed.verseNum);

    if (goLive)
    {
      const versionObj = Array.isArray(bibleVersionsCache)
        ? bibleVersionsCache.find(v => v.id === selectedBibleVersionId)
        : null;
      const chapterKey = `${selectedBibleVersionId}:${parsed.bookNum}:${parsed.chNum}`;
      const chData = bibleChapterTextCache.get(chapterKey);
      const verses = chData && Array.isArray(chData.verses) ? chData.verses : [];
      const targetVerse = verses.find(v => Number(v.verseNum) === Number(parsed.verseNum));
      presentBibleVerse(
        selectedBibleVersionId,
        parsed.bookNum,
        parsed.chNum,
        parsed.verseNum,
        targetVerse ? targetVerse.word : '',
        versionObj ? versionObj.name : selectedBibleVersionId
      );
    }

    input.value = '';
    updatePreview();
  };

  input.addEventListener('input', updatePreview);
  input.addEventListener('keydown', (e) =>
  {
    if (e.key === 'Enter' && e.shiftKey)
    {
      e.preventDefault();
      executeJump(true);
    }
    else if (e.key === 'Escape')
    {
      input.value = '';
      updatePreview();
    }
  });

  form.addEventListener('submit', (e) =>
  {
    e.preventDefault();
    executeJump(false);
  });
}

// Expose globally for controls and socket synchronization
window.initBible = initBible;
window.ensureBibleInitialized = ensureBibleInitialized;
window.rerenderCurrentBibleDeck = rerenderCurrentBibleDeck;
window.loadBibleVersesSlide = loadBibleVersesSlide;
window.loadBibleBooks = loadBibleBooks;
window.selectBibleBook = selectBibleBook;
window.selectBibleChapter = selectBibleChapter;
window.selectBibleVerse = selectBibleVerse;
window.selectVerseSlide = selectVerseSlide;
window.changeBibleVersion = changeBibleVersion;
window.initBibleSearchTabEvents = initBibleSearchTabEvents;
window.executeBibleTabSearch = executeBibleTabSearch;
window.getStorageItem = getStorageItem;
window.setStorageItem = setStorageItem;
