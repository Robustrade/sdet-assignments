
import { AuditLogRepository } from '../src/repositories/auditLogRepository';

describe('Additional Audit Log Repository Tests', () => {
  let repository: AuditLogRepository;

  beforeEach(() => {
    repository = new AuditLogRepository();
  });

  const createLog = (
    id: string,
    entityId: string,
    action: string
  ) => ({
    id,
    entityType: 'subscription',
    entityId,
    action,
    details: `Details for ${action}`,
    createdAt: new Date('2026-01-01T10:00:00Z'),
  });

  test('should save and retrieve an audit log', () => {
    const log = createLog('log_001', 'sub_001', 'created');

    repository.save(log);

    expect(repository.findById('log_001')).toEqual(log);
  });

  test('should return undefined for unknown audit log', () => {
    expect(repository.findById('unknown_log')).toBeUndefined();
  });

  test('should find audit logs by entity ID', () => {
    const first = createLog('log_002', 'sub_002', 'created');
    const second = createLog('log_003', 'sub_002', 'updated');

    repository.save(first);
    repository.save(second);

    expect(repository.findByEntityId('sub_002')).toHaveLength(2);
  });

  test('should return empty array for unknown entity ID', () => {
    expect(repository.findByEntityId('unknown_sub')).toEqual([]);
  });

  test('should return all saved audit logs', () => {
    repository.save(createLog('log_004', 'sub_004', 'created'));
    repository.save(createLog('log_005', 'sub_005', 'canceled'));

    expect(repository.findAll()).toHaveLength(2);
  });

  test('should keep logs of different entities independent', () => {
    repository.save(createLog('log_006', 'sub_006', 'created'));
    repository.save(createLog('log_007', 'sub_007', 'updated'));

    expect(repository.findByEntityId('sub_006')).toHaveLength(1);
    expect(repository.findByEntityId('sub_007')).toHaveLength(1);
  });

  test('should overwrite an audit log with the same ID', () => {
    const original = createLog('log_008', 'sub_008', 'created');

    repository.save(original);

    const updated = {
      ...original,
      action: 'updated',
      details: 'Subscription updated',
    };

    repository.save(updated);

    expect(repository.findById('log_008')).toEqual(updated);
    expect(repository.findAll()).toHaveLength(1);
  });
});
