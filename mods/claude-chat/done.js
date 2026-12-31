// A "> ✅ <title>" bubble written as labeled lines, drawn as one of four layouts:
//   receipt — a new thing to go use: a subtitle, "Try: …", "- " bullets
//   fix     — "Was: …", "Why: …", "Now: …"
//   asks    — "↩ <the ask>" then the answer on the next line, once per ask
//   line    — just the title, with "Checked:" / "Shipped:" chips
// Any layout takes "Checked: …", "Not tried: …" and "Shipped: …", split on " · " into chips, and "Your check: <question>"
// for something only the person can confirm, answered with the bubble's "> → " choices inside the card.
// A ✅ bubble with none of these lines stays an ordinary bubble.

export const DoneKind = Object.freeze({ Receipt: "receipt", Fix: "fix", Asks: "asks", Line: "line" });

const FIELD = /^(try|was|why|now|checked|not checked|not tried|shipped|your check):\s*(.*)$/i;
export const YOUR_CHECK = /^your check:/im;
const ASK = /^↩\s*(.+)$/;
const BULLET = /^[-•*]\s+(.+)$/;

const chipsOf = (text) => text.split(/\s+·\s+|;\s*/).map((part) => part.trim()).filter(Boolean);

export function parseDone(body) {
  const [first = "", ...lines] = body.split("\n");
  const done = { title: first.trim(), subtitle: "", try: "", was: "", why: "", now: "", check: "", checked: [], unchecked: [], shipped: [], bullets: [], asks: [], notes: [] };
  let hasField = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (!line) continue;
    const field = line.match(FIELD);
    const ask = line.match(ASK);
    const bullet = line.match(BULLET);
    const lastAsk = done.asks[done.asks.length - 1];
    if (field) {
      hasField = true;
      const key = field[1].toLowerCase();
      if (key === "checked") done.checked.push(...chipsOf(field[2]));
      else if (key === "your check") done.check = field[2].trim();
      else if (key === "not checked" || key === "not tried") done.unchecked.push(...chipsOf(field[2]));
      else if (key === "shipped") done.shipped.push(...chipsOf(field[2]));
      else done[key] = field[2].trim();
    } else if (ask) {
      hasField = true;
      done.asks.push({ quote: ask[1].trim(), answer: "" });
    } else if (lastAsk && !lastAsk.answer) {
      lastAsk.answer = line;
    } else if (bullet) {
      done.bullets.push(bullet[1]);
    } else if (!done.subtitle && done.bullets.length === 0 && !hasField) {
      done.subtitle = line;
    } else {
      done.notes.push(line);
    }
  }
  return hasField || done.bullets.length > 0 ? { ...done, kind: kindOf(done) } : null;
}

function kindOf(done) {
  if (done.asks.length > 0) return DoneKind.Asks;
  if (done.was || done.why || done.now) return DoneKind.Fix;
  const hasDetail = done.subtitle || done.try || done.bullets.length > 0 || done.notes.length > 0;
  return hasDetail ? DoneKind.Receipt : DoneKind.Line;
}
