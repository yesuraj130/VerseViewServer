import crypto from 'node:crypto';
import { baminiToUnicode } from './bamini.js';
import * as songsCleaner from './songsCleaner.js';
import { tokenizeText, matchFlatTokenRange, buildTargetTokenInfos, compileQueryPattern } from '../public/presenter/js/tamilPhonetic.js';
import { isBamini, splitSemicolonField } from './helpers.js';

/**
 * Verse View Server — In-Memory Song Search Engine, CRUD & Categories REST API
 */
export function createSongs({ app, smDb, io, getClearCleanerCache })
{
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

  let stmtGetSongFullById = null;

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

  function registerSongListAndSearchRoutes()
  {
    // API: Songs (served instantaneously from in-memory cache when unfiltered)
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
  }

  function registerSongCrudRoutes()
  {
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
        const clearCleanerCache = typeof getClearCleanerCache === 'function' ? getClearCleanerCache() : null;
        if (clearCleanerCache) clearCleanerCache();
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
  }

  function registerCategoriesRoute()
  {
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
  }

  return {
    songSearchIndex,
    indexSongRecord,
    computeSongRevision,
    refreshSongsListCache,
    initSongSearchIndex,
    buildSongDetailResponse,
    getSongsLibraryVersion: () => songsLibraryVersion,
    registerSongListAndSearchRoutes,
    registerSongCrudRoutes,
    registerCategoriesRoute
  };
}
