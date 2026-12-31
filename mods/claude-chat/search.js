// Finding messages in a chat by their words. Plain matching on this Mac: nothing is sent to Claude, so it costs no tokens.

const LEAD_CHARS = 28;
const SNIPPET_CHARS = 180;
const SHORT_WORD_CHARS = 3;
const LETTER = /[\p{L}\p{N}]/u;

// One character in, one character out, so a place in the folded text is the same place in the original.
const fold = (text) => [...text].map((char) => {
  if (char === "’" || char === "‘") return "'";
  if (char === "“" || char === "”") return '"';
  const lower = char.toLowerCase();
  return lower.length === char.length ? lower : char;
}).join("");

// What a message reads like on screen: one line, without the markdown signs around its words.
export const plainText = (text) => text
  .replace(/^\s*(#{1,6}|>)\s+/gm, "").replace(/\*\*|`+/g, "").replace(/\s+/g, " ").trim();

export const wordsOf = (query) => [...new Set(fold(query).split(/\s+/).filter(Boolean))];

// Where a word next turns up. A short one counts only at the start of a word, or "ai" would find "said" and "plain".
function nextPlace(folded, word, from) {
  const isAnywhere = word.length > SHORT_WORD_CHARS || !LETTER.test(word[0]);
  let at = folded.indexOf(word, from);
  while (at > 0 && !isAnywhere && LETTER.test(folded[at - 1])) at = folded.indexOf(word, at + 1);
  return at;
}

const foldedByItem = new WeakMap();
function foldedOf(item, textOf) {
  let entry = foldedByItem.get(item);
  if (!entry) {
    const text = plainText(textOf(item));
    entry = { text, folded: fold(text) };
    foldedByItem.set(item, entry);
  }
  return entry;
}

// Messages holding every word of the query, in any order, newest first. `textOf` gives a message's own words.
export function searchItems(items, query, textOf) {
  const words = wordsOf(query);
  if (words.length === 0) return [];
  const found = [];
  for (const item of items) {
    const { text, folded } = foldedOf(item, textOf);
    if (words.every((word) => nextPlace(folded, word, 0) >= 0)) found.push({ item, text });
  }
  return found.reverse();
}

function placesOf(folded, words) {
  const places = [];
  for (const word of words) {
    for (let at = nextPlace(folded, word, 0); at >= 0; at = nextPlace(folded, word, at + word.length)) places.push({ start: at, end: at + word.length, word });
  }
  return places.sort((a, b) => a.start - b.start || b.end - a.end);
}

// The stretch of a message holding the most of the query's words, cut into pieces that are a match or aren't.
export function snippetPieces(text, query) {
  const places = placesOf(fold(text), wordsOf(query));
  const wordsFrom = (first) => new Set(places.filter((p) => p.start >= first.start && p.end <= first.start + SNIPPET_CHARS - LEAD_CHARS).map((p) => p.word)).size;
  let best = places[0] ?? { start: 0, end: 0 };
  let bestCount = 0;
  for (const place of places.slice(0, 200)) {
    const count = wordsFrom(place);
    if (count > bestCount) [best, bestCount] = [place, count];
  }
  let from = Math.max(0, best.start - LEAD_CHARS);
  // Start at a whole word.
  if (from > 0) {
    const space = text.indexOf(" ", from);
    if (space >= 0 && space < best.start) from = space + 1;
  }
  const to = Math.min(text.length, Math.max(best.end, from + SNIPPET_CHARS));
  const pieces = [];
  const add = (piece, isMatch) => { if (piece) pieces.push({ text: piece, isMatch }); };
  if (from > 0) add("…", false);
  let at = from;
  for (const place of places) {
    if (place.end <= at || place.start < from) continue;
    if (place.start >= to) break;
    const start = Math.max(at, place.start);
    add(text.slice(at, start), false);
    add(text.slice(start, place.end), true);
    at = place.end;
  }
  add(text.slice(at, to), false);
  if (Math.max(at, to) < text.length) add("…", false);
  return pieces;
}
