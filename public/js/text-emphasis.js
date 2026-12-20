// ===========================================================================
// Verse View Server — Shared Text Emphasis Engine (Highlight + Partial Mode)
// Deterministic word-index tokenizer & renderer shared by Presenter, Display,
// OBS Browser Sources (Modes 1, 2, 3), and Hub Live Preview.
// ===========================================================================

(function (root, factory)
{
  const exported = factory();
  if (typeof module === 'object' && module && module.exports)
  {
    module.exports = exported;
  }
  if (typeof root !== 'undefined' && root)
  {
    root.TextEmphasis = exported;
  }
  if (typeof window !== 'undefined' && window)
  {
    window.TextEmphasis = exported;
  }
}(typeof self !== 'undefined' ? self : (typeof window !== 'undefined' ? window : this), function ()
{
  'use strict';

  const ALLOWED_COLORS = [
    'blue', 'crimson', 'emerald', 'violet', 'amber',
    'teal', 'indigo', 'magenta', 'orange', 'gold',
    'slate', 'white', 'black'
  ];
  const DEFAULT_COLOR = 'blue';

  const ALLOWED_FG_COLORS = [
    'yellow', 'gold', 'cyan', 'sky', 'lime', 'mint',
    'orange', 'coral', 'rose', 'lavender', 'silver', 'black'
  ];

  const COLOR_PALETTE = [
    { id: 'blue', label: 'Royal Blue', bg: 'rgba(29, 78, 216, 0.92)', swatch: '#1d4ed8' },
    { id: 'crimson', label: 'Crimson', bg: 'rgba(190, 18, 60, 0.92)', swatch: '#be123c' },
    { id: 'emerald', label: 'Emerald', bg: 'rgba(4, 120, 87, 0.92)', swatch: '#047857' },
    { id: 'violet', label: 'Violet', bg: 'rgba(109, 40, 217, 0.92)', swatch: '#6d28d9' },
    { id: 'amber', label: 'Burnt Amber', bg: 'rgba(180, 83, 9, 0.94)', swatch: '#b45309' },
    { id: 'teal', label: 'Teal', bg: 'rgba(15, 118, 110, 0.92)', swatch: '#0f766e' },
    { id: 'indigo', label: 'Indigo', bg: 'rgba(67, 56, 202, 0.92)', swatch: '#4338ca' },
    { id: 'magenta', label: 'Magenta', bg: 'rgba(162, 28, 175, 0.92)', swatch: '#a21caf' },
    { id: 'orange', label: 'Orange', bg: 'rgba(234, 88, 12, 0.94)', swatch: '#ea580c' },
    { id: 'gold', label: 'Gold', bg: 'rgba(202, 138, 4, 0.95)', swatch: '#ca8a04' },
    { id: 'slate', label: 'Dark Slate', bg: 'rgba(51, 65, 85, 0.94)', swatch: '#334155' },
    { id: 'white', label: 'White', bg: 'rgba(255, 255, 255, 0.95)', swatch: '#ffffff' },
    { id: 'black', label: 'Black', bg: 'rgba(0, 0, 0, 0.92)', swatch: '#000000' }
  ];

  const FG_COLOR_PALETTE = [
    { id: 'yellow', label: 'Yellow', color: '#fef08a' },
    { id: 'gold', label: 'Gold', color: '#fbbf24' },
    { id: 'cyan', label: 'Cyan', color: '#22d3ee' },
    { id: 'sky', label: 'Sky Blue', color: '#7dd3fc' },
    { id: 'lime', label: 'Lime', color: '#a3e635' },
    { id: 'mint', label: 'Mint', color: '#6ee7b7' },
    { id: 'orange', label: 'Orange', color: '#fb923c' },
    { id: 'coral', label: 'Coral', color: '#fb7185' },
    { id: 'rose', label: 'Rose', color: '#f472b6' },
    { id: 'lavender', label: 'Lavender', color: '#c4b5fd' },
    { id: 'silver', label: 'Silver', color: '#cbd5e1' },
    { id: 'black', label: 'Black', color: '#0f172a' }
  ];

  function escapeHtml(str)
  {
    if (!str) return '';
    return String(str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#039;');
  }

  function sanitizeBgColor(color)
  {
    if (typeof color === 'string' && ALLOWED_COLORS.includes(color))
    {
      return color;
    }
    return null;
  }

  function sanitizeFgColor(fg)
  {
    if (typeof fg === 'string' && ALLOWED_FG_COLORS.includes(fg))
    {
      return fg;
    }
    return null;
  }

  function sanitizeColor(color)
  {
    if (typeof color === 'string' && ALLOWED_COLORS.includes(color))
    {
      return color;
    }
    return DEFAULT_COLOR;
  }

  /**
   * Normalizes a highlight style (legacy color string or style object).
   * Returns null if no visual option is enabled.
   */
  function normalizeStyle(raw)
  {
    if (!raw) return null;
    if (typeof raw === 'string')
    {
      const c = sanitizeBgColor(raw);
      return c ? { color: c, fg: null, bold: false, italic: false, underline: false } : null;
    }
    if (typeof raw !== 'object') return null;

    const color = sanitizeBgColor(raw.color);
    const fg = sanitizeFgColor(raw.fg);
    const bold = Boolean(raw.bold);
    const italic = Boolean(raw.italic);
    const underline = Boolean(raw.underline);

    if (!color && !fg && !bold && !italic && !underline)
    {
      return null;
    }
    return { color, fg, bold, italic, underline };
  }

  function getStyleKey(style)
  {
    const s = normalizeStyle(style);
    if (!s) return '';
    return `c:${s.color || ''}|f:${s.fg || ''}|b:${s.bold ? 1 : 0}|i:${s.italic ? 1 : 0}|u:${s.underline ? 1 : 0}`;
  }

  function stylesEqual(a, b)
  {
    return getStyleKey(a) === getStyleKey(b);
  }

  function buildRangeObject(start, end, style)
  {
    const obj = { start, end };
    if (style.color) obj.color = style.color;
    if (style.fg) obj.fg = style.fg;
    if (style.bold) obj.bold = true;
    if (style.italic) obj.italic = true;
    if (style.underline) obj.underline = true;
    return obj;
  }

  function getStyleClasses(style, baseClass = 'vv-hl')
  {
    const s = normalizeStyle(style);
    if (!s) return [];
    const classes = [baseClass];
    if (s.color)
    {
      classes.push(`vv-hl-${s.color}`);
    }
    else if (baseClass === 'vv-hl')
    {
      classes.push('vv-hl-nobg');
    }
    if (s.fg) classes.push(`vv-fg-${s.fg}`);
    if (s.bold) classes.push('vv-hl-bold');
    if (s.italic) classes.push('vv-hl-italic');
    if (s.underline) classes.push('vv-hl-underline');
    return classes;
  }

  /**
   * Computes a canonical slide key for multi-user slide-guarding.
   */
  function getSlideKey(state)
  {
    if (!state || typeof state !== 'object') return null;
    if (state.type === 'song' && state.songId)
    {
      return `song:${Number(state.songId)}:${Math.max(1, Number(state.slideIndex) || 1)}`;
    }
    if (state.type === 'bible')
    {
      const v = state.verseInfo || state;
      if (v && v.bookNum && v.chNum && v.verseNum)
      {
        const ver = String(v.versionId || v.version || 'tamil').replace(/\.db$/i, '').trim().toLowerCase();
        return `bible:${ver}:${Number(v.bookNum)}:${Number(v.chNum)}:${Number(v.verseNum)}`;
      }
    }
    return null;
  }

  /**
   * Deterministically tokenizes an array of lines into sequential word tokens
   * while preserving exact whitespace and Tamil Unicode combining sequences.
   */
  function tokenizeLines(lines)
  {
    const safeLines = Array.isArray(lines) ? lines : [];
    const parsedLines = [];
    let wordCounter = 0;

    for (let i = 0; i < safeLines.length; i++)
    {
      const raw = safeLines[i] === null || safeLines[i] === undefined ? '' : String(safeLines[i]);
      const trimmed = raw.trim();
      if (!trimmed)
      {
        parsedLines.push({ isGap: true, tokens: [], firstWord: -1, lastWord: -1 });
        continue;
      }

      const parts = raw.match(/\S+|\s+/g) || [];
      const tokens = [];
      let firstWord = -1;
      let lastWord = -1;

      for (let j = 0; j < parts.length; j++)
      {
        const part = parts[j];
        if (/\S/.test(part))
        {
          const idx = wordCounter++;
          if (firstWord === -1) firstWord = idx;
          lastWord = idx;
          tokens.push({ text: part, wordIndex: idx });
        }
        else
        {
          tokens.push({ text: part, wordIndex: -1 });
        }
      }

      parsedLines.push({
        isGap: tokens.length === 0,
        tokens,
        firstWord,
        lastWord
      });
    }

    return {
      lines: parsedLines,
      totalWords: wordCounter
    };
  }

  /**
   * Compacts a wordIndex -> style map into minimal contiguous ranges.
   */
  function compressWordColorMap(wordMap, totalWords)
  {
    const ranges = [];
    if (!wordMap) return ranges;

    let currentStart = -1;
    let currentStyle = null;
    let currentKey = '';

    for (let i = 0; i < totalWords; i++)
    {
      const rawStyle = (wordMap instanceof Map) ? wordMap.get(i) : wordMap[i];
      const safeStyle = normalizeStyle(rawStyle);
      if (safeStyle)
      {
        const key = getStyleKey(safeStyle);
        if (currentStart === -1)
        {
          currentStart = i;
          currentStyle = safeStyle;
          currentKey = key;
        }
        else if (key !== currentKey)
        {
          ranges.push(buildRangeObject(currentStart, i - 1, currentStyle));
          currentStart = i;
          currentStyle = safeStyle;
          currentKey = key;
        }
      }
      else if (currentStart !== -1)
      {
        ranges.push(buildRangeObject(currentStart, i - 1, currentStyle));
        currentStart = -1;
        currentStyle = null;
        currentKey = '';
      }
    }

    if (currentStart !== -1)
    {
      ranges.push(buildRangeObject(currentStart, totalWords - 1, currentStyle));
    }

    return ranges;
  }

  /**
   * Normalizes and clamps emphasis against totalWords. Returns null if empty.
   */
  function normalizeEmphasis(emphasis, totalWords)
  {
    if (!emphasis || typeof emphasis !== 'object') return null;
    const hasCount = typeof totalWords === 'number' && totalWords > 0;
    const maxIdx = hasCount ? totalWords - 1 : 100000;

    let partial = null;
    if (emphasis.partial && typeof emphasis.partial === 'object')
    {
      let s = parseInt(emphasis.partial.start, 10);
      let e = parseInt(emphasis.partial.end, 10);
      if (Number.isFinite(s) && Number.isFinite(e))
      {
        if (s > e) { const tmp = s; s = e; e = tmp; }
        s = Math.max(0, Math.min(maxIdx, s));
        e = Math.max(0, Math.min(maxIdx, e));
        if (!hasCount || s > 0 || e < maxIdx)
        {
          partial = { start: s, end: e };
        }
      }
    }

    const highlights = [];
    if (Array.isArray(emphasis.highlights))
    {
      const wordMap = new Map();
      const limit = Math.min(emphasis.highlights.length, 200);
      for (let i = 0; i < limit; i++)
      {
        const h = emphasis.highlights[i];
        if (!h || typeof h !== 'object') continue;
        let s = parseInt(h.start, 10);
        let e = parseInt(h.end, 10);
        if (!Number.isFinite(s) || !Number.isFinite(e)) continue;
        if (s > e) { const tmp = s; s = e; e = tmp; }
        s = Math.max(0, Math.min(maxIdx, s));
        e = Math.max(0, Math.min(maxIdx, e));
        const style = normalizeStyle(h);
        if (!style) continue;
        if (hasCount)
        {
          for (let w = s; w <= e; w++)
          {
            wordMap.set(w, style);
          }
        }
        else
        {
          highlights.push(buildRangeObject(s, e, style));
        }
      }

      if (hasCount)
      {
        const compressed = compressWordColorMap(wordMap, totalWords);
        for (let i = 0; i < compressed.length; i++)
        {
          highlights.push(compressed[i]);
        }
      }
    }

    if (!partial && highlights.length === 0)
    {
      return null;
    }

    return {
      partial,
      highlights
    };
  }

  function hasEmphasis(emphasis)
  {
    if (!emphasis || typeof emphasis !== 'object') return false;
    const hasPartial = Boolean(
      emphasis.partial &&
      typeof emphasis.partial === 'object' &&
      Number.isFinite(Number(emphasis.partial.start)) &&
      Number.isFinite(Number(emphasis.partial.end))
    );
    const hasHighlights = Array.isArray(emphasis.highlights) && emphasis.highlights.length > 0;
    return hasPartial || hasHighlights;
  }

  function buildWordColorMap(emphasis, totalWords)
  {
    const map = new Map();
    const norm = normalizeEmphasis(emphasis, totalWords);
    if (!norm || !norm.highlights) return map;
    for (let i = 0; i < norm.highlights.length; i++)
    {
      const r = norm.highlights[i];
      const style = normalizeStyle(r);
      if (!style) continue;
      for (let w = r.start; w <= r.end; w++)
      {
        map.set(w, style);
      }
    }
    return map;
  }

  /**
   * Builds per-line HTML and plain-text output with merged highlight spans
   * and automatic leading/trailing "..." ellipses for partial ranges.
   */
  function buildEmphasizedOutput(lines, emphasis)
  {
    const tokenized = tokenizeLines(lines);
    const totalWords = tokenized.totalWords;
    if (totalWords === 0)
    {
      return {
        htmlLines: [],
        plainLines: [],
        hasPartial: false,
        hasHighlights: false
      };
    }

    const norm = normalizeEmphasis(emphasis, totalWords);
    const visStart = (norm && norm.partial) ? norm.partial.start : 0;
    const visEnd = (norm && norm.partial) ? norm.partial.end : (totalWords - 1);
    const hasPrefixEllipsis = Boolean(norm && norm.partial && visStart > 0);
    const hasSuffixEllipsis = Boolean(norm && norm.partial && visEnd < totalWords - 1);
    const colorMap = buildWordColorMap(norm, totalWords);

    const visibleLineRecords = [];

    for (let li = 0; li < tokenized.lines.length; li++)
    {
      const lineObj = tokenized.lines[li];
      if (lineObj.isGap)
      {
        // Keep internal blank gap lines only if not in partial mode (or trim edges later)
        visibleLineRecords.push({ isGap: true, html: '', plain: '' });
        continue;
      }

      // Skip lines completely outside visible word range
      if (lineObj.lastWord < visStart || lineObj.firstWord > visEnd)
      {
        continue;
      }

      // Collect tokens within [visStart, visEnd], including spaces strictly between included words
      const filteredTokens = [];
      let seenWordInLine = false;

      for (let ti = 0; ti < lineObj.tokens.length; ti++)
      {
        const tok = lineObj.tokens[ti];
        if (tok.wordIndex >= 0)
        {
          if (tok.wordIndex >= visStart && tok.wordIndex <= visEnd)
          {
            seenWordInLine = true;
            const style = colorMap.get(tok.wordIndex) || null;
            filteredTokens.push({
              text: tok.text,
              wordIndex: tok.wordIndex,
              style,
              styleKey: style ? getStyleKey(style) : ''
            });
          }
        }
        else if (seenWordInLine)
        {
          // Include whitespace only if there is another visible word later on this line
          let hasLaterVisibleWord = false;
          for (let k = ti + 1; k < lineObj.tokens.length; k++)
          {
            const nextTok = lineObj.tokens[k];
            if (nextTok.wordIndex >= 0)
            {
              hasLaterVisibleWord = (nextTok.wordIndex >= visStart && nextTok.wordIndex <= visEnd);
              break;
            }
          }
          if (hasLaterVisibleWord)
          {
            filteredTokens.push({
              text: tok.text,
              wordIndex: -1,
              style: null,
              styleKey: ''
            });
          }
        }
      }

      if (filteredTokens.length === 0) continue;

      // Render line HTML, merging adjacent words of the same highlight style (and spaces between them)
      let htmlParts = [];
      let plainParts = [];
      let openStyleKey = '';

      for (let i = 0; i < filteredTokens.length; i++)
      {
        const tok = filteredTokens[i];
        plainParts.push(tok.text);

        let effectiveStyle = tok.style;
        let effectiveStyleKey = tok.styleKey;
        if (tok.wordIndex === -1 && openStyleKey)
        {
          // Keep highlight continuous across whitespace if the very next word has the exact same style
          const nextTok = filteredTokens[i + 1];
          if (nextTok && nextTok.styleKey === openStyleKey)
          {
            effectiveStyle = nextTok.style;
            effectiveStyleKey = openStyleKey;
          }
        }

        if (effectiveStyleKey !== openStyleKey)
        {
          if (openStyleKey)
          {
            htmlParts.push('</mark>');
          }
          if (effectiveStyleKey && effectiveStyle)
          {
            const cls = getStyleClasses(effectiveStyle, 'vv-hl').join(' ');
            htmlParts.push(`<mark class="${cls}">`);
          }
          openStyleKey = effectiveStyleKey;
        }

        htmlParts.push(escapeHtml(tok.text));
      }

      if (openStyleKey)
      {
        htmlParts.push('</mark>');
      }

      visibleLineRecords.push({
        isGap: false,
        html: htmlParts.join(''),
        plain: plainParts.join('')
      });
    }

    // Trim leading/trailing gap lines
    while (visibleLineRecords.length > 0 && visibleLineRecords[0].isGap)
    {
      visibleLineRecords.shift();
    }
    while (visibleLineRecords.length > 0 && visibleLineRecords[visibleLineRecords.length - 1].isGap)
    {
      visibleLineRecords.pop();
    }

    // Apply leading / trailing "..." ellipses on first / last visible content lines
    if (visibleLineRecords.length > 0)
    {
      if (hasPrefixEllipsis)
      {
        visibleLineRecords[0].html = `... ` + visibleLineRecords[0].html;
        visibleLineRecords[0].plain = `... ` + visibleLineRecords[0].plain;
      }
      if (hasSuffixEllipsis)
      {
        const last = visibleLineRecords[visibleLineRecords.length - 1];
        last.html = last.html + ` ...`;
        last.plain = last.plain + ` ...`;
      }
    }

    return {
      htmlLines: visibleLineRecords.map(r => (r.isGap ? '' : r.html)),
      plainLines: visibleLineRecords.map(r => (r.isGap ? '' : r.plain)),
      hasPartial: Boolean(norm && norm.partial),
      hasHighlights: Boolean(norm && norm.highlights && norm.highlights.length > 0)
    };
  }

  function renderEmphasizedLines(lines, emphasis)
  {
    return buildEmphasizedOutput(lines, emphasis).htmlLines;
  }

  function getEmphasizedPlainLines(lines, emphasis)
  {
    return buildEmphasizedOutput(lines, emphasis).plainLines;
  }

  function renderEmphasizedInline(lines, emphasis)
  {
    const out = buildEmphasizedOutput(lines, emphasis);
    return out.htmlLines.filter(Boolean).join(' ');
  }

  /**
   * Renders full text for Presenter slide-list preview:
   * - Keeps all original lines and words visible (no "..." ellipsis)
   * - Highlights words in their chosen color (white text)
   * - Displays words outside partial range dimmed/disabled (.vv-card-dimmed)
   */
  function renderPresenterPreviewLines(lines, emphasis)
  {
    const tokenized = tokenizeLines(lines);
    const totalWords = tokenized.totalWords;
    if (totalWords === 0)
    {
      return [];
    }

    const norm = normalizeEmphasis(emphasis, totalWords);
    const hasPartial = Boolean(norm && norm.partial);
    const visStart = hasPartial ? norm.partial.start : 0;
    const visEnd = hasPartial ? norm.partial.end : (totalWords - 1);
    const colorMap = buildWordColorMap(norm, totalWords);

    const htmlLines = [];

    for (let li = 0; li < tokenized.lines.length; li++)
    {
      const lineObj = tokenized.lines[li];
      if (lineObj.isGap)
      {
        htmlLines.push('');
        continue;
      }

      const tokens = lineObj.tokens;
      const tokenStates = new Array(tokens.length);
      const tokenStyles = new Array(tokens.length);

      for (let ti = 0; ti < tokens.length; ti++)
      {
        const tok = tokens[ti];
        tokenStyles[ti] = null;
        if (tok.wordIndex >= 0)
        {
          if (hasPartial && (tok.wordIndex < visStart || tok.wordIndex > visEnd))
          {
            tokenStates[ti] = 'dim';
          }
          else
          {
            const style = colorMap.get(tok.wordIndex);
            if (style)
            {
              tokenStates[ti] = `hl:${getStyleKey(style)}`;
              tokenStyles[ti] = style;
            }
            else
            {
              tokenStates[ti] = 'plain';
            }
          }
        }
        else
        {
          tokenStates[ti] = 'space';
        }
      }

      const htmlParts = [];
      let openState = 'plain';

      for (let ti = 0; ti < tokens.length; ti++)
      {
        const tok = tokens[ti];
        let effectiveState = tokenStates[ti];
        let effectiveStyle = tokenStyles[ti];

        if (effectiveState === 'space')
        {
          // Keep highlight or dimmed span continuous across whitespace if the next word shares the same state
          if (openState !== 'plain')
          {
            let nextWordState = 'plain';
            let nextWordStyle = null;
            for (let k = ti + 1; k < tokens.length; k++)
            {
              if (tokens[k].wordIndex >= 0)
              {
                nextWordState = tokenStates[k];
                nextWordStyle = tokenStyles[k];
                break;
              }
            }
            effectiveState = (nextWordState === openState) ? openState : 'plain';
            effectiveStyle = (effectiveState === openState) ? nextWordStyle : null;
          }
          else
          {
            effectiveState = 'plain';
          }
        }

        if (effectiveState !== openState)
        {
          if (openState === 'dim')
          {
            htmlParts.push('</span>');
          }
          else if (openState.startsWith('hl:'))
          {
            htmlParts.push('</mark>');
          }

          if (effectiveState === 'dim')
          {
            htmlParts.push('<span class="vv-card-dimmed">');
          }
          else if (effectiveState.startsWith('hl:') && effectiveStyle)
          {
            const cls = getStyleClasses(effectiveStyle, 'vv-hl').join(' ');
            htmlParts.push(`<mark class="${cls}">`);
          }
          openState = effectiveState;
        }

        htmlParts.push(escapeHtml(tok.text));
      }

      if (openState === 'dim')
      {
        htmlParts.push('</span>');
      }
      else if (openState.startsWith('hl:'))
      {
        htmlParts.push('</mark>');
      }

      htmlLines.push(htmlParts.join(''));
    }

    return htmlLines;
  }

  let lineMeasureSpan = null;

  function getLineMeasureSpan()
  {
    if (typeof document === 'undefined' || !document.body) return null;
    if (!lineMeasureSpan || !lineMeasureSpan.isConnected)
    {
      lineMeasureSpan = document.createElement('span');
      lineMeasureSpan.style.position = 'fixed';
      lineMeasureSpan.style.top = '-9999px';
      lineMeasureSpan.style.left = '-9999px';
      lineMeasureSpan.style.visibility = 'hidden';
      lineMeasureSpan.style.pointerEvents = 'none';
      lineMeasureSpan.style.whiteSpace = 'nowrap';
      lineMeasureSpan.style.padding = '0';
      lineMeasureSpan.style.margin = '0';
      lineMeasureSpan.style.border = '0';
      lineMeasureSpan.setAttribute('aria-hidden', 'true');
      document.body.appendChild(lineMeasureSpan);
    }
    return lineMeasureSpan;
  }

  /**
   * Combines adjacent pairs of short non-empty lines into a single line with a
   * wide space separator when both lines fit within the client display's width
   * at the reference font size.
   *
   * Accepts an array of { html, plain, isGap } items and returns the combined array.
   */
  function combineShortLinesForViewport(items, options = {})
  {
    if (!Array.isArray(items) || items.length < 2)
    {
      return Array.isArray(items) ? items : [];
    }

    const maxWidth = Number(options.maxWidth) || 0;
    const fontSize = Number(options.fontSize) || 0;
    if (maxWidth <= 0 || fontSize <= 0)
    {
      return items;
    }

    const measureEl = getLineMeasureSpan();
    if (!measureEl)
    {
      return items;
    }

    const sep = typeof options.separator === 'string' ? options.separator : '\u00A0 \u00A0';
    measureEl.style.fontFamily = options.fontFamily || '';
    measureEl.style.fontSize = `${fontSize}px`;
    measureEl.style.fontWeight = options.fontWeight || '700';
    measureEl.style.letterSpacing = options.letterSpacing || '-0.01em';

    const result = [];
    let i = 0;

    while (i < items.length)
    {
      const cur = items[i];
      if (!cur || cur.isGap || i + 1 >= items.length)
      {
        result.push(cur);
        i += 1;
        continue;
      }

      const next = items[i + 1];
      if (!next || next.isGap)
      {
        result.push(cur);
        i += 1;
        continue;
      }

      const useHtml = Boolean(cur.isHtml || next.isHtml);
      if (useHtml)
      {
        measureEl.innerHTML = `${cur.html}${sep}${next.html}`;
      }
      else
      {
        measureEl.textContent = `${cur.plain}${sep}${next.plain}`;
      }

      const combinedWidth = measureEl.getBoundingClientRect().width;
      if (combinedWidth > 0 && combinedWidth <= maxWidth)
      {
        result.push({
          isGap: false,
          isHtml: useHtml,
          html: useHtml ? `${cur.html}${sep}${next.html}` : '',
          plain: `${cur.plain}${sep}${next.plain}`
        });
        i += 2;
      }
      else
      {
        result.push(cur);
        i += 1;
      }
    }

    measureEl.textContent = '';
    return result;
  }

  /**
   * Measures rendered visual lines inside a single text line element using DOM Ranges.
   * Returns total visual line count and the rendered pixel width of the last visual line.
   */
  function measureVisualLines(el)
  {
    if (!el || typeof document === 'undefined' || typeof document.createRange !== 'function')
    {
      return { lineCount: 0, lastLineWidth: 0 };
    }

    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, null);
    const range = document.createRange();
    const visualLines = [];
    let node;

    while ((node = walker.nextNode()))
    {
      const text = node.nodeValue || '';
      const regex = /\S+/g;
      let match;
      while ((match = regex.exec(text)) !== null)
      {
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        const rects = range.getClientRects();
        for (let r = 0; r < rects.length; r++)
        {
          const rect = rects[r];
          if (rect.width <= 0 || rect.height <= 0) continue;
          const midY = rect.top + rect.height / 2;
          let matched = null;
          for (let l = 0; l < visualLines.length; l++)
          {
            const line = visualLines[l];
            const tol = Math.max(4, Math.min(rect.height, line.height) * 0.55);
            if (Math.abs(midY - line.midY) <= tol)
            {
              matched = line;
              break;
            }
          }
          if (matched)
          {
            matched.minLeft = Math.min(matched.minLeft, rect.left);
            matched.maxRight = Math.max(matched.maxRight, rect.right);
            matched.height = Math.max(matched.height, rect.height);
          }
          else
          {
            visualLines.push({
              midY,
              height: rect.height,
              minLeft: rect.left,
              maxRight: rect.right
            });
          }
        }
      }
    }

    if (visualLines.length === 0)
    {
      return { lineCount: 0, lastLineWidth: 0 };
    }

    visualLines.sort((a, b) => a.midY - b.midY);
    const last = visualLines[visualLines.length - 1];
    return {
      lineCount: visualLines.length,
      lastLineWidth: Math.max(0, last.maxRight - last.minLeft)
    };
  }

  /**
   * For wrapped song lines whose final visual line is narrow (<= orphanMaxRatio of maxWidth),
   * slightly reduces that line's font size alone (down to minScale of its fitted size)
   * so the orphan word/marker pulls up into the previous line.
   */
  function shrinkOrphanWrappedLines(lineEls, options = {})
  {
    if (!lineEls || lineEls.length === 0 || typeof window === 'undefined') return;

    const maxWidth = Number(options.maxWidth) || 0;
    if (maxWidth <= 0) return;

    const orphanMaxRatio = (typeof options.orphanMaxRatio === 'number') ? options.orphanMaxRatio : 0.15;
    const minScale = (typeof options.minScale === 'number') ? options.minScale : 0.80;
    const orphanLimitPx = maxWidth * orphanMaxRatio;

    for (let i = 0; i < lineEls.length; i++)
    {
      const el = lineEls[i];
      if (!el || el.classList.contains('obs-line-gap') || el.classList.contains('display-line-gap')) continue;
      if (!el.textContent || !el.textContent.trim()) continue;

      const initial = measureVisualLines(el);
      if (initial.lineCount < 2 || initial.lastLineWidth <= 0 || initial.lastLineWidth > orphanLimitPx)
      {
        continue;
      }

      const baseFontSize = parseFloat(window.getComputedStyle(el).fontSize) || 0;
      if (baseFontSize <= 0) continue;

      const origInlineFontSize = el.style.fontSize;
      const targetLines = initial.lineCount - 1;
      const minFontSize = Math.max(10, baseFontSize * minScale);
      if (minFontSize >= baseFontSize) continue;

      // Quick check: if it still wraps into the same number of lines at the floor, keep original size
      el.style.fontSize = `${minFontSize}px`;
      if (measureVisualLines(el).lineCount > targetLines)
      {
        el.style.fontSize = origInlineFontSize;
        continue;
      }

      // Binary search in 0.5px steps for the largest size that eliminates the orphan line
      let low = Math.round(minFontSize * 2);
      let high = Math.floor(baseFontSize * 2) - 1;
      let bestHalf = low;

      while (low <= high)
      {
        const mid = Math.floor((low + high) / 2);
        el.style.fontSize = `${mid / 2}px`;
        if (measureVisualLines(el).lineCount <= targetLines)
        {
          bestHalf = mid;
          low = mid + 1;
        }
        else
        {
          high = mid - 1;
        }
      }

      el.style.fontSize = `${bestHalf / 2}px`;
    }
  }

  return {
    ALLOWED_COLORS,
    ALLOWED_FG_COLORS,
    DEFAULT_COLOR,
    COLOR_PALETTE,
    FG_COLOR_PALETTE,
    escapeHtml,
    sanitizeBgColor,
    sanitizeFgColor,
    sanitizeColor,
    normalizeStyle,
    getStyleKey,
    stylesEqual,
    getStyleClasses,
    getSlideKey,
    tokenizeLines,
    compressWordColorMap,
    normalizeEmphasis,
    hasEmphasis,
    buildWordColorMap,
    buildEmphasizedOutput,
    renderEmphasizedLines,
    getEmphasizedPlainLines,
    renderEmphasizedInline,
    renderPresenterPreviewLines,
    combineShortLinesForViewport,
    shrinkOrphanWrappedLines
  };
}));
