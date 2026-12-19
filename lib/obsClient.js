import OBSWebSocket from './obs-websocket-js.js';

/**
 * Verse View Server — Fault-Isolated OBS WebSocket v5 Client
 *
 * Connects to OBS Studio using the single-file obs-websocket-js library.
 * Configured strictly server-side from config.js (credentials are never
 * exposed to clients). Automatically reconnects in the background when OBS
 * starts later or restarts mid-service.
 */

const MIN_RECONNECT_DELAY_MS = 2000;
const MAX_RECONNECT_DELAY_MS = 15000;

class ObsClientManager
{
  constructor()
  {
    this.obs = new OBSWebSocket();
    this.config = {
      enabled: false,
      ip: '127.0.0.1',
      port: 4455,
      password: ''
    };
    this.connected = false;
    this.connecting = false;
    this.lastError = '';
    this.lastConnectedAt = null;
    this.obsVersion = '';
    this.rpcVersion = null;
    this.reconnectTimer = null;
    this.reconnectDelayMs = MIN_RECONNECT_DELAY_MS;
    this.hasLoggedOffline = false;
    this.generation = 0;
    this.sceneChangeListeners = new Set();

    this.obs.on('ConnectionClosed', (err) =>
    {
      const wasConnected = this.connected;
      this.connected = false;
      this.connecting = false;

      if (wasConnected)
      {
        const reason = (err && err.message) ? ` (${err.message})` : '';
        console.warn(`[OBS] Connection closed${reason}. Will auto-reconnect in background.`);
        this.lastError = (err && err.message) ? err.message : 'Connection closed';
        this.hasLoggedOffline = true;
      }

      if (this.config.enabled)
      {
        this.scheduleReconnect();
      }
    });

    this.obs.on('ConnectionError', (err) =>
    {
      if (err && err.message)
      {
        this.lastError = err.message;
      }
    });

    this.obs.on('CurrentProgramSceneChanged', (data) =>
    {
      const sceneName = (data && typeof data.sceneName === 'string') ? data.sceneName : '';
      if (!sceneName) return;
      for (const listener of this.sceneChangeListeners)
      {
        try
        {
          listener(sceneName);
        }
        catch (err)
        {
          console.warn('[OBS] Scene change listener error:', err);
        }
      }
    });
  }

  onProgramSceneChanged(listener)
  {
    if (typeof listener !== 'function') return () => {};
    this.sceneChangeListeners.add(listener);
    return () => this.sceneChangeListeners.delete(listener);
  }

  normalizeConfig(raw)
  {
    const src = (raw && typeof raw === 'object') ? raw : {};
    const enabled = Boolean(src.enabled);
    const ip = (typeof src.ip === 'string' && src.ip.trim()) ? src.ip.trim() : '127.0.0.1';
    const parsedPort = parseInt(src.port, 10);
    const port = (Number.isFinite(parsedPort) && parsedPort > 0 && parsedPort <= 65535) ? parsedPort : 4455;
    const password = (typeof src.password === 'string') ? src.password : '';
    return { enabled, ip, port, password };
  }

  isSameConfig(a, b)
  {
    return a.enabled === b.enabled
      && a.ip === b.ip
      && a.port === b.port
      && a.password === b.password;
  }

  async configure(rawObsConfig)
  {
    const nextConfig = this.normalizeConfig(rawObsConfig);
    const changed = !this.isSameConfig(this.config, nextConfig);
    this.config = nextConfig;

    if (!this.config.enabled)
    {
      this.generation++;
      this.clearReconnectTimer();
      this.lastError = '';
      this.hasLoggedOffline = false;
      await this.safeDisconnect();
      return;
    }

    if (changed)
    {
      this.generation++;
      this.clearReconnectTimer();
      this.reconnectDelayMs = MIN_RECONNECT_DELAY_MS;
      this.hasLoggedOffline = false;
      await this.safeDisconnect();
      this.connectInternal(this.generation);
      return;
    }

    if (!this.connected && !this.connecting && !this.reconnectTimer)
    {
      this.connectInternal(this.generation);
    }
  }

  async reconnectNow()
  {
    if (!this.config.enabled)
    {
      return this.getStatus();
    }

    this.generation++;
    const gen = this.generation;
    this.clearReconnectTimer();
    this.reconnectDelayMs = MIN_RECONNECT_DELAY_MS;
    this.hasLoggedOffline = false;
    await this.safeDisconnect();
    await this.connectInternal(gen);
    return this.getStatus();
  }

  clearReconnectTimer()
  {
    if (this.reconnectTimer)
    {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  async safeDisconnect()
  {
    this.connected = false;
    this.connecting = false;
    try
    {
      await this.obs.disconnect();
    }
    catch (err)
    {
      // Ignore disconnect errors when already closed
    }
  }

  scheduleReconnect()
  {
    if (!this.config.enabled || this.reconnectTimer) return;

    const gen = this.generation;
    const delay = this.reconnectDelayMs;
    this.reconnectDelayMs = Math.min(MAX_RECONNECT_DELAY_MS, Math.round(this.reconnectDelayMs * 1.6));

    this.reconnectTimer = setTimeout(() =>
    {
      this.reconnectTimer = null;
      if (gen !== this.generation || !this.config.enabled) return;
      this.connectInternal(gen);
    }, delay);

    if (typeof this.reconnectTimer.unref === 'function')
    {
      this.reconnectTimer.unref();
    }
  }

  async connectInternal(gen)
  {
    if (!this.config.enabled || gen !== this.generation) return false;
    if (this.connecting || this.connected) return this.connected;

    this.connecting = true;
    const url = `ws://${this.config.ip}:${this.config.port}`;

    try
    {
      const helloInfo = await this.obs.connect(url, this.config.password || undefined, {
        rpcVersion: 1,
        eventSubscriptions: 4 // EventSubscription::Scenes (CurrentProgramSceneChanged)
      });

      if (gen !== this.generation || !this.config.enabled)
      {
        await this.safeDisconnect();
        return false;
      }

      this.connected = true;
      this.connecting = false;
      this.lastError = '';
      this.lastConnectedAt = Date.now();
      this.obsVersion = (helloInfo && helloInfo.obsWebSocketVersion) ? String(helloInfo.obsWebSocketVersion) : '';
      this.rpcVersion = (helloInfo && helloInfo.negotiatedRpcVersion) ? helloInfo.negotiatedRpcVersion : null;
      this.reconnectDelayMs = MIN_RECONNECT_DELAY_MS;
      this.hasLoggedOffline = false;

      console.log(`[OBS] Connected to OBS WebSocket v5 (${this.obsVersion || 'ready'})`);
      return true;
    }
    catch (err)
    {
      this.connected = false;
      this.connecting = false;
      const msg = (err && err.message) ? err.message : 'Unable to reach OBS WebSocket';
      this.lastError = msg;

      if (!this.hasLoggedOffline)
      {
        console.warn(`[OBS] Not connected (${msg}). Presentation remains unaffected; retrying in background.`);
        this.hasLoggedOffline = true;
      }

      if (gen === this.generation && this.config.enabled)
      {
        this.scheduleReconnect();
      }
      return false;
    }
  }

  isConnected()
  {
    return Boolean(this.config.enabled && this.connected && this.obs.identified);
  }

  /**
   * Public status payload for Settings UI.
   * Intentionally excludes IP, port, and password so credentials remain server-only.
   */
  getStatus()
  {
    return {
      enabled: this.config.enabled,
      connected: this.isConnected(),
      connecting: Boolean(this.connecting),
      lastError: this.lastError || '',
      lastConnectedAt: this.lastConnectedAt,
      obsVersion: this.obsVersion || ''
    };
  }

  async ensureConnected()
  {
    if (!this.config.enabled)
    {
      throw new Error('OBS integration is disabled in config.js');
    }
    if (this.isConnected()) return true;

    // One quick on-demand attempt if currently idle between retries
    if (!this.connecting)
    {
      this.clearReconnectTimer();
      await this.connectInternal(this.generation);
    }

    if (!this.isConnected())
    {
      throw new Error(this.lastError || 'OBS WebSocket is not connected');
    }
    return true;
  }

  async call(requestType, requestData = undefined)
  {
    await this.ensureConnected();
    return this.obs.call(requestType, requestData);
  }

  async getScenes()
  {
    const res = await this.call('GetSceneList');
    const rawScenes = Array.isArray(res && res.scenes) ? res.scenes : [];
    // OBS returns scenes bottom-to-top; reverse so dropdown matches OBS UI order
    const names = rawScenes
      .map(s => (s && typeof s.sceneName === 'string') ? s.sceneName : '')
      .filter(Boolean)
      .reverse();

    return {
      currentProgramSceneName: (res && res.currentProgramSceneName) || '',
      scenes: names
    };
  }

  async getSceneItems(sceneName)
  {
    if (!sceneName || typeof sceneName !== 'string')
    {
      return [];
    }

    const res = await this.call('GetSceneItemList', { sceneName });
    const rawItems = Array.isArray(res && res.sceneItems) ? res.sceneItems : [];
    const results = [];

    // Reverse to match top-to-bottom visual order in OBS Sources dock
    const ordered = [...rawItems].reverse();

    for (const item of ordered)
    {
      if (!item || typeof item.sourceName !== 'string') continue;

      results.push({
        sceneItemId: item.sceneItemId,
        sourceName: item.sourceName,
        sourceType: item.sourceType || '',
        inputKind: item.inputKind || '',
        isGroup: Boolean(item.isGroup),
        sceneItemEnabled: Boolean(item.sceneItemEnabled),
        parentSceneName: sceneName,
        groupName: ''
      });

      if (item.isGroup)
      {
        try
        {
          const groupRes = await this.call('GetGroupSceneItemList', { sceneName: item.sourceName });
          const groupItems = Array.isArray(groupRes && groupRes.sceneItems) ? [...groupRes.sceneItems].reverse() : [];
          for (const gItem of groupItems)
          {
            if (!gItem || typeof gItem.sourceName !== 'string') continue;
            results.push({
              sceneItemId: gItem.sceneItemId,
              sourceName: gItem.sourceName,
              sourceType: gItem.sourceType || '',
              inputKind: gItem.inputKind || '',
              isGroup: Boolean(gItem.isGroup),
              sceneItemEnabled: Boolean(gItem.sceneItemEnabled),
              parentSceneName: item.sourceName,
              groupName: item.sourceName
            });
          }
        }
        catch (gErr)
        {
          // Ignore group inspection error for this group
        }
      }
    }

    return results;
  }

  /**
   * Show or hide a specific source in a particular scene.
   * Supports both top-level scene items and sources nested inside an OBS Group.
   */
  async setSourceVisibility(sceneName, sourceName, visible)
  {
    const cleanScene = (typeof sceneName === 'string') ? sceneName.trim() : '';
    const cleanSource = (typeof sourceName === 'string') ? sourceName.trim() : '';

    if (!cleanScene || !cleanSource)
    {
      throw new Error('Scene name and source name are required');
    }

    await this.ensureConnected();

    // Fast path: direct lookup in the target scene
    try
    {
      const idRes = await this.obs.call('GetSceneItemId', {
        sceneName: cleanScene,
        sourceName: cleanSource
      });

      if (idRes && typeof idRes.sceneItemId === 'number')
      {
        await this.obs.call('SetSceneItemEnabled', {
          sceneName: cleanScene,
          sceneItemId: idRes.sceneItemId,
          sceneItemEnabled: Boolean(visible)
        });
        return {
          sceneName: cleanScene,
          sourceName: cleanSource,
          sceneItemId: idRes.sceneItemId,
          visible: Boolean(visible)
        };
      }
    }
    catch (directErr)
    {
      // Fall through to check groups inside the scene
    }

    // Fallback path: search nested groups inside the target scene
    const allItems = await this.getSceneItems(cleanScene);
    const matched = allItems.find(it => it.sourceName === cleanSource);
    if (!matched)
    {
      throw new Error(`Source "${cleanSource}" was not found in scene "${cleanScene}"`);
    }

    await this.obs.call('SetSceneItemEnabled', {
      sceneName: matched.parentSceneName,
      sceneItemId: matched.sceneItemId,
      sceneItemEnabled: Boolean(visible)
    });

    return {
      sceneName: cleanScene,
      parentSceneName: matched.parentSceneName,
      sourceName: cleanSource,
      sceneItemId: matched.sceneItemId,
      visible: Boolean(visible)
    };
  }

  async getCurrentProgramScene()
  {
    const res = await this.call('GetCurrentProgramScene');
    return (res && (res.currentProgramSceneName || res.sceneName)) || '';
  }

  async setCurrentProgramScene(sceneName)
  {
    const cleanScene = (typeof sceneName === 'string') ? sceneName.trim() : '';
    if (!cleanScene)
    {
      throw new Error('Scene name is required');
    }
    await this.call('SetCurrentProgramScene', { sceneName: cleanScene });
    return { sceneName: cleanScene };
  }

  async getInputs()
  {
    const res = await this.call('GetInputList');
    const rawInputs = Array.isArray(res && res.inputs) ? res.inputs : [];
    return rawInputs
      .filter(i => i && typeof i.inputName === 'string' && i.inputName.trim())
      .map(i => ({
        inputName: i.inputName,
        inputKind: i.inputKind || '',
        unversionedInputKind: i.unversionedInputKind || ''
      }));
  }

  async getSourceFilters(sourceName)
  {
    const cleanSource = (typeof sourceName === 'string') ? sourceName.trim() : '';
    if (!cleanSource) return [];
    const res = await this.call('GetSourceFilterList', { sourceName: cleanSource });
    const rawFilters = Array.isArray(res && res.filters) ? res.filters : [];
    return rawFilters
      .filter(f => f && typeof f.filterName === 'string' && f.filterName.trim())
      .map(f => ({
        filterName: f.filterName,
        filterKind: f.filterKind || '',
        filterEnabled: Boolean(f.filterEnabled)
      }));
  }

  async setSourceFilterEnabled(sourceName, filterName, enabled)
  {
    const cleanSource = (typeof sourceName === 'string') ? sourceName.trim() : '';
    const cleanFilter = (typeof filterName === 'string') ? filterName.trim() : '';
    if (!cleanSource || !cleanFilter)
    {
      throw new Error('Source name and filter name are required');
    }
    await this.call('SetSourceFilterEnabled', {
      sourceName: cleanSource,
      filterName: cleanFilter,
      filterEnabled: Boolean(enabled)
    });
    return {
      sourceName: cleanSource,
      filterName: cleanFilter,
      enabled: Boolean(enabled)
    };
  }

  async setInputMute(inputName, muted)
  {
    const cleanInput = (typeof inputName === 'string') ? inputName.trim() : '';
    if (!cleanInput)
    {
      throw new Error('Audio input name is required');
    }
    await this.call('SetInputMute', {
      inputName: cleanInput,
      inputMuted: Boolean(muted)
    });
    return {
      inputName: cleanInput,
      muted: Boolean(muted)
    };
  }
}

export const obsClient = new ObsClientManager();
export default obsClient;
