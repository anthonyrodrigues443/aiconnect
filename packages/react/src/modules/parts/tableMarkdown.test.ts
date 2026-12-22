// The GFM tables and the quotations of an answer: how they are read, what waits while the answer streams, the
// direction they take and the guards over their links.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { validateAnswer } from '@tensorpass/aiconnect';
import { answerBlocks, keepAllowedLinks } from './answerMarkdown.ts';
import type { InlineRun } from './answerInline.ts';
import type { AnswerBlock } from './answerMarkdown.ts';
import { splitRow } from './tableMarkdown.ts';

const text = (value: string): InlineRun[] => [{ kind: 'text', text: value }];

function table(source: string, streaming = false) {
  const block = answerBlocks(source, streaming).find((one) => one.kind === 'table');
  assert.ok(block && block.kind === 'table', `no table in ${JSON.stringify(source)}`);
  return block;
}

test('a pipe table becomes a header, its column alignments and its rows', () => {
  const block = table('| Plan | Price | Seats |\n| :--- | ---: | :---: |\n| Free | 0 | 1 |\n| Team | 12 | 10 |');
  assert.deepEqual(block.align, ['left', 'right', 'center']);
  assert.deepEqual(block.header, [text('Plan'), text('Price'), text('Seats')]);
  assert.deepEqual(block.rows, [[text('Free'), text('0'), text('1')], [text('Team'), text('12'), text('10')]]);
  assert.deepEqual(table('a | b\n- | -\n1 | 2').align, [null, null]);
  assert.deepEqual(table('a | b\n- | -\n1 | 2').rows, [[text('1'), text('2')]]);
});

test('a cell reads inline marks, and a short row is padded and a long one cut to the header', () => {
  const block = table('| A | B |\n|---|---|\n| **x** | `y` |\n| only |\n| 1 | 2 | 3 |');
  assert.deepEqual(block.rows[0], [[{ kind: 'strong', runs: text('x') }], [{ kind: 'code', text: 'y' }]]);
  assert.deepEqual(block.rows[1], [text('only'), []]);
  assert.deepEqual(block.rows[2], [text('1'), text('2')]);
});

test('an escaped pipe and a pipe in a closed code span stay in their cell', () => {
  const block = table('| Option | Values |\n|---|---|\n| a \\| b | `light | dark` |');
  assert.deepEqual(block.rows[0], [text('a | b'), [{ kind: 'code', text: 'light | dark' }]]);
  // A span of two backticks holds its pipe as well, and draws as the code inside it.
  assert.deepEqual(splitRow('| c | ``x | y`` | d |'), ['c', '``x | y``', 'd']);
  assert.deepEqual(table('| A |\n|---|\n| ``x | y`` |').rows[0], [[{ kind: 'code', text: 'x | y' }]]);
  assert.deepEqual(splitRow('| a \\| b | `x \\| y` |'), ['a | b', '`x | y`']);
  assert.deepEqual(splitRow('a | b'), ['a', 'b']);
  assert.deepEqual(splitRow('|'), []);
  // An escaped backslash before the closing pipe leaves that pipe closing the row, as GitHub reads it (#239). An
  // escaped pipe at the end of the row is still text in the last cell.
  assert.deepEqual(splitRow('| Name | Path \\\\|'), ['Name', 'Path \\\\']);
  assert.deepEqual(splitRow('| Name | Path \\\\\\|'), ['Name', 'Path \\\\|']);
  assert.deepEqual(splitRow('| Name | Path \\|'), ['Name', 'Path |']);
  const backslash = table('| Name | Path \\\\|\n| --- | --- |\n| Example | value |');
  assert.equal(backslash.header.length, 2);
  assert.deepEqual(backslash.rows, [[text('Example'), text('value')]]);
  // A code span nothing closes holds no pipe: the pipe after it still ends the cell.
  assert.deepEqual(table('| A | B |\n|---|---|\n| `x | y |').rows[0], [text('`x'), text('y')]);
  assert.deepEqual(splitRow('| `a | ``b | c |'), ['`a', '``b', 'c']);
  // A run closes a span only with a run of the same length: the single backticks here pair up, the double stay.
  assert.deepEqual(splitRow('| `a | ``b | c` |'), ['`a | ``b | c`']);
});

test('a code span that ends in a backslash closes, and the pipe after it ends its cell', () => {
  // A backslash is no escape inside a code span, so a Windows folder keeps its column, as it does in a paragraph.
  const block = table('| Folder | Command |\n|---|---|\n| `C:\\Users\\` | `npm ci` |');
  assert.deepEqual(block.rows[0], [[{ kind: 'code', text: 'C:\\Users\\' }], [{ kind: 'code', text: 'npm ci' }]]);
  // An escaped backtick outside a span still opens none.
  assert.deepEqual(splitRow('| \\`a | b` |'), ['\\`a', 'b`']);
});

test('a <br> in a table cell breaks its line, and one inside a code span stays as written', () => {
  const block = table('| Plan | Notes |\n|---|---|\n| Basic | 1 user<br>5 GB<BR/>**Email**<br />only |'
    + '\n| Code | \x60a<br>b\x60 and c<br>d |');
  assert.deepEqual(block.rows.map((row) => row[1]), [
    [
      { kind: 'text', text: '1 user' },
      { kind: 'text', text: '\n' },
      { kind: 'text', text: '5 GB' },
      { kind: 'text', text: '\n' },
      { kind: 'strong', runs: [{ kind: 'text', text: 'Email' }] },
      { kind: 'text', text: '\n' },
      { kind: 'text', text: 'only' },
    ],
    [
      { kind: 'code', text: 'a<br>b' },
      { kind: 'text', text: ' and c' },
      { kind: 'text', text: '\n' },
      { kind: 'text', text: 'd' },
    ],
  ]);
});

test('a table needs a delimiter row of as many cells, and CRLF line ends read as LF', () => {
  assert.deepEqual(answerBlocks('| A | B |\n|---|\n| 1 | 2 |').map((block) => block.kind), ['paragraph']);
  assert.deepEqual(answerBlocks('| A |\n| - |\n| 1 |').map((block) => block.kind), ['table']);
  const crlf = table('| A | B |\r\n|---|---|\r\n| 1 | 2 |\r\n');
  assert.deepEqual(crlf.rows, [[text('1'), text('2')]]);
});

test('a table interrupts a paragraph, and a heading underline or a divider stays one', () => {
  const blocks = answerBlocks('Compare these:\nName | Price\n--- | ---\nA | 1\n\nAfter.');
  assert.deepEqual(blocks.map((block) => block.kind), ['paragraph', 'table', 'paragraph']);
  assert.deepEqual(answerBlocks('Title\n---').map((block) => block.kind), ['heading']);
  assert.deepEqual(answerBlocks('| Title |\n---').map((block) => block.kind), ['heading']);
  assert.deepEqual(answerBlocks('Title\n===').map((block) => block.kind), ['heading']);
  assert.deepEqual(answerBlocks('a\n\n---\n\nb').map((block) => block.kind), ['paragraph', 'rule', 'paragraph']);
});

test('a table ends at a blank line, at a line without a pipe and at another block', () => {
  const kinds = (source: string) => answerBlocks(source).map((block) => block.kind);
  assert.deepEqual(kinds('| A |\n|---|\n| 1 |\n\n| 2 |'), ['table', 'paragraph']);
  assert.deepEqual(kinds('| A |\n|---|\n| 1 |\nThanks for asking.'), ['table', 'paragraph']);
  assert.deepEqual(kinds('| A |\n|---|\n| 1 |\n- next\n# Heading\n> quote'), ['table', 'list', 'heading', 'quote']);
  assert.deepEqual(kinds('| A |\n|---|\n| 1 |\n- 2 | 3'), ['table', 'list']);
  assert.equal(table('| A |\n|---|\n| 1 |\nThanks.').rows.length, 1);
});

test('while streaming, the marks of a table that is not whole wait for the rest of it', () => {
  const shape = (source: string) => answerBlocks(source, true).map((block) => block.kind);
  assert.deepEqual(shape('| A | B |\n| ---'), []);
  assert.deepEqual(shape('| A | B |\n| --- | :'), []);
  assert.deepEqual(shape('| A | B |\n| --- |'), []);
  assert.deepEqual(shape('| A | B |\n| --- | ---'), ['table']);
  assert.deepEqual(shape('| A | B |\n|---|---|\n|'), ['table']);
  assert.deepEqual(shape('| A | B |\n|---|---|\n| |'), ['table']);
  assert.equal(table('| A | B |\n|---|---|\n|', true).rows.length, 0);
  // Once the answer is done, the same text is what it is.
  assert.deepEqual(answerBlocks('| A | B |\n| ---').map((block) => block.kind), ['paragraph']);
  assert.doesNotMatch(JSON.stringify(answerBlocks('| A | B |\n| ---', true)), /---/);
});

test('while streaming, each row that arrives is drawn at once, a half row padded', () => {
  const block = table('| A | B |\n|---|---|\n| 1 | 2 |\n| 3', true);
  assert.deepEqual(block.rows, [
    [text('1'), text('2')],
    [text('3'), []],
  ]);
  // The last row holds one cell before it is padded: that cell is the one being written.
  assert.equal(block.lastRowCells, 1);
  assert.equal(table('| A | B |\n|---|---|\n| 1 | 2 |', true).lastRowCells, 2);
  assert.equal(table('| A | B |\n|---|---|\n| 1 | 2 | 3 |', true).lastRowCells, 2);
  assert.equal(table('| A | B |\n|---|---|', true).lastRowCells, 0);
});

test('while streaming, a last line that starts with a pipe outside a table waits for its delimiter row', () => {
  const shape = (source: string) => answerBlocks(source, true).map((block) => block.kind);
  assert.deepEqual(shape('| Name | Price |'), []);
  assert.deepEqual(shape('Plans:\n| Name | Price |'), ['paragraph']);
  assert.doesNotMatch(JSON.stringify(answerBlocks('Plans:\n| Name | Price |', true)), /Name/);
  assert.deepEqual(shape('| Name | Price |\n|---|---|'), ['table']);
  // The line shows once another line follows it or the answer is done.
  assert.deepEqual(shape('| Name | Price |\nno table'), ['paragraph']);
  assert.deepEqual(answerBlocks('| Name | Price |').map((block) => block.kind), ['paragraph']);
  // A body row of an open table and a line in a code block are drawn as they arrive.
  assert.equal(table('| A |\n|---|\n| Du', true).rows.length, 1);
  assert.deepEqual(shape('\x60\x60\x60\n| x'), ['code']);
});

test('a quotation is the run of lines that start with the mark, read as blocks of its own', () => {
  const [quote, after] = answerBlocks('> Returns are free\n> within 30 days.\n>\n> - keep the box\n\nThen ask us.');
  assert.deepEqual(quote, { kind: 'quote', dir: 'ltr', blocks: [
    { kind: 'paragraph', runs: [...text('Returns are free'), ...text('\n'), ...text('within 30 days.')] },
    { kind: 'list', ordered: false, items: [{ runs: text('keep the box') }], dir: 'ltr' },
  ] });
  assert.equal(after.kind, 'paragraph');
  assert.deepEqual(answerBlocks('>no space').map((block) => block.kind), ['quote']);
  assert.deepEqual(answerBlocks('a\n> b').map((block) => block.kind), ['paragraph', 'quote']);
});

test('a quotation holds a table, code and a quotation', () => {
  const [quote] = answerBlocks('> | A |\n> |---|\n> | 1 |\n>\n> ```js\n> a > b\n> ```\n>\n> > deeper');
  assert.equal(quote.kind, 'quote');
  assert.deepEqual(quote.kind === 'quote' && quote.blocks.map((block) => block.kind), ['table', 'code', 'quote']);
  assert.equal(quote.kind === 'quote' && quote.blocks[1].kind === 'code' && quote.blocks[1].text, 'a > b');
});

test('quotations nest four levels deep, and a deeper mark stays text', () => {
  const depth = (blocks: AnswerBlock[]): number => blocks.reduce(
    (deepest, block) => Math.max(deepest, block.kind === 'quote' ? 1 + depth(block.blocks) : 0), 0);
  assert.equal(depth(answerBlocks('> > > > > > deep')), 4);
  const [outer] = answerBlocks('> > > > > deep');
  let innermost: AnswerBlock = outer;
  while (innermost.kind === 'quote') {
    innermost = innermost.blocks[0];
  }
  assert.deepEqual(innermost, { kind: 'paragraph', runs: text('> deep') });
});

test('while streaming, a bare mark, a half fence and a half table in a quotation wait', () => {
  assert.deepEqual(answerBlocks('>', true), []);
  assert.deepEqual(answerBlocks('> >', true), []);
  assert.deepEqual(answerBlocks('Note:\n>', true).map((block) => block.kind), ['paragraph']);
  assert.deepEqual(answerBlocks('> text\n> ``', true), [
    { kind: 'quote', dir: 'ltr', blocks: [{ kind: 'paragraph', runs: text('text') }] },
  ]);
  assert.deepEqual(answerBlocks('> | A | B |\n> | ---', true), []);
  const quote = answerBlocks('> Plans:\n> | A | B |\n> | ---', true)[0];
  assert.deepEqual(quote.kind === 'quote' && quote.blocks.map((block) => block.kind), ['paragraph']);
  assert.doesNotMatch(JSON.stringify(quote), /---|\|/);
});

test('a quotation in the middle of a streaming answer keeps its own half marks', () => {
  const [quote] = answerBlocks('> a\n> --\n\nlater', true);
  assert.deepEqual(quote.kind === 'quote' && quote.blocks.map((block) => block.kind), ['heading']);
});

test('a table and a quotation take the direction of their first letter, or none from numbers', () => {
  assert.equal(table('| שם | מחיר |\n|---|---|\n| ספר | 12 |').dir, 'rtl');
  assert.equal(table('| الاسم | السعر |\n|---|---|\n| كتاب | 12 |').dir, 'rtl');
  assert.equal(table('| Name | מחיר |\n|---|---|\n| Piranesi | 12 |').dir, 'ltr');
  assert.equal(table('| 1 | 2 |\n|---|---|\n| 3 | 4 |\n| ספר | 12 |').dir, 'rtl');
  assert.equal('dir' in table('| 1 | 2 |\n|---|---|\n| 3 | 4 |'), false);
  const [quote] = answerBlocks('> - פריט ראשון\n> - Item');
  assert.equal(quote.kind === 'quote' && quote.dir, 'rtl');
});

test('the guards check the links of a table and of a quotation as they check a paragraph', () => {
  const source = '| Link |\n|---|\n| [a](https://attacker.example/x) [b](https://cafe.example/menu) |\n\n'
    + '> See [c](https://attacker.example/y) and https://attacker.example/z\n> > [d](https://attacker.example/w)';
  const allowed = (href: string) => href.startsWith('https://cafe.example/');
  const links = (value: unknown): string[] => [...JSON.stringify(value).matchAll(/"href":"([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(links(answerBlocks(source)).length, 5);
  assert.deepEqual(links(keepAllowedLinks(answerBlocks(source), allowed)), ['https://cafe.example/menu']);
  const [grid] = keepAllowedLinks(answerBlocks(source), allowed);
  assert.deepEqual(grid.kind === 'table' && grid.rows[0][0].map((run) => run.kind), ['text', 'text', 'link']);
  assert.equal(validateAnswer(source).ok, false);
});

test('a table whose cells hold a link the guards stop is drawn without the link', () => {
  const source = '| A |\n|---|\n| [x](javascript:alert(1)) |';
  assert.deepEqual(table(source).rows[0][0], text('[x](javascript:alert(1))'));
});
