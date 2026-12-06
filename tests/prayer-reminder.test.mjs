import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PRAYER_REMINDER_LEAD_MS,
  PRAYER_REMINDER_WINDOW_MS,
  isDueInMinute,
  preReminderTime,
} from "../src/lib/prayer-reminder.ts";

test("prayer reminder is due only inside its one-minute window", () => {
  const target = 1_700_000_000_000;
  assert.equal(isDueInMinute(target, target), true);
  assert.equal(isDueInMinute(target + 30_000, target), true);
  assert.equal(isDueInMinute(target + 59_999, target), true);
  assert.equal(isDueInMinute(target - 1, target), false);
  assert.equal(isDueInMinute(target + 60_000, target), false);
});

test("10-minute-before reminder is controlled by the lead time", () => {
  const prayerTime = 1_700_000_000_000;
  const reminderAt = preReminderTime(prayerTime);
  assert.equal(reminderAt, prayerTime - PRAYER_REMINDER_LEAD_MS);
  assert.equal(PRAYER_REMINDER_LEAD_MS, 10 * 60 * 1000);
  assert.equal(PRAYER_REMINDER_WINDOW_MS, 60 * 1000);

  // One second before the reminder minute: not yet due.
  assert.equal(isDueInMinute(reminderAt - 1_000, reminderAt), false);
  // At the reminder minute: due.
  assert.equal(isDueInMinute(reminderAt, reminderAt), true);
  // Prayer time itself is a separate reminder.
  assert.equal(isDueInMinute(prayerTime, prayerTime), true);
  assert.equal(isDueInMinute(prayerTime, reminderAt), false);
});
