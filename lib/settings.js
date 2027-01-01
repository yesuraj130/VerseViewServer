import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { obsClient } from './obsClient.js';
import { normalizePresentationActions, testPresentationAction } from './presentationActions.js';

/**
 * Verse View Server — Application Settings, Service Queues, OBS & Root config.js API
 */
export function createSettings({
  app,
  baseDir,
  io,
  loadConfig,
  saveConfig,
  getVersionMetadata,
  invalidateVersionMetadata,
  getDistinctSongFonts,
  generateQueueId,
  normalizeQueueItem,
  loadQueues,
  saveQueues,
  getQueuesSnapshot,
  getCurrentState,
  setCurrentState,
  resolveLiveState,
  broadcastState
})
{
  function broadcastQueues()
  {
    if (io)
    {
      io.emit('queues:update', getQueuesSnapshot());
    }
  }

  // ---------------------------------------------------------------------------
  // Root Application Configuration API (config.js -> GET /api/appconfig)
  // ---------------------------------------------------------------------------
  const appConfigFilePath = path.join(baseDir, 'config.js');
  let cachedAppConfig = null;
  let cachedAppConfigMtime = 0;

  function normalizeExternalTabs(rawTabs)
  {
    if (!Array.isArray(rawTabs)) return [];
    const seenIds = new Set();
    const normalized = [];

    for (let i = 0; i < rawTabs.length; i++)
    {
      const item = rawTabs[i];
      if (!item || typeof item !== 'object') continue;
      const name = typeof item.name === 'string' ? item.name.trim() : '';
      const url = typeof item.url === 'string' ? item.url.trim() : '';
      if (!name || !url) continue;

      let id = typeof item.id === 'string' ? item.id.trim() : '';
      if (!id)
      {
        id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || `tab-${i + 1}`;
      }
      // Ensure unique id
      let uniqueId = id;
      let suffix = 2;
      while (seenIds.has(uniqueId))
      {
        uniqueId = `${id}-${suffix++}`;
      }
      seenIds.add(uniqueId);

      normalized.push({
        id: uniqueId,
        name,
        url,
        enabledByDefault: item.enabledByDefault !== false
      });
    }

    return normalized;
  }

  async function loadAppConfig()
  {
    try
    {
      if (!fs.existsSync(appConfigFilePath))
      {
        cachedAppConfig = { externalTabs: [] };
        cachedAppConfigMtime = 0;
        await obsClient.configure(null);
        return cachedAppConfig;
      }

      const stat = fs.statSync(appConfigFilePath);
      if (cachedAppConfig && stat.mtimeMs === cachedAppConfigMtime)
      {
        return cachedAppConfig;
      }

      const moduleUrl = `${pathToFileURL(appConfigFilePath).href}?t=${stat.mtimeMs}`;
      const mod = await import(moduleUrl);
      const raw = (mod && mod.default && typeof mod.default === 'object') ? mod.default : {};

      // Configure server-only OBS WebSocket client without exposing obs credentials to HTTP clients
      await obsClient.configure(raw.obs);

      const { obs: _serverOnlyObs, ...publicConfig } = raw;
      cachedAppConfig = {
        ...publicConfig,
        externalTabs: normalizeExternalTabs(raw.externalTabs)
      };
      cachedAppConfigMtime = stat.mtimeMs;
      return cachedAppConfig;
    }
    catch (err)
    {
      console.error('Error loading root config.js:', err);
      return cachedAppConfig || { externalTabs: [] };
    }
  }

  function registerSettingsRoutes()
  {
    // -------------------------------------------------------------------------
    // Application Settings & Font Mapper API
    // -------------------------------------------------------------------------
    app.get('/api/settings', (req, res) =>
    {
      try
      {
        const config = loadConfig();
        const versions = getVersionMetadata(true);
        const detectedSongFonts = getDistinctSongFonts();
        res.json({
          config,
          fontMapping: config.fontMapping || { bible: {}, songOverrides: {} },
          presentationActions: config.presentationActions || [],
          bibleVersions: versions.map(v => ({
            id: v.id,
            name: v.name,
            file: v.file,
            defaultFont: v.defaultfont || v.selectedfont || 'Baloo Thambi',
            configuredFont: (config.fontMapping?.bible && config.fontMapping.bible[v.id]) || v.selectedfont || 'Baloo Thambi',
            available: v.available
          })),
          detectedSongFonts
        });
      }
      catch (err)
      {
        console.error('Error fetching settings:', err);
        res.status(500).json({ error: err.message });
      }
    });

    app.post('/api/settings', (req, res) =>
    {
      try
      {
        const { fontMapping, presentationActions, secondaryBibleVersion, fadeDurationMs, crossfadeDurationMs } = req.body || {};
        const currentConfig = loadConfig();
        const prevSecondaryBible = currentConfig.secondaryBibleVersion || '';
        if (fontMapping && typeof fontMapping === 'object')
        {
          currentConfig.fontMapping = {
            bible: (fontMapping.bible && typeof fontMapping.bible === 'object') ? fontMapping.bible : {},
            songOverrides: (fontMapping.songOverrides && typeof fontMapping.songOverrides === 'object') ? fontMapping.songOverrides : {}
          };
        }
        if (Array.isArray(presentationActions))
        {
          currentConfig.presentationActions = normalizePresentationActions(presentationActions);
        }
        if (typeof secondaryBibleVersion === 'string')
        {
          currentConfig.secondaryBibleVersion = secondaryBibleVersion.trim();
        }
        if (fadeDurationMs !== undefined)
        {
          const parsedMs = Number(fadeDurationMs);
          if (!Number.isFinite(parsedMs))
          {
            return res.status(400).json({ error: 'Invalid fadeDurationMs value' });
          }
          currentConfig.fadeDurationMs = Math.max(0, Math.min(5000, Math.round(parsedMs)));
        }
        if (crossfadeDurationMs !== undefined)
        {
          const parsedCrossMs = Number(crossfadeDurationMs);
          if (!Number.isFinite(parsedCrossMs))
          {
            return res.status(400).json({ error: 'Invalid crossfadeDurationMs value' });
          }
          currentConfig.crossfadeDurationMs = Math.max(0, Math.min(5000, Math.round(parsedCrossMs)));
        }
        const saved = saveConfig(currentConfig);
        if (!saved)
        {
          return res.status(500).json({ error: 'Failed to write config.json' });
        }
        // Invalidate cached version metadata so updated bible fonts reflect
        invalidateVersionMetadata();
        if (io)
        {
          io.emit('settings:changed', { config: currentConfig });
        }
        // If a Bible verse is currently live and secondary Bible setting or font changed, refresh live state immediately
        const currentState = getCurrentState();
        if (
          currentState &&
          currentState.status === 'live' &&
          currentState.type === 'bible' &&
          currentState.verseInfo &&
          (prevSecondaryBible !== (currentConfig.secondaryBibleVersion || '') || fontMapping)
        )
        {
          setCurrentState(resolveLiveState({
            type: 'bible',
            verseInfo: currentState.verseInfo
          }));
          broadcastState({ skipRecent: true });
        }
        res.json({ success: true, config: currentConfig });
      }
      catch (err)
      {
        console.error('Error saving settings:', err);
        res.status(500).json({ error: err.message });
      }
    });

    // Multi-Playlist Service Queue API (data/queues.json)
    app.get('/api/queues', (req, res) =>
    {
      try
      {
        res.setHeader('Cache-Control', 'no-store');
        res.json(getQueuesSnapshot());
      }
      catch (err)
      {
        res.status(500).json({ error: err.message });
      }
    });

    app.post('/api/queues/playlist', (req, res) =>
    {
      try
      {
        const { action, playlistId, name } = req.body || {};
        const data = loadQueues();

        if (action === 'create')
        {
          const cleanName = String(name || '').trim().slice(0, 80);
          if (!cleanName) return res.status(400).json({ error: 'Playlist name is required' });
          const newPlaylist = {
            id: generateQueueId('pl'),
            name: cleanName,
            updatedAt: Date.now(),
            items: []
          };
          data.playlists.push(newPlaylist);
          data.activePlaylistId = newPlaylist.id;
          saveQueues(data);
          broadcastQueues();
          return res.json({ success: true, playlist: newPlaylist, queues: getQueuesSnapshot() });
        }

        if (action === 'select')
        {
          const found = data.playlists.find(p => p.id === playlistId);
          if (!found) return res.status(404).json({ error: 'Playlist not found' });
          data.activePlaylistId = found.id;
          saveQueues(data);
          broadcastQueues();
          return res.json({ success: true, queues: getQueuesSnapshot() });
        }

        if (action === 'rename')
        {
          const cleanName = String(name || '').trim().slice(0, 80);
          if (!cleanName) return res.status(400).json({ error: 'Playlist name is required' });
          const found = data.playlists.find(p => p.id === playlistId);
          if (!found) return res.status(404).json({ error: 'Playlist not found' });
          found.name = cleanName;
          found.updatedAt = Date.now();
          saveQueues(data);
          broadcastQueues();
          return res.json({ success: true, playlist: found, queues: getQueuesSnapshot() });
        }

        if (action === 'clear')
        {
          const found = data.playlists.find(p => p.id === (playlistId || data.activePlaylistId));
          if (!found) return res.status(404).json({ error: 'Playlist not found' });
          found.items = [];
          found.updatedAt = Date.now();
          saveQueues(data);
          broadcastQueues();
          return res.json({ success: true, queues: getQueuesSnapshot() });
        }

        if (action === 'delete')
        {
          const idx = data.playlists.findIndex(p => p.id === playlistId);
          if (idx === -1) return res.status(404).json({ error: 'Playlist not found' });
          data.playlists.splice(idx, 1);
          if (data.playlists.length === 0)
          {
            data.playlists.push({
              id: 'default',
              name: 'Service Queue',
              updatedAt: Date.now(),
              items: []
            });
          }
          if (!data.playlists.some(p => p.id === data.activePlaylistId))
          {
            data.activePlaylistId = data.playlists[0].id;
          }
          saveQueues(data);
          broadcastQueues();
          return res.json({ success: true, queues: getQueuesSnapshot() });
        }

        return res.status(400).json({ error: 'Invalid playlist action' });
      }
      catch (err)
      {
        console.error('Error updating queue playlists:', err);
        res.status(500).json({ error: err.message });
      }
    });

    app.post('/api/queues/items', (req, res) =>
    {
      try
      {
        const { action, playlistId, item, itemId, direction } = req.body || {};
        const data = loadQueues();
        const targetPlaylist = data.playlists.find(p => p.id === (playlistId || data.activePlaylistId)) || data.playlists[0];
        if (!targetPlaylist) return res.status(404).json({ error: 'Playlist not found' });

        if (action === 'add')
        {
          const normalized = normalizeQueueItem(item);
          if (!normalized) return res.status(400).json({ error: 'Invalid queue item' });
          targetPlaylist.items.push(normalized);
          targetPlaylist.updatedAt = Date.now();
          saveQueues(data);
          broadcastQueues();
          return res.json({ success: true, item: normalized, playlistName: targetPlaylist.name, queues: getQueuesSnapshot() });
        }

        if (action === 'remove')
        {
          const idx = targetPlaylist.items.findIndex(x => x.id === itemId);
          if (idx === -1) return res.status(404).json({ error: 'Queue item not found' });
          targetPlaylist.items.splice(idx, 1);
          targetPlaylist.updatedAt = Date.now();
          saveQueues(data);
          broadcastQueues();
          return res.json({ success: true, queues: getQueuesSnapshot() });
        }

        if (action === 'move')
        {
          const idx = targetPlaylist.items.findIndex(x => x.id === itemId);
          if (idx === -1) return res.status(404).json({ error: 'Queue item not found' });
          const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
          if (targetIdx >= 0 && targetIdx < targetPlaylist.items.length)
          {
            const [moved] = targetPlaylist.items.splice(idx, 1);
            targetPlaylist.items.splice(targetIdx, 0, moved);
            targetPlaylist.updatedAt = Date.now();
            saveQueues(data);
            broadcastQueues();
          }
          return res.json({ success: true, queues: getQueuesSnapshot() });
        }

        return res.status(400).json({ error: 'Invalid queue item action' });
      }
      catch (err)
      {
        console.error('Error updating queue items:', err);
        res.status(500).json({ error: err.message });
      }
    });

    // OBS Status, Scene/Source Picker & Presentation Action Test Endpoints
    // (OBS IP, port, and password are kept strictly server-side in config.js)
    app.get('/api/obs/status', async (req, res) =>
    {
      try
      {
        await loadAppConfig();
        res.setHeader('Cache-Control', 'no-store');
        res.json(obsClient.getStatus());
      }
      catch (err)
      {
        res.status(500).json({ error: err.message });
      }
    });

    app.post('/api/obs/reconnect', async (req, res) =>
    {
      try
      {
        await loadAppConfig();
        const status = await obsClient.reconnectNow();
        res.json(status);
      }
      catch (err)
      {
        res.status(500).json({ error: err.message });
      }
    });

    app.get('/api/obs/scenes', async (req, res) =>
    {
      try
      {
        await loadAppConfig();
        const data = await obsClient.getScenes();
        res.setHeader('Cache-Control', 'no-store');
        res.json(data);
      }
      catch (err)
      {
        res.status(503).json({
          error: err.message || 'Unable to load OBS scenes',
          status: obsClient.getStatus()
        });
      }
    });

    app.get('/api/obs/sources', async (req, res) =>
    {
      try
      {
        const sceneName = typeof req.query.scene === 'string' ? req.query.scene.trim() : '';
        if (!sceneName)
        {
          return res.status(400).json({ error: 'Missing required scene query parameter' });
        }
        await loadAppConfig();
        const items = await obsClient.getSceneItems(sceneName);
        res.setHeader('Cache-Control', 'no-store');
        res.json({ sceneName, items });
      }
      catch (err)
      {
        res.status(503).json({
          error: err.message || 'Unable to load OBS sources',
          status: obsClient.getStatus()
        });
      }
    });

    app.get('/api/obs/inputs', async (req, res) =>
    {
      try
      {
        await loadAppConfig();
        const inputs = await obsClient.getInputs();
        res.setHeader('Cache-Control', 'no-store');
        res.json({ inputs });
      }
      catch (err)
      {
        res.status(503).json({
          error: err.message || 'Unable to load OBS inputs',
          status: obsClient.getStatus()
        });
      }
    });

    app.get('/api/obs/filters', async (req, res) =>
    {
      try
      {
        const sourceName = typeof req.query.source === 'string' ? req.query.source.trim() : '';
        if (!sourceName)
        {
          return res.status(400).json({ error: 'Missing required source query parameter' });
        }
        await loadAppConfig();
        const filters = await obsClient.getSourceFilters(sourceName);
        res.setHeader('Cache-Control', 'no-store');
        res.json({ sourceName, filters });
      }
      catch (err)
      {
        res.status(503).json({
          error: err.message || 'Unable to load OBS filters',
          status: obsClient.getStatus()
        });
      }
    });

    app.post('/api/actions/test', async (req, res) =>
    {
      try
      {
        const { action, trigger } = req.body || {};
        if (!action || typeof action !== 'object')
        {
          return res.status(400).json({ error: 'Missing action payload' });
        }
        await loadAppConfig();
        const result = await testPresentationAction(action, trigger);
        res.json({ success: true, ...result });
      }
      catch (err)
      {
        res.status(500).json({ success: false, error: err.message || 'Action test failed' });
      }
    });

    app.get('/api/fonts/songs-detected', (req, res) =>
    {
      try
      {
        const detected = getDistinctSongFonts();
        res.json({ fonts: detected });
      }
      catch (err)
      {
        res.status(500).json({ error: err.message });
      }
    });

    app.get('/api/appconfig', async (req, res) =>
    {
      try
      {
        const appConfig = await loadAppConfig();
        res.setHeader('Cache-Control', 'no-store');
        res.json(appConfig);
      }
      catch (err)
      {
        console.error('Error serving /api/appconfig:', err);
        res.status(500).json({ error: err.message });
      }
    });
  }

  return {
    broadcastQueues,
    loadAppConfig,
    registerSettingsRoutes
  };
}
