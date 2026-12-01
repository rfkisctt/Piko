import assert from "node:assert/strict";
import { test } from "node:test";
const botModule = await import("../src/notch/bot.ts");
const { Bot, pointerLookAt } = botModule;

test("the mascot maps the pointer around its center and keeps gaze bounded", () => {
  const rect = { left: 10, top: 20, width: 18, height: 24 };

  assert.deepEqual(pointerLookAt(19, 32, rect), { x: 0, y: 0 });
  assert.deepEqual(pointerLookAt(46, -4, rect), { x: 0.5, y: -0.5 });
  assert.deepEqual(pointerLookAt(1000, -1000, rect), { x: 1, y: -1 });
});

test("a hidden mascot canvas produces a neutral gaze", () => {
  assert.deepEqual(pointerLookAt(100, 100, { left: 0, top: 0, width: 0, height: 0 }), { x: 0, y: 0 });
});

test("the mascot can track the desktop cursor outside the notch window", () => {
  assert.equal(typeof botModule.pointerLookAtScreen, "function");
  const canvas = { left: 40, top: 30, width: 24, height: 24 };

  assert.deepEqual(
    botModule.pointerLookAtScreen(900, 400, canvas, { x: 1000, y: 500 }, 1.5),
    { x: -1, y: -1 },
  );
  assert.deepEqual(
    botModule.pointerLookAtScreen(1300, 800, canvas, { x: 1000, y: 500 }, 1.5),
    { x: 1, y: 1 },
  );
});

test("the mascot gaze stays bounded after delayed frames", () => {
  const bot = new Bot();

  for (let frame = 1; frame <= 20; frame++) {
    bot.step(frame / 10, { x: 0.7, y: -0.5 });
  }

  assert.ok(Math.abs(bot._gaze.x) < 2);
  assert.ok(Math.abs(bot._gaze.y) < 2);
});

test("thinking keeps its own gaze instead of following the pointer", () => {
  const bot = new Bot();
  bot.setForm("thinking");

  for (let frame = 1; frame <= 20; frame++) {
    bot.step(frame / 20, { x: 0.9, y: 0.9 });
  }

  assert.ok(bot._gaze.y < 0);
});

test("a long turn hands the eyes back to the pointer", () => {
  const bot = new Bot();
  bot.setForm("thinking");

  // Past the own-gaze beat, a pointer held down-right must be followed, or the
  // character keeps staring at its work for the whole turn.
  for (let frame = 1; frame <= 120; frame++) {
    bot.step(frame / 20, { x: 0.9, y: 0.9 });
  }

  assert.ok(bot._gaze.x > 0.4, `gaze.x was ${bot._gaze.x}`);
  assert.ok(bot._gaze.y > 0.4, `gaze.y was ${bot._gaze.y}`);
});
