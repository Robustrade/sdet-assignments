import { randomUUID } from 'node:crypto';

export const newId = (prefix: 'sub' | 'inv' | 'pay') => `${prefix}_${randomUUID().replaceAll('-', '')}`;
