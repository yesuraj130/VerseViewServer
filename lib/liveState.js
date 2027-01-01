import { baminiToUnicode } from './bamini.js';
import { handlePresentationStateChange } from './presentationActions.js';
import { isBamini } from './helpers.js';

/**
 * Verse View Server — Authoritative Live State, Emphasis, Clients, Socket.io & State/Stats REST API
 */
export function createLiveState({
  app,
  io,
  smDb,
  songsDbFileName,
  songSearchIndex,
  getSongById,
  getVersionMetadata,
  getBibleDb,
  getBibleVerseStmt,
  getVerseFromMemory,
  getChapterMaxVerseFromMemory,
  getCachedConfig,
  getQueuesSnapshot,
  getSongsLibraryVersion,
  getLatestRecentId,
  recordRecentProjection
})
{
  // ---------------------------------------------------------------------------
  // Authoritative Real-Time Global State ("No Slide Presented" on Startup)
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
      songsVersion: getSongsLibraryVersion(),
      latestRecentId: getLatestRecentId()
    };
  }

  // Tracks the immediately preceding live slide when the screen is cleared (for Undo Last Clear)
  let lastClearedLivePayload = null;

  function registerSocketHandlers()
  {
    // -------------------------------------------------------------------------
    // Socket.io Real-Time Synchronization ("Last-Click-Wins")
    // -------------------------------------------------------------------------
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
  }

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

  function registerStateAndEmphasisRoutes()
  {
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
  }

  function registerStatsAndClientsRoutes()
  {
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
  }

  return {
    getCurrentState: () => currentState,
    setCurrentState: (next) => { currentState = next; },
    resolveLiveState,
    broadcastState,
    broadcastStats,
    registerSocketHandlers,
    registerStateAndEmphasisRoutes,
    registerStatsAndClientsRoutes
  };
}
