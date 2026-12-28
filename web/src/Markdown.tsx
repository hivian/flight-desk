import type { ReactNode } from 'react';
import { DETAIL_HEADING, HEADING_LINE } from '../../shared/analysis-record.ts';
import type { AnalysisBias } from '../../shared/schemas.ts';
import { t } from '../../shared/text.ts';

export const BIAS_CLASS: Record<AnalysisBias, string> = { haussier: 'text-good', baissier: 'text-critical', neutre: 'text-ink-2' };

// Hermes writes Markdown: its headings, lists, paragraphs and bold, nothing else. The desk reads it the way the analyst
// skill shapes it: the verdict first, in ink; a "Levels" list as a column of prices with what each one is; the
// scenarios in the colour of their side; and all the technical reading under a "Detail" heading, folded until the
// trader wants it.
const inline = (text: string) =>
  text.split(/(\*\*[^*]+\*\*)/g).map((part, i) => (part.startsWith('**') && part.endsWith('**') && part.length > 4 ? <strong key={i}>{part.slice(2, -2)}</strong> : part));

// "112.93 — low of C" or "152.2–162.8 — target" : a price or a range, a dash, what it is.
const LEVEL_ITEM = /^(\d[\d\s .,]*(?:\s?[–-]\s?\d[\d\s .,]*)?)\s+[—–:-]\s+(.+)$/u;
const SCENARIO_ITEM = /^\*{0,2}(Haussier|Baissier|Bullish|Bearish)\*{0,2}\s*:\s*(.+)$/u;
const SCENARIO_BIAS: Record<string, AnalysisBias> = { Haussier: 'haussier', Baissier: 'baissier', Bullish: 'haussier', Bearish: 'baissier' };

// `number`: the item's own, in a numbered list.
type Item = { text: string; number: number | null };

function List({ items }: { items: Item[] }) {
  const levels = items.map(({ text }) => LEVEL_ITEM.exec(text));
  const numbered = items[0]!.number !== null;
  if (!numbered && levels.every(Boolean)) {
    return (
      <ul className="grid gap-1">
        {levels.map((level, i) => (
          <li key={i} className="flex gap-2">
            <span className="shrink-0 font-bold tabular-nums text-ink">{level![1]!.trim()}</span>
            <span>{inline(level![2]!)}</span>
          </li>
        ))}
      </ul>
    );
  }
  const Tag = numbered ? 'ol' : 'ul';
  return (
    <Tag className={`grid gap-1 ${numbered ? 'list-decimal pl-6' : 'list-disc pl-4'}`}>
      {items.map(({ text, number }, i) => {
        const scenario = SCENARIO_ITEM.exec(text);
        return (
          <li key={i} value={number ?? undefined}>
            {scenario ? (
              <>
                <span className={`font-bold ${BIAS_CLASS[SCENARIO_BIAS[scenario[1]!]!]}`}>{t('{label}:', { label: scenario[1]! })}</span> {inline(scenario[2]!)}
              </>
            ) : (
              inline(text)
            )}
          </li>
        );
      })}
    </Tag>
  );
}

// `tone`: the colour of the text under the verdict.
export function Markdown({ text, tone = 'text-ink-2' }: { text: string; tone?: 'text-ink' | 'text-ink-2' }) {
  const main: ReactNode[] = [];
  const detail: ReactNode[] = [];
  let summary: string | null = null;
  let blocks = main;
  let items: Item[] = [];
  let key = 0;
  const flush = () => {
    if (items.length === 0) return;
    blocks.push(<List key={key++} items={items} />);
    items = [];
  };
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    const item = /^(?:[-*•]|(\d+)[.)])\s+(.*)$/.exec(trimmed);
    if (item) {
      const number = item[1] === undefined ? null : Number(item[1]);
      if (items.length > 0 && (items[0]!.number === null) !== (number === null)) flush();
      items.push({ text: item[2]!, number });
      continue;
    }
    flush();
    const heading = HEADING_LINE.exec(trimmed);
    if (heading) {
      if (summary === null && DETAIL_HEADING.test(heading[1]!)) {
        summary = heading[1]!.replaceAll('**', '');
        blocks = detail;
        continue;
      }
      blocks.push(
        <h3 key={key++} className="pt-1 font-bold text-ink">
          {inline(heading[1]!)}
        </h3>,
      );
    } else if (trimmed) {
      // The verdict, before any heading, in ink: the one paragraph to read.
      blocks.push(
        <p key={key++} className={blocks === main && main.length === 0 ? 'text-ink' : undefined}>
          {inline(trimmed)}
        </p>,
      );
    }
  }
  flush();
  return (
    <div className={`grid gap-2 ${tone}`}>
      {main}
      {summary !== null && (
        <details>
          <summary className="cursor-pointer text-2xs text-muted hover:text-ink max-desk:-my-3.5 max-desk:py-3.5">{summary}</summary>
          <div className="grid gap-2 pt-2">{detail}</div>
        </details>
      )}
    </div>
  );
}

