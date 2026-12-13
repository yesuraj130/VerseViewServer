import { obsClient } from './obsClient.js';

/**
 * Verse View Server — Extensible Presentation Open/Close Action Runner
 *
 * Fires configured third-party actions when presentation state transitions
 * between clear (closed) and live (open). Supports per-action open/close delays
 * with automatic cancellation if the opposite transition occurs before the timer fires.
 */

const VALID_CONTENT_FILTERS = new Set(['all', 'song', 'bible']);
const VALID_VISIBILITY_MODES = new Set(['show', 'hide', 'none']);
const VALID_FILTER_MODES = new Set(['enable', 'disable', 'none']);
const VALID_MUTE_MODES = new Set(['mute', 'unmute', 'none']);
const VALID_SCENE_MODES = new Set(['switch', 'restore', 'none']);
const VALID_HTTP_METHODS = new Set(['GET', 'POST', 'PUT']);
const MAX_DELAY_MS = 60000;
const HTTP_TIMEOUT_MS = 5000;

// Pending delayed execution timers keyed by action.id (auto-cancelled on opposite transition)
const pendingActionTimers = new Map();

// Remembered scene state for obs_scene_switch 'restore' mode:
// actionId -> { previousScene: string, switchedToScene: string }
const rememberedSceneMap = new Map();

function sanitizeDelayMs(raw)
{
  const parsed = parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) return 0;
  return Math.min(parsed, MAX_DELAY_MS);
}

function parseSceneConditionList(raw)
{
  if (typeof raw !== 'string') return [];
  return raw
    .split(',')
    .map(s => s.trim())
    .filter(Boolean);
}

function isValidHttpUrl(raw)
{
  if (typeof raw !== 'string' || !raw.trim()) return false;
  try
  {
    const u = new URL(raw.trim());
    return u.protocol === 'http:' || u.protocol === 'https:';
  }
  catch (err)
  {
    return false;
  }
}

function applyTemplatePlaceholders(text, trigger, context = {})
{
  if (typeof text !== 'string' || !text) return '';
  const state = context.state || {};
  const replacements = {
    '{event}': trigger === 'close' ? 'close' : 'open',
    '{type}': String(context.contentType || state.type || ''),
    '{title}': String(state.title || ''),
    '{reference}': String(state.reference || '')
  };

  let out = text;
  for (const [token, val] of Object.entries(replacements))
  {
    if (out.includes(token))
    {
      out = out.split(token).join(val);
    }
  }
  return out;
}

export function normalizePresentationActions(rawActions)
{
  if (!Array.isArray(rawActions)) return [];
  const seenIds = new Set();
  const normalized = [];

  for (let i = 0; i < rawActions.length; i++)
  {
    const item = rawActions[i];
    if (!item || typeof item !== 'object') continue;

    const type = (typeof item.type === 'string' && item.type.trim())
      ? item.type.trim()
      : 'obs_source_visibility';

    let id = (typeof item.id === 'string' && item.id.trim())
      ? item.id.trim()
      : `act_${i + 1}`;
    while (seenIds.has(id))
    {
      id = `${id}_${i + 1}`;
    }
    seenIds.add(id);

    const enabled = item.enabled !== false;
    const contentFilter = VALID_CONTENT_FILTERS.has(item.contentFilter) ? item.contentFilter : 'all';
    const openDelayMs = sanitizeDelayMs(item.openDelayMs);
    const closeDelayMs = sanitizeDelayMs(item.closeDelayMs);

    if (type === 'obs_source_visibility')
    {
      const sceneName = (typeof item.sceneName === 'string') ? item.sceneName.trim() : '';
      const sourceName = (typeof item.sourceName === 'string') ? item.sourceName.trim() : '';
      if (!sceneName || !sourceName) continue;

      const onOpen = VALID_VISIBILITY_MODES.has(item.onOpen) ? item.onOpen : 'show';
      const onClose = VALID_VISIBILITY_MODES.has(item.onClose) ? item.onClose : 'hide';
      const defaultName = `${sceneName} / ${sourceName}`;
      const name = (typeof item.name === 'string' && item.name.trim()) ? item.name.trim() : defaultName;

      normalized.push({
        id,
        name,
        enabled,
        type: 'obs_source_visibility',
        contentFilter,
        openDelayMs,
        closeDelayMs,
        sceneName,
        sourceName,
        onOpen,
        onClose
      });
    }
    else if (type === 'obs_scene_switch')
    {
      const openMode = VALID_SCENE_MODES.has(item.openMode) ? item.openMode : 'none';
      const closeMode = VALID_SCENE_MODES.has(item.closeMode) ? item.closeMode : 'none';
      const openScene = (typeof item.openScene === 'string') ? item.openScene.trim() : '';
      const closeScene = (typeof item.closeScene === 'string') ? item.closeScene.trim() : '';
      const openOnlyIfScene = (typeof item.openOnlyIfScene === 'string') ? item.openOnlyIfScene.trim() : '';
      const closeOnlyIfScene = (typeof item.closeOnlyIfScene === 'string') ? item.closeOnlyIfScene.trim() : '';

      const validOpen = (openMode === 'restore') || (openMode === 'switch' && openScene);
      const validClose = (closeMode === 'restore') || (closeMode === 'switch' && closeScene);
      if (!validOpen && !validClose) continue;

      const summaryParts = [];
      if (openMode === 'switch' && openScene) summaryParts.push(`Open -> ${openScene}`);
      else if (openMode === 'restore') summaryParts.push('Open -> Restore');
      if (closeMode === 'switch' && closeScene) summaryParts.push(`Close -> ${closeScene}`);
      else if (closeMode === 'restore') summaryParts.push('Close -> Restore');
      const defaultName = summaryParts.join(' | ') || 'OBS Scene Switch';
      const name = (typeof item.name === 'string' && item.name.trim()) ? item.name.trim() : defaultName;

      normalized.push({
        id,
        name,
        enabled,
        type: 'obs_scene_switch',
        contentFilter,
        openDelayMs,
        closeDelayMs,
        openMode: validOpen ? openMode : 'none',
        openScene,
        openOnlyIfScene,
        closeMode: validClose ? closeMode : 'none',
        closeScene,
        closeOnlyIfScene
      });
    }
    else if (type === 'obs_source_filter')
    {
      const sourceName = (typeof item.sourceName === 'string') ? item.sourceName.trim() : '';
      const filterName = (typeof item.filterName === 'string') ? item.filterName.trim() : '';
      if (!sourceName || !filterName) continue;

      const onOpen = VALID_FILTER_MODES.has(item.onOpen) ? item.onOpen : 'enable';
      const onClose = VALID_FILTER_MODES.has(item.onClose) ? item.onClose : 'disable';
      const defaultName = `${sourceName} / ${filterName}`;
      const name = (typeof item.name === 'string' && item.name.trim()) ? item.name.trim() : defaultName;

      normalized.push({
        id,
        name,
        enabled,
        type: 'obs_source_filter',
        contentFilter,
        openDelayMs,
        closeDelayMs,
        sourceName,
        filterName,
        onOpen,
        onClose
      });
    }
    else if (type === 'obs_audio_mute')
    {
      const inputName = (typeof item.inputName === 'string') ? item.inputName.trim() : '';
      if (!inputName) continue;

      const onOpen = VALID_MUTE_MODES.has(item.onOpen) ? item.onOpen : 'mute';
      const onClose = VALID_MUTE_MODES.has(item.onClose) ? item.onClose : 'unmute';
      const defaultName = `Audio: ${inputName}`;
      const name = (typeof item.name === 'string' && item.name.trim()) ? item.name.trim() : defaultName;

      normalized.push({
        id,
        name,
        enabled,
        type: 'obs_audio_mute',
        contentFilter,
        openDelayMs,
        closeDelayMs,
        inputName,
        onOpen,
        onClose
      });
    }
    else if (type === 'http_webhook')
    {
      const methodRaw = (typeof item.method === 'string') ? item.method.trim().toUpperCase() : 'POST';
      const method = VALID_HTTP_METHODS.has(methodRaw) ? methodRaw : 'POST';
      const openUrl = (typeof item.openUrl === 'string') ? item.openUrl.trim() : '';
      const closeUrl = (typeof item.closeUrl === 'string') ? item.closeUrl.trim() : '';
      const openBody = (typeof item.openBody === 'string') ? item.openBody : '';
      const closeBody = (typeof item.closeBody === 'string') ? item.closeBody : '';

      const validOpen = isValidHttpUrl(openUrl);
      const validClose = isValidHttpUrl(closeUrl);
      if (!validOpen && !validClose) continue;

      const defaultName = `Webhook (${method})`;
      const name = (typeof item.name === 'string' && item.name.trim()) ? item.name.trim() : defaultName;

      normalized.push({
        id,
        name,
        enabled,
        type: 'http_webhook',
        contentFilter,
        openDelayMs,
        closeDelayMs,
        method,
        openUrl: validOpen ? openUrl : '',
        closeUrl: validClose ? closeUrl : '',
        openBody,
        closeBody
      });
    }
  }

  return normalized;
}

function actionHasTrigger(action, trigger)
{
  if (!action) return false;
  if (action.type === 'obs_source_visibility' || action.type === 'obs_source_filter' || action.type === 'obs_audio_mute')
  {
    const mode = (trigger === 'open') ? action.onOpen : action.onClose;
    return Boolean(mode && mode !== 'none');
  }
  if (action.type === 'obs_scene_switch')
  {
    const mode = (trigger === 'open') ? action.openMode : action.closeMode;
    if (mode === 'restore') return true;
    if (mode === 'switch')
    {
      const scene = (trigger === 'open') ? action.openScene : action.closeScene;
      return Boolean(scene);
    }
    return false;
  }
  if (action.type === 'http_webhook')
  {
    const url = (trigger === 'open') ? action.openUrl : action.closeUrl;
    return Boolean(url);
  }
  return false;
}

const ACTION_HANDLERS = {
  obs_source_visibility: async (action, trigger) =>
  {
    const mode = (trigger === 'open') ? action.onOpen : action.onClose;
    if (!mode || mode === 'none')
    {
      return { skipped: true, reason: `No action configured for ${trigger}` };
    }

    const visible = (mode === 'show');
    const result = await obsClient.setSourceVisibility(action.sceneName, action.sourceName, visible);
    return {
      skipped: false,
      message: `${visible ? 'Shown' : 'Hidden'} "${action.sourceName}" in "${action.sceneName}"`,
      result
    };
  },

  obs_scene_switch: async (action, trigger) =>
  {
    const mode = (trigger === 'open') ? action.openMode : action.closeMode;
    if (!mode || mode === 'none')
    {
      return { skipped: true, reason: `No scene switch configured for ${trigger}` };
    }

    const onlyIfRaw = (trigger === 'open') ? action.openOnlyIfScene : action.closeOnlyIfScene;
    const onlyIfList = parseSceneConditionList(onlyIfRaw);
    const currentScene = await obsClient.getCurrentProgramScene();

    if (onlyIfList.length > 0 && !onlyIfList.includes(currentScene))
    {
      return {
        skipped: true,
        reason: `Skipped: current scene "${currentScene}" does not match "${onlyIfList.join(', ')}"`
      };
    }

    if (mode === 'restore')
    {
      const remembered = rememberedSceneMap.get(action.id);
      if (!remembered || !remembered.previousScene)
      {
        return {
          skipped: true,
          reason: 'No previous scene remembered yet for this action'
        };
      }

      // If no explicit onlyIfScene was set, guard against overriding a manual operator scene change
      if (onlyIfList.length === 0 && remembered.switchedToScene && currentScene !== remembered.switchedToScene)
      {
        return {
          skipped: true,
          reason: `Skipped restore: operator already switched to "${currentScene}"`
        };
      }

      const targetScene = remembered.previousScene;
      rememberedSceneMap.delete(action.id);
      if (currentScene === targetScene)
      {
        return { skipped: true, reason: `Already on scene "${targetScene}"` };
      }

      await obsClient.setCurrentProgramScene(targetScene);
      return {
        skipped: false,
        message: `Restored OBS scene to "${targetScene}"`
      };
    }

    const targetScene = (trigger === 'open') ? action.openScene : action.closeScene;
    if (!targetScene)
    {
      return { skipped: true, reason: `No target scene configured for ${trigger}` };
    }

    if (currentScene === targetScene)
    {
      return { skipped: true, reason: `Already on scene "${targetScene}"` };
    }

    // Remember previous scene so the opposite trigger can restore it if configured to 'restore'
    if (currentScene)
    {
      rememberedSceneMap.set(action.id, {
        previousScene: currentScene,
        switchedToScene: targetScene
      });
    }

    await obsClient.setCurrentProgramScene(targetScene);
    return {
      skipped: false,
      message: `Switched OBS scene from "${currentScene}" to "${targetScene}"`
    };
  },

  obs_source_filter: async (action, trigger) =>
  {
    const mode = (trigger === 'open') ? action.onOpen : action.onClose;
    if (!mode || mode === 'none')
    {
      return { skipped: true, reason: `No filter action configured for ${trigger}` };
    }

    const enabled = (mode === 'enable');
    const result = await obsClient.setSourceFilterEnabled(action.sourceName, action.filterName, enabled);
    return {
      skipped: false,
      message: `${enabled ? 'Enabled' : 'Disabled'} filter "${action.filterName}" on "${action.sourceName}"`,
      result
    };
  },

  obs_audio_mute: async (action, trigger) =>
  {
    const mode = (trigger === 'open') ? action.onOpen : action.onClose;
    if (!mode || mode === 'none')
    {
      return { skipped: true, reason: `No audio action configured for ${trigger}` };
    }

    const muted = (mode === 'mute');
    const result = await obsClient.setInputMute(action.inputName, muted);
    return {
      skipped: false,
      message: `${muted ? 'Muted' : 'Unmuted'} "${action.inputName}"`,
      result
    };
  },

  http_webhook: async (action, trigger, context = {}) =>
  {
    const rawUrl = (trigger === 'open') ? action.openUrl : action.closeUrl;
    if (!rawUrl)
    {
      return { skipped: true, reason: `No webhook URL configured for ${trigger}` };
    }

    const resolvedUrl = applyTemplatePlaceholders(rawUrl, trigger, context);
    if (!isValidHttpUrl(resolvedUrl))
    {
      throw new Error(`Invalid webhook URL: ${resolvedUrl}`);
    }

    const method = action.method || 'POST';
    const rawBody = (trigger === 'open') ? action.openBody : action.closeBody;
    const headers = {};
    let body;

    if (method !== 'GET')
    {
      const resolvedBody = applyTemplatePlaceholders(rawBody || '', trigger, context).trim();
      if (resolvedBody)
      {
        body = resolvedBody;
        if (resolvedBody.startsWith('{') || resolvedBody.startsWith('['))
        {
          headers['Content-Type'] = 'application/json';
        }
        else
        {
          headers['Content-Type'] = 'text/plain; charset=utf-8';
        }
      }
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), HTTP_TIMEOUT_MS);
    try
    {
      const res = await fetch(resolvedUrl, {
        method,
        headers,
        body,
        signal: controller.signal
      });
      if (!res.ok)
      {
        throw new Error(`HTTP ${res.status} ${res.statusText || ''}`.trim());
      }
      return {
        skipped: false,
        message: `Webhook ${method} ${resolvedUrl} -> HTTP ${res.status}`
      };
    }
    finally
    {
      clearTimeout(timer);
    }
  }
};

export function isPresentationLive(state)
{
  return Boolean(state && state.status === 'live' && state.type && state.type !== 'none');
}

function matchesContentFilter(action, contentType)
{
  const filter = action.contentFilter || 'all';
  if (filter === 'all') return true;
  if (!contentType || contentType === 'none') return false;
  return filter === contentType;
}

async function runSingleAction(action, trigger, context = {})
{
  const handler = ACTION_HANDLERS[action.type];
  if (!handler)
  {
    return { skipped: true, reason: `Unknown action type: ${action.type}` };
  }
  return handler(action, trigger, context);
}

function cancelPendingTimer(actionId)
{
  const existingTimer = pendingActionTimers.get(actionId);
  if (existingTimer)
  {
    clearTimeout(existingTimer);
    pendingActionTimers.delete(actionId);
  }
}

/**
 * Trigger actions for a presentation lifecycle transition.
 * Runs asynchronously and never throws into the caller so slide projection stays instant.
 */
export function handlePresentationStateChange(prevState, nextState, rawActions)
{
  const actions = normalizePresentationActions(rawActions);
  if (actions.length === 0) return;

  const wasLive = isPresentationLive(prevState);
  const isLive = isPresentationLive(nextState);
  const prevType = wasLive ? String(prevState.type) : '';
  const nextType = isLive ? String(nextState.type) : '';

  // Case 1: Clear -> Live (Presentation Opened)
  if (!wasLive && isLive)
  {
    dispatchActions(actions, 'open', nextType, nextState);
    return;
  }

  // Case 2: Live -> Clear (Presentation Closed)
  if (wasLive && !isLive)
  {
    dispatchActions(actions, 'close', prevType, prevState);
    return;
  }

  // Case 3: Live -> Live, content type switched directly (e.g. Song -> Bible without Clear)
  // Only affects actions that have a specific contentFilter ('song' or 'bible')
  if (wasLive && isLive && prevType !== nextType)
  {
    const toClose = actions.filter(a => a.enabled && a.contentFilter !== 'all' && a.contentFilter === prevType);
    const toOpen = actions.filter(a => a.enabled && a.contentFilter !== 'all' && a.contentFilter === nextType);

    if (toClose.length > 0)
    {
      dispatchActions(toClose, 'close', prevType, prevState);
    }
    if (toOpen.length > 0)
    {
      dispatchActions(toOpen, 'open', nextType, nextState);
    }
  }
}

function dispatchActions(actions, trigger, contentType, state)
{
  const matching = actions.filter(a => a.enabled && matchesContentFilter(a, contentType));
  if (matching.length === 0) return;

  for (const action of matching)
  {
    // Always cancel any pending opposite timer for this action
    cancelPendingTimer(action.id);

    if (!actionHasTrigger(action, trigger)) continue;

    const delayMs = (trigger === 'open') ? (action.openDelayMs || 0) : (action.closeDelayMs || 0);
    const execute = () =>
    {
      pendingActionTimers.delete(action.id);
      Promise.resolve()
        .then(() => runSingleAction(action, trigger, { contentType, state }))
        .catch((err) =>
        {
          const msg = (err && err.message) ? err.message : String(err);
          console.warn(`[Actions] Failed "${action.name}" on ${trigger}: ${msg}`);
        });
    };

    if (delayMs > 0)
    {
      const timer = setTimeout(execute, delayMs);
      if (typeof timer.unref === 'function')
      {
        timer.unref();
      }
      pendingActionTimers.set(action.id, timer);
    }
    else
    {
      execute();
    }
  }
}

/**
 * Execute one action immediately for testing from Settings UI.
 */
export async function testPresentationAction(rawAction, trigger = 'open')
{
  const validTrigger = (trigger === 'close') ? 'close' : 'open';
  const normalizedList = normalizePresentationActions([rawAction]);
  if (normalizedList.length === 0)
  {
    throw new Error('Invalid action configuration — please check required fields');
  }

  const action = normalizedList[0];
  return runSingleAction(action, validTrigger, {
    isTest: true,
    contentType: action.contentFilter === 'all' ? 'song' : action.contentFilter,
    state: {
      type: action.contentFilter === 'all' ? 'song' : action.contentFilter,
      title: 'Test Slide',
      reference: 'Test Reference'
    }
  });
}
