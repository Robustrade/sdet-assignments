import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { seed } from './seed';

const SCHEMA = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

/** A fresh, isolated in-memory database built from schema.sql (seeded unless told otherwise). */
export function createDb(options: { seed?: boolean } = {}): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  if (options.seed !== false) seed(db);
  return db;
}
