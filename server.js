import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { Worker } from 'node:worker_threads';
import compression from 'compression';
import { Server } from 'socket.io';
import { isTamilBibleFont, isKnownBaminiFont, baminiToUnicode } from './lib/bamini.js';
import * as songsCleaner from './lib/songsCleaner.js';
import { cleanBibleVerseText } from './lib/bibleText.js';
import { matchContiguousPhoneticPhrase, matchesQueryPhonetic, tokenizeText, getSoundKey, matchWithPrecomputedKeys, matchTokenInfosWithKeys, matchFlatTokenRange, buildTargetTokenInfos, compileQueryPattern } from './public/presenter/js/tamilPhonetic.js';
import { obsClient } from './lib/obsClient.js';
import { normalizePresentationActions, handlePresentationStateChange, testPresentationAction } from './lib/presentationActions.js';

const isBamini = (f) => isTamilBibleFont(f) || isKnownBaminiFont(f);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();

// High-Performance Compression for non-live HTTP responses (bypasses live state & small pings)
app.use(compression({
  filter: (req, res) =>
  {
    if (req.path === '/api/state' || req.path === '/healthz' || req.path === '/api/keepalive')
    {
      return false; // Never delay or buffer live projection state or pings
    }
    if (req.headers['x-no-compression'])
    {
      return false;
    }
    return compression.filter(req, res);
  },
  threshold: 1024 // Only compress text payloads >= 1 KB
}));

app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ extended: true, limit: '50mb' }));
const server = http.createServer(app);

// Dedicated Background Worker Thread for Offloading CPU-Heavy Search Operations
let searchWorker = null;
let searchRequestId = 0;
const pendingSearchRequests = new Map();

function initSearchWorker()
{
  try
  {
    const workerPath = path.join(__dirname, 'lib', 'searchWorker.js');
    if (!fs.existsSync(workerPath)) return;
    searchWorker = new Worker(workerPath);
    searchWorker.on('message', (msg) =>
    {
      if (!msg || typeof msg !== 'object') return;
      const handler = pendingSearchRequests.get(msg.id);
      if (handler)
      {
        pendingSearchRequests.delete(msg.id);
        clearTimeout(handler.timer);
        handler.resolve(msg);
      }
    });
    searchWorker.on('error', (err) =>
    {
      console.error('[Worker] Background search worker error:', err);
      try { searchWorker.terminate(); } catch (_) {}
      searchWorker = null;
      setTimeout(initSearchWorker, 1000);
    });
    searchWorker.on('exit', (code) =>
    {
      if (code !== 0)
      {
        console.warn(`[Worker] Search worker exited with code ${code}. Re-spawning worker...`);
        searchWorker = null;
        setTimeout(initSearchWorker, 1000);
      }
    });
    console.log('[Worker] Dedicated search worker thread active and ready');
  }
  catch (err)
  {
    console.warn('[Worker] Worker threads initialization skipped, using in-process search:', err);
    searchWorker = null;
  }
}

function executeWorkerBibleSearch({ query, versionId, fromBook, toBook, limit })
{
  if (!searchWorker) return null;
  const id = ++searchRequestId;
  return new Promise((resolve) =>
  {
    const timer = setTimeout(() =>
    {
      pendingSearchRequests.delete(id);
      resolve(null); // Worker timed out, seamlessly fall back to in-process
    }, 4000);

    pendingSearchRequests.set(id, { resolve, timer });
    try
    {
      searchWorker.postMessage({
        id,
        type: 'bible_search',
        query,
        versionId,
        fromBook,
        toBook,
        limit
      });
    }
    catch (postErr)
    {
      clearTimeout(timer);
      pendingSearchRequests.delete(id);
      resolve(null);
    }
  });
}

// Disable Nagle's algorithm for immediate low-latency packet delivery
server.on('connection', (sock) =>
{
  sock.setNoDelay(true);
});

const io = new Server(server, {
  cors: {
    origin: '*',
    methods: ['GET', 'POST']
  },
  perMessageDeflate: false // Disable per-message zlib compression to save CPU and eliminate buffering delays on small JSON payloads
});

const PORT = process.env.PORT ? parseInt(process.env.PORT, 10) : 3000;
const APP_TITLE = process.env.APP_TITLE || 'Verse View Server';
const APP_CONFIG = {
  appName: APP_TITLE,
  title: APP_TITLE,
  tagline: 'Real-Time Church Presentation Server'
};
const dataDir = path.join(__dirname, 'data');
if (!fs.existsSync(dataDir))
{
  fs.mkdirSync(dataDir, { recursive: true });
}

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
const bibleSearchIndex = new Map(); // versionId -> Array of pre-indexed verses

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
// 0. Settings Configuration Manager (data/config.json)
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
    if (fs.existsSync(configFilePath))
    {
      const parsed = JSON.parse(fs.readFileSync(configFilePath, 'utf8'));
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
    fs.writeFileSync(configFilePath, JSON.stringify(config, null, 2), 'utf8');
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
    if (fs.existsSync(queuesFilePath))
    {
      const parsed = JSON.parse(fs.readFileSync(queuesFilePath, 'utf8'));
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
    fs.writeFileSync(queuesFilePath, JSON.stringify(normalized, null, 2), 'utf8');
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

function broadcastQueues()
{
  if (io)
  {
    io.emit('queues:update', getQueuesSnapshot());
  }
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

function getVersionMetadata(forceReload = false)
{
  if (cachedVersionMetadata && !forceReload)
  {
    return cachedVersionMetadata;
  }
  const versionFile = path.join(dataDir, 'version.json');
  if (!fs.existsSync(versionFile)) return [];
  try
  {
    const raw = JSON.parse(fs.readFileSync(versionFile, 'utf8'));
    const list = raw.version || raw.versions || [];
    let bibleFontMap = {};
    try
    {
      if (fs.existsSync(configFilePath))
      {
        const parsedCfg = JSON.parse(fs.readFileSync(configFilePath, 'utf8'));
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

// ---------------------------------------------------------------------------
// 3. Authoritative Real-Time Global State ("No Slide Presented" on Startup)
// ---------------------------------------------------------------------------
let currentState = {
  type: 'none',
  status: 'clear', // 'live' | 'clear'
  title: '',
  reference: '',
  lines: [],
  rawSlide: '',
  slideIndex: 0,
  totalSlides: 0,
  songId: null,
  verseInfo: null,
  emphasis: null,
  updatedAt: Date.now()
};

const connectedClients = new Map();

function parseUserAgent(ua)
{
  if (!ua) return 'Web Browser';
  let browser = 'Browser';
  let os = 'Device';

  if (/edg/i.test(ua)) browser = 'Edge';
  else if (/opr|opera/i.test(ua)) browser = 'Opera';
  else if (/chrome|crios/i.test(ua)) browser = 'Chrome';
  else if (/firefox|fxios/i.test(ua)) browser = 'Firefox';
  else if (/safari/i.test(ua)) browser = 'Safari';

  if (/windows/i.test(ua)) os = 'Windows';
  else if (/macintosh|mac os x/i.test(ua)) os = 'macOS';
  else if (/ipad/i.test(ua)) os = 'iPad';
  else if (/iphone/i.test(ua)) os = 'iPhone';
  else if (/android/i.test(ua)) os = 'Android';
  else if (/linux/i.test(ua)) os = 'Linux';

  return `${browser} on ${os}`;
}

function getCleanIp(socket)
{
  let ip = socket.handshake.headers['x-forwarded-for'] || socket.conn.remoteAddress || '127.0.0.1';
  if (typeof ip === 'string')
  {
    ip = ip.split(',')[0].trim();
    if (ip.startsWith('::ffff:')) ip = ip.slice(7);
    if (ip === '::1') ip = '127.0.0.1';
  }
  return ip;
}

function getClientSummaries()
{
  const presenters = [];
  const displays = [];
  for (const client of connectedClients.values())
  {
    if (client && typeof client === 'object')
    {
      const summary = {
        id: client.id,
        role: client.role,
        connectedAt: client.connectedAt,
        ip: client.ip,
        device: client.device,
        screen: client.screen || null
      };
      if (client.role === 'presenter') presenters.push(summary);
      else if (client.role === 'display') displays.push(summary);
    }
  }
  return { presenters, displays, total: connectedClients.size };
}

let stmtRecentSongCheck = null;
let stmtRecentSongInsert = null;
let stmtRecentBibleCheck = null;
let stmtRecentBibleInsert = null;
let lastRecentKey = null;
let lastRecentTime = 0;

function getLatestRecentId()
{
  try
  {
    const row = recentsDb.prepare('SELECT MAX(id) as maxId FROM recents').get();
    return (row && row.maxId) ? Number(row.maxId) : 0;
  }
  catch (e)
  {
    return 0;
  }
}

function emitRecentAddedById(insertedId)
{
  if (!insertedId || !io) return;
  try
  {
    const row = recentsDb.prepare(`
      SELECT id, item_type, song_id, slide_index, bible_version, book_num, chapter_num, verse_num, created_at,
             date(created_at, 'localtime') as date_str,
             time(created_at, 'localtime') as time_str
      FROM recents
      WHERE id = ?
    `).get(insertedId);
    if (!row) return;
    const todayRow = recentsDb.prepare("SELECT date('now', 'localtime') as today").get();
    const todayDate = todayRow ? todayRow.today : new Date().toISOString().slice(0, 10);
    const enriched = enrichRecentItem(row);
    enriched.date_str = row.date_str || todayDate;
    io.emit('recents:added', { item: enriched, todayDate });
  }
  catch (e)
  {
    console.error('Error emitting recents:added:', e);
  }
}

function recordRecentProjection(state)
{
  if (!state || state.status !== 'live') return;

  // In-memory 60s debounce check before hitting SQLite
  let recentKey = null;
  if (state.type === 'song' && state.songId)
  {
    recentKey = `song:${state.songId}:${state.slideIndex || 1}`;
  }
  else if (state.type === 'bible' && (state.verseInfo || (state.bookNum && state.chNum && state.verseNum)))
  {
    const vInfo = state.verseInfo || state;
    const versionId = String(vInfo.version || vInfo.versionId || 'tamil').replace(/\.db$/i, '').trim().toLowerCase();
    recentKey = `bible:${versionId}:${vInfo.bookNum || 1}:${vInfo.chNum || 1}:${vInfo.verseNum || 1}`;
  }

  const now = Date.now();
  if (recentKey && recentKey === lastRecentKey && (now - lastRecentTime < 60000))
  {
    return;
  }

  try
  {
    if (state.type === 'song' && state.songId)
    {
      const songId = Number(state.songId);
      const slideIndex = Math.max(1, Number(state.slideIndex) || 1);

      if (!stmtRecentSongCheck)
      {
        stmtRecentSongCheck = recentsDb.prepare(`
          SELECT id FROM recents
          WHERE item_type = 'song'
            AND song_id = ?
            AND slide_index = ?
            AND created_at >= datetime('now', '-1 minute')
          LIMIT 1
        `);
      }
      if (!stmtRecentSongInsert)
      {
        stmtRecentSongInsert = recentsDb.prepare(`
          INSERT INTO recents (item_type, song_id, slide_index)
          VALUES ('song', ?, ?)
        `);
      }

      const recent = stmtRecentSongCheck.get(songId, slideIndex);
      if (!recent)
      {
        const res = stmtRecentSongInsert.run(songId, slideIndex);
        lastRecentKey = recentKey;
        lastRecentTime = now;
        emitRecentAddedById(Number(res.lastInsertRowid));
      }
    }
    else if (state.type === 'bible' && (state.verseInfo || (state.bookNum && state.chNum && state.verseNum)))
    {
      const vInfo = state.verseInfo || state;
      const versionId = String(vInfo.version || vInfo.versionId || 'tamil').replace(/\.db$/i, '').trim().toLowerCase();
      const bookNum = Number(vInfo.bookNum) || 1;
      const chNum = Number(vInfo.chNum) || 1;
      const verseNum = Number(vInfo.verseNum) || 1;

      if (!stmtRecentBibleCheck)
      {
        stmtRecentBibleCheck = recentsDb.prepare(`
          SELECT id FROM recents
          WHERE item_type = 'bible'
            AND bible_version = ?
            AND book_num = ?
            AND chapter_num = ?
            AND verse_num = ?
            AND created_at >= datetime('now', '-1 minute')
          LIMIT 1
        `);
      }
      if (!stmtRecentBibleInsert)
      {
        stmtRecentBibleInsert = recentsDb.prepare(`
          INSERT INTO recents (item_type, bible_version, book_num, chapter_num, verse_num)
          VALUES ('bible', ?, ?, ?, ?)
        `);
      }

      const recent = stmtRecentBibleCheck.get(versionId, bookNum, chNum, verseNum);
      if (!recent)
      {
        const res = stmtRecentBibleInsert.run(versionId, bookNum, chNum, verseNum);
        lastRecentKey = recentKey;
        lastRecentTime = now;
        emitRecentAddedById(Number(res.lastInsertRowid));
      }
    }
  }
  catch (e)
  {
    console.error('Error recording recent projection:', e);
  }
}

let lastBroadcastState = currentState;

function resolveDisplayNeighbors(state)
{
  const neighbors = { prev: null, next: null };
  if (!state || state.status !== 'live' || state.type === 'none') return neighbors;

  try
  {
    if (state.type === 'song' && state.songId)
    {
      const currentIdx = Math.max(1, Number(state.slideIndex) || 1);
      const indexedSong = songSearchIndex.get(Number(state.songId));
      const totalSlides = (indexedSong && indexedSong.slideCount) ? indexedSong.slideCount : (Number(state.totalSlides) || 1);

      if (currentIdx > 1)
      {
        neighbors.prev = resolveLiveState({
          type: 'song',
          songId: state.songId,
          slideIndex: currentIdx - 1
        });
      }
      if (currentIdx < totalSlides)
      {
        neighbors.next = resolveLiveState({
          type: 'song',
          songId: state.songId,
          slideIndex: currentIdx + 1
        });
      }
    }
    else if (state.type === 'bible' && state.verseInfo)
    {
      const vInfo = state.verseInfo;
      const currentVerse = Number(vInfo.verseNum) || 1;
      let maxVerse = getChapterMaxVerseFromMemory(vInfo.version, vInfo.bookNum, vInfo.chNum);
      if (!maxVerse)
      {
        const db = getBibleDb(vInfo.version);
        if (db)
        {
          const row = db.prepare('SELECT MAX(verseNum) as maxVerse FROM words WHERE bookNum = ? AND chNum = ?').get(vInfo.bookNum, vInfo.chNum);
          if (row && row.maxVerse) maxVerse = Number(row.maxVerse);
        }
      }
      if (!maxVerse) maxVerse = currentVerse;

      if (currentVerse > 1)
      {
        neighbors.prev = resolveLiveState({
          type: 'bible',
          verseInfo: {
            ...vInfo,
            verseNum: currentVerse - 1
          }
        });
      }
      if (currentVerse < maxVerse)
      {
        neighbors.next = resolveLiveState({
          type: 'bible',
          verseInfo: {
            ...vInfo,
            verseNum: currentVerse + 1
          }
        });
      }
    }
  }
  catch (err)
  {
    console.warn('Error resolving display neighbors:', err);
  }

  return neighbors;
}

function getBroadcastPayload(state)
{
  if (!state || typeof state !== 'object') return state;
  return {
    ...state,
    neighbors: resolveDisplayNeighbors(state)
  };
}

function broadcastState(options = {})
{
  const prevState = lastBroadcastState;
  lastBroadcastState = currentState;

  io.emit('display:update', getBroadcastPayload(currentState));
  if (!options || !options.skipRecent)
  {
    recordRecentProjection(currentState);
  }

  try
  {
    const cfg = getCachedConfig();
    handlePresentationStateChange(prevState, currentState, cfg.presentationActions);
  }
  catch (err)
  {
    console.warn('[Actions] Error dispatching presentation state change:', err);
  }
}

function broadcastStats()
{
  const { presenters, displays, total } = getClientSummaries();
  io.emit('stats:update', {
    presenters: presenters.length,
    displays: displays.length,
    presentersList: presenters,
    displaysList: displays,
    total
  });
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

const ALLOWED_EMPHASIS_COLORS = new Set([
  'blue', 'crimson', 'emerald', 'violet', 'amber',
  'teal', 'indigo', 'magenta', 'orange', 'gold',
  'slate', 'white', 'black'
]);
const ALLOWED_EMPHASIS_FG_COLORS = new Set([
  'yellow', 'gold', 'cyan', 'sky', 'lime', 'mint',
  'orange', 'coral', 'rose', 'lavender', 'silver', 'black'
]);
const sessionEmphasisMap = new Map(); // In-memory session store: canonical slideKey -> sanitized emphasis

function sanitizeEmphasis(raw)
{
  if (!raw || typeof raw !== 'object') return null;

  let partial = null;
  if (raw.partial && typeof raw.partial === 'object')
  {
    let s = parseInt(raw.partial.start, 10);
    let e = parseInt(raw.partial.end, 10);
    if (Number.isFinite(s) && Number.isFinite(e) && s >= 0 && e >= 0)
    {
      if (s > e) { const tmp = s; s = e; e = tmp; }
      partial = { start: s, end: e };
    }
  }

  const highlights = [];
  if (Array.isArray(raw.highlights))
  {
    const limit = Math.min(raw.highlights.length, 200);
    for (let i = 0; i < limit; i++)
    {
      const h = raw.highlights[i];
      if (!h || typeof h !== 'object') continue;
      let s = parseInt(h.start, 10);
      let e = parseInt(h.end, 10);
      if (!Number.isFinite(s) || !Number.isFinite(e) || s < 0 || e < 0) continue;
      if (s > e) { const tmp = s; s = e; e = tmp; }
      const color = (typeof h.color === 'string' && ALLOWED_EMPHASIS_COLORS.has(h.color)) ? h.color : null;
      const fg = (typeof h.fg === 'string' && ALLOWED_EMPHASIS_FG_COLORS.has(h.fg)) ? h.fg : null;
      const bold = Boolean(h.bold);
      const italic = Boolean(h.italic);
      const underline = Boolean(h.underline);
      if (!color && !fg && !bold && !italic && !underline) continue;
      const entry = { start: s, end: e };
      if (color) entry.color = color;
      if (fg) entry.fg = fg;
      if (bold) entry.bold = true;
      if (italic) entry.italic = true;
      if (underline) entry.underline = true;
      highlights.push(entry);
    }
  }

  if (!partial && highlights.length === 0) return null;
  return { partial, highlights };
}

function getStateSlideKey(state)
{
  if (!state || typeof state !== 'object') return null;
  if (state.type === 'song' && state.songId)
  {
    return `song:${Number(state.songId)}:${Math.max(1, Number(state.slideIndex) || 1)}`;
  }
  if (state.type === 'bible' && state.verseInfo)
  {
    const v = state.verseInfo;
    const ver = String(v.versionId || v.version || 'tamil').replace(/\.db$/i, '').trim().toLowerCase();
    return `bible:${ver}:${Number(v.bookNum) || 1}:${Number(v.chNum) || 1}:${Number(v.verseNum) || 1}`;
  }
  return null;
}

function getSessionEmphasisSnapshot()
{
  const obj = {};
  for (const [key, val] of sessionEmphasisMap.entries())
  {
    obj[key] = val;
  }
  return obj;
}

function broadcastEmphasisMap()
{
  io.emit('emphasis:map', getSessionEmphasisSnapshot());
}

function setSessionEmphasis(slideKey, rawEmphasis)
{
  const sanitized = sanitizeEmphasis(rawEmphasis);
  if (typeof slideKey === 'string' && slideKey.trim())
  {
    const cleanKey = slideKey.trim();
    if (sanitized)
    {
      sessionEmphasisMap.set(cleanKey, sanitized);
    }
    else
    {
      sessionEmphasisMap.delete(cleanKey);
    }
  }
  return sanitized;
}

function resolveSlideEmphasis(slideKey, explicitEmphasis)
{
  if (explicitEmphasis !== undefined)
  {
    return setSessionEmphasis(slideKey, explicitEmphasis);
  }
  if (slideKey && sessionEmphasisMap.has(slideKey))
  {
    return sessionEmphasisMap.get(slideKey);
  }
  return null;
}

function resolveLiveState(payload)
{
  if (!payload) return currentState;
  const hasExplicitEmphasis = Object.prototype.hasOwnProperty.call(payload, 'emphasis');
  const explicitEmphasis = hasExplicitEmphasis ? payload.emphasis : undefined;

  if (payload.type === 'bible' && (payload.verseInfo || (payload.bookNum && payload.chNum && payload.verseNum)))
  {
    const vInfo = payload.verseInfo || payload;
    const versionId = vInfo.version || vInfo.versionId || 'tamil';
    const bookNum = Number(vInfo.bookNum) || 1;
    const chNum = Number(vInfo.chNum) || 1;
    const verseNum = Number(vInfo.verseNum) || 1;

    const versions = getVersionMetadata();
    const ver = versions.find(v => v.id === versionId || v.file === versionId || v.dbFile === versionId);
    const versionName = ver ? ver.name : versionId;
    let bookName = `Book ${bookNum}`;
    if (ver && ver.books && ver.books[bookNum - 1])
    {
      bookName = ver.books[bookNum - 1];
    }

    let lineText = '';
    const memVerse = getVerseFromMemory(versionId, bookNum, chNum, verseNum);
    if (memVerse && memVerse.word)
    {
      lineText = memVerse.word;
    }
    else
    {
      const db = getBibleDb(versionId);
      if (db)
      {
        try
        {
          const stmt = getBibleVerseStmt(db);
          const row = stmt.get(bookNum, chNum, verseNum);
          if (row && row.word) lineText = row.word;
        }
        catch (e)
        {
          console.error('Error fetching verse text from db in resolveLiveState:', e);
        }
      }
    }

    const lines = lineText ? [lineText] : (Array.isArray(payload.lines) ? payload.lines : []);
    const bibleKey = `bible:${String(versionId).replace(/\.db$/i, '').trim().toLowerCase()}:${bookNum}:${chNum}:${verseNum}`;
    const resolvedEmphasis = resolveSlideEmphasis(bibleKey, explicitEmphasis);

    // Dual-Language Bible: fetch secondary version verse if configured in server settings
    let secondaryBible = null;
    try
    {
      const cfg = getCachedConfig();
      const secVerSetting = (cfg && typeof cfg.secondaryBibleVersion === 'string') ? cfg.secondaryBibleVersion.trim() : '';
      const normPrimary = String(ver ? ver.id : versionId).replace(/\.db$/i, '').trim().toLowerCase();
      const normSec = secVerSetting.replace(/\.db$/i, '').trim().toLowerCase();
      if (secVerSetting && normSec !== normPrimary)
      {
        const secVer = versions.find(v => v.id === secVerSetting || v.file === secVerSetting || v.dbFile === secVerSetting);
        if (secVer)
        {
          let secText = '';
          const secMemVerse = getVerseFromMemory(secVer.id, bookNum, chNum, verseNum);
          if (secMemVerse && secMemVerse.word)
          {
            secText = secMemVerse.word;
          }
          else
          {
            const secDb = getBibleDb(secVer.id);
            if (secDb)
            {
              const secStmt = getBibleVerseStmt(secDb);
              const secRow = secStmt.get(bookNum, chNum, verseNum);
              if (secRow && secRow.word) secText = secRow.word;
            }
          }
          if (secText && secText.trim())
          {
            const secBookName = (secVer.books && secVer.books[bookNum - 1]) ? secVer.books[bookNum - 1] : `Book ${bookNum}`;
            const secFont = (cfg.fontMapping && cfg.fontMapping.bible && cfg.fontMapping.bible[secVer.id])
              || secVer.selectedfont
              || 'Baloo Thambi 2';
            secondaryBible = {
              versionId: secVer.id,
              versionName: secVer.name || secVer.id,
              bookName: secBookName,
              reference: `${secBookName} ${chNum}:${verseNum}`,
              text: secText.trim(),
              font: secFont
            };
          }
        }
      }
    }
    catch (secErr)
    {
      console.error('Error resolving secondary Bible verse:', secErr);
    }

    return {
      type: 'bible',
      status: 'live',
      title: `${bookName} ${chNum}:${verseNum}`,
      reference: `${bookName} ${chNum}:${verseNum} (${versionName})`,
      lines: lines,
      rawSlide: lineText || (payload.rawSlide || lines.join('<BR>')),
      slideIndex: verseNum,
      totalSlides: payload.totalSlides || 1,
      songId: null,
      font: '',
      font2: '',
      verseInfo: {
        version: versionId,
        versionId: versionId,
        bookNum,
        chNum,
        verseNum
      },
      secondaryBible: secondaryBible,
      emphasis: resolvedEmphasis,
      updatedAt: Date.now()
    };
  }
  else if (payload.type === 'song' && payload.songId)
  {
    const songId = Number(payload.songId);
    const slideIndex = Math.max(1, Number(payload.slideIndex) || 1);

    // Fast in-memory path: serve directly from pre-parsed songSearchIndex
    const indexedSong = songSearchIndex.get(songId);
    if (indexedSong)
    {
      const totalSlides = indexedSong.slideCount || 1;
      const validSlideIndex = Math.min(slideIndex, totalSlides);
      const targetSlide = indexedSong.slides ? indexedSong.slides[validSlideIndex - 1] : null;
      const lines = targetSlide ? targetSlide.lines : (indexedSong.firstLine ? [indexedSong.firstLine] : []);
      const targetRawSlide = targetSlide ? targetSlide.cleanSlide : lines.join('<BR>');
      const songKey = `song:${indexedSong.id}:${validSlideIndex}`;
      const resolvedEmphasis = resolveSlideEmphasis(songKey, explicitEmphasis);

      return {
        type: 'song',
        status: 'live',
        title: indexedSong.name,
        reference: `${indexedSong.cat || 'Song'} • Slide ${validSlideIndex} of ${totalSlides}`,
        lines: lines,
        rawSlide: targetRawSlide,
        slideIndex: validSlideIndex,
        totalSlides: totalSlides,
        songId: indexedSong.id,
        font: indexedSong.font || 'Baloo Thambi',
        font2: '',
        verseInfo: null,
        emphasis: resolvedEmphasis,
        updatedAt: Date.now()
      };
    }

    try
    {
      const row = getSongById(songId);
      if (row)
      {
        const rawSlides = row.lyrics ? row.lyrics.split('<slide>').filter(s => s.trim().length > 0) : [];
        const totalSlides = rawSlides.length || 1;
        const validSlideIndex = Math.min(slideIndex, totalSlides);
        const targetRawSlide = rawSlides[validSlideIndex - 1] || '';

        const rawLines = targetRawSlide
          ? targetRawSlide.split(/<BR>|\r?\n/i).map(l => l.replace(/<[^>]*>/g, '').trim())
          : [];
        while (rawLines.length > 0 && !rawLines[0]) rawLines.shift();
        while (rawLines.length > 0 && !rawLines[rawLines.length - 1]) rawLines.pop();
        const lines = rawLines.map(l => (isBamini(row.font) && l ? baminiToUnicode(l) : l));
        const songKey = `song:${row.id}:${validSlideIndex}`;
        const resolvedEmphasis = resolveSlideEmphasis(songKey, explicitEmphasis);

        return {
          type: 'song',
          status: 'live',
          title: row.name,
          reference: `${row.cat || 'Song'} • Slide ${validSlideIndex} of ${totalSlides}`,
          lines: lines,
          rawSlide: targetRawSlide,
          slideIndex: validSlideIndex,
          totalSlides: totalSlides,
          songId: row.id,
          font: row.font || 'Baloo Thambi',
          font2: row.font2 || '',
          verseInfo: null,
          emphasis: resolvedEmphasis,
          updatedAt: Date.now()
        };
      }
    }
    catch (e)
    {
      console.error('Error fetching song slide from db in resolveLiveState:', e);
    }
  }

  // Fallback for custom or direct text payload
  const rawLines = Array.isArray(payload.lines)
    ? payload.lines
    : (payload.rawSlide ? payload.rawSlide.split('<BR>') : []);
  const lines = rawLines.map(l => (isBamini(payload.font) ? baminiToUnicode(l) : l));
  const fallbackEmphasis = sanitizeEmphasis(explicitEmphasis);

  return {
    ...currentState,
    type: payload.type || 'song',
    status: payload.status || 'live',
    title: payload.title || '',
    reference: payload.reference || '',
    lines: lines,
    rawSlide: payload.rawSlide || lines.join('<BR>'),
    slideIndex: Number(payload.slideIndex) || 1,
    totalSlides: Number(payload.totalSlides) || 1,
    songId: payload.songId !== undefined ? payload.songId : null,
    font: payload.font || '',
    font2: payload.font2 || '',
    verseInfo: payload.verseInfo || null,
    emphasis: fallbackEmphasis,
    updatedAt: Date.now()
  };
}

// Soft edit presence tracker: songId -> Set<socketId>
const songEditors = new Map();

function broadcastSongEditors(songId)
{
  const id = Number(songId);
  if (!id) return;
  const editors = songEditors.get(id);
  io.emit('song:editors', {
    songId: id,
    editorIds: editors ? Array.from(editors) : []
  });
}

function removeSocketFromSongEditors(socketId, specificSongId = null)
{
  if (specificSongId !== null && specificSongId !== undefined)
  {
    const id = Number(specificSongId);
    const set = songEditors.get(id);
    if (set && set.delete(socketId))
    {
      if (set.size === 0) songEditors.delete(id);
      broadcastSongEditors(id);
    }
    return;
  }

  for (const [id, set] of songEditors.entries())
  {
    if (set.delete(socketId))
    {
      if (set.size === 0) songEditors.delete(id);
      broadcastSongEditors(id);
    }
  }
}

function getSyncMeta()
{
  return {
    songsVersion: songsLibraryVersion,
    latestRecentId: getLatestRecentId()
  };
}

// Tracks the immediately preceding live slide when the screen is cleared (for Undo Last Clear)
let lastClearedLivePayload = null;

// ---------------------------------------------------------------------------
// 4. Socket.io Real-Time Synchronization ("Last-Click-Wins")
// ---------------------------------------------------------------------------
io.on('connection', (socket) =>
{
  const cleanIp = getCleanIp(socket);
  const ua = socket.handshake.headers['user-agent'] || '';
  connectedClients.set(socket.id, {
    id: socket.id,
    role: 'viewer',
    ip: cleanIp,
    connectedAt: Date.now(),
    device: parseUserAgent(ua)
  });
  broadcastStats();

  // Immediately push current authoritative state, sync metadata, session emphasis map, and service queues upon connection
  socket.emit('display:update', getBroadcastPayload(currentState));
  socket.emit('sync:meta', getSyncMeta());
  socket.emit('emphasis:map', getSessionEmphasisSnapshot());
  socket.emit('queues:update', getQueuesSnapshot());

  socket.on('role:register', (data) =>
  {
    if (data && (data.role === 'presenter' || data.role === 'display'))
    {
      const existing = connectedClients.get(socket.id) || {};
      connectedClients.set(socket.id, {
        ...existing,
        id: socket.id,
        role: data.role,
        screen: data.screen || existing.screen || '',
        connectedAt: existing.connectedAt || Date.now(),
        ip: existing.ip || cleanIp,
        device: parseUserAgent(data.userAgent || socket.handshake.headers['user-agent'] || '')
      });
      broadcastStats();
    }
  });

  socket.on('get:state', () =>
  {
    socket.emit('display:update', getBroadcastPayload(currentState));
    socket.emit('sync:meta', getSyncMeta());
    socket.emit('emphasis:map', getSessionEmphasisSnapshot());
    socket.emit('queues:update', getQueuesSnapshot());
  });

  socket.on('song:edit:start', (data) =>
  {
    const id = Number(data && data.songId);
    if (!id) return;
    removeSocketFromSongEditors(socket.id);
    if (!songEditors.has(id))
    {
      songEditors.set(id, new Set());
    }
    songEditors.get(id).add(socket.id);
    broadcastSongEditors(id);
  });

  socket.on('song:edit:end', (data) =>
  {
    const id = (data && data.songId) ? Number(data.songId) : null;
    removeSocketFromSongEditors(socket.id, id);
  });

  // Action: Latency ping measurement
  socket.on('client:ping', (clientTime, ack) =>
  {
    if (typeof clientTime === 'function')
    {
      clientTime();
      return;
    }
    if (typeof ack === 'function')
    {
      ack(clientTime);
    }
    else
    {
      socket.emit('server:pong', clientTime);
    }
  });

  // Action: Present Slide (Song or Scripture)
  socket.on('action:present', (payload) =>
  {
    if (!payload) return;
    lastClearedLivePayload = null;
    const hadExplicitEmphasis = Object.prototype.hasOwnProperty.call(payload, 'emphasis');
    currentState = resolveLiveState(payload);
    broadcastState();
    if (hadExplicitEmphasis)
    {
      broadcastEmphasisMap();
    }
  });

  // Action: Save / Update Session Emphasis (Works for both Live & Non-Live slides)
  socket.on('action:emphasis', (payload) =>
  {
    const activeKey = (currentState && currentState.status === 'live' && currentState.type !== 'none')
      ? getStateSlideKey(currentState)
      : null;
    const targetKey = (payload && typeof payload.targetKey === 'string' && payload.targetKey.trim())
      ? payload.targetKey.trim()
      : activeKey;

    if (!targetKey) return;

    const sanitized = setSessionEmphasis(targetKey, payload ? payload.emphasis : null);
    broadcastEmphasisMap();

    if (activeKey && targetKey === activeKey)
    {
      currentState = {
        ...currentState,
        emphasis: sanitized,
        updatedAt: Date.now()
      };
      broadcastState({ skipRecent: true });
    }
  });

  // Action: Clear All Saved Session Emphasis
  socket.on('action:emphasis:clear-all', () =>
  {
    if (sessionEmphasisMap.size === 0 && (!currentState || !currentState.emphasis))
    {
      return;
    }
    sessionEmphasisMap.clear();
    broadcastEmphasisMap();

    if (currentState && currentState.status === 'live' && currentState.type !== 'none' && currentState.emphasis)
    {
      currentState = {
        ...currentState,
        emphasis: null,
        updatedAt: Date.now()
      };
      broadcastState({ skipRecent: true });
    }
  });

  // Action: Previous Slide or Verse (Server-Managed Navigation)
  socket.on('action:previous', () =>
  {
    if (!currentState || currentState.status !== 'live' || currentState.type === 'none') return;

    if (currentState.type === 'song' && currentState.songId)
    {
      const currentIdx = Number(currentState.slideIndex) || 1;
      if (currentIdx <= 1)
      {
        socket.emit('boundary:reached', {
          type: 'song',
          boundary: 'start',
          message: 'First slide reached'
        });
        return;
      }
      const prevIdx = Math.max(1, currentIdx - 1);
      currentState = resolveLiveState({
        type: 'song',
        songId: currentState.songId,
        slideIndex: prevIdx
      });
      broadcastState();
    }
    else if (currentState.type === 'bible' && currentState.verseInfo)
    {
      const vInfo = currentState.verseInfo;
      const currentVerse = Number(vInfo.verseNum) || 1;
      if (currentVerse <= 1)
      {
        socket.emit('boundary:reached', {
          type: 'bible',
          boundary: 'start',
          message: 'Start of chapter reached (Verse 1)'
        });
        return;
      }
      const prevVerse = Math.max(1, currentVerse - 1);
      currentState = resolveLiveState({
        type: 'bible',
        verseInfo: {
          ...vInfo,
          verseNum: prevVerse
        }
      });
      broadcastState();
    }
  });

  // Action: Next Slide or Verse (Server-Managed Navigation)
  socket.on('action:next', () =>
  {
    if (!currentState || currentState.status !== 'live' || currentState.type === 'none') return;

    if (currentState.type === 'song' && currentState.songId)
    {
      const currentIdx = Number(currentState.slideIndex) || 1;
      const indexedSong = songSearchIndex.get(Number(currentState.songId));
      const totalSlides = (indexedSong && indexedSong.slideCount) ? indexedSong.slideCount : (Number(currentState.totalSlides) || 1);
      if (currentIdx >= totalSlides)
      {
        socket.emit('boundary:reached', {
          type: 'song',
          boundary: 'end',
          message: `Last slide reached (${currentIdx} of ${totalSlides})`
        });
        return;
      }
      const nextIdx = Math.min(totalSlides, currentIdx + 1);
      currentState = resolveLiveState({
        type: 'song',
        songId: currentState.songId,
        slideIndex: nextIdx
      });
      broadcastState();
    }
    else if (currentState.type === 'bible' && currentState.verseInfo)
    {
      const vInfo = currentState.verseInfo;
      const currentVerse = Number(vInfo.verseNum) || 1;
      let maxVerse = getChapterMaxVerseFromMemory(vInfo.version, vInfo.bookNum, vInfo.chNum);
      if (!maxVerse)
      {
        const db = getBibleDb(vInfo.version);
        if (db)
        {
          try
          {
            const row = db.prepare('SELECT MAX(verseNum) as maxVerse FROM words WHERE bookNum = ? AND chNum = ?').get(vInfo.bookNum, vInfo.chNum);
            if (row && row.maxVerse) maxVerse = Number(row.maxVerse);
          }
          catch (e)
          {
            console.error('Error fetching max verse in action:next:', e);
          }
        }
      }
      if (!maxVerse) maxVerse = 150;

      if (currentVerse >= maxVerse)
      {
        socket.emit('boundary:reached', {
          type: 'bible',
          boundary: 'end',
          message: `End of chapter reached (Verse ${currentVerse} of ${maxVerse})`
        });
        return;
      }

      const nextVerse = Math.min(maxVerse, currentVerse + 1);
      currentState = resolveLiveState({
        type: 'bible',
        verseInfo: {
          ...vInfo,
          verseNum: nextVerse
        }
      });
      broadcastState();
    }
  });

  // Action: Clear Screen (Sets state to No Slide Presented)
  socket.on('action:clear', () =>
  {
    if (currentState && currentState.status === 'live' && currentState.type !== 'none')
    {
      if (currentState.type === 'song' && currentState.songId)
      {
        lastClearedLivePayload = {
          type: 'song',
          songId: Number(currentState.songId),
          slideIndex: Number(currentState.slideIndex) || 1,
          title: currentState.title || ''
        };
      }
      else if (currentState.type === 'bible' && currentState.verseInfo)
      {
        lastClearedLivePayload = {
          type: 'bible',
          verseInfo: { ...currentState.verseInfo },
          title: currentState.title || ''
        };
      }
    }

    currentState = {
      type: 'none',
      status: 'clear',
      title: '',
      reference: '',
      lines: [],
      rawSlide: '',
      slideIndex: 0,
      totalSlides: 0,
      songId: null,
      verseInfo: null,
      secondaryBible: null,
      emphasis: null,
      canRestore: Boolean(lastClearedLivePayload),
      restoreTitle: lastClearedLivePayload ? (lastClearedLivePayload.title || '') : '',
      updatedAt: Date.now()
    };
    broadcastState();
  });

  // Action: Undo Last Clear (Restores the slide that was live immediately before Clear)
  socket.on('action:restore', () =>
  {
    if (!lastClearedLivePayload) return;
    const payloadToRestore = lastClearedLivePayload;
    lastClearedLivePayload = null;
    currentState = resolveLiveState(payloadToRestore);
    broadcastState({ skipRecent: true });
  });

  socket.on('disconnect', () =>
  {
    removeSocketFromSongEditors(socket.id);
    connectedClients.delete(socket.id);
    broadcastStats();
  });
});

// ---------------------------------------------------------------------------
// 5. Express Middlewares & REST API
// ---------------------------------------------------------------------------
// Allow CORS to all origins, methods, and headers
app.use((req, res, next) =>
{
  res.header('Access-Control-Allow-Origin', '*');
  res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, PATCH, OPTIONS');
  res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
  if (req.method === 'OPTIONS')
  {
    return res.sendStatus(204);
  }
  next();
});

// Standard container liveness & health check probe
app.get('/healthz', (req, res) =>
{
  res.status(200).json({ status: 'ok', time: new Date().toISOString() });
});

// API: Keep-Alive Heartbeat (Prevents idle spin-down)
app.get('/api/keepalive', (req, res) =>
{
  const clientType = req.query.client || 'client';
  const tabId = req.query.tab ? `#${req.query.tab}` : '';
  const now = new Date();
  const timeStr = now.toLocaleTimeString('en-US', { hour12: false }) + '.' + String(now.getMilliseconds()).padStart(3, '0');
  
  let ip = req.headers['x-forwarded-for'] || req.socket.remoteAddress || 'unknown';
  if (typeof ip === 'string')
  {
    ip = ip.split(',')[0].trim();
    if (ip.startsWith('::ffff:')) ip = ip.slice(7);
  }
  const port = req.socket.remotePort || '';
  const addressWithPort = port ? `${ip}:${port}` : ip;

  console.log(`[KeepAlive] 🟢 Inbound heartbeat from ${clientType}${tabId} (${addressWithPort}) at ${timeStr} — Render idle timer reset, connection closed.`);

  res.setHeader('Connection', 'close');
  res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, max-age=0');
  res.setHeader('Pragma', 'no-cache');
  res.status(204).end();
});

// API: App Configuration
app.get('/api/config', (req, res) =>
{
  res.json(APP_CONFIG);
});

// API: Current Live State
app.get('/api/state', (req, res) =>
{
  res.json(getBroadcastPayload(currentState));
});

// API: Current Session Emphasis Map (In-Memory)
app.get('/api/emphasis', (req, res) =>
{
  res.setHeader('Cache-Control', 'no-store');
  res.json(getSessionEmphasisSnapshot());
});

function resolveEmphasisKeyDetails(slideKey, emphasis)
{
  const activeKey = (currentState && currentState.status === 'live' && currentState.type !== 'none')
    ? getStateSlideKey(currentState)
    : null;
  const isLive = Boolean(activeKey && activeKey === slideKey);

  if (slideKey.startsWith('song:'))
  {
    const parts = slideKey.split(':');
    const songId = Number(parts[1]);
    const slideIndex = Math.max(1, Number(parts[2]) || 1);
    const indexedSong = songSearchIndex.get(songId);

    if (indexedSong)
    {
      const totalSlides = indexedSong.slideCount || 1;
      const validIdx = Math.min(slideIndex, totalSlides);
      const targetSlide = indexedSong.slides ? indexedSong.slides[validIdx - 1] : null;
      const lines = targetSlide ? targetSlide.lines : (indexedSong.firstLine ? [indexedSong.firstLine] : []);
      return {
        key: slideKey,
        type: 'song',
        songId,
        slideIndex: validIdx,
        totalSlides,
        title: `${indexedSong.name || 'Song'} • Slide ${validIdx}`,
        lines,
        font: indexedSong.font || 'Baloo Thambi',
        verseInfo: null,
        emphasis,
        isLive
      };
    }

    try
    {
      const row = getSongById(songId);
      if (row)
      {
        const rawSlides = row.lyrics ? row.lyrics.split('<slide>').filter(s => s.trim().length > 0) : [];
        const totalSlides = rawSlides.length || 1;
        const validIdx = Math.min(slideIndex, totalSlides);
        const targetRawSlide = rawSlides[validIdx - 1] || '';
        const rawLines = targetRawSlide
          ? targetRawSlide.split(/<BR>|\r?\n/i).map(l => l.replace(/<[^>]*>/g, '').trim())
          : [];
        while (rawLines.length > 0 && !rawLines[0]) rawLines.shift();
        while (rawLines.length > 0 && !rawLines[rawLines.length - 1]) rawLines.pop();
        const lines = rawLines.map(l => (isBamini(row.font) && l ? baminiToUnicode(l) : l));
        return {
          key: slideKey,
          type: 'song',
          songId,
          slideIndex: validIdx,
          totalSlides,
          title: `${row.name || 'Song'} • Slide ${validIdx}`,
          lines,
          font: row.font || 'Baloo Thambi',
          verseInfo: null,
          emphasis,
          isLive
        };
      }
    }
    catch (e)
    {
      console.error('Error resolving song for emphasis details:', e);
    }
  }
  else if (slideKey.startsWith('bible:'))
  {
    const parts = slideKey.split(':');
    const verKey = parts[1] || 'tamil';
    const bookNum = Number(parts[2]) || 1;
    const chNum = Number(parts[3]) || 1;
    const verseNum = Number(parts[4]) || 1;

    const versions = getVersionMetadata();
    const ver = versions.find((v) =>
    {
      const cleanId = String(v.id || '').replace(/\.db$/i, '').trim().toLowerCase();
      const cleanFile = String(v.file || v.dbFile || '').replace(/\.db$/i, '').trim().toLowerCase();
      return cleanId === verKey || cleanFile === verKey;
    });
    const versionId = ver ? ver.id : verKey;
    const versionName = ver ? ver.name : verKey;
    const bookName = (ver && ver.books && ver.books[bookNum - 1]) ? ver.books[bookNum - 1] : `Book ${bookNum}`;

    let lineText = '';
    const memVerse = getVerseFromMemory(versionId, bookNum, chNum, verseNum);
    if (memVerse && memVerse.word)
    {
      lineText = memVerse.word;
    }
    else
    {
      const db = getBibleDb(versionId);
      if (db)
      {
        try
        {
          const stmt = getBibleVerseStmt(db);
          const row = stmt.get(bookNum, chNum, verseNum);
          if (row && row.word) lineText = row.word;
        }
        catch (e)
        {
          console.error('Error resolving bible verse for emphasis details:', e);
        }
      }
    }

    return {
      key: slideKey,
      type: 'bible',
      songId: null,
      slideIndex: verseNum,
      title: `${bookName} ${chNum}:${verseNum}`,
      versionName,
      lines: lineText ? [lineText] : [],
      font: '',
      verseInfo: {
        version: versionId,
        versionId,
        bookNum,
        chNum,
        verseNum
      },
      emphasis,
      isLive
    };
  }

  return {
    key: slideKey,
    type: 'unknown',
    title: slideKey,
    lines: [],
    font: '',
    verseInfo: null,
    emphasis,
    isLive
  };
}

// API: Detailed List of Saved Session Emphasis Slides (For Clear All Review Dialog)
app.get('/api/emphasis/details', (req, res) =>
{
  res.setHeader('Cache-Control', 'no-store');
  const items = [];
  for (const [key, emph] of sessionEmphasisMap.entries())
  {
    items.push(resolveEmphasisKeyDetails(key, emph));
  }
  res.json({ items });
});

app.post('/api/state', (req, res) =>
{
  const payload = req.body;
  if (!payload) return res.status(400).json({ error: 'Missing body' });

  currentState = resolveLiveState(payload);
  broadcastState();
  res.json({ success: true, state: currentState });
});

function extractFirstLine(lyrics, font = '')
{
  if (!lyrics) return '';
  const slides = lyrics.split('<slide>');
  for (const s of slides)
  {
    const clean = s.trim();
    if (!clean) continue;
    const lines = clean.split(/<BR>|\r?\n/i).map(l => l.replace(/<[^>]*>/g, '').trim()).filter(Boolean);
    if (lines.length > 0)
    {
      const fullFirstSlide = lines.join(' ').replace(/\s+/g, ' ').trim();
      return isBamini(font) ? baminiToUnicode(fullFirstSlide) : fullFirstSlide;
    }
  }
  return '';
}

function buildSearchPattern(query)
{
  if (!query) return '%';
  let str = String(query).trim();
  // Support both * and % as multi-character wildcards, and ? / _ as single-character wildcards
  str = str.replace(/\s*[\*%]\s*/g, '%');
  str = str.replace(/[\?_]/g, '_');
  str = str.replace(/%+/g, '%');
  if (!str.startsWith('%')) str = '%' + str;
  if (!str.endsWith('%')) str = str + '%';
  return str;
}

// ---------------------------------------------------------------------------
// In-Memory Search Engine: Pre-computed phonetic sound keys & parsed slides
// ---------------------------------------------------------------------------
const songSearchIndex = new Map();

function indexSongRecord(r)
{
  if (!r) return null;
  const needsConversion = isBamini(r.font);
  const convertedLyrics = needsConversion ? baminiToUnicode(r.lyrics) : (r.lyrics || '');
  const rawSlides = convertedLyrics.split('<slide>');
  const slides = [];
  const slideKeysList = [];
  const slideStripKeysList = [];
  let currentIdx = 0;

  for (const s of rawSlides)
  {
    const clean = s.trim();
    if (!clean) continue;
    currentIdx++;

    const textWithoutHtml = clean.replace(/<[^>]*>/g, ' ');
    const rawLines = clean.split(/<BR>|\r?\n/i).map(l => l.replace(/<[^>]*>/g, '').trim()).filter(Boolean);

    slides.push({
      slideIndex: currentIdx,
      cleanSlide: clean,
      lines: rawLines
    });

    const sTokens = tokenizeText(textWithoutHtml);
    const sInfos = buildTargetTokenInfos(sTokens);
    const sFull = new Array(sInfos.length);
    const sStrip = new Array(sInfos.length);
    for (let j = 0; j < sInfos.length; j++)
    {
      sFull[j] = sInfos[j].fullKey || '';
      sStrip[j] = sInfos[j].strippedKey || null;
    }
    slideKeysList.push(sFull);
    slideStripKeysList.push(sStrip);
  }

  const nameTokens = tokenizeText(r.name || '');
  const nameInfos = buildTargetTokenInfos(nameTokens);
  const nameKeys = nameInfos.map(i => i.fullKey || '');
  const nameStripKeys = nameInfos.map(i => i.strippedKey || null);

  const title2Tokens = r.title2 ? tokenizeText(r.title2) : [];
  const title2Infos = buildTargetTokenInfos(title2Tokens);
  const title2Keys = title2Infos.map(i => i.fullKey || '');
  const title2StripKeys = title2Infos.map(i => i.strippedKey || null);

  const tagsTokens = r.tags ? tokenizeText(r.tags) : [];
  const tagsInfos = buildTargetTokenInfos(tagsTokens);
  const tagsKeys = tagsInfos.map(i => i.fullKey || '');
  const tagsStripKeys = tagsInfos.map(i => i.strippedKey || null);

  return {
    id: Number(r.id),
    name: r.name || '',
    title2: r.title2 || '',
    font: r.font || '',
    font2: r.font2 || '',
    firstLine: extractFirstLine(r.lyrics, r.font),
    lyrics: convertedLyrics,
    rawLyrics: r.lyrics || '',
    slideCount: slides.length,
    slides,
    isConverted: Boolean(needsConversion),
    nameKeys,
    nameStripKeys,
    title2Keys,
    title2StripKeys,
    tagsKeys,
    tagsStripKeys,
    slideKeysList,
    slideStripKeysList
  };
}

function computeSongRevision(song)
{
  if (!song) return '';
  const lyricsVal = song.rawLyrics !== undefined ? song.rawLyrics : (song.lyrics || '');
  const payload = `${song.name || ''}\0${song.title2 || ''}\0${song.font || ''}\0${lyricsVal}`;
  return crypto.createHash('sha1').update(payload).digest('hex').slice(0, 16);
}

let cachedSongsListJson = null;
let songsLibraryVersion = Date.now();

const songSearchNameCollator = new Intl.Collator(undefined, { sensitivity: 'base' });

function refreshSongsListCache(changeMeta = null)
{
  const list = [];
  for (const s of songSearchIndex.values())
  {
    list.push({
      id: s.id,
      name: s.name,
      title2: s.title2 || '',
      cat: 'General',
      font: s.font || '',
      tags: '',
      firstLine: s.firstLine || '',
      slideCount: s.slideCount || 0,
      isConverted: Boolean(s.isConverted)
    });
  }
  list.sort((a, b) => songSearchNameCollator.compare(a.name, b.name));
  cachedSongsListJson = list;
  songsLibraryVersion = Math.max(Date.now(), songsLibraryVersion + 1);
  if (io)
  {
    io.emit('songs:changed', {
      version: songsLibraryVersion,
      action: (changeMeta && changeMeta.action) || 'bulk',
      songId: (changeMeta && changeMeta.songId) ? Number(changeMeta.songId) : null,
      songIds: (changeMeta && Array.isArray(changeMeta.songIds)) ? changeMeta.songIds.map(Number) : null
    });
  }
}

function initSongSearchIndex()
{
  try
  {
    const t0 = Date.now();
    const rows = smDb.prepare('SELECT id, name, title2, font, font2, tags, lyrics FROM sm').all();
    songSearchIndex.clear();
    for (const r of rows)
    {
      const indexed = indexSongRecord(r);
      if (indexed)
      {
        songSearchIndex.set(indexed.id, indexed);
      }
    }
    refreshSongsListCache();
    console.log(`In-memory song search index built: ${songSearchIndex.size} songs in ${Date.now() - t0}ms`);
  }
  catch (err)
  {
    console.error('Failed to build in-memory song search index:', err);
  }
}

// API: Songs (served instantaneously from in-memory cache when unfiltered)
function splitSemicolonField(val)
{
  if (!val || typeof val !== 'string') return [];
  return val.split(';').map(s => s.trim()).filter(Boolean);
}

app.get('/api/songs', (req, res) =>
{
  try
  {
    const q = req.query.q ? String(req.query.q).trim() : '';
    const cat = req.query.cat ? String(req.query.cat).trim() : '';
    const hasExplicitLimit = req.query.limit !== undefined && req.query.limit !== '';
    const limit = hasExplicitLimit ? Math.min(Number(req.query.limit) || 5000, 10000) : 5000;

    // Instant in-memory delivery if unfiltered with smart ETag validation
    if (!q && (!cat || cat === 'All') && cachedSongsListJson)
    {
      const etagVal = `"songs-${songsLibraryVersion}"`;
      if (req.headers['if-none-match'] === etagVal)
      {
        return res.status(304).end();
      }
      res.setHeader('ETag', etagVal);
      res.setHeader('Cache-Control', 'no-cache');
      if (hasExplicitLimit && limit < cachedSongsListJson.length)
      {
        return res.json(cachedSongsListJson.slice(0, limit));
      }
      return res.json(cachedSongsListJson);
    }

    let sql = 'SELECT id, name, title2, cat, font, font2, key, notes, tags, lyrics, lyrics2 FROM sm';
    const params = [];
    const conditions = [];

    if (q)
    {
      const term = buildSearchPattern(q);
      conditions.push('(name LIKE ? OR title2 LIKE ? OR tags LIKE ?)');
      params.push(term, term, term);
    }
    if (cat && cat !== 'All')
    {
      conditions.push('(cat = ? OR cat LIKE ?)');
      params.push(cat, `%${cat}%`);
    }

    if (conditions.length > 0)
    {
      sql += ' WHERE ' + conditions.join(' AND ');
    }

    const sqlLimit = (cat && cat !== 'All') ? Math.max(limit * 4, 5000) : limit;
    if (q)
    {
      const term = buildSearchPattern(q);
      sql += ' ORDER BY CASE WHEN name LIKE ? THEN 1 WHEN title2 LIKE ? THEN 2 WHEN tags LIKE ? THEN 3 ELSE 4 END, name COLLATE NOCASE ASC LIMIT ?';
      params.push(term, term, term, sqlLimit);
    }
    else
    {
      sql += ' ORDER BY name COLLATE NOCASE ASC LIMIT ?';
      params.push(sqlLimit);
    }

    const stmt = smDb.prepare(sql);
    let rows = stmt.all(...params);
    if (cat && cat !== 'All')
    {
      const catLower = cat.toLowerCase();
      rows = rows.filter(r =>
        splitSemicolonField(r.cat).some(c => c.toLowerCase() === catLower)
      ).slice(0, limit);
    }

    const songs = rows.map((r) =>
    {
      const slides = r.lyrics ? r.lyrics.split('<slide>').filter(s => s.trim().length > 0) : [];
      const isConverted = isBamini(r.font);
      return {
        id: r.id,
        name: r.name,
        title2: r.title2 || '',
        cat: r.cat || 'General',
        font: r.font || '',
        font2: r.font2 || '',
        key: r.key || '',
        notes: r.notes || '',
        tags: r.tags || '',
        firstLine: extractFirstLine(r.lyrics, r.font),
        slideCount: slides.length,
        isConverted: Boolean(isConverted)
      };
    });

    res.json(songs);
  }
  catch (err)
  {
    console.error('Error fetching songs:', err);
    res.status(500).json({ error: err.message });
  }
});

// API: Full Song Content & Lyrics Search with Pre-Computed Phonetic In-Memory Index
app.get('/api/songs/search', (req, res) =>
{
  try
  {
    const q = req.query.q ? String(req.query.q).trim() : '';
    if (!q)
    {
      return res.json([]);
    }
    if (q.length > 200)
    {
      return res.status(400).json({ error: 'Search query too long' });
    }

    const limit = req.query.limit ? Math.min(Number(req.query.limit) || 500, 2000) : 500;

    // Precompute query pattern and lowercases for search query once
    const qPattern = compileQueryPattern(q);
    const qLower = q.toLowerCase();

    const matches = [];

    // Lazily build index if not yet populated
    if (songSearchIndex.size === 0)
    {
      initSongSearchIndex();
    }

    const hasWildcard = q.includes('*');
    const qCleanLower = qLower.replace(/\*/g, '').trim();
    const isStartMatch = (match, text) =>
    {
      if (!match || !match.matched) return false;
      if (match.isTextMatch)
      {
        const cleanText = (text || '').trimStart().toLowerCase();
        return Boolean(qCleanLower) && cleanText.startsWith(qCleanLower);
      }
      return (match.relativeStart || 0) === 0;
    };

    const getTitleTier = (text, keys, stripKeys) =>
    {
      const textLower = (text || '').toLowerCase();
      const trimmedLower = textLower.trimStart();

      // Rank 1 / 2: direct non-phonetic text match (when query has no wildcard)
      if (!hasWildcard && trimmedLower)
      {
        if (trimmedLower.startsWith(qLower)) return 1;
        if (trimmedLower.includes(qLower)) return 2;
      }

      // Rank 3 / 4: phonetic match (start vs middle)
      if (keys && keys.length > 0)
      {
        const match = matchFlatTokenRange(keys, stripKeys, 0, keys.length, qPattern, qLower, text);
        if (match.matched)
        {
          return isStartMatch(match, text) ? 3 : 4;
        }
      }

      return 99;
    };

    for (const song of songSearchIndex.values())
    {
      let songMatched = false;
      let matchTier = 99;
      let matchedSlideIndex = 1;
      let matchedLine = '';
      let matchedTerm = '';
      let totalMatchesInSong = 0;

      // 1. Check title / alternate title first (Ranks 1-2: non-phonetic, Ranks 3-4: phonetic)
      const nameTier = getTitleTier(song.name, song.nameKeys, song.nameStripKeys);
      const title2Tier = song.title2
        ? getTitleTier(song.title2, song.title2Keys, song.title2StripKeys)
        : 99;
      matchTier = Math.min(nameTier, title2Tier);

      if (matchTier <= 4)
      {
        songMatched = true;
        matchedSlideIndex = 1;
        matchedLine = song.firstLine || song.name;
        matchedTerm = q;
        totalMatchesInSong = 1;
      }
      else if (Array.isArray(song.slides))
      {
        // 2. Search slides (Rank 5: slide 1 start, Rank 6: slide 1 mid or other slides)
        for (let sIdx = 0; sIdx < song.slides.length; sIdx++)
        {
          const s = song.slides[sIdx];
          const sFull = song.slideKeysList ? song.slideKeysList[sIdx] : [];
          const sStrip = song.slideStripKeysList ? song.slideStripKeysList[sIdx] : null;

          const slideMatch = matchFlatTokenRange(sFull, sStrip, 0, sFull.length, qPattern, qLower, s.cleanSlide);
          if (slideMatch.matched)
          {
            totalMatchesInSong++;
            if (!songMatched)
            {
              songMatched = true;
              matchedSlideIndex = s.slideIndex;
              if (s.slideIndex === 1)
              {
                const slide1Plain = Array.isArray(s.lines) && s.lines.length > 0
                  ? s.lines.join(' ')
                  : (s.cleanSlide || '').replace(/<[^>]*>/g, ' ');
                const slide1Trimmed = slide1Plain.trimStart().toLowerCase();
                const isDirectStart = !hasWildcard && slide1Trimmed.startsWith(qLower);
                matchTier = (isDirectStart || isStartMatch(slideMatch, slide1Plain)) ? 5 : 6;
              }
              else
              {
                matchTier = 6;
              }

              // Extract matched words deterministically on-the-fly
              let matchedWords = [];
              if (slideMatch.isTextMatch)
              {
                matchedWords = [q];
              }
              else
              {
                const textWithoutHtml = (s.cleanSlide || '').replace(/<[^>]*>/g, ' ');
                const sTokens = tokenizeText(textWithoutHtml);
                const relStart = slideMatch.relativeStart || 0;
                const mLen = slideMatch.matchLength || 1;
                matchedWords = sTokens.slice(relStart, relStart + mLen);
                if (matchedWords.length === 0) matchedWords = [q];
              }
              matchedTerm = matchedWords.join(' ') || q;

              // Find specific line(s) within this slide for preview snippet
              if (Array.isArray(s.lines) && s.lines.length > 0)
              {
                if (!slideMatch.isTextMatch)
                {
                  const relStart = slideMatch.relativeStart || 0;
                  const mLen = Math.max(1, slideMatch.matchLength || 1);
                  const relEnd = relStart + mLen - 1;
                  let tokenCursor = 0;
                  let startLineIdx = -1;
                  let endLineIdx = -1;

                  for (let li = 0; li < s.lines.length; li++)
                  {
                    const lineTokCount = tokenizeText(s.lines[li]).length;
                    if (lineTokCount === 0) continue;
                    const lineStartTok = tokenCursor;
                    const lineEndTok = tokenCursor + lineTokCount - 1;
                    if (startLineIdx === -1 && relStart >= lineStartTok && relStart <= lineEndTok)
                    {
                      startLineIdx = li;
                    }
                    if (relEnd >= lineStartTok && relEnd <= lineEndTok)
                    {
                      endLineIdx = li;
                      break;
                    }
                    tokenCursor += lineTokCount;
                  }

                  if (startLineIdx !== -1)
                  {
                    matchedLine = s.lines.slice(startLineIdx).join(' ');
                  }
                }

                if (!matchedLine)
                {
                  const qTermLower = qLower.replace(/\*/g, '').trim();
                  if (qTermLower)
                  {
                    const foundIdx = s.lines.findIndex(l => typeof l === 'string' && l.toLowerCase().includes(qTermLower));
                    if (foundIdx !== -1)
                    {
                      matchedLine = s.lines.slice(foundIdx).join(' ');
                    }
                  }
                }
                if (!matchedLine)
                {
                  matchedLine = s.lines.join(' ');
                }
              }
            }
          }
        }
      }

      if (songMatched)
      {
        matches.push({
          id: song.id,
          name: song.name,
          title2: song.title2,
          cat: 'General',
          font: song.font,
          slideCount: song.slideCount,
          matchedSlideIndex,
          matchedLine,
          matchedTerm,
          totalMatches: totalMatchesInSong,
          firstLine: song.firstLine,
          isConverted: song.isConverted,
          _tier: matchTier
        });
      }
    }

    matches.sort((a, b) =>
    {
      if (a._tier !== b._tier) return a._tier - b._tier;
      return songSearchNameCollator.compare(a.name, b.name);
    });

    const totalMatches = matches.length;
    const isTruncated = totalMatches > limit;
    const results = (isTruncated ? matches.slice(0, limit) : matches).map(({ _tier, ...item }) => item);

    res.set('X-Total-Matches', String(totalMatches));
    res.set('X-Results-Limit', String(limit));
    res.set('X-Results-Truncated', isTruncated ? 'true' : 'false');
    res.json(results);
  }
  catch (err)
  {
    console.error('Error during song content search:', err);
    res.status(500).json({ error: err.message });
  }
});

function buildSongDetailResponse(songId)
{
  const indexed = songSearchIndex.get(songId);
  if (indexed)
  {
    const formattedSlides = (indexed.slides || []).map(s => ({
      slideIndex: s.slideIndex,
      songId: indexed.id,
      songid: indexed.id,
      rawSlide: s.cleanSlide,
      lines: s.lines
    }));

    return {
      id: indexed.id,
      name: indexed.name,
      title2: indexed.title2 || '',
      cat: indexed.cat || 'General',
      font: indexed.font || '',
      font2: '',
      key: indexed.key || '',
      notes: indexed.notes || '',
      tags: indexed.tags || '',
      lyrics: indexed.convertedLyrics || indexed.lyrics,
      rawLyrics: indexed.rawLyrics || indexed.lyrics,
      lyrics2: '',
      firstLine: indexed.firstLine || '',
      slides: formattedSlides,
      slideCount: indexed.slideCount || formattedSlides.length,
      isConverted: Boolean(indexed.isConverted),
      revision: computeSongRevision(indexed)
    };
  }

  if (!stmtGetSongFullById)
  {
    stmtGetSongFullById = smDb.prepare('SELECT id, name, title2, cat, font, font2, key, notes, tags, lyrics, lyrics2 FROM sm WHERE id = ?');
  }
  const song = stmtGetSongFullById.get(songId);
  if (!song) return null;

  const needsConversion = isBamini(song.font);
  const convertedLyrics = needsConversion ? baminiToUnicode(song.lyrics) : song.lyrics;

  const rawSlides = (convertedLyrics || '').split('<slide>');
  const slides = [];
  rawSlides.forEach((s) =>
  {
    const clean = s.trim();
    if (!clean) return;
    const lines = clean.split(/<BR>|\r?\n/i).map(l => l.replace(/<[^>]*>/g, '').trim());
    while (lines.length > 0 && !lines[0]) lines.shift();
    while (lines.length > 0 && !lines[lines.length - 1]) lines.pop();
    if (lines.length > 0)
    {
      slides.push({
        slideIndex: slides.length + 1,
        songId: song.id,
        songid: song.id,
        rawSlide: s,
        lines: lines
      });
    }
  });

  return {
    ...song,
    lyrics: convertedLyrics,
    rawLyrics: song.lyrics,
    firstLine: extractFirstLine(song.lyrics, song.font),
    slides,
    slideCount: slides.length,
    isConverted: Boolean(needsConversion),
    revision: computeSongRevision(song)
  };
}

let stmtGetSongFullById = null;

// ---------------------------------------------------------------------------
// Song JSON Export & Import Apply Endpoints (Diff/compare runs client-side)
// ---------------------------------------------------------------------------
const SM_JSON_ARRAY_FIELDS = new Set(['slidelabels']);
const SM_IMPORT_WRITABLE_FIELDS = [
  'name', 'cat', 'font', 'font2', 'timestamp', 'yvideo', 'bkgndfname', 'key',
  'copy', 'notes', 'lyrics', 'lyrics2', 'title2', 'tags', 'slideseq', 'rating',
  'chordsavailable', 'usagecount', 'subcat',
  'slidelabels', 'writer', 'composer', 'singer',
  'year', 'language', 'source_name', 'source_slug', 'source_url', 'source_updated'
];

function parseJsonColumnForExport(val)
{
  if (val === null || val === undefined || val === '') return null;
  if (typeof val !== 'string') return val;
  try
  {
    return JSON.parse(val);
  }
  catch (_)
  {
    return val;
  }
}

function serializeColumnForImport(field, val)
{
  if (val === undefined) return undefined;
  if (val === null) return null;
  if (SM_JSON_ARRAY_FIELDS.has(field))
  {
    if (typeof val === 'string')
    {
      const trimmed = val.trim();
      if (!trimmed) return null;
      return trimmed;
    }
    return JSON.stringify(val);
  }
  if (field === 'year' || field === 'rating' || field === 'usagecount')
  {
    if (val === '' || val === null) return null;
    const num = Number(val);
    return Number.isFinite(num) ? Math.trunc(num) : null;
  }
  if (field === 'chordsavailable')
  {
    if (val === '' || val === null) return null;
    if (typeof val === 'boolean') return val ? 1 : 0;
    return val;
  }
  if (typeof val === 'object')
  {
    return JSON.stringify(val);
  }
  return String(val);
}

function createSongsDbBackup()
{
  const backupsDir = path.join(dataDir, 'backups');
  if (!fs.existsSync(backupsDir))
  {
    fs.mkdirSync(backupsDir, { recursive: true });
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupFileName = `songs-backup-${stamp}.db`;
  const backupPath = path.join(backupsDir, backupFileName);
  const safeSqlPath = backupPath.replace(/'/g, "''");

  try
  {
    smDb.exec(`VACUUM INTO '${safeSqlPath}'`);
  }
  catch (_)
  {
    smDb.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    fs.copyFileSync(smDbPath, backupPath);
  }
  return backupFileName;
}

app.get('/api/songs/export', (req, res) =>
{
  try
  {
    const colInfo = smDb.prepare('PRAGMA table_info(sm)').all();
    const availableCols = colInfo.map(c => c.name);
    const rows = smDb.prepare(`SELECT ${availableCols.map(c => `"${c}"`).join(', ')} FROM sm ORDER BY id ASC`).all();

    const songs = rows.map(row =>
    {
      const obj = {};
      for (const col of availableCols)
      {
        obj[col] = SM_JSON_ARRAY_FIELDS.has(col)
          ? parseJsonColumnForExport(row[col])
          : (row[col] === undefined ? null : row[col]);
      }
      return obj;
    });

    const payload = {
      format: 'verseview-songs',
      version: 1,
      exportedAt: new Date().toISOString(),
      songCount: songs.length,
      fields: availableCols,
      songs
    };

    if (req.query.download === '1' || req.query.download === 'true')
    {
      const dateTag = new Date().toISOString().slice(0, 10);
      res.setHeader('Content-Disposition', `attachment; filename="verseview-songs-${dateTag}.json"`);
    }
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
    res.json(payload);
  }
  catch (err)
  {
    console.error('[Export] Failed to export songs:', err);
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/songs/import/apply', (req, res) =>
{
  const actions = req.body && Array.isArray(req.body.actions) ? req.body.actions : null;
  if (!actions)
  {
    return res.status(400).json({ error: 'Invalid payload: expected { actions: [...] }' });
  }
  if (actions.length === 0)
  {
    return res.json({
      success: true,
      backupFile: null,
      inserted: 0,
      overwritten: 0,
      skipped: 0,
      errors: [],
      totalSongs: songSearchIndex.size
    });
  }

  let backupFile = null;
  try
  {
    backupFile = createSongsDbBackup();
  }
  catch (backupErr)
  {
    console.error('[Import] Backup failed before apply:', backupErr);
    return res.status(500).json({ error: 'Failed to create safety backup before import: ' + backupErr.message });
  }

  const availableCols = new Set(smDb.prepare('PRAGMA table_info(sm)').all().map(c => c.name));
  const writableCols = SM_IMPORT_WRITABLE_FIELDS.filter(c => availableCols.has(c));

  const stmtCheckId = smDb.prepare('SELECT id FROM sm WHERE id = ?');
  const stmtFindMaxId = smDb.prepare('SELECT MAX(id) as maxId FROM sm');
  const insertStmtCache = new Map();
  const updateStmtCache = new Map();

  let inserted = 0;
  let overwritten = 0;
  let skipped = 0;
  const errors = [];

  let inTx = false;
  try
  {
    smDb.exec('BEGIN TRANSACTION');
    inTx = true;

    for (let idx = 0; idx < actions.length; idx++)
    {
      const item = actions[idx];
      if (!item || typeof item !== 'object' || !item.song || typeof item.song !== 'object')
      {
        skipped++;
        errors.push(`Item #${idx + 1}: missing song payload`);
        continue;
      }

      const actionType = item.action;
      const song = item.song;

      if (actionType === 'insert')
      {
        const cols = [];
        const vals = [];

        const rawId = Number(song.id);
        if (item.preserveId && Number.isInteger(rawId) && rawId > 0)
        {
          const exists = stmtCheckId.get(rawId);
          if (!exists)
          {
            cols.push('id');
            vals.push(rawId);
          }
        }

        for (const col of writableCols)
        {
          if (Object.prototype.hasOwnProperty.call(song, col))
          {
            const serialized = serializeColumnForImport(col, song[col]);
            if (serialized !== undefined)
            {
              cols.push(col);
              vals.push(serialized);
            }
          }
        }

        if (!cols.includes('name') || !String(vals[cols.indexOf('name')] || '').trim())
        {
          skipped++;
          errors.push(`Item #${idx + 1}: skipped insert because song title (name) is empty`);
          continue;
        }

        if (!cols.includes('lyrics'))
        {
          cols.push('lyrics');
          vals.push('');
        }
        if (!cols.includes('timestamp'))
        {
          cols.push('timestamp');
          vals.push(new Date().toLocaleString('en-US', { hour12: false }));
        }

        const colSql = cols.map(c => `"${c}"`).join(', ');
        let insertStmt = insertStmtCache.get(colSql);
        if (!insertStmt)
        {
          const placeholders = cols.map(() => '?').join(', ');
          insertStmt = smDb.prepare(`INSERT INTO sm (${colSql}) VALUES (${placeholders})`);
          insertStmtCache.set(colSql, insertStmt);
        }
        insertStmt.run(...vals);
        inserted++;
      }
      else if (actionType === 'overwrite')
      {
        const targetId = Number(item.targetId);
        if (!Number.isInteger(targetId) || targetId <= 0)
        {
          skipped++;
          errors.push(`Item #${idx + 1}: invalid targetId for overwrite`);
          continue;
        }
        const exists = stmtCheckId.get(targetId);
        if (!exists)
        {
          skipped++;
          errors.push(`Item #${idx + 1}: target song ID ${targetId} no longer exists`);
          continue;
        }

        const setClauses = [];
        const vals = [];
        for (const col of writableCols)
        {
          if (Object.prototype.hasOwnProperty.call(song, col))
          {
            const serialized = serializeColumnForImport(col, song[col]);
            if (serialized !== undefined)
            {
              if (col === 'name' && !String(serialized || '').trim()) continue;
              setClauses.push(`"${col}" = ?`);
              vals.push(serialized);
            }
          }
        }

        if (setClauses.length === 0)
        {
          skipped++;
          continue;
        }

        vals.push(targetId);
        const setClauseSql = setClauses.join(', ');
        let updateStmt = updateStmtCache.get(setClauseSql);
        if (!updateStmt)
        {
          updateStmt = smDb.prepare(`UPDATE sm SET ${setClauseSql} WHERE id = ?`);
          updateStmtCache.set(setClauseSql, updateStmt);
        }
        updateStmt.run(...vals);
        overwritten++;
      }
      else
      {
        skipped++;
      }
    }

    // Keep sqlite_sequence synced if any explicit IDs were inserted
    try
    {
      const maxRow = stmtFindMaxId.get();
      if (maxRow && maxRow.maxId)
      {
        smDb.prepare("UPDATE sqlite_sequence SET seq = MAX(seq, ?) WHERE name = 'sm'").run(Number(maxRow.maxId));
      }
    }
    catch (_) {}

    smDb.exec('COMMIT');
    inTx = false;
  }
  catch (txErr)
  {
    if (inTx)
    {
      try { smDb.exec('ROLLBACK'); } catch (_) {}
    }
    console.error('[Import] Transaction rolled back:', txErr);
    return res.status(500).json({ error: 'Import failed and was rolled back (backup saved): ' + txErr.message, backupFile });
  }

  initSongSearchIndex();
  clearCleanerCache();
  try
  {
    io.emit('songs:changed', {
      action: 'import',
      inserted,
      overwritten,
      total: songSearchIndex.size
    });
  }
  catch (_) {}

  res.json({
    success: true,
    backupFile,
    inserted,
    overwritten,
    skipped,
    errors,
    totalSongs: songSearchIndex.size
  });
});

app.get('/api/songs/:id', (req, res) =>
{
  try
  {
    const songId = Number(req.params.id);
    const detail = buildSongDetailResponse(songId);
    if (!detail)
    {
      return res.status(404).json({ error: 'Song not found' });
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json(detail);
  }
  catch (err)
  {
    res.status(500).json({ error: err.message });
  }
});

app.post('/api/songs', (req, res) =>
{
  try
  {
    const { name, title2, cat, font, tags, lyrics } = req.body;
    if (!name || !lyrics)
    {
      return res.status(400).json({ error: 'Name and lyrics are required' });
    }
    if (typeof name !== 'string' || name.length > 255)
    {
      return res.status(400).json({ error: 'Song title must be 255 characters or fewer' });
    }
    if (typeof lyrics !== 'string' || lyrics.length > 200000)
    {
      return res.status(400).json({ error: 'Song lyrics too large (maximum 200KB)' });
    }
    if (title2 && (typeof title2 !== 'string' || title2.length > 255))
    {
      return res.status(400).json({ error: 'Alternate title must be 255 characters or fewer' });
    }
    if (cat && (typeof cat !== 'string' || cat.length > 100))
    {
      return res.status(400).json({ error: 'Category must be 100 characters or fewer' });
    }
    if (font && (typeof font !== 'string' || font.length > 100))
    {
      return res.status(400).json({ error: 'Font name must be 100 characters or fewer' });
    }
    if (tags && (typeof tags !== 'string' || tags.length > 500))
    {
      return res.status(400).json({ error: 'Tags must be 500 characters or fewer' });
    }

    const stmt = smDb.prepare(
      'INSERT INTO sm (name, title2, cat, font, tags, lyrics, lyrics2) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    const result = stmt.run(
      name.trim(),
      (title2 || '').trim(),
      (cat || 'General').trim(),
      (font || '').trim(),
      (tags || '').trim(),
      lyrics.trim(),
      ''
    );
    const newId = Number(result.lastInsertRowid);

    const created = smDb.prepare('SELECT id, name, title2, cat, font, font2, key, notes, tags, lyrics, lyrics2 FROM sm WHERE id = ?').get(newId);
    const indexed = indexSongRecord(created);
    if (indexed)
    {
      songSearchIndex.set(indexed.id, indexed);
      refreshSongsListCache({ action: 'create', songId: indexed.id });
    }
    res.status(201).json({ ...created, revision: computeSongRevision(created) });
  }
  catch (err)
  {
    res.status(500).json({ error: err.message });
  }
});

app.put('/api/songs/:id', (req, res) =>
{
  try
  {
    const songId = Number(req.params.id);
    const existing = smDb.prepare('SELECT * FROM sm WHERE id = ?').get(songId);
    if (!existing)
    {
      return res.status(404).json({ error: 'Song not found', deleted: true });
    }

    // Optimistic concurrency check when client provides baseRevision
    if (req.body && req.body.baseRevision)
    {
      const currentRevision = computeSongRevision(existing);
      if (String(req.body.baseRevision) !== currentRevision)
      {
        const latestSong = buildSongDetailResponse(songId);
        return res.status(409).json({
          error: 'Song was modified by another presenter',
          conflict: true,
          latestSong
        });
      }
    }

    // Only update fields explicitly provided in req.body. Hidden / unedited fields remain completely untouched.
    const allowedFields = ['name', 'title2', 'cat', 'font', 'font2', 'tags', 'lyrics', 'lyrics2', 'key', 'notes', 'yvideo', 'bkgndfname', 'copy', 'subcat', 'slideseq'];
    const fieldsToUpdate = {};

    const maxLens = {
      name: 255,
      title2: 255,
      cat: 100,
      subcat: 100,
      font: 100,
      font2: 100,
      key: 50,
      tags: 500,
      lyrics: 200000,
      lyrics2: 200000,
      notes: 10000,
      copy: 255,
      yvideo: 500,
      bkgndfname: 500,
      slideseq: 500
    };

    for (const field of allowedFields)
    {
      if (req.body[field] !== undefined)
      {
        const val = typeof req.body[field] === 'string' ? req.body[field].trim() : req.body[field];
        if (typeof val === 'string' && maxLens[field] && val.length > maxLens[field])
        {
          return res.status(400).json({ error: `Field '${field}' exceeds maximum length of ${maxLens[field]} characters` });
        }
        fieldsToUpdate[field] = val;
      }
    }

    if (fieldsToUpdate.name === '')
    {
      return res.status(400).json({ error: 'Song title cannot be empty' });
    }

    const setClauses = [];
    const params = [];
    for (const [key, val] of Object.entries(fieldsToUpdate))
    {
      setClauses.push(`${key} = ?`);
      params.push(val);
    }

    if (setClauses.length > 0)
    {
      params.push(songId);
      const sql = `UPDATE sm SET ${setClauses.join(', ')} WHERE id = ?`;
      smDb.prepare(sql).run(...params);
    }

    const updated = smDb.prepare('SELECT id, name, title2, cat, font, font2, key, notes, tags, lyrics, lyrics2 FROM sm WHERE id = ?').get(songId);
    const indexed = indexSongRecord(updated);
    if (indexed)
    {
      songSearchIndex.set(indexed.id, indexed);
      refreshSongsListCache({ action: 'update', songId: indexed.id });
    }
    clearCleanerCache();
    res.json({ ...updated, revision: computeSongRevision(updated) });
  }
  catch (err)
  {
    res.status(500).json({ error: err.message });
  }
});

app.delete('/api/songs/:id', (req, res) =>
{
  try
  {
    const songId = Number(req.params.id);
    const stmt = smDb.prepare('DELETE FROM sm WHERE id = ?');
    stmt.run(songId);
    songsCleaner.checkpointAndVacuum(smDb);
    songSearchIndex.delete(songId);
    refreshSongsListCache({ action: 'delete', songId });
    res.json({ success: true, deletedId: songId });
  }
  catch (err)
  {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// Songs Maintenance & Duplicate Remover Endpoints
// ---------------------------------------------------------------------------
let cleanerCache = {
  exact: null,
  diffTitle: null,
  similar: null,
  errors: null,
  bamini: null,
  summary: null,
  cacheTime: 0
};

const CLEANER_CACHE_TTL = 30000; // 30 seconds

function isCleanerCacheValid()
{
  return (Date.now() - cleanerCache.cacheTime) < CLEANER_CACHE_TTL;
}

function clearCleanerCache()
{
  cleanerCache = {
    exact: null,
    diffTitle: null,
    similar: null,
    errors: null,
    bamini: null,
    summary: null,
    cacheTime: 0
  };
}

// 0. High-level Summary for Cleaner Hub Badges
app.get('/api/songs-cleaner/summary', (req, res) =>
{
  try
  {
    const forceRefresh = req.query.refresh === 'true';
    if (!forceRefresh && isCleanerCacheValid() && cleanerCache.summary)
    {
      return res.json(cleanerCache.summary);
    }

    const totalSongs = smDb.prepare('SELECT COUNT(*) as count FROM sm').get()?.count || 0;

    // Load or calculate exact duplicates
    if (!cleanerCache.exact || forceRefresh)
    {
      cleanerCache.exact = songsCleaner.findExactDuplicates(smDb);
    }

    // Load or calculate diff title duplicates
    if (!cleanerCache.diffTitle || forceRefresh)
    {
      cleanerCache.diffTitle = songsCleaner.findDifferentTitleDuplicates(smDb);
    }

    // Load or calculate Bamini status
    if (!cleanerCache.bamini || forceRefresh)
    {
      cleanerCache.bamini = songsCleaner.analyzeBaminiConversion(smDb);
    }

    const summary = {
      totalSongs,
      exactDuplicateGroups: cleanerCache.exact.totalGroups,
      exactDuplicateSongs: cleanerCache.exact.totalDuplicateSongs,
      diffTitleGroups: cleanerCache.diffTitle.totalGroups,
      diffTitleDuplicateSongs: cleanerCache.diffTitle.totalDuplicateSongs,
      baminiTotal: cleanerCache.bamini.totalBaminiSongs,
      baminiClean: cleanerCache.bamini.cleanCount,
      baminiSuspicious: cleanerCache.bamini.suspiciousCount
    };

    cleanerCache.summary = summary;
    cleanerCache.cacheTime = Date.now();
    res.json(summary);
  }
  catch (err)
  {
    console.error('Error fetching cleaner summary:', err);
    res.status(500).json({ error: err.message });
  }
});

// 1. Exact Duplicate Songs (Same Title & Content)
app.get('/api/songs-cleaner/exact-duplicates', (req, res) =>
{
  try
  {
    const forceRefresh = req.query.refresh === 'true';
    if (!forceRefresh && isCleanerCacheValid() && cleanerCache.exact)
    {
      return res.json(cleanerCache.exact);
    }

    const data = songsCleaner.findExactDuplicates(smDb);
    cleanerCache.exact = data;
    cleanerCache.cacheTime = Date.now();
    res.json(data);
  }
  catch (err)
  {
    console.error('Error finding exact duplicates:', err);
    res.status(500).json({ error: err.message });
  }
});

// 2. Duplicate Songs with Different Title (Same Content, Different Title)
app.get('/api/songs-cleaner/diff-title-duplicates', (req, res) =>
{
  try
  {
    const forceRefresh = req.query.refresh === 'true';
    if (!forceRefresh && isCleanerCacheValid() && cleanerCache.diffTitle)
    {
      return res.json(cleanerCache.diffTitle);
    }

    const data = songsCleaner.findDifferentTitleDuplicates(smDb);
    cleanerCache.diffTitle = data;
    cleanerCache.cacheTime = Date.now();
    res.json(data);
  }
  catch (err)
  {
    console.error('Error finding diff-title duplicates:', err);
    res.status(500).json({ error: err.message });
  }
});

// 3. Similar / Near-Duplicate Songs (Content More or Less Same)
app.get('/api/songs-cleaner/similar-duplicates', (req, res) =>
{
  try
  {
    const forceRefresh = req.query.refresh === 'true';
    const minSimilarity = Math.max(50, Math.min(98, Number(req.query.similarity) || 70));

    if (!forceRefresh && isCleanerCacheValid() && cleanerCache.similar)
    {
      return res.json(cleanerCache.similar);
    }

    const data = songsCleaner.findSimilarDuplicates(smDb, minSimilarity);
    cleanerCache.similar = data;
    cleanerCache.cacheTime = Date.now();
    res.json(data);
  }
  catch (err)
  {
    console.error('Error finding similar duplicates:', err);
    res.status(500).json({ error: err.message });
  }
});

// 4. Songs Error Analyse (Mixed Fonts, Typos, Language Misuse, Slide Structure)
app.get('/api/songs-cleaner/error-analysis', (req, res) =>
{
  try
  {
    const forceRefresh = req.query.refresh === 'true';
    if (!forceRefresh && isCleanerCacheValid() && cleanerCache.errors)
    {
      return res.json(cleanerCache.errors);
    }

    const data = songsCleaner.analyzeSongErrors(smDb);
    cleanerCache.errors = data;
    cleanerCache.cacheTime = Date.now();
    res.json(data);
  }
  catch (err)
  {
    console.error('Error analyzing song errors:', err);
    res.status(500).json({ error: err.message });
  }
});

// 5. Bamini to Unicode Converter Analysis (Clean vs Suspicious)
app.get('/api/songs-cleaner/bamini-analysis', (req, res) =>
{
  try
  {
    const forceRefresh = req.query.refresh === 'true';
    if (!forceRefresh && isCleanerCacheValid() && cleanerCache.bamini)
    {
      return res.json(cleanerCache.bamini);
    }

    const data = songsCleaner.analyzeBaminiConversion(smDb);
    cleanerCache.bamini = data;
    cleanerCache.cacheTime = Date.now();
    res.json(data);
  }
  catch (err)
  {
    console.error('Error analyzing Bamini songs:', err);
    res.status(500).json({ error: err.message });
  }
});

// Mass Convert Clean Bamini Songs
app.post('/api/songs-cleaner/convert-clean-bamini', (req, res) =>
{
  try
  {
    const targetFont = (req.body && req.body.targetFont) ? String(req.body.targetFont).trim() : 'Baloo Thambi';
    const result = songsCleaner.massConvertCleanBamini(smDb, dataDir, songsDbFileName, targetFont);

    // Rebuild in-memory search index for updated songs
    initSongSearchIndex();
    clearCleanerCache();

    res.json(result);
  }
  catch (err)
  {
    console.error('Error mass converting clean Bamini songs:', err);
    res.status(500).json({ error: err.message });
  }
});

// Convert Single Song after side-by-side review
app.post('/api/songs-cleaner/convert-single-bamini', (req, res) =>
{
  try
  {
    const songId = Number(req.body.id);
    if (!songId || isNaN(songId))
    {
      return res.status(400).json({ error: 'Valid song ID required' });
    }

    const updatedLyrics = req.body.lyrics !== undefined ? String(req.body.lyrics) : null;
    const targetFont = (req.body.targetFont) ? String(req.body.targetFont).trim() : 'Baloo Thambi';

    const result = songsCleaner.convertSingleBamini(smDb, dataDir, songsDbFileName, songId, updatedLyrics, targetFont);

    // Update in-memory index
    const updated = smDb.prepare('SELECT id, name, title2, cat, font, font2, key, notes, tags, lyrics, lyrics2 FROM sm WHERE id = ?').get(songId);
    if (updated)
    {
      const indexed = indexSongRecord(updated);
      if (indexed)
      {
        songSearchIndex.set(indexed.id, indexed);
      }
    }
    refreshSongsListCache({ action: 'update', songId });
    clearCleanerCache();

    res.json(result);
  }
  catch (err)
  {
    console.error('Error converting single Bamini song:', err);
    res.status(500).json({ error: err.message });
  }
});

// Convert single song with mixed Bamini slides to clean Unicode
app.post("/api/songs-cleaner/convert-mixed-bamini-song/:id", (req, res) =>
{
  try
  {
    const songId = Number(req.params.id);
    const targetFont = req.body?.targetFont || "Baloo Thambi";
    const result = songsCleaner.convertSingleMixedBamini(smDb, dataDir, songsDbFileName, songId, targetFont);

    // Re-index
    const updated = smDb.prepare("SELECT id, name, title2, cat, font, font2, key, notes, tags, lyrics, lyrics2 FROM sm WHERE id = ?").get(songId);
    if (updated)
    {
      const indexed = indexSongRecord(updated);
      if (indexed) songSearchIndex.set(indexed.id, indexed);
    }
    refreshSongsListCache({ action: 'update', songId });
    clearCleanerCache();

    res.json(result);
  }
  catch (err)
  {
    console.error("Error converting mixed Bamini song:", err);
    res.status(500).json({ error: err.message });
  }
});

// Mass convert all songs having mixed Bamini keystrokes in Unicode content to clean Unicode
app.post("/api/songs-cleaner/mass-convert-mixed-bamini", (req, res) =>
{
  try
  {
    const targetFont = req.body?.targetFont || "Baloo Thambi";
    const result = songsCleaner.massConvertMixedBamini(smDb, dataDir, songsDbFileName, targetFont);

    // Re-index updated songs
    if (result.convertedIds && result.convertedIds.length > 0)
    {
      for (const id of result.convertedIds)
      {
        const updated = smDb.prepare("SELECT id, name, title2, cat, font, font2, key, notes, tags, lyrics, lyrics2 FROM sm WHERE id = ?").get(id);
        if (updated)
        {
          const indexed = indexSongRecord(updated);
          if (indexed) songSearchIndex.set(indexed.id, indexed);
        }
      }
      refreshSongsListCache({ action: 'bulk', songIds: result.convertedIds });
    }
    clearCleanerCache();

    res.json(result);
  }
  catch (err)
  {
    console.error("Error mass converting mixed Bamini songs:", err);
    res.status(500).json({ error: err.message });
  }
});

// Delete batch of songs (Features 1, 2, 3)
app.post('/api/songs-cleaner/delete', (req, res) =>
{
  try
  {
    const ids = req.body && req.body.ids;
    if (!Array.isArray(ids) || ids.length === 0)
    {
      return res.status(400).json({ error: 'Song IDs array required' });
    }

    const result = songsCleaner.deleteSongsBatch(smDb, dataDir, songsDbFileName, ids);

    for (const id of ids)
    {
      songSearchIndex.delete(Number(id));
    }
    refreshSongsListCache({ action: 'delete', songIds: ids });
    clearCleanerCache();

    res.json(result);
  }
  catch (err)
  {
    console.error('Error deleting duplicate songs:', err);
    res.status(500).json({ error: err.message });
  }
});

// Update single song (from Error Analysis quick-fix editor)
app.post('/api/songs-cleaner/update-song', (req, res) =>
{
  try
  {
    const { id, name, cat, font, lyrics } = req.body;
    const songId = Number(id);
    if (!songId || isNaN(songId))
    {
      return res.status(400).json({ error: 'Valid song ID required' });
    }

    songsCleaner.silentBackupSongsDb(dataDir, songsDbFileName);

    const updateFields = [];
    const params = [];
    if (name !== undefined) { updateFields.push('name = ?'); params.push(String(name).trim()); }
    if (cat !== undefined) { updateFields.push('cat = ?'); params.push(String(cat).trim()); }
    if (font !== undefined) { updateFields.push('font = ?'); params.push(String(font).trim()); }
    if (lyrics !== undefined) { updateFields.push('lyrics = ?'); params.push(String(lyrics).trim()); }

    if (updateFields.length > 0)
    {
      params.push(songId);
      smDb.prepare(`UPDATE sm SET ${updateFields.join(', ')} WHERE id = ?`).run(...params);
      songsCleaner.checkpointAndVacuum(smDb);
    }

    const updated = smDb.prepare('SELECT id, name, title2, cat, font, font2, key, notes, tags, lyrics, lyrics2 FROM sm WHERE id = ?').get(songId);
    if (updated)
    {
      const indexed = indexSongRecord(updated);
      if (indexed) songSearchIndex.set(indexed.id, indexed);
      refreshSongsListCache({ action: 'update', songId });
    }
    clearCleanerCache();

    res.json({ success: true, song: updated });
  }
  catch (err)
  {
    console.error('Error updating song from cleaner:', err);
    res.status(500).json({ error: err.message });
  }
});

// Batch assign "Tamil Bible" font to all songs with Bamini keystroke encoding
app.post('/api/songs-cleaner/batch-assign-tamil-bible', (req, res) =>
{
  try
  {
    const ids = Array.isArray(req.body?.ids) ? req.body.ids : null;
    const result = songsCleaner.batchAssignTamilBibleFont(smDb, dataDir, songsDbFileName, ids);

    // Re-index updated songs in search index
    if (result.updatedIds && result.updatedIds.length > 0)
    {
      for (const id of result.updatedIds)
      {
        const updated = smDb.prepare('SELECT id, name, title2, cat, font, font2, key, notes, tags, lyrics, lyrics2 FROM sm WHERE id = ?').get(id);
        if (updated)
        {
          const indexed = indexSongRecord(updated);
          if (indexed) songSearchIndex.set(indexed.id, indexed);
        }
      }
      refreshSongsListCache();
    }
    clearCleanerCache();

    res.json(result);
  }
  catch (err)
  {
    console.error('Error batch updating Tamil Bible font:', err);
    res.status(500).json({ error: err.message });
  }
});

// API: In-Memory Bible Scripture Search (Offloaded to Worker Thread with In-Process Fallback)
app.get('/api/bible/search', async (req, res) =>
{
  try
  {
    const q = req.query.q ? String(req.query.q).trim() : '';
    if (!q)
    {
      return res.json(req.query.format === 'v2' ? { totalMatches: 0, results: [], hasMore: false } : []);
    }
    if (q.length > 200)
    {
      return res.status(400).json({ error: 'Search query too long' });
    }

    const versionId = req.query.versionId || req.query.version || 'tamil_ovr';
    const fromBook = req.query.fromBook ? parseInt(req.query.fromBook, 10) : 1;
    const toBook = req.query.toBook ? parseInt(req.query.toBook, 10) : 66;
    const limitParam = req.query.limit;
    const isFetchAll = limitParam === 'all' || limitParam === '0' || Number(limitParam) >= 3000;
    const limit = isFetchAll ? 3000 : Math.min(Number(limitParam) || 100, 3000);

    // 1. Offload search to background worker thread (zero main-thread event loop blocking)
    const workerResult = await executeWorkerBibleSearch({
      query: q,
      versionId,
      fromBook,
      toBook,
      limit: isFetchAll ? 'all' : limit
    });

    if (workerResult && workerResult.success)
    {
      res.setHeader('X-Total-Matches', String(workerResult.totalMatches || workerResult.results.length));
      res.setHeader('X-Has-More', workerResult.hasMore ? '1' : '0');

      if (req.query.format === 'v2')
      {
        return res.json({
          totalMatches: workerResult.totalMatches,
          results: workerResult.results,
          hasMore: workerResult.hasMore
        });
      }
      return res.json(workerResult.results);
    }

    // 2. Direct database fallback if worker thread is restarting
    const db = getBibleDb(versionId);
    if (!db)
    {
      return res.json(req.query.format === 'v2' ? { totalMatches: 0, results: [], hasMore: false } : []);
    }

    const minBook = Math.min(fromBook, toBook);
    const maxBook = Math.max(fromBook, toBook);
    const versions = getVersionMetadata();
    const ver = versions.find(v => v.id === versionId || v.file === versionId || v.file === `${versionId}.db`);
    const bookNames = (ver && (ver.booknames || ver.books)) || [];

    const pattern = `%${q.replace(/[%_\*]/g, '')}%`;
    const rows = db.prepare('SELECT wordId, bookNum, chNum, verseNum, word FROM words WHERE bookNum >= ? AND bookNum <= ? AND word LIKE ? LIMIT ?')
                   .all(minBook, maxBook, pattern, limit);

    const results = rows.map(r => {
      const bNum = Number(r.bookNum);
      const bName = (bookNames && bookNames[bNum - 1]) ? bookNames[bNum - 1] : `Book ${bNum}`;
      return {
        wordId: r.wordId,
        bookNum: bNum,
        chNum: Number(r.chNum),
        verseNum: Number(r.verseNum),
        bookName: bName,
        word: cleanBibleVerseText(r.word, versionId),
        versionId: versionId,
        reference: `${bName} ${r.chNum}:${r.verseNum}`,
        matchedTokens: [q],
        matchedWordTokens: [q],
        matchedTerm: q
      };
    });

    res.setHeader('X-Total-Matches', String(results.length));
    res.setHeader('X-Has-More', '0');

    if (req.query.format === 'v2')
    {
      return res.json({
        totalMatches,
        results,
        hasMore
      });
    }

    res.json(results);
  }
  catch (err)
  {
    console.error('Error during Bible search:', err);
    res.status(500).json({ error: err.message });
  }
});

app.get('/api/categories', (req, res) =>
{
  try
  {
    const rows = smDb.prepare("SELECT DISTINCT cat FROM sm WHERE cat IS NOT NULL AND cat != ''").all();
    const catSet = new Set();
    for (const r of rows)
    {
      for (const c of splitSemicolonField(r.cat))
      {
        catSet.add(c);
      }
    }
    const categories = Array.from(catSet).sort((a, b) => a.localeCompare(b));
    res.json(categories);
  }
  catch (err)
  {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// 6. Unified Bible API (versions, structure, chapter texts)
// ---------------------------------------------------------------------------
function parseBoolParam(val)
{
  if (val === undefined || val === null) return undefined;
  if (typeof val === 'boolean') return val;
  const s = String(val).trim().toLowerCase();
  if (s === 'true' || s === '1' || s === 'yes') return true;
  if (s === 'false' || s === '0' || s === 'no') return false;
  return undefined;
}

app.get('/api/bible/versions', (req, res) =>
{
  try
  {
    const versions = getVersionMetadata();

    const rawReturnVersion = req.query.returnVersion ?? req.query.returnVersions;
    const rawReturnStructure = req.query.returnBibleStructure ?? req.query.returnbibleStructure ?? req.query['return bibleStructure'] ?? req.query.returnStructure ?? req.query.bibleStructure;

    const parsedReturnVersion = parseBoolParam(rawReturnVersion);
    const parsedReturnStructure = parseBoolParam(rawReturnStructure);

    let versionId = req.query.versionId || req.query.version || null;
    if (versionId === 'null' || versionId === 'undefined' || versionId === '')
    {
      versionId = null;
    }

    const rawBook = req.query.bookNumber ?? req.query.bookNum;
    const rawChapter = req.query.chapterNumber ?? req.query.chapterNum ?? req.query.chNum;
    const rawVerse = req.query.verseNumber ?? req.query.verseNum;

    const bookNumber = (rawBook !== undefined && rawBook !== null && rawBook !== '' && rawBook !== '0' && rawBook !== 0) ? Number(rawBook) : null;
    const chapterNumber = (rawChapter !== undefined && rawChapter !== null && rawChapter !== '' && rawChapter !== '0' && rawChapter !== 0) ? Number(rawChapter) : null;
    const verseNumber = (rawVerse !== undefined && rawVerse !== null && rawVerse !== '' && rawVerse !== '0' && rawVerse !== 0) ? Number(rawVerse) : null;

    if (!versionId && (parsedReturnStructure === true || (bookNumber && chapterNumber)))
    {
      const availableVer = versions.find(v => v.id === 'tamil_ovr' && v.available) || versions.find(v => v.available);
      versionId = availableVer ? availableVer.id : 'tamil_ovr';
    }

    let shouldReturnVersion;
    if (parsedReturnVersion !== undefined)
    {
      shouldReturnVersion = parsedReturnVersion;
    }
    else
    {
      if (parsedReturnStructure === undefined && !(bookNumber && chapterNumber))
      {
        shouldReturnVersion = true;
      }
      else
      {
        shouldReturnVersion = false;
      }
    }

    const shouldReturnStructure = parsedReturnStructure === true;

    let bibleStructure = null;
    if (shouldReturnStructure && versionId)
    {
      const structure = getBibleStructure(versionId);
      const books = [];
      for (let bNum = 1; bNum <= 66; bNum++)
      {
        const struct = structure ? structure.get(bNum) : null;
        if (struct && struct.verseCounts && struct.verseCounts.length > 0)
        {
          books.push(struct.verseCounts);
        }
      }

      bibleStructure = {
        books
      };
    }

    let chapterTexts = null;
    if (versionId && bookNumber && chapterNumber)
    {
      const db = getBibleDb(versionId);
      if (db)
      {
        let rows;
        if (verseNumber)
        {
          rows = db.prepare(
            'SELECT wordId, word, bookNum, chNum, verseNum FROM words WHERE bookNum = ? AND chNum = ? AND verseNum = ? ORDER BY verseNum'
          ).all(bookNumber, chapterNumber, verseNumber);
        }
        else
        {
          rows = db.prepare(
            'SELECT wordId, word, bookNum, chNum, verseNum FROM words WHERE bookNum = ? AND chNum = ? ORDER BY verseNum'
          ).all(bookNumber, chapterNumber);
        }

        const verseRows = rows.map(r => ({
          ...r,
          word: cleanBibleVerseText(r.word, versionId),
          versionId
        }));

        chapterTexts = {
          version: versionId,
          bookNum: bookNumber,
          chNum: chapterNumber,
          verses: verseRows
        };
      }
    }

    const response = {};
    if (shouldReturnVersion)
    {
      response.versions = versions;
    }
    if (shouldReturnStructure)
    {
      response.bibleStructure = bibleStructure;
    }
    if (chapterTexts)
    {
      response.chapterTexts = chapterTexts;
    }

    res.json(response);
  }
  catch (err)
  {
    res.status(500).json({ error: err.message });
  }
});

// API: Stats & System Info
app.get('/api/stats', (req, res) =>
{
  try
  {
    const songCount = smDb.prepare('SELECT COUNT(*) as count FROM sm').get().count;
    
    let tamilCount = 0;
    const tamilDb = getBibleDb('tamil.db');
    if (tamilDb)
    {
      tamilCount = tamilDb.prepare('SELECT COUNT(*) as count FROM words').get().count;
    }

    const { presenters, displays, total } = getClientSummaries();
    const versions = getVersionMetadata();

    res.json({
      songs: songCount,
      tamilVerses: tamilCount,
      databaseFile: songsDbFileName,
      availableBibles: versions.filter(v => v.available).map(v => v.name),
      clients: {
        presenters: presenters.length,
        displays: displays.length,
        presentersList: presenters,
        displaysList: displays,
        total: total
      },
      currentLive: {
        title: currentState.title,
        status: currentState.status,
        type: currentState.type
      }
    });
  }
  catch (err)
  {
    res.status(500).json({ error: err.message });
  }
});

// API: Detailed Connected Clients List
app.get('/api/clients', (req, res) =>
{
  try
  {
    const summaries = getClientSummaries();
    res.json(summaries);
  }
  catch (err)
  {
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// 6b. Recents API (Collapsible Date Grouped History, ~100 count batching)
// ---------------------------------------------------------------------------
function enrichRecentItem(row)
{
  if (row.item_type === 'song')
  {
    const songId = Number(row.song_id);
    const slideIndex = Math.max(1, Number(row.slide_index) || 1);

    const indexed = songSearchIndex.get(songId);
    if (indexed)
    {
      const totalSlides = indexed.slideCount || 1;
      const validSlideIndex = Math.min(slideIndex, totalSlides);
      const targetSlide = (indexed.slides && indexed.slides[validSlideIndex - 1]) || null;
      const snippet = targetSlide ? (targetSlide.lines || []).join('\n') : (indexed.firstLine || '');

      return {
        id: row.id,
        item_type: 'song',
        song_id: songId,
        slide_index: validSlideIndex,
        total_slides: totalSlides,
        title: indexed.name || ('Song #' + songId),
        title2: indexed.title2 || '',
        category: indexed.cat || 'Song',
        font: indexed.font || '',
        font2: '',
        snippet: snippet,
        created_at: row.created_at,
        time_str: row.time_str
      };
    }

    let title = 'Song #' + songId;
    let title2 = '';
    let cat = 'Song';
    let font = '';
    let font2 = '';
    let totalSlides = 1;
    let snippet = '';

    try
    {
      const songRow = getSongById(songId);
      if (songRow)
      {
        title = songRow.name || title;
        title2 = songRow.title2 || '';
        cat = songRow.cat || 'Song';
        font = songRow.font || '';
        font2 = songRow.font2 || '';
        const needsConversion = isBamini(songRow.font);
        const convertedLyrics = needsConversion ? baminiToUnicode(songRow.lyrics) : songRow.lyrics;
        const rawSlides = (convertedLyrics || '').split('<slide>');
        const validSlides = [];
        rawSlides.forEach((s) =>
        {
          const clean = s.trim();
          if (!clean) return;
          const lines = clean.split(/<BR>|\r?\n/i).map(l => l.replace(/<[^>]*>/g, '').trim()).filter(Boolean);
          if (lines.length > 0) validSlides.push(lines);
        });
        totalSlides = validSlides.length || 1;
        const targetLines = validSlides[slideIndex - 1] || [];
        snippet = targetLines.join('\n');
      }
    }
    catch (e) {}

    return {
      id: row.id,
      item_type: 'song',
      song_id: songId,
      slide_index: slideIndex,
      total_slides: totalSlides,
      title: title,
      title2: title2,
      category: cat,
      font: font,
      font2: font2,
      snippet: snippet,
      created_at: row.created_at,
      time_str: row.time_str
    };
  }
  else
  {
    const versionId = row.bible_version || 'tamil';
    const bookNum = Number(row.book_num) || 1;
    const chNum = Number(row.chapter_num) || 1;
    const verseNum = Number(row.verse_num) || 1;

    const versions = getVersionMetadata();
    const ver = versions.find(v => v.id === versionId || v.file === versionId || v.dbFile === versionId);
    const versionName = ver ? ver.name : versionId;
    let bookName = `Book ${bookNum}`;
    if (ver && ver.books && ver.books[bookNum - 1])
    {
      bookName = ver.books[bookNum - 1];
    }

    let snippet = '';
    const memVerse = getVerseFromMemory(versionId, bookNum, chNum, verseNum);
    if (memVerse && memVerse.word)
    {
      snippet = memVerse.word;
    }
    else
    {
      try
      {
        const db = getBibleDb(versionId);
        if (db)
        {
          const stmt = getBibleVerseStmt(db);
          const verseRow = stmt.get(bookNum, chNum, verseNum);
          if (verseRow && verseRow.word) snippet = verseRow.word;
        }
      }
      catch (e) {}
    }

    return {
      id: row.id,
      item_type: 'bible',
      bible_version: versionId,
      version_name: versionName,
      book_num: bookNum,
      chapter_num: chNum,
      verse_num: verseNum,
      book_name: bookName,
      title: `${bookName} ${chNum}:${verseNum}`,
      reference: `${bookName} ${chNum}:${verseNum}`,
      snippet: snippet,
      created_at: row.created_at,
      time_str: row.time_str
    };
  }
}

app.get('/api/recents', (req, res) =>
{
  try
  {
    const todayRow = recentsDb.prepare("SELECT date('now', 'localtime') as today").get();
    const todayDate = todayRow ? todayRow.today : new Date().toISOString().slice(0, 10);

    // Fast incremental sync for missed projections after an offline blackout
    if (req.query.after_id !== undefined)
    {
      const afterId = Number(req.query.after_id) || 0;
      const rows = recentsDb.prepare(`
        SELECT id, item_type, song_id, slide_index, bible_version, book_num, chapter_num, verse_num, created_at,
               date(created_at, 'localtime') as date_str,
               time(created_at, 'localtime') as time_str
        FROM recents
        WHERE id > ?
        ORDER BY id DESC
        LIMIT 200
      `).all(afterId);
      const items = rows.map(r =>
      {
        const enriched = enrichRecentItem(r);
        enriched.date_str = r.date_str || todayDate;
        return enriched;
      });
      res.setHeader('Cache-Control', 'no-store');
      return res.json({
        items,
        todayDate,
        latestId: items.length > 0 ? items[0].id : afterId
      });
    }

    let selectedDates = [];

    if (!req.query.before_date)
    {
      // Initial load: Same day (Today) and any previous day that has entries (full day, not limited by count)
      const allDatesStmt = recentsDb.prepare(`
        SELECT DISTINCT date(created_at, 'localtime') as d
        FROM recents
        ORDER BY d DESC
      `);
      const allDates = allDatesStmt.all().map(r => r.d);

      if (allDates.includes(todayDate))
      {
        selectedDates.push(todayDate);
        const prevDate = allDates.find(d => d < todayDate);
        if (prevDate)
        {
          selectedDates.push(prevDate);
        }
      }
      else
      {
        // Today has no entries yet; take the most recent day with entries
        if (allDates.length > 0)
        {
          selectedDates.push(allDates[0]);
        }
      }
    }
    else
    {
      // Load more: accumulate full days before before_date until item count reaches ~100
      const beforeDate = String(req.query.before_date).trim();
      const prevDatesStmt = recentsDb.prepare(`
        SELECT DISTINCT date(created_at, 'localtime') as d
        FROM recents
        WHERE date(created_at, 'localtime') < ?
        ORDER BY d DESC
      `);
      const availableDates = prevDatesStmt.all(beforeDate).map(r => r.d);

      let accumulatedCount = 0;
      const countStmt = recentsDb.prepare("SELECT COUNT(*) as c FROM recents WHERE date(created_at, 'localtime') = ?");

      for (const d of availableDates)
      {
        selectedDates.push(d);
        const countRow = countStmt.get(d);
        accumulatedCount += (countRow ? countRow.c : 0);
        if (accumulatedCount >= 90)
        {
          break; // Stop after completing this full day
        }
      }
    }

    const days = [];
    // Use indexed timestamp range query: created_at >= startOfDay AND created_at < nextDayStart
    // This utilizes idx_recents_created_at directly instead of running a full-table date() function scan.
    const getItemsStmt = recentsDb.prepare(`
      SELECT id, item_type, song_id, slide_index, bible_version, book_num, chapter_num, verse_num, created_at,
             time(created_at, 'localtime') as time_str
      FROM recents
      WHERE created_at >= datetime(?, 'start of day', 'utc')
        AND created_at < datetime(?, '+1 day', 'start of day', 'utc')
      ORDER BY id DESC
    `);

    for (const dateStr of selectedDates)
    {
      const rows = getItemsStmt.all(dateStr, dateStr);
      const items = rows.map(r => enrichRecentItem(r));
      days.push({
        date: dateStr,
        isToday: (dateStr === todayDate),
        items: items
      });
    }

    let hasMore = false;
    let nextBeforeDate = null;
    if (selectedDates.length > 0)
    {
      const oldestDateInBatch = selectedDates[selectedDates.length - 1];
      const checkOlder = recentsDb.prepare(`
        SELECT 1 FROM recents
        WHERE created_at < datetime(?, 'start of day', 'utc')
        LIMIT 1
      `).get(oldestDateInBatch);

      if (checkOlder)
      {
        hasMore = true;
        nextBeforeDate = oldestDateInBatch;
      }
    }

    res.json({
      days,
      hasMore,
      nextBeforeDate,
      todayDate
    });
  }
  catch (err)
  {
    console.error('Error fetching recents:', err);
    res.status(500).json({ error: err.message });
  }
});

// ---------------------------------------------------------------------------
// 6c. Application Settings & Font Mapper API
// ---------------------------------------------------------------------------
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
    cachedVersionMetadata = null;
    if (io)
    {
      io.emit('settings:changed', { config: currentConfig });
    }
    // If a Bible verse is currently live and secondary Bible setting or font changed, refresh live state immediately
    if (
      currentState &&
      currentState.status === 'live' &&
      currentState.type === 'bible' &&
      currentState.verseInfo &&
      (prevSecondaryBible !== (currentConfig.secondaryBibleVersion || '') || fontMapping)
    )
    {
      currentState = resolveLiveState({
        type: 'bible',
        verseInfo: currentState.verseInfo
      });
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

// ---------------------------------------------------------------------------
// 6d. Root Application Configuration API (config.js -> GET /api/appconfig)
// ---------------------------------------------------------------------------
const appConfigFilePath = path.join(__dirname, 'config.js');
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

// ---------------------------------------------------------------------------
// 7. Static Files & Routing
// ---------------------------------------------------------------------------
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders: (res, filePath) =>
  {
    if (filePath.endsWith('.html') || filePath.endsWith('.css') || filePath.endsWith('.js') || filePath.endsWith('.json'))
    {
      res.setHeader('Cache-Control', 'no-cache');
    }
  }
}));

// Read-only static data access for client-side comparison & offline inspection
app.use('/data', express.static(path.join(__dirname, 'data'), {
  setHeaders: (res, filePath) =>
  {
    res.setHeader('Cache-Control', 'no-cache, no-store, must-revalidate');
  }
}));

// Explicit redirects for clean paths
app.get('/presenter', (req, res) =>
{
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'presenter', 'index.html'));
});

app.get('/display', (req, res) =>
{
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'display', 'index.html'));
});

// OBS Studio Browser Sources
app.get(['/obs', '/obs/'], (req, res) =>
{
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'obs', 'index.html'));
});

// Experimental 3D Animated Projector Display
app.get(['/animator', '/animator/'], (req, res) =>
{
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'animator', 'index.html'));
});

// Duplicate Songs Remover & Database Quality Suite
app.get(['/cleaner', '/cleaner/'], (req, res) =>
{
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'cleaner', 'index.html'));
});

// Song Database Comparer & Diff Inspector (100% Client-Side)
app.get(['/comparer', '/comparer/'], (req, res) =>
{
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'comparer', 'index.html'));
});

// Bible Database Comparer & Diff Inspector (Read-Only, 100% Client-Side)
app.get(['/bible-comparer', '/bible-comparer/'], (req, res) =>
{
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'bible-comparer', 'index.html'));
});

// Song JSON Importer & Exporter (Client-Side Diff & Per-Song Decisions)
app.get(['/importer', '/importer/'], (req, res) =>
{
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'importer', 'index.html'));
});

// Application Settings & Font Mapper
app.get(['/settings', '/settings/'], (req, res) =>
{
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'settings', 'index.html'));
});

app.get(['/obs/1', '/obs1'], (req, res) =>
{
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'obs', '1.html'));
});

app.get(['/obs/2', '/obs2'], (req, res) =>
{
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'obs', '2.html'));
});

app.get(['/obs/3', '/obs3'], (req, res) =>
{
  res.setHeader('Cache-Control', 'no-cache');
  res.sendFile(path.join(__dirname, 'public', 'obs', '3.html'));
});

// 404 for unhandled API routes
app.all('/api/*', (req, res) =>
{
  res.status(404).json({ error: 'Endpoint not found' });
});

// Fallback to public index
app.get('*', (req, res) =>
{
  const publicIndex = path.join(__dirname, 'public', 'index.html');
  if (fs.existsSync(publicIndex))
  {
    res.sendFile(publicIndex);
  }
  else
  {
    res.redirect('/presenter');
  }
});

// ---------------------------------------------------------------------------
// 8. Start HTTP + Socket.io Server
// ---------------------------------------------------------------------------
server.on('error', (err) =>
{
  console.error('Server error:', err);
});

server.listen(PORT, '0.0.0.0', () =>
{
  console.log(`Verse View Server running at http://0.0.0.0:${PORT}`);
  console.log(`Using songs database: ${songsDbFileName}`);
  console.log(`Presenter Console available at: http://0.0.0.0:${PORT}/presenter/`);
  console.log(`Display Output available at:    http://0.0.0.0:${PORT}/display/`);
  initSongSearchIndex();
  initSearchWorker();
  loadConfig();
  loadAppConfig().catch(err => console.warn('[OBS] Initial config load failed:', err));
});
