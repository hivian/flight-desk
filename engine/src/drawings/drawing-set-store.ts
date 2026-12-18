import type { Drawing, DrawingSet } from '../../../shared/schemas.ts';
import type { Db } from '../db/database.ts';

type Row = { id: string; name: string; symbol: string; lastPrice: number | null; drawingsJson: string; savedAt: number };

const summaryOf = ({ drawingsJson, ...row }: Row): DrawingSet => ({ ...row, count: (JSON.parse(drawingsJson) as unknown[]).length });

// A stock's drawings saved under a name: the trader's own sets, common to both accounts as the drawings are. Saved
// under a name taken already, the set replaces the one that had it.
export function createDrawingSetStore(db: Db) {
  const insert = db.prepare(
    'INSERT INTO drawing_set (id, name, symbol, last_price, drawings_json, saved_at) VALUES (@id, @name, @symbol, @lastPrice, @drawingsJson, @savedAt)',
  );
  const deleteByName = db.prepare('DELETE FROM drawing_set WHERE name = ? COLLATE NOCASE');
  const deleteOne = db.prepare('DELETE FROM drawing_set WHERE id = ?');
  const selectAll = db.prepare<[], Row>(
    'SELECT id, name, symbol, last_price AS lastPrice, drawings_json AS drawingsJson, saved_at AS savedAt FROM drawing_set ORDER BY saved_at DESC',
  );
  const selectOne = db.prepare<[string], Row>('SELECT id, name, symbol, last_price AS lastPrice, drawings_json AS drawingsJson, saved_at AS savedAt FROM drawing_set WHERE id = ?');
  const replace = db.transaction((set: Omit<Row, 'drawingsJson'> & { drawings: Drawing[] }) => {
    deleteByName.run(set.name);
    insert.run({ ...set, drawingsJson: JSON.stringify(set.drawings) });
  });
  return {
    list: (): DrawingSet[] => selectAll.all().map(summaryOf),
    save: (set: { id: string; name: string; symbol: string; lastPrice: number | null; drawings: Drawing[] }, savedAt: number): DrawingSet => {
      replace({ ...set, savedAt });
      return { id: set.id, name: set.name, symbol: set.symbol, lastPrice: set.lastPrice, savedAt, count: set.drawings.length };
    },
    drawingsOf: (id: string): { set: DrawingSet; drawings: Drawing[] } | null => {
      const row = selectOne.get(id);
      return row ? { set: summaryOf(row), drawings: JSON.parse(row.drawingsJson) as Drawing[] } : null;
    },
    remove: (id: string) => deleteOne.run(id),
  };
}
