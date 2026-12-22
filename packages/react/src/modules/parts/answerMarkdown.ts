// The answer's text as the blocks a module draws: paragraphs, headings, bulleted or numbered lists nested as
// CommonMark nests them (answerList.ts), each made of inline runs (answerInline.ts), fenced code blocks, dividers,
// GFM pipe tables (tableMarkdown.ts) and quotations. Models write light Markdown even when asked for plain text, so
// the module shows it as formatting.
// A line of three dashes, asterisks or underscores or more, spaced or not, is the divider a model writes between
// sections, and a line of `=` or `-` right under a paragraph turns that paragraph into a heading, as CommonMark
// reads both. A code block shows the lines received so far as soon as its fence opens. A link the
// conversation's guards do not allow stays as its words.
//
// A quotation is the run of lines that start with `>`. Its lines, without that mark, are read as an answer of
// their own, so a quotation holds paragraphs, lists, tables, code and quotations, down to QUOTE_DEPTH levels:
// deeper marks stay text, and every level reads its lines once more, so a line of marks costs a few readings
// at most. The line after a quotation that has no `>` starts a block of its own. A table or a quotation
// that has not arrived whole is drawn from the lines received so far, and what could be the start of its
// marks waits (a bare `>` draws nothing, a delimiter row of a table that is not whole waits for the rest of
// it, and a last line that starts with a pipe waits for the delimiter row that would make it a table's header),
// so the visitor never sees the marks themselves.

import { inlineRuns, joinLine } from './answerInline.ts';
import type { InlineRun } from './answerInline.ts';
import { addItemLine, addListItem, listItem } from './answerList.ts';
import type { OpenItem } from './answerList.ts';
import { openingAt, rowOf, waitsForTable } from './tableMarkdown.ts';
import type { TableAlign } from './tableMarkdown.ts';
import { firstStrongDirection, runsText, withDirection } from './textDirection.ts';

/** A list item: its words, and the blocks written under them, the lists nested in it and the paragraphs after them. */
export interface ListItem {
  runs: InlineRun[];
  blocks?: AnswerBlock[];
}

export type AnswerBlock =
  | { kind: 'paragraph'; runs: InlineRun[] }
  | { kind: 'heading'; runs: InlineRun[] }
  // A list's direction is that of the text above it, or of its own first letter (listDirection).
  | { kind: 'list'; ordered: boolean; start?: number; items: ListItem[]; dir?: 'rtl' | 'ltr' }
  | { kind: 'code'; language: string; text: string }
  | { kind: 'rule' }
  // The direction is that of the first letter of the table or the quotation, where it has one.
  // `lastRowCells` counts the cells the last row holds before it is padded: the last of them is being written.
  | {
    kind: 'table'; align: TableAlign[]; header: InlineRun[][]; rows: InlineRun[][][]; lastRowCells: number;
    dir?: 'rtl' | 'ltr';
  }
  | { kind: 'quote'; blocks: AnswerBlock[]; dir?: 'rtl' | 'ltr' };

// The `s` flag lets a heading's words and a fence's info hold a lone `\r` or a line separator: without it `(.*)$`
// failed on one at the end of a line and tried again from every split of the spaces or marks before it, 90 ms on a
// line of 16,000 of them.
const HEADING = /^\s*#{1,6}\s+(.*)$/s;
// A divider, as CommonMark reads one (a thematic break): three or more of the same mark, with spaces between
// them or not, indented by three spaces at most. It is read before a list item, since `* * *` and `- - -`
// start as bullets.
const RULE = /^ {0,3}([-*_])(?:[ \t]*\1){2,}[ \t]*$/;
// A line of `=` or of `-` with no space between them, right under a paragraph, makes that paragraph a
// heading (a setext heading in CommonMark). It is read before the divider, since CommonMark gives `---`
// under a paragraph to the heading.
const UNDERLINE = /^ {0,3}(?:=+|-+)[ \t]*$/;
// A fence of three backticks or tildes or more opens a code block, the first word after it naming the
// code's language. A backtick fence's line holds no other backtick, as in CommonMark.
const FENCE = /^([ \t]*)(\x60{3,}|~{3,})(.*)$/s;
const PARTIAL_FENCE = /^[ \t]*(\x60{1,2}|~{1,2})$/;
const PARTIAL_RULE = /^ {0,3}([-*_])(?:[ \t]*\1)?[ \t]*$/;
const QUOTE = /^ {0,3}>/;
// A line that starts with a pipe, which may be the header row of a table whose delimiter row has not arrived.
const TABLE_ROW = /^ {0,3}\|/;
const QUOTE_MARK = /^ {0,3}> ?/;
const QUOTE_DEPTH = 4;

// A heading's words without their closing run of `#` after a space, as in CommonMark: `## Shipping ##` reads
// `Shipping`, while `### C# tips` and `## Issue #42` keep theirs. The run is read back from the end of the line,
// once: a pattern with an optional closing run after a lazy text, `(.*?)(?:\s+#+)?\s*$`, tried every split of a
// run of spaces and took 6 to 10 s on a heading line of 16,000 spaces, which a streaming answer reads again at
// every piece.
function withoutClosingHashes(text: string): string {
  const words = text.trimEnd();
  let end = words.length;
  while (end > 0 && words[end - 1] === '#') {
    end -= 1;
  }
  return end === 0 || words[end - 1] === ' ' || words[end - 1] === '\t' ? words.slice(0, end).trimEnd() : words;
}

// Adds a line to the blocks read so far: an underline turns the paragraph right above it into a heading,
// a list item joins the list above it or a list inside one of its items (answerList.ts), a heading and a divider
// stand alone, a line that belongs to a list item above it joins that item, and other lines join the paragraph
// above them until a blank line ends it. `above` is the line right above, whose closing backslash is a hard line
// break when this line joins its paragraph or item (joinLine in answerInline.ts).
function addLine(state: LinesState, line: string, above: string): void {
  const { blocks, afterBlank } = state;
  const last = blocks.at(-1);
  const inParagraph = last?.kind === 'paragraph' && !afterBlank;
  if (inParagraph && UNDERLINE.test(line)) {
    blocks[blocks.length - 1] = { kind: 'heading', runs: last.runs };
    return;
  }
  if (RULE.test(line)) {
    blocks.push({ kind: 'rule' });
    return;
  }
  const item = listItem(line);
  if (item) {
    state.open = addListItem(blocks, state.open, item);
    return;
  }
  const heading = HEADING.exec(line);
  if (heading) {
    blocks.push({ kind: 'heading', runs: inlineRuns(withoutClosingHashes(heading[1])) });
    return;
  }
  const open = addItemLine(blocks, state.open, { text: line, above, afterBlank });
  if (open) {
    state.open = open;
    return;
  }
  if (inParagraph) {
    joinLine(last.runs, above, line);
    return;
  }
  blocks.push({ kind: 'paragraph', runs: inlineRuns(line) });
}

/** Gives `read(part)`, or what it gave for the same item of a list or the same row of a table before. */
export type ReadPart = <Part extends object>(part: Part, read: (part: Part) => Part) => Part;

// The blocks with every link the guards do not allow turned back into its words, inside bold and
// italic text too. The words keep their own bold, italic and code. A link's words go through the same check,
// so the result holds whatever reading made the blocks. The cells of a table and the blocks of a quotation go
// through it as a paragraph does. A streaming answer passes `once`, so the items and the rows above the last lines
// are not checked again at every piece (createAnswerReader in answerReading.ts).
export function keepAllowedLinks(
  blocks: AnswerBlock[], allowed: (href: string) => boolean, once: ReadPart = (part, read) => read(part),
): AnswerBlock[] {
  const runs = (items: InlineRun[]): InlineRun[] => items.flatMap((run): InlineRun[] => {
    if (run.kind === 'strong' || run.kind === 'em' || (run.kind === 'link' && allowed(run.href))) {
      return [{ ...run, runs: runs(run.runs) }];
    }
    return run.kind === 'link' ? runs(run.runs) : [run];
  });
  const row = (cells: InlineRun[][]): InlineRun[][] => cells.map(runs);
  const item = ({ runs: words, blocks: inner }: ListItem): ListItem => ({
    runs: runs(words), ...(inner ? { blocks: keepAllowedLinks(inner, allowed) } : {}),
  });
  return blocks.map((block): AnswerBlock => {
    switch (block.kind) {
      case 'code':
      case 'rule':
        return block;
      case 'list':
        return { ...block, items: block.items.map((one) => once(one, item)) };
      case 'table':
        return { ...block, header: row(block.header), rows: block.rows.map((one) => once(one, row)) };
      case 'quote':
        return { ...block, blocks: keepAllowedLinks(block.blocks, allowed) };
      default:
        return { ...block, runs: runs(block.runs) };
    }
  });
}

type CodeBlock = Extract<AnswerBlock, { kind: 'code' }>;

interface OpenCode {
  block: CodeBlock;
  marks: string;
  indent: number;
  lines: string[];
}

// Opens a code block on a fence line, after the blocks read so far.
function openCode(line: string, blocks: AnswerBlock[]): OpenCode | null {
  const fence = FENCE.exec(line);
  if (!fence) {
    return null;
  }
  const [, indent, marks, info] = fence;
  if (marks.startsWith('\x60') && info.includes('\x60')) {
    return null;
  }
  const block: CodeBlock = { kind: 'code', language: info.trim().split(/\s+/)[0], text: '' };
  blocks.push(block);
  return { block, marks, indent: indent.length, lines: [] };
}

// Adds a line to an open code block, or closes it on a fence of the same mark at least as long. Each
// line loses the fence's own indentation, so a block written under a list item keeps only its own. The block's
// text is joined once, when it closes or the answer ends (closeCode), since joining it at each line made a long
// block cost the square of its length.
function addCodeLine(code: OpenCode, line: string): OpenCode | null {
  const mark = line.trim();
  if (mark.length >= code.marks.length && [...mark].every((char) => char === code.marks[0])) {
    closeCode(code);
    return null;
  }
  const indent = Math.min(line.length - line.trimStart().length, code.indent);
  code.lines.push(line.slice(indent));
  return code;
}

function closeCode(code: OpenCode): void {
  code.block.text = code.lines.join('\n').trimEnd();
}

// A line that opens a block of its own, so it ends the table above it.
function opensBlock(line: string): boolean {
  return FENCE.test(line) || QUOTE.test(line) || HEADING.test(line) || RULE.test(line) || listItem(line) !== null;
}

type TableBlock = Extract<AnswerBlock, { kind: 'table' }>;

// Adds the table that opens at `lines[at]`, if one does, and returns it. It takes its header and its delimiter
// row, and the lines after them join it as rows (addRow).
function addTable(blocks: AnswerBlock[], lines: string[], at: number): TableBlock | null {
  const opening = opensBlock(lines[at]) ? null : openingAt(lines, at);
  if (!opening) {
    return null;
  }
  const { align, header } = opening;
  const table: TableBlock = withDirection({
    kind: 'table', align, header: header.map(inlineRuns), rows: [], lastRowCells: 0,
  });
  blocks.push(table);
  return table;
}

// Adds a line to the table right above it and returns whether it is a row: a line with a pipe that opens no other
// block. A table that has no direction yet takes that of the first row with a letter.
function addRow(table: TableBlock, line: string): boolean {
  const row = opensBlock(line) ? null : rowOf(line, table.align.length);
  if (!row) {
    return false;
  }
  const cells = row.cells.map(inlineRuns);
  table.rows.push(cells);
  table.lastRowCells = row.written;
  const dir = table.dir ?? firstStrongDirection(cells.map(runsText).join(' '));
  if (dir) {
    table.dir = dir;
  }
  return true;
}

interface Reading {
  lines: string[];
  streaming: boolean;
  depth: number;
}

// Adds the quotation that starts at `lines[at]`, if one does, and returns the lines it took. Its lines are
// read again without their marks. Only a quotation at the end of the text may be the answer's streaming end.
function addQuote(blocks: AnswerBlock[], { lines, streaming, depth }: Reading, at: number): number {
  if (depth >= QUOTE_DEPTH || !QUOTE.test(lines[at])) {
    return 0;
  }
  let end = at + 1;
  while (end < lines.length && QUOTE.test(lines[end])) {
    end += 1;
  }
  const quoted = lines.slice(at, end).map((line) => line.replace(QUOTE_MARK, ''));
  const inner = readBlocks({ lines: quoted, streaming: streaming && end === lines.length, depth: depth + 1 });
  if (inner.length > 0) {
    blocks.push(withDirection({ kind: 'quote', blocks: inner }));
  }
  return end - at;
}

// Whether the last line may be the start of a fence (one or two backticks or tildes), of a divider or a
// heading's underline (one or two dashes, asterisks or underscores), or of a table's marks.
function endsInPartialMark(lines: string[]): boolean {
  const last = lines.at(-1) ?? '';
  return PARTIAL_FENCE.test(last) || PARTIAL_RULE.test(last) || waitsForTable(lines);
}

/** A block that grows by an item or a row, and so may be read again from its last ones. */
export type GrowingBlock = Extract<AnswerBlock, { kind: 'list' | 'table' }>;

/** What a list or a table held before one of its lines: how many items or rows, and its direction. */
interface Held {
  size: number;
  dir?: 'rtl' | 'ltr';
}

function heldBy(block: AnswerBlock | undefined): Held | undefined {
  if (block?.kind !== 'list' && block?.kind !== 'table') {
    return undefined;
  }
  return { size: (block.kind === 'list' ? block.items : block.rows).length, dir: block.dir };
}

/** A copy of a list or a table as it was when it held `held`, which a reading may add to. */
export function partOf(block: GrowingBlock, held = heldBy(block)): GrowingBlock {
  const part = block.kind === 'list'
    ? { ...block, items: block.items.slice(0, held?.size) }
    : { ...block, rows: block.rows.slice(0, held?.size) };
  if (!held?.dir) {
    delete part.dir;
  }
  return part;
}

/** A line a later reading may start from: one that opens a block, an outermost item of a list or a row of a table. */
export interface ReadingStart {
  line: number;
  // Whether a blank line, or the start of the text, came right before the line.
  afterBlank: boolean;
  // How many blocks end before the line, and what the list or the table after them held, for one of its lines.
  settled: number;
  held?: Held;
}

interface LinesState {
  reading: Reading;
  blocks: AnswerBlock[];
  afterBlank: boolean;
  code: OpenCode | null;
  // The table right above, which the next line may add a row to.
  table: TableBlock | null;
  // The list items a line may still join (answerList.ts).
  open: OpenItem[];
}

// Reads the line at `at` into the blocks and returns how many lines it took. A quotation takes the lines that
// follow it too, and a table's header its delimiter row. A line that starts with a pipe at the end of a streaming
// answer waits.
function readLine(state: LinesState, at: number): number {
  const { lines, streaming } = state.reading;
  const line = lines[at];
  if (state.code) {
    state.code = addCodeLine(state.code, line);
    return 1;
  }
  if (state.table && addRow(state.table, line)) {
    return 1;
  }
  state.table = null;
  state.code = openCode(line, state.blocks);
  if (state.code) {
    return 1;
  }
  if (!line.trim()) {
    state.afterBlank = true;
    return 1;
  }
  const quoted = addQuote(state.blocks, state.reading, at);
  state.table = quoted === 0 ? addTable(state.blocks, lines, at) : null;
  const taken = state.table ? 2 : quoted;
  if (taken === 0 && streaming && at === lines.length - 1 && TABLE_ROW.test(line)) {
    return 1;
  }
  if (taken === 0) {
    addLine(state, line, lines[at - 1] ?? '');
  }
  state.afterBlank = false;
  return Math.max(taken, 1);
}

/** The blocks read from `lines`, after the blocks `above` that the lines before them made, and where to read again. */
export interface LinesReading {
  blocks: AnswerBlock[];
  starts: ReadingStart[];
}

/**
 * Reads `lines` after the blocks `above`, which the reading leaves as they are: the first line starts a block, or
 * adds an item or a row to the list or the table `growing`, and `afterBlank` says whether a blank line came before
 * it. A reading of the whole text has no blocks above.
 */
export function readLines(
  reading: Reading, above: AnswerBlock[] = [], afterBlank = true, growing?: GrowingBlock,
): LinesReading {
  const { streaming } = reading;
  const lines = streaming && endsInPartialMark(reading.lines) ? reading.lines.slice(0, -1) : reading.lines;
  const grown = growing && partOf(growing);
  const state: LinesState = {
    reading: { ...reading, lines }, blocks: grown ? [...above, grown] : [...above], afterBlank, code: null,
    table: grown?.kind === 'table' ? grown : null, open: [],
  };
  const starts: ReadingStart[] = [];
  for (let at = 0; at < lines.length;) {
    const count = state.blocks.length;
    const last = state.blocks.at(-1);
    const held = heldBy(last);
    const start = { line: at, afterBlank: state.afterBlank };
    at += readLine(state, at);
    if (state.blocks.length > count) {
      starts.push({ ...start, settled: count });
    } else if (held && heldBy(last)?.size !== held.size) {
      starts.push({ ...start, settled: count - 1, held });
    }
  }
  if (state.code) {
    closeCode(state.code);
  }
  return { blocks: state.blocks, starts };
}

function readBlocks(reading: Reading): AnswerBlock[] {
  return readLines(reading).blocks;
}

// The blocks of an answer. While it streams, a last line that may be the start of a mark waits for the next
// piece (endsInPartialMark), and so does a last line that starts with a pipe outside a table, which may be the
// header row of a table whose delimiter row is still to come, so the visitor never sees the marks themselves.
// A streaming answer is read through readAnswer (answerReading.ts), which reads only its end again.
export function answerBlocks(text: string, streaming = false): AnswerBlock[] {
  return readBlocks({ lines: text.split(/\r?\n/), streaming, depth: 0 });
}
