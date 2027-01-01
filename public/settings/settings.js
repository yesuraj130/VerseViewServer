// ===========================================================================
// Verse View Server — Settings Controller (External Tab & Font Mapper)
// ===========================================================================

document.addEventListener('DOMContentLoaded', () =>
{
  initSettingsPage();
});

const STANDARD_FONTS = [
  'Baloo Thambi 2',
  'Baloo Thambi',
  'Latha',
  'Mukta Malar',
  'Noto Sans Tamil',
  'Bamini',
  'Arial',
  'Baloo Chettan',
  'Baloo',
  'Ramabhadra Telugu',
  'Segoe UI',
  'Roboto',
  'Times New Roman',
  'Georgia',
  'sans-serif',
  'serif'
];

const BIBLE_SAMPLE_TEXTS = {
  tamil: 'ஆதியிலே தேவன் வானத்தையும் பூமியையும் சிருஷ்டித்தார்.',
  kjv: 'In the beginning God created the heaven and the earth.',
  niv1984: 'In the beginning God created the heavens and the earth.',
  niv2011: 'In the beginning God created the heavens and the earth.',
  municode: 'ആദിയിൽ ദൈവം ആകാശവും ഭൂമിയും സൃഷ്ടിച്ചു.',
  hindi_unicode: 'आदि में परमेश्वर ने आकाश और पृथ्वी की सृष्टि की।',
  telugu: 'ఆదియందు దేవుడు భూమ్యాకాశములను సృజించెను.',
  lbla: 'En el principio creó Dios los cielos y la tierra.'
};

let currentSettings = {
  fontMapping: {
    bible: {},
    songOverrides: {}
  },
  secondaryBibleVersion: '',
  presentationActions: []
};

let currentAppConfig = {
  externalTabs: []
};

let bibleVersionsList = [];
let detectedSongFontsList = [];
let obsStatusState = {
  enabled: false,
  connected: false,
  connecting: false,
  lastError: ''
};
let obsScenesCache = [];
let obsInputsCache = [];
let obsSourcesRequestSeq = 0;
let obsFiltersRequestSeq = 0;
let alertHideTimer = null;

async function initSettingsPage()
{
  initSettingsSections();
  initAddTabModal();
  initActionModal();

  // Font settings buttons
  const btnSaveTop = document.getElementById('btn-save-settings-top');
  const btnSaveBottom = document.getElementById('btn-save-settings');
  const btnReset = document.getElementById('btn-reset-settings');
  const btnAddSongOverride = document.getElementById('btn-add-song-override');

  if (btnSaveTop) btnSaveTop.addEventListener('click', saveSettings);
  if (btnSaveBottom) btnSaveBottom.addEventListener('click', saveSettings);
  if (btnReset) btnReset.addEventListener('click', resetSettingsToDefaults);
  if (btnAddSongOverride) btnAddSongOverride.addEventListener('click', () => addSongOverrideRow('', ''));

  // External tab reset button
  const btnResetTabPrefs = document.getElementById('btn-reset-tab-prefs');
  if (btnResetTabPrefs)
  {
    btnResetTabPrefs.addEventListener('click', handleResetTabPrefs);
  }

  // OBS reconnect button
  const btnObsReconnect = document.getElementById('btn-obs-reconnect');
  if (btnObsReconnect)
  {
    btnObsReconnect.addEventListener('click', handleObsReconnect);
  }

  // Render immediately from cached config + localStorage, then fetch fresh server data in parallel
  if (typeof window.getCachedAppConfig === 'function')
  {
    currentAppConfig = window.getCachedAppConfig();
  }
  initDevicePrefsControls();
  renderExternalTabsList();
  renderPresentationActionsList();

  await Promise.all([
    loadAppConfigForSettings(),
    fetchSettings(),
    fetchObsStatus()
  ]);
}

function initSettingsSections()
{
  const tabBtns = document.querySelectorAll('.settings-tab-btn');
  const sections = document.querySelectorAll('.settings-section');

  const activateSection = (sectionId) =>
  {
    tabBtns.forEach(b => b.classList.toggle('active', b.getAttribute('data-section') === sectionId));
    sections.forEach(s => s.classList.toggle('active', s.id === `section-${sectionId}`));
    try
    {
      localStorage.setItem('vv_settings_active_section', sectionId);
    }
    catch (e) {}
  };

  tabBtns.forEach((btn) =>
  {
    btn.addEventListener('click', () =>
    {
      const nextSection = btn.getAttribute('data-section') || 'tabs';
      activateSection(nextSection);
      if (nextSection === 'actions')
      {
        fetchObsStatus();
      }
    });
  });

  let savedSection = 'tabs';
  try
  {
    const stored = localStorage.getItem('vv_settings_active_section');
    if (stored === 'tabs' || stored === 'fonts' || stored === 'actions') savedSection = stored;
  }
  catch (e) {}

  activateSection(savedSection);
}

// ---------------------------------------------------------------------------
// 1. External Tab Settings (This Device — localStorage + /api/appconfig)
// ---------------------------------------------------------------------------
async function loadAppConfigForSettings()
{
  try
  {
    if (typeof window.fetchAppConfig === 'function')
    {
      currentAppConfig = await window.fetchAppConfig();
    }
    else
    {
      const res = await fetch('/api/appconfig', { cache: 'no-store' });
      if (res.ok)
      {
        currentAppConfig = await res.json();
      }
    }
  }
  catch (err)
  {
    console.error('Error loading /api/appconfig:', err);
  }
  renderExternalTabsList();
}

function renderExternalTabsList()
{
  const container = document.getElementById('external-tabs-list');
  if (!container || typeof window.getEffectivePresenterTabs !== 'function') return;

  const effective = window.getEffectivePresenterTabs(currentAppConfig);
  const allTabs = effective.external || [];
  container.innerHTML = '';

  allTabs.forEach((tab) =>
  {
    const row = document.createElement('div');
    row.className = 'external-tab-row';
    const isConfigTab = tab.source === 'config';

    row.innerHTML = `
      <div class="external-tab-name-col" title="${escapeHtml(tab.name)}">${escapeHtml(tab.name)}</div>
      <div class="external-tab-controls">
        <label class="toggle-switch" aria-label="Toggle ${escapeHtml(tab.name)}">
          <input type="checkbox" class="ext-tab-toggle" ${tab.enabled ? 'checked' : ''}>
          <span class="toggle-slider"></span>
        </label>
        <button
          type="button"
          class="btn-row-edit ext-tab-edit"
          title="${isConfigTab ? 'Configured in config.js' : 'Edit ' + escapeHtml(tab.name)}"
          aria-label="Edit ${escapeHtml(tab.name)}"
          ${isConfigTab ? 'disabled' : ''}
        >
          <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round">
            <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
            <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
          </svg>
        </button>
      </div>
    `;

    const toggle = row.querySelector('.ext-tab-toggle');
    const editBtn = row.querySelector('.ext-tab-edit');

    toggle.addEventListener('change', () =>
    {
      const prefs = window.getClientTabPrefs();
      if (isConfigTab)
      {
        if (!prefs.external[tab.id]) prefs.external[tab.id] = {};
        prefs.external[tab.id].enabled = toggle.checked;
      }
      else
      {
        const target = prefs.customTabs.find(c => c && c.id === tab.id);
        if (target) target.enabled = toggle.checked;
      }
      window.saveClientTabPrefs(prefs);
      renderExternalTabsList();
    });

    if (!isConfigTab && editBtn)
    {
      editBtn.addEventListener('click', () => openEditTabModal(tab));
    }

    container.appendChild(row);
  });

  // Last row: Add Tab button (opens popup)
  const addRowBtn = document.createElement('button');
  addRowBtn.type = 'button';
  addRowBtn.className = 'external-tab-add-row';
  addRowBtn.id = 'btn-open-add-tab-modal';
  addRowBtn.innerHTML = `
    <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round">
      <line x1="12" y1="5" x2="12" y2="19"></line>
      <line x1="5" y1="12" x2="19" y2="12"></line>
    </svg>
    <span>Add Tab</span>
  `;
  addRowBtn.addEventListener('click', openAddTabModal);
  container.appendChild(addRowBtn);
}

// ---------------------------------------------------------------------------
// 1b. Add / Edit External Tab Popup Modal
// ---------------------------------------------------------------------------
function initAddTabModal()
{
  const modal = document.getElementById('add-tab-modal');
  const form = document.getElementById('add-tab-modal-form');
  const btnClose = document.getElementById('btn-close-add-tab-modal');
  const btnCancel = document.getElementById('btn-cancel-add-tab-modal');
  const btnDelete = document.getElementById('btn-delete-tab-modal');

  if (btnClose) btnClose.addEventListener('click', closeAddTabModal);
  if (btnCancel) btnCancel.addEventListener('click', closeAddTabModal);
  if (btnDelete) btnDelete.addEventListener('click', handleDeleteCustomTab);

  if (modal)
  {
    modal.addEventListener('click', (e) =>
    {
      if (e.target === modal) closeAddTabModal();
    });
  }

  document.addEventListener('keydown', (e) =>
  {
    if (e.key === 'Escape' && modal && modal.style.display !== 'none')
    {
      closeAddTabModal();
    }
  });

  if (form)
  {
    form.addEventListener('submit', handleAddOrEditCustomTabSubmit);
  }
}

function openAddTabModal()
{
  const modal = document.getElementById('add-tab-modal');
  const titleEl = document.getElementById('add-tab-modal-title');
  const idInput = document.getElementById('modal-tab-id-input');
  const nameInput = document.getElementById('modal-tab-name-input');
  const urlInput = document.getElementById('modal-tab-url-input');
  const deleteBtn = document.getElementById('btn-delete-tab-modal');
  const submitBtn = document.getElementById('btn-submit-tab-modal');
  if (!modal) return;

  if (titleEl) titleEl.textContent = 'Add Tab';
  if (idInput) idInput.value = '';
  if (nameInput) nameInput.value = '';
  if (urlInput) urlInput.value = '';
  if (deleteBtn) deleteBtn.style.display = 'none';
  if (submitBtn) submitBtn.textContent = 'Add Tab';

  modal.style.display = 'flex';
  if (window.DialogBackManager)
  {
    window.DialogBackManager.push('settings-add-tab', closeAddTabModal);
  }
  if (nameInput) nameInput.focus();
}

function openEditTabModal(tab)
{
  const modal = document.getElementById('add-tab-modal');
  const titleEl = document.getElementById('add-tab-modal-title');
  const idInput = document.getElementById('modal-tab-id-input');
  const nameInput = document.getElementById('modal-tab-name-input');
  const urlInput = document.getElementById('modal-tab-url-input');
  const deleteBtn = document.getElementById('btn-delete-tab-modal');
  const submitBtn = document.getElementById('btn-submit-tab-modal');
  if (!modal || !tab) return;

  if (titleEl) titleEl.textContent = 'Edit Tab';
  if (idInput) idInput.value = tab.id || '';
  if (nameInput) nameInput.value = tab.name || '';
  if (urlInput) urlInput.value = tab.url || '';
  if (deleteBtn) deleteBtn.style.display = 'inline-flex';
  if (submitBtn) submitBtn.textContent = 'Save';

  modal.style.display = 'flex';
  if (window.DialogBackManager)
  {
    window.DialogBackManager.push('settings-add-tab', closeAddTabModal);
  }
  if (nameInput) nameInput.focus();
}

function closeAddTabModal()
{
  const modal = document.getElementById('add-tab-modal');
  if (modal) modal.style.display = 'none';
  if (window.DialogBackManager)
  {
    window.DialogBackManager.pop('settings-add-tab');
  }
}

function handleAddOrEditCustomTabSubmit(e)
{
  e.preventDefault();
  const idInput = document.getElementById('modal-tab-id-input');
  const nameInput = document.getElementById('modal-tab-name-input');
  const urlInput = document.getElementById('modal-tab-url-input');
  if (!nameInput || !urlInput) return;

  const editId = idInput ? idInput.value.trim() : '';
  const name = nameInput.value.trim();
  const rawUrl = urlInput.value.trim();

  if (!name || !rawUrl)
  {
    showAlert('Please enter both a tab name and URL.', 'warn');
    return;
  }

  if (!window.resolveExternalTabUrl(rawUrl))
  {
    showAlert('Please enter a valid http:// or https:// URL.', 'error');
    return;
  }

  const prefs = window.getClientTabPrefs();
  if (editId)
  {
    const target = prefs.customTabs.find(c => c && c.id === editId);
    if (target)
    {
      target.name = name;
      target.url = rawUrl;
    }
    window.saveClientTabPrefs(prefs);
    closeAddTabModal();
    renderExternalTabsList();
    showAlert(`Saved "${name}" tab.`);
  }
  else
  {
    const id = `u${Date.now().toString(36)}`;
    prefs.customTabs.push({
      id,
      name,
      url: rawUrl,
      enabled: true
    });
    window.saveClientTabPrefs(prefs);
    closeAddTabModal();
    renderExternalTabsList();
    showAlert(`Added "${name}" tab.`);
  }
}

function handleDeleteCustomTab()
{
  const idInput = document.getElementById('modal-tab-id-input');
  const editId = idInput ? idInput.value.trim() : '';
  if (!editId) return;

  const prefs = window.getClientTabPrefs();
  const target = prefs.customTabs.find(c => c && c.id === editId);
  const removedName = target ? target.name : 'Tab';
  prefs.customTabs = prefs.customTabs.filter(c => c && c.id !== editId);
  window.saveClientTabPrefs(prefs);

  closeAddTabModal();
  renderExternalTabsList();
  showAlert(`Deleted "${removedName}" tab.`);
}

function initDevicePrefsControls()
{
  if (typeof window.getDevicePrefs !== 'function') return;

  const chkQuickJump = document.getElementById('pref-quick-bible-jump');
  const chkWakeLock = document.getElementById('pref-wake-lock');
  const chkUndoClear = document.getElementById('pref-undo-clear');
  const btnResetDevice = document.getElementById('btn-reset-device-prefs');
  const wakeNote = document.getElementById('wake-lock-support-note');

  const syncCheckboxes = () =>
  {
    const prefs = window.getDevicePrefs();
    if (chkQuickJump) chkQuickJump.checked = Boolean(prefs.quickBibleJump);
    if (chkWakeLock) chkWakeLock.checked = Boolean(prefs.wakeLock);
    if (chkUndoClear) chkUndoClear.checked = Boolean(prefs.undoClear);
  };

  if (wakeNote)
  {
    const hasWakeLockApi = (typeof navigator !== 'undefined' && navigator.wakeLock && typeof navigator.wakeLock.request === 'function');
    const isSecure = (typeof window !== 'undefined' && window.isSecureContext);
    if (!hasWakeLockApi || !isSecure)
    {
      wakeNote.textContent = '(Requires HTTPS or localhost in this browser.)';
    }
    else
    {
      wakeNote.textContent = '(Supported on this browser.)';
    }
  }

  syncCheckboxes();

  if (chkQuickJump)
  {
    chkQuickJump.addEventListener('change', () =>
    {
      window.saveDevicePrefs({ quickBibleJump: chkQuickJump.checked });
      showAlert(chkQuickJump.checked ? 'Quick Bible Jump Bar enabled on this device.' : 'Quick Bible Jump Bar disabled on this device.');
    });
  }

  if (chkWakeLock)
  {
    chkWakeLock.addEventListener('change', () =>
    {
      window.saveDevicePrefs({ wakeLock: chkWakeLock.checked });
      showAlert(chkWakeLock.checked ? 'Keep Screen Awake enabled on this device.' : 'Keep Screen Awake disabled on this device.');
    });
  }

  if (chkUndoClear)
  {
    chkUndoClear.addEventListener('change', () =>
    {
      window.saveDevicePrefs({ undoClear: chkUndoClear.checked });
      showAlert(chkUndoClear.checked ? 'Undo Last Clear button enabled on this device.' : 'Undo Last Clear button disabled on this device.');
    });
  }

  if (btnResetDevice)
  {
    btnResetDevice.addEventListener('click', () =>
    {
      window.resetDevicePrefs();
      syncCheckboxes();
      showAlert('Device feature preferences reset to defaults (all off).');
    });
  }
}

function renderSecondaryBibleSelector()
{
  const selectEl = document.getElementById('secondary-bible-version-select');
  if (!selectEl) return;

  const selectedVal = (typeof currentSettings.secondaryBibleVersion === 'string')
    ? currentSettings.secondaryBibleVersion.trim()
    : '';

  selectEl.innerHTML = '<option value="">None (Disabled)</option>';
  bibleVersionsList.forEach((v) =>
  {
    const opt = document.createElement('option');
    opt.value = v.id;
    opt.textContent = v.available ? `${v.name} (${v.file || v.id + '.db'})` : `${v.name} (DB missing)`;
    if (v.id === selectedVal) opt.selected = true;
    selectEl.appendChild(opt);
  });

  if (!selectEl._vvDualBound)
  {
    selectEl._vvDualBound = true;
    selectEl.addEventListener('change', () =>
    {
      saveSecondaryBibleSetting(selectEl.value);
    });
  }
}

async function saveSecondaryBibleSetting(secondaryVersionId)
{
  const cleanVal = typeof secondaryVersionId === 'string' ? secondaryVersionId.trim() : '';
  try
  {
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ secondaryBibleVersion: cleanVal })
    });
    if (!res.ok)
    {
      const errJson = await res.json().catch(() => ({}));
      throw new Error(errJson.error || `HTTP ${res.status}`);
    }
    const resData = await res.json();
    if (resData && resData.config)
    {
      currentSettings = resData.config;
      if (typeof localStorage !== 'undefined')
      {
        localStorage.setItem('vv_config_settings', JSON.stringify(currentSettings));
      }
    }
    if (cleanVal)
    {
      const match = bibleVersionsList.find(v => v.id === cleanVal);
      showAlert(`Dual-language secondary Bible set to ${match ? match.name : cleanVal}.`);
    }
    else
    {
      showAlert('Dual-language secondary Bible disabled.');
    }
  }
  catch (err)
  {
    console.error('Failed to save secondary Bible setting:', err);
    showAlert('Error saving secondary Bible: ' + err.message, 'error');
  }
}

function renderFadeDurationInput()
{
  const inputEl = document.getElementById('fade-duration-ms-input');
  const crossInputEl = document.getElementById('crossfade-duration-ms-input');
  const saveBtn = document.getElementById('btn-save-fade-duration');
  if (!inputEl) return;

  const currentFadeVal = (currentSettings && currentSettings.fadeDurationMs !== undefined && Number.isFinite(Number(currentSettings.fadeDurationMs)))
    ? Math.max(0, Math.min(5000, Math.round(Number(currentSettings.fadeDurationMs))))
    : 250;
  inputEl.value = String(currentFadeVal);

  if (crossInputEl)
  {
    const currentCrossVal = (currentSettings && currentSettings.crossfadeDurationMs !== undefined && Number.isFinite(Number(currentSettings.crossfadeDurationMs)))
      ? Math.max(0, Math.min(5000, Math.round(Number(currentSettings.crossfadeDurationMs))))
      : currentFadeVal;
    crossInputEl.value = String(currentCrossVal);
  }

  const triggerSave = () => saveFadeDurationSetting(inputEl.value, crossInputEl ? crossInputEl.value : currentFadeVal);

  if (!inputEl._vvFadeBound)
  {
    inputEl._vvFadeBound = true;
    inputEl.addEventListener('keydown', (e) =>
    {
      if (e.key === 'Enter')
      {
        e.preventDefault();
        triggerSave();
      }
    });
  }

  if (crossInputEl && !crossInputEl._vvFadeBound)
  {
    crossInputEl._vvFadeBound = true;
    crossInputEl.addEventListener('keydown', (e) =>
    {
      if (e.key === 'Enter')
      {
        e.preventDefault();
        triggerSave();
      }
    });
  }

  if (saveBtn && !saveBtn._vvFadeBound)
  {
    saveBtn._vvFadeBound = true;
    saveBtn.addEventListener('click', triggerSave);
  }
}

async function saveFadeDurationSetting(rawFadeValue, rawCrossValue)
{
  const parsedFade = Number(rawFadeValue);
  const parsedCross = Number(rawCrossValue);
  if (!Number.isFinite(parsedFade) || parsedFade < 0 || parsedFade > 5000)
  {
    showAlert('Please enter a Nil ↔ Slide fade duration between 0 and 5000 ms.', 'error');
    return;
  }
  if (!Number.isFinite(parsedCross) || parsedCross < 0 || parsedCross > 5000)
  {
    showAlert('Please enter a Slide → Slide crossfade duration between 0 and 5000 ms.', 'error');
    return;
  }
  const cleanFadeMs = Math.round(parsedFade);
  const cleanCrossMs = Math.round(parsedCross);
  try
  {
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fadeDurationMs: cleanFadeMs, crossfadeDurationMs: cleanCrossMs })
    });
    if (!res.ok)
    {
      const errJson = await res.json().catch(() => ({}));
      throw new Error(errJson.error || `HTTP ${res.status}`);
    }
    const resData = await res.json();
    if (resData && resData.config)
    {
      currentSettings = resData.config;
      if (typeof localStorage !== 'undefined')
      {
        localStorage.setItem('vv_config_settings', JSON.stringify(currentSettings));
      }
    }
    const inputEl = document.getElementById('fade-duration-ms-input');
    const crossInputEl = document.getElementById('crossfade-duration-ms-input');
    if (inputEl) inputEl.value = String(cleanFadeMs);
    if (crossInputEl) crossInputEl.value = String(cleanCrossMs);
    showAlert(`Fade saved: ${cleanFadeMs} ms (nil ↔ slide), ${cleanCrossMs} ms (slide → slide).`);
  }
  catch (err)
  {
    console.error('Failed to save fade duration setting:', err);
    showAlert('Error saving fade duration: ' + err.message, 'error');
  }
}

function handleResetTabPrefs()
{
  window.resetClientTabPrefs();
  renderExternalTabsList();
  showAlert('External tab preferences reset to defaults.');
}

// ---------------------------------------------------------------------------
// 2. Server Font Settings (data/config.json)
// ---------------------------------------------------------------------------
async function fetchSettings()
{
  try
  {
    const res = await fetch('/api/settings');
    if (!res.ok) throw new Error(`HTTP ${res.status}: ${res.statusText}`);
    const data = await res.json();

    currentSettings = data.config || {
      fontMapping: {
        bible: {},
        songOverrides: {}
      },
      secondaryBibleVersion: '',
      presentationActions: []
    };

    if (!currentSettings.fontMapping) currentSettings.fontMapping = {};
    if (!currentSettings.fontMapping.bible) currentSettings.fontMapping.bible = {};
    if (!currentSettings.fontMapping.songOverrides) currentSettings.fontMapping.songOverrides = {};
    if (typeof currentSettings.secondaryBibleVersion !== 'string') currentSettings.secondaryBibleVersion = '';
    if (!Array.isArray(currentSettings.presentationActions))
    {
      currentSettings.presentationActions = Array.isArray(data.presentationActions) ? data.presentationActions : [];
    }

    bibleVersionsList = data.bibleVersions || [];
    detectedSongFontsList = data.detectedSongFonts || [];

    renderSecondaryBibleSelector();
    renderFadeDurationInput();
    renderBibleVersionsTable();
    renderSongOverridesList();
    renderDetectedFontsChips();
    renderPresentationActionsList();
  }
  catch (err)
  {
    console.error('Error fetching settings:', err);
    showAlert('Failed to load settings: ' + err.message, 'error');
  }
}

function renderBibleVersionsTable()
{
  const tbody = document.getElementById('bible-versions-tbody');
  if (!tbody) return;

  if (bibleVersionsList.length === 0)
  {
    tbody.innerHTML = '<tr><td colspan="4" class="table-loading-cell">No Bible versions detected</td></tr>';
    return;
  }

  tbody.innerHTML = '';

  bibleVersionsList.forEach((v) =>
  {
    const tr = document.createElement('tr');

    const assignedFont = (currentSettings.fontMapping.bible && currentSettings.fontMapping.bible[v.id])
      || v.configuredFont
      || v.defaultFont
      || 'Baloo Thambi 2';

    const sampleText = BIBLE_SAMPLE_TEXTS[v.id] || `${v.name} — Scripture Sample 1:1`;

    tr.innerHTML = `
      <td>
        <div class="version-name-cell">
          <span>${escapeHtml(v.name)}</span>
          ${!v.available ? '<span style="font-size: 10px; color: #f87171; background: rgba(239,68,68,0.2); padding: 1px 5px; border-radius: 3px;">DB missing</span>' : ''}
        </div>
      </td>
      <td>
        <span class="version-db-badge">${escapeHtml(v.file || v.id + '.db')}</span>
      </td>
      <td>
        <input
          type="text"
          class="font-select-input bible-font-input"
          list="fonts-datalist"
          data-version-id="${escapeHtml(v.id)}"
          value="${escapeHtml(assignedFont)}"
          placeholder="Font name (e.g. Baloo Thambi, Arial)"
        />
      </td>
      <td>
        <div class="preview-box bible-preview-box" id="preview-bible-${escapeHtml(v.id)}" style="font-family: '${escapeHtml(assignedFont)}', var(--font-display);">
          ${escapeHtml(sampleText)}
        </div>
      </td>
    `;

    const input = tr.querySelector('.bible-font-input');
    const previewBox = tr.querySelector('.bible-preview-box');
    if (input && previewBox)
    {
      const updatePreview = () =>
      {
        const chosen = input.value.trim() || 'sans-serif';
        previewBox.style.fontFamily = `"${chosen}", 'Baloo Thambi 2', 'Baloo Thambi', 'Mukta Malar', 'Noto Sans Tamil', var(--font-display)`;
      };
      input.addEventListener('input', updatePreview);
      input.addEventListener('change', updatePreview);
    }

    tbody.appendChild(tr);
  });

  injectFontsDatalist();
}

function renderSongOverridesList()
{
  const container = document.getElementById('song-overrides-container');
  if (!container) return;

  container.innerHTML = '';

  const overrides = currentSettings.fontMapping.songOverrides || {};
  const entries = Object.entries(overrides);

  if (entries.length === 0)
  {
    container.innerHTML = `
      <div class="settings-empty-box">
        No active song font overrides. Songs render using their database font.
        <div style="margin-top: 8px;">
          <button type="button" class="btn-secondary settings-compact-btn" id="btn-add-example-override">
            + Add Example (Baloo Thambi &rarr; Latha)
          </button>
        </div>
      </div>
    `;
    const btnExample = container.querySelector('#btn-add-example-override');
    if (btnExample)
    {
      btnExample.addEventListener('click', () => addSongOverrideRow('Baloo Thambi', 'Latha'));
    }
    return;
  }

  entries.forEach(([sourceFont, targetFont]) =>
  {
    addSongOverrideRow(sourceFont, targetFont, false);
  });
}

function addSongOverrideRow(sourceFont = '', targetFont = '', animate = true)
{
  const container = document.getElementById('song-overrides-container');
  if (!container) return;

  const placeholder = container.querySelector('.settings-empty-box');
  if (placeholder) placeholder.remove();

  const row = document.createElement('div');
  row.className = 'song-override-row';

  const defaultTarget = targetFont || 'Latha';

  row.innerHTML = `
    <div>
      <label class="field-label">Source Font (songs.db)</label>
      <input
        type="text"
        class="font-select-input override-source-input"
        list="detected-fonts-datalist"
        value="${escapeHtml(sourceFont)}"
        placeholder="e.g. Baloo Thambi, Bamini"
      />
    </div>
    <div class="override-arrow">&rarr;</div>
    <div>
      <label class="field-label">Display Font</label>
      <input
        type="text"
        class="font-select-input override-target-input"
        list="fonts-datalist"
        value="${escapeHtml(defaultTarget)}"
        placeholder="e.g. Latha, Arial"
      />
    </div>
    <div>
      <label class="field-label">Preview</label>
      <div class="preview-box override-preview-box" style="font-family: '${escapeHtml(defaultTarget)}', var(--font-display);">
        மகிமை மாட்சிமை நிறைந்தவரே • Praise the Lord
      </div>
    </div>
    <button type="button" class="btn-row-danger btn-delete-override" title="Remove override" aria-label="Remove override">
      <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round">
        <line x1="18" y1="6" x2="6" y2="18"></line>
        <line x1="6" y1="6" x2="18" y2="18"></line>
      </svg>
    </button>
  `;

  const targetInput = row.querySelector('.override-target-input');
  const previewBox = row.querySelector('.override-preview-box');
  const btnDelete = row.querySelector('.btn-delete-override');

  if (targetInput && previewBox)
  {
    const updatePreview = () =>
    {
      const chosen = targetInput.value.trim() || 'sans-serif';
      previewBox.style.fontFamily = `"${chosen}", 'Baloo Thambi 2', 'Baloo Thambi', 'Mukta Malar', 'Noto Sans Tamil', var(--font-display)`;
    };
    targetInput.addEventListener('input', updatePreview);
    targetInput.addEventListener('change', updatePreview);
  }

  if (btnDelete)
  {
    btnDelete.addEventListener('click', () =>
    {
      row.remove();
      if (container.querySelectorAll('.song-override-row').length === 0)
      {
        renderSongOverridesList();
      }
    });
  }

  container.appendChild(row);

  if (animate)
  {
    row.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    const srcInput = row.querySelector('.override-source-input');
    if (srcInput && !sourceFont) srcInput.focus();
  }
}

function renderDetectedFontsChips()
{
  const container = document.getElementById('detected-fonts-chips');
  if (!container) return;

  container.innerHTML = '';

  if (detectedSongFontsList.length === 0)
  {
    container.innerHTML = '<span class="muted-inline">No distinct font tags in songs database</span>';
    return;
  }

  detectedSongFontsList.forEach((fontName) =>
  {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'font-chip';
    chip.textContent = fontName;
    chip.title = `Click to create an override rule for "${fontName}"`;

    chip.addEventListener('click', () =>
    {
      addSongOverrideRow(fontName, 'Latha');
    });

    container.appendChild(chip);
  });

  injectDetectedFontsDatalist();
}

function injectFontsDatalist()
{
  let datalist = document.getElementById('fonts-datalist');
  if (!datalist)
  {
    datalist = document.createElement('datalist');
    datalist.id = 'fonts-datalist';
    document.body.appendChild(datalist);
  }

  const allFonts = Array.from(new Set([...STANDARD_FONTS, ...detectedSongFontsList]));
  datalist.innerHTML = allFonts.map(f => `<option value="${escapeHtml(f)}"></option>`).join('');
}

function injectDetectedFontsDatalist()
{
  let datalist = document.getElementById('detected-fonts-datalist');
  if (!datalist)
  {
    datalist = document.createElement('datalist');
    datalist.id = 'detected-fonts-datalist';
    document.body.appendChild(datalist);
  }

  const fonts = Array.from(new Set([...detectedSongFontsList, 'Baloo Thambi', 'Baloo Thambi 2', 'Bamini', 'Tamil Bible', 'Tamil-Ananthi', 'Mukta Malar', 'Arial']));
  datalist.innerHTML = fonts.map(f => `<option value="${escapeHtml(f)}"></option>`).join('');
}

async function saveSettings()
{
  const btnSaveTop = document.getElementById('btn-save-settings-top');
  const btnSaveBottom = document.getElementById('btn-save-settings');

  if (btnSaveTop) btnSaveTop.disabled = true;
  if (btnSaveBottom) btnSaveBottom.disabled = true;

  try
  {
    const bibleMappings = {};
    const bibleInputs = document.querySelectorAll('.bible-font-input');
    bibleInputs.forEach((input) =>
    {
      const versionId = input.getAttribute('data-version-id');
      const font = input.value.trim();
      if (versionId && font)
      {
        bibleMappings[versionId] = font;
      }
    });

    const songOverrides = {};
    const overrideRows = document.querySelectorAll('.song-override-row');
    overrideRows.forEach((row) =>
    {
      const src = row.querySelector('.override-source-input')?.value.trim();
      const target = row.querySelector('.override-target-input')?.value.trim();
      if (src && target)
      {
        songOverrides[src] = target;
      }
    });

    const secBibleSelect = document.getElementById('secondary-bible-version-select');
    const payload = {
      fontMapping: {
        bible: bibleMappings,
        songOverrides: songOverrides
      },
      secondaryBibleVersion: secBibleSelect ? secBibleSelect.value.trim() : (currentSettings.secondaryBibleVersion || '')
    };

    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });

    if (!res.ok)
    {
      const errJson = await res.json().catch(() => ({}));
      throw new Error(errJson.error || `HTTP ${res.status}`);
    }

    const resData = await res.json();
    currentSettings = resData.config || payload;

    if (typeof localStorage !== 'undefined')
    {
      localStorage.setItem('vv_config_settings', JSON.stringify(currentSettings));
    }

    showAlert('Font settings saved to data/config.json.');
  }
  catch (err)
  {
    console.error('Failed to save settings:', err);
    showAlert('Error saving font settings: ' + err.message, 'error');
  }
  finally
  {
    if (btnSaveTop) btnSaveTop.disabled = false;
    if (btnSaveBottom) btnSaveBottom.disabled = false;
  }
}

async function resetSettingsToDefaults()
{
  const defaultBibleFonts = {};
  bibleVersionsList.forEach((v) =>
  {
    defaultBibleFonts[v.id] = v.defaultFont || 'Baloo Thambi 2';
  });

  currentSettings.fontMapping = {
    bible: defaultBibleFonts,
    songOverrides: {}
  };

  renderBibleVersionsTable();
  renderSongOverridesList();

  await saveSettings();
}

// ---------------------------------------------------------------------------
// 3. Presentation Actions (data/config.json) & Read-Only OBS Status
// ---------------------------------------------------------------------------
async function fetchObsStatus()
{
  try
  {
    const res = await fetch('/api/obs/status', { cache: 'no-store' });
    if (res.ok)
    {
      obsStatusState = await res.json();
    }
  }
  catch (err)
  {
    obsStatusState = {
      enabled: false,
      connected: false,
      connecting: false,
      lastError: err.message || 'Status check failed'
    };
  }
  renderObsStatus();
}

function renderObsStatus()
{
  const pill = document.getElementById('obs-status-pill');
  const textEl = document.getElementById('obs-status-text');
  const btnReconnect = document.getElementById('btn-obs-reconnect');
  if (!pill || !textEl) return;

  pill.classList.remove('is-connected', 'is-connecting', 'is-disconnected', 'is-disabled');

  if (!obsStatusState.enabled)
  {
    pill.classList.add('is-disabled');
    textEl.textContent = 'OBS: Disabled in config.js';
    pill.title = 'Set obs.enabled = true in config.js to connect to OBS WebSocket';
    if (btnReconnect) btnReconnect.disabled = true;
  }
  else if (obsStatusState.connected)
  {
    pill.classList.add('is-connected');
    textEl.textContent = obsStatusState.obsVersion
      ? `OBS: Connected (v${obsStatusState.obsVersion})`
      : 'OBS: Connected';
    pill.title = 'Connected to OBS WebSocket v5';
    if (btnReconnect) btnReconnect.disabled = false;
  }
  else if (obsStatusState.connecting)
  {
    pill.classList.add('is-connecting');
    textEl.textContent = 'OBS: Connecting...';
    pill.title = 'Connecting to OBS WebSocket...';
    if (btnReconnect) btnReconnect.disabled = true;
  }
  else
  {
    pill.classList.add('is-disconnected');
    textEl.textContent = 'OBS: Disconnected';
    pill.title = obsStatusState.lastError || 'OBS WebSocket is not reachable';
    if (btnReconnect) btnReconnect.disabled = false;
  }
}

async function handleObsReconnect()
{
  const btn = document.getElementById('btn-obs-reconnect');
  if (btn) btn.disabled = true;

  try
  {
    const res = await fetch('/api/obs/reconnect', { method: 'POST' });
    if (res.ok)
    {
      obsStatusState = await res.json();
      renderObsStatus();
      if (obsStatusState.connected)
      {
        showAlert('Connected to OBS WebSocket.');
      }
      else if (!obsStatusState.enabled)
      {
        showAlert('OBS integration is disabled in config.js.', 'warn');
      }
      else
      {
        showAlert(obsStatusState.lastError || 'Could not reach OBS WebSocket.', 'warn');
      }
    }
  }
  catch (err)
  {
    showAlert('OBS reconnect failed: ' + err.message, 'error');
  }
  finally
  {
    if (btn) btn.disabled = !obsStatusState.enabled;
  }
}

function formatContentFilterLabel(filter)
{
  if (filter === 'song') return 'Songs Only';
  if (filter === 'bible') return 'Bible Only';
  return 'All';
}

function getActionDisplayMeta(action)
{
  const type = action.type || 'obs_source_visibility';
  const chips = [formatContentFilterLabel(action.contentFilter)];
  let typeLabel = 'OBS Source';
  let targetText = '';
  let openEnabled = false;
  let closeEnabled = false;
  let slideChangeEnabled = false;

  if (type === 'obs_source_visibility')
  {
    typeLabel = 'OBS Source';
    targetText = `${action.sceneName || ''} › ${action.sourceName || ''}`;
    const openLabel = action.onOpen === 'show' ? 'Show' : (action.onOpen === 'hide' ? 'Hide' : 'None');
    const closeLabel = action.onClose === 'show' ? 'Show' : (action.onClose === 'hide' ? 'Hide' : 'None');
    const slideLabel = action.onSlideChange === 'show' ? 'Show' : (action.onSlideChange === 'hide' ? 'Hide' : 'None');
    chips.push(`Open: ${openLabel}`);
    chips.push(`Close: ${closeLabel}`);
    if (slideLabel !== 'None') chips.push(`Slide: ${slideLabel}`);
    openEnabled = Boolean(action.onOpen && action.onOpen !== 'none');
    closeEnabled = Boolean(action.onClose && action.onClose !== 'none');
    slideChangeEnabled = Boolean(action.onSlideChange && action.onSlideChange !== 'none');
  }
  else if (type === 'obs_scene_switch')
  {
    typeLabel = 'OBS Scene';
    const parts = [];
    if (action.openMode === 'switch' && action.openScene)
    {
      parts.push(`Open -> ${action.openScene}`);
      openEnabled = true;
    }
    else if (action.openMode === 'restore')
    {
      parts.push('Open -> Restore');
      openEnabled = true;
    }
    if (action.closeMode === 'switch' && action.closeScene)
    {
      parts.push(`Close -> ${action.closeScene}`);
      closeEnabled = true;
    }
    else if (action.closeMode === 'restore')
    {
      parts.push('Close -> Restore');
      closeEnabled = true;
    }
    if (action.slideChangeMode === 'switch' && action.slideChangeScene)
    {
      parts.push(`Slide -> ${action.slideChangeScene}`);
      slideChangeEnabled = true;
    }
    else if (action.slideChangeMode === 'restore')
    {
      parts.push('Slide -> Restore');
      slideChangeEnabled = true;
    }
    targetText = parts.join('  |  ') || 'OBS Scene Switch';
    if (action.openOnlyIfScene) chips.push(`Open if: ${action.openOnlyIfScene}`);
    if (action.closeOnlyIfScene) chips.push(`Close if: ${action.closeOnlyIfScene}`);
    if (action.slideChangeOnlyIfScene) chips.push(`Slide if: ${action.slideChangeOnlyIfScene}`);
  }
  else if (type === 'obs_source_filter')
  {
    typeLabel = 'OBS Filter';
    targetText = `${action.sourceName || ''} › ${action.filterName || ''}`;
    const openLabel = action.onOpen === 'enable' ? 'Enable' : (action.onOpen === 'disable' ? 'Disable' : 'None');
    const closeLabel = action.onClose === 'enable' ? 'Enable' : (action.onClose === 'disable' ? 'Disable' : 'None');
    const slideLabel = action.onSlideChange === 'enable' ? 'Enable' : (action.onSlideChange === 'disable' ? 'Disable' : 'None');
    chips.push(`Open: ${openLabel}`);
    chips.push(`Close: ${closeLabel}`);
    if (slideLabel !== 'None') chips.push(`Slide: ${slideLabel}`);
    openEnabled = Boolean(action.onOpen && action.onOpen !== 'none');
    closeEnabled = Boolean(action.onClose && action.onClose !== 'none');
    slideChangeEnabled = Boolean(action.onSlideChange && action.onSlideChange !== 'none');
  }
  else if (type === 'obs_audio_mute')
  {
    typeLabel = 'OBS Audio';
    targetText = action.inputName || '';
    const openLabel = action.onOpen === 'mute' ? 'Mute' : (action.onOpen === 'unmute' ? 'Unmute' : 'None');
    const closeLabel = action.onClose === 'mute' ? 'Mute' : (action.onClose === 'unmute' ? 'Unmute' : 'None');
    const slideLabel = action.onSlideChange === 'mute' ? 'Mute' : (action.onSlideChange === 'unmute' ? 'Unmute' : 'None');
    chips.push(`Open: ${openLabel}`);
    chips.push(`Close: ${closeLabel}`);
    if (slideLabel !== 'None') chips.push(`Slide: ${slideLabel}`);
    openEnabled = Boolean(action.onOpen && action.onOpen !== 'none');
    closeEnabled = Boolean(action.onClose && action.onClose !== 'none');
    slideChangeEnabled = Boolean(action.onSlideChange && action.onSlideChange !== 'none');
  }
  else if (type === 'http_webhook')
  {
    typeLabel = `HTTP ${action.method || 'POST'}`;
    targetText = action.openUrl || action.closeUrl || action.slideChangeUrl || '';
    if (action.openUrl)
    {
      chips.push('Open URL');
      openEnabled = true;
    }
    if (action.closeUrl)
    {
      chips.push('Close URL');
      closeEnabled = true;
    }
    if (action.slideChangeUrl)
    {
      chips.push('Slide URL');
      slideChangeEnabled = true;
    }
  }

  return { typeLabel, targetText, chips, openEnabled, closeEnabled, slideChangeEnabled };
}

function renderPresentationActionsList()
{
  const container = document.getElementById('presentation-actions-list');
  if (!container) return;

  const actions = Array.isArray(currentSettings.presentationActions)
    ? currentSettings.presentationActions
    : [];

  container.innerHTML = '';

  if (actions.length === 0)
  {
    const empty = document.createElement('div');
    empty.className = 'settings-empty-box';
    empty.textContent = 'No presentation actions configured yet. Add an action to control OBS sources, scenes, filters, audio, or HTTP webhooks on presentation open and close.';
    container.appendChild(empty);
  }
  else
  {
    actions.forEach((action) =>
    {
      const row = document.createElement('div');
      row.className = 'action-item-row' + (action.enabled === false ? ' is-disabled' : '');

      const meta = getActionDisplayMeta(action);
      const chipsHtml = meta.chips
        .map(c => `<span class="action-rule-chip">${escapeHtml(c)}</span>`)
        .join('');

      row.innerHTML = `
        <div class="action-item-info">
          <div class="action-item-header">
            <span class="action-item-name">${escapeHtml(action.name || meta.targetText || 'Action')}</span>
            <span class="action-type-tag">${escapeHtml(meta.typeLabel)}</span>
          </div>
          <div class="action-item-meta">
            ${meta.targetText ? `<span class="action-target-text">${escapeHtml(meta.targetText)}</span>` : ''}
            ${chipsHtml}
          </div>
        </div>
        <div class="action-item-controls">
          <button type="button" class="btn-action-test btn-test-open" ${meta.openEnabled ? '' : 'disabled'} title="Test Open action now">Test Open</button>
          <button type="button" class="btn-action-test btn-test-close" ${meta.closeEnabled ? '' : 'disabled'} title="Test Close action now">Test Close</button>
          ${meta.slideChangeEnabled ? '<button type="button" class="btn-action-test btn-test-slide" title="Test Slide Changed action now">Test Slide</button>' : ''}
          <label class="toggle-switch" aria-label="Toggle ${escapeHtml(action.name || 'action')}">
            <input type="checkbox" class="action-item-toggle" ${action.enabled !== false ? 'checked' : ''}>
            <span class="toggle-slider"></span>
          </label>
          <button type="button" class="btn-row-edit btn-edit-action" title="Edit action" aria-label="Edit action">
            <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round">
              <path d="M11 4H4a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"></path>
              <path d="M18.5 2.5a2.121 2.121 0 0 1 3 3L12 15l-4 1 1-4 9.5-9.5z"></path>
            </svg>
          </button>
        </div>
      `;

      const toggle = row.querySelector('.action-item-toggle');
      const editBtn = row.querySelector('.btn-edit-action');
      const testOpenBtn = row.querySelector('.btn-test-open');
      const testCloseBtn = row.querySelector('.btn-test-close');
      const testSlideBtn = row.querySelector('.btn-test-slide');

      toggle.addEventListener('change', async () =>
      {
        const nextActions = (currentSettings.presentationActions || []).map((item) =>
        {
          if (item.id === action.id)
          {
            return { ...item, enabled: toggle.checked };
          }
          return item;
        });
        await savePresentationActions(nextActions, `${toggle.checked ? 'Enabled' : 'Disabled'} "${action.name || 'action'}".`);
      });

      editBtn.addEventListener('click', () => openEditActionModal(action));
      if (meta.openEnabled)
      {
        testOpenBtn.addEventListener('click', () => runActionTest(action, 'open', testOpenBtn));
      }
      if (meta.closeEnabled)
      {
        testCloseBtn.addEventListener('click', () => runActionTest(action, 'close', testCloseBtn));
      }
      if (testSlideBtn)
      {
        testSlideBtn.addEventListener('click', () => runActionTest(action, 'slide_change', testSlideBtn));
      }

      container.appendChild(row);
    });
  }

  // Last row: Add Action button (same pattern as External Tab)
  const addRowBtn = document.createElement('button');
  addRowBtn.type = 'button';
  addRowBtn.className = 'external-tab-add-row';
  addRowBtn.id = 'btn-open-add-action-modal';
  addRowBtn.innerHTML = `
    <svg viewBox="0 0 24 24" width="15" height="15" stroke="currentColor" stroke-width="2.2" fill="none" stroke-linecap="round" stroke-linejoin="round">
      <line x1="12" y1="5" x2="12" y2="19"></line>
      <line x1="5" y1="12" x2="19" y2="12"></line>
    </svg>
    <span>Add Action</span>
  `;
  addRowBtn.addEventListener('click', openAddActionModal);
  container.appendChild(addRowBtn);
}

async function savePresentationActions(nextActions, successMessage)
{
  try
  {
    const res = await fetch('/api/settings', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        presentationActions: nextActions
      })
    });

    if (!res.ok)
    {
      const errJson = await res.json().catch(() => ({}));
      throw new Error(errJson.error || `HTTP ${res.status}`);
    }

    const resData = await res.json();
    if (resData.config)
    {
      currentSettings = resData.config;
    }
    else
    {
      currentSettings.presentationActions = nextActions;
    }

    renderPresentationActionsList();
    if (successMessage)
    {
      showAlert(successMessage);
    }
    return true;
  }
  catch (err)
  {
    console.error('Failed to save presentation actions:', err);
    showAlert('Error saving presentation actions: ' + err.message, 'error');
    renderPresentationActionsList();
    return false;
  }
}

async function runActionTest(action, trigger, btnEl)
{
  if (btnEl) btnEl.disabled = true;
  try
  {
    const res = await fetch('/api/actions/test', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({ action, trigger })
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || !data.success)
    {
      throw new Error(data.error || `HTTP ${res.status}`);
    }
    if (data.skipped)
    {
      showAlert(data.reason || 'Action skipped.', 'warn');
    }
    else
    {
      showAlert(data.message || `Tested ${trigger} action.`);
    }
    fetchObsStatus();
  }
  catch (err)
  {
    showAlert('Test failed: ' + err.message, 'error');
    fetchObsStatus();
  }
  finally
  {
    if (btnEl) btnEl.disabled = false;
  }
}

// ---------------------------------------------------------------------------
// 3b. Add / Edit Presentation Action Popup Modal
// ---------------------------------------------------------------------------
function initActionModal()
{
  const modal = document.getElementById('action-modal');
  const form = document.getElementById('action-modal-form');
  const btnClose = document.getElementById('btn-close-action-modal');
  const btnCancel = document.getElementById('btn-cancel-action-modal');
  const btnDelete = document.getElementById('btn-delete-action-modal');
  const btnRefreshObs = document.getElementById('btn-refresh-obs-pickers');
  const typeInput = document.getElementById('modal-action-type-input');
  const sceneInput = document.getElementById('modal-action-scene-input');
  const filterSourceInput = document.getElementById('modal-filter-source-input');
  const sceneOpenMode = document.getElementById('modal-scene-open-mode');
  const sceneCloseMode = document.getElementById('modal-scene-close-mode');
  const sceneSlideMode = document.getElementById('modal-scene-slidechange-mode');
  const webhookMethod = document.getElementById('modal-webhook-method-input');

  if (btnClose) btnClose.addEventListener('click', closeActionModal);
  if (btnCancel) btnCancel.addEventListener('click', closeActionModal);
  if (btnDelete) btnDelete.addEventListener('click', handleDeleteAction);
  if (btnRefreshObs) btnRefreshObs.addEventListener('click', () => loadObsPickers(true));

  if (typeInput)
  {
    typeInput.addEventListener('change', () =>
    {
      updateActionModalTypeVisibility();
      if (typeInput.value !== 'http_webhook')
      {
        loadObsPickers(false);
      }
    });
  }

  if (sceneOpenMode) sceneOpenMode.addEventListener('change', updateSceneSwitchSubfields);
  if (sceneCloseMode) sceneCloseMode.addEventListener('change', updateSceneSwitchSubfields);
  if (sceneSlideMode) sceneSlideMode.addEventListener('change', updateSceneSwitchSubfields);
  if (webhookMethod) webhookMethod.addEventListener('change', updateWebhookSubfields);

  if (sceneInput)
  {
    sceneInput.addEventListener('change', () =>
    {
      loadObsSourcesForScene(sceneInput.value.trim());
    });
    sceneInput.addEventListener('blur', () =>
    {
      const scene = sceneInput.value.trim();
      if (scene) loadObsSourcesForScene(scene);
    });
  }

  if (filterSourceInput)
  {
    filterSourceInput.addEventListener('change', () =>
    {
      loadObsFiltersForSource(filterSourceInput.value.trim());
    });
    filterSourceInput.addEventListener('blur', () =>
    {
      const src = filterSourceInput.value.trim();
      if (src) loadObsFiltersForSource(src);
    });
  }

  if (modal)
  {
    modal.addEventListener('click', (e) =>
    {
      if (e.target === modal) closeActionModal();
    });
  }

  document.addEventListener('keydown', (e) =>
  {
    if (e.key === 'Escape' && modal && modal.style.display !== 'none')
    {
      closeActionModal();
    }
  });

  if (form)
  {
    form.addEventListener('submit', handleActionFormSubmit);
  }
}

function updateActionModalTypeVisibility()
{
  const typeInput = document.getElementById('modal-action-type-input');
  const activeType = typeInput ? typeInput.value : 'obs_source_visibility';
  const btnRefreshObs = document.getElementById('btn-refresh-obs-pickers');
  const hintEl = document.getElementById('modal-action-obs-hint');

  const groups = document.querySelectorAll('.action-type-fields');
  groups.forEach((group) =>
  {
    const groupType = group.getAttribute('data-action-fields');
    group.style.display = (groupType === activeType) ? 'flex' : 'none';
  });

  const isObsType = activeType !== 'http_webhook';
  if (btnRefreshObs) btnRefreshObs.style.display = isObsType ? 'inline' : 'none';
  if (hintEl && !isObsType) hintEl.textContent = '';

  updateSceneSwitchSubfields();
  updateWebhookSubfields();
}

function updateSceneSwitchSubfields()
{
  const openMode = document.getElementById('modal-scene-open-mode')?.value || 'none';
  const closeMode = document.getElementById('modal-scene-close-mode')?.value || 'none';
  const slideMode = document.getElementById('modal-scene-slidechange-mode')?.value || 'none';
  const wrapOpenTarget = document.getElementById('wrap-scene-open-target');
  const wrapOpenOnlyIf = document.getElementById('wrap-scene-open-onlyif');
  const wrapCloseTarget = document.getElementById('wrap-scene-close-target');
  const wrapCloseOnlyIf = document.getElementById('wrap-scene-close-onlyif');
  const wrapSlideTarget = document.getElementById('wrap-scene-slidechange-target');
  const wrapSlideOnlyIf = document.getElementById('wrap-scene-slidechange-onlyif');

  if (wrapOpenTarget) wrapOpenTarget.style.display = (openMode === 'switch') ? 'flex' : 'none';
  if (wrapOpenOnlyIf) wrapOpenOnlyIf.style.display = (openMode === 'none') ? 'none' : 'flex';
  if (wrapCloseTarget) wrapCloseTarget.style.display = (closeMode === 'switch') ? 'flex' : 'none';
  if (wrapCloseOnlyIf) wrapCloseOnlyIf.style.display = (closeMode === 'none') ? 'none' : 'flex';
  if (wrapSlideTarget) wrapSlideTarget.style.display = (slideMode === 'switch') ? 'flex' : 'none';
  if (wrapSlideOnlyIf) wrapSlideOnlyIf.style.display = (slideMode === 'none') ? 'none' : 'flex';
}

function updateWebhookSubfields()
{
  const method = document.getElementById('modal-webhook-method-input')?.value || 'POST';
  const showBody = method !== 'GET';
  const wrapOpenBody = document.getElementById('wrap-webhook-open-body');
  const wrapCloseBody = document.getElementById('wrap-webhook-close-body');
  const wrapSlideBody = document.getElementById('wrap-webhook-slidechange-body');

  if (wrapOpenBody) wrapOpenBody.style.display = showBody ? 'flex' : 'none';
  if (wrapCloseBody) wrapCloseBody.style.display = showBody ? 'flex' : 'none';
  if (wrapSlideBody) wrapSlideBody.style.display = showBody ? 'flex' : 'none';
}

async function loadObsPickers(showFeedback = false)
{
  const typeInput = document.getElementById('modal-action-type-input');
  const activeType = typeInput ? typeInput.value : 'obs_source_visibility';
  if (activeType === 'http_webhook') return;

  const scenesDatalist = document.getElementById('obs-scenes-datalist');
  const inputsDatalist = document.getElementById('obs-inputs-datalist');
  const filterTargetsDatalist = document.getElementById('obs-filter-targets-datalist');
  const hintEl = document.getElementById('modal-action-obs-hint');
  const sceneInput = document.getElementById('modal-action-scene-input');
  const filterSourceInput = document.getElementById('modal-filter-source-input');

  if (hintEl) hintEl.textContent = 'Checking OBS...';

  try
  {
    const [scenesRes, inputsRes] = await Promise.all([
      fetch('/api/obs/scenes', { cache: 'no-store' }),
      fetch('/api/obs/inputs', { cache: 'no-store' })
    ]);

    const scenesData = await scenesRes.json().catch(() => ({}));
    if (!scenesRes.ok)
    {
      throw new Error(scenesData.error || 'OBS not connected');
    }

    const inputsData = inputsRes.ok ? await inputsRes.json().catch(() => ({})) : {};
    obsScenesCache = Array.isArray(scenesData.scenes) ? scenesData.scenes : [];
    obsInputsCache = Array.isArray(inputsData.inputs) ? inputsData.inputs : [];

    if (scenesDatalist)
    {
      scenesDatalist.innerHTML = obsScenesCache
        .map(name => `<option value="${escapeHtml(name)}"></option>`)
        .join('');
    }

    if (inputsDatalist)
    {
      inputsDatalist.innerHTML = obsInputsCache
        .map(item => `<option value="${escapeHtml(item.inputName)}"></option>`)
        .join('');
    }

    if (filterTargetsDatalist)
    {
      const combined = Array.from(new Set([
        ...obsInputsCache.map(i => i.inputName),
        ...obsScenesCache
      ]));
      filterTargetsDatalist.innerHTML = combined
        .map(name => `<option value="${escapeHtml(name)}"></option>`)
        .join('');
    }

    if (hintEl)
    {
      hintEl.textContent = `Loaded ${obsScenesCache.length} scene(s) and ${obsInputsCache.length} input(s) from OBS.`;
    }

    if (activeType === 'obs_source_visibility' && sceneInput && sceneInput.value.trim())
    {
      await loadObsSourcesForScene(sceneInput.value.trim());
    }
    else if (activeType === 'obs_source_filter' && filterSourceInput && filterSourceInput.value.trim())
    {
      await loadObsFiltersForSource(filterSourceInput.value.trim());
    }

    if (showFeedback)
    {
      fetchObsStatus();
    }
  }
  catch (err)
  {
    if (hintEl)
    {
      hintEl.textContent = 'OBS offline — you can still type exact OBS names manually.';
    }
    if (showFeedback)
    {
      fetchObsStatus();
    }
  }
}

async function loadObsSourcesForScene(sceneName)
{
  const sourcesDatalist = document.getElementById('obs-sources-datalist');
  const hintEl = document.getElementById('modal-action-obs-hint');
  if (!sourcesDatalist) return;

  if (!sceneName)
  {
    sourcesDatalist.innerHTML = '';
    return;
  }

  const seq = ++obsSourcesRequestSeq;
  try
  {
    const res = await fetch(`/api/obs/sources?scene=${encodeURIComponent(sceneName)}`, { cache: 'no-store' });
    if (seq !== obsSourcesRequestSeq) return;

    const data = await res.json().catch(() => ({}));
    if (!res.ok)
    {
      sourcesDatalist.innerHTML = '';
      return;
    }

    const items = Array.isArray(data.items) ? data.items : [];
    sourcesDatalist.innerHTML = items.map((item) =>
    {
      const label = item.groupName ? `${item.sourceName} (in ${item.groupName})` : item.sourceName;
      return `<option value="${escapeHtml(item.sourceName)}" label="${escapeHtml(label)}"></option>`;
    }).join('');

    if (hintEl)
    {
      hintEl.textContent = items.length > 0
        ? `Loaded ${items.length} source(s) in "${sceneName}".`
        : `No sources found in "${sceneName}".`;
    }
  }
  catch (err)
  {
    if (seq !== obsSourcesRequestSeq) return;
    sourcesDatalist.innerHTML = '';
  }
}

async function loadObsFiltersForSource(sourceName)
{
  const filtersDatalist = document.getElementById('obs-filters-datalist');
  const hintEl = document.getElementById('modal-action-obs-hint');
  if (!filtersDatalist) return;

  if (!sourceName)
  {
    filtersDatalist.innerHTML = '';
    return;
  }

  const seq = ++obsFiltersRequestSeq;
  try
  {
    const res = await fetch(`/api/obs/filters?source=${encodeURIComponent(sourceName)}`, { cache: 'no-store' });
    if (seq !== obsFiltersRequestSeq) return;

    const data = await res.json().catch(() => ({}));
    if (!res.ok)
    {
      filtersDatalist.innerHTML = '';
      return;
    }

    const filters = Array.isArray(data.filters) ? data.filters : [];
    filtersDatalist.innerHTML = filters
      .map(f => `<option value="${escapeHtml(f.filterName)}"></option>`)
      .join('');

    if (hintEl)
    {
      hintEl.textContent = filters.length > 0
        ? `Loaded ${filters.length} filter(s) on "${sourceName}".`
        : `No filters found on "${sourceName}".`;
    }
  }
  catch (err)
  {
    if (seq !== obsFiltersRequestSeq) return;
    filtersDatalist.innerHTML = '';
  }
}

function resetActionModalFields()
{
  const setVal = (id, val) =>
  {
    const el = document.getElementById(id);
    if (el) el.value = val;
  };

  setVal('modal-action-id-input', '');
  setVal('modal-action-type-input', 'obs_source_visibility');
  setVal('modal-action-name-input', '');

  // Type 1: OBS Source Visibility
  setVal('modal-action-scene-input', '');
  setVal('modal-action-source-input', '');
  setVal('modal-action-open-input', 'show');
  setVal('modal-action-close-input', 'hide');
  setVal('modal-action-slidechange-input', 'none');

  // Type 2: OBS Scene Switch
  setVal('modal-scene-open-mode', 'restore');
  setVal('modal-scene-open-target', '');
  setVal('modal-scene-open-onlyif', '');
  setVal('modal-scene-close-mode', 'switch');
  setVal('modal-scene-close-target', '');
  setVal('modal-scene-close-onlyif', '');
  setVal('modal-scene-slidechange-mode', 'none');
  setVal('modal-scene-slidechange-target', '');
  setVal('modal-scene-slidechange-onlyif', '');

  // Type 3: OBS Source Filter
  setVal('modal-filter-source-input', '');
  setVal('modal-filter-name-input', '');
  setVal('modal-filter-open-input', 'enable');
  setVal('modal-filter-close-input', 'disable');
  setVal('modal-filter-slidechange-input', 'none');

  // Type 4: OBS Audio Mute
  setVal('modal-audio-input-name', '');
  setVal('modal-audio-open-input', 'mute');
  setVal('modal-audio-close-input', 'unmute');
  setVal('modal-audio-slidechange-input', 'none');

  // Type 5: HTTP Webhook
  setVal('modal-webhook-method-input', 'POST');
  setVal('modal-webhook-open-url', '');
  setVal('modal-webhook-open-body', '');
  setVal('modal-webhook-close-url', '');
  setVal('modal-webhook-close-body', '');
  setVal('modal-webhook-slidechange-url', '');
  setVal('modal-webhook-slidechange-body', '');

  // Shared
  setVal('modal-action-filter-input', 'all');

  const sourcesDatalist = document.getElementById('obs-sources-datalist');
  const filtersDatalist = document.getElementById('obs-filters-datalist');
  if (sourcesDatalist) sourcesDatalist.innerHTML = '';
  if (filtersDatalist) filtersDatalist.innerHTML = '';
}

function openAddActionModal()
{
  const modal = document.getElementById('action-modal');
  const titleEl = document.getElementById('action-modal-title');
  const deleteBtn = document.getElementById('btn-delete-action-modal');
  const submitBtn = document.getElementById('btn-submit-action-modal');
  if (!modal) return;

  resetActionModalFields();
  if (titleEl) titleEl.textContent = 'Add Action';
  if (deleteBtn) deleteBtn.style.display = 'none';
  if (submitBtn) submitBtn.textContent = 'Add Action';

  updateActionModalTypeVisibility();

  modal.style.display = 'flex';
  if (window.DialogBackManager)
  {
    window.DialogBackManager.push('settings-action-modal', closeActionModal);
  }
  loadObsPickers(false);
}

function openEditActionModal(action)
{
  const modal = document.getElementById('action-modal');
  const titleEl = document.getElementById('action-modal-title');
  const deleteBtn = document.getElementById('btn-delete-action-modal');
  const submitBtn = document.getElementById('btn-submit-action-modal');
  if (!modal || !action) return;

  const setVal = (id, val) =>
  {
    const el = document.getElementById(id);
    if (el) el.value = val;
  };

  resetActionModalFields();
  const type = action.type || 'obs_source_visibility';

  setVal('modal-action-id-input', action.id || '');
  setVal('modal-action-type-input', type);
  setVal('modal-action-name-input', action.name || '');
  setVal('modal-action-filter-input', action.contentFilter || 'all');

  if (type === 'obs_source_visibility')
  {
    setVal('modal-action-scene-input', action.sceneName || '');
    setVal('modal-action-source-input', action.sourceName || '');
    setVal('modal-action-open-input', action.onOpen || 'show');
    setVal('modal-action-close-input', action.onClose || 'hide');
    setVal('modal-action-slidechange-input', action.onSlideChange || 'none');
  }
  else if (type === 'obs_scene_switch')
  {
    setVal('modal-scene-open-mode', action.openMode || 'none');
    setVal('modal-scene-open-target', action.openScene || '');
    setVal('modal-scene-open-onlyif', action.openOnlyIfScene || '');
    setVal('modal-scene-close-mode', action.closeMode || 'none');
    setVal('modal-scene-close-target', action.closeScene || '');
    setVal('modal-scene-close-onlyif', action.closeOnlyIfScene || '');
    setVal('modal-scene-slidechange-mode', action.slideChangeMode || 'none');
    setVal('modal-scene-slidechange-target', action.slideChangeScene || '');
    setVal('modal-scene-slidechange-onlyif', action.slideChangeOnlyIfScene || '');
  }
  else if (type === 'obs_source_filter')
  {
    setVal('modal-filter-source-input', action.sourceName || '');
    setVal('modal-filter-name-input', action.filterName || '');
    setVal('modal-filter-open-input', action.onOpen || 'enable');
    setVal('modal-filter-close-input', action.onClose || 'disable');
    setVal('modal-filter-slidechange-input', action.onSlideChange || 'none');
  }
  else if (type === 'obs_audio_mute')
  {
    setVal('modal-audio-input-name', action.inputName || '');
    setVal('modal-audio-open-input', action.onOpen || 'mute');
    setVal('modal-audio-close-input', action.onClose || 'unmute');
    setVal('modal-audio-slidechange-input', action.onSlideChange || 'none');
  }
  else if (type === 'http_webhook')
  {
    setVal('modal-webhook-method-input', action.method || 'POST');
    setVal('modal-webhook-open-url', action.openUrl || '');
    setVal('modal-webhook-open-body', action.openBody || '');
    setVal('modal-webhook-close-url', action.closeUrl || '');
    setVal('modal-webhook-close-body', action.closeBody || '');
    setVal('modal-webhook-slidechange-url', action.slideChangeUrl || '');
    setVal('modal-webhook-slidechange-body', action.slideChangeBody || '');
  }

  if (titleEl) titleEl.textContent = 'Edit Action';
  if (deleteBtn) deleteBtn.style.display = 'inline-flex';
  if (submitBtn) submitBtn.textContent = 'Save';

  updateActionModalTypeVisibility();

  modal.style.display = 'flex';
  if (window.DialogBackManager)
  {
    window.DialogBackManager.push('settings-action-modal', closeActionModal);
  }
  loadObsPickers(false);
}

function closeActionModal()
{
  const modal = document.getElementById('action-modal');
  if (modal) modal.style.display = 'none';
  if (window.DialogBackManager)
  {
    window.DialogBackManager.pop('settings-action-modal');
  }
}

function buildActionFromModalForm()
{
  const getVal = (id) =>
  {
    const el = document.getElementById(id);
    return el ? el.value : '';
  };

  const type = getVal('modal-action-type-input') || 'obs_source_visibility';
  const rawName = getVal('modal-action-name-input').trim();
  const contentFilter = getVal('modal-action-filter-input') || 'all';

  const base = {
    type,
    contentFilter
  };

  if (type === 'obs_source_visibility')
  {
    const sceneName = getVal('modal-action-scene-input').trim();
    const sourceName = getVal('modal-action-source-input').trim();
    const onOpen = getVal('modal-action-open-input') || 'show';
    const onClose = getVal('modal-action-close-input') || 'hide';
    const onSlideChange = getVal('modal-action-slidechange-input') || 'none';
    if (!sceneName || !sourceName)
    {
      return { error: 'Please enter both an OBS scene name and source name.' };
    }
    return {
      action: {
        ...base,
        name: rawName || `${sceneName} / ${sourceName}`,
        sceneName,
        sourceName,
        onOpen,
        onClose,
        onSlideChange
      }
    };
  }

  if (type === 'obs_scene_switch')
  {
    const openMode = getVal('modal-scene-open-mode') || 'none';
    const openScene = getVal('modal-scene-open-target').trim();
    const openOnlyIfScene = getVal('modal-scene-open-onlyif').trim();
    const closeMode = getVal('modal-scene-close-mode') || 'none';
    const closeScene = getVal('modal-scene-close-target').trim();
    const closeOnlyIfScene = getVal('modal-scene-close-onlyif').trim();
    const slideChangeMode = getVal('modal-scene-slidechange-mode') || 'none';
    const slideChangeScene = getVal('modal-scene-slidechange-target').trim();
    const slideChangeOnlyIfScene = getVal('modal-scene-slidechange-onlyif').trim();

    if (openMode === 'switch' && !openScene)
    {
      return { error: 'Please enter the target scene for Presentation Open.' };
    }
    if (closeMode === 'switch' && !closeScene)
    {
      return { error: 'Please enter the target scene for Presentation Close.' };
    }
    if (slideChangeMode === 'switch' && !slideChangeScene)
    {
      return { error: 'Please enter the target scene for Slide Changed.' };
    }
    if (openMode === 'none' && closeMode === 'none' && slideChangeMode === 'none')
    {
      return { error: 'Please configure at least an Open, Close, or Slide Changed scene action.' };
    }

    const parts = [];
    if (openMode === 'switch') parts.push(`Open -> ${openScene}`);
    else if (openMode === 'restore') parts.push('Open -> Restore');
    if (closeMode === 'switch') parts.push(`Close -> ${closeScene}`);
    else if (closeMode === 'restore') parts.push('Close -> Restore');
    if (slideChangeMode === 'switch') parts.push(`Slide -> ${slideChangeScene}`);
    else if (slideChangeMode === 'restore') parts.push('Slide -> Restore');

    return {
      action: {
        ...base,
        name: rawName || parts.join(' | '),
        openMode,
        openScene,
        openOnlyIfScene,
        closeMode,
        closeScene,
        closeOnlyIfScene,
        slideChangeMode,
        slideChangeScene,
        slideChangeOnlyIfScene
      }
    };
  }

  if (type === 'obs_source_filter')
  {
    const sourceName = getVal('modal-filter-source-input').trim();
    const filterName = getVal('modal-filter-name-input').trim();
    const onOpen = getVal('modal-filter-open-input') || 'enable';
    const onClose = getVal('modal-filter-close-input') || 'disable';
    const onSlideChange = getVal('modal-filter-slidechange-input') || 'none';
    if (!sourceName || !filterName)
    {
      return { error: 'Please enter both an OBS source/scene name and filter name.' };
    }
    return {
      action: {
        ...base,
        name: rawName || `${sourceName} / ${filterName}`,
        sourceName,
        filterName,
        onOpen,
        onClose,
        onSlideChange
      }
    };
  }

  if (type === 'obs_audio_mute')
  {
    const inputName = getVal('modal-audio-input-name').trim();
    const onOpen = getVal('modal-audio-open-input') || 'mute';
    const onClose = getVal('modal-audio-close-input') || 'unmute';
    const onSlideChange = getVal('modal-audio-slidechange-input') || 'none';
    if (!inputName)
    {
      return { error: 'Please enter an OBS audio input name.' };
    }
    return {
      action: {
        ...base,
        name: rawName || `Audio: ${inputName}`,
        inputName,
        onOpen,
        onClose,
        onSlideChange
      }
    };
  }

  if (type === 'http_webhook')
  {
    const method = getVal('modal-webhook-method-input') || 'POST';
    const openUrl = getVal('modal-webhook-open-url').trim();
    const closeUrl = getVal('modal-webhook-close-url').trim();
    const slideChangeUrl = getVal('modal-webhook-slidechange-url').trim();
    const openBody = getVal('modal-webhook-open-body');
    const closeBody = getVal('modal-webhook-close-body');
    const slideChangeBody = getVal('modal-webhook-slidechange-body');

    if (!openUrl && !closeUrl && !slideChangeUrl)
    {
      return { error: 'Please enter at least an Open URL, Close URL, or Slide Changed URL.' };
    }

    const isHttp = (u) => /^https?:\/\/.+/i.test(u);
    if (openUrl && !isHttp(openUrl))
    {
      return { error: 'Open URL must start with http:// or https://.' };
    }
    if (closeUrl && !isHttp(closeUrl))
    {
      return { error: 'Close URL must start with http:// or https://.' };
    }
    if (slideChangeUrl && !isHttp(slideChangeUrl))
    {
      return { error: 'Slide Changed URL must start with http:// or https://.' };
    }

    return {
      action: {
        ...base,
        name: rawName || `Webhook (${method})`,
        method,
        openUrl,
        closeUrl,
        slideChangeUrl,
        openBody,
        closeBody,
        slideChangeBody
      }
    };
  }

  return { error: 'Unsupported action type.' };
}

async function handleActionFormSubmit(e)
{
  e.preventDefault();
  const idInput = document.getElementById('modal-action-id-input');
  const editId = idInput ? idInput.value.trim() : '';

  const built = buildActionFromModalForm();
  if (built.error)
  {
    showAlert(built.error, 'warn');
    return;
  }

  const nextData = built.action;
  const existing = Array.isArray(currentSettings.presentationActions)
    ? [...currentSettings.presentationActions]
    : [];

  if (editId)
  {
    const updated = existing.map((item) =>
    {
      if (item.id === editId)
      {
        return {
          ...nextData,
          id: editId,
          enabled: item.enabled !== false
        };
      }
      return item;
    });
    const ok = await savePresentationActions(updated, `Saved action "${nextData.name}".`);
    if (ok) closeActionModal();
  }
  else
  {
    const id = `act_${Date.now().toString(36)}`;
    existing.push({
      ...nextData,
      id,
      enabled: true
    });
    const ok = await savePresentationActions(existing, `Added action "${nextData.name}".`);
    if (ok) closeActionModal();
  }
}

async function handleDeleteAction()
{
  const idInput = document.getElementById('modal-action-id-input');
  const editId = idInput ? idInput.value.trim() : '';
  if (!editId) return;

  const existing = Array.isArray(currentSettings.presentationActions)
    ? currentSettings.presentationActions
    : [];
  const target = existing.find(a => a && a.id === editId);
  const removedName = target ? (target.name || 'Action') : 'Action';
  const nextActions = existing.filter(a => a && a.id !== editId);

  const ok = await savePresentationActions(nextActions, `Deleted action "${removedName}".`);
  if (ok) closeActionModal();
}

function showAlert(message, type = 'success')
{
  const alertEl = document.getElementById('settings-alert');
  const alertText = document.getElementById('settings-alert-text');
  if (!alertEl || !alertText) return;

  alertText.textContent = message;
  alertEl.className = 'settings-alert' + (type === 'error' ? ' error' : type === 'warn' ? ' warn' : '');
  alertEl.style.display = 'flex';

  if (alertHideTimer) clearTimeout(alertHideTimer);
  alertHideTimer = setTimeout(() =>
  {
    alertEl.style.display = 'none';
  }, 4000);
}

function escapeHtml(text)
{
  if (!text) return '';
  return String(text)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}
