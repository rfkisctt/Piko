export const PRAYER_REMINDER_LEAD_MS = 10 * 60 * 1000;
export const PRAYER_REMINDER_WINDOW_MS = 60 * 1000;

export function isDueInMinute(nowMs: number, targetMs: number): boolean {
  const delta = nowMs - targetMs;
  return delta >= 0 && delta < PRAYER_REMINDER_WINDOW_MS;
}

export function preReminderTime(prayerMs: number): number {
  return prayerMs - PRAYER_REMINDER_LEAD_MS;
}
