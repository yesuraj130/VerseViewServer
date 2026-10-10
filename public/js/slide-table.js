// ===========================================================================
// Verse View Server — HTML Slide Table Engine
// Native Standard HTML <table> (<tr>, <th>, <td>) with Dynamic Auto-Fitting
// ===========================================================================

(function (root, factory) {
  const exported = factory();
  if (typeof module === 'object' && module && module.exports) {
    module.exports = exported;
  }
  if (typeof root !== 'undefined' && root) {
    root.SlideTable = exported;
  }
  if (typeof window !== 'undefined' && window) {
    window.SlideTable = exported;
  }
}(typeof self !== 'undefined' ? self : (typeof window !== 'undefined' ? window : this), function () {
  'use strict';

  const RE_HTML_TABLE = /<table[\s>]/i;

  /**
   * Determine if raw slide text contains an HTML table
   * @param {string} text
   * @returns {boolean}
   */
  function isTable(text) {
    if (!text || typeof text !== 'string') return false;
    return RE_HTML_TABLE.test(text);
  }

  /**
   * Sanitizes HTML to prevent scripts and event handlers while preserving table tags
   */
  function sanitizeHtml(html) {
    if (!html) return '';
    return html
      .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
      .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '')
      .replace(/<iframe\b[^<]*(?:(?!<\/iframe>)<[^<]*)*<\/iframe>/gi, '')
      .replace(/\son\w+\s*=\s*["'][^"']*["']/gi, '')
      .replace(/\son\w+\s*=\s*[^>\s]+/gi, '');
  }

  /**
   * Clean up rogue <BR> tags that may have been injected between <table>, <tr>, <th>, <td>
   */
  function cleanTableWhitespaceAndBreaks(html) {
    if (!html) return '';
    return html
      .replace(/(<\/?(?:table|thead|tbody|tr|th|td)[^>]*>)\s*<br\s*\/?>/gi, '$1')
      .replace(/<br\s*\/?>\s*(<\/?(?:table|thead|tbody|tr|th|td)[^>]*>)/gi, '$1');
  }

  /**
   * Parses slide string into blocks: lines before table, table HTML, lines after table
   * @param {string} rawSlide
   * @returns {Array<{ type: 'line' | 'table', content: string }>}
   */
  function parseSlideBlocks(rawSlide) {
    if (!rawSlide) return [];
    let text = cleanTableWhitespaceAndBreaks(rawSlide);

    if (RE_HTML_TABLE.test(text)) {
      const blocks = [];
      const tableMatch = text.match(/<table[\s\S]*?<\/table>/i);

      if (tableMatch) {
        const fullTableHtml = tableMatch[0];
        const beforeTable = text.substring(0, tableMatch.index);
        const afterTable = text.substring(tableMatch.index + fullTableHtml.length);

        // Lines before table
        if (beforeTable.trim()) {
          const beforeLines = beforeTable.split(/<BR>|\r?\n/i).map(l => l.trim()).filter(Boolean);
          beforeLines.forEach(line => blocks.push({ type: 'line', content: line }));
        }

        // Table with slide-table class
        let decoratedTable = fullTableHtml;
        if (!/class=["'][^"']*slide-table[^"']*["']/i.test(decoratedTable)) {
          decoratedTable = decoratedTable.replace(/<table/i, '<table class="slide-table"');
        }

        blocks.push({ type: 'table', content: sanitizeHtml(decoratedTable) });

        // Lines after table
        if (afterTable.trim()) {
          const afterLines = afterTable.split(/<BR>|\r?\n/i).map(l => l.trim()).filter(Boolean);
          afterLines.forEach(line => blocks.push({ type: 'line', content: line }));
        }

        return blocks;
      }
    }

    // Default: plain lines
    const lines = text.split(/<BR>|\r?\n/i);
    return lines.map(line => ({ type: 'line', content: line.trim() }));
  }

  /**
   * Renders parsed slide directly into a DOM container element
   */
  function renderSlide(rawSlide, container, options = {}) {
    if (!container) return { hasTable: false };
    container.innerHTML = '';

    const lineClass = options.lineClassName || 'display-line';
    const gapClass = options.gapClassName || 'display-line-gap';
    const highlightQuery = options.searchQuery || '';

    const blocks = parseSlideBlocks(rawSlide);
    let hasTable = false;
    let rowCount = 0;
    let colCount = 0;
    let maxCellChars = 0;
    let totalLines = 0;

    blocks.forEach(block => {
      if (block.type === 'table') {
        hasTable = true;
        const wrapper = document.createElement('div');
        wrapper.className = 'slide-table-wrapper';
        wrapper.innerHTML = block.content;

        const tableEl = wrapper.querySelector('table');
        if (tableEl) {
          const rows = tableEl.querySelectorAll('tr');
          rowCount = Math.max(rowCount, rows.length);
          rows.forEach(r => {
            const cells = r.querySelectorAll('th, td');
            colCount = Math.max(colCount, cells.length);
            cells.forEach(c => {
              const len = (c.textContent || '').trim().length;
              if (len > maxCellChars) maxCellChars = len;
            });
          });
        }

        container.appendChild(wrapper);
      } else {
        totalLines++;
        const lineEl = document.createElement('div');
        lineEl.className = lineClass;
        const trimmed = (block.content || '').trim();

        if (trimmed) {
          if (highlightQuery && typeof window.TamilPhonetic !== 'undefined' && window.TamilPhonetic.highlightMatchedCharacters) {
            lineEl.innerHTML = window.TamilPhonetic.highlightMatchedCharacters(block.content, highlightQuery);
          } else {
            lineEl.textContent = block.content;
          }
        } else {
          lineEl.innerHTML = '&nbsp;';
          lineEl.classList.add(gapClass);
        }

        container.appendChild(lineEl);
      }
    });

    return {
      hasTable,
      totalLines,
      rowCount,
      colCount,
      maxCellChars
    };
  }

  /**
   * Generates a generic HTML <table> with arbitrary number of columns and rows
   * @param {number} cols Number of columns (1 to 20+)
   * @param {number} rows Number of data rows
   * @param {boolean} withHeader Whether to include <th> row
   * @returns {string}
   */
  function generateHtmlTable(cols = 2, rows = 2, withHeader = true) {
    const colNum = Math.max(1, parseInt(cols, 10) || 2);
    const rowNum = Math.max(1, parseInt(rows, 10) || 2);

    const lines = ['<table>'];
    if (withHeader) {
      lines.push('  <tr>');
      for (let c = 1; c <= colNum; c++) {
        lines.push(`    <th>Col ${c}</th>`);
      }
      lines.push('  </tr>');
    }

    for (let r = 1; r <= rowNum; r++) {
      lines.push('  <tr>');
      for (let c = 1; c <= colNum; c++) {
        lines.push(`    <td>Cell ${r},${c}</td>`);
      }
      lines.push('  </tr>');
    }
    lines.push('</table>');

    return lines.join('\n');
  }

  /**
   * Formats and indents any HTML <table> within text for clean readability in the editor
   * @param {string} text
   * @returns {string}
   */
  function formatHtmlTable(text) {
    if (!text || typeof text !== 'string') return '';
    return text.replace(/<table[\s\S]*?<\/table>/gi, function (tableMatch) {
      // Normalize newlines and collapse whitespace between tags
      const str = tableMatch.replace(/>\s*</g, '><').trim();
      const tokens = str.match(/<[^>]+>|[^<]+/g) || [];
      let indent = 0;
      const lines = [];
      let currentLine = '';

      for (let i = 0; i < tokens.length; i++) {
        const tok = tokens[i].trim();
        if (!tok) continue;

        if (/^<(?:table|thead|tbody|tr)\b/i.test(tok)) {
          if (currentLine) { lines.push(currentLine); currentLine = ''; }
          lines.push('  '.repeat(indent) + tok);
          indent++;
        } else if (/^<\/(?:table|thead|tbody|tr)\b/i.test(tok)) {
          if (currentLine) { lines.push(currentLine); currentLine = ''; }
          indent = Math.max(0, indent - 1);
          lines.push('  '.repeat(indent) + tok);
        } else if (/^<(?:th|td)\b/i.test(tok)) {
          if (currentLine) { lines.push(currentLine); currentLine = ''; }
          currentLine = '  '.repeat(indent) + tok;
        } else if (/^<\/(?:th|td)\b/i.test(tok)) {
          currentLine += tok;
          lines.push(currentLine);
          currentLine = '';
        } else {
          currentLine += tok;
        }
      }
      if (currentLine) lines.push(currentLine);
      return lines.join('\n');
    });
  }

  return {
    isTable,
    sanitizeHtml,
    cleanTableWhitespaceAndBreaks,
    parseSlideBlocks,
    renderSlide,
    generateHtmlTable,
    formatHtmlTable
  };
}));
