// The reading of a streaming answer from where its text can still change: at every piece it gives the blocks the
// whole reading gives, keeps the blocks, the items and the rows before its end as they were, and reads a new answer
// whole.

import assert from 'node:assert/strict';
import { test } from 'node:test';
import { answerBlocks, keepAllowedLinks } from './answerMarkdown.ts';
import type { AnswerBlock } from './answerMarkdown.ts';
import { createAnswerReader, readAnswer } from './answerReading.ts';
import type { AnswerReading } from './answerReading.ts';

// Answers that hold every block and the lines that change the block above them: an underline, a table's
// delimiter under a paragraph, a list item after a blank line, rows, quotations, fences and line ends in CRLF.
const ANSWERS = [
  [
    '# Plans', '', 'Intro with **bold**, a [link](https://example.com/a) and https://docs.example.com/x.', 'Title',
    '---', '', '1. one', '2. two', '', '- a', '', '- b', '• c', '', '```ts', 'const a = 1;', '', '```', '',
    '| A | B |', '| :- | -: |', '| 1 | 2 |', '| 3', '', '> quoted', '> > deeper', '> - item', '', 'Done.',
  ].join('\n'),
  'Intro\n| A | B |\n|---|---|\n| x | y |\n---|\n\n| C |\n|---|\n---\n---|\nend',
  'ספרים:\r\n\r\n1. Piranesi\r\n2. פירנזי\r\n\r\n> | A |\r\n> |---|\r\n> | 1 |\r\nText\r\n===\r\n~~~\r\ncode\r\n~~~~',
  'a\n\n\n\n- b\n\n\n• c\n\n1) d\n   ```\n   e\n   ```\n2) f\n***\n_ _ _\nlast',
  // A delimiter row that stops being one as it grows gives its header line back to the paragraph two lines up.
  'Intro\n| A |\n|---|x\nafter\nIntro\n| A |\n|---|---|\nnext\n> a\n> | B |\n> | - |-\nend',
  // Bold words holding italic ones and the reverse, whose marks close only once their last asterisk arrives.
  '**I\'d pick *Piranesi* tonight**\n***Piranesi* is calm** and *I loved **Piranesi** most*\n- **2 * 12 = 24 euros**\n'
    + '| ***a** b* | *Piranesi***Gilead** |\n|---|---|\n| **a *b* c** | *x **y*** |',
  // Escapes inside and around bold and italic words, which an escaped asterisk neither opens nor closes.
  '**5 \\* 3 = 15** and \\*not italic\\* in *a **b** c*\n**I\'d pick *Piranesi* tonight**, file\\_name\n'
    + '\\# no heading\n- \\- item ***x** y*\n| \\| A | B \\\\|\n|---|---|\n| **a *b* c** | \\* |',
  // Headings whose closing run of hashes arrives piece by piece.
  '## Shipping ##\n# Returns #####  \n### C# tips ###\n## ##\nText\n## Issue #42\n### Rule \\###',
  // Lines under list items, right under them or after a blank line, indented to the item's words or not.
  '1. **Preheat**\n   Set the oven to 200°C.\n\n2. **Bake**\nBake for 20 minutes.\n\n   Then rest.\n\n  Not in it\n'
    + '- a\n\n  b\n\n\n  c\n10. d\n\n    e\n\n   f\n- g\n\th\nEnd',
  // Autolinks whose closing bracket arrives last, next to marks, in a link's words and in a table.
  'See <https://example.com/menu>, <mailto:help@example.com> or <mailto:>.\n**<https://a.com/x*y>** [<https://b.com>](/p)\n'
    + '| <https://c.com/a|b> | \x60<https://d.com>\x60 |\n|---|---|\n| <https://e.com/(x)> | <javascript:x> |',
  // Lists written under list items, and the items back out of them.
  '1. Mix\n   1. Weigh\n   2. Add\n2. Bake\n- Fiction\n  - Dune\n    - Arrakis\n- Poetry\n - Ariel\n\t- Tab',
  // Lines under nested items, a paragraph of an outer item after its list, and items whose marker reaches the
  // words above it one character at a time.
  '- a\n  - b\n\n  more\n  still\n\n  - c\n    1. d\n       e\n\n       f\n- g\nlazy\n10. h\n    - i\n   - j\n\n'
    + '  - k\n> - q\n>   - r\nEnd',
  // Line breaks written as <br>, whose tag arrives a character at a time, in cells, bold words, links and lines.
  '| Plan | Notes |\n|---|---|\n| Basic | **1 user<br>5 GB** |\n| Code | \x60a<br>b\x60 [c<BR/>d](https://a.com) |\n'
    + 'Open<br />daily\n- a<br>b\n## Menu<br>today\nx\\<br>y <b>no</b>',
  // Addresses written a line at a time with a backslash at the end of each, in a paragraph and in list items, which
  // drop the backslash once the next line joins them, and backslashes that stay: escaped, before a blank line, before
  // a table and at the end.
  '12 Marina Road\\\nVictoria Island\\\n  Lagos\n\n- Ship to:\\\n  14 Allen Avenue\\\nIkeja\n  - **Gate 2**\\\n'
    + '    Bay 4\n\nPaid\\\\\nin full\\\n| A |\n|---|\n| 1 |\n\nEnd\\',
  // Lists longer than the lines a reading reads again, whose items hold lists, paragraphs and lines of their own, come
  // after blank lines, change the kind of the list, or bring its first letter.
  '7. a\n8. b\n   - c\n   - d\n\n     e\n9. f\nlazy\n\n10. g\n\n    h\n'
    + '- i\n- j\n\n- k\n  1. l\n- m\n1. n\n2. o\n3. p',
  '- 1\n- 2\n- <br>\n- *3*\n- <br>שלום\n- four\n- five\n- six\n\nEnd\n\n- seven\n- eight\n- nine\n- ten',
  // Tables longer than those lines: rows with too few or too many cells, a header with no letter, a delimiter row
  // among the rows, and each line that ends a table.
  '| A | B |\n|---|---|\n| 1 | 2 |\n| 3 |\n| 4 | 5 | 6 |\n|---|---|\n| 7 | \x608|9\x60 |\nno pipe\n'
    + '| C |\n|---|\n| 1 |\n| 2 |\n| 3 |\n- | d',
  '| 1 | 2 |\n|:-:|--:|\n| 3 | 4 |\n| <br> | 5 |\n| <br>שלום | 6 |\n| seven | 8 |\n| 9 | 10 |\n>\n'
    + '| 11 | 12 |\n| 13 | 14 |',
];

function freeze(value: unknown): void {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    Object.values(value).forEach(freeze);
  }
}

// Streams `answer` in pieces of `size` characters and checks each reading against the whole reading. The blocks,
// the items and the rows a reading settles are frozen, so a later reading that changed one would throw.
function streamAndCompare(answer: string, size: number): AnswerReading {
  let reading: AnswerReading | undefined;
  for (let end = size; end < answer.length + size; end += size) {
    const text = answer.slice(0, end);
    reading = readAnswer(text, true, reading);
    assert.deepEqual(reading.blocks, answerBlocks(text, true), `${JSON.stringify(text)} in pieces of ${size}`);
    reading.blocks.slice(0, reading.settled).forEach(freeze);
    freeze(reading.growing);
  }
  const done = readAnswer(answer, false, reading);
  assert.deepEqual(done.blocks, answerBlocks(answer, false));
  return done;
}

test('at every piece of a stream, the reading gives the blocks of the whole text', () => {
  for (const answer of ANSWERS) {
    for (const size of [1, 2, 3, 5, 8, 13]) {
      streamAndCompare(answer, size);
    }
  }
});

test('the blocks a reading keeps are the same objects in the next reading', () => {
  const answer = ANSWERS[0];
  const first = readAnswer(answer.slice(0, 200), true);
  const second = readAnswer(answer.slice(0, 260), true, first);
  assert.ok(first.settled > 3);
  for (let at = 0; at < first.settled; at += 1) {
    assert.equal(second.blocks[at], first.blocks[at]);
  }
});

test('a long answer is read again only from its last blocks', () => {
  const section = '## Step\n\nA paragraph with a [link](https://example.com/a).\n\n- one\n- two\n\n| A | B |\n|---|---|\n| 1 | 2 |\n\n';
  const answer = section.repeat(Math.ceil(40_960 / section.length));
  let reading: AnswerReading | undefined;
  let longest = 0;
  for (let end = 4; end <= answer.length; end += 4) {
    reading = readAnswer(answer.slice(0, end), true, reading);
    longest = Math.max(longest, end - reading.offset);
  }
  assert.ok(longest < 200, `read again ${longest} characters at most`);
});

// A list or a table is one block however long it is. Read again whole at every piece, one of 40 KB in pieces of 4
// characters cost seconds.
test('a long list or table is read again only from its last items or rows', () => {
  const lines = (line: (index: number) => string) => Array.from({ length: 200 }, (_, index) => line(index)).join('\n');
  const answers = {
    bullets: lines((index) => `- Book ${index} by [its author](https://example.com/${index})`),
    steps: lines((index) => `${index + 1}. Step ${index}\n   - a detail\n\n     and a paragraph`),
    table: `| Book | Price |\n|---|---|\n${lines((index) => `| [Book ${index}](https://example.com/${index}) | 12 |`)}`,
  };
  for (const [kind, answer] of Object.entries(answers)) {
    let reading: AnswerReading | undefined;
    let longest = 0;
    for (let end = 4; end <= answer.length; end += 4) {
      reading = readAnswer(answer.slice(0, end), true, reading);
      longest = Math.max(longest, end - reading.offset);
    }
    assert.ok(longest < 250, `${kind}: read again ${longest} characters at most`);
  }
});

test('a text that does not continue the one read before is read whole, as a new answer', () => {
  const first = readAnswer('First answer.\n\n- one\n- two\n\nMore words\n', true);
  const second = readAnswer('Second', true, first);
  assert.deepEqual(second.blocks, [{ kind: 'paragraph', runs: [{ kind: 'text', text: 'Second' }] }]);
  assert.deepEqual(readAnswer('', true, first).blocks, []);
});

test('the reader keeps a block it drew while the links it allows stay the same', () => {
  const read = createAnswerReader();
  const allowed = (href: string) => href.startsWith('https://example.com/');
  const text = 'See [a](https://example.com/a).\n\nAnd [b](https://evil.example/b).\n\nNext\n\nand ';
  const first = read(text, true, allowed);
  const second = read(`${text}more`, true, allowed);
  assert.equal(second[0], first[0]);
  // The block with a refused link is checked again.
  assert.notEqual(second[1], first[1]);
  assert.deepEqual(second, keepAllowedLinks(answerBlocks(`${text}more`, true), allowed));
  assert.ok(JSON.stringify(second).includes('"href":"https://example.com/a"'));
  assert.ok(!JSON.stringify(second).includes('evil.example'));
  // Other rules for the links check the blocks again.
  const none = read(`${text}more`, true, () => false);
  assert.ok(!JSON.stringify(none).includes('"kind":"link"'));
  assert.notEqual(none[0], first[0]);
});

test('the reader keeps the items and the rows it drew of the list or the table still being written', () => {
  const allowed = (href: string) => href.startsWith('https://example.com/');
  const texts = [
    '- [a](https://example.com/a)\n- [b](https://evil.example/b)\n- c\n- d\n- e\n- f',
    '| A |\n|---|\n| [a](https://example.com/a) |\n| [b](https://evil.example/b) |\n| c |\n| d |\n| e |\n| f',
  ];
  const parts = ([block]: AnswerBlock[]) => {
    assert.ok(block.kind === 'list' || block.kind === 'table');
    return block.kind === 'list' ? block.items : block.rows;
  };
  for (const text of texts) {
    const read = createAnswerReader();
    const first = parts(read(text, true, allowed));
    const second = parts(read(`${text}g`, true, allowed));
    // The one with the refused link is checked again, and the last three lines are read again.
    assert.deepEqual(first.map((part, at) => part === second[at]), [true, false, true, false, false, false]);
    assert.deepEqual(second, parts(keepAllowedLinks(answerBlocks(`${text}g`, true), allowed)));
  }
});

test('a block with a link the guard refused is checked again, since a tool may allow the link later', () => {
  const read = createAnswerReader();
  const returned = new Set<string>();
  const allowed = (href: string) => returned.has(href);
  const text = 'See [the menu](https://cafe.example/menu).\n\nNext\n\nand ';
  assert.ok(!JSON.stringify(read(text, true, allowed)[0]).includes('"kind":"link"'));
  returned.add('https://cafe.example/menu');
  assert.ok(JSON.stringify(read(`${text}more`, true, allowed)[0]).includes('"href":"https://cafe.example/menu"'));
});
