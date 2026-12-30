// Finding a helper's own transcript: Claude Code saves each helper next to its session, as subagents/agent-<id>.jsonl.
import { exec } from "herdr";

const NEEDLE_CHARS = 50;
const RECENT_FILES = 30;

export const subagentFolder = (sessionPath) => `${sessionPath.replace(/\.jsonl$/, "")}/subagents`;

// A helper that is still running has no id in the session yet, so its file is found by the start of its task.
export async function findHelperFile({ sessionPath, agentId, prompt }, machine) {
  const folder = subagentFolder(sessionPath);
  if (agentId) return `${folder}/agent-${agentId}.jsonl`;
  const needle = (prompt.split("\n")[0].match(/^[^"\\]*/)?.[0] ?? "").slice(0, NEEDLE_CHARS);
  if (!needle) return null;
  const script = `cd "$1" 2>/dev/null || exit 0; for f in $(ls -t agent-*.jsonl 2>/dev/null | head -${RECENT_FILES}); do`
    + ` head -c 6000 "$f" | grep -qF -- "$2" && echo "$1/$f" && exit 0; done`;
  const result = await exec("/bin/sh", ["-c", script, "sh", folder, needle], { on: machine || null, timeout: 10000 })
    .catch(() => ({ code: 1, stdout: "" }));
  return result.stdout.trim() || null;
}
