// What you pinned, unpinned and marked answered, kept as a small log on the session's own machine, so every Mac's chat
// and the phone show the same. One line per action, "<op> <message id>"; the last one about a message wins.
// Adding a line never rewrites the file, so two chats writing at once can't undo each other.
import { exec } from "herdr";

export const MarkOp = Object.freeze({ Pin: "pin", Unpin: "unpin", Answered: "answered" });

const FILE = 'f="$HOME/.config/herdr-app/data/claude-chat/$1.marks"';

export function parseMarks(text) {
  const pinned = new Map();
  const answered = new Set();
  for (const line of text.split("\n")) {
    const [op, id] = line.trim().split(" ");
    if (!id) continue;
    if (op === MarkOp.Answered) answered.add(id);
    // Set again at the end, so the newest pin comes last.
    if (op === MarkOp.Pin || op === MarkOp.Unpin) { pinned.delete(id); pinned.set(id, op === MarkOp.Pin); }
  }
  const idsWhere = (isPinned) => [...pinned].filter(([, value]) => value === isPinned).map(([id]) => id);
  return { answered: [...answered], pinned: idsWhere(true), unpinned: idsWhere(false) };
}

// What a chat knows that the log doesn't: marks from before there was one, or whose line didn't get written.
export function missingLines(local, log) {
  const decided = new Set([...log.pinned, ...log.unpinned]);
  const lines = (op, ids, known) => ids.filter((id) => !known.has(id)).map((id) => `${op} ${id}`);
  return [...lines(MarkOp.Unpin, local.unpinned, decided), ...lines(MarkOp.Pin, local.pinned, decided), ...lines(MarkOp.Answered, local.answered, new Set(log.answered))];
}

async function onMachine(terminal, script, args) {
  const machine = terminal.includes("/") ? terminal.split("/")[0] : null;
  const id = machine ? terminal.slice(machine.length + 1) : terminal;
  const result = await exec("/bin/sh", ["-c", `${FILE}; ${script}`, "marks", id, ...args], { on: machine, timeout: 15000 });
  if (result.code !== 0) throw new Error(result.stderr.trim() || `marks exited ${result.code}`);
  return result.stdout;
}

export const readMarks = async (terminal) => parseMarks(await onMachine(terminal, '[ ! -f "$f" ] || cat "$f"', []));
export const addMarks = (terminal, lines) => onMachine(terminal, 'mkdir -p "$(dirname "$f")" && printf "%s\\n" "$2" >> "$f"', [lines.join("\n")]);
