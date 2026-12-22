// The blocks of a streaming answer, read again only from where its text can still change. Each piece of the
// stream adds text at the end, and the reader only ever changes its last block: a line joins the paragraph, list,
// table, quotation or code block above it, or turns the paragraph above it into a heading or a table. A block
// that starts two lines or more above the last line has every line it holds, and the line after them, whole, so
// no piece can change the blocks before it. In a list, a line only ever changes the last outermost item, and in a
// table the last row, so no piece can change the items or the rows before one that starts there either. Each
// reading keeps those blocks, items and rows and reads the text again from there, so a piece costs the length of
// the answer's end instead of the whole answer, which made an answer of 40 KB in pieces of 4 characters cost
// seconds. A text that does not continue the one read before, such as a new answer in the same module, is read
// whole.

import { keepAllowedLinks, partOf, readLines } from './answerMarkdown.ts';
import type { AnswerBlock, GrowingBlock, ReadPart } from './answerMarkdown.ts';

/** A reading of an answer, and where the next reading of a longer text resumes. */
export interface AnswerReading {
  text: string;
  blocks: AnswerBlock[];
  // The blocks no later piece changes: `blocks` up to `settled`, made by the text up to `offset`.
  settled: number;
  // The list or the table after them, with the items or the rows no later piece changes, when the text at `offset`
  // goes on with it.
  growing?: GrowingBlock;
  offset: number;
  // Whether a blank line, or the start of the answer, comes right before `offset`.
  afterBlank: boolean;
}

const START: AnswerReading = { text: '', blocks: [], settled: 0, offset: 0, afterBlank: true };

// The line on its own. V8 keeps the whole text in memory behind a slice of 13 characters or more, so each item of a
// long list would keep the text of the piece it was last read in: 15 MB for a list of 40 KB.
function onItsOwn(line: string): string {
  return ` ${line}`.slice(1);
}

interface Lines {
  lines: string[];
  // Where each line starts in the text.
  offsets: number[];
}

// The lines of the text from `offset`, cut as `split(/\r?\n/)` cuts them.
function linesFrom(text: string, offset: number): Lines {
  const lines: string[] = [];
  const offsets: number[] = [];
  let start = offset;
  for (;;) {
    const end = text.indexOf('\n', start);
    if (end < 0) {
      lines.push(text.slice(start));
      offsets.push(start);
      return { lines, offsets };
    }
    lines.push(onItsOwn(text.slice(start, end > start && text[end - 1] === '\r' ? end - 1 : end)));
    offsets.push(start);
    start = end + 1;
  }
}

// Whether `text` starts with `before`. V8 compares two strings with `===` at memory speed, where `startsWith`
// reads one character at a time: 1.2 s over the 10,240 pieces of a 40 KB answer against 13 ms.
function continues(text: string, before: string): boolean {
  return text.length >= before.length && text.slice(0, before.length) === before;
}

/**
 * The blocks of `text`, the same as `answerBlocks(text, streaming)`. When `text` continues the text of
 * `previous`, the blocks `previous` settled are kept, as the same objects, and only the rest is read.
 */
export function readAnswer(text: string, streaming: boolean, previous?: AnswerReading): AnswerReading {
  const from = previous && continues(text, previous.text) ? previous : START;
  const { lines, offsets } = linesFrom(text, from.offset);
  const above = from.blocks.slice(0, from.settled);
  const { blocks, starts } = readLines({ lines, streaming, depth: 0 }, above, from.afterBlank, from.growing);
  const lastWhole = lines.length - 3;
  const next = starts.findLast((start) => start.line <= lastWhole);
  if (!next) {
    return { ...from, text, blocks };
  }
  const { line, afterBlank, settled, held } = next;
  const growing = held && partOf(blocks[settled] as GrowingBlock, held);
  return { text, blocks, settled, growing, offset: offsets[line], afterBlank };
}

export type AnswerReader = (text: string, streaming: boolean, allowed: (href: string) => boolean) => AnswerBlock[];

/**
 * A reader for one module's answer: each call reads the answer from where the call before left it, and gives
 * the blocks with the links `allowed` refuses turned into their words. A block no later piece changes is the same
 * object as in the call before, and so is each such item or row of the list or the table being written, so the
 * module does not draw them again.
 *
 * A block, an item or a row whose links `allowed` all allowed keeps that verdict while `allowed` is the same
 * function. The conversation's guard gives each conversation its own function, and what it allows only grows as the
 * visitor writes and tools answer, so a link it allowed stays allowed. One with a link it refused is checked again at
 * every call, since a tool's answer may allow that link later.
 */
export function createAnswerReader(): AnswerReader {
  let reading: AnswerReading | undefined;
  let checkedWith: ((href: string) => boolean) | undefined;
  // Each block, item and row whose links were all allowed, with what the module draws for it.
  let checked = new WeakMap<object, object>();
  let refusals = 0;
  const once: ReadPart = <Part extends object>(part: Part, read: (part: Part) => Part): Part => {
    const known = checked.get(part);
    if (known) {
      return known as Part;
    }
    const before = refusals;
    const shown = read(part);
    if (refusals === before) {
      checked.set(part, shown);
    }
    return shown;
  };
  return (text, streaming, allowed) => {
    reading = readAnswer(text, streaming, reading);
    if (allowed !== checkedWith) {
      checkedWith = allowed;
      checked = new WeakMap();
    }
    const counted = (href: string) => {
      const verdict = allowed(href);
      refusals += verdict ? 0 : 1;
      return verdict;
    };
    return reading.blocks.map((block) => once(block, (whole) => keepAllowedLinks([whole], counted, once)[0]));
  };
}
