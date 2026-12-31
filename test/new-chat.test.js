// A chat reloaded before it has any messages, as happens when the panel is installed while one is opening.
import { test } from "node:test";
import assert from "node:assert/strict";
import { withFleet } from "./support/rig.js";
import { MINUTE } from "./support/steps.js";

const texts = (window) => window.panel.transcript.items.map((i) => i.text);

test("a brand-new chat reloaded before its first message still shows, and still works", () => withFleet(async (fleet) => {
  for (const delay of [0, 30, 300, 2000, 15000]) {
    for (const mac of ["air", "mini"]) {
      const session = fleet.session({ hasTranscript: false, mac });
      const window = await fleet.window(session, { mac: "air" });
      await fleet.pass(delay);
      await window.reload();
      await fleet.pass(5000);
      assert.ok(window.find("send") && window.find("chat-title"), `${mac}, reloaded after ${delay} ms`);
      await window.say("hello");
      await fleet.pass(MINUTE);
      assert.deepEqual([session.heard, texts(window)], [["hello"], ["hello", "Reply 1"]], `${mac}, reloaded after ${delay} ms`);
    }
  }
}));
