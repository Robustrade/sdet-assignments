import type { Notification, Notifier } from '../domain/types.js';

export class RecordingNotifier implements Notifier {
  readonly sent: Notification[] = [];

  notify(notification: Notification): void {
    this.sent.push({ ...notification });
  }
}
