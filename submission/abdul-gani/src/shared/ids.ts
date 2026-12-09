import { randomUUID } from 'node:crypto';

export type IdPrefix = 'sub' | 'inv' | 'pay';

/** Prefixed random ids (sub_…, inv_…, pay_…): readable in logs and never reused between tests. */
export const newId = (prefix: IdPrefix): string => `${prefix}_${randomUUID().replace(/-/g, '').slice(0, 16)}`;
