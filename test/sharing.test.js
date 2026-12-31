// Two Macs with the same chat open agree on pins, answered questions and waiting messages, whatever order things land in.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { random, withFleet } from "./support/rig.js";
import { MINUTE } from "./support/steps.js";
import { loadMod } from "./support/modules.js";

const both = async (fleet, options) => {
  const session = fleet.session(options);
  const windows = [await fleet.window(session), await fleet.window(session, { mac: "pro" })];
  await fleet.pass(3000);
  return { session, windows };
};
const pinned = (window) => window.panel.pins().map((p) => p.item.id).sort();

test("pins made on both Macs at once, over a bad link, end up the same on both", () => withFleet(async (fleet) => {
  const dice = random(11);
  const { session, windows } = await both(fleet);
  session.write(...Array.from({ length: 12 }, (_, i) => session.claude(`bubble ${i}`)));
  await fleet.pass(10000);
  windows[1].trouble = (call) => (call.on && dice.chance(0.3) ? dice.pick([{ fail: "down" }, { delay: 4000 }, { timeout: true }]) : null);
  for (let i = 0; i < 30; i += 1) {
    const window = dice.pick(windows);
    window.act((cx) => window.panel.togglePin(dice.pick(window.panel.transcript.items).id, cx));
    await fleet.pass(dice.below(8000));
  }
  windows[1].trouble = () => null;
  await fleet.pass(3 * MINUTE);
  assert.deepEqual(pinned(windows[0]), pinned(windows[1]));
}));

test("a waiting command is sent by exactly one of two open chats", () => withFleet(async (fleet) => {
  const { session, windows } = await both(fleet, { turnMs: 20000 });
  for (let i = 0; i < 5; i += 1) {
    await windows[0].say(`start ${i}`);
    await fleet.pass(3000);
    await windows[i % 2].say(`/compact ${i}`);
    await fleet.pass(2 * MINUTE);
  }
  assert.deepEqual(session.heard.filter((t) => t.startsWith("/")), Array.from({ length: 5 }, (_, i) => `/compact ${i}`));
}));

test("many chats adding and taking at the same instant lose nothing and take nothing twice", () => withFleet(async (fleet) => {
  const { windows } = await both(fleet);
  const { queueOp, QueueOp, newQueueEntry } = await loadMod("claude-chat/queue.js", windows[0].copy);
  const entries = Array.from({ length: 40 }, (_, i) => newQueueEntry(`number ${i} שלום "quoted" \\ %s`));
  await Promise.all(entries.map((e) => queueOp("t1", QueueOp.Add, JSON.stringify(e))));
  const { queue } = await queueOp("t1", QueueOp.List);
  assert.deepEqual(queue.map((e) => e.text).sort(), entries.map((e) => e.text).sort());
  const taken = await Promise.all([...entries, ...entries].map((e) => queueOp("t1", QueueOp.Take, e.id)));
  assert.deepEqual(taken.map((t) => t.taken?.id).filter(Boolean).sort(), entries.map((e) => e.id).sort());
}));

test("a lock left by a crash doesn't block the queue for good", () => withFleet(async (fleet) => {
  const { windows: [window] } = await both(fleet);
  const { queueOp, QueueOp, newQueueEntry } = await loadMod("claude-chat/queue.js", window.copy);
  const folder = path.join(window.mac.home, ".config/herdr-app/data/claude-chat");
  const lock = path.join(folder, "t1.queue.lock");
  fs.mkdirSync(lock, { recursive: true });
  fs.utimesSync(lock, 1, 1);
  // Several find it at once: only one may clear it, and none may lose its turn.
  const adds = Array.from({ length: 20 }, (_, i) => queueOp("t1", QueueOp.Add, JSON.stringify(newQueueEntry(`after a crash ${i}`))));
  await Promise.all(adds);
  assert.equal((await queueOp("t1", QueueOp.List)).queue.length, 20);
}));

test("a queue change whose answer got lost is made once, and its message isn't lost", () => withFleet(async (fleet) => {
  for (const op of ["add", "next", "take"]) {
    const session = fleet.session({ turnMs: 20000 });
    const window = await fleet.window(session);
    await fleet.pass(3000);
    await window.say("start");
    await fleet.pass(2000);
    let isDone = false;
    window.trouble = (call) => (!isDone && call.args[2] === "queue" && call.args[3] === op ? (isDone = true, { failAfter: "link down" }) : null);
    await window.say("/compact");
    await fleet.pass(1000);
    if (op === "take") await window.click(`now-${window.panel.held[0].id}`);
    await fleet.pass(3 * MINUTE);
    assert.ok(isDone, op);
    assert.deepEqual(session.heard, ["start", "/compact"], op);
    assert.equal(window.box(), "", op);
  }
}));
