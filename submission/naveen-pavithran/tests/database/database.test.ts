
import { createDatabase } from '../../src/database/database';

describe('Database initialization', () => {

    it('should create all required database tables', async () => {

        const db = await createDatabase();

        const result = db.exec(`
            SELECT name
            FROM sqlite_master
            WHERE type = 'table'
        `);

        const tableNames = result[0].values.map(
            (row) => row[0]
        );

        expect(tableNames).toContain('subscriptions');
        expect(tableNames).toContain('invoices');
        expect(tableNames).toContain('webhook_events');

        db.close();
    });

});
