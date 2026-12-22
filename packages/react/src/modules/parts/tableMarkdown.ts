// The GFM pipe tables of an answer, read as text: which two lines open a table, the cells of a row, each
// column's alignment and the body rows that follow. The cells stay text here, since turning them into inline
// runs is answerMarkdown.ts's work, which also decides which other blocks end a table.
//
// A table opens where a line holding a pipe is followed by a delimiter row of as many cells, each of dashes
// with a colon at either end or both. The delimiter row holds a pipe too, so `Title` over `---` stays the
// heading CommonMark reads, and `---` alone stays a divider. A table may interrupt the paragraph above it.
// Every line is read once, from its start to its end: a cell ends at a pipe that no backslash escapes and
// that no closed code span holds, and a code span's closing run of backticks is found through a list of the
// runs of the line, so a line of unclosed backticks costs no more than a line of text.

export type TableAlign = 'left' | 'center' | 'right' | null;

export interface TableOpening {
  align: TableAlign[];
  header: string[];
}

export interface TableRow {
  // As many cells as the header: a short row is padded, a long one cut.
  cells: string[];
  // How many cells the row holds before it is padded, at most the header's: while the answer streams, the last of
  // them is the cell being written.
  written: number;
}

const DELIMITER_CELL = /^(:)?-+(:)?$/;
// What a delimiter row that has not fully arrived holds: pipes, colons, dashes and spaces, and a pipe.
const DELIMITER_CHARACTERS = /^[ \t|:-]+$/;

// The start index of each run of backticks, by the run's length: the runs that may close a code span. A
// backslash is a character like any other inside a code span, as CommonMark reads it, so `C:\Users\` closes
// with the backtick after its last backslash. A backslash outside a span is read by splitRow, which keeps an
// escaped backtick from opening one.
function backtickRuns(text: string): Map<number, number[]> {
  const runs = new Map<number, number[]>();
  let at = 0;
  while (at < text.length) {
    if (text[at] === '\x60') {
      let end = at;
      while (text[end] === '\x60') {
        end += 1;
      }
      const starts = runs.get(end - at) ?? [];
      starts.push(at);
      runs.set(end - at, starts);
      at = end;
    } else {
      at += 1;
    }
  }
  return runs;
}

interface Scan {
  text: string;
  runs: Map<number, number[]>;
  // For each length of run, how many of its starts the scan has passed. The scan only moves forward, so each
  // start is passed once.
  passed: Map<number, number>;
}

// The end of the code span that opens at `at` with a run of `length` backticks, or -1 where no run of the
// same length closes it.
function spanEnd(scan: Scan, at: number, length: number): number {
  const starts = scan.runs.get(length) ?? [];
  let next = scan.passed.get(length) ?? 0;
  while (next < starts.length && starts[next] <= at) {
    next += 1;
  }
  scan.passed.set(length, next);
  return next < starts.length ? starts[next] + length : -1;
}

/**
 * The cells of a row, trimmed, without the pipes at the row's two ends. `\|` is a pipe inside a cell, and a
 * pipe inside a closed code span is no separator either.
 */
export function splitRow(line: string): string[] {
  const text = line.trim();
  const scan: Scan = { text, runs: backtickRuns(text), passed: new Map() };
  const cells: string[] = [];
  let cell = '';
  let at = 0;
  // Whether the last character the scan read ended a cell. The row's closing pipe is that one, and the raw text
  // alone can't tell it: `\\|` ends in `\|` and still closes the row, since the scan reads `\\` as one escape.
  let endsOnPipe = false;
  while (at < text.length) {
    const char = text[at];
    endsOnPipe = char === '|';
    if (char === '\\') {
      cell += text[at + 1] === '|' ? '|' : text.slice(at, at + 2);
      at += 2;
    } else if (char === '|') {
      cells.push(cell.trim());
      cell = '';
      at += 1;
    } else if (char === '\x60') {
      let length = 1;
      while (text[at + length] === '\x60') {
        length += 1;
      }
      const end = spanEnd(scan, at, length);
      const stop = end < 0 ? at + length : end;
      cell += text.slice(at, stop).replaceAll('\\|', '|');
      at = stop;
    } else {
      cell += char;
      at += 1;
    }
  }
  cells.push(cell.trim());
  if (text.startsWith('|')) {
    cells.shift();
  }
  if (endsOnPipe) {
    cells.pop();
  }
  return cells;
}

function alignOf(cell: string): TableAlign | undefined {
  const marks = DELIMITER_CELL.exec(cell);
  if (!marks) {
    return undefined;
  }
  if (marks[1] && marks[2]) {
    return 'center';
  }
  return (marks[1] && 'left') || (marks[2] && 'right') || null;
}

/** The alignment of each column a delimiter row names, or null where the line is no delimiter row. */
export function delimiterAlignments(line: string): TableAlign[] | null {
  if (!line.includes('|') || !DELIMITER_CHARACTERS.test(line)) {
    return null;
  }
  const align = splitRow(line).map(alignOf);
  return align.length > 0 && align.every((one) => one !== undefined) ? align as TableAlign[] : null;
}

/** The table that the header `lines[at]` and the delimiter row under it open, or null. */
export function openingAt(lines: string[], at: number): TableOpening | null {
  const header = lines[at];
  const delimiter = lines[at + 1];
  const align = header.includes('|') && delimiter !== undefined ? delimiterAlignments(delimiter) : null;
  const names = align ? splitRow(header) : [];
  return align && names.length === align.length ? { align, header: names } : null;
}

/** The body row `line` holds in a table of `width` columns, or null for a line without a pipe, which ends the table. */
export function rowOf(line: string, width: number): TableRow | null {
  if (!line.includes('|')) {
    return null;
  }
  const cells = splitRow(line);
  return {
    cells: Array.from({ length: width }, (_, column) => cells[column] ?? ''), written: Math.min(cells.length, width),
  };
}

/**
 * Whether the last line of a streaming answer is the start of a table's syntax rather than its content: a row
 * of pipes alone, or a delimiter row that is not yet whole, under a line with a pipe in it. It waits for the next
 * piece, so the visitor never sees the marks themselves.
 */
export function waitsForTable(lines: string[]): boolean {
  const last = lines.at(-1) ?? '';
  if (!last.includes('|') || !DELIMITER_CHARACTERS.test(last)) {
    return false;
  }
  if (!last.includes('-')) {
    return true;
  }
  const above = lines.at(-2) ?? '';
  const align = delimiterAlignments(last);
  return above.includes('|') && (!align || align.length !== splitRow(above).length);
}
