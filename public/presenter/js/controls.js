// ===========================================================================
// Presenter Console — Controls, Hotkeys, Tabs & Workspace Resizer
// ===========================================================================

// Controls DOM References (Assigned inside initControls)
let buttonClear = null;
let buttonUndoClear = null;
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

function triggerUndoClear()
{
  if (typeof window.isServerConnected === 'function' && !window.isServerConnected())
  {
    if (typeof window.showOfflineToast === 'function') window.showOfflineToast('Offline — restore ignored');
    return;
  }
  if (socket && socket.connected) socket.emit('action:restore');
}

function updateUndoClearButton(state)
{
  if (!buttonUndoClear) buttonUndoClear = document.getElementById('btn-undo-clear');
  if (!buttonUndoClear) return;

  const prefs = (typeof window.getDevicePrefs === 'function') ? window.getDevicePrefs() : { undoClear: false };
  const s = state || window.liveState || (typeof liveState !== 'undefined' ? liveState : null);
  const canShow = Boolean(prefs.undoClear && s && s.status === 'clear' && s.canRestore);

  if (canShow)
  {
    buttonUndoClear.style.display = 'inline-flex';
    const restoreName = (s.restoreTitle || '').trim();
    buttonUndoClear.title = restoreName ? `Restore "${restoreName}"` : 'Undo Last Clear (Restore previous slide)';
  }
  else
  {
    buttonUndoClear.style.display = 'none';
  }
}

window.updateUndoClearButton = updateUndoClearButton;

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
  buttonUndoClear = document.getElementById('btn-undo-clear');
  buttonPreviousSlide = document.getElementById('btn-prev-slide');
  buttonNextSlide = document.getElementById('btn-next-slide');
  liveIndicatorPill = document.getElementById('live-indicator-pill');

  initControlsEvent();
  updateUndoClearButton();
}

function initControlsEvent()
{
  buttonClear.addEventListener('click', triggerClear);
  if (buttonUndoClear)
  {
    buttonUndoClear.addEventListener('click', triggerUndoClear);
  }
  window.addEventListener('vv:device-prefs-changed', () => updateUndoClearButton());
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

function isElementFullyVisibleInContainer(container, el)
{
  if (!container || !el) return false;
  const cRect = container.getBoundingClientRect();
  const eRect = el.getBoundingClientRect();
  if (cRect.height <= 0) return false;
  if (eRect.height >= cRect.height)
  {
    return eRect.top >= (cRect.top - 8) && eRect.top <= (cRect.top + 24);
  }
  return eRect.top >= (cRect.top - 1) && eRect.bottom <= (cRect.bottom + 1);
}

function scrollSongIntoViewIfHidden(targetSongId)
{
  if (typeof songListContainer === 'undefined' || !songListContainer) return;
  if (typeof currentFilteredSongs === 'undefined' || !Array.isArray(currentFilteredSongs)) return;
  const idx = currentFilteredSongs.findIndex(s => Number(s.id) === Number(targetSongId));
  if (idx < 0) return;

  const itemH = (typeof SONG_ITEM_HEIGHT !== 'undefined') ? SONG_ITEM_HEIGHT : 42;
  const itemTop = idx * itemH;
  const itemBottom = itemTop + itemH;
  const viewTop = songListContainer.scrollTop;
  const viewBottom = viewTop + songListContainer.clientHeight;

  if (itemTop < viewTop || itemBottom > viewBottom)
  {
    if (typeof scrollToSongInList === 'function')
    {
      scrollToSongInList(targetSongId);
    }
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
    scrollSongIntoViewIfHidden(liveState.songId);

    const slideIdx = Number(liveState.slideIndex) || 1;
    if (slideDeckSongs)
    {
      for (let i = 0; i < slideDeckSongs.children.length; i++)
      {
        slideDeckSongs.children[i].classList.toggle('selected', (i + 1) === slideIdx);
      }
      const targetSongSlide = slideDeckSongs.children[slideIdx - 1];
      if (targetSongSlide && !isElementFullyVisibleInContainer(slideDeckContainer, targetSongSlide))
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
    const targetBookIdx = Number(verseInfo.bookNum) - 1;
    const targetChIdx = Number(verseInfo.chNum) - 1;
    const targetVerseIdx = Number(verseInfo.verseNum) - 1;

    if (bibleVersionId !== selectedBibleVersionId)
    {
      selectedBibleVersionId = bibleVersionId;
      setStorageItem('selectedBibleVersionId', selectedBibleVersionId);
      if (bibleVersionSelectionDropdown) bibleVersionSelectionDropdown.value = bibleVersionId;
      await loadBibleBooks(selectedBibleVersionId, verseInfo.bookNum, verseInfo.chNum, verseInfo.verseNum);
    }
    else if (Number(selectedBookNumber) !== Number(verseInfo.bookNum))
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
    }

    // Bring Book, Chapter, and Verse buttons into view only if off-screen/clipped
    scrollToIndexInList(bibleBooksList, targetBookIdx);
    scrollToIndexInList(bibleChaptersList, targetChIdx);
    scrollToIndexInList(bibleVersesList, targetVerseIdx);

    // Scroll Bible slide deck only if the live verse card is not already fully visible
    if (typeof slideDeckBible !== 'undefined' && slideDeckBible)
    {
      const targetBibleCard = slideDeckBible.children[targetVerseIdx];
      if (targetBibleCard && !isElementFullyVisibleInContainer(slideDeckBible, targetBibleCard))
      {
        smoothScrollToElement(slideDeckBible, targetBibleCard, 200, true);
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

  if (tabId === 'queue' && typeof window.onQueueTabOpened === 'function')
  {
    window.onQueueTabOpened();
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

  const legacyWidth = localStorage.getItem('presenter_left_panel_width') || localStorage.getItem('vv_left_panel_width');
  const legacyMobileHeight = localStorage.getItem('presenter_mobile_browser_height');

  resizers.forEach((resizer) =>
  {
    const parentTab = resizer.closest('.tab-item, .workspace-tab-view') || workspace;
    const tabKey = (parentTab.id || 'default').replace(/^workspace-/, '');
    const widthStorageKey = `presenter_${tabKey}_left_panel_width`;
    const mobileHeightStorageKey = `presenter_${tabKey}_mobile_browser_height`;

    const savedWidth = localStorage.getItem(widthStorageKey) || legacyWidth;
    if (savedWidth)
    {
      parentTab.style.setProperty('--left-panel-width', `${savedWidth}px`);
    }

    const savedMobileHeight = localStorage.getItem(mobileHeightStorageKey) || legacyMobileHeight;
    if (savedMobileHeight)
    {
      parentTab.style.setProperty('--mobile-browser-pane-height', savedMobileHeight);
    }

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
      const browserPane = parentTab.querySelector('.navigation-pane, .browser-pane');

      if (isMobileHorizontalDrag)
      {
        document.body.style.cursor = 'row-resize';
        startPos = e.clientY;
        startDim = browserPane ? browserPane.getBoundingClientRect().height : 180;
        containerDim = parentTab.getBoundingClientRect().height || 0;
      }
      else
      {
        document.body.style.cursor = 'col-resize';
        startPos = e.clientX;
        const measuredWidth = browserPane ? browserPane.getBoundingClientRect().width : 0;
        const currentWidth = measuredWidth || parseInt(getComputedStyle(parentTab).getPropertyValue('--left-panel-width') || '420', 10);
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
        parentTab.style.setProperty('--mobile-browser-pane-height', `${newHeight}px`);
      }
      else
      {
        const deltaX = e.clientX - startPos;
        const newWidth = Math.min(Math.max(260, startDim + deltaX), 850);
        parentTab.style.setProperty('--left-panel-width', `${newWidth}px`);
        if (tabKey === 'songs' && typeof updateSongDeckColumnWidth === 'function') updateSongDeckColumnWidth();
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

      if (tabKey === 'songs' && typeof updateSongDeckColumnWidth === 'function') updateSongDeckColumnWidth();

      if (isMobileHorizontalDrag)
      {
        const finalHeight = parentTab.style.getPropertyValue('--mobile-browser-pane-height');
        if (finalHeight) localStorage.setItem(mobileHeightStorageKey, finalHeight);
      }
      else
      {
        const finalWidth = parseInt(parentTab.style.getPropertyValue('--left-panel-width'), 10);
        if (finalWidth) localStorage.setItem(widthStorageKey, finalWidth);
      }
    }

    resizer.addEventListener('pointerup', endDrag);
    resizer.addEventListener('pointercancel', endDrag);
  });

  initBibleColumnModeToggle();
  initBibleColumnResizers();
  initBookWidthControls();
  initBibleNumbersWheelScroll();
  initBibleOverlayScrollbars();
}

// ---------------------------------------------------------------------------
// 3b. Bible Single / Multi Column Layout Toggle (Book Header Icon Button)
// ---------------------------------------------------------------------------
function initBibleColumnModeToggle()
{
  const colsContainer = document.getElementById('bible-cols-container');
  const toggleBtn = document.getElementById('btn-bible-col-mode-toggle');
  if (!colsContainer || !toggleBtn) return;

  const STORAGE_KEY = 'presenter_bible_single_col';
  const ICON_MULTI_COL = '<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="2.5" width="3" height="11" rx="0.5"></rect><rect x="6.5" y="2.5" width="3" height="11" rx="0.5"></rect><rect x="11" y="2.5" width="3" height="11" rx="0.5"></rect></svg>';
  const ICON_SINGLE_COL = '<svg viewBox="0 0 16 16" width="11" height="11" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2.5" y="2.5" width="11" height="11" rx="1"></rect><line x1="5" y1="6" x2="11" y2="6"></line><line x1="5" y1="8.5" x2="11" y2="8.5"></line><line x1="5" y1="11" x2="11" y2="11"></line></svg>';

  let isSingleCol = false;
  try
  {
    isSingleCol = localStorage.getItem(STORAGE_KEY) === '1';
  }
  catch (e) {}

  function applyColumnMode(notifyResize)
  {
    colsContainer.classList.toggle('bible-single-col-mode', isSingleCol);
    toggleBtn.classList.toggle('active', isSingleCol);
    toggleBtn.setAttribute('aria-pressed', isSingleCol ? 'true' : 'false');
    toggleBtn.title = isSingleCol
      ? 'Single column view (click for multi-column)'
      : 'Multi-column view (click for single column)';
    toggleBtn.innerHTML = isSingleCol ? ICON_SINGLE_COL : ICON_MULTI_COL;

    if (notifyResize)
    {
      window.dispatchEvent(new Event('resize'));
    }
  }

  toggleBtn.addEventListener('click', () =>
  {
    isSingleCol = !isSingleCol;
    try
    {
      if (isSingleCol)
      {
        localStorage.setItem(STORAGE_KEY, '1');
      }
      else
      {
        localStorage.removeItem(STORAGE_KEY);
      }
    }
    catch (e) {}
    applyColumnMode(true);
  });

  applyColumnMode(false);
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

    if (window.innerWidth <= 768 || colsContainer.classList.contains('bible-single-col-mode'))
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
  const colsContainer = document.getElementById('bible-cols-container');
  const lists = [
    document.getElementById('bible-chapters-list'),
    document.getElementById('bible-verses-list')
  ].filter(Boolean);

  function updateNumberRowHeight(listEl)
  {
    if (colsContainer && colsContainer.classList.contains('bible-single-col-mode'))
    {
      listEl.style.removeProperty('--number-row-height');
      return;
    }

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
      if (colsContainer && colsContainer.classList.contains('bible-single-col-mode')) return;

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

// ---------------------------------------------------------------------------
// 7. Bible Lists: Zero-Space Floating Overlay Scrollbars (Windows-11-style)
// ---------------------------------------------------------------------------
function initBibleOverlayScrollbars()
{
  const targets = [
    { el: document.getElementById('bible-books-list'), vertical: true, horizontal: false },
    { el: document.getElementById('bible-chapters-list'), vertical: true, horizontal: true },
    { el: document.getElementById('bible-verses-list'), vertical: true, horizontal: true }
  ];

  const MIN_THUMB_PX = 24;

  targets.forEach((cfg) =>
  {
    const listEl = cfg.el;
    if (!listEl || !listEl.parentElement) return;
    const hostEl = listEl.parentElement;

    function createTrack(axis)
    {
      const track = document.createElement('div');
      track.className = `vv-ov-track vv-ov-${axis} is-hidden`;
      track.setAttribute('aria-hidden', 'true');
      const thumb = document.createElement('div');
      thumb.className = 'vv-ov-thumb';
      track.appendChild(thumb);
      hostEl.appendChild(track);
      return { track, thumb };
    }

    const vBar = cfg.vertical ? createTrack('v') : null;
    const hBar = cfg.horizontal ? createTrack('h') : null;
    let rafId = null;
    let scrollActiveTimer = null;

    function syncBars()
    {
      rafId = null;
      const cw = listEl.clientWidth;
      const ch = listEl.clientHeight;
      if (cw <= 0 || ch <= 0)
      {
        if (vBar) vBar.track.classList.add('is-hidden');
        if (hBar) hBar.track.classList.add('is-hidden');
        return;
      }

      const maxScrollY = Math.max(0, listEl.scrollHeight - ch);
      const maxScrollX = Math.max(0, listEl.scrollWidth - cw);
      const showV = Boolean(vBar && maxScrollY > 1);
      const showH = Boolean(hBar && maxScrollX > 1);
      const bothVisible = showV && showH;

      if (vBar)
      {
        vBar.track.classList.toggle('is-hidden', !showV);
        vBar.track.classList.toggle('has-corner-gap', bothVisible);
        if (showV)
        {
          const trackLen = vBar.track.clientHeight || ch;
          const thumbLen = Math.min(trackLen, Math.max(MIN_THUMB_PX, Math.round((ch / listEl.scrollHeight) * trackLen)));
          const maxTravel = Math.max(0, trackLen - thumbLen);
          const pos = maxScrollY > 0 ? Math.round((listEl.scrollTop / maxScrollY) * maxTravel) : 0;
          vBar.thumb.style.height = `${thumbLen}px`;
          vBar.thumb.style.transform = `translateY(${pos}px)`;
        }
      }

      if (hBar)
      {
        hBar.track.classList.toggle('is-hidden', !showH);
        hBar.track.classList.toggle('has-corner-gap', bothVisible);
        if (showH)
        {
          const trackLen = hBar.track.clientWidth || cw;
          const thumbLen = Math.min(trackLen, Math.max(MIN_THUMB_PX, Math.round((cw / listEl.scrollWidth) * trackLen)));
          const maxTravel = Math.max(0, trackLen - thumbLen);
          const pos = maxScrollX > 0 ? Math.round((listEl.scrollLeft / maxScrollX) * maxTravel) : 0;
          hBar.thumb.style.width = `${thumbLen}px`;
          hBar.thumb.style.transform = `translateX(${pos}px)`;
        }
      }
    }

    function scheduleSync()
    {
      if (rafId !== null) return;
      rafId = requestAnimationFrame(syncBars);
    }

    function flashScrollingState()
    {
      if (vBar) vBar.track.classList.add('is-scrolling');
      if (hBar) hBar.track.classList.add('is-scrolling');
      if (scrollActiveTimer) clearTimeout(scrollActiveTimer);
      scrollActiveTimer = setTimeout(() =>
      {
        scrollActiveTimer = null;
        if (vBar) vBar.track.classList.remove('is-scrolling');
        if (hBar) hBar.track.classList.remove('is-scrolling');
      }, 700);
    }

    function bindTrackDrag(bar, isVertical)
    {
      let isDragging = false;
      let startPointer = 0;
      let startScroll = 0;

      bar.track.addEventListener('pointerdown', (e) =>
      {
        if (e.button !== 0 && e.pointerType === 'mouse') return;
        e.preventDefault();
        e.stopPropagation();

        const trackRect = bar.track.getBoundingClientRect();
        const thumbRect = bar.thumb.getBoundingClientRect();
        const trackLen = isVertical ? trackRect.height : trackRect.width;
        const thumbLen = isVertical ? thumbRect.height : thumbRect.width;
        const maxTravel = Math.max(1, trackLen - thumbLen);
        const maxScroll = isVertical
          ? Math.max(0, listEl.scrollHeight - listEl.clientHeight)
          : Math.max(0, listEl.scrollWidth - listEl.clientWidth);

        // Clicking on track outside thumb jumps directly to that scroll position
        if (e.target !== bar.thumb && maxScroll > 0)
        {
          const clickOffset = (isVertical ? (e.clientY - trackRect.top) : (e.clientX - trackRect.left)) - (thumbLen / 2);
          const ratio = Math.min(1, Math.max(0, clickOffset / maxTravel));
          if (isVertical) listEl.scrollTop = ratio * maxScroll;
          else listEl.scrollLeft = ratio * maxScroll;
          syncBars();
        }

        isDragging = true;
        startPointer = isVertical ? e.clientY : e.clientX;
        startScroll = isVertical ? listEl.scrollTop : listEl.scrollLeft;

        bar.track.setPointerCapture(e.pointerId);
        bar.track.classList.add('dragging');
        document.body.style.userSelect = 'none';
      });

      bar.track.addEventListener('pointermove', (e) =>
      {
        if (!isDragging) return;
        const trackLen = isVertical ? bar.track.clientHeight : bar.track.clientWidth;
        const thumbLen = isVertical ? bar.thumb.offsetHeight : bar.thumb.offsetWidth;
        const maxTravel = Math.max(1, trackLen - thumbLen);
        const maxScroll = isVertical
          ? Math.max(0, listEl.scrollHeight - listEl.clientHeight)
          : Math.max(0, listEl.scrollWidth - listEl.clientWidth);
        if (maxScroll <= 0) return;

        const delta = (isVertical ? e.clientY : e.clientX) - startPointer;
        const nextScroll = Math.min(maxScroll, Math.max(0, startScroll + (delta / maxTravel) * maxScroll));
        if (isVertical) listEl.scrollTop = nextScroll;
        else listEl.scrollLeft = nextScroll;
      });

      function endTrackDrag(e)
      {
        if (!isDragging) return;
        isDragging = false;
        try
        {
          if (bar.track.hasPointerCapture(e.pointerId))
          {
            bar.track.releasePointerCapture(e.pointerId);
          }
        }
        catch (err) {}
        bar.track.classList.remove('dragging');
        document.body.style.userSelect = '';
      }

      bar.track.addEventListener('pointerup', endTrackDrag);
      bar.track.addEventListener('pointercancel', endTrackDrag);
    }

    if (vBar) bindTrackDrag(vBar, true);
    if (hBar) bindTrackDrag(hBar, false);

    listEl.addEventListener('scroll', () =>
    {
      flashScrollingState();
      scheduleSync();
    }, { passive: true });

    if (typeof ResizeObserver !== 'undefined')
    {
      const ro = new ResizeObserver(scheduleSync);
      ro.observe(listEl);
    }

    if (typeof MutationObserver !== 'undefined')
    {
      const mo = new MutationObserver(scheduleSync);
      mo.observe(listEl, { childList: true });
    }

    scheduleSync();
  });
}

// ---------------------------------------------------------------------------
// 7. Reusable In-App Confirm & Prompt Dialogs (No native confirm / prompt)
// ---------------------------------------------------------------------------
let activeConfirmResolver = null;
let activePromptResolver = null;

function showPresenterConfirm(options = {})
{
  const dialog = document.getElementById('presenter-confirm-dialog');
  const titleEl = document.getElementById('presenter-confirm-title');
  const msgEl = document.getElementById('presenter-confirm-message');
  const btnCancel = document.getElementById('btn-presenter-confirm-cancel');
  const btnOk = document.getElementById('btn-presenter-confirm-ok');

  if (!dialog || !btnCancel || !btnOk)
  {
    return Promise.resolve(false);
  }

  if (activeConfirmResolver)
  {
    const prev = activeConfirmResolver;
    activeConfirmResolver = null;
    prev(false);
  }

  if (titleEl) titleEl.textContent = options.title || 'Confirm Action';
  if (msgEl) msgEl.textContent = options.message || 'Are you sure?';
  btnCancel.textContent = options.cancelText || 'Cancel';
  btnOk.textContent = options.confirmText || 'Confirm';
  btnOk.className = (options.confirmVariant === 'danger') ? 'btn-danger' : 'btn-primary';

  return new Promise((resolve) =>
  {
    activeConfirmResolver = resolve;

    const cleanup = (result) =>
    {
      dialog.style.display = 'none';
      btnCancel.removeEventListener('click', onCancel);
      btnOk.removeEventListener('click', onOk);
      dialog.removeEventListener('click', onBackdrop);
      window.removeEventListener('keydown', onKeydown);
      if (window.DialogBackManager)
      {
        window.DialogBackManager.pop('presenter-confirm-dialog');
      }
      if (activeConfirmResolver === resolve)
      {
        activeConfirmResolver = null;
        resolve(result);
      }
    };

    const onCancel = () => cleanup(false);
    const onOk = () => cleanup(true);
    const onBackdrop = (e) => { if (e.target === dialog) cleanup(false); };
    const onKeydown = (e) => { if (e.key === 'Escape') cleanup(false); };

    btnCancel.addEventListener('click', onCancel);
    btnOk.addEventListener('click', onOk);
    dialog.addEventListener('click', onBackdrop);
    window.addEventListener('keydown', onKeydown);

    dialog.style.display = 'flex';
    if (window.DialogBackManager)
    {
      window.DialogBackManager.push('presenter-confirm-dialog', () => cleanup(false));
    }
    btnOk.focus();
  });
}

function showPresenterPrompt(options = {})
{
  const dialog = document.getElementById('presenter-prompt-dialog');
  const titleEl = document.getElementById('presenter-prompt-title');
  const labelEl = document.getElementById('presenter-prompt-label');
  const inputEl = document.getElementById('presenter-prompt-input');
  const formEl = document.getElementById('presenter-prompt-form');
  const btnCancel = document.getElementById('btn-presenter-prompt-cancel');
  const btnOk = document.getElementById('btn-presenter-prompt-ok');

  if (!dialog || !formEl || !inputEl || !btnCancel || !btnOk)
  {
    return Promise.resolve(null);
  }

  if (activePromptResolver)
  {
    const prev = activePromptResolver;
    activePromptResolver = null;
    prev(null);
  }

  if (titleEl) titleEl.textContent = options.title || 'Enter Name';
  if (labelEl) labelEl.textContent = options.label || 'Name';
  inputEl.value = options.defaultValue || '';
  inputEl.placeholder = options.placeholder || '';
  btnCancel.textContent = options.cancelText || 'Cancel';
  btnOk.textContent = options.confirmText || 'Save';

  return new Promise((resolve) =>
  {
    activePromptResolver = resolve;

    const cleanup = (result) =>
    {
      dialog.style.display = 'none';
      btnCancel.removeEventListener('click', onCancel);
      formEl.removeEventListener('submit', onSubmit);
      dialog.removeEventListener('click', onBackdrop);
      window.removeEventListener('keydown', onKeydown);
      if (window.DialogBackManager)
      {
        window.DialogBackManager.pop('presenter-prompt-dialog');
      }
      if (activePromptResolver === resolve)
      {
        activePromptResolver = null;
        resolve(result);
      }
    };

    const onCancel = () => cleanup(null);
    const onSubmit = (e) =>
    {
      e.preventDefault();
      const val = inputEl.value.trim();
      if (!val)
      {
        inputEl.focus();
        return;
      }
      cleanup(val);
    };
    const onBackdrop = (e) => { if (e.target === dialog) cleanup(null); };
    const onKeydown = (e) => { if (e.key === 'Escape') cleanup(null); };

    btnCancel.addEventListener('click', onCancel);
    formEl.addEventListener('submit', onSubmit);
    dialog.addEventListener('click', onBackdrop);
    window.addEventListener('keydown', onKeydown);

    dialog.style.display = 'flex';
    if (window.DialogBackManager)
    {
      window.DialogBackManager.push('presenter-prompt-dialog', () => cleanup(null));
    }
    inputEl.focus();
    inputEl.select();
  });
}

window.showPresenterConfirm = showPresenterConfirm;
window.showPresenterPrompt = showPresenterPrompt;
