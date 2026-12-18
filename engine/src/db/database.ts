import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';
import Database from 'better-sqlite3';

const MIGRATIONS = new URL('./migrations/', import.meta.url);
const IN_MEMORY = ':memory:';
const MIGRATION_FILE = /^(\d+)-.+\.sql$/;

export type Db = Database.Database;

const OWNER_ONLY_DIR = 0o700;
const OWNER_ONLY_FILE = 0o600;

export function openDatabase(path: string): Db {
  if (path !== IN_MEMORY) mkdirSync(dirname(path), { recursive: true, mode: OWNER_ONLY_DIR });
  const db = new Database(path);
  db.pragma('journal_mode = WAL');
  // It holds route secrets and the Flex token: its owner alone reads it, journal files included.
  if (path !== IN_MEMORY) {
    chmodSync(dirname(path), OWNER_ONLY_DIR);
    for (const file of [path, `${path}-wal`, `${path}-shm`]) if (existsSync(file)) chmodSync(file, OWNER_ONLY_FILE);
  }
  db.pragma('foreign_keys = ON');
  migrate(db);
  return db;
}

function migrate(db: Db): void {
  const applied = db.pragma('user_version', { simple: true }) as number;
  const pending = readdirSync(MIGRATIONS)
    .flatMap((file) => {
      const match = MIGRATION_FILE.exec(file);
      return match ? [{ file, version: Number(match[1]) }] : [];
    })
    .filter(({ version }) => version > applied)
    .sort((a, b) => a.version - b.version);
  for (const { file, version } of pending) {
    db.transaction(() => {
      db.exec(readFileSync(new URL(file, MIGRATIONS), 'utf8'));
      db.pragma(`user_version = ${version}`);
    })();
  }
}
