// ===========================================================================
// Presenter Console — Song Creation & Editing (Add / Edit / Delete Dialog)
// ===========================================================================

let activeEditSongId = null;
let editSongBaseSnapshot = null;
let editSongInitialState = null;
let editSongConflictLatest = null;
let editSongWasDeletedRemotely = false;
let isSavingSong = false;

function splitNormalizedSlides(lyricsStr)
{
  if (!lyricsStr) return [];
  return String(lyricsStr)
    .split('<slide>')
    .map(s => s.trim())
    .filter(Boolean);
}

function getEditBannerEls()
{
  return {
    presenceBanner: document.getElementById('edit-song-presence-banner'),
    conflictPanel: document.getElementById('edit-song-conflict-panel'),
    conflictMsg: document.getElementById('edit-song-conflict-message'),
    previewWrap: document.getElementById('edit-song-conflict-preview-wrap'),
    previewTextarea: document.getElementById('edit-song-conflict-preview'),
    btnReloadLatest: document.getElementById('btn-conflict-reload-latest'),
    btnForceOverwrite: document.getElementById('btn-conflict-force-overwrite'),
    btnSaveAsNew: document.getElementById('btn-conflict-save-as-new')
  };
}

function resetEditConflictUI()
{
  editSongConflictLatest = null;
  editSongWasDeletedRemotely = false;
  const els = getEditBannerEls();
  if (els.presenceBanner)
  {
    els.presenceBanner.style.display = 'none';
    els.presenceBanner.textContent = '';
  }
  if (els.conflictPanel) els.conflictPanel.style.display = 'none';
  if (els.previewWrap) els.previewWrap.style.display = 'none';
  if (els.btnReloadLatest) els.btnReloadLatest.style.display = 'inline-flex';
  if (els.btnForceOverwrite) els.btnForceOverwrite.style.display = 'inline-flex';
  if (els.btnSaveAsNew) els.btnSaveAsNew.style.display = 'none';
}

function showEditPresenceNotice(message)
{
  const { presenceBanner } = getEditBannerEls();
  if (!presenceBanner) return;
  if (!message)
  {
    presenceBanner.style.display = 'none';
    presenceBanner.textContent = '';
    return;
  }
  presenceBanner.textContent = message;
  presenceBanner.style.display = 'block';
}

function showEditConflictPanel(latestSong, reasonText)
{
  editSongConflictLatest = latestSong || null;
  const els = getEditBannerEls();
  if (!els.conflictPanel) return;

  if (els.conflictMsg)
  {
    els.conflictMsg.textContent = reasonText || 'Another presenter saved changes to this song while you were editing.';
  }

  if (latestSong && els.previewWrap && els.previewTextarea)
  {
    const latestText = lyricsToTextareaValue(latestSong.lyrics || '');
    const header = `Title: ${latestSong.name || ''}${latestSong.title2 ? ` (${latestSong.title2})` : ''}${latestSong.font ? ` | Font: ${latestSong.font}` : ''}`;
    els.previewTextarea.value = `${header}\n\n${latestText}`;
    els.previewWrap.style.display = 'block';
  }
  else if (els.previewWrap)
  {
    els.previewWrap.style.display = 'none';
  }

  if (els.btnReloadLatest) els.btnReloadLatest.style.display = latestSong ? 'inline-flex' : 'none';
  if (els.btnForceOverwrite) els.btnForceOverwrite.style.display = latestSong ? 'inline-flex' : 'none';
  if (els.btnSaveAsNew) els.btnSaveAsNew.style.display = latestSong ? 'none' : 'inline-flex';

  els.conflictPanel.style.display = 'block';
}

function showEditDeletedPanel()
{
  editSongWasDeletedRemotely = true;
  editSongConflictLatest = null;
  const els = getEditBannerEls();
  if (!els.conflictPanel) return;

  if (els.conflictMsg)
  {
    els.conflictMsg.textContent = 'This song was deleted by another presenter. You can save your edits as a new song.';
  }
  if (els.previewWrap) els.previewWrap.style.display = 'none';
  if (els.btnReloadLatest) els.btnReloadLatest.style.display = 'none';
  if (els.btnForceOverwrite) els.btnForceOverwrite.style.display = 'none';
  if (els.btnSaveAsNew) els.btnSaveAsNew.style.display = 'inline-flex';
  els.conflictPanel.style.display = 'block';
}

function tryThreeWayMerge(base, latestSong, localPayload)
{
  if (!base || !latestSong || !localPayload)
  {
    return { ok: false, reason: 'Unable to compare changes automatically.' };
  }

  const serverTitle2 = (latestSong.title2 || '').trim();
  const serverCleanTitle2 = (serverTitle2 && serverTitle2.toLowerCase() !== 'null') ? serverTitle2 : '';
  const serverNorm = {
    name: (latestSong.name || '').trim(),
    title2: serverCleanTitle2,
    font: (latestSong.font || '').trim(),
    slides: splitNormalizedSlides(textareaValueToLyrics(lyricsToTextareaValue(latestSong.lyrics || '')))
  };

  const localNorm = {
    name: (localPayload.name || '').trim(),
    title2: (localPayload.title2 || '').trim(),
    font: (localPayload.font || '').trim(),
    slides: splitNormalizedSlides(localPayload.lyrics || '')
  };

  // 1. Merge metadata fields
  const mergedFields = {};
  for (const field of ['name', 'title2', 'font'])
  {
    const bVal = base[field] || '';
    const sVal = serverNorm[field] || '';
    const lVal = localNorm[field] || '';
    if (lVal === bVal) mergedFields[field] = sVal;
    else if (sVal === bVal) mergedFields[field] = lVal;
    else if (lVal === sVal) mergedFields[field] = lVal;
    else return { ok: false, reason: `Both presenters modified "${field}". Please review and choose how to save.` };
  }

  // 2. Merge slides (auto-merge disjoint slide edits and single-side trailing appends)
  const bSlides = base.slides || [];
  const sSlides = serverNorm.slides || [];
  const lSlides = localNorm.slides || [];
  const bLen = bSlides.length;

  if (sSlides.length < bLen || lSlides.length < bLen)
  {
    return { ok: false, reason: 'Slides were removed while you were editing. Please review before saving.' };
  }

  const serverAppended = sSlides.slice(bLen);
  const localAppended = lSlides.slice(bLen);
  if (serverAppended.length > 0 && localAppended.length > 0)
  {
    const sameAppend = serverAppended.length === localAppended.length &&
      serverAppended.every((s, idx) => s === localAppended[idx]);
    if (!sameAppend)
    {
      return { ok: false, reason: 'Both presenters added new slides at the end. Please review slide order before saving.' };
    }
  }

  const mergedSlides = [];
  for (let i = 0; i < bLen; i++)
  {
    const bSlide = bSlides[i];
    const sSlide = sSlides[i];
    const lSlide = lSlides[i];
    if (lSlide === bSlide) mergedSlides.push(sSlide);
    else if (sSlide === bSlide) mergedSlides.push(lSlide);
    else if (lSlide === sSlide) mergedSlides.push(lSlide);
    else
    {
      return { ok: false, reason: `Both presenters edited Slide ${i + 1} differently. Please review and merge manually.` };
    }
  }

  if (serverAppended.length > 0) mergedSlides.push(...serverAppended);
  else if (localAppended.length > 0) mergedSlides.push(...localAppended);

  if (mergedSlides.length === 0)
  {
    return { ok: false, reason: 'Merged result has no slides.' };
  }

  return {
    ok: true,
    payload: {
      name: mergedFields.name,
      title2: mergedFields.title2,
      font: mergedFields.font,
      lyrics: mergedSlides.join('<slide>') + '<slide>'
    }
  };
}

function populateEditSongFormFromServer(song)
{
  const rawTitle2 = (song.title2 || '').trim();
  const cleanTitle2 = (rawTitle2 && rawTitle2.toLowerCase() !== 'null') ? rawTitle2 : '';
  const textareaVal = lyricsToTextareaValue(song.lyrics || '');
  const normalizedBaseLyrics = textareaValueToLyrics(textareaVal);

  editSongIdHiddenInput.value = song.id;
  editSongDialogHeading.textContent = 'Edit Song';
  editSongTitleTextbox.value = song.name || '';
  editSongSecondaryTitleTextbox.value = cleanTitle2;
  editSongFontTextbox.value = song.font || '';
  editSongLyricsTextarea.value = textareaVal;
  updateEditSongSlideCount();

  editSongBaseSnapshot = {
    name: (song.name || '').trim(),
    title2: cleanTitle2,
    font: (song.font || '').trim(),
    lyrics: normalizedBaseLyrics,
    slides: splitNormalizedSlides(normalizedBaseLyrics),
    revision: song.revision || ''
  };
  editSongInitialState = {
    name: editSongBaseSnapshot.name,
    title2: editSongBaseSnapshot.title2,
    font: editSongBaseSnapshot.font,
    lyrics: editSongBaseSnapshot.lyrics
  };
}

function countSlidesFromText(rawText)
{
  if (!rawText || !rawText.trim()) return 0;
  const sections = rawText.split(/\r?\n(?:\s*\r?\n){2,}/);
  const valid = sections.filter(sec => {
    const lines = sec.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    return lines.length > 0;
  });
  return valid.length;
}

function updateEditSongSlideCount()
{
  const badge = document.getElementById('edit-song-slide-count-badge');
  if (!badge) return;
  const textarea = editSongLyricsTextarea || document.getElementById('edit-song-lyrics-textarea');
  const count = textarea ? countSlidesFromText(textarea.value) : 0;
  badge.textContent = count === 1 ? '1 slide' : `${count} slides`;
}

function lyricsToTextareaValue(lyricsStr)
{
  if (!lyricsStr) return '';
  const slides = lyricsStr.split('<slide>').filter(s => s.trim().length > 0);
  return slides.map(s => {
    let text = s.replace(/<br\s*\/?>/gi, '\n').trim();
    if (typeof window.SlideTable !== 'undefined' && window.SlideTable.formatHtmlTable) {
      text = window.SlideTable.formatHtmlTable(text);
    }
    return text;
  }).join('\n\n\n');
}

function textareaValueToLyrics(rawText)
{
  if (!rawText || !rawText.trim()) return '';
  // Slides are separated by 2 or more blank lines (two line spacer: \n\n\n+)
  const sections = rawText.split(/\r?\n(?:\s*\r?\n){2,}/);
  const slides = sections
    .map(sec => sec.trim())
    .filter(Boolean)
    .map(sec => {
      // Split into lines while preserving internal single line gaps
      const lines = sec.split(/\r?\n/).map(l => l.trim());
      while (lines.length > 0 && !lines[0]) lines.shift();
      while (lines.length > 0 && !lines[lines.length - 1]) lines.pop();
      let joined = lines.join('<BR>');
      // Clean up rogue <BR> directly adjacent to table tags
      if (typeof window.SlideTable !== 'undefined' && window.SlideTable.cleanTableWhitespaceAndBreaks) {
        joined = window.SlideTable.cleanTableWhitespaceAndBreaks(joined);
      } else {
        joined = joined.replace(/(<\/?(?:table|thead|tbody|tr|th|td)[^>]*>)\s*<BR>/gi, '$1');
        joined = joined.replace(/<BR>\s*(<\/?(?:table|thead|tbody|tr|th|td)[^>]*>)/gi, '$1');
      }
      return joined;
    })
    .filter(Boolean);

  if (slides.length === 0) return '';
  return slides.join('<slide>') + '<slide>';
}

function autoResizeEditSongTextarea()
{
  const textarea = editSongLyricsTextarea || document.getElementById('edit-song-lyrics-textarea');
  if (!textarea || !editSongDialog || editSongDialog.style.display !== 'flex') return;

  const scroller = editSongDialog.querySelector('.song-editor-dialog-content');
  const prevScrollTop = scroller ? scroller.scrollTop : 0;

  textarea.style.height = 'auto';
  const nextHeight = Math.max(textarea.scrollHeight + 4, 220);
  textarea.style.height = `${nextHeight}px`;

  if (scroller)
  {
    scroller.scrollTop = prevScrollTop;
  }
}

function resetEditSongDialogScroll()
{
  const scroller = editSongDialog ? editSongDialog.querySelector('.song-editor-dialog-content') : null;
  if (scroller)
  {
    scroller.scrollTop = 0;
  }
}

function getCurrentEditSongFormState()
{
  return {
    name: (editSongTitleTextbox ? editSongTitleTextbox.value : '').trim(),
    title2: (editSongSecondaryTitleTextbox ? editSongSecondaryTitleTextbox.value : '').trim(),
    font: (editSongFontTextbox ? editSongFontTextbox.value : '').trim(),
    lyrics: textareaValueToLyrics(editSongLyricsTextarea ? editSongLyricsTextarea.value : '')
  };
}

function hasUnsavedEditSongChanges()
{
  if (!editSongDialog || editSongDialog.style.display !== 'flex') return false;
  const initial = editSongInitialState || { name: '', title2: '', font: '', lyrics: '' };
  const current = getCurrentEditSongFormState();
  return (
    current.name !== initial.name ||
    current.title2 !== initial.title2 ||
    current.font !== initial.font ||
    current.lyrics !== initial.lyrics
  );
}

function openUnsavedConfirmDialog()
{
  const confirmEl = document.getElementById('edit-song-unsaved-dialog');
  if (!confirmEl) return;
  confirmEl.style.display = 'flex';
  if (window.DialogBackManager)
  {
    window.DialogBackManager.push('edit-song-unsaved-confirm', () => closeUnsavedConfirmDialog());
  }
}

function closeUnsavedConfirmDialog()
{
  const confirmEl = document.getElementById('edit-song-unsaved-dialog');
  if (confirmEl)
  {
    confirmEl.style.display = 'none';
  }
  if (window.DialogBackManager)
  {
    window.DialogBackManager.pop('edit-song-unsaved-confirm');
  }
}

function requestCloseEditSongDialog(keepOpenFromBack)
{
  if (isSavingSong)
  {
    if (typeof keepOpenFromBack === 'function') keepOpenFromBack();
    return;
  }

  if (hasUnsavedEditSongChanges())
  {
    if (typeof keepOpenFromBack === 'function') keepOpenFromBack();
    openUnsavedConfirmDialog();
    return;
  }

  closeEditSongDialog();
}

function openAddSongDialog()
{
  resetEditConflictUI();
  activeEditSongId = null;
  editSongBaseSnapshot = null;
  editSongInitialState = { name: '', title2: '', font: '', lyrics: '' };
  editSongIdHiddenInput.value = '';
  editSongDialogHeading.textContent = 'Add New Song';
  editSongTitleTextbox.value = '';
  editSongSecondaryTitleTextbox.value = '';
  editSongFontTextbox.value = '';
  editSongLyricsTextarea.value = '';
  updateEditSongSlideCount();
  buttonDeleteSongDialog.style.display = 'none';
  editSongDialog.style.display = 'flex';
  autoResizeEditSongTextarea();
  resetEditSongDialogScroll();
  if (window.DialogBackManager)
  {
    window.DialogBackManager.push('edit-song', (keepOpen) => requestCloseEditSongDialog(keepOpen));
  }
  editSongTitleTextbox.focus();
}

async function openEditSongDialog(songId)
{
  if (typeof window.isServerConnected === 'function' && !window.isServerConnected())
  {
    if (typeof window.showOfflineToast === 'function')
    {
      window.showOfflineToast('Offline — reconnect to edit songs');
    }
    return;
  }

  try
  {
    // Always fetch fresh from server so editor never starts from stale cache
    const res = await fetch(`/api/songs/${songId}`, { cache: 'no-store' });
    if (res.status === 404)
    {
      if (typeof window.showPresenterToast === 'function')
      {
        window.showPresenterToast('Song was deleted', 'warn', 2200);
      }
      return;
    }
    if (!res.ok) throw new Error('Failed to fetch song details');
    const song = await res.json();
    songSlidesTextCache.set(Number(songId), song);

    resetEditConflictUI();
    populateEditSongFormFromServer(song);
    activeEditSongId = Number(song.id);

    buttonDeleteSongDialog.style.display = 'inline-flex';
    buttonDeleteSongDialog.onclick = async () =>
    {
      if (typeof window.isServerConnected === 'function' && !window.isServerConnected())
      {
        if (typeof window.showOfflineToast === 'function')
        {
          window.showOfflineToast('Offline — cannot delete song');
        }
        return;
      }
      const confirmed = (typeof window.showPresenterConfirm === 'function')
        ? await window.showPresenterConfirm({
          title: 'Delete Song?',
          message: `Are you sure you want to delete song "${song.name}"? This action cannot be undone.`,
          confirmText: 'Delete Song',
          confirmVariant: 'danger'
        })
        : false;
      if (confirmed)
      {
        const deleted = await deleteSong(song.id);
        if (deleted) closeEditSongDialog();
      }
    };

    editSongDialog.style.display = 'flex';
    autoResizeEditSongTextarea();
    resetEditSongDialogScroll();
    if (window.DialogBackManager)
    {
      window.DialogBackManager.push('edit-song', (keepOpen) => requestCloseEditSongDialog(keepOpen));
    }
    editSongLyricsTextarea.focus();

    if (socket && socket.connected)
    {
      socket.emit('song:edit:start', { songId: activeEditSongId });
    }
  }
  catch (err)
  {
    console.error('Error loading song for edit:', err);
    if (typeof window.showOfflineToast === 'function')
    {
      window.showOfflineToast('Could not load song — check connection');
    }
  }
}

function closeEditSongDialog()
{
  closeUnsavedConfirmDialog();
  if (activeEditSongId && socket && socket.connected)
  {
    socket.emit('song:edit:end', { songId: activeEditSongId });
  }
  activeEditSongId = null;
  editSongBaseSnapshot = null;
  editSongInitialState = null;
  resetEditConflictUI();
  editSongDialog.style.display = 'none';
  if (window.DialogBackManager)
  {
    window.DialogBackManager.pop('edit-song');
  }
}

function resyncActiveSongEditPresence()
{
  if (activeEditSongId && editSongDialog && editSongDialog.style.display === 'flex' && socket && socket.connected)
  {
    socket.emit('song:edit:start', { songId: activeEditSongId });
  }
}

function handleSongEditorsUpdate(data)
{
  if (!data || !activeEditSongId || Number(data.songId) !== Number(activeEditSongId)) return;
  const selfId = socket ? socket.id : null;
  const otherEditors = (Array.isArray(data.editorIds) ? data.editorIds : []).filter(id => id !== selfId);
  if (otherEditors.length > 0)
  {
    showEditPresenceNotice(
      otherEditors.length === 1
        ? 'Another presenter is currently editing this song.'
        : `${otherEditors.length} other presenters are currently editing this song.`
    );
  }
  else if (!editSongWasDeletedRemotely)
  {
    showEditPresenceNotice('');
  }
}

function handleSongChangedInEditor(change)
{
  if (!activeEditSongId || !editSongDialog || editSongDialog.style.display !== 'flex' || isSavingSong) return;
  const changedId = (change && change.songId) ? Number(change.songId) : null;
  const changedIds = (change && Array.isArray(change.songIds)) ? change.songIds.map(Number) : null;
  const isAffected = (changedId && changedId === Number(activeEditSongId)) ||
    (changedIds && changedIds.includes(Number(activeEditSongId)));
  if (!isAffected) return;

  if (change.action === 'delete')
  {
    showEditDeletedPanel();
  }
  else
  {
    showEditPresenceNotice('Another presenter just saved updates to this song. Non-overlapping slide edits will auto-merge when you save.');
  }
}

async function handleSaveSong(saveMode = 'normal')
{
  if (typeof window.isServerConnected === 'function' && !window.isServerConnected())
  {
    if (typeof window.showOfflineToast === 'function')
    {
      window.showOfflineToast('Offline — song not saved (your edits are kept open)');
    }
    return;
  }

  const title = editSongTitleTextbox.value.trim();
  const title2 = editSongSecondaryTitleTextbox.value.trim();
  const font = editSongFontTextbox.value.trim();
  const songId = saveMode === 'saveAsNew' ? '' : editSongIdHiddenInput.value;
  const lyrics = textareaValueToLyrics(editSongLyricsTextarea.value);

  if (!title)
  {
    if (typeof window.showPresenterToast === 'function')
    {
      window.showPresenterToast('Please enter a song title.', 'warn');
    }
    editSongTitleTextbox.focus();
    return;
  }

  if (!lyrics || countSlidesFromText(editSongLyricsTextarea.value) === 0)
  {
    if (typeof window.showPresenterToast === 'function')
    {
      window.showPresenterToast('Please enter at least one valid slide of lyrics.', 'warn');
    }
    editSongLyricsTextarea.focus();
    return;
  }

  const payload = {
    name: title,
    title2,
    font,
    lyrics
  };

  if (songId)
  {
    if (saveMode === 'forceOverwrite' && editSongConflictLatest && editSongConflictLatest.revision)
    {
      payload.baseRevision = editSongConflictLatest.revision;
    }
    else if (editSongBaseSnapshot && editSongBaseSnapshot.revision)
    {
      payload.baseRevision = editSongBaseSnapshot.revision;
    }
  }

  isSavingSong = true;
  try
  {
    let res;
    let wasAutoMerged = false;

    if (songId)
    {
      res = await fetch(`/api/songs/${songId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      // Song was deleted while open in editor
      if (res.status === 404)
      {
        showEditDeletedPanel();
        return;
      }

      // Concurrent edit detected: try automatic 3-way slide merge first
      if (res.status === 409)
      {
        const conflictData = await res.json();
        const latestSong = conflictData && conflictData.latestSong;

        if (saveMode === 'normal' && latestSong && editSongBaseSnapshot)
        {
          const mergeResult = tryThreeWayMerge(editSongBaseSnapshot, latestSong, payload);
          if (mergeResult.ok)
          {
            const mergedRes = await fetch(`/api/songs/${songId}`, {
              method: 'PUT',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                ...mergeResult.payload,
                baseRevision: latestSong.revision
              })
            });

            if (mergedRes.ok)
            {
              res = mergedRes;
              wasAutoMerged = true;
            }
            else if (mergedRes.status === 409)
            {
              const retryData = await mergedRes.json();
              showEditConflictPanel(retryData.latestSong, 'Song was updated again while merging. Please review below.');
              return;
            }
            else
            {
              res = mergedRes;
            }
          }
          else
          {
            showEditConflictPanel(latestSong, mergeResult.reason);
            return;
          }
        }
        else
        {
          showEditConflictPanel(latestSong, 'Another presenter saved changes to this song. Please review below.');
          return;
        }
      }
    }
    else
    {
      res = await fetch('/api/songs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
    }

    if (!res.ok)
    {
      const err = await res.json().catch(() => ({}));
      throw new Error(err.error || 'Failed to save');
    }

    const saved = await res.json();
    songSlidesTextCache.delete(Number(saved.id));

    closeEditSongDialog();

    await reloadSongsCache();
    loadSongsList(songSearchInput.value);
    selectSong(saved.id);
    await loadSongSlides();

    if (wasAutoMerged && typeof window.showPresenterToast === 'function')
    {
      window.showPresenterToast('Merged your edits with another presenter\'s changes', 'success', 3200);
    }
  }
  catch (err)
  {
    console.error('Error saving song:', err);
    if (typeof window.showOfflineToast === 'function' && err.message && /fetch|network/i.test(err.message))
    {
      window.showOfflineToast('Connection lost — song not saved (your edits are kept open)');
    }
    else if (typeof window.showPresenterToast === 'function')
    {
      window.showPresenterToast('Failed to save song: ' + err.message, 'error', 3600);
    }
  }
  finally
  {
    isSavingSong = false;
  }
}

async function deleteSong(songId)
{
  if (typeof window.isServerConnected === 'function' && !window.isServerConnected())
  {
    if (typeof window.showOfflineToast === 'function')
    {
      window.showOfflineToast('Offline — cannot delete song');
    }
    return false;
  }

  try
  {
    const res = await fetch(`/api/songs/${songId}`, { method: 'DELETE' });
    if (res.ok)
    {
      songSlidesTextCache.delete(Number(songId));

      if (Number(selectedSongId) === Number(songId))
      {
        selectedSongId = 0;
        setStorageItem('selectedSongId', null);
        slideDeckSongs.innerHTML = '<div style="grid-column: 1/-1; text-align: center; color: var(--text-muted); padding: 48px;">Select a song from the library on the left.</div>';
        activeSongTitle.textContent = 'Select a Song';
        buttonDeckEditSong.style.display = 'none';
      }

      await reloadSongsCache();
      loadSongsList(songSearchInput.value);
      return true;
    }
  }
  catch (err)
  {
    console.error('Error deleting song:', err);
  }
  return false;
}

function insertTableTemplate()
{
  const textarea = editSongLyricsTextarea || document.getElementById('edit-song-lyrics-textarea');
  if (!textarea) return;

  const templateStr = [
    '<table>',
    '  <tr>',
    '    <th style="width: 30%;">Col 1</th>',
    '    <th style="width: 35%;">Col 2</th>',
    '    <th style="width: 35%;">Col 3</th>',
    '  </tr>',
    '  <tr>',
    '    <td>Cell 1</td>',
    '    <td>Cell 2</td>',
    '    <td>Cell 3</td>',
    '  </tr>',
    '</table>'
  ].join('\n');

  const start = textarea.selectionStart || 0;
  const end = textarea.selectionEnd || 0;
  const val = textarea.value || '';

  const prefix = (start > 0 && !val.substring(0, start).endsWith('\n')) ? '\n\n' : '';
  const suffix = (end < val.length && !val.substring(end).startsWith('\n')) ? '\n\n' : '';

  textarea.value = val.substring(0, start) + prefix + templateStr + suffix + val.substring(end);
  const newPos = start + prefix.length + templateStr.length;
  textarea.focus();
  textarea.setSelectionRange(newPos, newPos);
  updateEditSongSlideCount();
  autoResizeEditSongTextarea();
}

let isSongEditorEventsInitialized = false;

function initSongEditorEvents()
{
  if (isSongEditorEventsInitialized) return;
  isSongEditorEventsInitialized = true;

  buttonOpenAddSong.addEventListener('click', openAddSongDialog);

  buttonDeckEditSong.addEventListener('click', () =>
  {
    if (selectedSongId)
    {
      openEditSongDialog(selectedSongId);
    }
  });

  if (editSongLyricsTextarea)
  {
    editSongLyricsTextarea.addEventListener('input', () =>
    {
      updateEditSongSlideCount();
      autoResizeEditSongTextarea();
    });
    editSongLyricsTextarea.addEventListener('keyup', updateEditSongSlideCount);
  }

  window.addEventListener('resize', () =>
  {
    if (editSongDialog && editSongDialog.style.display === 'flex')
    {
      autoResizeEditSongTextarea();
    }
  });

  // 3-Column Table insertion with width 30% / 35% / 35%
  const btn3Col = document.getElementById('btn-insert-table-3col');
  if (btn3Col)
  {
    btn3Col.addEventListener('click', () => insertTableTemplate());
  }

  const btnFormatTable = document.getElementById('btn-format-table');
  if (btnFormatTable)
  {
    btnFormatTable.addEventListener('click', () =>
    {
      const textarea = editSongLyricsTextarea || document.getElementById('edit-song-lyrics-textarea');
      if (!textarea || !textarea.value) return;
      if (typeof window.SlideTable !== 'undefined' && window.SlideTable.formatHtmlTable)
      {
        textarea.value = window.SlideTable.formatHtmlTable(textarea.value);
        updateEditSongSlideCount();
        autoResizeEditSongTextarea();
      }
    });
  }

  buttonCloseEditSongDialog.addEventListener('click', () => requestCloseEditSongDialog());
  buttonCancelEditSongDialog.addEventListener('click', () => requestCloseEditSongDialog());
  buttonSaveSong.addEventListener('click', () => handleSaveSong('normal'));

  const unsavedDialog = document.getElementById('edit-song-unsaved-dialog');
  const btnUnsavedDiscard = document.getElementById('btn-unsaved-discard');
  const btnUnsavedKeep = document.getElementById('btn-unsaved-keep');
  const btnUnsavedSave = document.getElementById('btn-unsaved-save');

  if (btnUnsavedDiscard)
  {
    btnUnsavedDiscard.addEventListener('click', () =>
    {
      closeUnsavedConfirmDialog();
      closeEditSongDialog();
    });
  }
  if (btnUnsavedKeep)
  {
    btnUnsavedKeep.addEventListener('click', () =>
    {
      closeUnsavedConfirmDialog();
    });
  }
  if (btnUnsavedSave)
  {
    btnUnsavedSave.addEventListener('click', () =>
    {
      closeUnsavedConfirmDialog();
      handleSaveSong('normal');
    });
  }
  if (unsavedDialog)
  {
    unsavedDialog.addEventListener('click', (e) =>
    {
      if (e.target === unsavedDialog)
      {
        closeUnsavedConfirmDialog();
      }
    });
  }

  document.addEventListener('keydown', (e) =>
  {
    if (e.key !== 'Escape') return;
    if (unsavedDialog && unsavedDialog.style.display === 'flex')
    {
      e.preventDefault();
      closeUnsavedConfirmDialog();
    }
    else if (editSongDialog && editSongDialog.style.display === 'flex')
    {
      e.preventDefault();
      requestCloseEditSongDialog();
    }
  });

  const conflictEls = getEditBannerEls();
  if (conflictEls.btnReloadLatest)
  {
    conflictEls.btnReloadLatest.addEventListener('click', () =>
    {
      if (!editSongConflictLatest) return;
      const latest = editSongConflictLatest;
      resetEditConflictUI();
      populateEditSongFormFromServer(latest);
      autoResizeEditSongTextarea();
      if (typeof window.showPresenterToast === 'function')
      {
        window.showPresenterToast('Loaded latest song version', 'info', 2000);
      }
    });
  }
  if (conflictEls.btnForceOverwrite)
  {
    conflictEls.btnForceOverwrite.addEventListener('click', () => handleSaveSong('forceOverwrite'));
  }
  if (conflictEls.btnSaveAsNew)
  {
    conflictEls.btnSaveAsNew.addEventListener('click', () => handleSaveSong('saveAsNew'));
  }
}

window.resyncActiveSongEditPresence = resyncActiveSongEditPresence;
window.handleSongEditorsUpdate = handleSongEditorsUpdate;
window.handleSongChangedInEditor = handleSongChangedInEditor;
