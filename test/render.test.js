// src/render.js: a mail's HTML as terminal text. Layout tables as blocks, quoted replies kept with "> ", entities
// read, lines wrapped to the width (never under 40), images, styles, scripts and rules left out, preheader padding
// dropped; links numbered after their text and listed at the end, one number for one address.

import test from 'node:test';
import assert from 'node:assert/strict';
import { renderHtml, renderHtmlWithLinks } from '../src/render.js';

test('layout tables are blocks, one cell after the other', () => {
  assert.equal(renderHtml('<table><tr><td>Left cell</td><td>Right cell</td></tr><tr><th>Head</th></tr></table>'), 'Left cell\n\nRight cell\n\nHead');
});

test('a quoted reply keeps its "> " marks', () => {
  assert.equal(renderHtml('<p>Sounds good.</p><blockquote><p>On Monday, Bob wrote:</p><p>Shall we meet?</p></blockquote>'),
    'Sounds good.\n\n> On Monday, Bob wrote:\n>\n> Shall we meet?');
});

test('entities are read as their characters', () => {
  assert.equal(renderHtml('<p>Fish &amp; chips &lt;3 &eacute;t&eacute; &#8212; done</p>'), 'Fish & chips <3 été — done');
});

test('long lines are wrapped to the width, and never narrower than 40', () => {
  const html = `<p>${'word '.repeat(40)}</p>`;
  const narrow = renderHtml(html, { width: 10 });
  assert.equal(narrow, Array(5).fill('word word word word word word word word').join('\n'));
  for (const line of renderHtml(html, { width: 60 }).split('\n')) assert.ok(line.length <= 60, line);
  assert.equal(renderHtml(html).split('\n').length, 2, 'the default width is 100');
});

test('links: numbered after their text, the same address once, an image link by its alt, anchors and scripts left out', () => {
  const html = '<p><a href="https://a.invalid/x">First</a> and <a href="https://a.invalid/x">again</a> and <a href="https://b.invalid"><img src="logo.png" alt="Logo"></a> <a href="https://c.invalid"><img src="x.png"></a> <a href="#top">top</a> <a href="javascript:void(0)">js</a></p>';
  assert.equal(renderHtml(html), 'First[1] and again[1] and Logo[2] top js\n\nLinks:\n [1] https://a.invalid/x\n [2] https://b.invalid');
  assert.deepEqual(renderHtmlWithLinks(html).links, [{ n: 1, href: 'https://a.invalid/x', text: 'First' }, { n: 2, href: 'https://b.invalid', text: 'Logo' }]);
  // a link's text is kept to 60 characters in the list of links
  assert.equal(renderHtmlWithLinks(`<a href="https://d.invalid">${'x'.repeat(80)}</a>`).links[0].text, 'x'.repeat(60));
});

test('ten links or more: the numbers of the list are aligned', () => {
  const html = Array.from({ length: 10 }, (_, i) => `<a href="https://l.invalid/${i}">L${i}</a>`).join(' ');
  const out = renderHtml(html);
  assert.match(out, /^L0\[1\] L1\[2\] .* L9\[10\]\n\nLinks:\n/);
  assert.match(out, /\n \[ 1\] https:\/\/l\.invalid\/0\n/);
  assert.match(out, /\n \[10\] https:\/\/l\.invalid\/9$/);
});

test('no link list without links; images, styles, scripts, rules and preheader padding left out', () => {
  assert.equal(renderHtml('<div>\u200c \u200c </div><h1>Title</h1><style>p{color:red}</style><script>x()</script><hr><img src="a.png" alt="pic"><p>Body</p>'), 'Title\n\nBody');
  assert.equal(renderHtml('<p>a</p><p></p><p></p><p></p><p>b</p>'), 'a\n\nb', 'never more than one empty line');
  assert.equal(renderHtml(null), '');
  assert.equal(renderHtml('just text'), 'just text');
});

test('deep nesting is cut, not thrown: 10,000 nested spans in a link or in the body', () => {
  const deep = '<span>'.repeat(10_000) + 'deep' + '</span>'.repeat(10_000);
  assert.doesNotThrow(() => renderHtml(`<a href="https://d.invalid">${deep}</a><p>after</p>`));
  assert.match(renderHtml(`<div>${deep}</div><p>after</p>`), /after$/);
  // nesting of a usual depth is kept whole
  const usual = '<span>'.repeat(50) + 'kept' + '</span>'.repeat(50);
  assert.equal(renderHtml(`<a href="https://d.invalid">${usual}</a>`), 'kept[1]\n\nLinks:\n [1] https://d.invalid');
});

test('escape sequences and controls in the text, a link\'s text and its target are removed; newlines and tabs kept', () => {
  const html = '<p>Hi \x1b[2Jthere &#27;]52;c;ZXZpbA==&#7;red \u202eflip</p><pre>a\tb</pre>'
    + '<a href="https://ok.invalid/\x1b]8;;https://evil.invalid\x07x">cl\x1b[8mick</a> <a href="https://i.invalid"><img alt="lo\x1b[5mgo"></a>';
  const { text, links } = renderHtmlWithLinks(html);
  assert.doesNotMatch(text, /[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/);
  assert.match(text, /^Hi there red flip\n\na\tb\n\nclick\[1\] logo\[2\]$/);
  assert.deepEqual(links, [{ n: 1, href: 'https://ok.invalid/x', text: 'click' }, { n: 2, href: 'https://i.invalid', text: 'logo' }]);
  assert.doesNotMatch(renderHtml(html), /\x1b/);
});

test('safeText: one pass: 2 MB of unterminated sequences cleaned in well under a second; an open string removes at most 4096', { timeout: 5000 }, async () => {
  const { safeText } = await import('../src/safe-text.js');
  for (const unit of ['\x1b]', '\x1b]8;;x', '\x1bP', '\x9d', '\x1b[', '\x9b1;']) {
    const evil = unit.repeat(Math.ceil(2 * 1024 * 1024 / unit.length));
    const t0 = performance.now();
    const out = safeText(evil);
    assert.ok(performance.now() - t0 < 1000, `${JSON.stringify(unit)}: ${performance.now() - t0} ms`);
    assert.doesNotMatch(out, /[\x00-\x08\x0b-\x1f\x7f-\x9f]/);
  }
  assert.equal(safeText('a\x1b]' + 'b'.repeat(5000)), 'a' + 'b'.repeat(5000 - 4096));
  // well-formed input: as before
  for (const [input, want] of [
    ['a\x1b[2J\x1b[1;31mred\x1b[0m b', 'ared b'], ['x\x1b]8;;http://evil\x07link\x1b]8;;\x07y', 'xlinky'], ['c\x1b]52;c;ZXZpbA==\x07d', 'cd'],
    ['t\x1b]0;title\x1b\\u', 'tu'], ['e\x1bPdcs\x1b\\f', 'ef'], ['g\x9b31mh', 'gh'], ['line1\nl2\ttab\r\x00\x7f', 'line1\nl2\ttab'],
    ['\u202eevil\u2066i\u2069', 'evili'], ['lone\x1b', 'lone'], ['esc7\x1b7k', 'esc7k'], [null, ''], ['👩\u200d💻 ok', '👩\u200d💻 ok']
  ]) assert.equal(safeText(input), want, JSON.stringify(input));
});

test('zero-width characters: padding goes, a joiner between two visible characters stays', () => {
  assert.equal(renderHtml('<p>I am a 👩\u200d💻 at work</p>'), 'I am a 👩\u200d💻 at work');
  assert.equal(renderHtml('<p>Ich ver\u200cstehe</p>'), 'Ich ver\u200cstehe');
  assert.equal(renderHtml('<div>\u200c&nbsp;\u200c&nbsp;\u200b\u200b\u200c</div><p>Body\u200b \u200b\u200bend</p>'), 'Body end');
});
