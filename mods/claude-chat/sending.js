// What the chat needs to know to send a message exactly once: what is sitting in Claude Code's message box, and
// whether a message in the transcript is the one that was sent.

const RULE = /─{8,}\s*$/;
const HINT = /^Try "/;
const PASTED_CHIP = /\[Pasted text #\d+/;
const PICTURE_PATH = /"[^"\n]+\.(?:png|jpe?g|gif|webp)"|\S+\.(?:png|jpe?g|gif|webp)\b/gi;
const PICTURE_MARK = /\[Image #\d+\]|_\[image\]_/g;
// The screen indents the box by the "❯ " in front of it.
const INDENT = 2;

const lettersOf = (text) => text.replace(/\s+/g, "");

// The text in the box between the last two rules on screen, or null when no box is showing. Claude Code follows its ❯
// with a no-break space there. A line that was only wrapped to fit is joined back up.
export function readBox(screen) {
  const lines = screen.split("\n");
  const bottom = lines.findLastIndex((line) => RULE.test(line));
  const top = lines.findLastIndex((line, index) => index < bottom && RULE.test(line));
  if (top < 0 || !/^\s*❯/.test(lines[top + 1])) return null;
  const width = lines[bottom].trimEnd().length;
  const rows = lines.slice(top + 1, bottom).map((line, index) => (index === 0 ? line.replace(/^\s*❯\s?/, "") : line.replace(/^\s{1,2}/, "")).trimEnd());
  const text = rows.reduce((all, row, index) => {
    const isWrapped = rows[index - 1].length + 1 + row.split(" ")[0].length + INDENT >= width;
    return `${all}${isWrapped ? " " : "\n"}${row}`;
  });
  return { text: text.trim(), rows: rows.length };
}

export const isHint = (text) => HINT.test(text);
export const isPastedChip = (text) => PASTED_CHIP.test(text);
export const isWhole = (boxText, message) => lettersOf(boxText) === lettersOf(message);

// Leftover text that is only the start of this message (typed in the terminal before the chat opened, then again here),
// or that already has the message in it, is nothing to keep.
export const isPartOf = (leftover, message) => {
  const [left, whole] = [lettersOf(leftover), lettersOf(message)];
  return whole.startsWith(left) || left.includes(whole);
};

const plain = (text) => text.replace(PICTURE_MARK, " ").replace(PICTURE_PATH, " ").replace(/[^\S\n]+/g, " ").replace(/ ?\n\s*/g, "\n").trim();
const hasPicture = (text) => text.search(PICTURE_MARK) >= 0;

// Whether what Claude Code recorded is this message: it swaps pictures' paths for [Image #1], joins messages that waited
// together, and keeps whatever was already in its box in front.
export function isSameMessage(recorded, sent) {
  const [there, here] = [plain(recorded), plain(sent)];
  if (!here) return hasPicture(recorded);
  return there === here || there.endsWith(here) || `\n${there}\n`.includes(`\n${here}\n`);
}
