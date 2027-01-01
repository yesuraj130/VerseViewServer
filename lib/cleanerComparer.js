import * as songsCleaner from './songsCleaner.js';
import { createSongsDbBackupFile } from './helpers.js';

/**
 * Verse View Server — Songs Cleaner, Export & Import Apply Endpoints
 * (Diff/compare runs client-side.)
 */
export function createCleanerComparer({
  app,
  smDb,
  dataDir,
  songsDbFileName,
  io,
  songSearchIndex,
  indexSongRecord,
  refreshSongsListCache,
  initSongSearchIndex
})
{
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
    return createSongsDbBackupFile(dataDir, songsDbFileName, smDb, {
      prefix: 'songs-backup-',
      checkpointOnFallback: true,
      returnFullPath: false,
      silent: false
    });
  }

  // ---------------------------------------------------------------------------
  // Songs Maintenance & Duplicate Remover Cache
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

  function registerTransferRoutes()
  {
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
  }

  function registerCleanerRoutes()
  {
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
  }

  return {
    clearCleanerCache,
    registerTransferRoutes,
    registerCleanerRoutes
  };
}
