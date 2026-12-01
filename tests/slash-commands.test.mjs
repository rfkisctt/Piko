import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const { SLASH_COMMANDS, SLASH_BY_CMD, parseSlash } = await import("../src/lib/commands.ts");
const { runLocalTool, LOCAL_TOOL_NAMES } = await import("../src/lib/toolkit.ts");

test("the catalogue carries more than a hundred commands, all unique", () => {
  assert.ok(SLASH_COMMANDS.length > 100, `only ${SLASH_COMMANDS.length} commands`);
  const seen = new Set();
  for (const entry of SLASH_COMMANDS) {
    assert.match(entry.cmd, /^\/[a-z0-9-]+$/, `${entry.cmd} is not a command word`);
    assert.ok(!seen.has(entry.cmd), `${entry.cmd} is listed twice`);
    seen.add(entry.cmd);
    assert.ok(entry.hint.trim().length > 3, `${entry.cmd} has no hint`);
    assert.ok(entry.group, `${entry.cmd} has no group`);
  }
  assert.equal(SLASH_BY_CMD.size, SLASH_COMMANDS.length);
});

test("every command marked local is really in the toolkit, and nothing else is", () => {
  const local = SLASH_COMMANDS.filter((entry) => entry.local).map((entry) => entry.cmd.slice(1));
  assert.deepEqual(local.sort(), [...LOCAL_TOOL_NAMES].sort());
  for (const cmd of local) assert.equal(typeof runLocalTool(`/${cmd}`, ""), "string", `${cmd} answers nothing`);
});

test("an unknown command is not swallowed", () => {
  assert.equal(parseSlash("/nonsense"), null);
  assert.equal(parseSlash("hello"), null);
  assert.equal(runLocalTool("/nonsense", "x"), null);
  assert.equal(parseSlash("/sort -n b a").arg, "-n b a");
});

test("text tools do the plain thing", () => {
  assert.equal(runLocalTool("/upper", "hi there"), "```\nHI THERE\n```");
  assert.equal(runLocalTool("/slug", "My Great Title!"), "```\nmy-great-title\n```");
  assert.equal(runLocalTool("/reverse", "abc"), "```\ncba\n```");
  assert.equal(runLocalTool("/dedupe", "a\nb\na"), "**2 unique line(s), 1 removed**\n\n```\na\nb\n```");
  assert.equal(runLocalTool("/sort", "-n 10\n9\n100").split("\n").slice(1, 4).join(","), "9,10,100");
});

test("number tools keep their promises", () => {
  assert.match(runLocalTool("/bin", "10"), /1010/);
  assert.match(runLocalTool("/hex", "-d ff"), /255/);
  assert.match(runLocalTool("/roman", "1994"), /MCMXCIV/);
  assert.match(runLocalTool("/roman", "MCMXCIV"), /1994/);
  assert.match(runLocalTool("/stats", "1 2 3 4"), /mean\s+2\.5/);
  assert.match(runLocalTool("/prime", "97"), /is prime/);
  assert.match(runLocalTool("/prime", "91"), /not/);
  assert.match(runLocalTool("/gcd", "84 30"), /gcd\s+6/);
  assert.match(runLocalTool("/fib", "10"), /F\(10\) = 55/);
});

test("colour and network tools work from real input", () => {
  assert.match(runLocalTool("/contrast", "#000000 #ffffff"), /21\.00:1 — AAA/);
  assert.match(runLocalTool("/palette", "#3d7bfd"), /base\s+#3d7bfd/);
  assert.match(runLocalTool("/ipcalc", "192.168.1.10/24"), /network\s+192\.168\.1\.0\/24/);
  assert.match(runLocalTool("/http", "404"), /Not found/);
});

test("every advertised local command answers with something instead of throwing", () => {
  for (const cmd of LOCAL_TOOL_NAMES) {
    const output = runLocalTool(`/${cmd}`, "42");
    assert.equal(typeof output, "string", `${cmd} threw or returned nothing`);
    assert.ok(output.trim().length > 0, `${cmd} answered with an empty string`);
  }
});

test("the panel and the help list are fed from the same catalogue", () => {
  const main = readFileSync(new URL("../src/notch/main.ts", import.meta.url), "utf8");
  assert.match(main, /import \{ SLASH_COMMANDS, SLASH_GROUPS, parseSlash/);
  assert.doesNotMatch(main, /const SLASH_COMMANDS: SlashCommand\[\] = \[/);
  assert.match(main, /if \(await runNotchCommand\(q\)\) return;/);
  assert.match(main, /ai-slash-group/);
});
