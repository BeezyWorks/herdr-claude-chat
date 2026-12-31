// A working day of random use, repeated exactly for each seed. After every step the chat must draw, and at the end
// every message must have reached Claude once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { random, withFleet } from "./support/rig.js";
import { MINUTE, opened, states } from "./support/steps.js";

const STEPS = 150;

for (const seed of [21, 22, 23]) {
  test(`a day of random use, run ${seed}`, () => withFleet(async (fleet) => {
    const dice = random(seed);
    const { session, window } = await opened(fleet, { turnMs: 20000, stepMs: 5000 });
    const sent = [];
    const say = async (text) => { sent.push(text); await window.say(text); };
    const anyItem = () => window.panel.transcript.items.length > 0 && dice.pick(window.panel.transcript.items);
    const actions = {
      say: () => say(`note ${sent.length}: ${"word ".repeat(1 + dice.below(12))}`.trim()),
      burst: async () => { for (let i = 0; i < 3; i += 1) await say(`quick ${sent.length}`); },
      lines: () => say(`list ${sent.length}:\n- a\n\n- b`),
      command: () => say(`/do-it ${sent.length}`),
      stop: async () => { if (window.find("stop")) await window.click("stop"); },
      reload: () => window.reload(),
      look: () => { window.isShown = !window.isShown; },
      sheet: () => window.act((cx) => window.panel.setDropOpen(dice.pick(["questions", "pins", "links", "find", null]), cx)),
      pin: () => { const item = anyItem(); if (item) window.act((cx) => window.panel.togglePin(item.id, cx)); },
      open: () => { const item = anyItem(); if (item) window.act((cx) => window.panel.toggle(item.id, cx)); },
      earlier: async () => { if (window.find("earlier")) await window.click("earlier"); },
      reply: () => session.write(session.claude(dice.pick(["> ❓ Go?\n> → Yes\n> → No", "> ✅\nDone", "> 📌 Link\nhttps://x.y", "plain", "> ⏳\nstill going", "> 📋 Fixes\n1. **A** · Seen · Suggested\n> → Build"]))),
      hiccup: () => { let left = 3; window.trouble = () => (left-- > 0 ? dice.pick([{ fail: "oops" }, { delay: 3000 }, { failAfter: "oops" }]) : null); },
    };
    for (let i = 0; i < STEPS; i += 1) {
      const name = dice.pick(Object.keys(actions));
      try {
        await actions[name]();
        await fleet.pass(dice.pick([0, 50, 700, 5000, 60000]));
        window.draw();
      } catch (error) {
        throw new Error(`step ${i} (${name}): ${error.stack}`);
      }
    }
    window.trouble = () => null;
    await fleet.pass(12 * MINUTE);
    // Stopping Claude joins the messages waiting for it into one.
    const lines = session.heard.flatMap((t) => (/^(note|quick|\/do-it) .*\n/.test(t) || /\n(note|quick|list|\/do-it) /.test(t) ? t.split(/\n(?=note |quick |list |\/do-it )/) : [t]));
    assert.deepEqual([...lines].sort(), [...sent].sort());
    assert.deepEqual([...new Set(states(window))], ["sent"]);
    assert.equal(window.box(), "");
    assert.ok(window.watches.length <= 1, `${window.watches.length} folder watches`);
    assert.ok(fleet.timers.length < 60, `${fleet.timers.length} timers left running`);
  }));
}
