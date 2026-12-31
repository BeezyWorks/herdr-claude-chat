// One send goes wrong, in each way one can, and still arrives exactly once.
import { test } from "node:test";
import assert from "node:assert/strict";
import { withFleet } from "./support/rig.js";
import { failingOnce, isSend, MINUTE, opened, states } from "./support/steps.js";

for (const [name, trouble] of Object.entries({
  "never left": { timeout: true }, "arrived, but the answer was lost": { failAfter: "connection reset" }, "failed at once": { fail: "connection refused" },
})) {
  for (const mac of ["air", "mini"]) {
    for (const isWorking of [false, true]) {
      test(`a send that ${name} still arrives exactly once (${mac === "air" ? "this Mac" : "another Mac"}, Claude ${isWorking ? "working" : "idle"})`, () => withFleet(async (fleet) => {
        const { session, window } = await opened(fleet, { mac, turnMs: 90000, stepMs: 20000 }, { mac: "air" });
        if (isWorking) { await window.say("start"); await fleet.pass(5000); }
        window.trouble = failingOnce(isSend, trouble);
        await window.say("only once please");
        await fleet.pass(8 * MINUTE);
        assert.equal(session.heard.filter((t) => t === "only once please").length, 1);
        assert.deepEqual([...new Set(states(window))], ["sent"]);
      }));
    }
  }
}

test("the panel reloading in the middle of a send neither loses nor repeats it", () => withFleet(async (fleet) => {
  for (const delay of [0, 15, 45, 200, 3000]) {
    const { session, window } = await opened(fleet);
    window.trouble = failingOnce(isSend, { delay: 1000 });
    await window.say("survive this");
    await fleet.pass(delay);
    await window.reload();
    await fleet.pass(3 * MINUTE);
    const isBack = window.box() === "survive this";
    assert.equal(session.heard.length + (isBack ? 1 : 0), 1, `reload after ${delay} ms: heard ${session.heard.length}, back in the box: ${isBack}`);
  }
}));
