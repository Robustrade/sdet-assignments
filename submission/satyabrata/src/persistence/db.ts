import { DatabaseSync, type SQLInputValue } from 'node:sqlite';
import { SCHEMA_SQL } from './schema';

/**
 * Node's built-in SQLite (node:sqlite, Node >= 22.13). Chosen over better-sqlite3 so the suite
 * has no native addon to compile — `npm ci` works on any OS / Node version without build tools.
 */
export type Db = DatabaseSync;

/** Opens a fresh database (in-memory by default) with the schema applied. */
export function openDatabase(filename = ':memory:'): Db {
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(SCHEMA_SQL);
  return db;
}

/**
 * Runs `fn` atomically: COMMIT on success, ROLLBACK on any throw. Synchronous by design — `fn`
 * must not await, so no other request can interleave inside a transaction.
 */
export function inTransaction<T>(db: Db, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

/** Adapts a typed row object to node:sqlite's named-parameter type (keys bind to @name). */
export function named(params: object): Record<string, SQLInputValue> {
  return params as Record<string, SQLInputValue>;
}
