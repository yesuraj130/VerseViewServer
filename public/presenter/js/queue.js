// ===========================================================================
// Presenter Console — Multi-Playlist Service Queue Tab
// Server-synced via data/queues.json & Socket.io ('queues:update')
// ===========================================================================

(function ()
{
  'use strict';

  let queueInitialized = false;
  let queuesData = {
    activePlaylistId: 'default',
    playlists: []
  };
  let selectedQueueItemId = null;
  let activeQueueItem = null;
  let queueDeckFetchId = 0;

  let playlistSelectEl = null;
  let itemsListEl = null;
  let deckEl = null;
  let deckTitleEl = null;

  function getActivePlaylist()
  {
    if (!queuesData || !Array.isArray(queuesData.playlists) || queuesData.playlists.length === 0)
    {
      return null;
    }
    return queuesData.playlists.find(p => p.id === queuesData.activePlaylistId) || queuesData.playlists[0];
  }

  function isSameVersionId(v1, v2)
  {
    if (!v1 || !v2) return false;
    return String(v1).replace(/\.db$/i, '').trim().toLowerCase() === String(v2).replace(/\.db$/i, '').trim().toLowerCase();
  }

  function safeEscape(str)
  {
    if (typeof escapeHtml === 'function') return escapeHtml(str);
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  async function fetchQueuesFromServer()
  {
    try
    {
      const res = await fetch('/api/queues', { cache: 'no-store' });
      if (!res.ok) return;
      const data = await res.json();
      if (data && Array.isArray(data.playlists))
      {
        onQueuesUpdate(data);
      }
    }
    catch (err)
    {
      console.warn('Could not load service queues:', err);
    }
  }

  function onQueuesUpdate(data)
  {
    if (!data || !Array.isArray(data.playlists)) return;
    queuesData = data;
    renderQueuePlaylistBar();
    renderQueueItemsList();

    const activePlaylist = getActivePlaylist();
    if (!activePlaylist || activePlaylist.items.length === 0)
    {
      selectedQueueItemId = null;
      activeQueueItem = null;
      renderEmptyQueueDeck('Add songs or Bible verses via right-click or long-press.');
      return;
    }

    const stillExists = selectedQueueItemId
      ? activePlaylist.items.find(it => it.id === selectedQueueItemId)
      : null;

    if (!stillExists)
    {
      selectedQueueItemId = null;
      activeQueueItem = null;
      renderEmptyQueueDeck('Select a queued song or scripture on the left to view its slides or full chapter.');
    }
    else
    {
      activeQueueItem = stillExists;
    }
  }

  function renderQueuePlaylistBar()
  {
    if (!playlistSelectEl) return;
    const playlists = Array.isArray(queuesData.playlists) ? queuesData.playlists : [];
    const active = getActivePlaylist();

    playlistSelectEl.innerHTML = '';
    playlists.forEach((pl) =>
    {
      const opt = document.createElement('option');
      opt.value = pl.id;
      const count = Array.isArray(pl.items) ? pl.items.length : 0;
      opt.textContent = `${pl.name} (${count})`;
      if (active && pl.id === active.id) opt.selected = true;
      playlistSelectEl.appendChild(opt);
    });

    const btnClear = document.getElementById('btn-queue-clear-playlist');
    const btnDelete = document.getElementById('btn-queue-delete-playlist');
    if (btnClear) btnClear.disabled = !active || !active.items || active.items.length === 0;
    if (btnDelete) btnDelete.disabled = playlists.length <= 1;
  }

  function isQueueItemLive(item, state)
  {
    if (!item || !state || state.status !== 'live' || state.type === 'none') return false;
    if (item.type === 'song' && state.type === 'song')
    {
      return Number(item.songId) === Number(state.songId);
    }
    if (item.type === 'bible' && state.type === 'bible' && item.verseInfo && state.verseInfo)
    {
      return isSameVersionId(item.verseInfo.versionId || item.verseInfo.version, state.verseInfo.versionId || state.verseInfo.version) &&
        Number(item.verseInfo.bookNum) === Number(state.verseInfo.bookNum) &&
        Number(item.verseInfo.chNum) === Number(state.verseInfo.chNum) &&
        Number(item.verseInfo.verseNum) === Number(state.verseInfo.verseNum);
    }
    return false;
  }

  function renderQueueItemsList()
  {
    if (!itemsListEl) return;
    const active = getActivePlaylist();
    const items = (active && Array.isArray(active.items)) ? active.items : [];

    if (items.length === 0)
    {
      itemsListEl.innerHTML = `<div class="queue-empty-hint">No items in "${safeEscape(active ? active.name : 'Service Queue')}".<br>Right-click or long-press any Song or Bible verse to add it here.</div>`;
      return;
    }

    const live = window.liveState || (typeof liveState !== 'undefined' ? liveState : null);
    itemsListEl.innerHTML = '';

    items.forEach((item, index) =>
    {
      const row = document.createElement('div');
      row.className = 'queue-item-row';
      row.setAttribute('data-queue-item-id', item.id);
      if (selectedQueueItemId === item.id) row.classList.add('selected');
      if (isQueueItemLive(item, live)) row.classList.add('live');

      const badgeLabel = item.type === 'bible' ? 'BIBLE' : 'SONG';
      const badgeClass = item.type === 'bible' ? 'queue-type-badge is-bible' : 'queue-type-badge is-song';
      const subText = item.type === 'bible'
        ? [item.versionName ? `(${item.versionName})` : '', item.subtitle || ''].filter(Boolean).join(' ')
        : (item.subtitle || '');

      row.innerHTML = `
        <div class="queue-item-main">
          <div class="queue-item-top">
            <span class="queue-item-num">${index + 1}.</span>
            <span class="${badgeClass}">${badgeLabel}</span>
            <span class="queue-item-title" title="${safeEscape(item.title)}">${safeEscape(item.title)}</span>
          </div>
          ${subText ? `<div class="queue-item-sub" title="${safeEscape(subText)}">${safeEscape(subText)}</div>` : ''}
        </div>
        <div class="queue-item-controls">
          <button type="button" class="queue-item-btn" data-q-action="up" title="Move Up" aria-label="Move Up" ${index === 0 ? 'disabled' : ''}>&#9650;</button>
          <button type="button" class="queue-item-btn" data-q-action="down" title="Move Down" aria-label="Move Down" ${index === items.length - 1 ? 'disabled' : ''}>&#9660;</button>
          <button type="button" class="queue-item-btn queue-item-btn-remove" data-q-action="remove" title="Remove from Queue" aria-label="Remove">&times;</button>
        </div>
      `;

      row.addEventListener('click', (e) =>
      {
        const btn = e.target.closest('[data-q-action]');
        if (btn)
        {
          e.stopPropagation();
          const act = btn.getAttribute('data-q-action');
          if (act === 'up' || act === 'down')
          {
            moveQueueItem(item.id, act);
          }
          else if (act === 'remove')
          {
            removeQueueItem(item.id);
          }
          return;
        }
        selectQueueItem(item);
      });

      itemsListEl.appendChild(row);
    });
  }

  function renderEmptyQueueDeck(message)
  {
    if (deckTitleEl)
    {
      const active = getActivePlaylist();
      deckTitleEl.textContent = active ? active.name : 'Service Queue';
    }
    if (deckEl)
    {
      deckEl.innerHTML = `<div style="grid-column: 1/-1; text-align: center; color: var(--text-muted); padding: 48px;">${safeEscape(message)}</div>`;
    }
  }

  async function selectQueueItem(item)
  {
    if (!item) return;
    selectedQueueItemId = item.id;
    activeQueueItem = item;

    if (itemsListEl)
    {
      itemsListEl.querySelectorAll('.queue-item-row').forEach((row) =>
      {
        row.classList.toggle('selected', row.getAttribute('data-queue-item-id') === item.id);
      });
    }

    if (item.type === 'song')
    {
      await loadQueuedSongDeck(item);
    }
    else if (item.type === 'bible')
    {
      await loadQueuedBibleChapterDeck(item);
    }
  }

  async function loadQueuedSongDeck(item)
  {
    if (!deckEl || !item || !item.songId) return;
    const myFetchId = ++queueDeckFetchId;
    if (deckTitleEl) deckTitleEl.textContent = item.title || 'Song';
    deckEl.innerHTML = `<div style="grid-column: 1/-1; text-align: center; color: var(--text-muted); padding: 36px;">Loading song slides...</div>`;

    try
    {
      let songData = (typeof songSlidesTextCache !== 'undefined' && songSlidesTextCache.has(Number(item.songId)))
        ? songSlidesTextCache.get(Number(item.songId))
        : null;

      if (!songData)
      {
        const res = await fetch(`/api/songs/${item.songId}`);
        if (!res.ok) throw new Error('Song not found');
        songData = await res.json();
        if (typeof songSlidesTextCache !== 'undefined' && songData && songData.id)
        {
          songSlidesTextCache.set(Number(songData.id), songData);
        }
      }

      if (myFetchId !== queueDeckFetchId) return;
      renderQueuedSongSlides(songData);
    }
    catch (err)
    {
      if (myFetchId !== queueDeckFetchId) return;
      deckEl.innerHTML = `<div style="grid-column: 1/-1; text-align: center; color: #f87171; padding: 36px;">Could not load song slides.</div>`;
    }
  }

  function renderQueuedSongSlides(song)
  {
    if (!deckEl || !song) return;
    deckEl.innerHTML = '';

    const rawFont = song.font;
    const effectiveFont = (typeof window.getEffectiveSongFont === 'function')
      ? window.getEffectiveSongFont(rawFont)
      : (rawFont || 'Baloo Thambi 2');
    const songFontFamily = `"${effectiveFont}", 'Baloo Thambi 2', 'Baloo Thambi', 'Mukta Malar', 'Noto Sans Tamil', var(--font-display)`;

    if (deckTitleEl) deckTitleEl.textContent = song.name || 'Song';

    const slides = Array.isArray(song.slides) ? song.slides : [];
    if (slides.length === 0)
    {
      deckEl.innerHTML = `<div style="grid-column: 1/-1; text-align: center; color: var(--text-muted); padding: 36px;">This song has no slides.</div>`;
      return;
    }

    const live = window.liveState || (typeof liveState !== 'undefined' ? liveState : null);
    const isLiveSong = live && live.status === 'live' && live.type === 'song';

    slides.forEach((slide) =>
    {
      const card = document.createElement('div');
      card.className = 'slide-card';
      card.setAttribute('data-slide-index', slide.slideIndex);
      card.setAttribute('data-song-id', song.id);

      const isThisSlideLive = isLiveSong &&
        Number(live.songId) === Number(song.id) &&
        Number(live.slideIndex) === Number(slide.slideIndex);

      if (isThisSlideLive) card.classList.add('live');

      const rawSlide = slide.rawSlide || slide.cleanSlide || (Array.isArray(slide.lines) ? slide.lines.join('<BR>') : '');
      const hasTable = (typeof window.SlideTable !== 'undefined') && window.SlideTable.isTable(rawSlide);

      let cardContentHtml = '';
      if (hasTable)
      {
        const tempDiv = document.createElement('div');
        window.SlideTable.renderSlide(rawSlide, tempDiv, {
          lineClassName: 'slide-line',
          gapClassName: 'slide-line-gap'
        });
        cardContentHtml = tempDiv.innerHTML;
      }
      else
      {
        const lines = slide.lines || [];
        cardContentHtml = lines.map((line) =>
        {
          const trimmed = line ? line.trim() : '';
          if (!trimmed) return `<div class="slide-line-gap">&nbsp;</div>`;
          return `<div>${safeEscape(line)}</div>`;
        }).join('');
      }

      card.innerHTML = `
        <span class="slide-card-badge" style="display: ${isThisSlideLive ? 'inline-block' : 'none'};">LIVE</span>
        <div class="slide-card-content" style="font-family: ${songFontFamily};">
          ${cardContentHtml}
        </div>
      `;

      card._vvEmphasisSource = {
        type: 'song',
        songId: Number(song.id),
        slideIndex: Number(slide.slideIndex),
        title: `${song.name || 'Song'} • Slide ${slide.slideIndex}`,
        lines: Array.isArray(slide.lines) ? slide.lines.slice() : [],
        rawSlide: rawSlide,
        font: rawFont || ''
      };

      card.addEventListener('click', () =>
      {
        deckEl.querySelectorAll('.slide-card.selected').forEach(c => c.classList.remove('selected'));
        card.classList.add('selected');
        if (typeof window.isServerConnected === 'function' && !window.isServerConnected())
        {
          if (typeof window.showOfflineToast === 'function') window.showOfflineToast('Offline — slide not sent to display');
          return;
        }
        if (window.socket && window.socket.connected)
        {
          window.socket.emit('action:present', {
            type: 'song',
            songId: Number(song.id),
            slideIndex: Number(slide.slideIndex)
          });
        }
      });

      deckEl.appendChild(card);
    });

    if (typeof window.refreshDeckEmphasisPreviews === 'function')
    {
      window.refreshDeckEmphasisPreviews();
    }
  }

  async function loadQueuedBibleChapterDeck(item)
  {
    if (!deckEl || !item || !item.verseInfo) return;
    const v = item.verseInfo;
    const versionId = v.versionId || v.version || 'tamil';
    const bookNum = Number(v.bookNum);
    const chNum = Number(v.chNum);
    const targetVerseNum = Number(v.verseNum);

    const myFetchId = ++queueDeckFetchId;
    if (deckTitleEl)
    {
      const verSuffix = item.versionName ? ` (${item.versionName})` : '';
      deckTitleEl.textContent = `${item.title || 'Scripture'}${verSuffix}`;
    }
    deckEl.innerHTML = `<div style="grid-column: 1/-1; text-align: center; color: var(--text-muted); padding: 36px;">Loading full chapter...</div>`;

    try
    {
      const res = await fetch(`/api/bible/versions?versionId=${encodeURIComponent(versionId)}&bookNumber=${bookNum}&chapterNumber=${chNum}`);
      if (!res.ok) throw new Error('Chapter fetch failed');
      const data = await res.json();
      if (myFetchId !== queueDeckFetchId) return;

      const chapterTexts = data && data.chapterTexts;
      const verses = (chapterTexts && Array.isArray(chapterTexts.verses)) ? chapterTexts.verses : [];
      if (verses.length === 0)
      {
        deckEl.innerHTML = `<div style="grid-column: 1/-1; text-align: center; color: var(--text-muted); padding: 36px;">No verses found for this chapter.</div>`;
        return;
      }

      const bibleFont = (typeof window.getEffectiveBibleFont === 'function')
        ? window.getEffectiveBibleFont(versionId)
        : 'Baloo Thambi 2';
      const bibleFontFamily = `"${bibleFont}", 'Baloo Thambi 2', 'Baloo Thambi', 'Mukta Malar', 'Noto Sans Tamil', var(--font-display)`;

      const bookNameFromTitle = (item.title || '').replace(/\s+\d+:\d+.*$/, '').trim() || `Book ${bookNum}`;
      const live = window.liveState || (typeof liveState !== 'undefined' ? liveState : null);
      const liveVerse = (live && live.status === 'live' && live.type === 'bible' && live.verseInfo) ? live.verseInfo : null;

      deckEl.innerHTML = '';
      let targetCardEl = null;

      verses.forEach((verse) =>
      {
        const vNum = Number(verse.verseNum);
        const card = document.createElement('div');
        card.className = 'slide-card';
        card.setAttribute('data-version-id', versionId);
        card.setAttribute('data-book-num', bookNum);
        card.setAttribute('data-ch-num', chNum);
        card.setAttribute('data-verse-num', vNum);

        if (vNum === targetVerseNum)
        {
          card.classList.add('selected', 'queue-target-verse');
          targetCardEl = card;
        }

        const isThisVerseLive = Boolean(
          liveVerse &&
          isSameVersionId(liveVerse.versionId || liveVerse.version, versionId) &&
          Number(liveVerse.bookNum) === bookNum &&
          Number(liveVerse.chNum) === chNum &&
          Number(liveVerse.verseNum) === vNum
        );
        if (isThisVerseLive) card.classList.add('live');

        card.innerHTML = `
          <span class="slide-card-badge" style="display: ${isThisVerseLive ? 'inline-block' : 'none'};">LIVE</span>
          <div class="slide-card-content" style="font-family: ${bibleFontFamily};">
            <span class="verse-number">${safeEscape(String(vNum))}</span>${safeEscape(verse.word || '')}
          </div>
        `;

        card._vvEmphasisSource = {
          type: 'bible',
          title: `${bookNameFromTitle} ${chNum}:${vNum}`,
          verseInfo: {
            version: versionId,
            versionId: versionId,
            bookNum,
            chNum,
            verseNum: vNum
          },
          lines: verse.word ? [verse.word] : [],
          font: bibleFont
        };

        card.addEventListener('click', () =>
        {
          deckEl.querySelectorAll('.slide-card.selected').forEach(c => c.classList.remove('selected'));
          card.classList.add('selected');
          if (typeof window.isServerConnected === 'function' && !window.isServerConnected())
          {
            if (typeof window.showOfflineToast === 'function') window.showOfflineToast('Offline — verse not sent to display');
            return;
          }
          if (window.socket && window.socket.connected)
          {
            window.socket.emit('action:present', {
              type: 'bible',
              verseInfo: {
                version: versionId,
                versionId: versionId,
                bookNum,
                chNum,
                verseNum: vNum
              }
            });
          }
        });

        deckEl.appendChild(card);
      });

      if (typeof window.refreshDeckEmphasisPreviews === 'function')
      {
        window.refreshDeckEmphasisPreviews();
      }

      if (targetCardEl)
      {
        requestAnimationFrame(() =>
        {
          if (typeof smoothScrollToElement === 'function')
          {
            smoothScrollToElement(deckEl, targetCardEl, 220, true);
          }
          else
          {
            targetCardEl.scrollIntoView({ block: 'center', behavior: 'smooth' });
          }
        });
      }
    }
    catch (err)
    {
      if (myFetchId !== queueDeckFetchId) return;
      deckEl.innerHTML = `<div style="grid-column: 1/-1; text-align: center; color: #f87171; padding: 36px;">Could not load Bible chapter.</div>`;
    }
  }

  function syncQueueLiveState(state)
  {
    if (itemsListEl)
    {
      const active = getActivePlaylist();
      const items = (active && Array.isArray(active.items)) ? active.items : [];
      const itemMap = new Map(items.map(it => [it.id, it]));
      itemsListEl.querySelectorAll('.queue-item-row').forEach((row) =>
      {
        const id = row.getAttribute('data-queue-item-id');
        const it = itemMap.get(id);
        row.classList.toggle('live', Boolean(it && isQueueItemLive(it, state)));
      });
    }

    if (deckEl)
    {
      const isLive = Boolean(state && state.status === 'live' && state.type !== 'none');
      const liveVerse = (isLive && state.type === 'bible' && state.verseInfo) ? state.verseInfo : null;

      deckEl.querySelectorAll('.slide-card').forEach((card) =>
      {
        let match = false;
        if (isLive && state.type === 'song')
        {
          const cSong = card.getAttribute('data-song-id');
          const cIdx = card.getAttribute('data-slide-index');
          match = Boolean(cSong && Number(cSong) === Number(state.songId) && Number(cIdx) === Number(state.slideIndex));
        }
        else if (liveVerse)
        {
          const cVer = card.getAttribute('data-version-id');
          const cBook = card.getAttribute('data-book-num');
          const cCh = card.getAttribute('data-ch-num');
          const cV = card.getAttribute('data-verse-num');
          match = Boolean(
            cVer &&
            isSameVersionId(cVer, liveVerse.versionId || liveVerse.version) &&
            Number(cBook) === Number(liveVerse.bookNum) &&
            Number(cCh) === Number(liveVerse.chNum) &&
            Number(cV) === Number(liveVerse.verseNum)
          );
        }
        card.classList.toggle('live', match);
        const badge = card.querySelector('.slide-card-badge');
        if (badge) badge.style.display = match ? 'inline-block' : 'none';
      });
    }
  }

  async function apiQueuePost(url, body)
  {
    if (typeof window.isServerConnected === 'function' && !window.isServerConnected())
    {
      if (typeof window.showOfflineToast === 'function') window.showOfflineToast('Offline — queue update ignored');
      return null;
    }
    try
    {
      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      const json = await res.json().catch(() => ({}));
      if (!res.ok)
      {
        throw new Error(json.error || `HTTP ${res.status}`);
      }
      if (json && json.queues)
      {
        onQueuesUpdate(json.queues);
      }
      return json;
    }
    catch (err)
    {
      console.error('Queue API error:', err);
      if (typeof window.showPresenterToast === 'function')
      {
        window.showPresenterToast('Queue update failed: ' + err.message, 'error');
      }
      return null;
    }
  }

  async function addTargetToQueue(target)
  {
    if (!target) return;
    let item = null;

    if (target.type === 'song' || target.type === 'song-item')
    {
      const songId = Number(target.songId);
      if (!songId) return;
      const songObj = (typeof songsCache !== 'undefined' && Array.isArray(songsCache))
        ? songsCache.find(s => Number(s.id) === songId)
        : null;
      const cleanTitle = (songObj && songObj.name)
        || String(target.title || '').replace(/\s*•\s*Slide\s+\d+\s*$/i, '').trim()
        || `Song #${songId}`;
      const subtitle = target.subtitle
        || (songObj && songObj.firstLine)
        || (Array.isArray(target.lines) && target.lines[0] ? target.lines[0] : '');

      item = {
        type: 'song',
        songId,
        title: cleanTitle,
        subtitle,
        font: target.font || (songObj && songObj.font) || ''
      };
    }
    else if (target.type === 'bible' && target.verseInfo)
    {
      const v = target.verseInfo;
      const versionId = v.versionId || v.version || 'tamil';
      let versionName = target.versionName || versionId;
      if (typeof bibleVersionsCache !== 'undefined' && Array.isArray(bibleVersionsCache))
      {
        const verObj = bibleVersionsCache.find(x => isSameVersionId(x.id, versionId));
        if (verObj && verObj.name) versionName = verObj.name;
      }
      const cleanTitle = String(target.title || '').replace(/\s*\([^)]*\)\s*$/, '').trim()
        || `Book ${v.bookNum} ${v.chNum}:${v.verseNum}`;
      const snippet = (Array.isArray(target.lines) && target.lines[0]) ? target.lines[0] : (target.subtitle || '');

      item = {
        type: 'bible',
        title: cleanTitle,
        subtitle: snippet,
        versionName,
        verseInfo: {
          version: versionId,
          versionId: versionId,
          bookNum: Number(v.bookNum),
          chNum: Number(v.chNum),
          verseNum: Number(v.verseNum)
        }
      };
    }

    if (!item) return;

    const result = await apiQueuePost('/api/queues/items', {
      action: 'add',
      item
    });

    if (result && result.success && typeof window.showPresenterToast === 'function')
    {
      const plName = result.playlistName || (getActivePlaylist()?.name) || 'Queue';
      window.showPresenterToast(`Added "${item.title}" to ${plName}`, 'success', 2000);
    }
  }

  async function moveQueueItem(itemId, direction)
  {
    const active = getActivePlaylist();
    if (!active) return;
    await apiQueuePost('/api/queues/items', {
      action: 'move',
      playlistId: active.id,
      itemId,
      direction
    });
  }

  async function removeQueueItem(itemId)
  {
    const active = getActivePlaylist();
    if (!active) return;
    await apiQueuePost('/api/queues/items', {
      action: 'remove',
      playlistId: active.id,
      itemId
    });
  }

  function bindQueueToolbarEvents()
  {
    if (playlistSelectEl)
    {
      playlistSelectEl.addEventListener('change', async () =>
      {
        const nextId = playlistSelectEl.value;
        if (!nextId) return;
        selectedQueueItemId = null;
        activeQueueItem = null;
        await apiQueuePost('/api/queues/playlist', {
          action: 'select',
          playlistId: nextId
        });
      });
    }

    const btnNew = document.getElementById('btn-queue-new-playlist');
    if (btnNew)
    {
      btnNew.addEventListener('click', async () =>
      {
        const name = (typeof window.showPresenterPrompt === 'function')
          ? await window.showPresenterPrompt({
            title: 'Create New Queue Playlist',
            label: 'Playlist Name',
            placeholder: 'e.g. Sunday Morning Service',
            confirmText: 'Create'
          })
          : null;
        if (!name) return;
        selectedQueueItemId = null;
        activeQueueItem = null;
        const res = await apiQueuePost('/api/queues/playlist', { action: 'create', name });
        if (res && res.success && typeof window.showPresenterToast === 'function')
        {
          window.showPresenterToast(`Created playlist "${name}"`, 'success');
        }
      });
    }

    const btnRename = document.getElementById('btn-queue-rename-playlist');
    if (btnRename)
    {
      btnRename.addEventListener('click', async () =>
      {
        const active = getActivePlaylist();
        if (!active) return;
        const name = (typeof window.showPresenterPrompt === 'function')
          ? await window.showPresenterPrompt({
            title: 'Rename Playlist',
            label: 'New Playlist Name',
            defaultValue: active.name,
            confirmText: 'Rename'
          })
          : null;
        if (!name || name === active.name) return;
        const res = await apiQueuePost('/api/queues/playlist', {
          action: 'rename',
          playlistId: active.id,
          name
        });
        if (res && res.success && typeof window.showPresenterToast === 'function')
        {
          window.showPresenterToast(`Renamed playlist to "${name}"`, 'success');
        }
      });
    }

    const btnClear = document.getElementById('btn-queue-clear-playlist');
    if (btnClear)
    {
      btnClear.addEventListener('click', async () =>
      {
        const active = getActivePlaylist();
        if (!active || !active.items || active.items.length === 0) return;
        const ok = (typeof window.showPresenterConfirm === 'function')
          ? await window.showPresenterConfirm({
            title: 'Clear Playlist?',
            message: `Remove all ${active.items.length} item(s) from "${active.name}"?`,
            confirmText: 'Clear All',
            confirmVariant: 'danger'
          })
          : false;
        if (!ok) return;
        selectedQueueItemId = null;
        activeQueueItem = null;
        await apiQueuePost('/api/queues/playlist', {
          action: 'clear',
          playlistId: active.id
        });
      });
    }

    const btnDelete = document.getElementById('btn-queue-delete-playlist');
    if (btnDelete)
    {
      btnDelete.addEventListener('click', async () =>
      {
        const active = getActivePlaylist();
        if (!active || queuesData.playlists.length <= 1) return;
        const ok = (typeof window.showPresenterConfirm === 'function')
          ? await window.showPresenterConfirm({
            title: 'Delete Playlist?',
            message: `Delete playlist "${active.name}" and all its queued items?`,
            confirmText: 'Delete Playlist',
            confirmVariant: 'danger'
          })
          : false;
        if (!ok) return;
        selectedQueueItemId = null;
        activeQueueItem = null;
        await apiQueuePost('/api/queues/playlist', {
          action: 'delete',
          playlistId: active.id
        });
      });
    }
  }

  function onQueueTabOpened()
  {
    if (!queuesData.playlists || queuesData.playlists.length === 0)
    {
      fetchQueuesFromServer();
    }
    else
    {
      renderQueuePlaylistBar();
      renderQueueItemsList();
      if (window.liveState) syncQueueLiveState(window.liveState);
    }
  }

  function initQueue()
  {
    if (queueInitialized) return;
    queueInitialized = true;

    playlistSelectEl = document.getElementById('queue-playlist-select');
    itemsListEl = document.getElementById('queue-items-list');
    deckEl = document.getElementById('slide-deck-queue');
    deckTitleEl = document.getElementById('queue-active-item-title');

    bindQueueToolbarEvents();
    fetchQueuesFromServer();
  }

  window.initQueue = initQueue;
  window.onQueueTabOpened = onQueueTabOpened;
  window.onQueuesUpdate = onQueuesUpdate;
  window.addTargetToQueue = addTargetToQueue;
  window.syncQueueLiveState = syncQueueLiveState;
})();
