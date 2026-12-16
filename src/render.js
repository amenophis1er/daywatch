// HTML mail → terminal text. Marketing mail is nested layout tables; html-to-
// text flattens those into readable blocks and wraps to the given width.
// Links are kept mutt-style: "[n]" after the link text, numbered list at the
// end (so a sign-in button or a tracking-wrapped URL is still reachable).
// The text, link texts and link targets are made safe to print (safeText). Nesting deeper than MAX_DEPTH elements,
// or a link of more than MAX_NODES nodes, is cut rather than walked (a crafted mail would exhaust the stack).

import { convert } from 'html-to-text';
import { safeText } from './safe-text.js';

const MAX_DEPTH = 200;
const MAX_NODES = 10_000;

/** Returns { text, links: [{ n, href, text }] }. */
export function renderHtmlWithLinks(html, { width = 100 } = {}) {
  const links = [];
  const byHref = new Map();
  const text = convert(String(html || ''), {
    wordwrap: Math.max(40, width),
    preserveNewlines: false,
    limits: { maxDepth: MAX_DEPTH },
    formatters: {
      numberedLink(elem, walk, builder) {
        const href = safeText(elem.attribs?.href).trim();
        walk(elem.children, builder);
        if (!href || /^(javascript:|#)/i.test(href)) return;
        let label = textOf(elem);
        if (!label) {
          // image-only link (logo, social icon): use the image's alt, else drop it
          label = altOf(elem);
          if (!label) return;
          builder.addInline(label, { noWordTransform: true });
        }
        let n = byHref.get(href);
        if (!n) {
          n = links.length + 1;
          byHref.set(href, n);
          links.push({ n, href, text: label.slice(0, 60) });
        }
        builder.addInline(`[${n}]`, { noWordTransform: true });
      }
    },
    selectors: [
      { selector: 'a', format: 'numberedLink' },
      { selector: 'img', format: 'skip' },
      { selector: 'table', format: 'block' },
      { selector: 'tr', format: 'block' },
      { selector: 'td', format: 'block' },
      { selector: 'th', format: 'block' },
      { selector: 'h1', options: { uppercase: false } },
      { selector: 'h2', options: { uppercase: false } },
      { selector: 'h3', options: { uppercase: false } },
      { selector: 'hr', format: 'skip' },
      { selector: 'style', format: 'skip' },
      { selector: 'script', format: 'skip' }
    ]
  });
  // drop preheader spacer lines (zero-width / non-breaking space runs) and trailing spaces
  const invisible = /^[\s \u200b-\u200d⁠﻿͏]*$/;
  const body = safeText(text)
    .split('\n')
    .map((l) => dropPadding(l).replace(/[ \t\u00a0]+$/g, ''))
    .map((l) => (invisible.test(l) ? '' : l))
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/^\n+|\n+$/g, '');
  return { text: body, links };
}

// zero-width characters: a run of them, or one beside a space or a line's end, is padding (a mail's hidden preview
// text) and goes; a single one between two visible characters is a joiner (👩\u200d💻, a word in a script that needs it), kept
const ZERO_WIDTH = /[\u200b-\u200d\u2060\ufeff\u034f]+/g;
function dropPadding(line) {
  return line.replace(ZERO_WIDTH, (run, at) => {
    const before = line[at - 1];
    const after = line[at + run.length];
    return run.length === 1 && before && after && !/\s/.test(before) && !/\s/.test(after) ? run : '';
  });
}

/** Body text followed by the numbered link list. */
export function renderHtml(html, opts) {
  const { text, links } = renderHtmlWithLinks(html, opts);
  if (links.length === 0) return text;
  const pad = String(links.length).length;
  return text + '\n\nLinks:\n' + links.map((l) => ` [${String(l.n).padStart(pad)}] ${l.href}`).join('\n');
}

/** The nodes under elem in document order, walked without recursion: no deeper than MAX_DEPTH, MAX_NODES at most. */
function* nodesOf(elem) {
  const stack = elem ? [[elem, 0]] : [];
  let seen = 0;
  while (stack.length && seen++ < MAX_NODES) {
    const [node, depth] = stack.pop();
    yield node;
    if (depth < MAX_DEPTH && node.children) for (let i = node.children.length - 1; i >= 0; i--) stack.push([node.children[i], depth + 1]);
  }
}

/** The alt of the first image under elem. */
function altOf(elem) {
  for (const node of nodesOf(elem)) {
    if (node.name !== 'img') continue;
    const alt = safeText(node.attribs?.alt).replace(/\s+/g, ' ').trim();
    if (alt) return alt;
  }
  return '';
}

/** The text under elem, on one line. */
function textOf(elem) {
  let text = '';
  for (const node of nodesOf(elem)) if (node.type === 'text') text += node.data || '';
  return safeText(text).replace(/\s+/g, ' ').trim();
}
