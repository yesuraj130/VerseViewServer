// ===========================================================================
// Application Configuration (Single Place to Edit App Title and Settings)
// ===========================================================================

const APP_CONFIG = {
  appName: 'Verse View Server',
  title: 'Verse View Server',
  tagline: 'Real-Time Church Presentation Server'
};

// Global Application Settings Object (Bible font mapping & Song font overrides)
let APP_SETTINGS = {
  fontMapping: {
    bible: {
      tamil: 'Baloo Thambi',
      kjv: 'Baloo Chettan',
      niv1984: 'Baloo Chettan',
      niv2011: 'Baloo Chettan',
      municode: 'Baloo Chettan',
      hindi_unicode: 'Baloo',
      telugu: 'Ramabhadra Telugu',
      lbla: 'Baloo Chettan'
    },
    songOverrides: {}
  }
};

// Immediately load from localStorage for synchronous instant availability
if (typeof window !== 'undefined' && typeof localStorage !== 'undefined')
{
  try
  {
    const cached = localStorage.getItem('vv_config_settings');
    if (cached)
    {
      const parsed = JSON.parse(cached);
      if (parsed && parsed.fontMapping)
      {
        APP_SETTINGS = parsed;
      }
    }
  }
  catch (e) {}
}

function applyAppSettings(config)
{
  if (!config || typeof config !== 'object') return;
  APP_SETTINGS = config;
  if (typeof window !== 'undefined')
  {
    window.APP_SETTINGS = APP_SETTINGS;
  }
  if (typeof window !== 'undefined' && typeof localStorage !== 'undefined')
  {
    try
    {
      localStorage.setItem('vv_config_settings', JSON.stringify(APP_SETTINGS));
    }
    catch (e) {}
  }
}

// Background sync settings from server
async function refreshAppSettings()
{
  try
  {
    const res = await fetch('/api/settings', { cache: 'no-store' });
    if (!res.ok) return;
    const data = await res.json();
    if (data && data.config)
    {
      applyAppSettings(data.config);
    }
  }
  catch (e) {}
}

function getEffectiveSongFont(rawFont)
{
  if (!rawFont || typeof rawFont !== 'string')
  {
    const override = APP_SETTINGS?.fontMapping?.songOverrides?.['Baloo Thambi'] || APP_SETTINGS?.fontMapping?.songOverrides?.['Baloo Thambi 2'];
    return override || 'Baloo Thambi 2';
  }

  const trimmed = rawFont.trim();
  const overrides = APP_SETTINGS?.fontMapping?.songOverrides;
  if (overrides)
  {
    if (overrides[trimmed]) return overrides[trimmed];
    // Case-insensitive lookup fallback
    const lower = trimmed.toLowerCase();
    for (const [key, val] of Object.entries(overrides))
    {
      if (key.trim().toLowerCase() === lower && val)
      {
        return val;
      }
    }
  }
  return trimmed || 'Baloo Thambi 2';
}

function getEffectiveBibleFont(versionId)
{
  if (!versionId) return 'Baloo Thambi 2';
  const cleanId = String(versionId).replace(/\.db$/i, '').trim();
  const bibles = APP_SETTINGS?.fontMapping?.bible;
  if (bibles)
  {
    if (bibles[cleanId]) return bibles[cleanId];
    // Case-insensitive lookup fallback
    const lower = cleanId.toLowerCase();
    for (const [key, val] of Object.entries(bibles))
    {
      if (key.trim().toLowerCase() === lower && val)
      {
        return val;
      }
    }
  }
  return 'Baloo Thambi 2';
}

// ---------------------------------------------------------------------------
// App Config (/api/appconfig) & Per-Client Presenter Tab Preferences
// ---------------------------------------------------------------------------
const BUILTIN_TABS = [
  { id: 'songs', name: 'Songs', enabledByDefault: true },
  { id: 'bible', name: 'Bible', enabledByDefault: true },
  { id: 'biblesearch', name: 'Bible Search', enabledByDefault: true },
  { id: 'recents', name: 'Recents', enabledByDefault: true }
];

const APP_CONFIG_STORAGE_KEY = 'vv_app_config';
const TAB_PREFS_STORAGE_KEY = 'vv_presenter_tabs_prefs';

let REMOTE_APP_CONFIG = {
  externalTabs: []
};

if (typeof window !== 'undefined' && typeof localStorage !== 'undefined')
{
  try
  {
    const cachedApp = localStorage.getItem(APP_CONFIG_STORAGE_KEY);
    if (cachedApp)
    {
      const parsedApp = JSON.parse(cachedApp);
      if (parsedApp && typeof parsedApp === 'object')
      {
        REMOTE_APP_CONFIG = {
          ...parsedApp,
          externalTabs: Array.isArray(parsedApp.externalTabs) ? parsedApp.externalTabs : []
        };
      }
    }
  }
  catch (e) {}
}

function getCachedAppConfig()
{
  return REMOTE_APP_CONFIG;
}

async function fetchAppConfig()
{
  try
  {
    const res = await fetch('/api/appconfig', { cache: 'no-store' });
    if (!res.ok) return REMOTE_APP_CONFIG;
    const data = await res.json();
    if (data && typeof data === 'object')
    {
      REMOTE_APP_CONFIG = {
        ...data,
        externalTabs: Array.isArray(data.externalTabs) ? data.externalTabs : []
      };
      if (typeof window !== 'undefined')
      {
        window.REMOTE_APP_CONFIG = REMOTE_APP_CONFIG;
      }
      if (typeof localStorage !== 'undefined')
      {
        try
        {
          localStorage.setItem(APP_CONFIG_STORAGE_KEY, JSON.stringify(REMOTE_APP_CONFIG));
        }
        catch (e) {}
      }
    }
  }
  catch (e) {}
  return REMOTE_APP_CONFIG;
}

function getClientTabPrefs()
{
  const empty = { builtin: {}, external: {}, customTabs: [] };
  if (typeof localStorage === 'undefined') return empty;
  try
  {
    const raw = localStorage.getItem(TAB_PREFS_STORAGE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return empty;
    return {
      builtin: (parsed.builtin && typeof parsed.builtin === 'object') ? parsed.builtin : {},
      external: (parsed.external && typeof parsed.external === 'object') ? parsed.external : {},
      customTabs: Array.isArray(parsed.customTabs) ? parsed.customTabs : []
    };
  }
  catch (e)
  {
    return empty;
  }
}

function saveClientTabPrefs(prefs)
{
  if (typeof localStorage === 'undefined') return;
  try
  {
    localStorage.setItem(TAB_PREFS_STORAGE_KEY, JSON.stringify(prefs));
  }
  catch (e) {}
}

function resetClientTabPrefs()
{
  if (typeof localStorage === 'undefined') return;
  try
  {
    localStorage.removeItem(TAB_PREFS_STORAGE_KEY);
  }
  catch (e) {}
}

function resolveExternalTabUrl(rawUrl)
{
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  let trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (typeof window !== 'undefined' && window.location && window.location.hostname)
  {
    trimmed = trimmed.replace(/\{host\}/gi, window.location.hostname);
  }
  // Allow only http(s) or relative root paths
  if (/^https?:\/\//i.test(trimmed) || trimmed.startsWith('/'))
  {
    return trimmed;
  }
  // Prepend http:// if user entered host:port without protocol (e.g. 192.168.1.10:3001)
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(trimmed))
  {
    return `http://${trimmed}`;
  }
  return '';
}

function getEffectivePresenterTabs(appConfigOverride)
{
  const appCfg = appConfigOverride || REMOTE_APP_CONFIG || { externalTabs: [] };
  const prefs = getClientTabPrefs();

  const builtin = BUILTIN_TABS.map((t) =>
  {
    const hasPref = Object.prototype.hasOwnProperty.call(prefs.builtin, t.id);
    const enabled = hasPref ? Boolean(prefs.builtin[t.id]) : t.enabledByDefault;
    return {
      id: t.id,
      name: t.name,
      enabledByDefault: t.enabledByDefault,
      enabled
    };
  });

  const configuredExternal = (Array.isArray(appCfg.externalTabs) ? appCfg.externalTabs : []).map((t) =>
  {
    const pref = prefs.external[t.id] || {};
    const enabled = Object.prototype.hasOwnProperty.call(pref, 'enabled')
      ? Boolean(pref.enabled)
      : (t.enabledByDefault !== false);
    const customUrl = typeof pref.customUrl === 'string' ? pref.customUrl.trim() : '';
    const effectiveUrl = customUrl || t.url || '';
    return {
      id: t.id,
      tabKey: `ext-${t.id}`,
      name: t.name,
      defaultUrl: t.url || '',
      customUrl,
      url: effectiveUrl,
      resolvedUrl: resolveExternalTabUrl(effectiveUrl),
      enabledByDefault: t.enabledByDefault !== false,
      enabled,
      source: 'config'
    };
  });

  const customExternal = (Array.isArray(prefs.customTabs) ? prefs.customTabs : [])
    .filter(t => t && typeof t === 'object' && typeof t.name === 'string' && t.name.trim() && typeof t.url === 'string' && t.url.trim())
    .map((t, idx) =>
    {
      const id = (typeof t.id === 'string' && t.id.trim()) ? t.id.trim() : `custom-${idx + 1}`;
      const rawUrl = t.url.trim();
      return {
        id,
        tabKey: `custom-${id}`,
        name: t.name.trim(),
        defaultUrl: '',
        customUrl: rawUrl,
        url: rawUrl,
        resolvedUrl: resolveExternalTabUrl(rawUrl),
        enabledByDefault: true,
        enabled: t.enabled !== false,
        source: 'custom'
      };
    });

  return {
    builtin,
    external: [...configuredExternal, ...customExternal]
  };
}

if (typeof window !== 'undefined')
{
  window.APP_CONFIG = APP_CONFIG;
  window.APP_SETTINGS = APP_SETTINGS;
  window.BUILTIN_TABS = BUILTIN_TABS;
  window.REMOTE_APP_CONFIG = REMOTE_APP_CONFIG;
  window.getEffectiveSongFont = getEffectiveSongFont;
  window.getEffectiveBibleFont = getEffectiveBibleFont;
  window.applyAppSettings = applyAppSettings;
  window.refreshAppSettings = refreshAppSettings;
  window.getCachedAppConfig = getCachedAppConfig;
  window.fetchAppConfig = fetchAppConfig;
  window.getClientTabPrefs = getClientTabPrefs;
  window.saveClientTabPrefs = saveClientTabPrefs;
  window.resetClientTabPrefs = resetClientTabPrefs;
  window.resolveExternalTabUrl = resolveExternalTabUrl;
  window.getEffectivePresenterTabs = getEffectivePresenterTabs;

  // Trigger non-blocking settings refresh on startup
  refreshAppSettings();

  document.addEventListener('DOMContentLoaded', () =>
  {
    document.querySelectorAll('[data-app-title]').forEach((el) =>
    {
      el.textContent = APP_CONFIG.title;
    });

    // Automatically initialize keepalive heartbeat for active tabs (Presenter, Display, Hub)
    initRenderKeepAlive();
  });

  // Client-Side Keep-Alive to prevent idle spin-down
  function initRenderKeepAlive()
  {
    let clientName = 'web';
    const path = window.location.pathname || '';
    if (path.includes('/presenter')) clientName = 'presenter';
    else if (path.includes('/display')) clientName = 'display';
    else clientName = 'hub';

    // Unique 4-character session ID per browser tab to distinguish multiple tabs on same machine
    const tabId = Math.random().toString(36).substring(2, 6);

    function sendHeartbeat()
    {
      try
      {
        // Bust cache and force standalone connection with unique timestamp and tab ID
        fetch(`/api/keepalive?client=${encodeURIComponent(clientName)}&tab=${tabId}&t=${Date.now()}`, {
          method: 'GET',
          cache: 'no-store',
          keepalive: false
        }).catch(() => {});
      }
      catch (e) {}
    }

    // Fire initial heartbeat after 15 seconds to announce presence in logs
    setTimeout(sendHeartbeat, 15000);

    // Send heartbeat every 9.5 minutes
    setInterval(sendHeartbeat, 9.5 * 60 * 1000);
  }
}

if (typeof module !== 'undefined' && module.exports)
{
  module.exports = APP_CONFIG;
}
