export class IdGenerator {
  private sequence = 0;

  next(prefix: string): string {
    this.sequence += 1;
    return `${prefix}_${this.sequence.toString(16).padStart(4, '0')}`;
  }
}
