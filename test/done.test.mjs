import { test } from "node:test";
import assert from "node:assert/strict";
import { parseDone, DoneKind } from "../mods/claude-chat/done.js";

test("a feature becomes a receipt with chips", () => {
  const done = parseDone([
    "Search in chats",
    "Newest first, uses no tokens",
    "Try: ⌘F in any chat · esc closes",
    "- **Short words** match only at a word's start",
    "- **Far jumps** show the messages around it",
    "Checked: searched this chat",
    "Not checked: real keypresses · long remote chats",
    "Shipped: master · not pushed · here",
  ].join("\n"));
  assert.equal(done.kind, DoneKind.Receipt);
  assert.equal(done.title, "Search in chats");
  assert.equal(done.subtitle, "Newest first, uses no tokens");
  assert.equal(done.try, "⌘F in any chat · esc closes");
  assert.equal(done.bullets.length, 2);
  assert.deepEqual(done.unchecked, ["real keypresses", "long remote chats"]);
  assert.deepEqual(done.shipped, ["master", "not pushed", "here"]);
});

test("Was / Why / Now makes a fix", () => {
  const done = parseDone("Sends no longer hang\nWas: stuck on Sending…\nWhy: the link dropped\nNow: it retries\nShipped: 7dd2bb6 · pushed");
  assert.equal(done.kind, DoneKind.Fix);
  assert.equal(done.now, "it retries");
});

test("a title with only chips is one line", () => {
  const done = parseDone("Catch-up is now left of the +\nChecked: screenshot\nShipped: pushed");
  assert.equal(done.kind, DoneKind.Line);
  assert.deepEqual(done.checked, ["screenshot"]);
});

test("each ↩ starts an ask answered by the next line", () => {
  const done = parseDone("Both are in\n↩ the sheet is janky\nThe tap also hit the backdrop\n↩ put the name in the header\nIt replaces Opus\nShipped: pushed");
  assert.equal(done.kind, DoneKind.Asks);
  assert.deepEqual(done.asks, [
    { quote: "the sheet is janky", answer: "The tap also hit the backdrop" },
    { quote: "put the name in the header", answer: "It replaces Opus" },
  ]);
});

test("plain prose stays an ordinary bubble", () => {
  assert.equal(parseDone("Done. The choice you pick now stays blue.\n\nIt's pushed, and the air has it too."), null);
});

test("Your check is kept for the person to answer, and Not tried is a chip", () => {
  const done = parseDone("Cards\n- **One** thing\nYour check: Does it look right?\nNot tried: a dropped link\nShipped: pushed");
  assert.equal(done.check, "Does it look right?");
  assert.deepEqual(done.unchecked, ["a dropped link"]);
  assert.equal(done.kind, DoneKind.Receipt);
});
