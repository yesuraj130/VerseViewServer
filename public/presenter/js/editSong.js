// ===========================================================================
// Presenter Console — Song Creation & Editing (Add / Edit / Delete Dialog)
// ===========================================================================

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

function openAddSongDialog()
{
  editSongIdHiddenInput.value = '';
  editSongDialogHeading.textContent = 'Add New Song';
  editSongTitleTextbox.value = '';
  editSongSecondaryTitleTextbox.value = '';
  editSongFontTextbox.value = '';
  editSongLyricsTextarea.value = '';
  updateEditSongSlideCount();
  buttonDeleteSongDialog.style.display = 'none';
  editSongDialog.style.display = 'flex';
  editSongTitleTextbox.focus();
}

async function openEditSongDialog(songId)
{
  try
  {
    let song = songSlidesTextCache.get(Number(songId));

    if (!song)
    {
      const res = await fetch(`/api/songs/${songId}`);
      if (!res.ok) throw new Error('Failed to fetch song details');
      song = await res.json();
      songSlidesTextCache.set(Number(songId), song);
    }

    const rawTitle2 = (song.title2 || '').trim();
    const cleanTitle2 = (rawTitle2 && rawTitle2.toLowerCase() !== 'null') ? rawTitle2 : '';

    editSongIdHiddenInput.value = song.id;
    editSongDialogHeading.textContent = 'Edit Song';
    editSongTitleTextbox.value = song.name || '';
    editSongSecondaryTitleTextbox.value = cleanTitle2;
    editSongFontTextbox.value = song.font || '';
    editSongLyricsTextarea.value = lyricsToTextareaValue(song.lyrics || '');
    updateEditSongSlideCount();

    buttonDeleteSongDialog.style.display = 'inline-flex';
    buttonDeleteSongDialog.onclick = async () =>
    {
      if (confirm(`Are you sure you want to delete song "${song.name}"? This action cannot be undone.`))
      {
        await deleteSong(song.id);
        closeEditSongDialog();
      }
    };

    editSongDialog.style.display = 'flex';
    editSongLyricsTextarea.focus();
  }
  catch (err)
  {
    console.error('Error loading song for edit:', err);
  }
}

function closeEditSongDialog()
{
  editSongDialog.style.display = 'none';
}

async function handleSaveSong()
{
  const title = editSongTitleTextbox.value.trim();
  const title2 = editSongSecondaryTitleTextbox.value.trim();
  const font = editSongFontTextbox.value.trim();
  const songId = editSongIdHiddenInput.value;
  const lyrics = textareaValueToLyrics(editSongLyricsTextarea.value);

  if (!title)
  {
    alert('Please enter a song title.');
    editSongTitleTextbox.focus();
    return;
  }

  if (!lyrics || countSlidesFromText(editSongLyricsTextarea.value) === 0)
  {
    alert('Please enter at least one valid slide of lyrics.');
    editSongLyricsTextarea.focus();
    return;
  }

  const payload = {
    name: title,
    title2,
    font,
    lyrics
  };

  try
  {
    let res;
    if (songId)
    {
      res = await fetch(`/api/songs/${songId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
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
      const err = await res.json();
      throw new Error(err.error || 'Failed to save');
    }

    const saved = await res.json();
    songSlidesTextCache.delete(Number(saved.id));

    closeEditSongDialog();

    await reloadSongsCache();
    loadSongsList(songSearchInput.value);
    selectSong(saved.id);
    await loadSongSlides();
  }
  catch (err)
  {
    console.error('Error saving song:', err);
    alert('Failed to save song: ' + err.message);
  }
}

async function deleteSong(songId)
{
  try
  {
    const res = await fetch(`/api/songs/${songId}`, { method: 'DELETE' });
    if (res.ok)
    {
      songSlidesTextCache.delete(Number(songId));

      if (Number(selectedSongId) === Number(songId))
      {
        selectedSongId = null;
        slideDeckSongs.innerHTML = '<div style="text-align: center; color: var(--text-muted); padding: 48px;">Select a song from the library on the left.</div>';
        activeSongTitle.textContent = 'Select a Song';
        buttonDeckEditSong.style.display = 'none';
      }

      await reloadSongsCache();
      loadSongsList(songSearchInput.value);
    }
  }
  catch (err)
  {
    console.error('Error deleting song:', err);
  }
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
    editSongLyricsTextarea.addEventListener('input', updateEditSongSlideCount);
    editSongLyricsTextarea.addEventListener('keyup', updateEditSongSlideCount);
  }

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
      }
    });
  }

  buttonCloseEditSongDialog.addEventListener('click', closeEditSongDialog);
  buttonCancelEditSongDialog.addEventListener('click', closeEditSongDialog);
  buttonSaveSong.addEventListener('click', handleSaveSong);
}
