import express from 'express';
import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import compression from 'compression';
import { Server } from 'socket.io';
import { normalizePresentationActions } from './lib/presentationActions.js';
import { createDb } from './lib/db.js';
import { createBible } from './lib/bible.js';
import { createSongs } from './lib/songs.js';
import { createCleanerComparer } from './lib/cleanerComparer.js';
import { createRecents } from './lib/recents.js';
import { createLiveState } from './lib/liveState.js';
import { createSettings } from './lib/settings.js';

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
// Initialize Modular Services (flat in lib/)
// ---------------------------------------------------------------------------
const db = createDb({
  dataDir,
  normalizePresentationActions
});

const bible = createBible({
  app,
  baseDir: __dirname,
  getBibleDb: db.getBibleDb,
  getBibleStructure: db.getBibleStructure,
  getVersionMetadata: db.getVersionMetadata
});

let cleanerComparer = null;

const songs = createSongs({
  app,
  smDb: db.smDb,
  io,
  getClearCleanerCache: () => (cleanerComparer ? cleanerComparer.clearCleanerCache : null)
});

cleanerComparer = createCleanerComparer({
  app,
  smDb: db.smDb,
  dataDir,
  songsDbFileName: db.songsDbFileName,
  io,
  songSearchIndex: songs.songSearchIndex,
  indexSongRecord: songs.indexSongRecord,
  refreshSongsListCache: songs.refreshSongsListCache,
  initSongSearchIndex: songs.initSongSearchIndex
});

const recents = createRecents({
  app,
  recentsDb: db.recentsDb,
  io,
  songSearchIndex: songs.songSearchIndex,
  getSongById: db.getSongById,
  getVersionMetadata: db.getVersionMetadata,
  getVerseFromMemory: db.getVerseFromMemory,
  getBibleDb: db.getBibleDb,
  getBibleVerseStmt: db.getBibleVerseStmt
});

const liveState = createLiveState({
  app,
  io,
  smDb: db.smDb,
  songsDbFileName: db.songsDbFileName,
  songSearchIndex: songs.songSearchIndex,
  getSongById: db.getSongById,
  getVersionMetadata: db.getVersionMetadata,
  getBibleDb: db.getBibleDb,
  getBibleVerseStmt: db.getBibleVerseStmt,
  getVerseFromMemory: db.getVerseFromMemory,
  getChapterMaxVerseFromMemory: db.getChapterMaxVerseFromMemory,
  getCachedConfig: db.getCachedConfig,
  getQueuesSnapshot: db.getQueuesSnapshot,
  getSongsLibraryVersion: songs.getSongsLibraryVersion,
  getLatestRecentId: recents.getLatestRecentId,
  recordRecentProjection: recents.recordRecentProjection
});

const settings = createSettings({
  app,
  baseDir: __dirname,
  io,
  loadConfig: db.loadConfig,
  saveConfig: db.saveConfig,
  getVersionMetadata: db.getVersionMetadata,
  invalidateVersionMetadata: db.invalidateVersionMetadata,
  getDistinctSongFonts: db.getDistinctSongFonts,
  generateQueueId: db.generateQueueId,
  normalizeQueueItem: db.normalizeQueueItem,
  loadQueues: db.loadQueues,
  saveQueues: db.saveQueues,
  getQueuesSnapshot: db.getQueuesSnapshot,
  getCurrentState: liveState.getCurrentState,
  setCurrentState: liveState.setCurrentState,
  resolveLiveState: liveState.resolveLiveState,
  broadcastState: liveState.broadcastState
});

// Socket.io Real-Time Synchronization ("Last-Click-Wins")
liveState.registerSocketHandlers();

// ---------------------------------------------------------------------------
// Express Middlewares & REST API (preserving exact original route order)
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

liveState.registerStateAndEmphasisRoutes();
songs.registerSongListAndSearchRoutes();
cleanerComparer.registerTransferRoutes(); // Must precede /api/songs/:id
songs.registerSongCrudRoutes();
cleanerComparer.registerCleanerRoutes();
bible.registerBibleSearchRoute();
songs.registerCategoriesRoute();
bible.registerBibleVersionsRoute();
liveState.registerStatsAndClientsRoutes();
recents.registerRecentsRoutes();
settings.registerSettingsRoutes();

// ---------------------------------------------------------------------------
// Static Files & Routing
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
// Start HTTP + Socket.io Server
// ---------------------------------------------------------------------------
server.on('error', (err) =>
{
  console.error('Server error:', err);
});

server.listen(PORT, '0.0.0.0', () =>
{
  console.log(`Verse View Server running at http://0.0.0.0:${PORT}`);
  console.log(`Using songs database: ${db.songsDbFileName}`);
  console.log(`Presenter Console available at: http://0.0.0.0:${PORT}/presenter/`);
  console.log(`Display Output available at:    http://0.0.0.0:${PORT}/display/`);
  songs.initSongSearchIndex();
  bible.initSearchWorker();
  db.loadConfig();
  settings.loadAppConfig().catch(err => console.warn('[OBS] Initial config load failed:', err));
});
