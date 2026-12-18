import { createHash, randomUUID } from 'node:crypto';
import type { StatementBroker } from '../../../shared/schemas.ts';
import type { Db } from '../db/database.ts';
import { parseFortuneoFile, toStandard } from './fortuneo-statement.ts';

// The statements imported, by broker, each in the desk's format, in the lists' database, common to both accounts:
// the report is read from them each time. A statement already there (same content) is not kept twice.
export function createFortuneoStore(db: Db) {
  const insert = db.prepare('INSERT INTO fortuneo_file (id, broker, name, sha256, content, imported_at) VALUES (?, ?, ?, ?, ?, ?)');
  const known = db.prepare<[string, string], { id: string }>('SELECT id FROM fortuneo_file WHERE broker = ? AND sha256 = ?');
  const all = db.prepare<[string], { id: string; name: string; content: string; importedAt: number }>('SELECT id, name, content, imported_at AS importedAt FROM fortuneo_file WHERE broker = ? ORDER BY imported_at, rowid');
  const every = db.prepare<[], { id: string; content: string }>('SELECT id, content FROM fortuneo_file');
  const rewrite = db.prepare('UPDATE fortuneo_file SET content = ?, sha256 = ? WHERE id = ?');
  const remove = db.prepare('DELETE FROM fortuneo_file WHERE id = ? AND broker = ?');
  const sha256 = (content: string) => createHash('sha256').update(content).digest('hex');

  // The statements kept as the broker wrote them, before the desk had its format: turned into it once.
  for (const file of every.all()) {
    const parsed = parseFortuneoFile(file.content);
    if (parsed.kind === 'standard' || parsed.kind === 'unknown') continue;
    const standard = toStandard(parsed.titres, parsed.cash);
    rewrite.run(standard, sha256(standard), file.id);
  }

  return {
    all: (broker: StatementBroker) => all.all(broker),
    add(broker: StatementBroker, name: string, content: string, at: number): { id: string; added: boolean } {
      const hash = sha256(content);
      const already = known.get(broker, hash);
      if (already) return { id: already.id, added: false };
      const id = randomUUID();
      insert.run(id, broker, name, hash, content, at);
      return { id, added: true };
    },
    remove: (broker: StatementBroker, id: string) => remove.run(id, broker).changes > 0,
  };
}
export type FortuneoStore = ReturnType<typeof createFortuneoStore>;
