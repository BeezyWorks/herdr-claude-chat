// Optional: when herdr-pocket (a phone app for Herdr, with a small server on each Mac) runs on your Macs, a chat for a session
// on another Mac reads and sends through that Mac's own pocket server over the tailnet, instead of over Herdr's link
// between machines. Only the result crosses the network, so a slow link can't time a read out or cut a send in half.
// Without ~/.config/herdr-pocket/config.json, nothing here is used and the chat works as before.
import { exec, home } from "herdr";

const CONFIG = ".config/herdr-pocket/config.json";
const HEADER = ".config/herdr-app/data/claude-chat/pocket-header";
const CONFIG_RETRY_MS = 60000;
const READ_TIMEOUT_S = 60;
const SEND_TIMEOUT_S = 30;

let config = null;
let checkedAt = 0;

async function loadConfig() {
  if (config || Date.now() - checkedAt < CONFIG_RETRY_MS) return config;
  checkedAt = Date.now();
  const read = await exec("cat", [`${home()}/${CONFIG}`], { timeout: 5000 });
  if (read.code !== 0) return null;
  const machines = JSON.parse(read.stdout).machines ?? [];
  // The key goes to a private header file, so it never appears in a command line.
  const saved = await exec("/bin/sh", ["-c", 'umask 077; printf "x-pocket-key: %s\\n" "$(plutil -extract key raw -o - "$1")" > "$2"', "pocket", `${home()}/${CONFIG}`, `${home()}/${HEADER}`], { timeout: 5000 });
  if (saved.code !== 0) return null;
  config = { urls: new Map(machines.map((m) => [m.name, m.url])) };
  return config;
}

export const pocketUrl = async (machine) => (machine ? (await loadConfig())?.urls.get(machine) ?? null : null);

async function curl(url, args, timeoutSeconds) {
  const result = await exec("curl", ["-sS", "--compressed", "-m", String(timeoutSeconds), "-H", `@${home()}/${HEADER}`, "-w", "\n%{http_code}", ...args, url], { timeout: (timeoutSeconds + 5) * 1000 });
  if (result.code !== 0) throw new Error(`pocket: ${result.stderr.trim() || `curl exited ${result.code}`}`);
  const cut = result.stdout.lastIndexOf("\n");
  const status = Number(result.stdout.slice(cut + 1));
  const body = result.stdout.slice(0, cut);
  if (status !== 200) throw new Error(`pocket: ${safeMessage(body) ?? `answered ${status}`}`);
  return body;
}

const safeMessage = (body) => {
  try {
    return JSON.parse(body).message ?? null;
  } catch {
    return null;
  }
};

const historyUrl = (base, session, query) => `${base}/api/history?session=${encodeURIComponent(session)}&${query}`;

export const pocketHistorySize = async (base, session) => Number(await curl(historyUrl(base, session, "measure=1"), [], READ_TIMEOUT_S));

// "<bytes used>\n<lines>", the same as the chat's own CHUNK_SCRIPT.
export const pocketHistory = (base, session, { from, length, isSkippingPartial }) =>
  curl(historyUrl(base, session, `from=${from}&length=${length}${isSkippingPartial ? "&skip=1" : ""}`), [], READ_TIMEOUT_S);

export const pocketSend = (base, session, text) =>
  curl(`${base}/api/send`, ["-X", "POST", "-H", "content-type: application/json", "--data-binary", JSON.stringify({ session, text, isTyped: false })], SEND_TIMEOUT_S);
