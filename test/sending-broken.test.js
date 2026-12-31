// Sends that go wrong on this Mac, and a panel reloaded in the middle of one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { withFleet } from "./support/rig.js";
import { failingOnce, isSend, MINUTE, opened } from "./support/steps.js";
import { brokenSends } from "./support/broken-sends.js";

brokenSends("air");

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
