import { DatabaseSync } from 'node:sqlite';
import { SCHEMA_SQL } from './schema';

export type Database = DatabaseSync;

/** Each call gives a brand-new database. Tests rely on this for isolation. */
export function createDatabase(location = ':memory:'): Database {
  const db = new DatabaseSync(location);
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec(SCHEMA_SQL);
  return db;
}

export function inTransaction<T>(db: Database, work: () => T): T {
  db.exec('BEGIN');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}
