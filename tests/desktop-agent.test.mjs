import assert from "node:assert/strict";
import { test } from "node:test";

const {
  AgentLoopGuard,
  actionSignature,
  desktopTaskText,
  guideContract,
  looksLikeDesktopTask,
  refPointsFromTree,
  sensitiveReason,
  treeHash,
} = await import("../src/lib/desktop-agent.ts");

test("clear desktop commands are routed to the agent", () => {
  for (const prompt of [
    "buka notepad",
    "tolong buka chrome lalu buka youtube.com",
    "klik tombol Save",
    "ketik halo dunia di kolom nama",
    "scroll ke bawah di halaman ini",
    "open the calculator",
    "click Save",
    "type hello into the search box",
    "jalankan Spotify",
    "https://youtube.com",
    "/do buka notepad",
  ]) {
    assert.equal(looksLikeDesktopTask(prompt), true, prompt);
  }
});

test("questions and tutorials stay chat", () => {
  for (const prompt of [
    "apa itu Notepad?",
    "bagaimana cara buka notepad",
    "cara membuat script Python",
    "jelaskan fungsi tombol Save",
    "what is a browser?",
    "how do I open Notepad",
    "kenapa Chrome lambat",
    "/help",
    "",
  ]) {
    assert.equal(looksLikeDesktopTask(prompt), false, prompt);
  }
});

test("the /do prefix is removed from the task text", () => {
  assert.equal(desktopTaskText("/do buka notepad"), "buka notepad");
  assert.equal(desktopTaskText("buka notepad"), "buka notepad");
});

test("payments, deletion, sending and secrets ask for consent", () => {
  assert.equal(sensitiveReason({ type: "click", name: "Bayar sekarang" }), "money");
  assert.equal(sensitiveReason({ type: "click", name: "Checkout" }), "money");
  assert.equal(sensitiveReason({ type: "click", name: "Delete file" }), "destructive");
  assert.equal(sensitiveReason({ type: "click", name: "Uninstall" }), "destructive");
  assert.equal(sensitiveReason({ type: "click", name: "Send message" }), "send");
  assert.equal(sensitiveReason({ type: "click", name: "Publish" }), "send");
  assert.equal(sensitiveReason({ type: "type", name: "Password", text: "hunter2" }), "secret");
  assert.equal(sensitiveReason({ type: "launch", app: "regedit" }), "system");
  assert.equal(sensitiveReason({ type: "press", key: "alt+f4" }), "system");
});

test("ordinary navigation does not ask", () => {
  assert.equal(sensitiveReason({ type: "click", name: "Save" }), null);
  assert.equal(sensitiveReason({ type: "press", key: "ctrl+s" }), null);
  assert.equal(sensitiveReason({ type: "scroll", direction: "down" }), null);
  assert.equal(sensitiveReason({ type: "type", name: "Search", text: "weather" }), null);
  assert.equal(sensitiveReason({ type: "launch", app: "Notepad" }), null);
});

test("an allowed signature is stable across refs", () => {
  const first = actionSignature({ type: "click", name: "Bayar", ref: "@s1:e1" });
  const second = actionSignature({ type: "click", name: "Bayar", ref: "@s9:e8" });
  assert.equal(first, second);
  assert.notEqual(first, actionSignature({ type: "click", name: "Batal" }));
});

test("the loop guard stops a repeated action and repeated waits", () => {
  const guard = new AgentLoopGuard(20, 3);
  const action = { type: "click", name: "Save" };
  assert.equal(guard.act(action).stop, false);
  assert.equal(guard.act(action).correction !== undefined, true);
  assert.equal(guard.act(action).stop, true);

  const waits = new AgentLoopGuard(20, 3);
  assert.equal(waits.act({ type: "wait" }).stop, false);
  assert.equal(waits.act({ type: "wait" }).stop, false);
  assert.equal(waits.act({ type: "wait" }).stop, true);
});

test("the loop guard stops when the screen never changes", () => {
  const guard = new AgentLoopGuard(20, 3);
  assert.equal(guard.observe("abc").stop, false);
  assert.equal(guard.observe("abc").stop, false);
  assert.equal(guard.observe("abc").stop, false);
  assert.equal(guard.observe("abc").stop, true);
  // A changed tree clears the streak.
  const moving = new AgentLoopGuard(20, 3);
  moving.observe("a");
  moving.observe("a");
  assert.equal(moving.observe("b").stop, false);
});

test("the step budget is bounded", () => {
  const guard = new AgentLoopGuard(2, 3);
  assert.equal(guard.beginStep(), true);
  assert.equal(guard.beginStep(), true);
  assert.equal(guard.beginStep(), false);
});

test("tree hashes compare equal text as one value", () => {
  assert.equal(treeHash("same"), treeHash("same"));
  assert.notEqual(treeHash("same"), treeHash("different"));
});

test("element bounds become normalised points on the monitor", () => {
  const tree = {
    ref_id: "@s1:e1",
    name: "Save",
    bounds: { x: 0, y: 0, width: 1920, height: 1080 },
    children: [
      {
        ref_id: "@s1:e2",
        name: "Close",
        bounds: { x: 1820, y: 980, width: 100, height: 100 },
      },
    ],
  };
  const points = refPointsFromTree(tree, { x: 0, y: 0, width: 1920, height: 1080 });
  assert.equal(points["@s1:e1"].nx, 0.5);
  assert.equal(points["@s1:e1"].ny, 0.5);
  assert.equal(points["@s1:e2"].nx, 1870 / 1920);
  assert.equal(points["@s1:e2"].ny, 1030 / 1080);
  assert.equal(points["@s1:e2"].label, "Close");
});

test("the tool contract keeps only the ref and retry rules", () => {
  const guide = [
    "# agent-desktop",
    "",
    "## The loop",
    "- snapshot, act, verify",
    "",
    "## Refs",
    "- refs are valid for one snapshot",
    "- `STALE_REF`: take a fresh snapshot",
    "",
    "## Delivery and retry",
    "- retry only when disposition.retry is safe",
    "",
    "## Sandboxes",
    "- not for the model",
  ].join("\n");
  const contract = guideContract(guide);
  assert.match(contract, /refs are valid for one snapshot/);
  assert.match(contract, /STALE_REF: take a fresh snapshot/);
  assert.match(contract, /retry only when disposition\.retry is safe/);
  assert.doesNotMatch(contract, /snapshot, act, verify/);
  assert.doesNotMatch(contract, /not for the model/);
  assert.doesNotMatch(contract, /`/);
});

test("an empty or huge guide cannot flood the prompt", () => {
  assert.equal(guideContract(""), "");
  assert.equal(guideContract("no sections here"), "");
  const long = `## Refs\n- ${"x".repeat(5000)}\n- short rule`;
  const contract = guideContract(long, 400);
  assert.equal(contract, "");
});
