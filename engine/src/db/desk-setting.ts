import type { z } from 'zod';
import type { Db } from './database.ts';

// One document of the desk's settings, read through its schema. A stored document the schema refuses is an error,
// never a silent return to the defaults: the next write would erase what it holds.
export function deskSetting<T extends z.ZodType>(db: Db, key: string, schema: T) {
  const select = db.prepare<[string], { json: string }>('SELECT value_json AS json FROM desk_setting WHERE key = ?');
  const upsert = db.prepare('INSERT INTO desk_setting (key, value_json) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value_json = excluded.value_json');
  return {
    read(): z.output<T> | null {
      const row = select.get(key);
      return row ? schema.parse(JSON.parse(row.json)) : null;
    },
    write: (value: z.output<T>) => upsert.run(key, JSON.stringify(value)),
  };
}
