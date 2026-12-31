// What you type before a new session's chat has opened ends up in the chat's box, once, as you typed it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { withFleet } from "./support/rig.js";

const HINT = 'Try "how does <filepath> work?"';
const newChat = async (fleet, { early = "", isAuto = true, mac = "air", draft = "" } = {}) => {
  const session = fleet.session({ mac, hasTranscript: false });
  const { key } = session;
  session.key = (name) => { if (name.length === 1) session.box += name; else key.call(session, name); };
  session.hint = HINT;
  if (early) session.typeInTerminal(early);
  const window = await fleet.window(session, { mac: "air" });
  if (isAuto) window.memory.set("claude-chat.auto-opened", { [window.address]: fleet.now });
  if (draft) window.type(draft);
  return { session, window };
};

for (const mac of ["air", "mini"]) {
  test(`early typing moves to the front of the box, with its last space (session on ${mac})`, () => withFleet(async (fleet) => {
    const { session, window } = await newChat(fleet, { mac, early: "can we ", draft: "add search" });
    await fleet.pass(5000);
    assert.equal(window.box(), "can we add search");
    assert.equal(session.box, "");
    await window.say("?");
    await fleet.pass(60000);
    assert.deepEqual(session.heard, ["can we add search?"]);
  }));
}

test("letters that show up only once Claude Code has started are brought over too", () => withFleet(async (fleet) => {
  const { session, window } = await newChat(fleet);
  session.screen = "starting";
  await fleet.pass(4000);
  session.screen = null;
  await fleet.pass(300);
  session.typeInTerminal("one\ntwo");
  await fleet.pass(3000);
  assert.equal(window.box(), "one\ntwo");
  assert.equal(session.box, "");
}));

test("Claude's gray hint stays out of the box", () => withFleet(async (fleet) => {
  const { session, window } = await newChat(fleet);
  await fleet.pass(20000);
  assert.equal(window.box(), "");
  assert.equal(session.box, "");
  assert.deepEqual(session.keys, []);
}));

test("a chat opened on an older session leaves the terminal's text alone, and so does one past its start", () => withFleet(async (fleet) => {
  const old = await newChat(fleet, { early: "a draft", isAuto: false });
  const fresh = await newChat(fleet);
  await fleet.pass(20000);
  fresh.session.typeInTerminal("typed there on purpose");
  await fleet.pass(20000);
  assert.equal(old.session.box, "a draft");
  assert.equal(fresh.session.box, "typed there on purpose");
  assert.equal(fresh.window.box(), "");
}));

test("a message sent at once isn't mixed with early typing, and neither is lost", () => withFleet(async (fleet) => {
  const { session, window } = await newChat(fleet, { early: "remember the milk" });
  await window.say("run the tests");
  await fleet.pass(30000);
  assert.deepEqual(session.heard, ["run the tests"]);
  assert.equal(window.box(), "remember the milk");
}));

test("early typing is in the box within a second, though the terminal redraws late and reading its history is slow", () => withFleet(async (fleet) => {
  const { session, window } = await newChat(fleet, { early: "this is a te" });
  const { key, view } = session;
  let stale = null;
  session.key = (name) => { const drawn = view.call(session); if (!stale) { stale = drawn; fleet.after(200, () => { stale = null; }); } key(name); };
  session.view = () => stale ?? view.call(session);
  window.trouble = (call) => (call.command === "read" && call.args.includes("--lines") ? { delay: 2500 } : null);
  window.type("st ");
  await fleet.pass(1000);
  assert.equal(window.box(), "this is a test ");
  assert.equal(session.box, "");
}));
