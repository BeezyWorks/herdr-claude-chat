// The link to another Mac is slow and keeps dropping, and nothing is lost, doubled or falsely called undelivered.
import assert from "node:assert/strict";
import { random, withFleet } from "./rig.js";
import { MINUTE, opened, states } from "./steps.js";

const BROKEN = [{ timeout: true }, { fail: "link down" }, { delay: 5000 }, { failAfter: "link down" }];

export const badLink = (seed) => withFleet(async (fleet) => {
  const dice = random(seed);
  const { session, window } = await opened(fleet, { mac: "mini", turnMs: 15000, stepMs: 4000 }, { mac: "air" });
  window.trouble = (call) => (call.on && dice.chance(0.2) ? dice.pick(BROKEN) : null);
  const sent = [];
  for (let i = 0; i < 20; i += 1) {
    const text = `seed ${seed} message ${i} ${"x".repeat(dice.below(80))}`.trim();
    sent.push(text);
    await window.say(text);
    await fleet.pass(dice.below(2 * MINUTE));
  }
  window.trouble = () => null;
  await fleet.pass(8 * MINUTE);
  assert.deepEqual(sent.map((text) => session.heard.filter((h) => h === text).length), sent.map(() => 1));
  assert.deepEqual([...new Set(states(window))], ["sent"]);
});
