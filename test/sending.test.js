// Whatever you send reaches Claude exactly once, as you wrote it, and the chat never says otherwise.
import { test } from "node:test";
import assert from "node:assert/strict";
import { withFleet } from "./support/rig.js";
import { isSend, MINUTE, opened, states } from "./support/steps.js";

test("a message arrives once and shows once", () => withFleet(async (fleet) => {
  const { session, window } = await opened(fleet);
  await window.say("hello there");
  await fleet.pass(MINUTE);
  assert.deepEqual(session.heard, ["hello there"]);
  assert.deepEqual(window.mine(), [{ text: "hello there", state: "sent" }]);
}));

test("letters typed in the terminal before the chat opened don't end up in the message", () => withFleet(async (fleet) => {
  const session = fleet.session({ hasTranscript: false });
  session.typeInTerminal("can");
  const window = await fleet.window(session);
  await fleet.pass(2000);
  await window.say("can we add a search?");
  await fleet.pass(5000);
  assert.deepEqual(session.heard, ["can we add a search?"]);
  await fleet.pass(3 * MINUTE);
  assert.deepEqual(session.heard, ["can we add a search?"]);
  assert.deepEqual(window.mine(), [{ text: "can we add a search?", state: "sent" }]);
  assert.equal(window.box(), "");
}));

test("a different draft left in the terminal is moved to the chat's box, not sent and not lost", () => withFleet(async (fleet) => {
  const { session, window } = await opened(fleet);
  session.typeInTerminal("remember the milk\nand eggs");
  await window.say("run the tests");
  await fleet.pass(MINUTE);
  assert.deepEqual(session.heard, ["run the tests"]);
  assert.equal(window.box(), "remember the milk\nand eggs");
}));

test("Claude's gray hint in an empty box is not taken for a draft", () => withFleet(async (fleet) => {
  const { session, window } = await opened(fleet);
  session.hint = 'Try "how does <filepath> work?"';
  await window.say("hi");
  await fleet.pass(MINUTE);
  assert.deepEqual(session.heard, ["hi"]);
  assert.equal(window.box(), "");
}));

test("a message Claude Code recorded with something stuck on the front still counts as delivered", () => withFleet(async (fleet) => {
  const { session, window } = await opened(fleet);
  window.trouble = (call) => (isSend(call) ? { delay: 10 } : null);
  const { recorded } = session;
  session.recorded = (text) => recorded.call(session, `i wa${text}`);
  await window.say("i want tehilim campaigns");
  await fleet.pass(2 * MINUTE);
  assert.deepEqual(states(window), ["sent"]);
}));

test("a picture sent from the chat is delivered, though Claude Code records it as [Image #1]", () => withFleet(async (fleet) => {
  const { session, window } = await opened(fleet);
  window.act((cx) => window.panel.draft.emit("paste_other", cx));
  await fleet.pass(1000);
  assert.match(window.box(), /paste-\d+\.png/);
  await window.say("what's wrong here?");
  await fleet.pass(2 * MINUTE);
  assert.equal(session.heard.length, 1);
  assert.deepEqual(states(window), ["sent"]);
}));

test("the same short answer sent many times is sent every time", () => withFleet(async (fleet) => {
  const { session, window } = await opened(fleet);
  for (let i = 0; i < 6; i += 1) { await window.say("yes"); await fleet.pass(10000); }
  assert.equal(session.heard.length, 6);
  assert.deepEqual(states(window), Array(6).fill("sent"));
}));

test("a lost message is reported even if you said the same thing before", () => withFleet(async (fleet) => {
  const { window, session } = await opened(fleet);
  await window.say("yes");
  await fleet.pass(10000);
  session.enter = () => { session.box = ""; };
  await window.say("yes");
  await fleet.pass(2 * MINUTE);
  assert.deepEqual(states(window), ["sent", "failed"]);
}));

test("messages fired off in a burst all arrive, whole and in order", () => withFleet(async (fleet) => {
  const { session, window } = await opened(fleet);
  const texts = Array.from({ length: 25 }, (_, i) => `message number ${i}`);
  window.trouble = (call) => (isSend(call) ? { delay: (call.args.at(-1).length * 37) % 400 } : null);
  for (const text of texts) await window.say(text);
  await fleet.pass(3 * MINUTE);
  assert.deepEqual(session.heard, texts);
  assert.deepEqual(states(window), Array(25).fill("sent"));
}));

test("awkward text arrives unchanged", () => withFleet(async (fleet) => {
  const { session, window } = await opened(fleet);
  const texts = ["שלום, מה שלומך?", "it's \"quoted\" $HOME `whoami` \\n %s", "👩‍👩‍👧 ✅ 日本語", "line one\n\n  indented\nline three", "-n --force", `long ${"word ".repeat(4000)}end`, "<b>not html</b> & more"];
  for (const text of texts) { await window.say(text); await fleet.pass(8000); }
  await fleet.pass(MINUTE);
  assert.deepEqual(session.heard, texts);
  assert.deepEqual(states(window), texts.map(() => "sent"));
}));

test("a send cut off after pasting is finished, not typed twice", () => withFleet(async (fleet) => {
  const { session, window } = await opened(fleet);
  await window.say("earlier message");
  await fleet.pass(10000);
  window.isCutOff = true;
  await window.say("fix the header on the settings page, and check that it still wraps on a narrow window");
  await fleet.pass(3 * MINUTE);
  assert.deepEqual(session.heard.slice(1), ["fix the header on the settings page, and check that it still wraps on a narrow window"]);
}));

test("when a send can't go through, what you're typing meanwhile is kept too", () => withFleet(async (fleet) => {
  const { session, window } = await opened(fleet);
  window.trouble = (call) => (isSend(call) ? { delay: 2000, code: 1 } : null);
  await window.say("first thought");
  window.type("second thought, half typ");
  await fleet.pass(5000);
  assert.equal(window.box(), "first thought\nsecond thought, half typ");
  assert.deepEqual(session.heard, []);
  await fleet.pass(MINUTE);
  assert.match(window.text(), /Couldn't send/);
  window.trouble = () => null;
  window.panel.draft.emit("submit", window.cx);
  await fleet.pass(10000);
  assert.doesNotMatch(window.text(), /Couldn't send/);
}));

test("a message sent mid-turn waits quietly through a very long turn", () => withFleet(async (fleet) => {
  const { session, window } = await opened(fleet, { turnMs: 20 * MINUTE, stepMs: 9 * MINUTE });
  await window.say("start");
  await fleet.pass(5000);
  await window.say("one more thing");
  await fleet.pass(8 * MINUTE);
  assert.deepEqual(states(window), ["sent", "sending"]);
  await fleet.pass(4 * MINUTE);
  assert.deepEqual(states(window), ["sent", "sent"]);
  assert.deepEqual(session.heard, ["start", "one more thing"]);
}));

test("stopping Claude never loses or repeats messages waiting for it", () => withFleet(async (fleet) => {
  const { session, window } = await opened(fleet, { turnMs: 5 * MINUTE, stepMs: 4 * MINUTE });
  await window.say("start");
  await fleet.pass(5000);
  await window.say("first correction for you");
  await window.say("second correction for you");
  await fleet.pass(1000);
  await window.click(`now-${window.panel.pending[0].id}`);
  await fleet.pass(2 * MINUTE);
  assert.equal(session.heard.length, 2);
  assert.match(session.heard[1], /first correction for you\nsecond correction for you/);
  assert.equal(window.mine().some((m) => m.state !== "sent"), false);
}));
