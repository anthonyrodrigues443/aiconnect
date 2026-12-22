// The answer as it streams: its light Markdown drawn as paragraphs, headings, lists, code blocks, dividers,
// tables and quotations, with the cyan caret at the end of the text while more is coming. Only the links the
// conversation's guards allow are drawn, and those to other sites open in a new tab. A safe answer that
// replaced what a guard stopped is marked, for the site's styles. Each piece of the stream reads the answer
// again only from its last blocks, or from the last items or rows of a list or a table (answerReading.ts), and
// the blocks, items and rows before them are not drawn again.

import { memo, useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { AnswerBlock, ListItem } from './answerMarkdown.ts';
import { createAnswerReader } from './answerReading.ts';
import { AnswerCode } from './AnswerCode.tsx';
import { Runs } from './AnswerRuns.tsx';
import { AnswerTable } from './AnswerTable.tsx';

type ListBlock = Extract<AnswerBlock, { kind: 'list' }>;

// A block keeps its object while it does not change and has no caret, so memo skips it.
const Block = memo(function Block({ block, caret }: { block: AnswerBlock; caret: ReactNode }) {
  if (block.kind === 'code') {
    return <AnswerCode language={block.language} text={block.text} caret={caret} />;
  }
  if (block.kind === 'rule') {
    return <><hr />{caret}</>;
  }
  if (block.kind === 'table') {
    const { align, header, rows, lastRowCells, dir } = block;
    return (
      <AnswerTable align={align} header={header} rows={rows} lastRowCells={lastRowCells} dir={dir} caret={caret} />
    );
  }
  if (block.kind === 'quote') {
    // The caret follows the last block of the quotation, where the answer is still being written.
    return (
      <blockquote dir={block.dir}>
        {block.blocks.map((inner, index) => (
          <Block key={index} block={inner} caret={index === block.blocks.length - 1 ? caret : null} />
        ))}
      </blockquote>
    );
  }
  if (block.kind === 'list') {
    return <AnswerList block={block} caret={caret} />;
  }
  const className = block.kind === 'heading' ? 'aic-answer-heading' : undefined;
  return <p className={className}><Runs runs={block.runs} caret={caret} /></p>;
});

// The list names one direction (listDirection in textDirection.ts), so its numbers or bullets stay in one column.
// An item's words sit in a bdi, which reads their own direction, so a Latin name in a Hebrew list keeps its
// punctuation at its end without moving that column. The lists and paragraphs written under an item's words are
// drawn inside the item, and the caret follows the last of them.
function AnswerList({ block, caret }: { block: ListBlock; caret: ReactNode }) {
  const items = block.items.map((item, index) => (
    <Item key={index} item={item} caret={index === block.items.length - 1 ? caret : null} />
  ));
  return block.ordered
    ? <ol dir={block.dir} start={block.start}>{items}</ol>
    : <ul dir={block.dir}>{items}</ul>;
}

// An item keeps its object as a block does, so memo skips the items above the last lines, which each piece reads again.
const Item = memo(function Item({ item: { runs, blocks }, caret }: { item: ListItem; caret: ReactNode }) {
  return (
    <li>
      <bdi><Runs runs={runs} caret={blocks ? null : caret} /></bdi>
      {blocks?.map((inner, at) => (
        <Block key={at} block={inner} caret={at === blocks.length - 1 ? caret : null} />
      ))}
    </li>
  );
});

export interface AnswerTextProps {
  text: string;
  streaming: boolean;
  linkAllowed: (href: string) => boolean;
  blocked?: boolean;
}

export function AnswerText({ text, streaming, linkAllowed, blocked }: AnswerTextProps) {
  // The reader keeps the blocks of the text it read last as a cache. The blocks it gives depend on the text alone,
  // so a new answer in the same module, as in the search bar, never shows a block of the one before.
  const [read] = useState(createAnswerReader);
  const blocks = useMemo(() => read(text, streaming, linkAllowed), [read, text, streaming, linkAllowed]);
  if (blocks.length === 0) {
    return null;
  }
  const caret = streaming ? <span className="aic-caret" aria-hidden="true" /> : null;
  return (
    <div className="aic-answer" data-blocked={blocked || undefined}>
      {blocks.map((block, index) => (
        <Block key={index} block={block} caret={index === blocks.length - 1 ? caret : null} />
      ))}
    </div>
  );
}
