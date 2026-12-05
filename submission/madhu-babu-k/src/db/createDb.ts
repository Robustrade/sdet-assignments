import Database from 'better-sqlite3';
import { readFileSync } from 'node:fs';
import { seed } from './seed';

const SCHEMA = readFileSync(new URL('./schema.sql', import.meta.url), 'utf8');

/** A fresh, isolated, seeded in-memory database built from schema.sql. */
export function createDb(): Database.Database {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  db.exec(SCHEMA);
  seed(db);
  return db;
}
