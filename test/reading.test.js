// Whatever a transcript holds, and however slowly it arrives, the chat shows it.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { random, withFleet } from "./support/rig.js";
import { failingOnce, MINUTE, opened } from "./support/steps.js";
import { walk } from "./support/gpui.js";
import { loadMod } from "./support/modules.js";

const isRead = (call) => call.command === "perl" && !call.args[1].startsWith("print -s");
const texts = (window) => window.panel.transcript.items.map((i) => i.text ?? i.steps.map((s) => s.id).join());
const tool = (id, name, input) => ({ type: "tool_use", id, name, input });
const result = (session, id, content, extra = {}) => ({ type: "user", uuid: session.nextId(), timestamp: session.stampNow(), message: { role: "user", content: [{ type: "tool_result", tool_use_id: id, content, ...extra }] } });
const repeatedIds = (window) => {
  const ids = [...walk(window.draw())].map((e) => e.elementId).filter(Boolean);
  return [...new Set(ids.filter((id, i) => ids.indexOf(id) !== i))];
};

test("a transcript arriving in arbitrary scraps reads the same as the whole file", () => withFleet(async (fleet) => {
  const dice = random(7);
  const { session, window } = await opened(fleet);
  const words = ["hello", "שלום", "👩‍👩‍👧", "日本", "`code`", "> ❓ Which?\n> → A\n> → B", "\\n", "\"q\"", "- one\n- two", "```js\nlet a = 1;\n\nb();\n```"];
  const entries = Array.from({ length: 300 }, (_, i) => (i % 3 ? session.claude(`${i} ${dice.pick(words)}\n\n${dice.pick(words)}`) : session.user(`${i} ${dice.pick(words)}`)));
  const bytes = Buffer.from(entries.map((e) => `${JSON.stringify(e)}\n`).join(""));
  for (let at = 0; at < bytes.length;) {
    const size = 1 + dice.below(4000);
    fs.appendFileSync(session.path, bytes.subarray(at, at + size));
    window.fileChanged(session.mac, session.path);
    at += size;
    await fleet.pass(dice.below(300));
  }
  await fleet.pass(MINUTE);
  const { addLines, emptyTranscript } = await loadMod("claude-chat/transcript.js", window.copy);
  const whole = emptyTranscript();
  addLines(whole, fs.readFileSync(session.path, "utf8").split("\n").slice(0, -1));
  assert.deepEqual(texts(window), whole.items.map((i) => i.text));
  assert.equal(fleet.logs.filter((l) => l.includes("skipped a transcript line")).length, 0);
}));

test("a chat with a huge pasted picture and megabytes of tool output opens whole", () => withFleet(async (fleet) => {
  const session = fleet.session();
  session.write(session.user("first"), session.user([{ type: "text", text: "[Image #1] look" }, { type: "image", source: { type: "base64", data: "A".repeat(9e6) } }]));
  for (let i = 0; i < 30; i += 1) session.write(session.claude(tool(`u${i}`, "Bash", { command: "cat big" })), result(session, `u${i}`, "y".repeat(4e5)));
  session.write(session.claude("last"));
  const window = await fleet.window(session);
  await fleet.pass(10000);
  assert.equal(texts(window)[0], "first");
  assert.equal(texts(window).at(-1), "last");
  assert.match(texts(window)[1], /look/);
}));

for (const [name, trouble] of Object.entries({ "never comes back": { hang: true }, "times out": { timeout: true }, "fails": { fail: "link down" } })) {
  test(`a read that ${name} is recovered from by itself`, () => withFleet(async (fleet) => {
    for (const mac of ["air", "mini"]) {
      const { session, window } = await opened(fleet, { mac }, { mac: "air" });
      window.trouble = failingOnce((call) => (mac === "air" ? isRead(call) : call.on === "mini" && call.args[1]?.includes("gzip")), trouble);
      session.write(session.claude("did you see this?"));
      await fleet.pass(4 * MINUTE);
      assert.equal(texts(window).at(-1), "did you see this?", mac);
      assert.equal(window.panel.error, null, mac);
    }
  }));
}

test("reloading the panel at any point of a read ends with the whole chat", () => withFleet(async (fleet) => {
  for (const delay of [0, 5, 100, 400, 900]) {
    const { session, window } = await opened(fleet, { mac: "mini" }, { mac: "air" });
    session.write(session.user("a"), session.claude("b"));
    await fleet.pass(delay);
    await window.reload();
    await fleet.pass(MINUTE);
    assert.deepEqual(texts(window), ["a", "b"], `after ${delay} ms`);
  }
}));

test("a brand-new chat is empty and calm, and its first message works", () => withFleet(async (fleet) => {
  const { session, window } = await opened(fleet, { hasTranscript: false });
  await fleet.pass(MINUTE);
  assert.deepEqual([window.panel.error, texts(window)], [null, []]);
  assert.ok(window.find("send"));
  await window.say("first!");
  await fleet.pass(MINUTE);
  assert.deepEqual([session.heard, texts(window)], [["first!"], ["first!", "Reply 1"]]);
}));

test("/clear moves the chat to the new conversation", () => withFleet(async (fleet) => {
  const { session, window } = await opened(fleet);
  await window.say("old topic");
  await fleet.pass(10000);
  session.start("second");
  await fleet.pass(10000);
  assert.deepEqual(texts(window), []);
  await window.say("new topic");
  await fleet.pass(MINUTE);
  assert.deepEqual(texts(window), ["new topic", "Reply 2"]);
}));

test("odd and broken transcript lines are stepped over, and everything still draws when opened up", () => withFleet(async (fleet) => {
  const { session, window } = await opened(fleet);
  const at = session.stampNow();
  const names = ["Bash", "Read", "Edit", "Write", "Grep", "Glob", "Agent", "Task", "Skill", "WebSearch", "WebFetch", "AskUserQuestion", "TodoWrite", "mcp__a_b__c_d", "Brand New"];
  session.write("{\"half\": ", "", "null", "[]", "{\"type\":\"user\"}", "{\"type\":\"assistant\"}",
    { type: "user", uuid: "n1", message: { content: null } }, { type: "assistant", uuid: "n2", message: { content: null } }, { type: "assistant", uuid: "n3", message: { content: [{ type: "text" }] } },
    { type: "user", uuid: "n4", timestamp: at, message: { content: [{ type: "tool_result", tool_use_id: "nobody", content: null }] } }, { type: "attachment" }, { type: "queue-operation" }, { type: "brand-new-kind", x: 1 },
    ...names.map((name, i) => session.claude(tool(`e${i}`, name, {}))), ...names.map((_, i) => result(session, `e${i}`, i % 2 ? null : [{ type: "image" }, { type: "text", text: "ok" }], { is_error: i % 3 === 0 })),
    session.claude(tool("no-input", "Bash")), result(session, "no-input", ""),
    ...["> 📋 Card\nno items", "> 📋\n1. **A** · Seen\n2. broken", "> 🧭\n", "> ✉\nhi", "> ☑ 9 done", "> ❓", "> ↩", "> 📌\n", "```\nnever closed", "![x](/no/such.png)", "|a|b|\n|-|-|", "> ✉ Sam\nHi"].map((t) => session.claude(t)),
    session.claude("still here"));
  await fleet.pass(MINUTE);
  assert.equal(texts(window).at(-1), "still here");
  for (const item of window.panel.transcript.items) { window.panel.expanded.add(item.id); item.steps?.forEach((s) => window.panel.expanded.add(s.id)); }
  for (const isDark of [false, true]) { window.isDark = isDark; window.draw(); }
  for (const name of ["questions", "pins", "links", "progress", "find"]) { window.act((cx) => window.panel.setDropOpen(name, cx)); await fleet.pass(500); window.draw(); }
  assert.deepEqual(repeatedIds(window), []);
}));

test("copying a bubble with code offers both the bubble and just its code", () => withFleet(async (fleet) => {
  const { session, window } = await opened(fleet);
  session.write(session.claude("Run this:\n```sh\nnpm test\n```"));
  await fleet.pass(5000);
  const { id } = window.panel.transcript.items[0];
  await window.click(`copy-code-${id}`);
  assert.equal(window.clipboard, "npm test");
  await window.click(`copy-${id}`);
  assert.equal(window.clipboard, "Run this:\n```sh\nnpm test\n```");
}));

test("a chat left open all day keeps drawing only its latest part, fast", () => withFleet(async (fleet) => {
  const { session, window } = await opened(fleet);
  for (let i = 0; i < 60; i += 1) {
    session.write(...Array.from({ length: 50 }, (_, n) => (n % 5 ? session.claude(`answer ${i}.${n} **with** words`) : session.user(`question ${i}.${n}`))));
    await fleet.pass(3000);
  }
  assert.equal(window.panel.transcript.items.length, 3000);
  const shown = window.panel.visibleItems().length;
  assert.ok(shown <= 300, `draws ${shown} messages at once`);
  assert.equal(window.panel.visibleItems().at(-1).id, window.panel.transcript.items.at(-1).id);
  const started = performance.now();
  for (let i = 0; i < 10; i += 1) window.draw();
  const each = (performance.now() - started) / 10;
  assert.ok(each < 100, `${each.toFixed(0)} ms to draw once`);
}));

test("messages you scrolled up to read stay put while new ones come in", () => withFleet(async (fleet) => {
  const { session, window } = await opened(fleet);
  session.write(...Array.from({ length: 80 }, (_, i) => session.claude(`line ${i}`)));
  await fleet.pass(5000);
  window.panel.scroll.content = 9000;
  window.panel.scroll.y = 100;
  window.panel.isPinned = false;
  const first = window.panel.visibleItems()[0].id;
  for (let i = 0; i < 20; i += 1) { session.write(...Array.from({ length: 30 }, () => session.claude("more"))); await fleet.pass(3000); }
  assert.equal(window.panel.visibleItems()[0].id, first);
  assert.equal(window.panel.scroll.y, 100);
}));

// `npm run test:mine` opens copies of your own latest chats. It prints only counts, never what's in them.
test("your own latest chats open and draw", { skip: !process.env.MY_TRANSCRIPTS }, (t) => withFleet(async (fleet) => {
  const root = path.join(os.homedir(), ".claude/projects");
  const files = fs.readdirSync(root).flatMap((d) => (fs.statSync(path.join(root, d)).isDirectory() ? fs.readdirSync(path.join(root, d)).filter((f) => f.endsWith(".jsonl")).map((f) => path.join(root, d, f)) : []))
    .map((file) => ({ file, ...(({ size, mtimeMs }) => ({ size, mtimeMs }))(fs.statSync(file)) })).filter((f) => f.size < 6e7).sort((a, b) => b.mtimeMs - a.mtimeMs).slice(0, 25);
  let slowest = 0;
  for (const [index, { file }] of files.entries()) {
    const session = fleet.session();
    fs.copyFileSync(file, session.path);
    const window = await fleet.window(session);
    await fleet.pass(3000);
    assert.ok(window.panel.transcript.lineCount > 0, `chat ${index} read nothing`);
    const started = performance.now();
    window.draw();
    slowest = Math.max(slowest, performance.now() - started);
    for (const item of window.panel.visibleItems()) { window.panel.expanded.add(item.id); item.steps?.forEach((s) => window.panel.expanded.add(s.id)); }
    window.draw();
    assert.deepEqual(repeatedIds(window), [], `chat ${index}`);
    window.quit();
  }
  t.diagnostic(`${files.length} chats, slowest first draw ${slowest.toFixed(0)} ms, ${fleet.logs.filter((l) => l.includes("skipped")).length} lines skipped`);
}));

test("the agent's \"> ✓\" settles its earlier question and shows as one faint line", () => withFleet(async (fleet) => {
  const { session, window } = await opened(fleet);
  const long = "> ❓ Should the sheet keep questions from earlier turns around for a long time?";
  session.write(session.claude(long), session.user("> ↩ other\nhm"), session.claude("> ❓ Which one?"), session.user("> ↩ other\nlater"));
  await fleet.pass(5000);
  const waiting = () => window.panel.waitingQuestions().map((q) => q.item.text);
  assert.deepEqual(waiting(), ["> ❓ Which one?", long]);
  session.write(session.claude("> ✓ Nothing like it"), session.claude("> ✓ Should the sheet keep questions from earlier turns…"));
  await fleet.pass(5000);
  assert.deepEqual(waiting(), ["> ❓ Which one?"]);
  const line = window.panel.transcript.items.at(-1);
  assert.ok([...walk(window.draw())].some((e) => e.elementId === `row-${line.id}`));
}));
