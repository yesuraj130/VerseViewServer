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
// App Config (/api/appconfig) & Per-Client External Tab Preferences
// ---------------------------------------------------------------------------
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
  const empty = { external: {}, customTabs: [] };
  if (typeof localStorage === 'undefined') return empty;
  try
  {
    const raw = localStorage.getItem(TAB_PREFS_STORAGE_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object') return empty;
    return {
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
    external: [...configuredExternal, ...customExternal]
  };
}

// ---------------------------------------------------------------------------
// Per-Device Feature Preferences (localStorage — OFF by default) & Wake Lock
// ---------------------------------------------------------------------------
const DEVICE_PREFS_STORAGE_KEY = 'vv_device_prefs';
const DEFAULT_DEVICE_PREFS = {
  quickBibleJump: true,
  wakeLock: false,
  undoClear: false
};

function getDevicePrefs()
{
  const result = { ...DEFAULT_DEVICE_PREFS };
  if (typeof localStorage === 'undefined') return result;
  try
  {
    const raw = localStorage.getItem(DEVICE_PREFS_STORAGE_KEY);
    if (!raw) return result;
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object')
    {
      if (parsed.quickBibleJump !== undefined) result.quickBibleJump = Boolean(parsed.quickBibleJump);
      result.wakeLock = Boolean(parsed.wakeLock);
      result.undoClear = Boolean(parsed.undoClear);
    }
  }
  catch (e) {}
  return result;
}

function saveDevicePrefs(partial)
{
  const next = { ...getDevicePrefs(), ...(partial && typeof partial === 'object' ? partial : {}) };
  if (typeof localStorage !== 'undefined')
  {
    try
    {
      localStorage.setItem(DEVICE_PREFS_STORAGE_KEY, JSON.stringify(next));
    }
    catch (e) {}
  }
  if (typeof window !== 'undefined')
  {
    try
    {
      window.dispatchEvent(new CustomEvent('vv:device-prefs-changed', { detail: next }));
    }
    catch (e) {}
  }
  return next;
}

function resetDevicePrefs()
{
  if (typeof localStorage !== 'undefined')
  {
    try
    {
      localStorage.removeItem(DEVICE_PREFS_STORAGE_KEY);
    }
    catch (e) {}
  }
  const next = { ...DEFAULT_DEVICE_PREFS };
  if (typeof window !== 'undefined')
  {
    try
    {
      window.dispatchEvent(new CustomEvent('vv:device-prefs-changed', { detail: next }));
    }
    catch (e) {}
  }
  return next;
}

let activeWakeLockSentinel = null;
let wakeLockManaged = false;

async function syncWakeLockFromPrefs()
{
  if (typeof navigator === 'undefined' || !navigator.wakeLock || typeof navigator.wakeLock.request !== 'function')
  {
    return false;
  }
  const prefs = getDevicePrefs();
  if (!prefs.wakeLock)
  {
    if (activeWakeLockSentinel)
    {
      try
      {
        await activeWakeLockSentinel.release();
      }
      catch (e) {}
      activeWakeLockSentinel = null;
    }
    return false;
  }
  if (typeof document !== 'undefined' && document.visibilityState !== 'visible')
  {
    return false;
  }
  if (activeWakeLockSentinel && !activeWakeLockSentinel.released)
  {
    return true;
  }
  try
  {
    activeWakeLockSentinel = await navigator.wakeLock.request('screen');
    activeWakeLockSentinel.addEventListener('release', () =>
    {
      activeWakeLockSentinel = null;
    });
    return true;
  }
  catch (e)
  {
    activeWakeLockSentinel = null;
    return false;
  }
}

function initWakeLockAutoManage()
{
  if (wakeLockManaged || typeof window === 'undefined') return;
  wakeLockManaged = true;

  syncWakeLockFromPrefs();

  document.addEventListener('visibilitychange', () =>
  {
    if (document.visibilityState === 'visible')
    {
      syncWakeLockFromPrefs();
    }
  });

  window.addEventListener('vv:device-prefs-changed', () =>
  {
    syncWakeLockFromPrefs();
  });

  window.addEventListener('storage', (e) =>
  {
    if (e.key === DEVICE_PREFS_STORAGE_KEY)
    {
      syncWakeLockFromPrefs();
      try
      {
        window.dispatchEvent(new CustomEvent('vv:device-prefs-changed', { detail: getDevicePrefs() }));
      }
      catch (err) {}
    }
  });
}

if (typeof window !== 'undefined')
{
  window.APP_CONFIG = APP_CONFIG;
  window.APP_SETTINGS = APP_SETTINGS;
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
  window.getDevicePrefs = getDevicePrefs;
  window.saveDevicePrefs = saveDevicePrefs;
  window.resetDevicePrefs = resetDevicePrefs;
  window.syncWakeLockFromPrefs = syncWakeLockFromPrefs;
  window.initWakeLockAutoManage = initWakeLockAutoManage;

  // Trigger non-blocking settings refresh after initial page load
  const scheduleSettingsRefresh = () =>
  {
    if (typeof window.requestIdleCallback === 'function')
    {
      window.requestIdleCallback(() => refreshAppSettings(), { timeout: 2500 });
    }
    else
    {
      setTimeout(refreshAppSettings, 1000);
    }
  };
  if (document.readyState === 'complete')
  {
    scheduleSettingsRefresh();
  }
  else
  {
    window.addEventListener('load', scheduleSettingsRefresh, { once: true });
  }

  document.addEventListener('DOMContentLoaded', () =>
  {
    document.querySelectorAll('[data-app-title]').forEach((el) =>
    {
      el.textContent = APP_CONFIG.title;
    });
  });
}

if (typeof module !== 'undefined' && module.exports)
{
  module.exports = APP_CONFIG;
}
