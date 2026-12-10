export function cleanBibleVerseText(word, versionId = '')
{
  if (!word || typeof word !== 'string' || !word.includes('&'))
  {
    return word || '';
  }

  const targetId = String(versionId || '').replace(/\.db$/i, '').trim().toLowerCase();

  if (targetId === 'tamil')
  {
    return word
      .replace(/&quot;/gi, '')
      .replace(/&#0*39;|&apos;/gi, ';')
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&nbsp;/gi, ' ')
      .replace(/&amp;/gi, '&')
      .replace(/\s{2,}/g, ' ')
      .trim();
  }

  return word
    .replace(/&quot;/gi, '"')
    .replace(/&#0*39;|&apos;/gi, "'")
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&');
}
