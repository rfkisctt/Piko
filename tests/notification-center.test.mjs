import assert from "node:assert/strict";
import { test } from "node:test";
const notificationModule = await import("../src/lib/notification-center.ts");

test("notifications stay unread until the list is opened and duplicate feed rows are ignored", () => {
  assert.equal(typeof notificationModule.NotificationCenter, "function");
  const center = new notificationModule.NotificationCenter();
  const first = { id: "1", title: "First" };
  const second = { id: "2", title: "Second" };

  assert.equal(center.add(first), true);
  assert.equal(center.add(second), true);
  assert.equal(center.add(first), false);
  assert.deepEqual(center.items, [second, first]);
  assert.equal(center.unreadCount, 2);

  center.markRead();
  assert.equal(center.unreadCount, 0);
  assert.equal(center.isUnread("1"), false);
});

test("clearing notifications does not let the next feed poll restore old rows", () => {
  assert.equal(typeof notificationModule.NotificationCenter, "function");
  const center = new notificationModule.NotificationCenter();
  const notification = { id: "same-id", title: "Old notification" };

  center.add(notification);
  center.clear();

  assert.deepEqual(center.items, []);
  assert.equal(center.add(notification), false);
  assert.deepEqual(center.items, []);
});
