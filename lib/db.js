import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { cleanBibleVerseText } from './bibleText.js';
import { readJsonFile, writeJsonFile } from './helpers.js';

/**
 * Verse View Server — SQLite Databases, Bible Cache & JSON Persistence Layer
 * Manages songs.db/sm.db, recents.db, read-only Bible DB connections,
 * data/config.json, data/queues.json, and data/version.json metadata.
 */
export function createDb({ dataDir, normalizePresentationActions })
{
  // ---------------------------------------------------------------------------
  // 1. Songs Database (songs.db / sm.db) - Read & Query existing data
  // ---------------------------------------------------------------------------
  const songsDbFileName = fs.existsSync(path.join(dataDir, 'songs.db'))
    ? 'songs.db'
    : 'sm.db';
  const smDbPath = path.join(dataDir, songsDbFileName);
  const smDb = new DatabaseSync(smDbPath);

  try
  {
    smDb.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    smDb.exec(`
      CREATE TABLE IF NOT EXISTS sm (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT,
        title2 TEXT,
        cat TEXT,
        font TEXT,
        font2 TEXT,
        key TEXT,
        notes TEXT,
        tags TEXT,
        lyrics TEXT,
        lyrics2 TEXT,
        slidelabels TEXT,
        writer TEXT,
        composer TEXT,
        singer TEXT,
        year INTEGER,
        language TEXT,
        source_name TEXT,
        source_slug TEXT,
        source_url TEXT,
        source_updated TEXT
      );
    `);

    // Safe idempotent migration for existing songs.db files (preserves all existing rows and IDs)
    const existingSmCols = new Set(
      smDb.prepare('PRAGMA table_info(sm)').all().map(col => col.name)
    );
    const newSmColumns = [
      ['slidelabels', 'TEXT'],
      ['writer', 'TEXT'],
      ['composer', 'TEXT'],
      ['singer', 'TEXT'],
      ['year', 'INTEGER'],
      ['language', 'TEXT'],
      ['source_name', 'TEXT'],
      ['source_slug', 'TEXT'],
      ['source_url', 'TEXT'],
      ['source_updated', 'TEXT']
    ];
    for (const [colName, colType] of newSmColumns)
    {
      if (!existingSmCols.has(colName))
      {
        smDb.exec(`ALTER TABLE sm ADD COLUMN ${colName} ${colType}`);
        console.log(`[Migration] Added column sm.${colName} (${colType})`);
      }
    }
  }
  catch (e)
  {
    console.error('[Migration] Warning initializing sm table:', e);
  }

  let stmtGetSongById = null;
  function getSongById(id)
  {
    if (!stmtGetSongById)
    {
      stmtGetSongById = smDb.prepare('SELECT id, name, title2, cat, font, font2, lyrics FROM sm WHERE id = ?');
    }
    return stmtGetSongById.get(id);
  }

  // ---------------------------------------------------------------------------
  // 1b. Recents Database (data/recents.db) - Historical Projection Logging
  // ---------------------------------------------------------------------------
  const recentsDbPath = path.join(dataDir, 'recents.db');
  const recentsDb = new DatabaseSync(recentsDbPath);

  try
  {
    recentsDb.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL;');
    recentsDb.exec(`
      CREATE TABLE IF NOT EXISTS recents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        item_type TEXT NOT NULL,
        song_id INTEGER,
        slide_index INTEGER DEFAULT 1,
        bible_version TEXT,
        book_num INTEGER,
        chapter_num INTEGER,
        verse_num INTEGER,
        created_at DATETIME DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_recents_created_at ON recents(created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_recents_song ON recents(item_type, song_id, slide_index, created_at);
      CREATE INDEX IF NOT EXISTS idx_recents_bible ON recents(item_type, bible_version, book_num, chapter_num, verse_num, created_at);
    `);
    // One-time startup prune of entries older than 60 days
    recentsDb.exec("DELETE FROM recents WHERE created_at < datetime('now', '-60 days');");
  }
  catch (e)
  {
    console.error('Error initializing recents.db:', e);
  }

  // ---------------------------------------------------------------------------
  // 2. Bible Versions Manager & Read-Only SQLite Database Connections
  // ---------------------------------------------------------------------------
  const bibleDbCache = new Map();
  const bibleStructureCache = new Map();

  function getBibleStructure(versionId)
  {
    if (bibleStructureCache.has(versionId))
    {
      return bibleStructureCache.get(versionId);
    }

    const db = getBibleDb(versionId);
    if (!db) return null;

    try
    {
      const rows = db.prepare(
        'SELECT bookNum, chNum, COUNT(verseNum) as verseCount FROM words GROUP BY bookNum, chNum ORDER BY bookNum, chNum'
      ).all();

      const bookMap = new Map();
      for (const r of rows)
      {
        if (!bookMap.has(r.bookNum))
        {
          bookMap.set(r.bookNum, []);
        }
        bookMap.get(r.bookNum).push(r.verseCount);
      }

      const structure = new Map();
      for (const [bNum, vCounts] of bookMap.entries())
      {
        structure.set(bNum, {
          chapterCount: vCounts.length,
          verseCounts: vCounts
        });
      }

      bibleStructureCache.set(versionId, structure);
      return structure;
    }
    catch (err)
    {
      console.error(`Error calculating Bible structure for ${versionId}:`, err);
      return null;
    }
  }

  // ---------------------------------------------------------------------------
  // Settings Configuration Manager (data/config.json)
  // ---------------------------------------------------------------------------
  const configFilePath = path.join(dataDir, 'config.json');
  let cachedServerConfig = null;

  function getDefaultConfig()
  {
    const versions = getVersionMetadata();
    const defaultBibleFonts = {};
    for (const v of versions)
    {
      defaultBibleFonts[v.id] = v.selectedfont || 'Baloo Thambi';
    }
    return {
      fontMapping: {
        bible: defaultBibleFonts,
        songOverrides: {}
      },
      secondaryBibleVersion: '',
      presentationActions: []
    };
  }

  function loadConfig()
  {
    try
    {
      const parsed = readJsonFile(configFilePath);
      if (parsed && typeof parsed === 'object')
      {
        if (!parsed.fontMapping) parsed.fontMapping = {};
        if (!parsed.fontMapping.bible) parsed.fontMapping.bible = {};
        if (!parsed.fontMapping.songOverrides) parsed.fontMapping.songOverrides = {};
        if (typeof parsed.secondaryBibleVersion !== 'string') parsed.secondaryBibleVersion = '';
        parsed.presentationActions = normalizePresentationActions(parsed.presentationActions);
        cachedServerConfig = parsed;
        return parsed;
      }
    }
    catch (err)
    {
      console.error('Error reading config.json:', err);
    }
    const def = getDefaultConfig();
    saveConfig(def);
    return def;
  }

  function getCachedConfig()
  {
    if (!cachedServerConfig)
    {
      return loadConfig();
    }
    return cachedServerConfig;
  }

  function saveConfig(config)
  {
    try
    {
      writeJsonFile(configFilePath, config);
      cachedServerConfig = config;
      return true;
    }
    catch (err)
    {
      console.error('Error saving config.json:', err);
      return false;
    }
  }

  // ---------------------------------------------------------------------------
  // Multi-Playlist Service Queue Persistence (data/queues.json)
  // ---------------------------------------------------------------------------
  const queuesFilePath = path.join(dataDir, 'queues.json');
  let cachedQueuesData = null;

  function generateQueueId(prefix = 'q')
  {
    return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  function normalizeQueueItem(raw)
  {
    if (!raw || typeof raw !== 'object') return null;
    const type = raw.type === 'bible' ? 'bible' : (raw.type === 'song' ? 'song' : null);
    if (!type) return null;

    const id = (typeof raw.id === 'string' && raw.id.trim()) ? raw.id.trim() : generateQueueId('qi');

    if (type === 'song')
    {
      const songId = Number(raw.songId);
      if (!Number.isFinite(songId) || songId <= 0) return null;
      return {
        id,
        type: 'song',
        songId,
        title: String(raw.title || `Song #${songId}`).trim().slice(0, 200),
        subtitle: String(raw.subtitle || raw.snippet || '').trim().slice(0, 200),
        font: String(raw.font || '').trim().slice(0, 100),
        addedAt: Number(raw.addedAt) || Date.now()
      };
    }

    const v = raw.verseInfo || {};
    const bookNum = Number(v.bookNum);
    const chNum = Number(v.chNum);
    const verseNum = Number(v.verseNum);
    const versionId = String(v.versionId || v.version || 'tamil').trim();
    if (!Number.isFinite(bookNum) || !Number.isFinite(chNum) || !Number.isFinite(verseNum)) return null;

    return {
      id,
      type: 'bible',
      title: String(raw.title || raw.reference || `Book ${bookNum} ${chNum}:${verseNum}`).trim().slice(0, 200),
      subtitle: String(raw.subtitle || raw.snippet || '').trim().slice(0, 240),
      versionName: String(raw.versionName || versionId).trim().slice(0, 120),
      verseInfo: {
        version: versionId,
        versionId: versionId,
        bookNum,
        chNum,
        verseNum
      },
      addedAt: Number(raw.addedAt) || Date.now()
    };
  }

  function normalizeQueuesData(raw)
  {
    const playlists = [];
    const seenIds = new Set();

    if (raw && Array.isArray(raw.playlists))
    {
      for (const pl of raw.playlists)
      {
        if (!pl || typeof pl !== 'object') continue;
        let id = (typeof pl.id === 'string' && pl.id.trim()) ? pl.id.trim() : generateQueueId('pl');
        if (seenIds.has(id)) id = generateQueueId('pl');
        seenIds.add(id);

        const name = String(pl.name || 'Untitled Queue').trim().slice(0, 80) || 'Untitled Queue';
        const items = Array.isArray(pl.items)
          ? pl.items.map(normalizeQueueItem).filter(Boolean)
          : [];

        playlists.push({
          id,
          name,
          updatedAt: Number(pl.updatedAt) || Date.now(),
          items
        });
      }
    }

    if (playlists.length === 0)
    {
      playlists.push({
        id: 'default',
        name: 'Service Queue',
        updatedAt: Date.now(),
        items: []
      });
    }

    const requestedActive = (raw && typeof raw.activePlaylistId === 'string') ? raw.activePlaylistId : '';
    const activePlaylistId = playlists.some(p => p.id === requestedActive)
      ? requestedActive
      : playlists[0].id;

    return {
      activePlaylistId,
      playlists
    };
  }

  function loadQueues()
  {
    if (cachedQueuesData) return cachedQueuesData;
    try
    {
      const parsed = readJsonFile(queuesFilePath);
      if (parsed !== undefined)
      {
        cachedQueuesData = normalizeQueuesData(parsed);
        return cachedQueuesData;
      }
    }
    catch (err)
    {
      console.error('Error reading queues.json:', err);
    }
    cachedQueuesData = normalizeQueuesData(null);
    saveQueues(cachedQueuesData);
    return cachedQueuesData;
  }

  function saveQueues(data)
  {
    const normalized = normalizeQueuesData(data);
    try
    {
      writeJsonFile(queuesFilePath, normalized);
      cachedQueuesData = normalized;
      return true;
    }
    catch (err)
    {
      console.error('Error saving queues.json:', err);
      return false;
    }
  }

  function getQueuesSnapshot()
  {
    return loadQueues();
  }

  function getDistinctSongFonts()
  {
    try
    {
      const rows = smDb.prepare(`
        SELECT DISTINCT font 
        FROM sm 
        WHERE font IS NOT NULL AND TRIM(font) != '' 
        ORDER BY font COLLATE NOCASE ASC
      `).all();
      return rows.map(r => r.font.trim()).filter(Boolean);
    }
    catch (err)
    {
      console.error('Error querying distinct song fonts:', err);
      return ['Baloo Thambi', 'Bamini', 'Tamil Bible', 'Tamil-Ananthi', 'Mukta Malar', 'Latha', 'Arial'];
    }
  }

  let cachedVersionMetadata = null;

  function invalidateVersionMetadata()
  {
    cachedVersionMetadata = null;
  }

  function getVersionMetadata(forceReload = false)
  {
    if (cachedVersionMetadata && !forceReload)
    {
      return cachedVersionMetadata;
    }
    const versionFile = path.join(dataDir, 'version.json');
    try
    {
      const raw = readJsonFile(versionFile);
      if (raw === undefined) return [];
      const list = raw.version || raw.versions || [];
      let bibleFontMap = {};
      try
      {
        const parsedCfg = readJsonFile(configFilePath);
        if (parsedCfg !== undefined)
        {
          bibleFontMap = (parsedCfg && parsedCfg.fontMapping && parsedCfg.fontMapping.bible) || {};
        }
      }
      catch (e) {}

      cachedVersionMetadata = list.map((item, idx) =>
      {
        const file = item.file || item.dbFile || `${item.id || 'bible'}.db`;
        const id = item.id || file.replace(/\.db$/i, '');
        const dbExists = fs.existsSync(path.join(dataDir, file));
        const booknames = item.booknames || item.books || [];
        const configuredFont = bibleFontMap[id] || item.selectedfont || 'Arial';
        return {
          id,
          name: item.name || `Version ${idx + 1}`,
          file,
          dbFile: file,
          books: booknames,
          booknames: booknames,
          selectedfont: configuredFont,
          defaultfont: item.selectedfont || 'Arial',
          copyright: item.copyright || '',
          left2right: item.left2right !== undefined ? item.left2right : true,
          available: dbExists
        };
      });
      return cachedVersionMetadata;
    }
    catch (err)
    {
      console.error('Error reading version.json:', err);
      return [];
    }
  }

  // ---------------------------------------------------------------------------
  // High-Speed Direct Verse Lookup & Prepared Statement Engine
  // ---------------------------------------------------------------------------
  const bibleVerseStmtCache = new Map();
  function getBibleVerseStmt(db)
  {
    let stmt = bibleVerseStmtCache.get(db);
    if (!stmt)
    {
      stmt = db.prepare('SELECT word FROM words WHERE bookNum = ? AND chNum = ? AND verseNum = ?');
      bibleVerseStmtCache.set(db, stmt);
    }
    return stmt;
  }

  function getVerseFromMemory(versionId = 'tamil_ovr', bookNum, chNum, verseNum)
  {
    const targetId = (versionId || 'tamil_ovr').replace(/\.db$/i, '').trim();
    const db = getBibleDb(targetId);
    if (!db) return null;
    try
    {
      const stmt = getBibleVerseStmt(db);
      const row = stmt.get(Number(bookNum) || 1, Number(chNum) || 1, Number(verseNum) || 1);
      if (row && row.word)
      {
        return { word: cleanBibleVerseText(row.word, targetId) };
      }
    }
    catch (e)
    {
      console.error(`Error querying verse coordinate (${bookNum}:${chNum}:${verseNum}) from ${targetId}:`, e);
    }
    return null;
  }

  function getChapterMaxVerseFromMemory(versionId = 'tamil_ovr', bookNum, chNum)
  {
    const targetId = (versionId || 'tamil_ovr').replace(/\.db$/i, '').trim();
    const struct = getBibleStructure(targetId);
    if (struct)
    {
      const bInfo = struct.get(Number(bookNum) || 1);
      if (bInfo && Array.isArray(bInfo.verseCounts))
      {
        return bInfo.verseCounts[(Number(chNum) || 1) - 1] || null;
      }
    }
    return null;
  }

  function getBibleDb(versionIdOrFile)
  {
    if (!versionIdOrFile || typeof versionIdOrFile !== 'string') return null;
    const cleanId = path.basename(versionIdOrFile).replace(/\.db$/i, '').trim();
    const versions = getVersionMetadata();
    const matched = versions.find(
      v => v.id === cleanId || v.file === `${cleanId}.db` || v.file === cleanId
    );
    if (!matched)
    {
      return null;
    }

    const targetFile = matched.file.endsWith('.db') ? matched.file : `${matched.file}.db`;
    const dbPath = path.join(dataDir, targetFile);
    if (!fs.existsSync(dbPath))
    {
      return null;
    }

    if (!bibleDbCache.has(targetFile))
    {
      try
      {
        // Strictly read-only connection without modifying the database or creating sidecar files
        const db = new DatabaseSync(dbPath, { readOnly: true });
        try
        {
          db.exec('PRAGMA query_only = ON;');
        }
        catch (pErr) {}
        bibleDbCache.set(targetFile, db);
      }
      catch (err)
      {
        console.error(`Error opening Bible DB ${targetFile}:`, err);
        return null;
      }
    }

    return bibleDbCache.get(targetFile);
  }

  return {
    songsDbFileName,
    smDbPath,
    smDb,
    recentsDbPath,
    recentsDb,
    configFilePath,
    queuesFilePath,
    getSongById,
    getBibleStructure,
    getDefaultConfig,
    loadConfig,
    getCachedConfig,
    saveConfig,
    generateQueueId,
    normalizeQueueItem,
    normalizeQueuesData,
    loadQueues,
    saveQueues,
    getQueuesSnapshot,
    getDistinctSongFonts,
    getVersionMetadata,
    invalidateVersionMetadata,
    getBibleVerseStmt,
    getVerseFromMemory,
    getChapterMaxVerseFromMemory,
    getBibleDb
  };
}
