import { InjectedFault, type FaultInjector, type FaultPoint } from '../../src/shared/faults';

/** Throws once at the named point, then behaves normally (models a transient failure). */
export class ScriptedFaultInjector implements FaultInjector {
  private readonly armed = new Map<FaultPoint, number>();

  failNext(point: FaultPoint, times = 1): void {
    this.armed.set(point, (this.armed.get(point) ?? 0) + times);
  }

  check(point: FaultPoint): void {
    const remaining = this.armed.get(point) ?? 0;
    if (remaining > 0) {
      this.armed.set(point, remaining - 1);
      throw new InjectedFault(point);
    }
  }
}
