import assert from "node:assert/strict";
import test from "node:test";
import { ItemKind, addLines, emptyTranscript } from "../mods/claude-chat/transcript.js";

const itemsOf = (...entries) => {
  const transcript = emptyTranscript();
  addLines(transcript, entries.map((entry) => JSON.stringify(entry)));
  return transcript.items.map(({ kind, agentId, text }) => ({ kind, agentId, text }));
};
const typed = (content) => ({ type: "user", uuid: "u1", message: { content } });

test("a message another session sent with hc is that agent's, without its wrapper", () => {
  const expected = [{ kind: ItemKind.Agent, agentId: "t17h", text: "Leave main.js alone.\n\nThanks" }];
  const message = '<hc from="t17h" reach="hc send t17h">Leave main.js alone.\n\nThanks</hc>';
  assert.deepEqual(itemsOf(typed(message)), expected);
  assert.deepEqual(itemsOf(typed([{ type: "text", text: `<pasted_content id="1">${message}</pasted_content>` }])), expected);
});

test("one that arrives mid-turn shows once, as the agent's", () => {
  const prompt = '<hc from="t17h">hello</hc>';
  assert.deepEqual(itemsOf(
    { type: "queue-operation", operation: "enqueue", content: prompt },
    { type: "attachment", uuid: "a1", attachment: { type: "queued_command", commandMode: "prompt", prompt } },
  ), [{ kind: ItemKind.Agent, agentId: "t17h", text: "hello" }]);
});

test("your own message quoting one stays yours", () => {
  assert.equal(itemsOf(typed('why am i seeing this?\n<hc from="t17h">hello</hc>'))[0].kind, ItemKind.User);
});

test("a message from another Claude session is that session's, named as it calls itself, and shows once", () => {
  const message = '<cross-session-message from="uds:/tmp/cc-socks/1.sock" from-name="Linear panel" from-mode="prompting">\nLeave those to me.\n</cross-session-message>';
  assert.deepEqual(itemsOf(
    { type: "queue-operation", operation: "enqueue", content: message },
    typed(message),
  ), [{ kind: ItemKind.Agent, agentId: "Linear panel", text: "Leave those to me." }]);
});
