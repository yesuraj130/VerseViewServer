// ===========================================================================
// Presenter Console — Controls, Hotkeys, Tabs & Workspace Resizer
// ===========================================================================

// Controls DOM References (Assigned inside initControls)
let buttonClear = null;
let buttonPreviousSlide = null;
let buttonNextSlide = null;
let liveIndicatorPill = null;

// ---------------------------------------------------------------------------
// 1. Toolbar Actions
// ---------------------------------------------------------------------------
function triggerClear()
{
  if (typeof window.isServerConnected === 'function' && !window.isServerConnected())
  {
    if (typeof window.showOfflineToast === 'function') window.showOfflineToast('Offline — clear screen ignored');
    return;
  }
  if (socket && socket.connected) socket.emit('action:clear');
}

function triggerPrevious()
{
  if (typeof window.isServerConnected === 'function' && !window.isServerConnected())
  {
    if (typeof window.showOfflineToast === 'function') window.showOfflineToast('Offline — previous slide ignored');
    return;
  }
  if (socket && socket.connected) socket.emit('action:previous');
}

function triggerNext()
{
  if (typeof window.isServerConnected === 'function' && !window.isServerConnected())
  {
    if (typeof window.showOfflineToast === 'function') window.showOfflineToast('Offline — next slide ignored');
    return;
  }
  if (socket && socket.connected) socket.emit('action:next');
}

function initControls()
{
  // Assign Controls DOM elements
  buttonClear = document.getElementById('btn-clear');
  buttonPreviousSlide = document.getElementById('btn-prev-slide');
  buttonNextSlide = document.getElementById('btn-next-slide');
  liveIndicatorPill = document.getElementById('live-indicator-pill');

  initControlsEvent();
}

function initControlsEvent()
{
  buttonClear.addEventListener('click', triggerClear);
  buttonPreviousSlide.addEventListener('click', triggerPrevious);
  buttonNextSlide.addEventListener('click', triggerNext);
  liveIndicatorPill.addEventListener('click', jumpToLiveSlide);

  const buttonBibleSearch = document.getElementById('btn-open-bible-search');
  if (buttonBibleSearch)
  {
    buttonBibleSearch.addEventListener('click', () =>
    {
      if (typeof openBibleSearchDialog === 'function')
      {
        openBibleSearchDialog();
      }
    });
  }
}

// Jump to active live slide on clicking live indicator
async function jumpToLiveSlide()
{
  if (!liveState || liveState.status === 'clear' || liveState.type === 'none') return;

  if (liveState.type === 'song' && liveState.songId)
  {
    switchTab('songs');
    if (!selectedSongId || Number(selectedSongId) !== Number(liveState.songId))
    {
      selectSong(liveState.songId);
      await loadSongSlides();
    }
    const slideIdx = Number(liveState.slideIndex) || 1;

    if (slideDeckSongs)
    {
      for (let i = 0; i < slideDeckSongs.children.length; i++)
      {
        slideDeckSongs.children[i].classList.toggle('selected', (i + 1) === slideIdx);
      }
      const targetSongSlide = slideDeckSongs.children[slideIdx - 1];
      if (targetSongSlide)
      {
        smoothScrollToElement(slideDeckContainer, targetSongSlide, 200);
      }
    }
  }
  else if (liveState.type === 'bible' && liveState.verseInfo)
  {
    switchTab('bible');
    const verseInfo = liveState.verseInfo;
    const bibleVersionId = verseInfo.version || verseInfo.versionId || selectedBibleVersionId;

    if (bibleVersionId !== selectedBibleVersionId)
    {
      selectedBibleVersionId = bibleVersionId;
      setStorageItem('selectedBibleVersionId', selectedBibleVersionId);
      if (bibleVersionSelectionDropdown) bibleVersionSelectionDropdown.value = bibleVersionId;
      await loadBibleBooks(selectedBibleVersionId, verseInfo.bookNum, verseInfo.chNum, verseInfo.verseNum);
    }
    else
    {
      if (Number(selectedBookNumber) !== Number(verseInfo.bookNum))
      {
        await selectBibleBook(verseInfo.bookNum, verseInfo.chNum, verseInfo.verseNum);
      }
      else if (Number(selectedChapterNumber) !== Number(verseInfo.chNum))
      {
        await selectBibleChapter(verseInfo.chNum, verseInfo.verseNum);
      }
      else if (Number(selectedVerseNumber) !== Number(verseInfo.verseNum))
      {
        selectBibleVerse(verseInfo.verseNum, true);
        scrollToIndexInList(bibleVersesList, Number(verseInfo.verseNum) - 1);
        smoothScrollToIndexInList(slideDeckBible, Number(verseInfo.verseNum) - 1);
      }
    }
  }
}



// ---------------------------------------------------------------------------
// 2. Tab Navigation System (Built-in + Configurable External Iframe Tabs)
// ---------------------------------------------------------------------------
let currentActiveTabId = null;

function getAllTabButtons()
{
  return document.querySelectorAll('#tabs-bar .tab-button');
}

function isTabPresentInDom(tabId)
{
  if (!tabId) return false;
  return Boolean(document.querySelector(`#tabs-bar .tab-button[data-tab="${CSS.escape(tabId)}"]`));
}

function reloadExternalTab(tabKey, reloadBtnEl)
{
  const pane = document.getElementById(`workspace-${tabKey}`);
  if (!pane) return;
  const iframe = pane.querySelector('iframe.external-tab-iframe');
  const targetUrl = pane.getAttribute('data-external-url') || '';
  if (!iframe || !targetUrl) return;

  if (reloadBtnEl)
  {
    reloadBtnEl.classList.add('reloading');
    const clearSpin = () =>
    {
      reloadBtnEl.classList.remove('reloading');
    };
    iframe.addEventListener('load', clearSpin, { once: true });
    setTimeout(clearSpin, 1800);
  }

  iframe.src = targetUrl;
}

function applyPresenterTabsConfig(appConfigOverride)
{
  const tabsContainer = document.querySelector('#tabs-bar .tabs-button-container');
  const workspace = document.getElementById('presenter-workspace');
  if (!tabsContainer || !workspace) return;

  const effective = (typeof window.getEffectivePresenterTabs === 'function')
    ? window.getEffectivePresenterTabs(appConfigOverride)
    : { external: [] };

  const enabledExternal = (effective.external || []).filter(t => t.enabled && t.resolvedUrl);

  // Sync external tab buttons & edge-to-edge iframe panes (preserving live iframes when URL unchanged)
  const desiredKeys = new Set(enabledExternal.map(t => t.tabKey));

  // Remove stale external buttons and panes
  tabsContainer.querySelectorAll('.tab-button[data-external-tab="true"]').forEach((btn) =>
  {
    const key = btn.getAttribute('data-tab');
    if (!desiredKeys.has(key))
    {
      btn.remove();
    }
  });

  workspace.querySelectorAll('.tab-item-external').forEach((pane) =>
  {
    const key = pane.getAttribute('data-external-tab-key');
    if (!desiredKeys.has(key))
    {
      pane.remove();
    }
  });

  // Create or update enabled external tabs in order after Recents
  enabledExternal.forEach((tab) =>
  {
    let btn = tabsContainer.querySelector(`.tab-button[data-tab="${CSS.escape(tab.tabKey)}"]`);
    if (!btn)
    {
      btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'tab-button tab-button-external';
      btn.setAttribute('data-tab', tab.tabKey);
      btn.setAttribute('data-external-tab', 'true');
      btn.innerHTML = `
        <span class="tab-button-label">${escapeHtml(tab.name)}</span>
        <span class="tab-reload-btn" role="button" tabindex="0" title="Reload ${escapeHtml(tab.name)}" aria-label="Reload ${escapeHtml(tab.name)}">
          <svg class="vv-icon" viewBox="0 0 24 24" width="13" height="13" stroke="currentColor" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round">
            <polyline points="23 4 23 10 17 10"></polyline>
            <path d="M20.49 15a9 9 0 1 1-2.12-9.36L23 10"></path>
          </svg>
        </span>
      `;

      const reloadBtn = btn.querySelector('.tab-reload-btn');
      if (reloadBtn)
      {
        const handleReload = (e) =>
        {
          e.stopPropagation();
          e.preventDefault();
          reloadExternalTab(tab.tabKey, reloadBtn);
        };
        reloadBtn.addEventListener('click', handleReload);
        reloadBtn.addEventListener('keydown', (e) =>
        {
          if (e.key === 'Enter' || e.key === ' ')
          {
            handleReload(e);
          }
        });
      }

      btn.addEventListener('click', () =>
      {
        switchTab(tab.tabKey);
      });
    }
    else
    {
      const labelEl = btn.querySelector('.tab-button-label');
      if (labelEl) labelEl.textContent = tab.name;
      const reloadBtn = btn.querySelector('.tab-reload-btn');
      if (reloadBtn)
      {
        reloadBtn.title = `Reload ${tab.name}`;
        reloadBtn.setAttribute('aria-label', `Reload ${tab.name}`);
      }
    }
    tabsContainer.appendChild(btn);

    let pane = document.getElementById(`workspace-${tab.tabKey}`);
    if (!pane)
    {
      pane = document.createElement('div');
      pane.className = 'tab-item tab-item-external';
      pane.id = `workspace-${tab.tabKey}`;
      pane.setAttribute('data-external-tab-key', tab.tabKey);
      pane.setAttribute('data-external-url', tab.resolvedUrl);

      const iframe = document.createElement('iframe');
      iframe.className = 'external-tab-iframe';
      iframe.title = tab.name;
      iframe.setAttribute('allow', 'fullscreen; clipboard-read; clipboard-write; autoplay');
      iframe.setAttribute('referrerpolicy', 'no-referrer-when-downgrade');
      pane.appendChild(iframe);
      workspace.appendChild(pane);
    }
    else
    {
      const prevUrl = pane.getAttribute('data-external-url') || '';
      pane.setAttribute('data-external-url', tab.resolvedUrl);
      const iframe = pane.querySelector('iframe.external-tab-iframe');
      if (iframe)
      {
        iframe.title = tab.name;
        if (prevUrl !== tab.resolvedUrl && iframe.getAttribute('src'))
        {
          iframe.src = tab.resolvedUrl;
        }
      }
    }
  });

  // Re-validate active tab (fallback to Songs if an external tab was disabled/removed)
  let targetTab = currentActiveTabId;
  if (!targetTab)
  {
    targetTab = getStorageItem('presenter_active_tab');
  }

  if (!isTabPresentInDom(targetTab))
  {
    targetTab = 'songs';
  }

  switchTab(targetTab);
}

function initTabNavigation()
{
  getAllTabButtons().forEach((btn) =>
  {
    btn.addEventListener('click', () =>
    {
      const targetTab = btn.getAttribute('data-tab');
      switchTab(targetTab);
    });
  });

  // Render immediately from cached /api/appconfig + localStorage tab preferences
  applyPresenterTabsConfig();

  // Fetch latest /api/appconfig from root config.js
  if (typeof window.fetchAppConfig === 'function')
  {
    window.fetchAppConfig().then((cfg) =>
    {
      applyPresenterTabsConfig(cfg);
    }).catch(() => {});
  }

  // Live-sync if user changes tab preferences in /settings/ from another tab
  window.addEventListener('storage', (e) =>
  {
    if (e && (e.key === 'vv_presenter_tabs_prefs' || e.key === 'vv_app_config'))
    {
      applyPresenterTabsConfig();
    }
  });
}

function getChildAt(parent, index)
{
  return parent?.children[index] ?? null;
}

function switchTab(tabId)
{
  if (!tabId) tabId = 'songs';
  currentActiveTabId = tabId;

  getAllTabButtons().forEach(b => b.classList.toggle('active', b.getAttribute('data-tab') === tabId));
  
  const workspaceViews = document.querySelectorAll('.tab-item, .workspace-tab-view');
  workspaceViews.forEach(v => v.classList.toggle('active', v.id === `workspace-${tabId}`));

  // Lazy-load external iframe on first activation, then keep mounted across switches
  const activePane = document.getElementById(`workspace-${tabId}`);
  if (activePane && activePane.classList.contains('tab-item-external'))
  {
    const iframe = activePane.querySelector('iframe.external-tab-iframe');
    const url = activePane.getAttribute('data-external-url') || '';
    if (iframe && url && !iframe.getAttribute('src'))
    {
      iframe.src = url;
    }
  }

  const buttonAddSong = document.getElementById('btn-open-add-song');
  if (buttonAddSong)
  {
    buttonAddSong.style.display = (tabId === 'songs') ? '' : 'none';
  }

  const versionDropdown = document.getElementById('bibleVersionSelectionDropdown');
  if (versionDropdown)
  {
    versionDropdown.style.display = (tabId === 'bible' || tabId === 'biblesearch') ? 'block' : 'none';
  }

  if (tabId === 'songs' && typeof updateVirtualSongList === 'function')
  {
    updateVirtualSongList(true);
  }

  if (tabId === 'biblesearch' && typeof initBibleSearchTabEvents === 'function')
  {
    initBibleSearchTabEvents();
  }

  if (tabId === 'recents' && typeof onRecentsTabOpened === 'function')
  {
    onRecentsTabOpened();
  }

  setStorageItem('presenter_active_tab', tabId);
}

// ---------------------------------------------------------------------------
// 3. Draggable Workspace Resizer Splitter (Pointer Events + setPointerCapture)
// ---------------------------------------------------------------------------
function initResizer()
{
  const workspace = document.getElementById('presenter-workspace');
  const resizers = document.querySelectorAll('.resizer-handle');
  if (!workspace || resizers.length === 0) return;

  const savedWidth = localStorage.getItem('presenter_left_panel_width') || localStorage.getItem('vv_left_panel_width');
  if (savedWidth)
  {
    workspace.style.setProperty('--left-panel-width', `${savedWidth}px`);
  }

  const savedMobileHeight = localStorage.getItem('presenter_mobile_browser_height');
  if (savedMobileHeight)
  {
    workspace.style.setProperty('--mobile-browser-pane-height', savedMobileHeight);
  }

  resizers.forEach((resizer) =>
  {
    let isDragging = false;
    let isMobileHorizontalDrag = false;
    let startPos = 0;
    let startDim = 0;
    let containerDim = 0;

    resizer.addEventListener('pointerdown', (e) =>
    {
      // Only handle primary button / touch contact
      if (e.button !== 0 && e.pointerType === 'mouse') return;

      isDragging = true;
      resizer.setPointerCapture(e.pointerId);
      resizer.classList.add('dragging');
      document.body.style.userSelect = 'none';

      isMobileHorizontalDrag = window.innerWidth <= 768;
      const parentTab = resizer.closest('.tab-item, .workspace-tab-view');

      if (isMobileHorizontalDrag)
      {
        document.body.style.cursor = 'row-resize';
        startPos = e.clientY;
        const browserPane = parentTab ? parentTab.querySelector('.navigation-pane, .browser-pane') : null;
        startDim = browserPane ? browserPane.getBoundingClientRect().height : 180;
        containerDim = parentTab ? parentTab.getBoundingClientRect().height : 0;
      }
      else
      {
        document.body.style.cursor = 'col-resize';
        startPos = e.clientX;
        const currentWidth = parseInt(getComputedStyle(workspace).getPropertyValue('--left-panel-width') || '420', 10);
        startDim = currentWidth || 420;
      }
    });

    resizer.addEventListener('pointermove', (e) =>
    {
      if (!isDragging) return;

      if (isMobileHorizontalDrag)
      {
        const deltaY = e.clientY - startPos;
        const minH = 80;
        const maxH = containerDim > 0 ? containerDim - 80 : 500;
        const newHeight = Math.min(Math.max(minH, startDim + deltaY), maxH);
        workspace.style.setProperty('--mobile-browser-pane-height', `${newHeight}px`);
      }
      else
      {
        const deltaX = e.clientX - startPos;
        const newWidth = Math.min(Math.max(260, startDim + deltaX), 850);
        workspace.style.setProperty('--left-panel-width', `${newWidth}px`);
        if (typeof updateSongDeckColumnWidth === 'function') updateSongDeckColumnWidth();
      }
    });

    function endDrag(e)
    {
      if (!isDragging) return;
      isDragging = false;

      try
      {
        if (resizer.hasPointerCapture(e.pointerId))
        {
          resizer.releasePointerCapture(e.pointerId);
        }
      }
      catch (err) {}

      resizer.classList.remove('dragging');
      document.body.style.cursor = '';
      document.body.style.userSelect = '';

      if (typeof updateSongDeckColumnWidth === 'function') updateSongDeckColumnWidth();

      if (isMobileHorizontalDrag)
      {
        const finalHeight = workspace.style.getPropertyValue('--mobile-browser-pane-height');
        if (finalHeight) localStorage.setItem('presenter_mobile_browser_height', finalHeight);
      }
      else
      {
        const finalWidth = parseInt(workspace.style.getPropertyValue('--left-panel-width'), 10);
        if (finalWidth) localStorage.setItem('presenter_left_panel_width', finalWidth);
      }
    }

    resizer.addEventListener('pointerup', endDrag);
    resizer.addEventListener('pointercancel', endDrag);
  });

  initBibleColumnResizers();
  initBookWidthControls();
  initBibleNumbersWheelScroll();
}

// ---------------------------------------------------------------------------
// 4. Bible Column Splitters (Book | Chapter | Verse) + Double-Click Reset
// ---------------------------------------------------------------------------
function initBibleColumnResizers()
{
  const colsContainer = document.getElementById('bible-cols-container');
  if (!colsContainer) return;

  const colBooks = colsContainer.querySelector('.bible-col-books');
  const colChapters = colsContainer.querySelector('.bible-col-chapters');
  const colVerses = colsContainer.querySelector('.bible-col-verses');
  const colResizers = colsContainer.querySelectorAll('.bible-col-resizer');
  if (!colBooks || !colChapters || !colVerses || colResizers.length === 0) return;

  const STORAGE_KEY = 'presenter_bible_col_ratios';
  const DEFAULT_RATIOS = [50, 25, 25];
  const MIN_BOOKS_PX = 96;
  const MIN_CHAPTERS_PX = 64;
  const MIN_VERSES_PX = 56;
  // 20 rows @ ~21px (half default internal vertical margin) + headers + paddings + gaps + scrollbars
  const STACK_ENTER_HEIGHT = 585;
  const STACK_EXIT_HEIGHT = 565;

  let currentRatios = DEFAULT_RATIOS.slice();
  let isStackedNumbers = false;

  function applyRatios(ratios)
  {
    if (!Array.isArray(ratios) || ratios.length !== 3) return;
    const nums = ratios.map(Number);
    if (nums.some(n => !Number.isFinite(n) || n <= 0)) return;
    const total = nums[0] + nums[1] + nums[2];
    if (total <= 0) return;

    currentRatios = [
      (nums[0] / total) * 100,
      (nums[1] / total) * 100,
      (nums[2] / total) * 100
    ];

    colsContainer.style.setProperty('--bible-col-books', `${currentRatios[0].toFixed(3)}fr`);
    colsContainer.style.setProperty('--bible-col-chapters', `${currentRatios[1].toFixed(3)}fr`);
    colsContainer.style.setProperty('--bible-col-verses', `${currentRatios[2].toFixed(3)}fr`);
    colsContainer.style.setProperty('--bible-col-numbers', `${(currentRatios[1] + currentRatios[2]).toFixed(3)}fr`);
  }

  function resetRatios()
  {
    currentRatios = DEFAULT_RATIOS.slice();
    colsContainer.style.removeProperty('--bible-col-books');
    colsContainer.style.removeProperty('--bible-col-chapters');
    colsContainer.style.removeProperty('--bible-col-verses');
    colsContainer.style.removeProperty('--bible-col-numbers');
    try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
  }

  function updateStackedNumbersMode()
  {
    const h = colsContainer.clientHeight;
    if (h <= 0) return;

    if (window.innerWidth <= 768)
    {
      isStackedNumbers = false;
    }
    else if (!isStackedNumbers && h >= STACK_ENTER_HEIGHT)
    {
      isStackedNumbers = true;
    }
    else if (isStackedNumbers && h < STACK_EXIT_HEIGHT)
    {
      isStackedNumbers = false;
    }

    colsContainer.classList.toggle('bible-stacked-numbers', isStackedNumbers);
  }

  try
  {
    const saved = localStorage.getItem(STORAGE_KEY);
    if (saved)
    {
      applyRatios(JSON.parse(saved));
    }
  }
  catch (e) {}

  if (typeof ResizeObserver !== 'undefined')
  {
    const stackRo = new ResizeObserver(() => updateStackedNumbersMode());
    stackRo.observe(colsContainer);
  }
  window.addEventListener('resize', updateStackedNumbersMode);
  updateStackedNumbersMode();

  colResizers.forEach((resizer) =>
  {
    const pair = resizer.getAttribute('data-resizer-pair');
    let isDragging = false;
    let hasMoved = false;
    let dragStacked = false;
    let startX = 0;
    let startBooks = 0;
    let startChapters = 0;
    let startVerses = 0;
    let startChapterShare = 0.5;
    let totalWidth = 0;

    resizer.addEventListener('pointerdown', (e) =>
    {
      if (e.button !== 0 && e.pointerType === 'mouse') return;

      isDragging = true;
      hasMoved = false;
      dragStacked = colsContainer.classList.contains('bible-stacked-numbers');
      startX = e.clientX;
      startBooks = colBooks.getBoundingClientRect().width;
      startChapters = colChapters.getBoundingClientRect().width;
      startVerses = colVerses.getBoundingClientRect().width;
      if (dragStacked)
      {
        totalWidth = startBooks + startChapters;
        const cvSum = currentRatios[1] + currentRatios[2];
        startChapterShare = cvSum > 0 ? (currentRatios[1] / cvSum) : 0.5;
      }
      else
      {
        totalWidth = startBooks + startChapters + startVerses;
      }

      resizer.setPointerCapture(e.pointerId);
      resizer.classList.add('dragging');
      document.body.style.userSelect = 'none';
      document.body.style.cursor = 'col-resize';
    });

    resizer.addEventListener('pointermove', (e) =>
    {
      if (!isDragging || totalWidth <= 0) return;

      const deltaX = e.clientX - startX;
      if (Math.abs(deltaX) > 1) hasMoved = true;

      if (dragStacked && pair === 'books-chapters')
      {
        const maxBooks = Math.max(MIN_BOOKS_PX, totalWidth - MIN_CHAPTERS_PX);
        const newBooks = Math.min(Math.max(MIN_BOOKS_PX, startBooks + deltaX), maxBooks);
        const newNumbers = Math.max(1, totalWidth - newBooks);
        applyRatios([
          newBooks,
          newNumbers * startChapterShare,
          newNumbers * (1 - startChapterShare)
        ]);
        return;
      }

      let newBooks = startBooks;
      let newChapters = startChapters;
      let newVerses = startVerses;

      if (pair === 'books-chapters')
      {
        const pairWidth = startBooks + startChapters;
        const maxBooks = Math.max(MIN_BOOKS_PX, pairWidth - MIN_CHAPTERS_PX);
        newBooks = Math.min(Math.max(MIN_BOOKS_PX, startBooks + deltaX), maxBooks);
        newChapters = Math.max(1, pairWidth - newBooks);
      }
      else if (pair === 'chapters-verses')
      {
        const pairWidth = startChapters + startVerses;
        const maxChapters = Math.max(MIN_CHAPTERS_PX, pairWidth - MIN_VERSES_PX);
        newChapters = Math.min(Math.max(MIN_CHAPTERS_PX, startChapters + deltaX), maxChapters);
        newVerses = Math.max(1, pairWidth - newChapters);
      }

      applyRatios([newBooks, newChapters, newVerses]);
    });

    function endColDrag(e)
    {
      if (!isDragging) return;
      isDragging = false;

      try
      {
        if (resizer.hasPointerCapture(e.pointerId))
        {
          resizer.releasePointerCapture(e.pointerId);
        }
      }
      catch (err) {}

      resizer.classList.remove('dragging');
      document.body.style.cursor = '';
      document.body.style.userSelect = '';

      if (hasMoved)
      {
        try { localStorage.setItem(STORAGE_KEY, JSON.stringify(currentRatios)); } catch (err) {}
      }
    }

    resizer.addEventListener('pointerup', endColDrag);
    resizer.addEventListener('pointercancel', endColDrag);
    resizer.addEventListener('dblclick', resetRatios);
  });
}

// ---------------------------------------------------------------------------
// 5. Bible Book Button Width Controls (- / + in Book Column Header)
// ---------------------------------------------------------------------------
function initBookWidthControls()
{
  const booksList = document.getElementById('bible-books-list');
  const decBtn = document.getElementById('btn-book-width-dec');
  const incBtn = document.getElementById('btn-book-width-inc');
  if (!booksList || !decBtn || !incBtn) return;

  const STORAGE_KEY = 'presenter_book_btn_width';
  const STEP_PX = 12;
  const MAX_WIDTH_PX = 200;

  function getDefaultWidth()
  {
    return window.innerWidth <= 768 ? 46 : 52;
  }

  let savedWidth = null;
  try
  {
    const raw = Number(localStorage.getItem(STORAGE_KEY));
    if (Number.isFinite(raw) && raw > 0)
    {
      savedWidth = Math.min(Math.round(raw), MAX_WIDTH_PX);
    }
  }
  catch (e) {}

  let currentMinColWidth = getDefaultWidth();

  function updateBooksColumnMode()
  {
    const clientWidth = booksList.clientWidth;
    if (clientWidth <= 0) return;
    // Subtract 8px horizontal padding (4px each side) and require 3 columns + two 4px gaps
    const innerWidth = clientWidth - 8;
    const minThreeColWidth = (currentMinColWidth * 3) + 8;
    booksList.classList.toggle('books-single-col', innerWidth < minThreeColWidth);
  }

  function applyBookWidth(persist)
  {
    const defaultW = getDefaultWidth();
    const effectiveW = (savedWidth !== null)
      ? Math.min(Math.max(savedWidth, defaultW), MAX_WIDTH_PX)
      : defaultW;

    currentMinColWidth = effectiveW;

    if (savedWidth === null || effectiveW <= defaultW)
    {
      savedWidth = null;
      booksList.style.removeProperty('--book-btn-min-width');
      if (persist)
      {
        try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
      }
    }
    else
    {
      savedWidth = effectiveW;
      booksList.style.setProperty('--book-btn-min-width', `${effectiveW}px`);
      if (persist)
      {
        try { localStorage.setItem(STORAGE_KEY, String(effectiveW)); } catch (e) {}
      }
    }

    decBtn.disabled = effectiveW <= defaultW;
    incBtn.disabled = effectiveW >= MAX_WIDTH_PX;
    decBtn.title = effectiveW <= defaultW
      ? `Min book column width at default (${defaultW}px)`
      : `Decrease min book column width (${effectiveW}px)`;
    incBtn.title = effectiveW >= MAX_WIDTH_PX
      ? `Min book column width at maximum (${MAX_WIDTH_PX}px)`
      : `Increase min book column width (${effectiveW}px)`;

    updateBooksColumnMode();
  }

  decBtn.addEventListener('click', () =>
  {
    const defaultW = getDefaultWidth();
    const base = savedWidth !== null ? savedWidth : defaultW;
    const next = Math.max(defaultW, base - STEP_PX);
    savedWidth = next <= defaultW ? null : next;
    applyBookWidth(true);
  });

  incBtn.addEventListener('click', () =>
  {
    const defaultW = getDefaultWidth();
    const base = savedWidth !== null ? savedWidth : defaultW;
    savedWidth = Math.min(MAX_WIDTH_PX, base + STEP_PX);
    applyBookWidth(true);
  });

  if (typeof ResizeObserver !== 'undefined')
  {
    const ro = new ResizeObserver(() => updateBooksColumnMode());
    ro.observe(booksList);
  }

  window.addEventListener('resize', () => applyBookWidth(false));
  applyBookWidth(false);
}

// ---------------------------------------------------------------------------
// 6. Bible Chapters & Verses: Dynamic 10-Row Fit + Desktop Wheel -> Horizontal
// ---------------------------------------------------------------------------
function initBibleNumbersWheelScroll()
{
  const lists = [
    document.getElementById('bible-chapters-list'),
    document.getElementById('bible-verses-list')
  ].filter(Boolean);

  function updateNumberRowHeight(listEl)
  {
    const clientHeight = listEl.clientHeight;
    if (clientHeight <= 0) return;

    const isMobile = window.innerWidth <= 768;
    const maxH = isMobile ? 36 : 28;
    // Keep at least 1px top & 1px bottom padding inside the 1px button border around 11px/12px text
    const minH = isMobile ? 16 : 15;
    // Subtract 8px vertical padding (4px top + 4px bottom) and 36px total gaps (9 * 4px)
    const avail = clientHeight - 8 - 36;
    const rowH = Math.max(minH, Math.min(maxH, Math.floor(avail / 10)));

    if (rowH >= maxH)
    {
      listEl.style.removeProperty('--number-row-height');
    }
    else
    {
      listEl.style.setProperty('--number-row-height', `${rowH}px`);
    }
  }

  lists.forEach((listEl) =>
  {
    listEl.addEventListener('wheel', (e) =>
    {
      if (e.ctrlKey) return;

      const hasHorizontalOverflow = listEl.scrollWidth > listEl.clientWidth + 1;
      const fitsVertically = listEl.scrollHeight <= listEl.clientHeight + 1;
      if (!hasHorizontalOverflow || !fitsVertically) return;

      // Only convert vertical wheel input (preserve native horizontal trackpad swipes)
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX) && e.deltaY !== 0)
      {
        e.preventDefault();
        let delta = e.deltaY;
        if (e.deltaMode === 1) delta *= 24;
        else if (e.deltaMode === 2) delta *= listEl.clientWidth;
        listEl.scrollLeft += delta;
      }
    }, { passive: false });

    if (typeof ResizeObserver !== 'undefined')
    {
      const ro = new ResizeObserver(() => updateNumberRowHeight(listEl));
      ro.observe(listEl);
    }

    updateNumberRowHeight(listEl);
  });

  window.addEventListener('resize', () =>
  {
    lists.forEach(updateNumberRowHeight);
  });
}
