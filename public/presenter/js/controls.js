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

function getFirstEnabledTabId()
{
  const btns = getAllTabButtons();
  for (let i = 0; i < btns.length; i++)
  {
    const btn = btns[i];
    if (btn.style.display !== 'none' && btn.getAttribute('data-disabled') !== 'true')
    {
      return btn.getAttribute('data-tab');
    }
  }
  return 'songs';
}

function isTabEnabledInDom(tabId)
{
  if (!tabId) return false;
  const btn = document.querySelector(`#tabs-bar .tab-button[data-tab="${CSS.escape(tabId)}"]`);
  return Boolean(btn && btn.style.display !== 'none' && btn.getAttribute('data-disabled') !== 'true');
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
    : {
        builtin: [
          { id: 'songs', enabled: true },
          { id: 'bible', enabled: true },
          { id: 'biblesearch', enabled: true },
          { id: 'recents', enabled: true }
        ],
        external: []
      };

  const enabledExternal = effective.external.filter(t => t.enabled && t.resolvedUrl);
  const enabledBuiltinCount = effective.builtin.filter(t => t.enabled).length;

  // Ensure at least one tab remains accessible if every tab was toggled off
  if (enabledBuiltinCount === 0 && enabledExternal.length === 0 && effective.builtin.length > 0)
  {
    effective.builtin[0].enabled = true;
  }

  // 1. Apply built-in tab visibility
  effective.builtin.forEach((tab) =>
  {
    const btn = document.getElementById(`tab-btn-${tab.id}`);
    if (btn)
    {
      btn.style.display = tab.enabled ? '' : 'none';
      btn.setAttribute('data-disabled', tab.enabled ? 'false' : 'true');
    }
  });

  // 2. Sync external tab buttons & edge-to-edge iframe panes (preserving live iframes when URL unchanged)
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

  // 3. Re-validate active tab (fallback to first enabled tab if current was hidden/removed)
  let targetTab = currentActiveTabId;
  if (!targetTab)
  {
    try
    {
      targetTab = localStorage.getItem('presenter_active_tab');
    }
    catch (e) {}
  }

  if (!isTabEnabledInDom(targetTab))
  {
    targetTab = getFirstEnabledTabId();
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
  if (!tabId) tabId = getFirstEnabledTabId();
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

  try
  {
    localStorage.setItem('presenter_active_tab', tabId);
  }
  catch (e) {}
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
}
