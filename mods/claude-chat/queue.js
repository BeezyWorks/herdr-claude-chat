// Messages queued while Claude is working live in a file on the session's own machine,
// so every Mac's chat shows the same queue and exactly one of them sends each message.
import { exec } from "herdr";

const MARK = "<<queue>>\n";
const SEND_GAP_S = 5;
const LOCK_ABANDONED_S = 5;

const QUEUE_SCRIPT = `
f="$HOME/.config/herdr-app/data/claude-chat/$2.queue"
mkdir -p "$(dirname "$f")" && touch "$f"
# A turn takes milliseconds, so a lock this old was left by a crash; a long wait alone only means a busy queue.
is_abandoned() { [ -n "$(find "$f.lock" -maxdepth 0 -mtime +${LOCK_ABANDONED_S}s 2>/dev/null)" ]; }
until mkdir "$f.lock" 2>/dev/null; do
  # Looked at again once only one caller may clear it, so nobody clears the lock of whoever came next.
  if is_abandoned && mkdir "$f.clearing" 2>/dev/null; then
    is_abandoned && rmdir "$f.lock" 2>/dev/null
    rmdir "$f.clearing"
  fi
  sleep 0.05
done
trap 'rmdir "$f.lock"' EXIT
# What was done under which call id, so a call repeated because its answer got lost gets the same answer again.
done="$f.done"; touch "$done"
again=""
[ -n "$5" ] && again=$(grep -F "$5 " "$done" | head -n 1)
note() { [ -n "$5" ] && { tail -n 50 "$done"; printf '%s %s\\n' "$5" "$6"; } > "$done.tmp" && mv "$done.tmp" "$done"; }
if [ -n "$again" ]; then
  [ "$1" = add ] || printf '%s\\n' "\${again#* }"
else case "$1" in
  add) printf '%s\\n' "$3" >> "$f"; note "$1" "$2" "$3" "$4" "$5" "" ;;
  take)
    line=$(grep -F "\\"id\\":\\"$3\\"" "$f" | head -n 1)
    grep -v -F "\\"id\\":\\"$3\\"" "$f" > "$f.tmp"; mv "$f.tmp" "$f"
    printf '%s\\n' "$line"
    [ -n "$line" ] && note "$1" "$2" "$3" "$4" "$5" "$line" ;;
  next)
    now=$(date +%s); last=$(cat "$f.sent" 2>/dev/null || echo 0)
    if [ -s "$f" ] && [ $((now - last)) -ge "$4" ]; then
      line=$(head -n 1 "$f")
      printf '%s\\n' "$line"
      tail -n +2 "$f" > "$f.tmp"; mv "$f.tmp" "$f"
      echo "$now" > "$f.sent"
      note "$1" "$2" "$3" "$4" "$5" "$line"
    fi ;;
esac; fi
printf '${MARK.trim()}\\n'
cat "$f"
`;

export const QueueOp = Object.freeze({ List: "list", Add: "add", Take: "take", Next: "next" });

const parseEntries = (text) => text.split("\n").filter(Boolean).flatMap((line) => {
  try {
    return [JSON.parse(line)];
  } catch (error) {
    console.log(`claude-chat: skipped a broken queue line: ${error}`);
    return [];
  }
});

export const newCallId = () => `call-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;

export const newQueueEntry = (text) => ({
  id: `held-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
  text,
  at: new Date().toISOString(),
});

// `next` takes the first entry, unless another Mac sent one in the last few seconds and Claude hasn't picked it up yet.
// A `callId` makes a change safe to repeat when its answer never came: it is made once.
export async function queueOp(terminal, op, arg = "", callId = "") {
  const machine = terminal.includes("/") ? terminal.split("/")[0] : null;
  const id = machine ? terminal.slice(machine.length + 1) : terminal;
  const args = ["-c", QUEUE_SCRIPT, "queue", op, id, arg, String(SEND_GAP_S), callId];
  const result = await exec("/bin/sh", args, { on: machine, timeout: 15000 });
  if (result.code !== 0) throw new Error(result.stderr.trim() || `queue ${op} exited ${result.code}`);
  const at = result.stdout.indexOf(MARK);
  if (at < 0) throw new Error(`queue ${op} gave no listing`);
  return {
    taken: parseEntries(result.stdout.slice(0, at))[0] ?? null,
    queue: parseEntries(result.stdout.slice(at + MARK.length)),
  };
}
