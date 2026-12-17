import { DatabaseSync } from 'node:sqlite';
import { mkdirSync, copyFileSync } from 'node:fs';
import { dirname } from 'node:path';
import { MIGRATIONS } from './migrations.ts';
import { PLATFORM_NAMES } from '../integrations/registry-names.ts';

export type DB = DatabaseSync;

export function openDatabase(file: string): DB {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA busy_timeout = 5000;');
  migrate(db);
  seedPlatforms(db);
  return db;
}

export function migrate(db: DB): number {
  db.exec('CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)');
  const row = db.prepare('SELECT COALESCE(MAX(version),0) AS v FROM schema_migrations').get() as { v: number };
  let current = row.v;
  for (const m of MIGRATIONS) {
    if (m.version <= current) continue;
    db.exec('BEGIN');
    try {
      db.exec(m.sql);
      db.prepare('INSERT INTO schema_migrations(version,name,applied_at) VALUES (?,?,?)')
        .run(m.version, m.name, new Date().toISOString());
      db.exec('COMMIT');
      current = m.version;
    } catch (e) {
      db.exec('ROLLBACK');
      throw new Error(`Migration ${m.version} (${m.name}) failed: ${(e as Error).message}`);
    }
  }
  return current;
}

function seedPlatforms(db: DB): void {
  const ins = db.prepare('INSERT OR IGNORE INTO platforms(id,name) VALUES (?,?)');
  for (const [id, name] of Object.entries(PLATFORM_NAMES)) ins.run(id, name);
}

/** Consistent online backup using VACUUM INTO (safe while the DB is open). */
export function backupDatabase(db: DB, destFile: string): void {
  mkdirSync(dirname(destFile), { recursive: true });
  const escaped = destFile.replaceAll("'", "''");
  db.exec(`VACUUM INTO '${escaped}'`);
}

export function copyFileSafe(src: string, dest: string): void {
  copyFileSync(src, dest);
}

export function tx<T>(db: DB, fn: () => T): T {
  db.exec('BEGIN');
  try { const r = fn(); db.exec('COMMIT'); return r; }
  catch (e) { db.exec('ROLLBACK'); throw e; }
}
