import fs from 'node:fs';
import path from 'node:path';
import { Worker } from 'node:worker_threads';
import { cleanBibleVerseText } from './bibleText.js';
import { parseBoolParam } from './helpers.js';

/**
 * Verse View Server — Bible Worker Thread & Unified Bible REST API
 */
export function createBible({ app, baseDir, getBibleDb, getBibleStructure, getVersionMetadata })
{
  // Dedicated Background Worker Thread for Offloading CPU-Heavy Search Operations
  let searchWorker = null;
  let searchRequestId = 0;
  const pendingSearchRequests = new Map();

  function initSearchWorker()
  {
    try
    {
      const workerPath = path.join(baseDir, 'lib', 'searchWorker.js');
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

  function registerBibleSearchRoute()
  {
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
            totalMatches: results.length,
            results,
            hasMore: false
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
  }

  function registerBibleVersionsRoute()
  {
    // 6. Unified Bible API (versions, structure, chapter texts)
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
  }

  return {
    initSearchWorker,
    executeWorkerBibleSearch,
    registerBibleSearchRoute,
    registerBibleVersionsRoute
  };
}
