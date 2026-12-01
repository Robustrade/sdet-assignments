
import initSqlJs, { type Database } from 'sql.js';
import { initializeSchema } from './schema';

export async function createDatabase(): Promise<Database> {

    const SQL = await initSqlJs();

    const db = new SQL.Database();

    initializeSchema(db);

    return db;
}
