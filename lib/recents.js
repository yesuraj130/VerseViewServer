import { baminiToUnicode } from './bamini.js';
import { isBamini } from './helpers.js';

/**
 * Verse View Server — Recents History Logging, Enrichment & REST API
 * Shared across both song and Bible projections.
 */
export function createRecents({
  app,
  recentsDb,
  io,
  songSearchIndex,
  getSongById,
  getVersionMetadata,
  getVerseFromMemory,
  getBibleDb,
  getBibleVerseStmt
})
{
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

  function registerRecentsRoutes()
  {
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
  }

  return {
    getLatestRecentId,
    emitRecentAddedById,
    recordRecentProjection,
    enrichRecentItem,
    registerRecentsRoutes
  };
}
