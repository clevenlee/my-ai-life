/**
 * Lightweight, XSS-safe Markdown renderer (zero dependencies).
 * Escapes all raw HTML first, then converts common Markdown constructs cleanly.
 */

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function applyEmphasis(text: string): string {
  let s = text;
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  s = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,;:!?]|$)/g, '$1<em>$2</em>');
  s = s.replace(/~~([^~]+)~~/g, '<del>$1</del>');
  return s;
}

function renderInline(line: string): string {
  // Protect inline code spans first
  const codeSpans: string[] = [];
  let s = line.replace(/`([^`]+)`/g, (_, code) => {
    const idx = codeSpans.length;
    codeSpans.push(`<code class="md-inline-code">${code}</code>`);
    return `\u0000CODE${idx}\u0000`;
  });

  // Protect safe links [label](https://...) in a dedicated placeholder array
  // so emphasis regexes (__, ~~, **) never corrupt href attributes, and URLs
  // containing placeholder NUL markers (e.g. from backticks) are excluded.
  const linkSpans: string[] = [];
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)\u0000"'<>]+)\)/g, (_, label, url) => {
    const idx = linkSpans.length;
    const formattedLabel = applyEmphasis(label);
    linkSpans.push(`<a href="${url}" target="_blank" rel="noopener noreferrer">${formattedLabel}</a>`);
    return `\u0000LINK${idx}\u0000`;
  });

  // Bold, italic & strikethrough on remaining text
  s = applyEmphasis(s);

  // Restore links first (labels may contain inline code placeholders), then inline code
  s = s.replace(/\u0000LINK(\d+)\u0000/g, (_, i) => linkSpans[Number(i)] || '');
  s = s.replace(/\u0000CODE(\d+)\u0000/g, (_, i) => codeSpans[Number(i)] || '');
  return s;
}

export function renderMarkdown(raw: string): string {
  if (!raw) return '';
  // Strip raw NUL bytes at entry so user input can never collide with internal placeholders
  const escaped = escapeHtml(raw.replace(/\u0000/g, '').replace(/\r\n/g, '\n'));

  // Extract fenced code blocks before line-by-line parsing
  const codeBlocks: string[] = [];
  const withPlaceholders = escaped.replace(/```([a-zA-Z0-9_-]*)\n([\s\S]*?)```/g, (_, lang, code) => {
    const idx = codeBlocks.length;
    const langTag = lang ? `<span class="md-code-lang">${lang}</span>` : '';
    codeBlocks.push(`<div class="md-code-wrap">${langTag}<pre class="md-pre"><code>${code.replace(/\n$/, '')}</code></pre></div>`);
    return `\n\u0000BLOCK${idx}\u0000\n`;
  });

  const lines = withPlaceholders.split('\n');
  const out: string[] = [];
  let inUl = false;
  let inOl = false;
  let inQuote = false;
  let tableRows: string[][] = [];

  const flushLists = () => {
    if (inUl) {
      out.push('</ul>');
      inUl = false;
    }
    if (inOl) {
      out.push('</ol>');
      inOl = false;
    }
    if (inQuote) {
      out.push('</blockquote>');
      inQuote = false;
    }
  };

  const flushTable = () => {
    if (!tableRows.length) return;
    const [head, ...body] = tableRows;
    const th = head.map((c) => `<th>${renderInline(c.trim())}</th>`).join('');
    const trs = body
      .filter((r) => !r.every((c) => /^[-:\s]+$/.test(c)))
      .map((r) => `<tr>${r.map((c) => `<td>${renderInline(c.trim())}</td>`).join('')}</tr>`)
      .join('');
    out.push(`<div class="md-tbl-wrap"><table class="md-tbl"><thead><tr>${th}</tr></thead><tbody>${trs}</tbody></table></div>`);
    tableRows = [];
  };

  for (const rawLine of lines) {
    const line = rawLine.trimEnd();

    // Code block placeholder
    const blockMatch = line.trim().match(/^\u0000BLOCK(\d+)\u0000$/);
    if (blockMatch) {
      flushTable();
      flushLists();
      out.push(codeBlocks[Number(blockMatch[1])] || '');
      continue;
    }

    // Markdown table row
    if (/^\s*\|.+\|\s*$/.test(line)) {
      flushLists();
      const cells = line.trim().slice(1, -1).split('|');
      tableRows.push(cells);
      continue;
    } else if (tableRows.length) {
      flushTable();
    }

    if (!line.trim()) {
      flushLists();
      continue;
    }

    // Horizontal rule
    if (/^\s*(?:---|\*\*\*|___)\s*$/.test(line)) {
      flushLists();
      out.push('<hr class="md-hr" />');
      continue;
    }

    // Headings
    const hMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      flushLists();
      const level = Math.min(4, hMatch[1].length);
      out.push(`<h${level + 1} class="md-h md-h${level}">${renderInline(hMatch[2])}</h${level + 1}>`);
      continue;
    }

    // Blockquote (escaped `>` is `&gt;`)
    const qMatch = line.match(/^&gt;\s?(.*)$/);
    if (qMatch) {
      if (inUl) { out.push('</ul>'); inUl = false; }
      if (inOl) { out.push('</ol>'); inOl = false; }
      if (!inQuote) {
        out.push('<blockquote class="md-quote">');
        inQuote = true;
      }
      out.push(`<p>${renderInline(qMatch[1])}</p>`);
      continue;
    } else if (inQuote) {
      out.push('</blockquote>');
      inQuote = false;
    }

    // Unordered list
    const ulMatch = line.match(/^\s*[-*+]\s+(.+)$/);
    if (ulMatch) {
      if (inOl) { out.push('</ol>'); inOl = false; }
      if (!inUl) {
        out.push('<ul class="md-list">');
        inUl = true;
      }
      out.push(`<li>${renderInline(ulMatch[1])}</li>`);
      continue;
    }

    // Ordered list
    const olMatch = line.match(/^\s*\d+[.)]\s+(.+)$/);
    if (olMatch) {
      if (inUl) { out.push('</ul>'); inUl = false; }
      if (!inOl) {
        out.push('<ol class="md-list">');
        inOl = true;
      }
      out.push(`<li>${renderInline(olMatch[1])}</li>`);
      continue;
    }

    flushLists();
    out.push(`<p class="md-p">${renderInline(line)}</p>`);
  }

  flushTable();
  flushLists();
  return out.join('\n');
}
