// Plan usage from the status line JSON that hooks/usage-capture.sh saves.
import { exec, readTextFile } from "herdr";

const USAGE_DIR = ".config/herdr-app/data/claude-chat/usage";
const WARN_AT = 70;
const ALARM_AT = 90;

export async function readUsage(home, terminal) {
  const [machine, address] = terminal.includes("/") ? terminal.split("/") : [null, terminal];
  const read = async (name) => {
    if (!machine) return readTextFile(`${home}/${USAGE_DIR}/${name}.json`);
    const result = await exec("sh", ["-c", `cat "$HOME/${USAGE_DIR}/${name}.json"`], { on: machine, timeout: 5000 });
    return result.code === 0 ? result.stdout : null;
  };
  const text = (await read(address)) ?? (await read("latest"));
  return text ? summarize(JSON.parse(text)) : null;
}

function summarize(status) {
  const limits = status.rate_limits ?? {};
  const windowOf = (raw) => (raw ? { percent: Math.round(raw.used_percentage ?? 0), resetsAt: raw.resets_at ? raw.resets_at * 1000 : null } : null);
  const usage = status.context_window?.current_usage ?? {};
  const contextTokens = (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0) + (usage.cache_read_input_tokens ?? 0);
  return {
    fiveHour: windowOf(limits.five_hour),
    week: windowOf(limits.seven_day),
    cost: status.cost?.total_cost_usd ?? null,
    contextTokens,
    contextSize: status.context_window?.context_window_size ?? null,
  };
}

export const levelColor = (percent, palette, normal) =>
  percent >= ALARM_AT ? palette.red : percent >= WARN_AT ? palette.amber : normal;
