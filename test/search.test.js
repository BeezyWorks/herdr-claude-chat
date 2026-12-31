import assert from "node:assert/strict";
import test from "node:test";
import { plainText, searchItems, snippetPieces } from "../mods/claude-chat/search.js";

const items = (...texts) => texts.map((text, i) => ({ id: String(i), text }));
const find = (list, query) => searchItems(list, query, (i) => i.text).map((f) => f.item.id);
const matched = (text, query) => snippetPieces(text, query).filter((p) => p.isMatch).map((p) => p.text);
const joined = (text, query) => snippetPieces(text, query).map((p) => p.text).join("");

test("every word has to be there, in any order and any case, newest first", () => {
  const list = items("Zen is on port 2828", "the port is taken", "PORT of zen");
  assert.deepEqual(find(list, "port zen"), ["2", "0"]);
  assert.deepEqual(find(list, "port nothing"), []);
  assert.deepEqual(find(list, "  "), []);
});

test("curly quotes, code and symbols match as typed", () => {
  const list = items("it doesn’t **work** here", "run `MY_TRANSCRIPTS=1 npm test`", "a (b) [c] .*");
  assert.deepEqual(find(list, "doesn't work"), ["0"]);
  assert.deepEqual(find(list, "my_transcripts=1"), ["1"]);
  assert.deepEqual(find(list, ".*"), ["2"]);
  assert.equal(plainText("## Title\n\n**bold** `code`"), "Title bold code");
});

test("a snippet marks the matches and keeps the rest of the text as it was", () => {
  assert.deepEqual(matched("Zen is on port 2828", "port zen"), ["Zen", "port"]);
  assert.equal(joined("Zen is on port 2828", "port zen"), "Zen is on port 2828");
  assert.deepEqual(matched("reporting", "port reporting"), ["reporting"]);
  assert.deepEqual(matched("İstanbul 😀 port", "port"), ["port"]);
});

test("a long message's snippet is cut around where the words are together", () => {
  const text = `port ${"filler words ".repeat(60)}the zen port is here ${"more filler ".repeat(60)}`;
  assert.deepEqual(matched(text, "zen port"), ["zen", "port"]);
  assert.match(joined(text, "zen port"), /^….*the zen port is here.*…$/);
});

test("a short word matches only where a word starts, a longer one anywhere", () => {
  const list = items("he said it's plain", "needs no AI", "(ai) works", "on aim", "the snapshot");
  assert.deepEqual(find(list, "ai"), ["3", "2", "1"]);
  assert.deepEqual(find(list, "shot"), ["4"]);
  assert.deepEqual(matched("said the AI", "ai"), ["AI"]);
});
