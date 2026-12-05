import { createDb } from '../../../src/db/createDb';
import { DbInspector } from '../../support/assertions/DbInspector';

describe('DbInspector', () => {
  it('is read-only: refuses any statement that writes, allows reads', () => {
    const inspect = new DbInspector(createDb());

    expect(() => inspect.query('DELETE FROM customers')).toThrow(/read-only/);
    expect(inspect.query<{ n: number }>('SELECT COUNT(*) AS n FROM customers')).toEqual([{ n: 2 }]);
  });
});
