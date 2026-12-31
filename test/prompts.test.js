// Claude's permission prompts and questions, answered in the chat, through the real hook that waits for the answer.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { withFleet } from "./support/rig.js";
import { failingOnce, opened } from "./support/steps.js";

const HOOK = new URL("../hooks/answer-from-chat.sh", import.meta.url).pathname;
const SCREEN = " Bash command\n\n   rm -rf build\n\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n\n Esc to cancel";
const BASH = { tool_name: "Bash", tool_input: { command: "rm -rf build" }, permission_suggestions: [{ type: "addRules", rules: [{ toolName: "Bash", ruleContent: "rm:*" }] }] };
const ASK = { tool_name: "AskUserQuestion", tool_input: { questions: [
  { question: "Color?", header: "Color", options: [{ label: "Red" }, { label: "Blue" }] },
  { question: "Sizes?", header: "Sizes", multiSelect: true, options: [{ label: "S" }, { label: "L" }] }] } };

// Claude Code raising a prompt: the dialog is on screen and the hook is running. The hook's answer closes the dialog.
function raise(session, request) {
  const bin = path.join(session.mac.home, ".local/bin");
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, "hc"), `#!/bin/sh\necho '{"state":"blocked"}'\n`, { mode: 0o755 });
  session.ask(SCREEN);
  const child = spawn("/bin/sh", [HOOK], { env: { HOME: session.mac.home, PATH: "/usr/bin:/bin", HC_TERMINAL_ID: session.id } });
  const hook = { child, output: "", isOver: false };
  child.stdout.on("data", (data) => { hook.output += data; });
  child.on("close", () => { hook.isOver = true; if (hook.output) { session.screen = null; session.work(); } });
  child.stdin.end(JSON.stringify(request));
  return hook;
}
// The hook runs in real time, so both clocks move together here.
const waitFor = async (fleet, isTrue, what) => {
  for (let i = 0; i < 100; i += 1) {
    if (isTrue()) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
    await fleet.pass(200);
  }
  throw new Error(`waited for ${what}`);
};
const decision = (hook) => JSON.parse(hook.output).hookSpecificOutput.decision;

test("a permission is given, always given or refused by its button", () => withFleet(async (fleet) => {
  const { session, window } = await opened(fleet);
  for (const [button, expected] of [["allow", { behavior: "allow" }], ["always", { behavior: "allow", updatedPermissions: BASH.permission_suggestions }], ["deny", { behavior: "deny", message: "The user said no." }]]) {
    const hook = raise(session, BASH);
    await waitFor(fleet, () => window.find(`chat-perm-${button}`), "the permission card");
    assert.match(window.text(), /rm -rf build/);
    await window.click(`chat-perm-${button}`);
    await waitFor(fleet, () => hook.isOver, "the hook");
    assert.deepEqual(decision(hook), expected);
    await waitFor(fleet, () => !window.find("chat-perm-allow"), "the card to go");
    await fleet.pass(10000);
  }
}));

test("several questions are answered together", () => withFleet(async (fleet) => {
  const { session, window } = await opened(fleet);
  const hook = raise(session, ASK);
  await waitFor(fleet, () => window.find("chat-ask-0-1"), "the question card");
  await window.click("chat-ask-0-1");
  await window.click("chat-ask-1-0");
  await window.click("chat-ask-1-1");
  await window.click("chat-ask-send");
  await waitFor(fleet, () => hook.isOver, "the hook");
  assert.deepEqual(decision(hook).updatedInput.answers, { "Color?": "Blue", "Sizes?": "S, L" });
}));

test("a reason typed for saying no comes back to the box if it couldn't be sent", () => withFleet(async (fleet) => {
  const { session, window } = await opened(fleet);
  const hook = raise(session, BASH);
  await waitFor(fleet, () => window.find("chat-perm-deny"), "the permission card");
  window.trouble = failingOnce((call) => call.args[1]?.includes(".answer.tmp"), { fail: "link down" });
  await window.say("use trash instead");
  await fleet.pass(100);
  assert.equal(window.box(), "use trash instead");
  assert.ok(window.find("chat-perm-deny"));
  window.act((cx) => window.panel.draft.emit("submit", cx));
  await waitFor(fleet, () => hook.isOver, "the hook");
  assert.deepEqual(decision(hook), { behavior: "deny", message: "use trash instead" });
}));

test("a slash command waiting its turn is not typed into a permission prompt", () => withFleet(async (fleet) => {
  const { session, window } = await opened(fleet, { turnMs: 60000 });
  await window.say("start");
  await fleet.pass(3000);
  await window.say("/compact");
  await fleet.pass(1000);
  assert.deepEqual(window.mine().at(-1), { text: "/compact", state: "waiting" });
  session.ask(SCREEN);
  await fleet.pass(30000);
  assert.deepEqual(window.mine().at(-1), { text: "/compact", state: "waiting" });
  assert.equal(session.wasDismissed, undefined);
  session.key("enter");
  await fleet.pass(90000);
  assert.deepEqual(session.heard, ["start", "/compact"]);
}));

test("a prompt answered in the terminal leaves the chat", () => withFleet(async (fleet) => {
  const { session, window } = await opened(fleet);
  session.ask(SCREEN);
  await fleet.pass(3000);
  assert.ok(window.find("chat-opt-1"));
  session.key("enter");
  await fleet.pass(3000);
  assert.equal(window.find("chat-opt-1"), null);
}));

test("a waiting command can be edited or deleted, and a chat renamed, by clicking", () => withFleet(async (fleet) => {
  const { session, window } = await opened(fleet, { turnMs: 60000 });
  await window.say("start");
  await fleet.pass(3000);
  await window.say("/one");
  await window.say("/two");
  await fleet.pass(1000);
  const [one, two] = window.panel.held;
  await window.click(`edit-${one.id}`);
  await fleet.pass(500);
  await window.click(`del-${two.id}`);
  await fleet.pass(500);
  assert.equal(window.box(), "/one");
  assert.equal(window.panel.error, null);
  await window.click("chat-title");
  await fleet.pass(100);
  window.panel.titleInput.set_value("My chat");
  window.trouble = (call) => (call.args[2] === "rename" ? { fail: "link down" } : null);
  window.act((cx) => window.panel.titleInput.emit("submit", cx));
  await fleet.pass(1000);
  assert.match(window.panel.error, /Couldn't rename/);
  await fleet.pass(2 * 60000);
  assert.deepEqual(session.heard, ["start"]);
}));
