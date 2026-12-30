// Reads a Claude Code dialog (a permission prompt or a question) off the terminal screen, so the chat can show it
// as a card with buttons and answer it with the same keys a person would press.

const OPTION = /^\s*(❯\s*)?(\d+)\.\s+(.+?)\s*$/;
const RULE = /^\s*[─━-]{6,}\s*$/;
const HINT = /(Enter to (select|confirm)|Esc to (cancel|exit)|↑\/↓|Tab to|ctrl\+\w to)/i;
const DECORATION = /^[\s│╭╮╰╯─]+|[\s│╭╮╰╯─]+$/g;

const tidy = (line) => line.replace(DECORATION, "");

export function readDialog(screen) {
  const lines = screen.split("\n").map(tidy);
  const optionRows = lines.map((line, index) => ({ match: line.match(OPTION), index })).filter((row) => row.match);
  if (optionRows.length < 2) return null;

  const last = optionRows.at(-1).index;
  let first = last;
  for (const row of [...optionRows].reverse()) {
    if (first - row.index > 4) break;
    first = row.index;
  }
  const options = [];
  for (let index = first; index <= last + 3 && index < lines.length; index += 1) {
    const match = lines[index].match(OPTION);
    if (match) options.push({ number: Number(match[2]), label: match[3], detail: "", isSelected: Boolean(match[1]) });
    else if (options.length && lines[index].trim() && !HINT.test(lines[index]) && index <= last + 1) {
      options.at(-1).detail = [options.at(-1).detail, lines[index].trim()].filter(Boolean).join(" ");
    }
  }

  let top = first - 1;
  while (top > 0 && !RULE.test(lines[top - 1]) && first - top < 14) top -= 1;
  const context = lines.slice(top, first).map((l) => l.trim()).filter((l) => l && !HINT.test(l));
  const question = [...context].reverse().find((l) => /\?\s*$/.test(l)) ?? context.at(-1) ?? "";
  const details = context.filter((l) => l !== question);
  return { question, details, options, key: `${question}|${options.map((o) => o.label).join("|")}` };
}

export function keysToChoose(dialog, number) {
  const current = dialog.options.findIndex((o) => o.isSelected);
  const target = dialog.options.findIndex((o) => o.number === number);
  if (target < 0) return [];
  const from = current < 0 ? 0 : current;
  const moves = Array(Math.abs(target - from)).fill(target > from ? "down" : "up");
  return [...moves, "enter"];
}
