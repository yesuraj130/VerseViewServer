/**
 * Bible Database Comparer — Read-Only Client-Side Engine
 * 100% Client-Side SQLite Comparison, Change-Type Grouping & Visual Diffing
 * VerseView Suite
 */

(function ()
{
  'use strict';

  const ENGLISH_BOOKS = [
    'Genesis', 'Exodus', 'Leviticus', 'Numbers', 'Deuteronomy',
    'Joshua', 'Judges', 'Ruth', '1 Samuel', '2 Samuel',
    '1 Kings', '2 Kings', '1 Chronicles', '2 Chronicles', 'Ezra',
    'Nehemiah', 'Esther', 'Job', 'Psalms', 'Proverbs',
    'Ecclesiastes', 'Song of Solomon', 'Isaiah', 'Jeremiah', 'Lamentations',
    'Ezekiel', 'Daniel', 'Hosea', 'Joel', 'Amos',
    'Obadiah', 'Jonah', 'Micah', 'Nahum', 'Habakkuk',
    'Zephaniah', 'Haggai', 'Zechariah', 'Malachi',
    'Matthew', 'Mark', 'Luke', 'John', 'Acts',
    'Romans', '1 Corinthians', '2 Corinthians', 'Galatians', 'Ephesians',
    'Philippians', 'Colossians', '1 Thessalonians', '2 Thessalonians', '1 Timothy',
    '2 Timothy', 'Titus', 'Philemon', 'Hebrews', 'James',
    '1 Peter', '2 Peter', '1 John', '2 John', '3 John',
    'Jude', 'Revelation'
  ];

  const ENGLISH_ABBR = [
    'Gen', 'Exo', 'Lev', 'Num', 'Deu', 'Jos', 'Jdg', 'Rut', '1Sa', '2Sa',
    '1Ki', '2Ki', '1Ch', '2Ch', 'Ezr', 'Neh', 'Est', 'Job', 'Psa', 'Pro',
    'Ecc', 'Son', 'Isa', 'Jer', 'Lam', 'Eze', 'Dan', 'Hos', 'Joe', 'Amo',
    'Oba', 'Jon', 'Mic', 'Nah', 'Hab', 'Zep', 'Hag', 'Zec', 'Mal',
    'Mat', 'Mar', 'Luk', 'Joh', 'Act', 'Rom', '1Co', '2Co', 'Gal', 'Eph',
    'Phi', 'Col', '1Th', '2Th', '1Ti', '2Ti', 'Tit', 'Phm', 'Heb', 'Jam',
    '1Pe', '2Pe', '1Jo', '2Jo', '3Jo', 'Jud', 'Rev'
  ];

  const CATEGORY_META = {
    all:       { label: 'All Groups',              icon: '🔎', badgeClass: '' },
    truncated: { label: 'Truncated / Missing',     icon: '✂️', badgeClass: 'badge-truncated' },
    entities:  { label: 'Entities / Artifacts',    icon: '🏷️', badgeClass: 'badge-entities' },
    wording:   { label: 'Wording / Phrasing',      icon: '📝', badgeClass: 'badge-wording' },
    typo:      { label: 'Spelling / Typo (1–2)',   icon: '🔤', badgeClass: 'badge-typo' },
    sandhi:    { label: 'Sandhi / இராஜா / ௌ',      icon: '✨', badgeClass: 'badge-sandhi' },
    spacing:   { label: 'Spacing / Punct Only',    icon: '␣',  badgeClass: 'badge-spacing' }
  };

  // State
  let SQL = null;
  let isSqlJsLoading = false;
  let serverVersions = [];

  let dbA = createEmptyDb('Bible A (Reference)');
  let dbB = createEmptyDb('Bible B (Target)');
  let comparison = null;

  let activeTab = 'all';         // 'all' | 'modified' | 'added' | 'removed' | 'unchanged'
  let activeGroup = 'all';       // 'all' | 'truncated' | 'entities' | 'wording' | 'typo' | 'sandhi' | 'spacing'
  let activeBookFilter = 'all';  // 'all' | 'ot' | 'nt' | '1'..'66'
  let cardViewMode = 'inline';   // 'inline' | 'stacked'
  let searchQuery = '';
  let ignoreSpaces = false;
  let ignorePunct = false;
  let ignoreSandhi = false;
  let ignorePom = false;

  let currentPage = 1;
  let pageSize = Number(localStorage.getItem('vv_bible_comparer_page_size')) || 40;
  if (![20, 40, 100, 250, 500].includes(pageSize)) pageSize = 40;
  let currentFilteredList = [];
  const loadingTasks = new Map(); // slot 'A'|'B' -> { label, phase, loaded, total }

  // Modal state
  let currentModalKey = null;
  let modalLayout = 'side-by-side'; // 'side-by-side' | 'unified'
  let modalGranularity = 'word';    // 'word' | 'char'

  const graphemeSegmenter = (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function')
    ? new Intl.Segmenter(undefined, { granularity: 'grapheme' })
    : null;

  const el = {};

  function createEmptyDb(label)
  {
    return {
      loaded: false,
      name: label,
      fileName: '',
      versionId: '',
      size: 0,
      title: '',
      copyright: '',
      bookNames: [],
      verses: new Map() // key "b:c:v" -> { bookNum, chNum, verseNum, text }
    };
  }

  function initElements()
  {
    el.dropA = document.getElementById('dropzone-a');
    el.dropB = document.getElementById('dropzone-b');
    el.fileInputA = document.getElementById('file-input-a');
    el.fileInputB = document.getElementById('file-input-b');
    el.selectServerA = document.getElementById('select-server-a');
    el.selectServerB = document.getElementById('select-server-b');
    el.btnSwapDbs = document.getElementById('btn-swap-dbs');

    el.titleA = document.getElementById('title-db-a');
    el.titleB = document.getElementById('title-db-b');
    el.subA = document.getElementById('sub-db-a');
    el.subB = document.getElementById('sub-db-b');

    el.tabAll = document.getElementById('tab-summary-all');
    el.tabModified = document.getElementById('tab-summary-modified');
    el.tabAdded = document.getElementById('tab-summary-added');
    el.tabRemoved = document.getElementById('tab-summary-removed');
    el.tabUnchanged = document.getElementById('tab-summary-unchanged');

    el.countAll = document.getElementById('count-summary-all');
    el.countModified = document.getElementById('count-summary-modified');
    el.countAdded = document.getElementById('count-summary-added');
    el.countRemoved = document.getElementById('count-summary-removed');
    el.countUnchanged = document.getElementById('count-summary-unchanged');

    el.workspaceTitle = document.getElementById('comparer-workspace-title');
    el.workspaceSubtitle = document.getElementById('comparer-workspace-subtitle');
    el.similarityBadge = document.getElementById('bible-similarity-badge');
    el.searchInput = document.getElementById('comparer-search-input');
    el.bookFilter = document.getElementById('bible-book-filter');
    el.cardViewMode = document.getElementById('bible-card-view-mode');

    el.controlsStrip = document.getElementById('bible-controls-strip');
    el.groupChips = document.getElementById('bible-group-chips');
    el.toggleIgnoreSpaces = document.getElementById('toggle-ignore-spaces');
    el.toggleIgnorePunct = document.getElementById('toggle-ignore-punct');
    el.toggleIgnoreSandhi = document.getElementById('toggle-ignore-sandhi');
    el.toggleIgnorePom = document.getElementById('toggle-ignore-pom');
    el.booksHeatmap = document.getElementById('bible-books-heatmap');

    el.listContainer = document.getElementById('comparer-list-container');
    el.loadingBanner = document.getElementById('bible-loading-banner');
    el.footerInfo = document.getElementById('comparer-footer-info');
    el.pageSizeSelect = document.getElementById('bible-page-size');
    el.footerPagination = document.getElementById('comparer-footer-pagination');

    el.btnFullscreen = document.getElementById('btn-fullscreen-bible-comparer');
    el.fullscreenText = document.getElementById('fullscreen-text-bible-comparer');
    el.btnExportHtml = document.getElementById('btn-export-html');
    el.btnExportCsv = document.getElementById('btn-export-csv');
    el.btnExportJson = document.getElementById('btn-export-json');

    el.modalOverlay = document.getElementById('diff-modal-overlay');
    el.modalTitle = document.getElementById('diff-modal-title');
    el.modalBadges = document.getElementById('diff-modal-badges');
    el.modalMetaStrip = document.getElementById('diff-modal-metastrip');
    el.modalBody = document.getElementById('diff-modal-body');
    el.btnModalGranularity = document.getElementById('btn-modal-granularity');
    el.btnModalLayout = document.getElementById('btn-modal-layout');
    el.btnModalPrev = document.getElementById('btn-diff-modal-prev');
    el.btnModalNext = document.getElementById('btn-diff-modal-next');
    el.btnModalClose = document.getElementById('btn-close-diff-modal');
    el.btnModalReturn = document.getElementById('btn-return-diff-modal');
    el.btnModalBottomReturn = document.getElementById('btn-bottom-return-diff');
  }

  function escapeHtml(str)
  {
    if (!str && str !== 0) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function formatBytes(bytes)
  {
    if (!bytes) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
  }

  function showToast(message, type = 'info')
  {
    const existing = document.getElementById('comparer-toast');
    if (existing) existing.remove();

    const toast = document.createElement('div');
    toast.id = 'comparer-toast';
    toast.style.position = 'fixed';
    toast.style.bottom = '20px';
    toast.style.right = '20px';
    toast.style.background = type === 'error' ? '#ef4444' : type === 'success' ? '#10b981' : type === 'warn' ? '#f59e0b' : '#0284c7';
    toast.style.color = '#ffffff';
    toast.style.padding = '10px 18px';
    toast.style.borderRadius = '8px';
    toast.style.fontSize = '13px';
    toast.style.fontWeight = '600';
    toast.style.boxShadow = '0 10px 20px rgba(0,0,0,0.5)';
    toast.style.zIndex = '9999';
    toast.style.display = 'flex';
    toast.style.alignItems = 'center';
    toast.style.gap = '8px';
    toast.innerHTML = (type === 'error' ? '⚠️ ' : type === 'success' ? '✅ ' : 'ℹ️ ') + escapeHtml(message);

    document.body.appendChild(toast);
    setTimeout(() =>
    {
      toast.style.opacity = '0';
      toast.style.transition = 'opacity 0.3s ease';
      setTimeout(() => toast.remove(), 300);
    }, 3200);
  }

  // ---------------------------------------------------------------------------
  // SQLite WASM Loader
  // ---------------------------------------------------------------------------
  async function initSql()
  {
    if (SQL) return SQL;
    if (isSqlJsLoading)
    {
      while (isSqlJsLoading) await new Promise(r => setTimeout(r, 50));
      return SQL;
    }

    isSqlJsLoading = true;
    try
    {
      if (typeof window.initSqlJs !== 'function')
      {
        await new Promise((resolve, reject) =>
        {
          const script = document.createElement('script');
          script.src = 'https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.12.0/sql-wasm.js';
          script.onload = resolve;
          script.onerror = reject;
          document.head.appendChild(script);
        });
      }
      SQL = await window.initSqlJs({
        locateFile: file => `https://cdnjs.cloudflare.com/ajax/libs/sql.js/1.12.0/${file}`
      });
      return SQL;
    }
    finally
    {
      isSqlJsLoading = false;
    }
  }

  // ---------------------------------------------------------------------------
  // Server Versions Discovery
  // ---------------------------------------------------------------------------
  async function loadServerVersionsList()
  {
    try
    {
      const res = await fetch('/api/bible/versions?returnVersion=true');
      if (!res.ok) return;
      const data = await res.json();
      const list = Array.isArray(data) ? data : (data.versions || []);
      serverVersions = list.filter(v => v && v.available && v.file);

      [el.selectServerA, el.selectServerB].forEach(sel =>
      {
        if (!sel) return;
        sel.innerHTML = '<option value="">⚡ Server Bible...</option>';
        serverVersions.forEach(v =>
        {
          const opt = document.createElement('option');
          opt.value = v.file;
          opt.textContent = v.name || v.id;
          sel.appendChild(opt);
        });
      });

      renderEmptyOrLoadingState();
    }
    catch (err)
    {
      console.warn('Could not fetch server Bible list:', err);
    }
  }

  // ---------------------------------------------------------------------------
  // Parse SQLite Bible Database (Read-Only)
  // ---------------------------------------------------------------------------
  function parseConfigBookNames(raw)
  {
    if (!raw || typeof raw !== 'string') return [];
    const trimmed = raw.trim();
    if (trimmed.startsWith('['))
    {
      try
      {
        const arr = JSON.parse(trimmed);
        if (Array.isArray(arr)) return arr.map(s => String(s).trim());
      }
      catch (e) {}
    }
    return trimmed
      .split(',')
      .map(s => s.trim().replace(/^['"]|['"]$/g, '').trim())
      .filter(Boolean);
  }

  function renderLoadingBanner()
  {
    if (!el.loadingBanner) return;
    if (loadingTasks.size === 0)
    {
      el.loadingBanner.style.display = 'none';
      el.loadingBanner.innerHTML = '';
      return;
    }

    el.loadingBanner.style.display = 'flex';
    const rows = [];
    for (const [slot, task] of loadingTasks.entries())
    {
      const hasPct = task.phase === 'downloading' && task.total > 0;
      const pct = hasPct ? Math.min(100, Math.round((task.loaded / task.total) * 100)) : 0;
      const rightText = hasPct
        ? `${pct}% (${formatBytes(task.loaded)} / ${formatBytes(task.total)})`
        : (task.phase === 'downloading' && task.loaded > 0 ? `${formatBytes(task.loaded)} downloaded` : 'Working...');

      rows.push(`
        <div class="bible-load-row">
          <div class="bible-load-row-top">
            <span class="bible-load-label">
              <span class="bible-spinner"></span>
              <span>[${slot}] ${escapeHtml(task.statusText)}</span>
            </span>
            <span class="bible-load-pct">${escapeHtml(rightText)}</span>
          </div>
          <div class="bible-progress-track">
            <div class="bible-progress-fill ${hasPct ? '' : 'indeterminate'}" style="width: ${hasPct ? pct : 38}%;"></div>
          </div>
        </div>
      `);
    }
    el.loadingBanner.innerHTML = rows.join('');
  }

  function setLoadingTask(slot, info)
  {
    if (!info) loadingTasks.delete(slot);
    else loadingTasks.set(slot, info);
    renderLoadingBanner();
  }

  async function loadBibleFromBuffer(buffer, meta, slot)
  {
    const label = meta.name || meta.fileName || `Bible ${slot}`;
    const targetSub = slot === 'A' ? el.subA : el.subB;
    if (targetSub) targetSub.innerHTML = '<span style="color:#38bdf8;">Parsing SQLite...</span>';
    setLoadingTask(slot, {
      phase: 'parsing',
      statusText: `Parsing ${label} SQLite database...`,
      loaded: buffer.byteLength,
      total: 0
    });

    // Yield one frame so the browser paints the parsing spinner before WASM runs
    await new Promise(r => setTimeout(r, 20));

    const SqlEngine = await initSql();
    const uint8 = new Uint8Array(buffer);
    const db = new SqlEngine.Database(uint8);

    try
    {
      const tablesRes = db.exec("SELECT name FROM sqlite_master WHERE type='table'");
      const tableNames = (tablesRes[0]?.values || []).map(r => String(r[0]));
      if (!tableNames.includes('words'))
      {
        throw new Error('Missing "words" table. Please select a VerseView Bible SQLite (.db) file.');
      }

      let title = meta.name || meta.fileName;
      let copyright = '';
      let bookNames = Array.isArray(meta.booknames) ? meta.booknames.slice() : [];

      if (tableNames.includes('configuration'))
      {
        try
        {
          const cfgRes = db.exec('SELECT title, description, copyrights, booknames FROM configuration LIMIT 1');
          if (cfgRes[0]?.values?.[0])
          {
            const row = cfgRes[0].values[0];
            if (!meta.name && row[0]) title = String(row[0]);
            if (row[2]) copyright = String(row[2]);
            if (bookNames.length === 0 && row[3])
            {
              bookNames = parseConfigBookNames(String(row[3]));
            }
          }
        }
        catch (e) {}
      }

      const verses = new Map();
      const stmt = db.prepare('SELECT bookNum, chNum, verseNum, word FROM words ORDER BY bookNum, chNum, verseNum');
      while (stmt.step())
      {
        const row = stmt.get();
        const b = Number(row[0]);
        const c = Number(row[1]);
        const v = Number(row[2]);
        const text = row[3] !== null && row[3] !== undefined ? String(row[3]) : '';
        if (b > 0 && c > 0 && v > 0)
        {
          verses.set(`${b}:${c}:${v}`, { bookNum: b, chNum: c, verseNum: v, text });
        }
      }
      stmt.free();

      const parsed = {
        loaded: true,
        name: title || meta.fileName,
        fileName: meta.fileName || '',
        versionId: meta.versionId || '',
        size: uint8.byteLength,
        title,
        copyright,
        bookNames,
        verses
      };

      if (slot === 'A') dbA = parsed;
      else dbB = parsed;

      setLoadingTask(slot, null);
      updateDbCardUI(slot);
      showToast(`Loaded ${parsed.name} (${parsed.verses.size.toLocaleString()} verses)`, 'success');

      if (dbA.loaded && dbB.loaded)
      {
        runComparison();
      }
      else
      {
        renderEmptyOrLoadingState();
      }
    }
    finally
    {
      db.close();
      setLoadingTask(slot, null);
    }
  }

  async function fetchArrayBufferWithProgress(url, onProgress)
  {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} loading ${url}`);

    const total = Number(res.headers.get('content-length')) || 0;
    if (!res.body || typeof res.body.getReader !== 'function')
    {
      const buf = await res.arrayBuffer();
      onProgress(buf.byteLength, total || buf.byteLength);
      return buf;
    }

    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;
    let lastReport = 0;

    while (true)
    {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      const now = performance.now();
      if (now - lastReport > 60)
      {
        onProgress(received, total);
        lastReport = now;
      }
    }
    onProgress(received, total || received);

    const merged = new Uint8Array(received);
    let offset = 0;
    for (let i = 0; i < chunks.length; i++)
    {
      merged.set(chunks[i], offset);
      offset += chunks[i].byteLength;
    }
    return merged.buffer;
  }

  async function loadServerBible(fileName, slot)
  {
    if (!fileName) return;
    const ver = serverVersions.find(v => v.file === fileName);
    const label = ver ? ver.name : fileName;
    const targetSub = slot === 'A' ? el.subA : el.subB;
    if (targetSub) targetSub.innerHTML = `<span style="color:#38bdf8;">Downloading ${escapeHtml(fileName)}...</span>`;

    setLoadingTask(slot, {
      phase: 'downloading',
      statusText: `Downloading ${label} (${fileName})...`,
      loaded: 0,
      total: 0
    });

    try
    {
      const buf = await fetchArrayBufferWithProgress(`/data/${encodeURIComponent(fileName)}`, (loaded, total) =>
      {
        const pct = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0;
        if (targetSub)
        {
          targetSub.innerHTML = total > 0
            ? `<span style="color:#38bdf8;">Downloading ${pct}%...</span>`
            : `<span style="color:#38bdf8;">Downloading ${formatBytes(loaded)}...</span>`;
        }
        setLoadingTask(slot, {
          phase: 'downloading',
          statusText: `Downloading ${label} (${fileName})...`,
          loaded,
          total
        });
      });

      await loadBibleFromBuffer(buf, {
        name: label,
        fileName,
        versionId: ver ? ver.id : fileName.replace(/\.db$/i, ''),
        booknames: ver ? (ver.booknames || ver.books || []) : []
      }, slot);
    }
    catch (err)
    {
      console.error(err);
      setLoadingTask(slot, null);
      showToast(`Failed to load ${label}: ${err.message}`, 'error');
      updateDbCardUI(slot);
    }
  }

  async function loadLocalFile(file, slot)
  {
    if (!file) return;
    setLoadingTask(slot, {
      phase: 'downloading',
      statusText: `Reading local file ${file.name}...`,
      loaded: 0,
      total: file.size || 0
    });
    try
    {
      const buf = await file.arrayBuffer();
      await loadBibleFromBuffer(buf, {
        name: file.name,
        fileName: file.name,
        versionId: file.name.replace(/\.db$/i, '')
      }, slot);
      if (slot === 'A' && el.selectServerA) el.selectServerA.value = '';
      if (slot === 'B' && el.selectServerB) el.selectServerB.value = '';
    }
    catch (err)
    {
      console.error(err);
      setLoadingTask(slot, null);
      showToast(err.message || 'Failed to read SQLite file', 'error');
      updateDbCardUI(slot);
    }
  }

  function updateDbCardUI(slot)
  {
    const db = slot === 'A' ? dbA : dbB;
    const drop = slot === 'A' ? el.dropA : el.dropB;
    const titleEl = slot === 'A' ? el.titleA : el.titleB;
    const subEl = slot === 'A' ? el.subA : el.subB;

    if (!db.loaded)
    {
      drop.classList.remove('loaded', 'loaded-b');
      titleEl.textContent = slot === 'A' ? 'Bible A (Reference)' : 'Bible B (Target)';
      subEl.innerHTML = '<span>Pick server Bible or drop .db</span>';
      return;
    }

    drop.classList.add(slot === 'A' ? 'loaded' : 'loaded-b');
    titleEl.textContent = db.name;
    subEl.innerHTML = `<span>${db.verses.size.toLocaleString()} verses • ${formatBytes(db.size)}</span>`;
  }

  // ---------------------------------------------------------------------------
  // Normalization, Classification & Fast Edit Distance
  // ---------------------------------------------------------------------------
  function stripSpaces(str)
  {
    return String(str || '').replace(/\s+/g, '');
  }

  function stripPunct(str)
  {
    return String(str || '').replace(/[.,;:?!()\[\]"'\-\u2018\u2019\u201C\u201D\u200C\u200D]/g, '');
  }

  function normalizeLettersOnly(str)
  {
    return String(str || '')
      .replace(/&quot;|&#0*39;|&apos;|&amp;|&lt;|&gt;/gi, '')
      .replace(/[\s.,;:?!()\[\]"'\-\u2018\u2019\u201C\u201D\u200C\u200D]/g, '');
  }

  function normalizeSandhiAndOrtho(str)
  {
    return str
      .replace(/ெள/g, 'ௌ')
      .replace(/இராஜ/g, 'ராஜ')
      .replace(/இரத்த/g, 'ரத்த')
      .replace(/இரட்ச/g, 'ரட்ச')
      .replace(/([கசதப])்\1/g, '$1');
  }

  function normalizePom(str)
  {
    return String(str || '')
      .replace(/போகும்/g, 'போம்')
      .replace(/பொழு/g, 'போ');
  }

  function hasEntityOrArtifact(str)
  {
    if (!str) return false;
    return /&[a-zA-Z0-9#]+;/.test(str) || /\(\d+\)/.test(str) || /\[[^\]]*\]/.test(str);
  }

  function boundedLevenshtein(a, b, maxDist)
  {
    const m = a.length;
    const n = b.length;
    if (Math.abs(m - n) > maxDist) return maxDist + 1;
    if (a === b) return 0;

    let prev = new Int32Array(n + 1);
    let curr = new Int32Array(n + 1);
    for (let j = 0; j <= n; j++) prev[j] = j;

    for (let i = 1; i <= m; i++)
    {
      curr[0] = i;
      let rowMin = i;
      const ca = a.charCodeAt(i - 1);
      for (let j = 1; j <= n; j++)
      {
        const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
        const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
        curr[j] = val;
        if (val < rowMin) rowMin = val;
      }
      if (rowMin > maxDist) return maxDist + 1;
      const tmp = prev;
      prev = curr;
      curr = tmp;
    }
    return prev[n];
  }

  function classifyModifiedVerse(textA, textB)
  {
    const noSpaceA = stripSpaces(textA);
    const noSpaceB = stripSpaces(textB);
    const isSpaceOnly = noSpaceA === noSpaceB;

    const noPunctA = stripPunct(textA).replace(/\s+/g, ' ').trim();
    const noPunctB = stripPunct(textB).replace(/\s+/g, ' ').trim();
    const isPunctOnly = !isSpaceOnly && (noPunctA === noPunctB);

    const lettersA = normalizeLettersOnly(textA);
    const lettersB = normalizeLettersOnly(textB);
    const isSpaceOrPunctOnly = lettersA === lettersB;

    const sandhiA = normalizeSandhiAndOrtho(lettersA);
    const sandhiB = normalizeSandhiAndOrtho(lettersB);
    const isSandhiOnly = !isSpaceOrPunctOnly && (sandhiA === sandhiB);

    const isPomOnly = normalizePom(textA) === normalizePom(textB);

    const hasArtifacts = hasEntityOrArtifact(textA) || hasEntityOrArtifact(textB);
    const letterLenDiff = lettersB.length - lettersA.length;
    const absLenDiff = Math.abs(letterLenDiff);

    const tags = [];
    let primaryCategory = 'wording';

    if (absLenDiff > 20)
    {
      primaryCategory = 'truncated';
      tags.push('truncated');
    }
    else if (hasArtifacts && (isSpaceOrPunctOnly || isSandhiOnly || boundedLevenshtein(sandhiA, sandhiB, 4) <= 4))
    {
      primaryCategory = 'entities';
      tags.push('entities');
    }
    else if (isSpaceOrPunctOnly)
    {
      primaryCategory = 'spacing';
      tags.push('spacing');
    }
    else if (isSandhiOnly)
    {
      primaryCategory = 'sandhi';
      tags.push('sandhi');
    }
    else
    {
      const editDist = boundedLevenshtein(sandhiA, sandhiB, 3);
      if (editDist <= 2)
      {
        primaryCategory = 'typo';
        tags.push('typo');
      }
      else
      {
        primaryCategory = 'wording';
        tags.push('wording');
      }
    }

    if (hasArtifacts && !tags.includes('entities'))
    {
      tags.push('entities');
    }

    return {
      primaryCategory,
      tags,
      isSpaceOnly,
      isPunctOnly,
      isSpaceOrPunctOnly,
      isSandhiOnly,
      isPomOnly,
      letterLenDiff,
      absLenDiff
    };
  }

  function getBookDisplayName(bookNum)
  {
    const idx = bookNum - 1;
    const nativeName = (dbB.bookNames && dbB.bookNames[idx]) || (dbA.bookNames && dbA.bookNames[idx]) || '';
    const engName = ENGLISH_BOOKS[idx] || `Book ${bookNum}`;
    const engAbbr = ENGLISH_ABBR[idx] || `B${bookNum}`;
    return { nativeName, engName, engAbbr };
  }

  // ---------------------------------------------------------------------------
  // Main Comparison Runner
  // ---------------------------------------------------------------------------
  function runComparison()
  {
    if (!dbA.loaded || !dbB.loaded) return;

    const startTime = performance.now();
    const allKeysSet = new Set();
    for (const k of dbA.verses.keys()) allKeysSet.add(k);
    for (const k of dbB.verses.keys()) allKeysSet.add(k);

    const allKeys = Array.from(allKeysSet).sort((k1, k2) =>
    {
      const [b1, c1, v1] = k1.split(':').map(Number);
      const [b2, c2, v2] = k2.split(':').map(Number);
      return (b1 - b2) || (c1 - c2) || (v1 - v2);
    });

    const items = [];
    let unchangedCount = 0;
    let letterSameCount = 0;
    let modifiedCount = 0;
    let addedCount = 0;
    let removedCount = 0;

    for (let i = 0; i < allKeys.length; i++)
    {
      const key = allKeys[i];
      const vA = dbA.verses.get(key);
      const vB = dbB.verses.get(key);
      const refSrc = vB || vA;
      const bookNum = refSrc.bookNum;
      const chNum = refSrc.chNum;
      const verseNum = refSrc.verseNum;
      const { nativeName, engName, engAbbr } = getBookDisplayName(bookNum);
      const displayRef = nativeName && nativeName !== engName
        ? `${nativeName} ${chNum}:${verseNum}`
        : `${engName} ${chNum}:${verseNum}`;
      const engRef = `${engAbbr} ${chNum}:${verseNum}`;

      if (vA && vB)
      {
        if (vA.text === vB.text)
        {
          unchangedCount++;
          letterSameCount++;
          items.push({
            key, bookNum, chNum, verseNum,
            nativeName, engName, engAbbr, displayRef, engRef,
            status: 'unchanged',
            textA: vA.text,
            textB: vB.text,
            primaryCategory: 'unchanged',
            tags: [],
            isSpaceOnly: false,
            isPunctOnly: false,
            isSpaceOrPunctOnly: false,
            isSandhiOnly: false,
            letterLenDiff: 0
          });
        }
        else
        {
          modifiedCount++;
          const cls = classifyModifiedVerse(vA.text, vB.text);
          if (cls.isSpaceOrPunctOnly) letterSameCount++;
          items.push({
            key, bookNum, chNum, verseNum,
            nativeName, engName, engAbbr, displayRef, engRef,
            status: 'modified',
            textA: vA.text,
            textB: vB.text,
            ...cls
          });
        }
      }
      else if (!vA && vB)
      {
        addedCount++;
        items.push({
          key, bookNum, chNum, verseNum,
          nativeName, engName, engAbbr, displayRef, engRef,
          status: 'added',
          textA: '',
          textB: vB.text,
          primaryCategory: 'added',
          tags: [],
          isSpaceOnly: false,
          isPunctOnly: false,
          isSpaceOrPunctOnly: false,
          isSandhiOnly: false,
          letterLenDiff: vB.text.length
        });
      }
      else
      {
        removedCount++;
        items.push({
          key, bookNum, chNum, verseNum,
          nativeName, engName, engAbbr, displayRef, engRef,
          status: 'removed',
          textA: vA.text,
          textB: '',
          primaryCategory: 'removed',
          tags: [],
          isSpaceOnly: false,
          isPunctOnly: false,
          isSpaceOrPunctOnly: false,
          isSandhiOnly: false,
          letterLenDiff: -vA.text.length
        });
      }
    }

    const elapsedMs = Math.round(performance.now() - startTime);
    const total = allKeys.length || 1;
    comparison = {
      items,
      total: allKeys.length,
      unchangedCount,
      modifiedCount,
      addedCount,
      removedCount,
      exactPct: ((unchangedCount / total) * 100).toFixed(1),
      letterPct: ((letterSameCount / total) * 100).toFixed(1),
      elapsedMs
    };

    populateBookFilterDropdown();
    activePageResetAndRender();
  }

  function populateBookFilterDropdown()
  {
    if (!el.bookFilter) return;
    const prevVal = activeBookFilter;
    el.bookFilter.innerHTML = `
      <option value="all">All Books (66)</option>
      <option value="ot">Old Testament (1–39)</option>
      <option value="nt">New Testament (40–66)</option>
    `;
    for (let b = 1; b <= 66; b++)
    {
      const { nativeName, engName } = getBookDisplayName(b);
      const opt = document.createElement('option');
      opt.value = String(b);
      opt.textContent = nativeName && nativeName !== engName
        ? `${b}. ${nativeName} (${engName})`
        : `${b}. ${engName}`;
      el.bookFilter.appendChild(opt);
    }
    el.bookFilter.value = prevVal;
  }

  // ---------------------------------------------------------------------------
  // Filtering & Live Noise Suppression
  // ---------------------------------------------------------------------------
  function isHiddenByIgnoreToggles(item)
  {
    if (item.status !== 'modified') return false;
    if (ignoreSpaces && item.isSpaceOnly) return true;
    if (ignorePunct && item.isPunctOnly) return true;
    if (ignoreSpaces && ignorePunct && item.isSpaceOrPunctOnly) return true;
    if (ignoreSandhi && item.isSandhiOnly) return true;
    if (ignorePom)
    {
      if (item.isPomOnly) return true;
      if (ignoreSpaces || ignorePunct || ignoreSandhi)
      {
        let a = normalizePom(item.textA);
        let b = normalizePom(item.textB);
        if (ignoreSandhi)
        {
          a = normalizeSandhiAndOrtho(normalizeLettersOnly(a));
          b = normalizeSandhiAndOrtho(normalizeLettersOnly(b));
        }
        else
        {
          if (ignorePunct)
          {
            a = stripPunct(a);
            b = stripPunct(b);
          }
          if (ignoreSpaces)
          {
            a = stripSpaces(a);
            b = stripSpaces(b);
          }
          else if (ignorePunct)
          {
            a = a.replace(/\s+/g, ' ').trim();
            b = b.replace(/\s+/g, ' ').trim();
          }
        }
        if (a === b) return true;
      }
    }
    return false;
  }

  function matchesBookFilter(item)
  {
    if (activeBookFilter === 'all') return true;
    if (activeBookFilter === 'ot') return item.bookNum <= 39;
    if (activeBookFilter === 'nt') return item.bookNum >= 40;
    return item.bookNum === Number(activeBookFilter);
  }

  function matchesSearch(item, qLower)
  {
    if (!qLower) return true;
    if (item.key.includes(qLower)) return true;
    if (item.displayRef.toLowerCase().includes(qLower)) return true;
    if (item.engRef.toLowerCase().includes(qLower)) return true;
    if (item.engName.toLowerCase().includes(qLower)) return true;
    if (item.textA && item.textA.toLowerCase().includes(qLower)) return true;
    if (item.textB && item.textB.toLowerCase().includes(qLower)) return true;
    return false;
  }

  function activePageResetAndRender()
  {
    currentPage = 1;
    renderAll();
  }

  function renderAll()
  {
    if (!comparison)
    {
      renderEmptyOrLoadingState();
      return;
    }

    el.controlsStrip.style.display = 'flex';
    el.similarityBadge.style.display = 'inline-block';
    el.similarityBadge.textContent = `Exact ${comparison.exactPct}% • Letter Match ${comparison.letterPct}%`;

    // Compute visible summary counts taking ignore toggles into account
    let visModified = 0;
    let visAdded = 0;
    let visRemoved = 0;
    let visUnchanged = 0;

    const groupCounts = {
      all: 0,
      truncated: 0,
      entities: 0,
      wording: 0,
      typo: 0,
      sandhi: 0,
      spacing: 0
    };

    const qLower = searchQuery.trim().toLowerCase();

    // Pass 1: Summary counts (respecting ignore toggles)
    for (let i = 0; i < comparison.items.length; i++)
    {
      const item = comparison.items[i];
      if (item.status === 'unchanged' || isHiddenByIgnoreToggles(item))
      {
        visUnchanged++;
      }
      else if (item.status === 'modified')
      {
        visModified++;
      }
      else if (item.status === 'added')
      {
        visAdded++;
      }
      else if (item.status === 'removed')
      {
        visRemoved++;
      }
    }

    const visAllDiffs = visModified + visAdded + visRemoved;
    el.countAll.textContent = visAllDiffs.toLocaleString();
    el.countModified.textContent = visModified.toLocaleString();
    el.countAdded.textContent = visAdded.toLocaleString();
    el.countRemoved.textContent = visRemoved.toLocaleString();
    el.countUnchanged.textContent = visUnchanged.toLocaleString();

    // Pass 2: Filter by tab, book, search — and collect group counts + book heatmap
    const bookCounts = new Map();
    const tabFiltered = [];

    for (let i = 0; i < comparison.items.length; i++)
    {
      const item = comparison.items[i];
      const ignored = isHiddenByIgnoreToggles(item);
      const effectiveStatus = ignored ? 'unchanged' : item.status;

      if (activeTab === 'all' && effectiveStatus === 'unchanged') continue;
      if (activeTab === 'modified' && effectiveStatus !== 'modified') continue;
      if (activeTab === 'added' && effectiveStatus !== 'added') continue;
      if (activeTab === 'removed' && effectiveStatus !== 'removed') continue;
      if (activeTab === 'unchanged' && effectiveStatus !== 'unchanged') continue;

      if (!matchesSearch(item, qLower)) continue;

      // Book heatmap counts before book filter (respecting activeGroup)
      const matchesActiveGroup = (
        activeGroup === 'all' ||
        item.primaryCategory === activeGroup ||
        (item.tags && item.tags.includes(activeGroup))
      );
      if (matchesActiveGroup && effectiveStatus !== 'unchanged')
      {
        bookCounts.set(item.bookNum, (bookCounts.get(item.bookNum) || 0) + 1);
      }

      if (!matchesBookFilter(item)) continue;

      // Group chip counts (for Modified / All Diffs)
      if (effectiveStatus === 'modified')
      {
        groupCounts.all++;
        if (groupCounts[item.primaryCategory] !== undefined)
        {
          groupCounts[item.primaryCategory]++;
        }
        if (item.tags && item.tags.includes('entities') && item.primaryCategory !== 'entities')
        {
          groupCounts.entities++;
        }
      }
      else if (activeTab === 'all')
      {
        groupCounts.all++;
      }

      if (matchesActiveGroup)
      {
        tabFiltered.push(item);
      }
    }

    currentFilteredList = tabFiltered;

    // Update header subtitle
    el.workspaceTitle.textContent = `${dbA.name}  vs  ${dbB.name}`;
    el.workspaceSubtitle.textContent = `Showing ${currentFilteredList.length.toLocaleString()} verses • Compared ${comparison.total.toLocaleString()} verses in ${comparison.elapsedMs}ms`;

    renderGroupChips(groupCounts);
    renderBooksHeatmap(bookCounts);
    renderVerseListPage();
  }

  function renderGroupChips(groupCounts)
  {
    const showGroups = activeTab === 'all' || activeTab === 'modified';
    el.groupChips.style.display = showGroups ? 'flex' : 'none';
    if (!showGroups) return;

    const order = ['all', 'truncated', 'entities', 'wording', 'typo', 'sandhi', 'spacing'];
    el.groupChips.innerHTML = order.map(key =>
    {
      const meta = CATEGORY_META[key];
      const count = groupCounts[key] || 0;
      const isActive = activeGroup === key;
      return `
        <button type="button" class="bible-group-chip cat-${key} ${isActive ? 'active' : ''}" data-group="${key}">
          <span>${meta.icon} ${meta.label}</span>
          <span class="chip-count">${count.toLocaleString()}</span>
        </button>
      `;
    }).join('');

    el.groupChips.querySelectorAll('.bible-group-chip').forEach(btn =>
    {
      btn.addEventListener('click', () =>
      {
        activeGroup = btn.getAttribute('data-group') || 'all';
        activePageResetAndRender();
      });
    });
  }

  function renderBooksHeatmap(bookCounts)
  {
    if (bookCounts.size === 0 || activeTab === 'unchanged')
    {
      el.booksHeatmap.style.display = 'none';
      return;
    }

    const sorted = Array.from(bookCounts.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 14);

    el.booksHeatmap.style.display = 'flex';
    let html = '<span class="heatmap-label">Top Changed Books:</span>';
    if (activeBookFilter !== 'all')
    {
      html += `<button type="button" class="heatmap-book-btn" data-book="all">✕ Clear Book</button>`;
    }
    sorted.forEach(([bNum, cnt]) =>
    {
      const { nativeName, engAbbr } = getBookDisplayName(bNum);
      const label = nativeName || engAbbr;
      const isActive = activeBookFilter === String(bNum);
      html += `
        <button type="button" class="heatmap-book-btn ${isActive ? 'active' : ''}" data-book="${bNum}" title="${escapeHtml(ENGLISH_BOOKS[bNum - 1] || '')}">
          <span>${escapeHtml(label)}</span>
          <span class="heatmap-book-count">${cnt}</span>
        </button>
      `;
    });

    el.booksHeatmap.innerHTML = html;
    el.booksHeatmap.querySelectorAll('.heatmap-book-btn').forEach(btn =>
    {
      btn.addEventListener('click', () =>
      {
        const b = btn.getAttribute('data-book');
        activeBookFilter = (activeBookFilter === b) ? 'all' : b;
        if (el.bookFilter) el.bookFilter.value = activeBookFilter;
        activePageResetAndRender();
      });
    });
  }

  // ---------------------------------------------------------------------------
  // Grapheme-Safe Word + Character Diff Engine
  // ---------------------------------------------------------------------------
  function splitGraphemes(str)
  {
    if (!str) return [];
    if (graphemeSegmenter)
    {
      return Array.from(graphemeSegmenter.segment(str), s => s.segment);
    }
    return Array.from(str);
  }

  function tokenizePreserveSpaces(str)
  {
    if (!str) return [];
    return str.match(/\S+|\s+/g) || [];
  }

  function lcsDiff(aArr, bArr)
  {
    const m = aArr.length;
    const n = bArr.length;

    // Trim common prefix & suffix for instant performance
    let start = 0;
    while (start < m && start < n && aArr[start] === bArr[start]) start++;
    let endA = m - 1;
    let endB = n - 1;
    while (endA >= start && endB >= start && aArr[endA] === bArr[endB])
    {
      endA--;
      endB--;
    }

    const ops = [];
    for (let i = 0; i < start; i++) ops.push({ type: 'eq', val: aArr[i] });

    const subA = aArr.slice(start, endA + 1);
    const subB = bArr.slice(start, endB + 1);
    const sm = subA.length;
    const sn = subB.length;

    if (sm === 0)
    {
      for (let j = 0; j < sn; j++) ops.push({ type: 'add', val: subB[j] });
    }
    else if (sn === 0)
    {
      for (let i = 0; i < sm; i++) ops.push({ type: 'del', val: subA[i] });
    }
    else if (sm * sn > 40000)
    {
      // Safety fallback for unusually huge strings
      for (let i = 0; i < sm; i++) ops.push({ type: 'del', val: subA[i] });
      for (let j = 0; j < sn; j++) ops.push({ type: 'add', val: subB[j] });
    }
    else
    {
      const dp = new Int32Array((sm + 1) * (sn + 1));
      const stride = sn + 1;
      for (let i = sm - 1; i >= 0; i--)
      {
        const rowOff = i * stride;
        const nextRowOff = (i + 1) * stride;
        for (let j = sn - 1; j >= 0; j--)
        {
          if (subA[i] === subB[j])
          {
            dp[rowOff + j] = dp[nextRowOff + j + 1] + 1;
          }
          else
          {
            const down = dp[nextRowOff + j];
            const right = dp[rowOff + j + 1];
            dp[rowOff + j] = down >= right ? down : right;
          }
        }
      }

      let i = 0;
      let j = 0;
      while (i < sm && j < sn)
      {
        if (subA[i] === subB[j])
        {
          ops.push({ type: 'eq', val: subA[i] });
          i++;
          j++;
        }
        else if (dp[(i + 1) * stride + j] >= dp[i * stride + j + 1])
        {
          ops.push({ type: 'del', val: subA[i] });
          i++;
        }
        else
        {
          ops.push({ type: 'add', val: subB[j] });
          j++;
        }
      }
      while (i < sm) ops.push({ type: 'del', val: subA[i++] });
      while (j < sn) ops.push({ type: 'add', val: subB[j++] });
    }

    for (let i = endA + 1; i < m; i++) ops.push({ type: 'eq', val: aArr[i] });
    return ops;
  }

  function formatDiffRun(text, type, isCharInline = false)
  {
    if (!text) return '';
    const isWhitespaceOnly = /^\s+$/.test(text);
    if (isWhitespaceOnly)
    {
      const spaces = text.replace(/ /g, '&nbsp;');
      return type === 'del'
        ? `<span class="diff-space-del" title="Removed space">${spaces}</span>`
        : `<span class="diff-space-add" title="Added space">${spaces}</span>`;
    }
    const safe = escapeHtml(text);
    if (type === 'del')
    {
      return `<span class="${isCharInline ? 'diff-char-del' : 'diff-del'}">${safe}</span>`;
    }
    return `<span class="${isCharInline ? 'diff-char-add' : 'diff-add'}">${safe}</span>`;
  }

  function renderCharDiffParts(strA, strB)
  {
    const gA = splitGraphemes(strA);
    const gB = splitGraphemes(strB);
    const ops = lcsDiff(gA, gB);

    // Coalesce consecutive same-type ops so "DE" / "ZY" stay grouped as clean spans
    const runs = [];
    for (let i = 0; i < ops.length; i++)
    {
      const op = ops[i];
      if (runs.length > 0 && runs[runs.length - 1].type === op.type)
      {
        runs[runs.length - 1].val += op.val;
      }
      else
      {
        runs.push({ type: op.type, val: op.val });
      }
    }

    let htmlA = '';
    let htmlB = '';
    let unified = '';
    let eqCount = 0;

    for (let i = 0; i < runs.length; i++)
    {
      const r = runs[i];
      if (r.type === 'eq')
      {
        eqCount += splitGraphemes(r.val).length;
        const safe = escapeHtml(r.val);
        htmlA += safe;
        htmlB += safe;
        unified += safe;
      }
      else if (r.type === 'del')
      {
        htmlA += formatDiffRun(r.val, 'del', false);
        unified += formatDiffRun(r.val, 'del', false);
      }
      else
      {
        htmlB += formatDiffRun(r.val, 'add', false);
        unified += formatDiffRun(r.val, 'add', false);
      }
    }

    const maxLen = Math.max(gA.length, gB.length, 1);
    return { htmlA, htmlB, unified, ratio: eqCount / maxLen };
  }

  function countWords(str)
  {
    const trimmed = String(str || '').trim();
    if (!trimmed) return 0;
    return trimmed.split(/\s+/).length;
  }

  function isSimpleSingleWordEdit(delStr, addStr)
  {
    if (!delStr || !addStr) return false;
    if (stripSpaces(delStr) === stripSpaces(addStr)) return true;
    const wA = countWords(delStr);
    const wB = countWords(addStr);
    if (wA === 1 && wB === 1)
    {
      const gA = splitGraphemes(delStr);
      const gB = splitGraphemes(addStr);
      const ops = lcsDiff(gA, gB);
      let eq = 0;
      for (let i = 0; i < ops.length; i++) if (ops[i].type === 'eq') eq++;
      return (eq / Math.max(gA.length, gB.length, 1)) >= 0.45;
    }
    return false;
  }

  function buildWordAndCharDiff(textA, textB)
  {
    const tokA = tokenizePreserveSpaces(textA);
    const tokB = tokenizePreserveSpaces(textB);
    const ops = lcsDiff(tokA, tokB);

    // 1. Group into alternating eq and change blocks
    const blocks = [];
    let i = 0;
    while (i < ops.length)
    {
      if (ops[i].type === 'eq')
      {
        let eqText = '';
        while (i < ops.length && ops[i].type === 'eq')
        {
          eqText += ops[i].val;
          i++;
        }
        blocks.push({ kind: 'eq', text: eqText });
      }
      else
      {
        let delText = '';
        let addText = '';
        while (i < ops.length && ops[i].type !== 'eq')
        {
          if (ops[i].type === 'del') delText += ops[i].val;
          else addText += ops[i].val;
          i++;
        }
        blocks.push({ kind: 'chg', del: delText, add: addText });
      }
    }

    // 2. Coalesce adjacent change blocks separated ONLY by whitespace
    // when either side is a multi-word / non-simple replacement (prevents per-word splitting of phrase changes)
    const merged = [];
    for (let b = 0; b < blocks.length; b++)
    {
      const cur = blocks[b];
      if (
        cur.kind === 'eq' &&
        /^\s+$/.test(cur.text) &&
        merged.length > 0 &&
        merged[merged.length - 1].kind === 'chg' &&
        b + 1 < blocks.length &&
        blocks[b + 1].kind === 'chg'
      )
      {
        const prevChg = merged[merged.length - 1];
        const nextChg = blocks[b + 1];
        const prevSimple = isSimpleSingleWordEdit(prevChg.del, prevChg.add);
        const nextSimple = isSimpleSingleWordEdit(nextChg.del, nextChg.add);
        if (!prevSimple || !nextSimple)
        {
          prevChg.del += cur.text + nextChg.del;
          prevChg.add += cur.text + nextChg.add;
          b++; // consumed nextChg
          continue;
        }
      }
      merged.push(cur);
    }

    // 3. Render each block cleanly:
    // - Simple space/char/single-word edit -> direct grapheme diff (no double words!)
    // - Whole phrase or >1 unrelated words -> single contiguous red phrase + single green phrase
    let htmlA = '';
    let htmlB = '';
    let unified = '';

    for (let b = 0; b < merged.length; b++)
    {
      const blk = merged[b];
      if (blk.kind === 'eq')
      {
        const safe = escapeHtml(blk.text);
        htmlA += safe;
        htmlB += safe;
        unified += safe;
        continue;
      }

      const delChunk = blk.del;
      const addChunk = blk.add;

      if (delChunk && addChunk)
      {
        const sameWithoutSpaces = stripSpaces(delChunk) === stripSpaces(addChunk);
        const wA = countWords(delChunk);
        const wB = countWords(addChunk);

        let useGraphemeInline = false;
        let charSub = null;

        if (sameWithoutSpaces)
        {
          // e.g. "ABCD EFGH" <-> "ABCDEFGH" -> highlight ONLY the space(s)
          charSub = renderCharDiffParts(delChunk, addChunk);
          useGraphemeInline = true;
        }
        else if (wA <= 1 && wB <= 1 && delChunk.length <= 60 && addChunk.length <= 60)
        {
          // Single word changed -> highlight only changed characters if related (e.g. ABCDEFGH -> ABCZYFGH)
          charSub = renderCharDiffParts(delChunk, addChunk);
          if (charSub.ratio >= 0.4) useGraphemeInline = true;
        }
        else if (delChunk.length <= 50 && addChunk.length <= 50)
        {
          // Small phrase with minor character/space tweak (high overlap >= 75%)
          charSub = renderCharDiffParts(delChunk, addChunk);
          if (charSub.ratio >= 0.75) useGraphemeInline = true;
        }

        if (useGraphemeInline && charSub)
        {
          htmlA += charSub.htmlA;
          htmlB += charSub.htmlB;
          unified += charSub.unified;
        }
        else
        {
          // Whole phrase / multi-word replacement: one red block, one green block
          htmlA += formatDiffRun(delChunk, 'del', false);
          htmlB += formatDiffRun(addChunk, 'add', false);
          unified += formatDiffRun(delChunk, 'del', false) + ' ' + formatDiffRun(addChunk, 'add', false);
        }
      }
      else if (delChunk)
      {
        const run = formatDiffRun(delChunk, 'del', false);
        htmlA += run;
        unified += run;
      }
      else if (addChunk)
      {
        const run = formatDiffRun(addChunk, 'add', false);
        htmlB += run;
        unified += run;
      }
    }

    return { htmlA, htmlB, unified };
  }

  // ---------------------------------------------------------------------------
  // Render Results List & Empty State
  // ---------------------------------------------------------------------------
  function renderEmptyOrLoadingState()
  {
    el.controlsStrip.style.display = 'none';
    el.booksHeatmap.style.display = 'none';
    el.similarityBadge.style.display = 'none';
    el.footerPagination.innerHTML = '';

    const hasTamilPair = serverVersions.some(v => v.file === 'tamil.db') &&
                         serverVersions.some(v => v.file === 'tamil_ovr.db');

    let quickBtnHtml = '';
    if (hasTamilPair)
    {
      quickBtnHtml = `
        <button type="button" id="btn-quick-tamil-compare" class="btn-quick-pair">
          ⚡ Quick Compare: Tamil (BSI) vs Tamil (OVR)
        </button>
      `;
    }
    else if (serverVersions.length >= 2)
    {
      quickBtnHtml = `
        <button type="button" id="btn-quick-first-pair" class="btn-quick-pair">
          ⚡ Quick Compare: ${escapeHtml(serverVersions[0].name)} vs ${escapeHtml(serverVersions[1].name)}
        </button>
      `;
    }

    el.listContainer.innerHTML = `
      <div class="bible-empty-state">
        <div style="font-size: 38px;">📖 ⚖️ 📖</div>
        <h3>Read-Only Bible Database Comparer</h3>
        <p>Select two Bible versions from the <strong>Server Bible</strong> dropdowns above, or drop any VerseView SQLite <code>.db</code> files into <strong>A</strong> and <strong>B</strong> to inspect grouped verse differences client-side.</p>
        ${quickBtnHtml}
      </div>
    `;

    const quickTamil = document.getElementById('btn-quick-tamil-compare');
    if (quickTamil)
    {
      quickTamil.addEventListener('click', async () =>
      {
        el.selectServerA.value = 'tamil.db';
        el.selectServerB.value = 'tamil_ovr.db';
        await Promise.all([
          loadServerBible('tamil.db', 'A'),
          loadServerBible('tamil_ovr.db', 'B')
        ]);
      });
    }

    const quickFirst = document.getElementById('btn-quick-first-pair');
    if (quickFirst && serverVersions.length >= 2)
    {
      quickFirst.addEventListener('click', async () =>
      {
        el.selectServerA.value = serverVersions[0].file;
        el.selectServerB.value = serverVersions[1].file;
        await Promise.all([
          loadServerBible(serverVersions[0].file, 'A'),
          loadServerBible(serverVersions[1].file, 'B')
        ]);
      });
    }
  }

  function renderVerseBadges(item)
  {
    const badges = [];
    if (item.status === 'added')
    {
      badges.push('<span class="bible-cat-badge badge-added">ONLY IN B</span>');
    }
    else if (item.status === 'removed')
    {
      badges.push('<span class="bible-cat-badge badge-removed">ONLY IN A</span>');
    }
    else if (item.status === 'unchanged')
    {
      badges.push('<span class="bible-cat-badge badge-unchanged">UNCHANGED</span>');
    }
    else
    {
      const meta = CATEGORY_META[item.primaryCategory];
      if (meta)
      {
        badges.push(`<span class="bible-cat-badge ${meta.badgeClass}">${meta.icon} ${meta.label}</span>`);
      }
      if (item.tags && item.tags.includes('entities') && item.primaryCategory !== 'entities')
      {
        badges.push('<span class="bible-cat-badge badge-entities">🏷️ Entities/Artifacts</span>');
      }
      if (item.letterLenDiff !== 0)
      {
        const sign = item.letterLenDiff > 0 ? '+' : '';
        badges.push(`<span class="bible-cat-badge badge-delta">${sign}${item.letterLenDiff} chars</span>`);
      }
    }
    return badges.join('');
  }

  function renderVerseListPage(scrollToList = false)
  {
    const totalItems = currentFilteredList.length;
    const totalPages = Math.max(1, Math.ceil(totalItems / pageSize));
    if (currentPage > totalPages) currentPage = totalPages;

    if (totalItems === 0)
    {
      el.listContainer.innerHTML = `
        <div class="bible-empty-state">
          <div style="font-size: 30px;">✅</div>
          <h3>No matching verses in this filter</h3>
          <p>Try clearing the search query, switching change-type groups, or unchecking an ignore toggle.</p>
        </div>
      `;
      el.footerInfo.textContent = '0 verses shown';
      el.footerPagination.innerHTML = '';
      return;
    }

    const startIdx = (currentPage - 1) * pageSize;
    const endIdx = Math.min(totalItems, startIdx + pageSize);
    const slice = currentFilteredList.slice(startIdx, endIdx);

    const frag = document.createDocumentFragment();
    for (let i = 0; i < slice.length; i++)
    {
      const item = slice[i];
      const card = document.createElement('div');
      card.className = `bible-verse-card status-${item.status} cat-${item.primaryCategory}`;

      let bodyHtml = '';
      if (item.status === 'unchanged')
      {
        bodyHtml = `<div class="bible-diff-inline" style="color: #94a3b8;">${escapeHtml(item.textA)}</div>`;
      }
      else if (item.status === 'added')
      {
        bodyHtml = `<div class="bible-diff-inline"><span class="diff-add">${escapeHtml(item.textB)}</span></div>`;
      }
      else if (item.status === 'removed')
      {
        bodyHtml = `<div class="bible-diff-inline"><span class="diff-del">${escapeHtml(item.textA)}</span></div>`;
      }
      else
      {
        const diff = buildWordAndCharDiff(item.textA, item.textB);
        if (cardViewMode === 'stacked')
        {
          bodyHtml = `
            <div class="bible-diff-stacked">
              <div class="bible-stacked-row row-a"><span class="bible-row-tag">A</span><div>${diff.htmlA}</div></div>
              <div class="bible-stacked-row row-b"><span class="bible-row-tag">B</span><div>${diff.htmlB}</div></div>
            </div>
          `;
        }
        else
        {
          bodyHtml = `<div class="bible-diff-inline">${diff.unified}</div>`;
        }
      }

      card.innerHTML = `
        <div class="bible-verse-card-header">
          <div class="bible-verse-ref-wrap">
            <span class="bible-verse-ref">${escapeHtml(item.displayRef)}</span>
            <span class="bible-verse-ref-sub">${escapeHtml(item.engRef)} • ${item.key}</span>
          </div>
          <div class="bible-verse-badges">${renderVerseBadges(item)}</div>
        </div>
        ${bodyHtml}
      `;

      card.addEventListener('click', () => openDiffModal(item.key));
      frag.appendChild(card);
    }

    el.listContainer.innerHTML = '';
    el.listContainer.appendChild(frag);
    if (scrollToList && el.listContainer)
    {
      el.listContainer.scrollIntoView({ behavior: 'auto', block: 'start' });
    }

    el.footerInfo.textContent = `Showing ${(startIdx + 1).toLocaleString()}–${endIdx.toLocaleString()} of ${totalItems.toLocaleString()} verses`;
    renderPagination(totalPages);
  }

  function renderPagination(totalPages)
  {
    if (totalPages <= 1)
    {
      el.footerPagination.innerHTML = '';
      return;
    }

    el.footerPagination.innerHTML = `
      <div class="bible-page-bar">
        <button type="button" class="bible-page-btn" id="btn-page-first" ${currentPage <= 1 ? 'disabled' : ''}>&laquo;</button>
        <button type="button" class="bible-page-btn" id="btn-page-prev" ${currentPage <= 1 ? 'disabled' : ''}>&larr; Prev</button>
        <span style="font-size: 12px; color: #cbd5e1; padding: 0 6px;">Page <strong>${currentPage}</strong> / ${totalPages}</span>
        <button type="button" class="bible-page-btn" id="btn-page-next" ${currentPage >= totalPages ? 'disabled' : ''}>Next &rarr;</button>
        <button type="button" class="bible-page-btn" id="btn-page-last" ${currentPage >= totalPages ? 'disabled' : ''}>&raquo;</button>
      </div>
    `;

    document.getElementById('btn-page-first')?.addEventListener('click', () => { currentPage = 1; renderVerseListPage(true); });
    document.getElementById('btn-page-prev')?.addEventListener('click', () => { if (currentPage > 1) { currentPage--; renderVerseListPage(true); } });
    document.getElementById('btn-page-next')?.addEventListener('click', () => { if (currentPage < totalPages) { currentPage++; renderVerseListPage(true); } });
    document.getElementById('btn-page-last')?.addEventListener('click', () => { currentPage = totalPages; renderVerseListPage(true); });
  }

  // ---------------------------------------------------------------------------
  // Inspect Modal (Side-by-Side / Unified + Char/Word + ±1 Verse Context)
  // ---------------------------------------------------------------------------
  function openDiffModal(key)
  {
    const idx = currentFilteredList.findIndex(x => x.key === key);
    if (idx === -1) return;

    currentModalKey = key;
    const item = currentFilteredList[idx];

    el.modalTitle.textContent = `${item.displayRef} (${item.engRef})`;
    el.modalBadges.innerHTML = renderVerseBadges(item);

    el.modalMetaStrip.innerHTML = `
      <span style="font-size: 11px; color: #94a3b8;">
        Coordinate: <strong style="color:#e2e8f0;">${item.key}</strong> •
        A Length: <strong style="color:#7dd3fc;">${item.textA.length}</strong> •
        B Length: <strong style="color:#ddd6fe;">${item.textB.length}</strong> •
        Item <strong style="color:#e2e8f0;">${idx + 1}</strong> of ${currentFilteredList.length.toLocaleString()}
      </span>
    `;

    el.btnModalPrev.disabled = idx <= 0;
    el.btnModalNext.disabled = idx >= currentFilteredList.length - 1;
    el.btnModalGranularity.textContent = modalGranularity === 'word' ? '🔤 Word+Char' : '🔬 Pure Char';
    el.btnModalLayout.textContent = modalLayout === 'side-by-side' ? '◫ Side-by-Side' : '▤ Unified';

    renderModalBody(item);
    el.modalOverlay.style.display = 'flex';
  }

  function renderModalBody(item)
  {
    const diff = modalGranularity === 'char'
      ? renderCharDiffParts(item.textA, item.textB)
      : buildWordAndCharDiff(item.textA, item.textB);

    let mainHtml = '';
    if (modalLayout === 'unified')
    {
      mainHtml = `
        <div class="bible-modal-pane">
          <div class="bible-modal-pane-header">
            <span>Unified Diff (<span style="color:#fca5a5;">A removed</span> / <span style="color:#6ee7b7;">B added</span>)</span>
            <span style="font-size: 11px; color: #94a3b8;">${escapeHtml(dbA.name)} &rarr; ${escapeHtml(dbB.name)}</span>
          </div>
          <div class="bible-modal-pane-text">${diff.unified || '<em style="color:#64748b;">(empty)</em>'}</div>
        </div>
      `;
    }
    else
    {
      mainHtml = `
        <div class="bible-modal-grid">
          <div class="bible-modal-pane">
            <div class="bible-modal-pane-header" style="border-top: 2px solid #0284c7;">
              <span style="color: #7dd3fc;">A: ${escapeHtml(dbA.name)}</span>
              <span style="font-size: 11px; color: #64748b;">${item.textA.length} chars</span>
            </div>
            <div class="bible-modal-pane-text">${diff.htmlA || '<em style="color:#64748b;">(missing in A)</em>'}</div>
          </div>
          <div class="bible-modal-pane">
            <div class="bible-modal-pane-header" style="border-top: 2px solid #8b5cf6;">
              <span style="color: #ddd6fe;">B: ${escapeHtml(dbB.name)}</span>
              <span style="font-size: 11px; color: #64748b;">${item.textB.length} chars</span>
            </div>
            <div class="bible-modal-pane-text">${diff.htmlB || '<em style="color:#64748b;">(missing in B)</em>'}</div>
          </div>
        </div>
      `;
    }

    // Surrounding ±1 Verse Context (helps spot shifted/merged verses!)
    const contextVerses = [item.verseNum - 1, item.verseNum, item.verseNum + 1].filter(v => v >= 1);
    const contextRowsHtml = contextVerses.map(vNum =>
    {
      const k = `${item.bookNum}:${item.chNum}:${vNum}`;
      const aTxt = dbA.verses.get(k)?.text || '';
      const bTxt = dbB.verses.get(k)?.text || '';
      if (!aTxt && !bTxt) return '';
      const isCur = vNum === item.verseNum;
      return `
        <div class="bible-context-row ${isCur ? 'ctx-current' : ''}">
          <div class="bible-context-vnum">${item.chNum}:${vNum}${isCur ? ' ◀' : ''}</div>
          <div><strong style="color:#7dd3fc; font-size:10px;">A:</strong> ${escapeHtml(aTxt || '(none)')}</div>
          <div class="ctx-b"><strong style="color:#ddd6fe; font-size:10px;">B:</strong> ${escapeHtml(bTxt || '(none)')}</div>
        </div>
      `;
    }).filter(Boolean).join('');

    el.modalBody.innerHTML = `
      ${mainHtml}
      <div class="bible-context-section">
        <div class="bible-context-title">Chapter Context (&plusmn;1 Verse — spot shifted or merged verses)</div>
        ${contextRowsHtml}
      </div>
    `;
  }

  function closeDiffModal()
  {
    el.modalOverlay.style.display = 'none';
    currentModalKey = null;
  }

  function navigateModal(delta)
  {
    if (!currentModalKey) return;
    const idx = currentFilteredList.findIndex(x => x.key === currentModalKey);
    const nextIdx = idx + delta;
    if (nextIdx >= 0 && nextIdx < currentFilteredList.length)
    {
      openDiffModal(currentFilteredList[nextIdx].key);
    }
  }

  // ---------------------------------------------------------------------------
  // Read-Only Exports (HTML, CSV, JSON of Currently Filtered List)
  // ---------------------------------------------------------------------------
  function triggerDownload(content, mime, filename)
  {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function exportFilteredJson()
  {
    if (!comparison) return showToast('Load both databases first', 'warn');
    const payload = {
      generatedAt: new Date().toISOString(),
      dbA: { name: dbA.name, file: dbA.fileName, verses: dbA.verses.size },
      dbB: { name: dbB.name, file: dbB.fileName, verses: dbB.verses.size },
      filters: { activeTab, activeGroup, activeBookFilter, ignoreSpaces, ignorePunct, ignoreSandhi, ignorePom, searchQuery },
      totalFiltered: currentFilteredList.length,
      items: currentFilteredList.map(x => ({
        ref: x.displayRef,
        engRef: x.engRef,
        key: x.key,
        status: x.status,
        category: x.primaryCategory,
        tags: x.tags,
        textA: x.textA,
        textB: x.textB
      }))
    };
    triggerDownload(JSON.stringify(payload, null, 2), 'application/json;charset=utf-8', `VerseView_Bible_Diff_${Date.now()}.json`);
    showToast(`Exported ${currentFilteredList.length} verses to JSON`, 'success');
  }

  function exportFilteredCsv()
  {
    if (!comparison) return showToast('Load both databases first', 'warn');
    const csvCell = v => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [['Reference', 'EnglishRef', 'Coord', 'Status', 'Category', 'TextA', 'TextB'].map(csvCell).join(',')];
    for (let i = 0; i < currentFilteredList.length; i++)
    {
      const x = currentFilteredList[i];
      lines.push([x.displayRef, x.engRef, x.key, x.status, x.primaryCategory, x.textA, x.textB].map(csvCell).join(','));
    }
    // UTF-8 BOM for Excel Tamil compatibility
    triggerDownload('\uFEFF' + lines.join('\r\n'), 'text/csv;charset=utf-8', `VerseView_Bible_Diff_${Date.now()}.csv`);
    showToast(`Exported ${currentFilteredList.length} verses to CSV`, 'success');
  }

  function exportFilteredHtml()
  {
    if (!comparison) return showToast('Load both databases first', 'warn');
    const maxExport = Math.min(currentFilteredList.length, 3000);
    const rowsHtml = currentFilteredList.slice(0, maxExport).map(x =>
    {
      const diff = x.status === 'modified' ? buildWordAndCharDiff(x.textA, x.textB) : null;
      return `
        <div class="card">
          <div class="hdr"><strong>${escapeHtml(x.displayRef)}</strong> <span>(${escapeHtml(x.engRef)} • ${escapeHtml(x.primaryCategory)})</span></div>
          <div class="diff">${diff ? diff.unified : escapeHtml(x.textB || x.textA)}</div>
        </div>
      `;
    }).join('');

    const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="UTF-8"><title>Bible Diff Report</title>
<style>
  body { font-family: system-ui, sans-serif; background: #0f172a; color: #f8fafc; padding: 24px; max-width: 1100px; margin: 0 auto; }
  h1 { font-size: 20px; margin: 0 0 6px; }
  .meta { color: #94a3b8; font-size: 13px; margin-bottom: 18px; }
  .card { background: #1e293b; border: 1px solid #334155; border-radius: 8px; padding: 12px 14px; margin-bottom: 10px; }
  .hdr { font-size: 13px; color: #38bdf8; margin-bottom: 6px; }
  .hdr span { color: #94a3b8; font-weight: normal; }
  .diff { font-size: 15px; line-height: 1.65; }
  .diff-del { background: rgba(239,68,68,.28); color: #fecaca; text-decoration: line-through; padding: 0 2px; border-radius: 3px; }
  .diff-add { background: rgba(16,185,129,.28); color: #a7f3d0; padding: 0 2px; border-radius: 3px; }
  .diff-char-del { background: rgba(239,68,68,.6); color: #fff; }
  .diff-char-add { background: rgba(16,185,129,.6); color: #fff; }
</style></head><body>
  <h1>Bible DB Diff Report: ${escapeHtml(dbA.name)} vs ${escapeHtml(dbB.name)}</h1>
  <div class="meta">Tab: ${escapeHtml(activeTab)} • Group: ${escapeHtml(activeGroup)} • Exported ${maxExport} of ${currentFilteredList.length} filtered verses • ${new Date().toLocaleString()}</div>
  ${rowsHtml}
</body></html>`;

    triggerDownload(html, 'text/html;charset=utf-8', `VerseView_Bible_Diff_${Date.now()}.html`);
    showToast(`Exported ${maxExport} verses to HTML report`, 'success');
  }

  // ---------------------------------------------------------------------------
  // Event Wiring
  // ---------------------------------------------------------------------------
  function setupDropzone(dropEl, fileInput, selectEl, slot)
  {
    dropEl.addEventListener('click', (e) =>
    {
      if (e.target.closest('select, button, option')) return;
      fileInput.click();
    });

    fileInput.addEventListener('change', (e) =>
    {
      const file = e.target.files?.[0];
      if (file) loadLocalFile(file, slot);
      fileInput.value = '';
    });

    dropEl.addEventListener('dragover', (e) =>
    {
      e.preventDefault();
      dropEl.classList.add('drag-over');
    });

    dropEl.addEventListener('dragleave', () =>
    {
      dropEl.classList.remove('drag-over');
    });

    dropEl.addEventListener('drop', (e) =>
    {
      e.preventDefault();
      dropEl.classList.remove('drag-over');
      const file = e.dataTransfer?.files?.[0];
      if (file) loadLocalFile(file, slot);
    });

    selectEl.addEventListener('click', (e) => e.stopPropagation());
    selectEl.addEventListener('change', (e) =>
    {
      const val = e.target.value;
      if (val) loadServerBible(val, slot);
    });
  }

  function bindEvents()
  {
    setupDropzone(el.dropA, el.fileInputA, el.selectServerA, 'A');
    setupDropzone(el.dropB, el.fileInputB, el.selectServerB, 'B');

    el.btnSwapDbs.addEventListener('click', () =>
    {
      const tmp = dbA;
      dbA = dbB;
      dbB = tmp;
      const selA = el.selectServerA.value;
      el.selectServerA.value = el.selectServerB.value;
      el.selectServerB.value = selA;
      updateDbCardUI('A');
      updateDbCardUI('B');
      if (dbA.loaded && dbB.loaded) runComparison();
    });

    const tabs = [
      [el.tabAll, 'all'],
      [el.tabModified, 'modified'],
      [el.tabAdded, 'added'],
      [el.tabRemoved, 'removed'],
      [el.tabUnchanged, 'unchanged']
    ];
    tabs.forEach(([tabEl, name]) =>
    {
      tabEl.addEventListener('click', () =>
      {
        activeTab = name;
        tabs.forEach(([t]) => t.classList.remove('active'));
        tabEl.classList.add('active');
        if (name !== 'all' && name !== 'modified') activeGroup = 'all';
        activePageResetAndRender();
      });
    });

    let searchTimer = null;
    el.searchInput.addEventListener('input', (e) =>
    {
      searchQuery = e.target.value || '';
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => activePageResetAndRender(), 180);
    });

    el.bookFilter.addEventListener('change', (e) =>
    {
      activeBookFilter = e.target.value || 'all';
      activePageResetAndRender();
    });

    el.cardViewMode.addEventListener('change', (e) =>
    {
      cardViewMode = e.target.value || 'inline';
      renderVerseListPage();
    });

    el.toggleIgnoreSpaces.addEventListener('change', (e) =>
    {
      ignoreSpaces = Boolean(e.target.checked);
      activePageResetAndRender();
    });
    el.toggleIgnorePunct.addEventListener('change', (e) =>
    {
      ignorePunct = Boolean(e.target.checked);
      activePageResetAndRender();
    });
    el.toggleIgnoreSandhi.addEventListener('change', (e) =>
    {
      ignoreSandhi = Boolean(e.target.checked);
      activePageResetAndRender();
    });
    if (el.toggleIgnorePom)
    {
      el.toggleIgnorePom.addEventListener('change', (e) =>
      {
        ignorePom = Boolean(e.target.checked);
        activePageResetAndRender();
      });
    }

    if (el.pageSizeSelect)
    {
      el.pageSizeSelect.value = String(pageSize);
      el.pageSizeSelect.addEventListener('change', (e) =>
      {
        const next = Number(e.target.value) || 40;
        pageSize = next;
        try { localStorage.setItem('vv_bible_comparer_page_size', String(pageSize)); } catch (err) {}
        currentPage = 1;
        renderVerseListPage(true);
      });
    }

    el.btnExportHtml.addEventListener('click', exportFilteredHtml);
    el.btnExportCsv.addEventListener('click', exportFilteredCsv);
    el.btnExportJson.addEventListener('click', exportFilteredJson);

    el.btnFullscreen.addEventListener('click', () =>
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
    document.addEventListener('fullscreenchange', () =>
    {
      if (el.fullscreenText)
      {
        el.fullscreenText.textContent = document.fullscreenElement ? 'Exit' : 'Fullscreen';
      }
    });

    // Modal controls
    el.btnModalClose.addEventListener('click', closeDiffModal);
    el.btnModalReturn.addEventListener('click', closeDiffModal);
    el.btnModalBottomReturn.addEventListener('click', closeDiffModal);
    el.modalOverlay.addEventListener('click', (e) =>
    {
      if (e.target === el.modalOverlay) closeDiffModal();
    });
    el.btnModalPrev.addEventListener('click', () => navigateModal(-1));
    el.btnModalNext.addEventListener('click', () => navigateModal(1));
    el.btnModalGranularity.addEventListener('click', () =>
    {
      modalGranularity = modalGranularity === 'word' ? 'char' : 'word';
      if (currentModalKey) openDiffModal(currentModalKey);
    });
    el.btnModalLayout.addEventListener('click', () =>
    {
      modalLayout = modalLayout === 'side-by-side' ? 'unified' : 'side-by-side';
      if (currentModalKey) openDiffModal(currentModalKey);
    });

    document.addEventListener('keydown', (e) =>
    {
      if (el.modalOverlay.style.display === 'flex')
      {
        if (e.key === 'Escape') closeDiffModal();
        else if (e.key === 'ArrowLeft') navigateModal(-1);
        else if (e.key === 'ArrowRight') navigateModal(1);
      }
    });
  }

  document.addEventListener('DOMContentLoaded', () =>
  {
    initElements();
    bindEvents();
    loadServerVersionsList();
  });
})();
