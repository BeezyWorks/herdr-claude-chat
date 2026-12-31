import { appHome, exec, home, readTextFile } from "herdr";

const WHISPER_CANDIDATES = ["/opt/homebrew/bin/whisper-cli", "/usr/local/bin/whisper-cli"];
const FFMPEG_CANDIDATES = ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"];
const STOP_WAIT_MS = 4000;
const STOP_POLL_MS = 100;

export const voiceFolder = () => `${home()}/.config/herdr-app/data/claude-chat/whisper`;
const modelPath = () => `${voiceFolder()}/ggml-base.en.bin`;
const MODEL_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin";
let modelDownload = null;

const sh = (script, timeout = 15000) => exec("/bin/sh", ["-c", script], { timeout });
const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`;

async function firstExisting(paths) {
  const result = await sh(paths.map((p) => `[ -x ${quote(p)} ] && echo ${quote(p)} && exit 0;`).join(" ") + " exit 1");
  return result.code === 0 ? result.stdout.trim() : null;
}

function ensureModel() {
  const model = quote(modelPath());
  modelDownload ??= sh(`[ -s ${model} ] || { mkdir -p ${quote(voiceFolder())} && curl -fsSL -o ${model}.part ${MODEL_URL} && mv ${model}.part ${model}; }`, 600000)
    .then((result) => {
      if (result.code !== 0) throw new Error(`Couldn't download the speech model: ${result.stderr.trim()}`);
    })
    .catch((error) => { modelDownload = null; throw error; });
  return modelDownload;
}

// ffmpeg's first input is often a silent virtual device (Teams, Zoom), so record from the Mac's chosen input by name.
async function defaultInput() {
  const result = await sh("system_profiler SPAudioDataType 2>/dev/null | grep -B12 'Default Input Device: Yes' | grep -E '^ {8}[^ ].*:$' | tail -1", 20000);
  const name = result.stdout.trim().replace(/:$/, "");
  return name || "0";
}

export async function startRecording() {
  ensureModel().catch(() => {});
  const ffmpeg = await firstExisting(FFMPEG_CANDIDATES);
  if (!ffmpeg) throw new Error("ffmpeg isn't installed (brew install ffmpeg)");
  const path = `${voiceFolder()}/take-${Date.now()}.wav`;
  const input = await defaultInput();
  // ffmpeg alone is backgrounded so $! is its pid; stopping it is what finishes the file.
  const result = await sh(`mkdir -p ${quote(voiceFolder())}; ${quote(ffmpeg)} -nostdin -loglevel error -f avfoundation -i ${quote(`:${input}`)}`
    + ` -ar 16000 -ac 1 -y ${quote(path)} >/dev/null 2>${quote(path)}.log & echo $!`);
  const pid = Number(result.stdout.trim());
  if (!pid) throw new Error(`Couldn't start recording: ${result.stderr.trim()}`);
  return { pid, path };
}

export async function stopRecording({ pid }) {
  await sh(`kill -INT ${pid} 2>/dev/null; i=0; while kill -0 ${pid} 2>/dev/null && [ $i -lt ${STOP_WAIT_MS / STOP_POLL_MS} ]; do sleep 0.1; i=$((i+1)); done; kill -9 ${pid} 2>/dev/null; true`);
}

// Mattaniah's Hebrew words, kept on roburt, make both steps better. Only on a Mac set up for them (herdr-pocket's
// desktop/install.sh leaves here.js), so nothing said on any other Mac goes there.
const WORDS_SERVER = "https://roburt.tail1351b3.ts.net:11443/api";
const WORDS_IN_PROMPT = 45;
async function askWords(name, body, seconds) {
  if (!await readTextFile(`${appHome()}/mods/top/here.js`).catch(() => null)) return null;
  const { code, stdout } = await exec("curl", ["-sS", "--max-time", String(seconds), "-H", "content-type: application/json", "--data-raw", JSON.stringify(body), `${WORDS_SERVER}/${name}`], { timeout: (seconds + 2) * 1000 }).catch(() => ({ code: 1 }));
  if (code !== 0) return null;
  try { const answer = JSON.parse(stdout); return answer.ok ? answer : null; } catch { return null; }
}
// The words it still got wrong, put right; as it was if that can't be done quickly.
export const adjusted = async (text) => (await askWords("adjust", { text }, 9))?.text ?? text;

export async function transcribe({ path }) {
  const whisper = await firstExisting(WHISPER_CANDIDATES);
  if (!whisper) throw new Error("whisper.cpp isn't installed (brew install whisper-cpp)");
  await ensureModel();
  const known = (await askWords("words", {}, 2))?.words.slice(0, WORDS_IN_PROMPT).map(({ word }) => word).join(", ");
  const result = await sh(`${quote(whisper)} -m ${quote(modelPath())} -f ${quote(path)} -nt -np -l en${known ? ` --prompt ${quote(`${known}.`)}` : ""} 2>/dev/null; rm -f ${quote(path)} ${quote(path)}.log`, 120000);
  return result.stdout.replace(/\[[A-Z_ ]+\]|\([^)]*\)/g, " ").replace(/\s+/g, " ").trim();
}

export async function recordingError({ path }) {
  const result = await sh(`cat ${quote(path)}.log 2>/dev/null`);
  return result.stdout.trim();
}
