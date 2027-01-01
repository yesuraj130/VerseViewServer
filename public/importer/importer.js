// ===========================================================================
// Song JSON Importer & Exporter — VerseView
// 100% Client-Side Comparison with Per-Song Decisions (Insert / Overwrite / Skip)
// ===========================================================================

(function ()
{
  const PAGE_SIZE = 50;
  const JSON_ARRAY_FIELDS = new Set(['slidelabels']);
  const COMPARE_FIELDS = [
    'name', 'title2', 'cat', 'subcat', 'tags',
    'font', 'font2', 'key', 'chordsavailable',
    'writer', 'composer', 'singer', 'year', 'language',
    'copy', 'notes', 'yvideo', 'bkgndfname', 'slideseq', 'slidelabels',
    'source_name', 'source_slug', 'source_url', 'source_updated',
    'rating', 'usagecount', 'lyrics', 'lyrics2'
  ];

  // State
  let currentSongs = [];
  let incomingSongs = [];
  let incomingFileName = '';
  let compareResults = []; // [{ idx, incoming, matched, status, matchReason, changedFields, decision }]
  let activeTab = 'all';
  let searchQuery = '';
  let currentPage = 1;
  let activeModalItemIdx = -1;
  let lastFilteredList = [];
  let isApplying = false;

  // DOM
  const titleCurrentDb = document.getElementById('title-current-db');
  const subCurrentDb = document.getElementById('sub-current-db');
  const btnReloadServer = document.getElementById('btn-reload-server-db');
  const dropzoneJson = document.getElementById('dropzone-json');
  const fileInputJson = document.getElementById('file-input-json');
  const titleIncomingJson = document.getElementById('title-incoming-json');
  const subIncomingJson = document.getElementById('sub-incoming-json');
  const btnClearJson = document.getElementById('btn-clear-json');
  const searchInput = document.getElementById('imp-search-input');
  const listContainer = document.getElementById('imp-list-container');
  const workspaceTitle = document.getElementById('imp-workspace-title');
  const workspaceSubtitle = document.getElementById('imp-workspace-subtitle');
  const decisionSummary = document.getElementById('imp-decision-summary');
  const chkPreserveIds = document.getElementById('chk-preserve-ids');
  const paginationEl = document.getElementById('imp-footer-pagination');
  const btnApply = document.getElementById('btn-apply-import');
  const btnBulkInsert = document.getElementById('btn-bulk-insert');
  const btnBulkOverwrite = document.getElementById('btn-bulk-overwrite');
  const btnBulkSkip = document.getElementById('btn-bulk-skip');

  // Diff Modal DOM
  const diffModal = document.getElementById('imp-diff-modal');
  const modalTitle = document.getElementById('imp-modal-title');
  const modalBadges = document.getElementById('imp-modal-badges');
  const modalMetaStrip = document.getElementById('imp-modal-metastrip');
  const modalBody = document.getElementById('imp-modal-body');
  const btnModalPrev = document.getElementById('btn-imp-modal-prev');
  const btnModalNext = document.getElementById('btn-imp-modal-next');
  const btnModalDecInsert = document.getElementById('btn-modal-dec-insert');
  const btnModalDecOverwrite = document.getElementById('btn-modal-dec-overwrite');
  const btnModalDecSkip = document.getElementById('btn-modal-dec-skip');

  // Confirm Modal DOM
  const confirmModal = document.getElementById('imp-confirm-modal');
  const confirmStats = document.getElementById('imp-confirm-stats');
  const btnConfirmCancel = document.getElementById('btn-imp-confirm-cancel');
  const btnConfirmProceed = document.getElementById('btn-imp-confirm-proceed');

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------
  function escapeHtml(str)
  {
    if (str === null || str === undefined) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function normalizeText(str)
  {
    if (!str) return '';
    return String(str)
      .normalize('NFC')
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/<[^>]+>/g, ' ')
      .replace(/[^\p{L}\p{M}\p{N}]+/gu, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .toLowerCase();
  }

  function getWordSet(str)
  {
    const norm = normalizeText(str);
    if (!norm) return new Set();
    return new Set(norm.split(' ').filter(w => w.length >= 2));
  }

  function normalizeValueForCompare(field, val)
  {
    if (val === null || val === undefined) return '';
    if (JSON_ARRAY_FIELDS.has(field))
    {
      if (typeof val === 'string')
      {
        const t = val.trim();
        if (!t) return '';
        try { return JSON.stringify(JSON.parse(t)); } catch (_) { return t; }
      }
      return JSON.stringify(val);
    }
    return String(val).trim();
  }

  function formatDisplayValue(field, val)
  {
    if (val === null || val === undefined || val === '') return '';
    if (JSON_ARRAY_FIELDS.has(field))
    {
      if (Array.isArray(val)) return val.join(', ');
      if (typeof val === 'object') return JSON.stringify(val);
      return String(val);
    }
    return String(val);
  }

  function getTitleFingerprint(song)
  {
    return normalizeText(song.name || song.title2 || '');
  }

  function getLyricsFingerprint(song)
  {
    return normalizeText(song.lyrics || '');
  }

  function getSourceKey(song)
  {
    const sName = String(song.source_name || '').trim().toLowerCase();
    const sSlug = String(song.source_slug || '').trim().toLowerCase();
    if (sName && sSlug) return `${sName}::${sSlug}`;
    return '';
  }

  function getAllNormalizedTitles(song)
  {
    const titles = [];
    const primary = normalizeText(song.name || '');
    if (primary) titles.push(primary);
    if (song.title2 && typeof song.title2 === 'string')
    {
      for (const part of song.title2.split(';'))
      {
        const n = normalizeText(part);
        if (n && !titles.includes(n)) titles.push(n);
      }
    }
    return titles;
  }

  function titlesMatch(songA, songB)
  {
    const listA = getAllNormalizedTitles(songA);
    const listB = getAllNormalizedTitles(songB);
    if (listA.length === 0 || listB.length === 0) return false;
    return listA.some(t => listB.includes(t));
  }

  function isTitleAndLyricsExactMatch(existing, incoming)
  {
    if (!titlesMatch(existing, incoming)) return false;
    if (normalizeText(existing.lyrics || '') !== normalizeText(incoming.lyrics || '')) return false;
    if (Object.prototype.hasOwnProperty.call(incoming, 'lyrics2') &&
      normalizeText(existing.lyrics2 || '') !== normalizeText(incoming.lyrics2 || ''))
    {
      return false;
    }
    return true;
  }

  function computeChangedFields(existing, incoming)
  {
    const changed = [];
    for (const field of COMPARE_FIELDS)
    {
      if (!Object.prototype.hasOwnProperty.call(incoming, field)) continue;
      const oldVal = normalizeValueForCompare(field, existing[field]);
      const newVal = normalizeValueForCompare(field, incoming[field]);
      if (oldVal !== newVal)
      {
        changed.push(field);
      }
    }
    return changed;
  }

  function splitSlidesToLines(text)
  {
    if (!text) return [];
    return String(text)
      .replace(/<slide>/gi, '\n--- [SLIDE] ---\n')
      .replace(/<BR\s*\/?>/gi, '\n')
      .split(/\r?\n/);
  }

  // -------------------------------------------------------------------------
  // Load Current Server DB (reuses GET /api/songs/export)
  // -------------------------------------------------------------------------
  async function loadCurrentServerDb()
  {
    subCurrentDb.textContent = 'Loading current songs from server...';
    btnReloadServer.disabled = true;
    try
    {
      const res = await fetch('/api/songs/export', { cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json();
      currentSongs = Array.isArray(data.songs) ? data.songs : [];
      titleCurrentDb.textContent = `Current Server DB (${currentSongs.length.toLocaleString()} songs)`;
      subCurrentDb.textContent = `Loaded • ${(data.fields || []).length} columns ready`;
      if (incomingSongs.length > 0)
      {
        runComparison();
      }
    }
    catch (err)
    {
      titleCurrentDb.textContent = 'Failed to load Server DB';
      subCurrentDb.textContent = err.message || 'Network error';
    }
    finally
    {
      btnReloadServer.disabled = false;
    }
  }

  // -------------------------------------------------------------------------
  // Client-Side 6-Tier Comparison Engine
  // -------------------------------------------------------------------------
  function runComparison()
  {
    const MIN_EXACT_LYRICS_LEN = 40;
    const MIN_LYRICS_WORDS = 6;
    const LYRICS_SIM_THRESHOLD = 0.80;
    const MIN_TITLE_LEN = 4;

    const byId = new Map();
    const bySource = new Map();
    const byTitleLyrics = new Map();
    const byLyrics = new Map();
    const byTitle = new Map();
    const invIndex = new Map();
    const existingWordSets = new Array(currentSongs.length);
    const maxDocFreq = Math.max(250, Math.floor(currentSongs.length * 0.2));

    for (let i = 0; i < currentSongs.length; i++)
    {
      const s = currentSongs[i];
      const idNum = Number(s.id);
      if (Number.isInteger(idNum) && idNum > 0) byId.set(idNum, s);

      const srcKey = getSourceKey(s);
      if (srcKey) bySource.set(srcKey, s);

      const lyrNorm = getLyricsFingerprint(s);
      const titles = getAllNormalizedTitles(s);

      if (lyrNorm)
      {
        if (lyrNorm.length >= MIN_EXACT_LYRICS_LEN) byLyrics.set(lyrNorm, s);
        for (const t of titles)
        {
          byTitleLyrics.set(`${t}||${lyrNorm}`, s);
        }
      }

      for (const t of titles)
      {
        if (t.length >= MIN_TITLE_LEN && !byTitle.has(t)) byTitle.set(t, s);
      }

      const ws = getWordSet(s.lyrics || '');
      existingWordSets[i] = ws;
      if (ws.size >= MIN_LYRICS_WORDS)
      {
        for (const w of ws)
        {
          let list = invIndex.get(w);
          if (!list)
          {
            list = [];
            invIndex.set(w, list);
          }
          list.push(i);
        }
      }
    }

    function findBestLyricsMatch(inWordSet)
    {
      if (inWordSet.size < MIN_LYRICS_WORDS) return null;
      const overlap = new Map();
      for (const w of inWordSet)
      {
        const list = invIndex.get(w);
        if (!list || list.length > maxDocFreq) continue;
        for (let j = 0; j < list.length; j++)
        {
          const idx = list[j];
          overlap.set(idx, (overlap.get(idx) || 0) + 1);
        }
      }
      if (overlap.size === 0) return null;

      // Pick top 3 candidates by filtered Dice score, then verify exact full Dice
      const top = [];
      for (const [idx, inter] of overlap.entries())
      {
        const ews = existingWordSets[idx];
        const score = (2 * inter) / (inWordSet.size + ews.size);
        if (top.length < 3 || score > top[top.length - 1].score)
        {
          top.push({ idx, score });
          top.sort((a, b) => b.score - a.score);
          if (top.length > 3) top.pop();
        }
      }

      let best = null;
      for (const cand of top)
      {
        const ews = existingWordSets[cand.idx];
        let exactInter = 0;
        for (const w of inWordSet)
        {
          if (ews.has(w)) exactInter++;
        }
        const exactDice = (2 * exactInter) / (inWordSet.size + ews.size);
        if (!best || exactDice > best.similarity)
        {
          best = { song: currentSongs[cand.idx], similarity: exactDice };
        }
      }
      return best && best.similarity >= LYRICS_SIM_THRESHOLD ? best : null;
    }

    compareResults = incomingSongs.map((incoming, idx) =>
    {
      let matched = null;
      let matchReason = '';
      let status = 'new';
      let matchGroup = 'new';

      const inId = Number(incoming.id);
      const srcKey = getSourceKey(incoming);
      const inTitles = getAllNormalizedTitles(incoming);
      const inLyrNorm = getLyricsFingerprint(incoming);

      // Tier 1: Exact ID match (with title safety check)
      if (Number.isInteger(inId) && inId > 0 && byId.has(inId))
      {
        const candidate = byId.get(inId);
        matched = candidate;
        if (titlesMatch(candidate, incoming))
        {
          matchReason = `Matched by ID #${inId}`;
          const isExact = isTitleAndLyricsExactMatch(candidate, incoming);
          status = isExact ? 'duplicate' : 'modified';
          matchGroup = isExact ? 'exact' : 'modified';
        }
        else
        {
          matchReason = `ID #${inId} exists with a different title`;
          status = 'conflict';
          matchGroup = 'id_conflict';
        }
      }
      // Tier 2: source_name + source_slug match
      else if (srcKey && bySource.has(srcKey))
      {
        matched = bySource.get(srcKey);
        matchReason = `Matched by source (${incoming.source_name}:${incoming.source_slug})`;
        const isExact = isTitleAndLyricsExactMatch(matched, incoming);
        status = isExact ? 'duplicate' : 'modified';
        matchGroup = isExact ? 'exact' : 'modified';
      }
      // Tier 3: Exact normalized title (name or title2) + exact normalized lyrics
      else if (inLyrNorm && inTitles.some(t => byTitleLyrics.has(`${t}||${inLyrNorm}`)))
      {
        const hitTitle = inTitles.find(t => byTitleLyrics.has(`${t}||${inLyrNorm}`));
        matched = byTitleLyrics.get(`${hitTitle}||${inLyrNorm}`);
        matchReason = `Matched by title & lyrics (existing ID #${matched.id})`;
        status = 'duplicate';
        matchGroup = 'exact';
      }
      // Tier 4: Exact normalized lyrics match (different title spelling/format)
      else if (inLyrNorm.length >= MIN_EXACT_LYRICS_LEN && byLyrics.has(inLyrNorm))
      {
        matched = byLyrics.get(inLyrNorm);
        matchReason = `Matched by exact lyrics (existing ID #${matched.id})`;
        status = 'modified';
        matchGroup = 'exact_lyrics';
      }
      // Tier 5: High lyrics word-overlap similarity (>= 80%)
      else
      {
        const simHit = findBestLyricsMatch(getWordSet(incoming.lyrics || ''));
        if (simHit)
        {
          matched = simHit.song;
          const pct = Math.round(simHit.similarity * 100);
          matchReason = `Matched by lyrics similarity (${pct}% — existing ID #${matched.id})`;
          status = 'modified';
          matchGroup = 'similar_lyrics';
        }
        // Tier 6: Exact normalized title match across name or title2
        else
        {
          const hitTitle = inTitles.find(t => t.length >= MIN_TITLE_LEN && byTitle.has(t));
          if (hitTitle)
          {
            matched = byTitle.get(hitTitle);
            matchReason = `Matched by title (existing ID #${matched.id}) — review lyrics`;
            status = 'conflict';
            matchGroup = 'title_match';
          }
          else
          {
            status = 'new';
            matchGroup = 'new';
            matchReason = 'No matching song in current DB';
          }
        }
      }

      const changedFields = matched ? computeChangedFields(matched, incoming) : [];
      // Safe defaults: auto-select insert for truly new songs, skip everything else until user confirms
      const decision = status === 'new' ? 'insert' : 'skip';

      return {
        idx,
        incoming,
        matched,
        status,
        matchGroup,
        matchReason,
        changedFields,
        decision
      };
    });

    currentPage = 1;
    updateCountsAndSummary();
    renderList();
    updateBulkButtons();
  }

  function updateCountsAndSummary()
  {
    const counts = {
      all: compareResults.length,
      new: 0,
      exact: 0,
      modified: 0,
      exact_lyrics: 0,
      similar_lyrics: 0,
      title_match: 0,
      id_conflict: 0
    };
    const decCounts = { insert: 0, overwrite: 0, skip: 0 };

    for (const r of compareResults)
    {
      if (counts[r.matchGroup] !== undefined) counts[r.matchGroup]++;
      if (decCounts[r.decision] !== undefined) decCounts[r.decision]++;
    }

    document.getElementById('count-imp-all').textContent = counts.all.toLocaleString();
    document.getElementById('count-imp-new').textContent = counts.new.toLocaleString();
    document.getElementById('count-imp-exact').textContent = counts.exact.toLocaleString();
    document.getElementById('count-imp-modified').textContent = counts.modified.toLocaleString();
    document.getElementById('count-imp-exact-lyrics').textContent = counts.exact_lyrics.toLocaleString();
    document.getElementById('count-imp-similar-lyrics').textContent = counts.similar_lyrics.toLocaleString();
    document.getElementById('count-imp-title-match').textContent = counts.title_match.toLocaleString();
    document.getElementById('count-imp-id-conflict').textContent = counts.id_conflict.toLocaleString();

    if (compareResults.length === 0)
    {
      decisionSummary.textContent = 'Ready';
      btnApply.disabled = true;
      return;
    }

    decisionSummary.innerHTML =
      `<span style="color:#6ee7b7;">${decCounts.insert} Insert New</span> • ` +
      `<span style="color:#fcd34d;">${decCounts.overwrite} Overwrite</span> • ` +
      `<span style="color:#94a3b8;">${decCounts.skip} Do Not Import</span>`;

    btnApply.disabled = (decCounts.insert + decCounts.overwrite) === 0 || isApplying;
  }

  function updateBulkButtons()
  {
    const hasItems = compareResults.length > 0;
    btnBulkInsert.disabled = !hasItems;
    btnBulkOverwrite.disabled = !hasItems;
    btnBulkSkip.disabled = !hasItems;
  }

  function getFilteredItems()
  {
    const q = searchQuery.trim().toLowerCase();
    return compareResults.filter(item =>
    {
      if (activeTab !== 'all' && item.matchGroup !== activeTab) return false;
      if (!q) return true;
      const inc = item.incoming;
      const haystack = [
        inc.id, inc.name, inc.title2, inc.cat, inc.writer, inc.composer, inc.singer,
        inc.source_slug, inc.source_name,
        item.matched ? item.matched.id : '',
        item.matched ? item.matched.name : ''
      ].join(' ').toLowerCase();
      return haystack.includes(q);
    });
  }

  function getStatusBadgeHtml(matchGroup)
  {
    if (matchGroup === 'new') return '<span class="imp-badge imp-badge-new">New</span>';
    if (matchGroup === 'exact') return '<span class="imp-badge imp-badge-duplicate">Exact Match</span>';
    if (matchGroup === 'modified') return '<span class="imp-badge imp-badge-modified">Modified</span>';
    if (matchGroup === 'exact_lyrics') return '<span class="imp-badge imp-badge-exact-lyrics">Exact Lyrics</span>';
    if (matchGroup === 'similar_lyrics') return '<span class="imp-badge imp-badge-modified">Similar Lyrics</span>';
    if (matchGroup === 'title_match') return '<span class="imp-badge imp-badge-title-match">Title Match</span>';
    if (matchGroup === 'id_conflict') return '<span class="imp-badge imp-badge-conflict">ID Conflict</span>';
    return '<span class="imp-badge imp-badge-duplicate">Duplicate / Exact</span>';
  }

  // -------------------------------------------------------------------------
  // Render List & Pagination
  // -------------------------------------------------------------------------
  function renderList()
  {
    if (incomingSongs.length === 0)
    {
      workspaceTitle.textContent = 'Import Comparison';
      workspaceSubtitle.textContent = 'Upload a JSON export file to compare against your current database.';
      listContainer.innerHTML = `
        <div class="imp-empty-state">
          <div class="imp-empty-icon">📥</div>
          <div class="imp-empty-title">No JSON File Loaded</div>
          <div class="imp-empty-desc">Use <strong>Export JSON</strong> above to download your current database, or drop a songs <code>.json</code> file into the box above to compare every song client-side before importing.</div>
        </div>
      `;
      paginationEl.innerHTML = '';
      return;
    }

    const filtered = getFilteredItems();
    lastFilteredList = filtered;
    const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
    if (currentPage > totalPages) currentPage = totalPages;
    const start = (currentPage - 1) * PAGE_SIZE;
    const pageItems = filtered.slice(start, start + PAGE_SIZE);

    workspaceTitle.textContent = `Comparison Results (${filtered.length.toLocaleString()})`;
    workspaceSubtitle.textContent = incomingFileName
      ? `Comparing "${incomingFileName}" against current server DB (${currentSongs.length.toLocaleString()} songs).`
      : 'Comparing incoming JSON against current server DB.';

    if (pageItems.length === 0)
    {
      listContainer.innerHTML = `
        <div class="imp-empty-state">
          <div class="imp-empty-icon">🔍</div>
          <div class="imp-empty-title">No matching songs</div>
          <div class="imp-empty-desc">Try switching filter tabs or clearing your search query.</div>
        </div>
      `;
      paginationEl.innerHTML = '';
      return;
    }

    listContainer.innerHTML = pageItems.map(item =>
    {
      const inc = item.incoming;
      const canOverwrite = Boolean(item.matched);
      const decClass = item.decision === 'insert'
        ? 'dec-insert'
        : (item.decision === 'overwrite' ? 'dec-overwrite' : 'dec-skip');

      const changedBadge = item.status === 'modified' && item.changedFields.length > 0
        ? `<span class="imp-badge imp-badge-meta">${item.changedFields.length} field${item.changedFields.length > 1 ? 's' : ''} changed</span>`
        : '';

      const idText = inc.id ? `JSON ID #${escapeHtml(inc.id)}` : 'No ID';
      const matchText = item.matched ? `• DB ID #${escapeHtml(item.matched.id)}` : '';
      const catText = inc.cat ? `• ${escapeHtml(inc.cat)}` : '';
      const writerText = inc.writer ? `• ${escapeHtml(inc.writer)}` : '';

      return `
        <div class="imp-row status-${escapeHtml(item.status)}" data-idx="${item.idx}">
          <div class="imp-row-main" data-open-diff="${item.idx}">
            <div class="imp-row-top">
              ${getStatusBadgeHtml(item.matchGroup)}
              <span class="imp-row-title">${escapeHtml(inc.name || '(Untitled Song)')}</span>
              ${inc.title2 ? `<span style="font-size:12px; color:#94a3b8;">/ ${escapeHtml(inc.title2)}</span>` : ''}
              ${changedBadge}
            </div>
            <div class="imp-row-sub">
              <span>${idText} ${matchText} ${catText} ${writerText}</span>
              <span style="color:#64748b;">— ${escapeHtml(item.matchReason)}</span>
            </div>
          </div>
          <div class="imp-row-actions">
            <select class="imp-decision-select ${decClass}" data-decision-idx="${item.idx}" aria-label="Import decision for ${escapeHtml(inc.name || 'song')}">
              <option value="insert" ${item.decision === 'insert' ? 'selected' : ''}>Import as New</option>
              ${canOverwrite ? `<option value="overwrite" ${item.decision === 'overwrite' ? 'selected' : ''}>Overwrite #${escapeHtml(item.matched.id)}</option>` : ''}
              <option value="skip" ${item.decision === 'skip' ? 'selected' : ''}>Do Not Import</option>
            </select>
            <button type="button" class="imp-btn-diff" data-open-diff="${item.idx}">Inspect</button>
          </div>
        </div>
      `;
    }).join('');

    // Pagination controls
    if (totalPages > 1)
    {
      paginationEl.innerHTML = `
        <button type="button" class="imp-page-btn" id="btn-imp-prev" ${currentPage <= 1 ? 'disabled' : ''}>&larr; Prev</button>
        <span style="font-size:11px; color:#94a3b8; margin:0 6px;">Page ${currentPage} / ${totalPages}</span>
        <button type="button" class="imp-page-btn" id="btn-imp-next" ${currentPage >= totalPages ? 'disabled' : ''}>Next &rarr;</button>
      `;
      document.getElementById('btn-imp-prev')?.addEventListener('click', () => { currentPage--; renderList(); });
      document.getElementById('btn-imp-next')?.addEventListener('click', () => { currentPage++; renderList(); });
    }
    else
    {
      paginationEl.innerHTML = '';
    }
  }

  // Event delegation for row list
  listContainer.addEventListener('change', (e) =>
  {
    const sel = e.target.closest('[data-decision-idx]');
    if (!sel) return;
    const idx = Number(sel.dataset.decisionIdx);
    const item = compareResults[idx];
    if (!item) return;
    item.decision = sel.value;
    sel.classList.remove('dec-insert', 'dec-overwrite', 'dec-skip');
    sel.classList.add(`dec-${item.decision}`);
    updateCountsAndSummary();
  });

  listContainer.addEventListener('click', (e) =>
  {
    const trigger = e.target.closest('[data-open-diff]');
    if (!trigger) return;
    const idx = Number(trigger.dataset.openDiff);
    openDiffModal(idx);
  });

  // -------------------------------------------------------------------------
  // Side-by-Side Diff Modal
  // -------------------------------------------------------------------------
  function openDiffModal(idx)
  {
    const item = compareResults[idx];
    if (!item) return;
    activeModalItemIdx = idx;

    const inc = item.incoming;
    const old = item.matched;

    modalTitle.textContent = inc.name || '(Untitled Song)';
    modalBadges.innerHTML = getStatusBadgeHtml(item.matchGroup);

    modalMetaStrip.innerHTML = `
      <span style="font-size:12px; color:#cbd5e1;">${escapeHtml(item.matchReason)}</span>
      ${item.changedFields.length > 0 ? `<span class="imp-badge imp-badge-meta">Changed: ${escapeHtml(item.changedFields.join(', '))}</span>` : ''}
    `;

    // Build metadata comparison table (excluding lyrics/lyrics2 shown below)
    const metaFields = COMPARE_FIELDS.filter(f => f !== 'lyrics' && f !== 'lyrics2');
    const metaRows = [];
    for (const field of metaFields)
    {
      const oldDisp = old ? formatDisplayValue(field, old[field]) : '';
      const newDisp = formatDisplayValue(field, inc[field]);
      if (!oldDisp && !newDisp) continue;
      const changed = old ? (normalizeValueForCompare(field, old[field]) !== normalizeValueForCompare(field, inc[field])) : true;
      metaRows.push(`
        <tr class="${changed && old ? 'imp-meta-row-changed' : ''}">
          <td class="imp-meta-field">${escapeHtml(field)}</td>
          <td>${old ? (escapeHtml(oldDisp) || '<span style="color:#475569;">(empty)</span>') : '<span style="color:#475569;">—</span>'}</td>
          <td>${escapeHtml(newDisp) || '<span style="color:#475569;">(empty)</span>'}</td>
        </tr>
      `);
    }

    const buildLyricsDiff = (label, oldText, newText) =>
    {
      const SLIDE_MARK = '--- [SLIDE] ---';
      const oldLines = old ? splitSlidesToLines(oldText) : [];
      const newLines = splitSlidesToLines(newText);

      // New song (no existing match): show clean incoming lyrics without diff noise
      if (!old)
      {
        const body = newLines.length > 0
          ? newLines.map(ln =>
            `<div class="imp-git-inline-line">${ln ? escapeHtml(ln) : '<span class="git-blank">(blank line)</span>'}</div>`
          ).join('')
          : '<div class="imp-lyrics-line" style="color:#64748b; padding:12px;">(empty)</div>';
        return `
          <div style="margin-top: 14px;">
            <h4 class="imp-diff-section-title">${escapeHtml(label)}</h4>
            <div class="imp-git-diff">
              <div class="imp-git-head">Incoming JSON ${inc.id ? `(#${escapeHtml(inc.id)})` : ''} <span style="color:#64748b;">• New song</span></div>
              <div class="imp-git-inline">${body}</div>
            </div>
          </div>
        `;
      }

      // Generic LCS helper returning op list: { type: 'eq'|'del'|'ins', val }
      const computeLcsOps = (a, b) =>
      {
        const m = a.length;
        const n = b.length;
        if (m * n > 120000)
        {
          const ops = [];
          const maxLen = Math.max(m, n);
          for (let i = 0; i < maxLen; i++)
          {
            if (i < m && i < n && a[i] === b[i]) ops.push({ type: 'eq', val: a[i] });
            else
            {
              if (i < m) ops.push({ type: 'del', val: a[i] });
              if (i < n) ops.push({ type: 'ins', val: b[i] });
            }
          }
          return ops;
        }
        const dp = new Uint16Array((m + 1) * (n + 1));
        const stride = n + 1;
        for (let i = m - 1; i >= 0; i--)
        {
          for (let j = n - 1; j >= 0; j--)
          {
            if (a[i] === b[j]) dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)] + 1;
            else dp[i * stride + j] = Math.max(dp[(i + 1) * stride + j], dp[i * stride + (j + 1)]);
          }
        }
        const ops = [];
        let i = 0;
        let j = 0;
        while (i < m && j < n)
        {
          if (a[i] === b[j])
          {
            ops.push({ type: 'eq', val: a[i] });
            i++;
            j++;
          }
          else if (dp[(i + 1) * stride + j] >= dp[i * stride + (j + 1)])
          {
            ops.push({ type: 'del', val: a[i] });
            i++;
          }
          else
          {
            ops.push({ type: 'ins', val: b[j] });
            j++;
          }
        }
        while (i < m) ops.push({ type: 'del', val: a[i++] });
        while (j < n) ops.push({ type: 'ins', val: b[j++] });
        return ops;
      };

      // Tokenize a group of lines into words, slide markers, and line breaks
      const tokenizeLines = (lines) =>
      {
        const tokens = [];
        for (let i = 0; i < lines.length; i++)
        {
          const trimmed = lines[i].trim();
          if (trimmed === SLIDE_MARK)
          {
            tokens.push('\u0002SLIDE\u0002');
          }
          else if (trimmed.length > 0)
          {
            const words = trimmed.split(/\s+/);
            for (const w of words) tokens.push(w);
          }
          if (i < lines.length - 1) tokens.push('\u0001BR\u0001');
        }
        return tokens;
      };

      // Render a hunk inline on the same line (like Bible Comparer unified view)
      const renderInlineHunk = (tokOps) =>
      {
        const linesOut = [];
        let cur = '';
        let curChanged = false;
        let curHasText = false;
        let curKind = ''; // 'del' | 'ins' | 'chg'

        const markKind = (k) =>
        {
          curChanged = true;
          if (!curKind) curKind = k;
          else if (curKind !== k) curKind = 'chg';
        };

        const flushLine = () =>
        {
          const cls = curChanged ? `imp-git-inline-line inline-${curKind}` : 'imp-git-inline-line';
          linesOut.push(`<div class="${cls}">${cur || '<span class="git-blank">&nbsp;</span>'}</div>`);
          cur = '';
          curChanged = false;
          curHasText = false;
          curKind = '';
        };

        for (let i = 0; i < tokOps.length; i++)
        {
          const op = tokOps[i];
          if (op.val === '\u0001BR\u0001')
          {
            if (op.type === 'eq')
            {
              flushLine();
            }
            else if (op.type === 'ins')
            {
              markKind('ins');
              cur += '<span class="git-break-mark git-tok-ins" title="Added line break">↵</span>';
              flushLine();
            }
            else
            {
              markKind('del');
              if (!curHasText)
              {
                cur += '<span class="git-blank git-tok-del">(blank line)</span>';
                flushLine();
              }
              else
              {
                cur += ' <span class="git-break-mark git-tok-del" title="Removed line break">↵</span> ';
              }
            }
          }
          else if (op.val === '\u0002SLIDE\u0002')
          {
            curHasText = true;
            const sep = cur && !cur.endsWith(' ') ? ' ' : '';
            if (op.type === 'eq') cur += sep + escapeHtml(SLIDE_MARK);
            else if (op.type === 'del') { markKind('del'); cur += sep + `<span class="git-tok-del">${SLIDE_MARK}</span>`; }
            else { markKind('ins'); cur += sep + `<span class="git-tok-ins">${SLIDE_MARK}</span>`; }
          }
          else
          {
            curHasText = true;
            const sep = cur && !cur.endsWith(' ') ? ' ' : '';
            const safe = escapeHtml(op.val);
            if (op.type === 'eq') cur += sep + safe;
            else if (op.type === 'del') { markKind('del'); cur += sep + `<span class="git-tok-del">${safe}</span>`; }
            else { markKind('ins'); cur += sep + `<span class="git-tok-ins">${safe}</span>`; }
          }
        }
        if (cur || linesOut.length === 0)
        {
          flushLine();
        }
        return linesOut.join('');
      };

      const oldNorm = oldLines.map(l => l.trim());
      const newNorm = newLines.map(l => l.trim());
      const lineOps = computeLcsOps(oldNorm, newNorm);

      let diffRows = '';
      let removedCount = 0;
      let addedCount = 0;
      let k = 0;
      while (k < lineOps.length)
      {
        if (lineOps[k].type === 'eq')
        {
          const ln = lineOps[k].val;
          diffRows += `<div class="imp-git-inline-line">${ln ? escapeHtml(ln) : '<span class="git-blank">&nbsp;</span>'}</div>`;
          k++;
          continue;
        }
        const delLines = [];
        const insLines = [];
        while (k < lineOps.length && lineOps[k].type !== 'eq')
        {
          if (lineOps[k].type === 'del') delLines.push(lineOps[k].val);
          else insLines.push(lineOps[k].val);
          k++;
        }
        removedCount += delLines.length;
        addedCount += insLines.length;

        if (delLines.length > 0 && insLines.length > 0)
        {
          const tokOps = computeLcsOps(tokenizeLines(delLines), tokenizeLines(insLines));
          diffRows += renderInlineHunk(tokOps);
        }
        else if (delLines.length > 0)
        {
          for (const ln of delLines)
          {
            diffRows += `<div class="imp-git-inline-line inline-del">${ln ? `<span class="git-tok-del">${escapeHtml(ln)}</span>` : '<span class="git-blank git-tok-del">(blank line)</span>'}</div>`;
          }
        }
        else
        {
          for (const ln of insLines)
          {
            diffRows += `<div class="imp-git-inline-line inline-ins">${ln ? `<span class="git-tok-ins">${escapeHtml(ln)}</span>` : '<span class="git-blank git-tok-ins">(blank line)</span>'}</div>`;
          }
        }
      }

      if (!diffRows)
      {
        diffRows = '<div class="imp-lyrics-line" style="color:#64748b; padding:12px;">(empty)</div>';
      }

      return `
        <div style="margin-top: 14px;">
          <h4 class="imp-diff-section-title">${escapeHtml(label)}</h4>
          <div class="imp-git-diff">
            <div class="imp-git-head">
              <span><span class="git-head-del">− DB (#${escapeHtml(old.id)})</span> &nbsp; <span class="git-head-ins">+ Incoming JSON ${inc.id ? `(#${escapeHtml(inc.id)})` : ''}</span></span>
              <span class="git-head-stats">${removedCount === 0 && addedCount === 0 ? 'No differences' : `<span class="git-head-del">−${removedCount}</span> <span class="git-head-ins">+${addedCount}</span>`}</span>
            </div>
            <div class="imp-git-inline">${diffRows}</div>
          </div>
        </div>
      `;
    };

    modalBody.innerHTML = `
      <div style="padding: 14px; overflow-y: auto; flex: 1;">
        ${metaRows.length > 0 ? `
          <h4 class="imp-diff-section-title">Metadata Fields</h4>
          <div style="border:1px solid #24334a; border-radius:6px; overflow:hidden;">
            <table class="imp-meta-table">
              <thead>
                <tr>
                  <th style="width:150px;">Field</th>
                  <th>Current DB ${old ? `(#${escapeHtml(old.id)})` : ''}</th>
                  <th>Incoming JSON ${inc.id ? `(#${escapeHtml(inc.id)})` : ''}</th>
                </tr>
              </thead>
              <tbody>${metaRows.join('')}</tbody>
            </table>
          </div>
        ` : ''}
        ${buildLyricsDiff('Primary Lyrics (lyrics)', old ? old.lyrics : '', inc.lyrics || '')}
        ${(inc.lyrics2 || (old && old.lyrics2)) ? buildLyricsDiff('Secondary / Tanglish Lyrics (lyrics2)', old ? old.lyrics2 : '', inc.lyrics2 || '') : ''}
      </div>
    `;

    syncModalDecisionButtons(item);
    diffModal.style.display = 'flex';
    if (window.DialogBackManager)
    {
      window.DialogBackManager.push('importer-diff-modal', closeDiffModal);
    }
  }

  function syncModalDecisionButtons(item)
  {
    const canOverwrite = Boolean(item.matched);
    btnModalDecOverwrite.disabled = !canOverwrite;
    btnModalDecInsert.classList.toggle('active-insert', item.decision === 'insert');
    btnModalDecOverwrite.classList.toggle('active-overwrite', item.decision === 'overwrite');
    btnModalDecSkip.classList.toggle('active-skip', item.decision === 'skip');
  }

  function closeDiffModal()
  {
    diffModal.style.display = 'none';
    activeModalItemIdx = -1;
    if (window.DialogBackManager)
    {
      window.DialogBackManager.pop('importer-diff-modal');
    }
  }

  function stepModal(delta)
  {
    if (activeModalItemIdx < 0 || lastFilteredList.length === 0) return;
    const pos = lastFilteredList.findIndex(r => r.idx === activeModalItemIdx);
    if (pos < 0) return;
    const nextPos = pos + delta;
    if (nextPos >= 0 && nextPos < lastFilteredList.length)
    {
      openDiffModal(lastFilteredList[nextPos].idx);
    }
  }

  document.getElementById('btn-imp-modal-return').addEventListener('click', closeDiffModal);
  document.getElementById('btn-imp-modal-close').addEventListener('click', closeDiffModal);
  btnModalPrev.addEventListener('click', () => stepModal(-1));
  btnModalNext.addEventListener('click', () => stepModal(1));

  [btnModalDecInsert, btnModalDecOverwrite, btnModalDecSkip].forEach(btn =>
  {
    btn.addEventListener('click', () =>
    {
      const item = compareResults[activeModalItemIdx];
      if (!item) return;
      const action = btn.dataset.action;
      if (action === 'overwrite' && !item.matched) return;
      item.decision = action;
      syncModalDecisionButtons(item);
      updateCountsAndSummary();
      renderList();
    });
  });

  // -------------------------------------------------------------------------
  // File Upload / Drag & Drop
  // -------------------------------------------------------------------------
  async function handleJsonFile(file)
  {
    if (!file) return;
    try
    {
      const text = await file.text();
      const parsed = JSON.parse(text);
      const songs = Array.isArray(parsed)
        ? parsed
        : (parsed && Array.isArray(parsed.songs) ? parsed.songs : null);

      if (!songs)
      {
        throw new Error('JSON must be a song array or an export object with a "songs" array.');
      }

      incomingSongs = songs;
      incomingFileName = file.name;
      dropzoneJson.classList.add('loaded-b');
      titleIncomingJson.textContent = `${file.name} (${songs.length.toLocaleString()} songs)`;
      subIncomingJson.textContent = `${(file.size / 1024).toFixed(1)} KB • Compared client-side`;
      btnClearJson.style.display = 'inline-block';

      runComparison();
    }
    catch (err)
    {
      dropzoneJson.classList.remove('loaded-b');
      titleIncomingJson.textContent = 'Invalid JSON File';
      subIncomingJson.textContent = err.message || 'Could not parse JSON';
      incomingSongs = [];
      compareResults = [];
      updateCountsAndSummary();
      renderList();
    }
  }

  dropzoneJson.addEventListener('click', (e) =>
  {
    if (e.target.closest('#btn-clear-json')) return;
    fileInputJson.click();
  });
  fileInputJson.addEventListener('change', () =>
  {
    if (fileInputJson.files && fileInputJson.files[0])
    {
      handleJsonFile(fileInputJson.files[0]);
    }
  });
  dropzoneJson.addEventListener('dragover', (e) =>
  {
    e.preventDefault();
    dropzoneJson.classList.add('drag-over');
  });
  dropzoneJson.addEventListener('dragleave', () =>
  {
    dropzoneJson.classList.remove('drag-over');
  });
  dropzoneJson.addEventListener('drop', (e) =>
  {
    e.preventDefault();
    dropzoneJson.classList.remove('drag-over');
    if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0])
    {
      handleJsonFile(e.dataTransfer.files[0]);
    }
  });

  btnClearJson.addEventListener('click', () =>
  {
    incomingSongs = [];
    incomingFileName = '';
    compareResults = [];
    fileInputJson.value = '';
    dropzoneJson.classList.remove('loaded-b');
    titleIncomingJson.textContent = 'Incoming JSON File';
    subIncomingJson.textContent = 'Drop .json file or tap to browse';
    btnClearJson.style.display = 'none';
    updateCountsAndSummary();
    updateBulkButtons();
    renderList();
  });

  btnReloadServer.addEventListener('click', loadCurrentServerDb);

  // -------------------------------------------------------------------------
  // Tabs, Search, Bulk Actions
  // -------------------------------------------------------------------------
  document.querySelectorAll('#imp-summary-grid [data-tab]').forEach(btn =>
  {
    btn.addEventListener('click', () =>
    {
      activeTab = btn.dataset.tab;
      currentPage = 1;
      document.querySelectorAll('#imp-summary-grid .summary-tab-card').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      renderList();
    });
  });

  searchInput.addEventListener('input', () =>
  {
    searchQuery = searchInput.value;
    currentPage = 1;
    renderList();
  });

  function applyBulkDecision(targetAction)
  {
    const targets = getFilteredItems();
    for (const item of targets)
    {
      if (targetAction === 'overwrite' && !item.matched) continue;
      item.decision = targetAction;
    }
    updateCountsAndSummary();
    renderList();
  }

  btnBulkInsert.addEventListener('click', () => applyBulkDecision('insert'));
  btnBulkOverwrite.addEventListener('click', () => applyBulkDecision('overwrite'));
  btnBulkSkip.addEventListener('click', () => applyBulkDecision('skip'));

  // -------------------------------------------------------------------------
  // Confirm & Apply Import
  // -------------------------------------------------------------------------
  function openConfirmModal()
  {
    const toInsert = compareResults.filter(r => r.decision === 'insert').length;
    const toOverwrite = compareResults.filter(r => r.decision === 'overwrite' && r.matched).length;
    const toSkip = compareResults.length - toInsert - toOverwrite;
    if (toInsert + toOverwrite === 0) return;

    confirmStats.innerHTML = `
      <div class="imp-confirm-stat">
        <div class="imp-confirm-stat-num" style="color:#34d399;">${toInsert}</div>
        <div class="imp-confirm-stat-lbl">Import as New</div>
      </div>
      <div class="imp-confirm-stat">
        <div class="imp-confirm-stat-num" style="color:#fbbf24;">${toOverwrite}</div>
        <div class="imp-confirm-stat-lbl">Overwrite</div>
      </div>
      <div class="imp-confirm-stat">
        <div class="imp-confirm-stat-num" style="color:#94a3b8;">${toSkip}</div>
        <div class="imp-confirm-stat-lbl">Skipped</div>
      </div>
    `;
    confirmModal.style.display = 'flex';
  }

  function closeConfirmModal()
  {
    confirmModal.style.display = 'none';
  }

  btnApply.addEventListener('click', openConfirmModal);
  btnConfirmCancel.addEventListener('click', closeConfirmModal);

  btnConfirmProceed.addEventListener('click', async () =>
  {
    if (isApplying) return;
    isApplying = true;
    btnConfirmProceed.disabled = true;
    btnConfirmProceed.textContent = 'Applying...';
    btnApply.disabled = true;

    const preserveId = chkPreserveIds.checked;
    // Send ONLY items the user chose to insert or overwrite (skipped songs omitted)
    const actions = [];
    for (const item of compareResults)
    {
      if (item.decision === 'insert')
      {
        actions.push({ action: 'insert', preserveId, song: item.incoming });
      }
      else if (item.decision === 'overwrite' && item.matched)
      {
        actions.push({ action: 'overwrite', targetId: Number(item.matched.id), song: item.incoming });
      }
    }

    try
    {
      const res = await fetch('/api/songs/import/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ actions })
      });
      const result = await res.json();
      if (!res.ok || !result.success)
      {
        throw new Error(result.error || `HTTP ${res.status}`);
      }

      closeConfirmModal();
      const errNote = result.errors && result.errors.length > 0
        ? `<div style="margin-top:10px; font-size:12px; color:#fca5a5;">Warnings: ${escapeHtml(result.errors.slice(0, 5).join(' | '))}</div>`
        : '';

      workspaceTitle.textContent = 'Import Complete';
      workspaceSubtitle.textContent = `Backup saved: data/backups/${result.backupFile || 'n/a'} • Total songs: ${result.totalSongs}`;
      listContainer.innerHTML = `
        <div class="imp-empty-state">
          <div class="imp-empty-icon">✅</div>
          <div class="imp-empty-title">Import Applied Successfully</div>
          <div class="imp-empty-desc">
            <strong>${result.inserted}</strong> inserted as new •
            <strong>${result.overwritten}</strong> overwritten •
            <strong>${result.skipped}</strong> skipped.<br>
            Safety backup: <code>data/backups/${escapeHtml(result.backupFile || '')}</code><br>
            Database now has <strong>${result.totalSongs}</strong> songs.
            ${errNote}
          </div>
        </div>
      `;
      paginationEl.innerHTML = '';
      incomingSongs = [];
      compareResults = [];
      fileInputJson.value = '';
      dropzoneJson.classList.remove('loaded-b');
      titleIncomingJson.textContent = 'Incoming JSON File';
      subIncomingJson.textContent = 'Drop .json file or tap to browse';
      btnClearJson.style.display = 'none';
      await loadCurrentServerDb();
      updateCountsAndSummary();
      updateBulkButtons();
    }
    catch (err)
    {
      closeConfirmModal();
      decisionSummary.innerHTML = `<span style="color:#f87171;">Import failed: ${escapeHtml(err.message)}</span>`;
    }
    finally
    {
      isApplying = false;
      btnConfirmProceed.disabled = false;
      btnConfirmProceed.textContent = 'Yes, Backup & Apply';
      updateCountsAndSummary();
    }
  });

  // -------------------------------------------------------------------------
  // Fullscreen & Keyboard Shortcuts
  // -------------------------------------------------------------------------
  document.getElementById('btn-fullscreen-importer').addEventListener('click', () =>
  {
    if (!document.fullscreenElement)
    {
      document.documentElement.requestFullscreen?.().catch(() => {});
    }
    else
    {
      document.exitFullscreen?.().catch(() => {});
    }
  });

  document.addEventListener('keydown', (e) =>
  {
    if (diffModal.style.display === 'flex')
    {
      if (e.key === 'Escape') closeDiffModal();
      if (e.key === 'ArrowLeft') stepModal(-1);
      if (e.key === 'ArrowRight') stepModal(1);
    }
    else if (confirmModal.style.display === 'flex' && e.key === 'Escape')
    {
      closeConfirmModal();
    }
  });

  // Boot
  loadCurrentServerDb();
})();
