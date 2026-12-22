// The lists of an answer, nested as CommonMark nests them: by the column an item's words start at, 2 under `- `,
// 3 under `1. ` and 4 under `10. `. A list item whose marker reaches the words of an item above it is written
// under that item, so it opens a list inside it or joins the list already there. An item that reaches no such
// column is an item of the outermost list. Models put a short list under a step or a category this way, and a
// numbered list read flat drew the steps after it with the wrong numbers.
//
// A line that is not an item joins an item too: right under it (a lazy continuation line in CommonMark), or after
// a blank line when indented to the column of the item's words. After a blank line, a line indented to the words of
// an outer item ends the lists inside it and goes on as a paragraph of that item. The columns of the open items
// belong to the reading, which rereads a list from one of its outermost items when the stream resumes, so they are
// never carried from a reading before.

import { inlineRuns, joinLine } from './answerInline.ts';
import type { AnswerBlock, ListItem } from './answerMarkdown.ts';
import { firstStrongDirection, listDirection, runsText } from './textDirection.ts';

type ListBlock = Extract<AnswerBlock, { kind: 'list' }>;

// The indentation, the marker, the spaces after it and the item's words. The `s` flag lets the words hold a lone
// `\r` or a line separator: without it `(.*)$` failed on one at the end of a line and tried again from every
// split of the spaces before it, 90 ms on a line of 16,000 spaces.
const ITEM = /^(\s*)([-*+•]|(\d+)[.)])(\s+)(.*)$/s;
const INDENT = /^\s*/;
const TAB_STOP = 4;
// Past four spaces after the marker, the item's words start one space after it, as in CommonMark, and the other
// spaces belong to the words.
const WIDEST_GAP = 4;

/** A line that opens a list item. */
export interface ListItemLine {
  ordered: boolean;
  number: number;
  text: string;
  // The column the item's marker starts at.
  indent: number;
  // The column the item's words start at.
  column: number;
}

/** An item a line may still join, outermost first, with the column its words start at. */
export interface OpenItem {
  list: ListBlock;
  item: ListItem;
  column: number;
}

// The columns `space` takes at the start of a line, a tab reaching the next multiple of four as in CommonMark.
function columnsOf(space: string): number {
  let columns = 0;
  for (const char of space) {
    columns = char === '\t' ? columns + TAB_STOP - (columns % TAB_STOP) : columns + 1;
  }
  return columns;
}

/** The list item `line` opens, or null. */
export function listItem(line: string): ListItemLine | null {
  const match = ITEM.exec(line);
  if (!match) {
    return null;
  }
  const [, lead, marker, digits, gap, text] = match;
  const indent = columnsOf(lead);
  const markerEnd = indent + marker.length;
  const gapColumns = columnsOf(lead + marker + gap) - markerEnd;
  return {
    ordered: digits !== undefined,
    number: digits === undefined ? 1 : Number(digits),
    text,
    indent,
    column: markerEnd + (gapColumns > WIDEST_GAP ? 1 : gapColumns),
  };
}

// The items still open in the list that ends `blocks`. A block read after that list closed them all.
function openIn(blocks: AnswerBlock[], open: OpenItem[]): OpenItem[] {
  return open[0]?.list === blocks.at(-1) ? open : [];
}

// How many of the open items a line whose text starts at `column` sits under: those whose words start at or
// before it. The columns grow from the outermost item in, so they are counted from the start.
function depthAt(open: OpenItem[], column: number): number {
  let depth = 0;
  while (depth < open.length && open[depth].column <= column) {
    depth += 1;
  }
  return depth;
}

// Adds an item to the list that ends `blocks` when that list has the same kind, else starts a list there, and
// returns the list. A numbered list keeps the number of its first item, so the steps a code block splits go on
// counting. A list that has no direction yet takes that of the first item with a letter. A new list written under
// an item reads the direction of the list around it (`around`) when no block above it in that item has one.
function addToList(blocks: AnswerBlock[], line: ListItemLine, item: ListItem, around?: ListBlock['dir']): ListBlock {
  const last = blocks.at(-1);
  if (last?.kind === 'list' && last.ordered === line.ordered) {
    last.items.push(item);
    const dir = last.dir ?? firstStrongDirection(runsText(item.runs));
    if (dir) {
      last.dir = dir;
    }
    return last;
  }
  const dir = listDirection(blocks, item.runs, around);
  const list: ListBlock = {
    kind: 'list', ordered: line.ordered, ...(line.ordered ? { start: line.number } : {}), items: [item],
    ...(dir ? { dir } : {}),
  };
  blocks.push(list);
  return list;
}

/**
 * Adds the item `line` opens to the blocks: inside the deepest open item whose words its marker reaches, or to the
 * outermost list. Returns the items open after it. A list written under an item takes the direction of the list
 * around it, so its bullets sit on the same side.
 */
export function addListItem(blocks: AnswerBlock[], open: OpenItem[], line: ListItemLine): OpenItem[] {
  const path = openIn(blocks, open);
  const depth = depthAt(path, line.indent);
  const item: ListItem = { runs: inlineRuns(line.text) };
  if (depth === 0) {
    return [{ list: addToList(blocks, line, item), item, column: line.column }];
  }
  const parent = path[depth - 1];
  const inner = parent.item.blocks ?? [];
  parent.item.blocks = inner;
  const list = addToList(inner, line, item, parent.list.dir);
  return [...path.slice(0, depth), { list, item, column: line.column }];
}

/** A line that opens no block of its own, as it is read under the list items still open. */
export interface PlainLine {
  text: string;
  // The line right above, whose closing backslash is a hard line break when this line joins its item.
  above: string;
  // Whether a blank line, or the start of the text, came right before it.
  afterBlank: boolean;
}

/**
 * Adds a line that opens no block of its own to the open item it belongs to, and returns the items open after it,
 * or null when it belongs to none. Right under an item, the line joins the deepest one. After a blank line, it
 * joins the deepest item whose words its indentation reaches: on a line of its own in that item's words, or in a
 * paragraph after the lists inside that item, which it closes.
 */
export function addItemLine(blocks: AnswerBlock[], open: OpenItem[], line: PlainLine): OpenItem[] | null {
  const path = openIn(blocks, open);
  const depth = line.afterBlank ? depthAt(path, columnsOf(INDENT.exec(line.text)?.[0] ?? '')) : path.length;
  if (depth === 0) {
    return null;
  }
  const { item } = path[depth - 1];
  const words = line.text.trim();
  const inner = item.blocks;
  const last = inner?.at(-1);
  if (!inner || !last) {
    joinLine(item.runs, line.above, words);
  } else if (last.kind === 'paragraph') {
    joinLine(last.runs, line.above, words);
  } else {
    inner.push({ kind: 'paragraph', runs: inlineRuns(words) });
  }
  return path.slice(0, depth);
}
