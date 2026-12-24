import type { Drawing } from '../../../shared/schemas.ts';
import type { Db } from '../db/database.ts';

type Row = Omit<Drawing, 'points' | 'style' | 'pane' | 'name' | 'hidden' | 'locked' | 'set' | 'dash' | 'waiting'> & { dash: Drawing['dash'] | null; pointsJson: string; styleJson: string | null; pane: string | null; name: string | null; hidden: number; locked: number; setId: string | null; spoken: number };

// What Hermes made to show what he was saying: on the chart, or waiting for the trader to show it. 0: anything else.
const SPOKEN = { shown: 1, waiting: 2 } as const;

export function createDrawingStore(db: Db) {
  const upsert = db.prepare(
    `INSERT INTO chart_drawing (id, symbol, tool, points_json, text, style_json, pane, name, hidden, locked, dash, set_id, spoken, updated_at)
     VALUES (@id, @symbol, @tool, @pointsJson, @text, @styleJson, @pane, @name, @hidden, @locked, @dash, @setId, @spoken, @updatedAt)
     ON CONFLICT (id) DO UPDATE SET points_json = excluded.points_json, text = excluded.text, style_json = excluded.style_json, pane = excluded.pane,
       name = excluded.name, hidden = excluded.hidden, locked = excluded.locked, dash = excluded.dash, set_id = coalesce(excluded.set_id, chart_drawing.set_id), spoken = excluded.spoken, updated_at = excluded.updated_at`,
  );
  const selectBySymbol = db.prepare<[string], Row>(
    'SELECT id, symbol, tool, points_json AS pointsJson, text, style_json AS styleJson, pane, name, hidden, locked, dash, set_id AS setId, spoken FROM chart_drawing WHERE symbol = ? ORDER BY updated_at',
  );
  const deleteOne = db.prepare('DELETE FROM chart_drawing WHERE id = ?');
  const selectOfSets = db.prepare<[string], { id: string }>('SELECT id FROM chart_drawing WHERE symbol = ? AND set_id IS NOT NULL');
  const deleteOfSets = db.prepare('DELETE FROM chart_drawing WHERE symbol = ? AND set_id IS NOT NULL');
  const selectSpoken = db.prepare<[string], { id: string }>('SELECT id FROM chart_drawing WHERE symbol = ? AND spoken > 0');
  const deleteSpoken = db.prepare('DELETE FROM chart_drawing WHERE symbol = ? AND spoken > 0');
  const showWaiting = db.prepare(`UPDATE chart_drawing SET spoken = ${SPOKEN.shown} WHERE symbol = ? AND spoken = ${SPOKEN.waiting}`);
  const deleteBySymbol = db.prepare('DELETE FROM chart_drawing WHERE symbol = ?');

  return {
    // `spoken`: Hermes made it to show what he was saying. Saved again by the page, the trader has worked on it: it is his.
    save: ({ points, style, pane, name, hidden, locked, dash, set, waiting: _was, ...drawing }: Drawing, updatedAt: number, spoken?: keyof typeof SPOKEN) =>
      upsert.run({ ...drawing, pointsJson: JSON.stringify(points), styleJson: style ? JSON.stringify(style) : null, pane: pane ?? null, name: name || null, hidden: hidden ? 1 : 0, locked: locked ? 1 : 0, dash: dash ?? null, setId: set ?? null, spoken: spoken ? SPOKEN[spoken] : 0, updatedAt }),
    forSymbol: (symbol: string): Drawing[] =>
      selectBySymbol.all(symbol).map(({ pointsJson, styleJson, pane, name, hidden, locked, dash, setId, spoken, ...row }) => ({
        ...row,
        points: JSON.parse(pointsJson),
        ...(styleJson ? { style: JSON.parse(styleJson) } : {}),
        ...(pane ? { pane } : {}),
        ...(name ? { name } : {}),
        ...(hidden ? { hidden: true } : {}),
        ...(locked ? { locked: true } : {}),
        ...(dash ? { dash } : {}),
        ...(setId ? { set: setId } : {}),
        ...(spoken === SPOKEN.waiting ? { waiting: true } : {}),
      })),
    remove: (id: string) => deleteOne.run(id),
    // The drawings a set left on the stock, taken away before another set lands: their ids, for the page to drop.
    removeOfSets: (symbol: string): string[] => {
      const ids = selectOfSets.all(symbol).map((row) => row.id);
      deleteOfSets.run(symbol);
      return ids;
    },
    spokenOn: (symbol: string): string[] => selectSpoken.all(symbol).map((row) => row.id),
    // Shown by the trader: on the chart from then on, on every page.
    showWaiting: (symbol: string) => showWaiting.run(symbol),
    clearSpoken: (symbol: string) => deleteSpoken.run(symbol),
    clear: (symbol: string) => deleteBySymbol.run(symbol),
  };
}
