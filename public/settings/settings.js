// ===========================================================================
// Verse View Server — Settings Controller (Presenter Tabs & Font Mapper)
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
  }
};

let currentAppConfig = {
  externalTabs: []
};

let bibleVersionsList = [];
let detectedSongFontsList = [];
let alertHideTimer = null;

async function initSettingsPage()
{
  initSettingsSections();

  // Font settings buttons
  const btnSaveTop = document.getElementById('btn-save-settings-top');
  const btnSaveBottom = document.getElementById('btn-save-settings');
  const btnReset = document.getElementById('btn-reset-settings');
  const btnAddSongOverride = document.getElementById('btn-add-song-override');

  if (btnSaveTop) btnSaveTop.addEventListener('click', saveSettings);
  if (btnSaveBottom) btnSaveBottom.addEventListener('click', saveSettings);
  if (btnReset) btnReset.addEventListener('click', resetSettingsToDefaults);
  if (btnAddSongOverride) btnAddSongOverride.addEventListener('click', () => addSongOverrideRow('', ''));

  // Presenter tab settings controls
  const btnResetTabPrefs = document.getElementById('btn-reset-tab-prefs');
  if (btnResetTabPrefs)
  {
    btnResetTabPrefs.addEventListener('click', handleResetTabPrefs);
  }

  const customTabForm = document.getElementById('custom-tab-add-form');
  if (customTabForm)
  {
    customTabForm.addEventListener('submit', handleAddCustomTab);
  }

  // Render immediately from cached config + localStorage, then fetch fresh server data in parallel
  if (typeof window.getCachedAppConfig === 'function')
  {
    currentAppConfig = window.getCachedAppConfig();
  }
  renderPresenterTabSettings();

  await Promise.all([
    loadAppConfigForSettings(),
    fetchSettings()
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
      activateSection(btn.getAttribute('data-section') || 'tabs');
    });
  });

  let savedSection = 'tabs';
  try
  {
    const stored = localStorage.getItem('vv_settings_active_section');
    if (stored === 'tabs' || stored === 'fonts') savedSection = stored;
  }
  catch (e) {}

  activateSection(savedSection);
}

// ---------------------------------------------------------------------------
// 1. Presenter Tabs Settings (This Device — localStorage + /api/appconfig)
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
  renderPresenterTabSettings();
}

function countEnabledTabs(effective)
{
  const builtinOn = effective.builtin.filter(t => t.enabled).length;
  const externalOn = effective.external.filter(t => t.enabled && t.resolvedUrl).length;
  return builtinOn + externalOn;
}

function renderPresenterTabSettings()
{
  if (typeof window.getEffectivePresenterTabs !== 'function') return;
  const effective = window.getEffectivePresenterTabs(currentAppConfig);

  renderBuiltinTabsList(effective);
  renderConfiguredExternalTabsList(effective);
  renderCustomTabsList(effective);
}

function renderBuiltinTabsList(effective)
{
  const container = document.getElementById('builtin-tabs-list');
  if (!container) return;
  container.innerHTML = '';

  effective.builtin.forEach((tab) =>
  {
    const row = document.createElement('div');
    row.className = 'builtin-tab-item';
    row.innerHTML = `
      <div class="builtin-tab-info">
        <span class="builtin-tab-name">${escapeHtml(tab.name)}</span>
        <span class="builtin-tab-meta">${tab.enabled ? 'Visible in Presenter' : 'Hidden on this device'}</span>
      </div>
      <label class="toggle-switch" aria-label="Toggle ${escapeHtml(tab.name)} tab">
        <input type="checkbox" ${tab.enabled ? 'checked' : ''}>
        <span class="toggle-slider"></span>
      </label>
    `;

    const checkbox = row.querySelector('input[type="checkbox"]');
    checkbox.addEventListener('change', () =>
    {
      const nextEnabled = checkbox.checked;
      if (!nextEnabled && countEnabledTabs(window.getEffectivePresenterTabs(currentAppConfig)) <= 1)
      {
        checkbox.checked = true;
        showAlert('At least one Presenter tab must remain enabled.', 'warn');
        return;
      }

      const prefs = window.getClientTabPrefs();
      prefs.builtin[tab.id] = nextEnabled;
      window.saveClientTabPrefs(prefs);
      renderPresenterTabSettings();
      showAlert(`${tab.name} tab ${nextEnabled ? 'enabled' : 'hidden'} on this device.`);
    });

    container.appendChild(row);
  });
}

function renderConfiguredExternalTabsList(effective)
{
  const container = document.getElementById('configured-external-tabs-list');
  if (!container) return;
  container.innerHTML = '';

  const configuredTabs = effective.external.filter(t => t.source === 'config');

  if (configuredTabs.length === 0)
  {
    container.innerHTML = `
      <div class="settings-empty-box">
        No external tabs configured in root <code>config.js</code> yet.<br>
        Add items to <code>externalTabs</code> in <code>config.js</code> (e.g. <code>{ id: 'obs', name: 'OBS', url: 'http://{host}:3001', enabledByDefault: true }</code>) or add a Custom Tab below.
      </div>
    `;
    return;
  }

  configuredTabs.forEach((tab) =>
  {
    const row = document.createElement('div');
    row.className = 'external-tab-row';
    const hasCustomOverride = Boolean(tab.customUrl);

    row.innerHTML = `
      <div class="external-tab-row-top">
        <div class="external-tab-title-group">
          <span class="external-tab-name">${escapeHtml(tab.name)}</span>
          <span class="tab-id-chip">${escapeHtml(tab.id)}</span>
          <span class="tab-default-chip">Default: ${tab.enabledByDefault ? 'On' : 'Off'}</span>
        </div>
        <div class="external-tab-controls">
          <label class="toggle-switch" aria-label="Toggle ${escapeHtml(tab.name)} tab">
            <input type="checkbox" class="cfg-ext-toggle" ${tab.enabled ? 'checked' : ''}>
            <span class="toggle-slider"></span>
          </label>
        </div>
      </div>
      <div class="external-tab-url-bar">
        <input
          type="text"
          class="settings-input cfg-ext-url-input"
          value="${escapeHtml(tab.customUrl)}"
          placeholder="Default URL: ${escapeHtml(tab.defaultUrl)}"
          aria-label="Custom URL override for ${escapeHtml(tab.name)}"
        />
        ${hasCustomOverride ? '<button type="button" class="btn-secondary settings-compact-btn cfg-ext-reset-url">Reset URL</button>' : ''}
      </div>
      <div class="external-tab-resolved-hint">Active URL: ${escapeHtml(tab.resolvedUrl || '(invalid URL)')}</div>
    `;

    const toggle = row.querySelector('.cfg-ext-toggle');
    const urlInput = row.querySelector('.cfg-ext-url-input');
    const resetBtn = row.querySelector('.cfg-ext-reset-url');

    toggle.addEventListener('change', () =>
    {
      const nextEnabled = toggle.checked;
      if (!nextEnabled && countEnabledTabs(window.getEffectivePresenterTabs(currentAppConfig)) <= 1)
      {
        toggle.checked = true;
        showAlert('At least one Presenter tab must remain enabled.', 'warn');
        return;
      }

      const prefs = window.getClientTabPrefs();
      if (!prefs.external[tab.id]) prefs.external[tab.id] = {};
      prefs.external[tab.id].enabled = nextEnabled;
      window.saveClientTabPrefs(prefs);
      renderPresenterTabSettings();
      showAlert(`${tab.name} tab ${nextEnabled ? 'enabled' : 'hidden'} on this device.`);
    });

    const saveUrlOverride = () =>
    {
      const val = urlInput.value.trim();
      const prefs = window.getClientTabPrefs();
      if (!prefs.external[tab.id]) prefs.external[tab.id] = {};
      if (val)
      {
        prefs.external[tab.id].customUrl = val;
      }
      else
      {
        delete prefs.external[tab.id].customUrl;
      }
      window.saveClientTabPrefs(prefs);
      renderPresenterTabSettings();
      showAlert(`Updated URL for ${tab.name} on this device.`);
    };

    urlInput.addEventListener('change', saveUrlOverride);
    urlInput.addEventListener('keydown', (e) =>
    {
      if (e.key === 'Enter')
      {
        e.preventDefault();
        urlInput.blur();
      }
    });

    if (resetBtn)
    {
      resetBtn.addEventListener('click', () =>
      {
        const prefs = window.getClientTabPrefs();
        if (prefs.external[tab.id])
        {
          delete prefs.external[tab.id].customUrl;
        }
        window.saveClientTabPrefs(prefs);
        renderPresenterTabSettings();
        showAlert(`Restored default URL for ${tab.name}.`);
      });
    }

    container.appendChild(row);
  });
}

function renderCustomTabsList(effective)
{
  const container = document.getElementById('custom-tabs-list');
  if (!container) return;
  container.innerHTML = '';

  const customTabs = effective.external.filter(t => t.source === 'custom');

  if (customTabs.length === 0)
  {
    container.innerHTML = '<div class="settings-empty-box">No custom tabs added on this device.</div>';
    return;
  }

  customTabs.forEach((tab) =>
  {
    const row = document.createElement('div');
    row.className = 'external-tab-row';
    row.innerHTML = `
      <div class="external-tab-row-top">
        <div class="external-tab-title-group">
          <span class="external-tab-name">${escapeHtml(tab.name)}</span>
          <span class="tab-id-chip">Custom</span>
        </div>
        <div class="external-tab-controls">
          <label class="toggle-switch" aria-label="Toggle ${escapeHtml(tab.name)} tab">
            <input type="checkbox" class="custom-tab-toggle" ${tab.enabled ? 'checked' : ''}>
            <span class="toggle-slider"></span>
          </label>
          <button type="button" class="btn-row-danger custom-tab-delete" title="Remove custom tab" aria-label="Remove ${escapeHtml(tab.name)}">
            <svg viewBox="0 0 24 24" width="14" height="14" stroke="currentColor" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round">
              <line x1="18" y1="6" x2="6" y2="18"></line>
              <line x1="6" y1="6" x2="18" y2="18"></line>
            </svg>
          </button>
        </div>
      </div>
      <div class="custom-tab-edit-grid">
        <input type="text" class="settings-input custom-tab-name-edit" value="${escapeHtml(tab.name)}" placeholder="Tab Name" aria-label="Tab name">
        <input type="text" class="settings-input custom-tab-url-edit" value="${escapeHtml(tab.url)}" placeholder="Website URL" aria-label="Website URL">
      </div>
      <div class="external-tab-resolved-hint">Active URL: ${escapeHtml(tab.resolvedUrl || '(invalid URL)')}</div>
    `;

    const toggle = row.querySelector('.custom-tab-toggle');
    const nameInput = row.querySelector('.custom-tab-name-edit');
    const urlInput = row.querySelector('.custom-tab-url-edit');
    const deleteBtn = row.querySelector('.custom-tab-delete');

    toggle.addEventListener('change', () =>
    {
      const nextEnabled = toggle.checked;
      if (!nextEnabled && countEnabledTabs(window.getEffectivePresenterTabs(currentAppConfig)) <= 1)
      {
        toggle.checked = true;
        showAlert('At least one Presenter tab must remain enabled.', 'warn');
        return;
      }

      const prefs = window.getClientTabPrefs();
      const target = prefs.customTabs.find(c => c && c.id === tab.id);
      if (target)
      {
        target.enabled = nextEnabled;
        window.saveClientTabPrefs(prefs);
        renderPresenterTabSettings();
        showAlert(`${tab.name} tab ${nextEnabled ? 'enabled' : 'hidden'} on this device.`);
      }
    });

    const saveCustomEdit = () =>
    {
      const newName = nameInput.value.trim();
      const newUrl = urlInput.value.trim();
      if (!newName || !newUrl)
      {
        showAlert('Custom tab name and URL cannot be empty.', 'warn');
        renderPresenterTabSettings();
        return;
      }
      if (!window.resolveExternalTabUrl(newUrl))
      {
        showAlert('Please enter a valid http:// or https:// URL.', 'error');
        renderPresenterTabSettings();
        return;
      }

      const prefs = window.getClientTabPrefs();
      const target = prefs.customTabs.find(c => c && c.id === tab.id);
      if (target)
      {
        target.name = newName;
        target.url = newUrl;
        window.saveClientTabPrefs(prefs);
        renderPresenterTabSettings();
        showAlert(`Saved custom tab "${newName}".`);
      }
    };

    nameInput.addEventListener('change', saveCustomEdit);
    urlInput.addEventListener('change', saveCustomEdit);

    deleteBtn.addEventListener('click', () =>
    {
      const prefs = window.getClientTabPrefs();
      prefs.customTabs = prefs.customTabs.filter(c => c && c.id !== tab.id);
      window.saveClientTabPrefs(prefs);
      renderPresenterTabSettings();
      showAlert(`Removed custom tab "${tab.name}".`);
    });

    container.appendChild(row);
  });
}

function handleAddCustomTab(e)
{
  e.preventDefault();
  const nameInput = document.getElementById('custom-tab-name-input');
  const urlInput = document.getElementById('custom-tab-url-input');
  if (!nameInput || !urlInput) return;

  const name = nameInput.value.trim();
  const rawUrl = urlInput.value.trim();

  if (!name || !rawUrl)
  {
    showAlert('Please enter both a tab name and URL.', 'warn');
    return;
  }

  const resolved = window.resolveExternalTabUrl(rawUrl);
  if (!resolved)
  {
    showAlert('Please enter a valid http:// or https:// URL.', 'error');
    return;
  }

  const prefs = window.getClientTabPrefs();
  const id = `u${Date.now().toString(36)}`;
  prefs.customTabs.push({
    id,
    name,
    url: rawUrl,
    enabled: true
  });
  window.saveClientTabPrefs(prefs);

  nameInput.value = '';
  urlInput.value = '';
  renderPresenterTabSettings();
  showAlert(`Added custom tab "${name}" for this device.`);
}

function handleResetTabPrefs()
{
  window.resetClientTabPrefs();
  renderPresenterTabSettings();
  showAlert('Presenter tab preferences reset to defaults for this device.');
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
      }
    };

    if (!currentSettings.fontMapping) currentSettings.fontMapping = {};
    if (!currentSettings.fontMapping.bible) currentSettings.fontMapping.bible = {};
    if (!currentSettings.fontMapping.songOverrides) currentSettings.fontMapping.songOverrides = {};

    bibleVersionsList = data.bibleVersions || [];
    detectedSongFontsList = data.detectedSongFonts || [];

    renderBibleVersionsTable();
    renderSongOverridesList();
    renderDetectedFontsChips();
  }
  catch (err)
  {
    console.error('Error fetching settings:', err);
    showAlert('Failed to load font settings: ' + err.message, 'error');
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

    const payload = {
      fontMapping: {
        bible: bibleMappings,
        songOverrides: songOverrides
      }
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
