import Database from 'better-sqlite3';
import { createDatabase } from '../../src/database/database';

describe('Database Validation', () => {

    let db: Database.Database;

    beforeEach(() => {
        db = createDatabase();
    });

    afterEach(() => {
        db.close();
    });

    function insertSubscription(id = 'sub_001') {
        db.prepare(`
            INSERT INTO subscriptions
            (id, customer_id, plan, status, payment_method_id)
            VALUES (?, ?, ?, ?, ?)
        `).run(
            id,
            'cust_001',
            'pro',
            'trialing',
            'pm_001'
        );
    }

    test('should create all required tables', () => {
        const tables = db.prepare(`
            SELECT name FROM sqlite_master
            WHERE type = 'table'
        `).all() as { name: string }[];

        const tableNames = tables.map(table => table.name);

        expect(tableNames).toEqual(
            expect.arrayContaining([
                'subscriptions',
                'invoices',
                'payments',
                'webhook_events',
                'delivery_audit',
                'customers',
                'payment_methods'
            ])
        );
    });

    test('should store and retrieve a subscription', () => {
        insertSubscription();

        const subscription = db.prepare(`
            SELECT * FROM subscriptions WHERE id = ?
        `).get('sub_001');

        expect(subscription).toMatchObject({
            id: 'sub_001',
            customer_id: 'cust_001',
            plan: 'pro',
            status: 'trialing',
            failed_attempts: 0
        });
    });

    test('should reject duplicate subscription IDs', () => {
        insertSubscription();

        expect(() => insertSubscription()).toThrow();
    });

    test('should reject an invoice for a nonexistent subscription', () => {
        expect(() => {
            db.prepare(`
                INSERT INTO invoices
                (id, subscription_id, amount, currency, status)
                VALUES (?, ?, ?, ?, ?)
            `).run(
                'inv_001',
                'invalid_subscription',
                4900,
                'USD',
                'open'
            );
        }).toThrow();
    });

    test('should reject duplicate webhook event IDs', () => {
        insertSubscription();

        const insertEvent = db.prepare(`
            INSERT INTO webhook_events
            (event_id, subscription_id, event_type, processing_status)
            VALUES (?, ?, ?, ?)
        `);

        insertEvent.run(
            'evt_001',
            'sub_001',
            'payment.succeeded',
            'processed'
        );

        expect(() => {
            insertEvent.run(
                'evt_001',
                'sub_001',
                'payment.succeeded',
                'processed'
            );
        }).toThrow();
    });

    test('should reject an invalid subscription status', () => {
        expect(() => {
            db.prepare(`
                INSERT INTO subscriptions
                (id, customer_id, plan, status, payment_method_id)
                VALUES (?, ?, ?, ?, ?)
            `).run(
                'sub_002',
                'cust_001',
                'pro',
                'invalid_status',
                'pm_001'
            );
        }).toThrow();
    });

    test('should rollback changes when a transaction fails', () => {
        const transaction = db.transaction(() => {
            insertSubscription();

            throw new Error('Simulated database failure');
        });

        expect(() => transaction()).toThrow(
            'Simulated database failure'
        );

        const subscription = db.prepare(`
            SELECT * FROM subscriptions WHERE id = ?
        `).get('sub_001');

        expect(subscription).toBeUndefined();
    });

    test('should start each test with a clean database', () => {
        const result = db.prepare(`
            SELECT COUNT(*) AS count FROM subscriptions
        `).get() as { count: number };

        expect(result.count).toBe(0);
    });

});
