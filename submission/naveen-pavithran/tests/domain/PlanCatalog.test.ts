import { PLAN_CATALOG } from '../../src/domain/PlanCatalog';

describe('PlanCatalog', () => {
    it('should provide the correct basic plan configuration', () => {
        expect(PLAN_CATALOG.basic).toEqual({
            amount: 999,
            currency: 'USD',
            trialDays: 7
        });
    });

    it('should provide the correct pro plan configuration', () => {
        expect(PLAN_CATALOG.pro).toEqual({
            amount: 4900,
            currency: 'USD',
            trialDays: 14
        });
    });

    it('should have different prices and trial lengths for each plan', () => {
        expect(PLAN_CATALOG.basic.amount).not.toBe(
            PLAN_CATALOG.pro.amount
        );

        expect(PLAN_CATALOG.basic.trialDays).not.toBe(
            PLAN_CATALOG.pro.trialDays
        );
    });
});