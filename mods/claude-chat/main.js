// A chat view of a Claude Code session running in a Herdr terminal.
// Props: { terminal: "t2x" }. Reads the transcript the label-transcript hook names on that terminal,
// and sends what you type to it with `hc send`.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea, InputState, Input, ScrollHandle, TextView } from "gpui-base";
import { appHome, closeOverlay, openOverlay, props, theme, terminals, agents, panes, spaces, settings, shared, setShared, run, hc, exec, home, watchFolder, writeTextFile, readTextFile, checking, pickFiles } from "herdr";
import * as herdr from "herdr";
import * as fs from "fs/promises";
import { loadCommands, matchCommands } from "./commands.js";
import { readUsage, levelColor } from "./usage.js";
import { usageRings } from "./rings.js";
import { readDialog, keysToChoose } from "./prompt.js";
import { parseRequest, isAsk, emptyAnswer, isAnswered, pick, askOutput, allowOutput, denyOutput, describeRequest, suggestionLabel } from "./ask.js";
import { collectLinks, fetchPr, fetchBranchPr, openUrl, PrState, PR_STATE_LABELS } from "./shelf.js";
import { parseFindings, pickedNumbers, answerText, tagTone, TagTone } from "./findings.js";
import { pocketUrl, pocketHistory, pocketHistorySize, pocketSend } from "./pocket.js";
import { parseDone, DoneKind, YOUR_CHECK } from "./done.js";
import { parseStatus, parsePluginMessage, splitPastes, PASTE_TAG, linkTickets, collectTickets } from "./extras.js";
import { MarkOp, addMarks, missingLines, readMarks } from "./marks.js";
import { readBox, isHint, isPastedChip, isWhole, isPartOf, isSameMessage } from "./sending.js";
import { queueOp, QueueOp, newQueueEntry, newCallId } from "./queue.js";
import { adjusted, startRecording, stopRecording, transcribe, recordingError } from "./voice.js";
import { chatTokens, runOutputTokens, addLines, emptyTranscript, ItemKind, HelperStatus, stepsTitle, stepSummary, stepDetail } from "./transcript.js";
import { findHelperFile } from "./helpers.js";
import { searchItems, snippetPieces } from "./search.js";
import { ArtifactKind, ARTIFACT_LIST_WIDTH, SNAPSHOT_ASPECT, artifactsOfChat, artifactsOfSteps, manifestPath, openLabel, parseManifest } from "./artifacts.js";
import { artifactsState, artifactsStateKey, openArtifacts } from "./artifacts-window.js";
import { sheetLayout, SHEET_BAR_HEIGHT, BACKGROUND_LIST_WIDTH, BackgroundKind, backgroundState, backgroundStateKey, backgroundSheetKey, defaultSelection, openBackground } from "./background.js";

// macOS's San Francisco, as Messages uses.
const SYSTEM_FONT = ".SystemUIFont";

// When claude-chat-auto opened each new session's chat.
const AUTO_OPENED_KEY = "claude-chat.auto-opened";
const EARLY_TYPING_LIMIT_MS = 15000;
const EARLY_TYPING_LOOK_MS = 250;
const EARLY_TYPING_EMPTY_LOOKS = 6;
const KEY_SHOWS_LIMIT_MS = 1000;
const TRANSCRIPT_LABEL = "claude.transcript";
const MODEL_LABEL = "claude.model";
// Crab colors per model.
const MODELS = [
  { key: "opus", name: "Opus", color: "#4A8FE7", icon: "mods/claude-chat/icons/models/claude-opus.svg" },
  { key: "sonnet", name: "Sonnet", color: "#D97757", icon: "mods/claude-chat/icons/models/claude.svg" },
  { key: "haiku", name: "Haiku", color: "#3FA66B", icon: "mods/claude-chat/icons/models/claude-haiku.svg" },
  { key: "fable", name: "Fable", color: "#9B6BD6", icon: "mods/claude-chat/icons/models/claude.svg" },
];
const UNKNOWN_MODEL = { key: "claude", name: "Claude", color: "#D97757", icon: "mods/claude-chat/icons/models/claude.svg" };
const COMPUTER_COLORS_KEY = "zen.computerColors";
// Optional: a sidebar mod that sorts tabs into folders can publish shared "tab.kinds" (maps a tab to a folder key) and "zen.folders" (names them per space); the header shows the folder when they exist.
const TAB_FOLDER_KEY = "tab.kinds";
const FOLDERS_KEY = "zen.folders";
const META_FOLDER_COLOR = "#6b7a2a";
// The Mac that opens a chat names the session its own way: "air/t12" from here is just "t12" on the Air, and the
// Air's "t12" is "air/t12" here. Resolve to this window's name for it.
const localAddress = (address) => {
  if (!address) return null;
  const all = terminals();
  if (all.some((t) => t.address === address)) return address;
  const bare = address.includes("/") ? address.split("/")[1] : address;
  if (all.some((t) => t.address === bare)) return bare;
  const remote = all.filter((t) => t.address.endsWith(`/${bare}`) && t.labels?.["claude.chat"] === "open");
  return remote.length === 1 ? remote[0].address : address;
};
const hostKey = (host) => (host ?? "").toLowerCase().replace(/\.local$/, "");

// When the opener said which Mac the session is on, that settles it even where a short name also exists here.
async function addressOnHost(address, host) {
  const own = await exec("hostname", []).catch(() => null);
  if (!own || hostKey(own.stdout.trim()) === hostKey(host)) return null;
  const listed = await hc(["machine", "ls"]).catch(() => null);
  const machines = listed?.code === 0 ? JSON.parse(listed.stdout).machines ?? [] : [];
  const machine = machines.find((m) => hostKey(m.host) === hostKey(host) || hostKey(m.target) === hostKey(host));
  return machine ? `${machine.name}/${address.split("/").at(-1)}` : null;
}
const machineOf = (address) => (address?.includes("/") ? address.split("/")[0] : "");
const tidyComputerName = (name) => name.trim().replace(/^.*[’']s\s+/, "");
const modelOf = (id) => MODELS.find((m) => String(id ?? "").includes(m.key)) ?? UNKNOWN_MODEL;
const BUBBLE_SHARE = 0.78;
const REFRESH_FALLBACK_MS = 4000;
const SHELF_REFRESH_MS = 60000;
const SHELF_PR_LIMIT = 3;
const SHELF_SLACK_LIMIT = 2;
const PR_STATE_COLORS = {
  [PrState.Merged]: "#AF52DE", [PrState.Closed]: "#8E8E93", [PrState.Draft]: "#8E8E93", [PrState.Conflicts]: "#FF3B30",
  [PrState.Approved]: "#34C759", [PrState.ChangesRequested]: "#FF9F0A", [PrState.InReview]: "#0A84FF",
};
const CHUNK_BYTES = 6000000;
// Another Mac's transcript comes over a link that can be slow (tens of KB/s over the tailnet), so it comes in smaller
// pieces with more time each, and a first look reads only its tail.
const REMOTE_CHUNK_BYTES = 500000;
const SEND_RETRY_DELAYS_MS = [3000, 10000, 30000, 60000, 120000];
// A bit more than the 30 seconds after which Herdr stops an `hc` command, so by then a send is over either way.
const SEND_LIMIT_MS = 40000;
const READ_WAIT_MS = 3000;
const READ_GIVE_UP_MS = 5 * 60 * 1000;
const RESEND_AGE_LIMIT_MS = 10 * 60 * 1000;
const RECENT_MESSAGES = 200;
const sendingKey = (terminal) => `claude-chat.sending.${terminal}`;
const REMOTE_TAIL_BYTES = 1500000;
const CHUNK_TIMEOUT_MS = 30000;
const REMOTE_CHUNK_TIMEOUT_MS = 60000;
// Prints how many bytes it read, then the text up to the last whole line from that offset (growing past a line longer
// than the size), minus what the chat never shows: Claude Code's copies of each API request, and pasted pictures,
// which are most of a transcript's bytes. With a fourth argument it first drops the partial line it started inside.
const CHUNK_SCRIPT = String.raw`open(F, "<:raw", $ARGV[0]) or die "$!\n"; seek(F, $ARGV[1], 0); my $b = ""; my $n;
do { $n = read(F, my $more, $ARGV[2]); $b .= $more; } while ($n && rindex($b, "\n") < 0);
my $i = rindex($b, "\n"); my $out = $i < 0 ? "" : substr($b, 0, $i + 1); my $used = length($out);
if ($ARGV[3]) { my $j = index($out, "\n"); $out = substr($out, $j + 1); }
$out = join("", grep { index($_, "\"type\":\"api-request") < 0 } split(/^/m, $out));
$out =~ s/"data":"[A-Za-z0-9+\/=]{1000,}"/"data":""/g;
print $used, "\n", $out;`;
// The messages from before the tail, for searching them: whole lines from an offset until past the tail's start, without
// tool calls and their output. Stops early once it has enough for one trip. Prints where it got to, then the lines.
const OLDER_SCRIPT = String.raw`open(F, "<:raw", $ARGV[0]) or die "$!\n"; my $at = $ARGV[1]; seek(F, $at, 0); my $out = "";
while ($at <= $ARGV[2] && length($out) < $ARGV[3] && defined(my $l = <F>)) { $at += length($l);
next if index($l, "\"type\":\"tool_result\"") >= 0 || index($l, "\"type\":\"api-request") >= 0;
next unless index($l, "\"type\":\"text\"") >= 0 || index($l, "\"type\":\"user\"") >= 0 || index($l, "\"queue-operation\"") >= 0 || index($l, "\"queued_command\"") >= 0;
$l =~ s/"data":"[A-Za-z0-9+\/=]{1000,}"/"data":""/g; $out .= $l; }
print $at, "\n", $out;`;
const OLDER_TRIP_BYTES = 1000000;
const SIZE_SCRIPT = 'print -s $ARGV[0]';
const SHOWN_STEP = 60;
// A chat left open for days would otherwise draw everything since it opened, each time anything changes.
const SHOWN_LIMIT = 240;
const MESSAGE_TEXT = "#FFFFFF";
const STAMP_GAP_MS = 10 * 60 * 1000;
const SUGGESTION_LIMIT = 60;
const SUGGESTION_ROWS = 8;
const PICKER_CONTEXT = "ClaudeChatPicker";
const CHAT_CONTEXT = "ClaudeChat";
const FIND_STEP = 50;
const FOUND_MS = 2500;
// Jumping far back shows the messages around the one found, not everything since: drawing thousands at once is slow.
const FAR_BACK = 240;
const BEFORE_FOUND = 10;
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const CODE_FENCE = /```[^\n]*\n([\s\S]*?)```/g;
const COPIED_MS = 1500;
const HELPER_POLL_MS = 1500;
const helperStatusKey = (terminal) => `claude-chat.helpers.${terminal}`;
const RAIL_HEADER_HEIGHT = 56;
// A reply starts with this line, then the message: "> ↩ <the start of the message it answers>".
const REPLY_LINE = /^> ↩ ([^\n]+)\n+/;
const REPLY_SNIPPET_CHARS = 70;
// Marker lines Claude can open a bubble with: "> ↩ <quote>" (a reply), "> ❗" (important), "> 📌 <title>" (pinned).
const MARKER_LINE = /^> (↩|❗|📌|📋|☑|🧭|✉️?|❓|→|⏳|✅|💭|✓|✔️?) ?([^\n]*)(?:\n+|$)/;
const OPTION_LINE = /^> → ([^\n]+)\n?/gm;
const parseMarkers = (text) => {
  const marks = { quote: null, isImportant: false, pin: null, isQuestion: false, options: [], isProgress: false, isDone: false, isAside: false, card: null, updates: [], status: null, draftTo: null, settles: [] };
  const lead = [];
  let body = text;
  for (let match = body.match(MARKER_LINE); match; match = body.match(MARKER_LINE)) {
    if (match[1] === "↩") marks.quote = match[2].trim();
    if (match[1] === "❗") marks.isImportant = true;
    if (match[1] === "📌") marks.pin = match[2].trim() || "Pinned";
    if (match[1] === "❓") marks.isQuestion = true;
    if (match[1] === "🧭") {
      marks.status = match[2].trim() || "Status";
      marks.pin = marks.pin ?? marks.status;
    }
    // "> ✓ <the start of an earlier question>": the agent says that question no longer needs an answer.
    if ((match[1] === "✓" || match[1].startsWith("✔")) && match[2].trim()) marks.settles = [...marks.settles, match[2].trim()];
    if (match[1].startsWith("✉")) marks.draftTo = match[2].trim() || "someone";
    if (match[1] === "☑") marks.updates = [...marks.updates, ...parseUpdates(match[2])];
    if (match[1] === "📋") {
      marks.card = match[2].trim() || "Findings";
      marks.pin = marks.pin ?? marks.card;
      marks.isQuestion = true;
    }
    if (match[1] === "→" && match[2].trim()) marks.options = [...marks.options, match[2].trim()];
    if (match[1] === "⏳") marks.isProgress = true;
    if (match[1] === "✅") marks.isDone = true;
    if (match[1] === "💭") marks.isAside = true;
    if (["❗", "❓", "⏳", "✅", "💭"].includes(match[1]) && match[2].trim()) lead.push(match[2].trim());
    body = body.slice(match[0].length);
  }
  if (marks.isDone && YOUR_CHECK.test(body)) marks.isQuestion = true;
  // Answer options may also come after the question, one "> → option" line each.
  const trailing = [...body.matchAll(OPTION_LINE)].map((m) => m[1].trim());
  const unquoted = body.replace(OPTION_LINE, "").trim();
  // Some sessions write a marker alone on its line and keep quoting the text under it ("> ⏳\n> text").
  const lines = unquoted.split("\n");
  const rest = lines.length > 0 && lines.every((l) => /^>( |$)/.test(l)) ? lines.map((l) => l.replace(/^> ?/, "")).join("\n") : unquoted;
  return { ...marks, options: [...marks.options, ...trailing], body: [...lead, rest].filter(Boolean).join("\n") };
};
// Drawing asks for the same messages' markers many times over, so each text is parsed once.
const markerCache = new Map();
const splitMarkers = (text) => {
  const cached = markerCache.get(text);
  if (cached) return cached;
  if (markerCache.size > MARKER_CACHE_LIMIT) markerCache.clear();
  const parsed = parseMarkers(text);
  markerCache.set(text, parsed);
  return parsed;
};
const splitReply = splitMarkers;
// "> ☑ 2 done", "> ☑ 3 working", "> ☑ 5 skipped: <why>": progress on the latest findings card.
const UPDATE_TEXT = /^(\d+)\s+(done|working|skipped)\b:?\s*(.*)$/i;
function parseUpdates(text) {
  const match = text.trim().match(UPDATE_TEXT);
  return match ? [{ number: Number(match[1]), status: match[2].toLowerCase(), note: match[3].trim() }] : [];
}
const pinsHiddenKey = (terminal) => `claude-chat.pins-hidden.${terminal}`;
const pinsAddedKey = (terminal) => `claude-chat.pins-added.${terminal}`;
const OPEN_SHEET_KEY = "claude-chat.open-sheet";
const PINS_SHEET_HEIGHT = 440;
const sameSnippet = (a, b) => {
  const trim = (x) => x.replace(/…$/, "").trim();
  return Boolean(a && b) && (trim(a).startsWith(trim(b)) || trim(b).startsWith(trim(a)));
};
const questionsDoneKey = (terminal) => `claude-chat.questions-done.${terminal}`;
const snippetOf = (text) => {
  const plain = splitReply(text).body.replace(PASTE_TAG, " ").replace(/[`*_#>\[\]]/g, "").replace(/\s+/g, " ").trim();
  return plain.length > REPLY_SNIPPET_CHARS ? `${plain.slice(0, REPLY_SNIPPET_CHARS).trim()}…` : plain;
};
const HEADER_HEIGHT = 48;
const SHEET_SHARE = 0.62;
const BACKGROUND_SHARE = 0.72;
const TASK_PREVIEW_LINES = 6;
const SHEET_MS = 240;
const WEEKDAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const USAGE_SHEET_HEIGHT = 470;
const SHEETS_KEY = "claude-chat.sheets";
const IMAGE_LINE = /^!\[([^\]]*)\]\(([^)\s]+)\)$/;
const DELIVERY_WAIT_MS = 20000;
const DELIVERY_FRESH_MS = 10000;
// Longer than the slowest single piece of a read can take.
const LOAD_STUCK_MS = 40000;
const REMOTE_LOAD_STUCK_MS = 120000;
const HELD_CHECK_MS = 800;
const QUEUE_POLL_MS = 2000;
const QUEUE_TRIES = 4;
const QUEUE_RETRY_MS = 3000;
const QUEUE_IDLE_POLL_MS = 20000;
const MARKS_POLL_MS = 4000;
const REMOTE_MARKS_POLL_MS = 20000;
const QUIET_REFRESH_MS = 30000;
const FINDINGS_CARD_WIDTH = 520;
const QUESTIONS_SHEET_SHARE = 0.78;
const PREVIEW_LINE_HEIGHT = 18;
const PROGRESS_BAR_WIDTH = 44;
const FOLD_SPRING = { response: 380, damping: 0.86 };
const FOLD_MOTION = { duration: 220, easing: "ease-out" };
const CATCH_UP_PROMPT = "Catch me up: post one status card (\"> 🧭 Status\") with where we are, what's next, and what's waiting on me. Keep each part short.";
const EXPLAIN_PROMPT = "Explain this more simply, in plain words.";
const PLUGIN_OPTIONS = ["Approve", "Skip"];
const TICKET_LIMIT = 12;
const PASTE_PREVIEW_LINES = 4;
const PASTE_PREVIEW_CHARS = 360;
const PASTE_THUMB = 64;
// An SVG drawn in currentColor or black vanishes on the dark theme, so artifacts get a white sheet like a viewer would.
const SVG_BACKDROP = "#FFFFFF";
const MARKER_CACHE_LIMIT = 20000;
const DRAFT_EDIT_MAX_ROWS = 14;
const STATUS_LABELS = { done: "Done", working: "Working on it", skipped: "Skipped" };
// Claude Code's own /btw panel: closing it never loses anything, so it is always safe to Esc.
const SIDE_PANEL_HINT = /x to clear history · esc to close|c to copy · f to fork/;
const USAGE_COMMAND = /^\/usage\s*$/;
const BTW_COMMAND = /^\/btw(?:\s+([\s\S]*))?$/;
const SCREEN_COMMANDS = /^\/(config|settings|resume|mcp|status|agents|permissions|hooks|plugin|doctor|login|ide|theme|model)\s*$/;
const formatTokens = (n) => {
  if (n >= 1e6) return `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M`;
  if (n >= 1000) return `${(n / 1000).toFixed(n >= 10000 ? 0 : 1)}K`;
  return String(n);
};
const quotePath = (path) => (/[\s'"]/.test(path) ? `"${path.replace(/"/g, '\\"')}"` : path);
// Apple Messages' system grays and blue, one set per appearance.
const PALETTE = {
  light: {
    canvas: "#FFFFFF", header: "#F7F7F9", hairline: "#E5E5EA", text: "#1C1C1E", meta: "#8E8E93", faint: "#C7C7CC",
    theirs: "#E9E9EB", blue: "#1F8AFF", teal: "#30B0C7", purple: "#AF52DE", green: "#34C759", blueRing: "#9CC8FF", field: "#FFFFFF", fieldBorder: "#D1D1D6",
    press: "#EFEFF4", ringTrack: "#D1D1D6", code: "#F2F2F7", avatar: "#E9E9EB", red: "#E5484D", amber: "#FF9F0A", amberWash: "#FFF4E0", important: "#FFBE3D", iconHover: "#E2E2E8",
  },
  dark: {
    canvas: "#000000", header: "#161618", hairline: "#2C2C2E", text: "#F2F2F7", meta: "#8E8E93", faint: "#48484A",
    theirs: "#262628", blue: "#0A84FF", teal: "#40C8E0", purple: "#BF5AF2", green: "#30D158", blueRing: "#0A5BB8", field: "#1C1C1E", fieldBorder: "#3A3A3C",
    press: "#1C1C1E", ringTrack: "#3A3A3C", code: "#1C1C1E", avatar: "#2C2C2E", red: "#FF6961", amber: "#FF9F0A", amberWash: "#33270F", important: "#A86400", iconHover: "#2E2E31",
  },
};

const DEFAULT_BROWSER_LOOKUP =
  'ObjC.import("AppKit"); $.NSWorkspace.sharedWorkspace.URLForApplicationToOpenURL($.NSURL.URLWithString("https://claude.ai")).path.js';

let defaultBrowser;

// A plain `open` hands a file to its default app, which for Markdown is an editor, not a browser.
function browserApp() {
  defaultBrowser ??= exec("osascript", ["-l", "JavaScript", "-e", DEFAULT_BROWSER_LOOKUP])
    .then((result) => checkedStdout(result, "osascript").trim() || null)
    .catch((error) => { console.log(`claude-chat: couldn't find the default browser: ${error}`); return null; });
  return defaultBrowser;
}

async function openInBrowser(path) {
  const app = await browserApp();
  const result = await exec("open", app ? ["-a", app, path] : [path]).catch((error) => ({ code: 1, stderr: String(error) }));
  if (result.code !== 0) console.log(`claude-chat: couldn't open ${path}: ${result.stderr}`);
}

function openArtifactExternally(artifact) {
  if (artifact.url) openUrl(artifact.url);
  else void openInBrowser(artifact.path);
}

async function svgAspect(path) {
  const text = (await readTextFile(path).catch(() => null)) ?? "";
  const box = text.match(/viewBox=["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/);
  const width = Number(box?.[1] ?? text.match(/<svg[^>]*\swidth=["']([\d.]+)/)?.[1]);
  const height = Number(box?.[2] ?? text.match(/<svg[^>]*\sheight=["']([\d.]+)/)?.[1]);
  return width > 0 && height > 0 ? height / width : 0.6;
}

function checkedStdout(result, what) {
  if (result.code !== 0) throw new Error(result.stderr.trim() || `${what} exited ${result.code}`);
  return result.stdout;
}

async function readPlain(scriptArgs) {
  const result = await exec("perl", ["-e", ...scriptArgs], { timeout: CHUNK_TIMEOUT_MS });
  return checkedStdout(result, "reading the transcript");
}

// The link to another Mac is slow, so the chunk crosses it gzipped.
async function readCompressed(machine, scriptArgs) {
  const remote = await exec("/bin/sh", ["-c", 'perl -e "$1" "$2" "$3" "$4" "$5" | gzip -c | base64', "sh", ...scriptArgs], {
    on: machine,
    timeout: REMOTE_CHUNK_TIMEOUT_MS,
  });
  const encoded = checkedStdout(remote, "reading the transcript").replace(/\s+/g, "");
  const local = await exec("/bin/sh", ["-c", 'printf %s "$1" | base64 -D | gunzip -c', "sh", encoded], { timeout: CHUNK_TIMEOUT_MS });
  return checkedStdout(local, "unpacking the transcript");
}

const fence = (text) => `~~~~text\n${text}\n~~~~`;
const clock = (at) => {
  if (!at) return "";
  const time = new Date(at);
  const hour = time.getHours() % 12 || 12;
  return `${hour}:${String(time.getMinutes()).padStart(2, "0")} ${time.getHours() < 12 ? "AM" : "PM"}`;
};
const dayAndClock = (at) => {
  if (!at) return "";
  const [day, today] = [new Date(at), new Date()];
  if (day.toDateString() === today.toDateString()) return clock(at);
  const year = day.getFullYear() === today.getFullYear() ? "" : ` ${day.getFullYear()}`;
  return `${MONTHS[day.getMonth()]} ${day.getDate()}${year}, ${clock(at)}`;
};
// A message's own words, without the marker lines' signs or the message it quotes.
const searchableText = (item) => {
  const { card, status, pin, body, options } = splitMarkers(item.text);
  return [card ?? status ?? pin, body, ...options].filter(Boolean).join("\n").replace(PASTE_TAG, " ");
};

// A gray sheet with the white terminal set into it, so it stands apart from the white chat.
// Square on top so it hangs from the header; the bar mod rounds the bottom.
export default class ClaudeChat extends View {
  init(_props, cx) {
    // A click's or a key's cx dies when its handler returns; this one lasts until the panel is reloaded, so work that
    // goes on afterwards uses it.
    this.lastingCx = cx;
    this.terminal = localAddress(props()?.terminal);
    if (props()?.host && !checking()) {
      addressOnHost(props().terminal, props().host).then((address) => {
        if (!address || address === this.terminal) return;
        this.terminal = address;
        this.path = null;
        this.isHostResolved = true;
      }).catch((error) => console.log(`claude-chat: couldn't place the session's Mac: ${error}`));
    }
    if (this.isLoading && !checking()) this.logSend("reloaded while reading the transcript", "starting over");
    // Saving or installing a mod reloads it in place: work that was under way never finishes, but the marks it left on
    // this object stay, and would block the same work for good.
    Object.assign(this, { load: null, isLoading: false, isStale: false, isAnswering: false, isAskSending: false, isQueuePolling: false, isReleasing: false, isSyncingMarks: false, sendLine: Promise.resolve(), claimed: new Set(), tailStart: 0, older: null, lastShown: null, foundId: null });
    this.pending = [];
    this.held = [];
    this.size = { width: 600, height: 800 };
    if (props()?.helper) return this.initHelper(cx);
    if (props()?.artifacts) return this.initArtifactsPart(cx);
    if (props()?.background || props()?.scriptHeader || props()?.emptyBackground) return this.initBackgroundPart(cx);
    this.transcript = emptyTranscript();
    this.path = null;
    this.expanded = new Set();
    this.firstShown = 0;
    this.isPinned = true;
    this.childCount = 0;
    this.error = null;
    this.scroll = ScrollHandle.new();
    this.draft = TextareaState.new({ placeholder: "Message" });
    this.draft.set_auto_grow(1, 8);
    this.suggestionScroll = ScrollHandle.new();
    // The message box binds ↑/↓ itself, so the picker's keys are bound where the box sits inside it, which wins.
    cx.bind_keys([
      { keystroke: "up", action: "claude-chat-picker-up", context: `${PICKER_CONTEXT} > Input` },
      { keystroke: "down", action: "claude-chat-picker-down", context: `${PICKER_CONTEXT} > Input` },
      { keystroke: "escape", action: "claude-chat-picker-close", context: `${PICKER_CONTEXT} > Input` },
      { keystroke: "cmd-f", action: "claude-chat-find", context: CHAT_CONTEXT },
      { keystroke: "cmd-f", action: "claude-chat-find", context: `${CHAT_CONTEXT} > Input` },
    ]);
    this.findInput = InputState.new({ placeholder: "Search this chat" });
    this.findScroll = ScrollHandle.new();
    this.resetFindList();
    this.findInput.on("change", (_e, cx) => { this.resetFindList(); this.findScroll.scroll_to_item(0); cx.notify(); });
    this.findInput.on("submit", (_e, cx) => {
      const found = this.findResults()[this.findIndex];
      if (found) this.jumpTo(found.item, cx);
    });
    this.savedDraft = shared(this.draftKey()) ?? shared(`claude-chat.draft.${props()?.terminal}`) ?? "";
    if (this.savedDraft) {
      this.draft.set_value(this.savedDraft);
      this.draft.set_selected_range({ start: this.savedDraft.length, end: this.savedDraft.length });
      this.hasDraft = this.savedDraft.trim().length > 0;
    }
    this.isShiftDown = false;
    this.isDraftFocused = true;
    this.draft.on("focus", (_e, cx) => { this.isDraftFocused = true; cx.notify(); });
    this.draft.on("blur", (_e, cx) => { this.isDraftFocused = false; this.isShiftDown = false; cx.notify(); });
    this.commands = [];
    this.imageSizes = new Map();
    this.draft.on("change", (_e, cx) => {
      const value = this.draft.value();
      this.saveDraft();
      const hasText = value.trim().length > 0;
      const suggestions = matchCommands(this.commands, value).slice(0, SUGGESTION_LIMIT);
      const isChanged = hasText !== this.hasDraft || suggestions.length > 0 || (this.suggestions?.length ?? 0) > 0;
      this.hasDraft = hasText;
      if (suggestions.map((x) => x.name).join() !== (this.suggestions ?? []).map((x) => x.name).join()) this.suggestionIndex = 0;
      this.suggestions = suggestions;
      if (isChanged) cx.notify();
    });
    this.pastedImages = [];
    this.draft.on("paste_other", (_e, cx) => this.pasteImage(cx));
    this.draft.on("submit", (_e, cx) => {
      if (this.isShiftDown) return this.draft.replace("\n");
      const picked = this.suggestions?.[this.suggestionIndex ?? 0];
      if (picked && this.draft.value().trim() !== `/${picked.name}`) return this.complete(picked, cx);
      return this.submit(cx);
    });
    this.keys = cx.focus_handle();
    if (checking()) return;
    if (!this.terminal) {
      this.error = "This chat isn't attached to a Claude terminal. Open it with props { terminal }.";
      return;
    }
    this.setChatFlag("on");
    this.loadComputerName(cx);
    cx.spawn(async (cx) => {
      const cwd = terminals().find((x) => x.address === this.terminal)?.cwd;
      this.commands = machineOf(this.terminal) ? await loadCommands(home(), null) : await loadCommands(home(), cwd);
      cx.notify();
    });
    this.resumeSending(cx);
    this.refresh(cx);
    cx.timer.every(REFRESH_FALLBACK_MS, (cx) => {
      if (this.isQuiet() && !this.hasPocket && Date.now() - (this.lastQuietRefresh ?? 0) < QUIET_REFRESH_MS) return;
      this.lastQuietRefresh = Date.now();
      this.refresh(cx);
      this.refreshUsage(cx);
    });
    this.refreshUsage(cx);
    this.shelf = { prs: [], slack: [], key: null, fetchedAt: 0 };
    cx.timer.every(SHELF_REFRESH_MS, (cx) => this.updateShelf(cx, true));
    cx.timer.every(500, (cx) => {
      const isOnScreen = this.isOnScreen();
      if (isOnScreen && !this.wasOnScreen) {
        this.refresh(cx);
        this.syncMarks();
      }
      this.wasOnScreen = isOnScreen;
      this.saveDraft();
      this.takeSheetRequest(cx);
      this.focusDraftWhenPaneFocused();
      if (this.voice?.state === "recording") cx.notify();
    });
    this.pollQueue(cx);
    cx.timer.every(QUEUE_POLL_MS, (cx) => this.pollQueue(cx));
    this.listenForKeys(cx);
    this.syncMarks();
    cx.timer.every(machineOf(this.terminal) ? REMOTE_MARKS_POLL_MS : MARKS_POLL_MS, () => this.syncMarks());
    cx.timer.every(HELD_CHECK_MS, (cx) => { if (!this.isQuiet()) { this.releaseHeld(cx); this.watchDialog(cx); } if (!this.isPinned && this.isAtBottom()) this.isPinned = true; this.stickToBottom(); });
    this.draft.focus();
    this.bringEarlyTyping();
  }

  isOnScreen() {
    const tab = panes().find((p) => p.terminal === this.terminal)?.tab;
    return spaces().some((s) => s.active && s.tabs.some((t) => t.id === tab && t.active));
  }

  // Every look at a session on another Mac is a command over one shared connection, and with many chats open they
  // pile up until each one times out. A chat that isn't on screen looks rarely, and catches up when it's shown.
  async pocketBase() {
    const base = await pocketUrl(machineOf(this.terminal) || null).catch((error) => this.pocketFailed(error));
    this.hasPocket = Boolean(base);
    return base ?? null;
  }

  // The pocket server is a faster road, not the only one: a failed read falls back to Herdr's link.
  pocketFailed(error) {
    console.log(`claude-chat: ${error.message ?? error}`);
    return undefined;
  }

  isQuiet() {
    return Boolean(machineOf(this.terminal)) && !this.isOnScreen();
  }

  async close() {
    if (this.voice?.recording) await stopRecording(this.voice.recording);
    await this.setChatFlag("off");
    if (this.isShellAlive()) await hc(["kill", this.shell]);
  }

  loadComputerName(cx) {
    const machine = machineOf(this.terminal);
    this.computerName = machine || "This computer";
    cx.spawn(async (cx) => {
      try {
        const result = await exec("scutil", ["--get", "ComputerName"], { on: machine || null, timeout: 5000 });
        if (result.code === 0 && result.stdout.trim()) this.computerName = tidyComputerName(result.stdout);
      } catch (error) {
        console.log(`claude-chat: no computer name for ${machine || "this computer"}: ${error}`);
      }
      cx.notify();
    });
  }

  ownPane() {
    const terminalTab = panes().find((p) => p.terminal === this.terminal)?.tab;
    return panes().find((p) => p.mod === "claude-chat" && p.tab === terminalTab) ?? null;
  }

  folder() {
    const agent = this.agent();
    const key = agent ? shared(TAB_FOLDER_KEY)?.[agent.tab] : null;
    if (!key) return null;
    const found = (shared(FOLDERS_KEY)?.[agent.space] ?? []).find((f) => f.key === key);
    return found ?? (key === "meta" ? { label: "Meta", color: META_FOLDER_COLOR } : null);
  }

  topic() {
    return this.transcript.customTitle ?? this.transcript.title ?? this.agent()?.title ?? null;
  }

  titleField(c, model) {
    if (this.isRenaming) {
      return div().w_full().max_w(420).h(22).text_size(13).font_semibold().child(Input.new(this.titleInput));
    }
    return div().id("chat-title").min_w(0).truncate().text_size(13).font_semibold().text_color(c.text)
      .cursor_pointer().tooltip("Rename this chat").hover((s) => s.text_color(c.blue))
      .on_click((_e, cx) => this.startRename(cx))
      .child(this.topic() ?? model.name);
  }

  startRename(cx) {
    this.titleInput ??= InputState.new({ placeholder: "Name this chat" });
    if (!this.isTitleInputWired) {
      this.isTitleInputWired = true;
      this.titleInput.on("submit", (_e, cx) => this.finishRename(this.titleInput.value(), cx));
      this.titleInput.on("blur", (_e, cx) => { if (this.isRenaming) this.finishRename(null, cx); });
    }
    this.titleInput.set_value(this.topic() ?? "");
    this.isRenaming = true;
    cx.notify();
    cx.timer.after(16, () => this.titleInput.focus());
  }

  // Claude Code's /rename appends the same "custom-title" entry, so the name also shows in its own resume list.
  finishRename(value, cx) {
    this.isRenaming = false;
    const name = value?.trim();
    cx.notify();
    this.draft.focus();
    if (!name || name === this.topic() || !this.path) return;
    const sessionId = this.path.split("/").pop().replace(/\.jsonl$/, "");
    const line = JSON.stringify({ type: "custom-title", customTitle: name, sessionId });
    this.transcript.customTitle = name;
    this.syncPaneName();
    exec("/bin/sh", ["-c", 'printf "%s\\n" "$1" >> "$2"', "rename", line, this.path], { on: machineOf(this.terminal) || null, timeout: 15000 })
      .then((result) => { if (result.code !== 0) throw new Error(result.stderr.trim() || `exit ${result.code}`); })
      .catch((error) => { this.error = `Couldn't rename the chat: ${error.message ?? error}`; this.lastingCx.notify(); });
  }

  syncPaneName() {
    const pane = this.ownPane();
    const topic = this.topic();
    if (!pane || !topic || pane.name === topic) return;
    run("pane.rename", { pane: pane.pane, name: topic });
  }

  flagPath() {
    return `${home()}/.config/herdr-app/data/claude-chat/${this.terminal}.chat`;
  }

  async setChatFlag(value) {
    if (!this.terminal) return;
    const machine = machineOf(this.terminal);
    if (machine) {
      const id = this.terminal.slice(machine.length + 1);
      const result = await exec("/bin/sh", ["-c", `d="$HOME/.config/herdr-app/data/claude-chat"; mkdir -p "$d" && printf %s ${value} > "$d/${id}.chat"`], { on: machine, timeout: 10000 })
        .catch((error) => ({ code: 1, stderr: String(error) }));
      if (result.code !== 0) console.log(`claude-chat: could not mark the chat ${value} on ${machine}: ${result.stderr}`);
      return;
    }
    try {
      const current = await readTextFile(this.flagPath());
      if (current !== value) await writeTextFile(this.flagPath(), value, current);
    } catch (error) {
      console.log(`claude-chat: could not mark the chat ${value}: ${error}`);
    }
  }

  transcriptPath() {
    return terminals().find((t) => t.address === this.terminal)?.labels?.[TRANSCRIPT_LABEL] ?? null;
  }

  watch(cx, path) {
    this.watcher?.cancel();
    const folder = path.slice(0, path.lastIndexOf("/"));
    this.watcher = watchFolder(folder);
    const watcher = this.watcher;
    cx.spawn(async (cx) => {
      const changed = await watcher;
      if (watcher !== this.watcher) return;
      if (changed.some((p) => p === path || p === folder)) this.refresh(cx);
      this.watch(cx, path);
    });
  }

  updateShelf(cx, isForced = false) {
    const links = collectLinks(this.transcript.items);
    const prLinks = links.prs.slice(0, SHELF_PR_LIMIT);
    const cwd = terminals().find((x) => x.address === this.terminal)?.cwd ?? null;
    const key = [cwd, ...prLinks.map((l) => l.url)].join(" ");
    this.shelf.slack = links.slack.slice(0, SHELF_SLACK_LIMIT);
    if (!isForced && key === this.shelf.key) return;
    this.shelf.key = key;
    cx.spawn(async (cx) => {
      const [branchPr, ...mentioned] = await Promise.all([
        fetchBranchPr(cwd, machineOf(this.terminal)),
        ...prLinks.map((l) => fetchPr(l.url)),
      ]);
      if (this.shelf.key !== key) return;
      const prs = [branchPr, ...mentioned].filter(Boolean);
      this.shelf.prs = prs.filter((pr, i) => prs.findIndex((p) => p.url === pr.url) === i).slice(0, SHELF_PR_LIMIT);
      cx.notify();
    });
  }

  hasShelf() {
    return (this.shelf?.prs.length ?? 0) + (this.shelf?.slack.length ?? 0) + this.tickets().length > 0;
  }

  // Tickets mentioned in the chat, newest first, titled from a PR that names them or from how they were written.
  tickets() {
    const config = this.ticketConfig();
    const items = this.transcript?.items ?? [];
    if (!config || this.ticketCache?.count === items.length) return this.ticketCache?.list ?? [];
    const texts = items.filter((i) => i.kind === ItemKind.Bubble || i.kind === ItemKind.User).map((i) => i.text ?? "");
    const prTitles = new Map((this.shelf?.prs ?? []).filter((pr) => pr.ticket).map((pr) => [pr.ticket, pr.shortTitle]));
    const list = collectTickets(texts, config).slice(0, TICKET_LIMIT)
      .map((t) => ({ ...t, title: prTitles.get(t.id) ?? t.title, url: config.url.replace("{id}", t.id) }));
    this.ticketCache = { count: items.length, list };
    return list;
  }

  linksCard(c) {
    const { prs, slack } = this.shelf ?? { prs: [], slack: [] };
    const row = (id, url) => h_flex().id(id).gap(10).items_center().px(10).py(9).rounded(12).cursor_pointer()
      .hover((s) => s.bg(c.press)).tooltip(url).on_click(() => openUrl(url));
    const prRow = (pr) => {
      const color = PR_STATE_COLORS[pr.state];
      return row(`pr-${pr.url}`, pr.url)
        .child(div().flex_none().w(30).h(30).rounded(9).bg(`${color}1F`).flex().items_center().justify_center()
          .child(svg("mods/claude-chat/icons/git-pull-request.svg").size(15).text_color(color)))
        .child(v_flex().flex_1().min_w(0)
          .child(div().truncate().text_size(13).font_medium().text_color(c.text).child(pr.shortTitle))
          .child(h_flex().gap(6).text_size(11).text_color(c.meta)
            .child(div().child(`#${pr.number}`))
            .when(Boolean(pr.ticket), (el) => el.child(div().child("·")).child(div().child(pr.ticket)))))
        .child(div().flex_none().px(8).py(1).rounded(9).bg(`${color}22`).text_size(11).font_medium().text_color(color)
          .child(PR_STATE_LABELS[pr.state]));
    };
    const slackRow = (link) => row(`slack-${link.url}`, link.url)
      .child(div().flex_none().w(30).h(30).rounded(9).bg(c.press).flex().items_center().justify_center()
        .child(svg("mods/claude-chat/icons/message-square.svg").size(15).text_color(c.meta)))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_size(13).font_medium().text_color(c.text).child(link.label ?? "Slack message"))
        .child(div().truncate().text_size(11).text_color(c.meta).child("Slack")));
    const section = (title) => div().px(10).pt(6).pb(2).text_size(10.5).font_semibold().text_color(c.meta).child(title.toUpperCase());
    const ticketRow = (ticket) => row(`ticket-${ticket.id}`, ticket.url)
      .child(div().flex_none().w(30).h(30).rounded(9).bg(`${c.purple}1F`).flex().items_center().justify_center()
        .child(svg("mods/claude-chat/icons/ticket.svg").size(15).text_color(c.purple)))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_size(13).font_medium().text_color(c.text).child(ticket.title ?? ticket.id))
        .child(div().truncate().text_size(11).text_color(c.meta).child(ticket.title ? ticket.id : "Linear")));
    const tickets = this.tickets();
    return v_flex().gap(2)
      .when(prs.length > 0, (el) => el.child(section("Pull requests")).children(prs.map(prRow)))
      .when(tickets.length > 0, (el) => el.child(section("Tickets")).children(tickets.map(ticketRow)))
      .when(slack.length > 0, (el) => el.child(section("Slack")).children(slack.map(slackRow)));
  }

  // Focusing the chat's pane (opening it, switching to its tab) puts the cursor in the message box, ready to type.
  focusDraftWhenPaneFocused() {
    const all = panes();
    const tab = all.find((p) => p.terminal === this.terminal)?.tab;
    const isFocused = all.some((p) => p.tab === tab && p.mod === "claude-chat" && p.focused);
    if (isFocused && !this.wasPaneFocused) this.draft.focus();
    this.wasPaneFocused = isFocused;
  }

  takeSheetRequest(cx) {
    const requests = shared(OPEN_SHEET_KEY) ?? {};
    if (!(this.terminal in requests)) return;
    const name = requests[this.terminal];
    const { [this.terminal]: _taken, ...rest } = requests;
    setShared(OPEN_SHEET_KEY, rest);
    if (name === "usage") this.setUsageOpen(true, cx);
    else if (name === "helpers") this.openBackgroundWindow(null);
    else if (name?.startsWith("background:")) this.openBackgroundWindow(name.slice("background:".length));
    else if (name === "find") this.openFind(cx);
    else this.setDropOpen(name || null, cx);
  }

  // Herdr takes the keys in its keys.json before the panel sees them, and hands them over as commands.
  listenForKeys(cx) {
    if (!herdr.nextCommand) return;
    cx.spawn(async (cx) => {
      for (;;) {
        const command = await herdr.nextCommand();
        if (command === "find" && this.ownPane()?.focused) this.openFind(cx);
      }
    });
  }

  resetFindList() {
    this.findIndex = 0;
    this.findShown = FIND_STEP;
  }

  openFind(cx) {
    if (this.drop !== "find") this.setDropOpen("find", cx);
    this.loadOlder(cx);
    cx.timer.after(16, () => this.findInput.focus());
  }

  closeFind(cx) {
    this.setDropOpen(null, cx);
    this.draft.focus();
  }

  findResults() {
    const items = this.transcript.items;
    const query = this.findInput.value();
    if (this.found?.items !== items || this.found.count !== items.length || this.found.query !== query) {
      const messages = items.filter((i) => i.kind === ItemKind.User || i.kind === ItemKind.Bubble);
      this.found = { items, count: items.length, query, results: searchItems(messages, query, searchableText) };
    }
    return this.found.results;
  }

  moveFind(step, cx) {
    const count = Math.min(this.findShown, this.findResults().length);
    if (count === 0) return;
    this.findIndex = Math.max(0, Math.min(count - 1, this.findIndex + step));
    this.findScroll.scroll_to_item(this.findIndex);
    cx.notify();
  }

  jumpTo(item, cx) {
    // An answer of yours shows under the question it answers, not as a message of its own.
    const { answering, answerOf } = this.answerIndex();
    const shownId = answering.has(item.id) ? [...answerOf].find(([, answer]) => answer.id === item.id)?.[0] : item.id;
    const { items } = this.transcript;
    const index = items.findIndex((i) => i.id === shownId);
    if (index < 0) return;
    if (index < this.firstShown || (this.lastShown !== null && index >= this.lastShown)) {
      this.firstShown = Math.max(0, index - BEFORE_FOUND);
      this.lastShown = items.length - index > FAR_BACK ? index + SHOWN_STEP : null;
    }
    this.isPinned = false;
    this.foundId = shownId;
    this.scroll.scroll_to_item((this.firstShown > 0 ? 1 : 0) + index - this.firstShown);
    this.closeFind(cx);
    cx.timer.after(FOUND_MS, (cx) => { if (this.foundId === shownId) { this.foundId = null; cx.notify(); } });
  }

  // A long chat on another Mac opens with only its tail; searching fetches the messages from before it.
  loadOlder(cx) {
    if (!this.tailStart || this.transcript.items.length === 0 || this.older === "loading" || this.older === "done") return;
    const { transcript, path, tailStart } = this;
    this.older = "loading";
    cx.spawn(async (cx) => {
      const isCurrent = () => this.transcript === transcript && this.path === path;
      try {
        const older = emptyTranscript();
        for (let at = 0; at <= tailStart;) {
          const output = await readCompressed(machineOf(this.terminal), [OLDER_SCRIPT, path, String(at), String(tailStart), String(OLDER_TRIP_BYTES)]);
          if (!isCurrent()) return;
          const newline = output.indexOf("\n");
          const next = Number(output.slice(0, newline));
          if (!(next > at)) break;
          at = next;
          addLines(older, output.slice(newline + 1).split("\n").slice(0, -1));
        }
        const messages = older.items.filter((i) => i.kind !== ItemKind.Steps);
        transcript.items = [...messages, ...transcript.items];
        this.firstShown += messages.length;
        if (this.lastShown !== null) this.lastShown += messages.length;
        this.older = "done";
        this.measureImages(cx);
      } catch (error) {
        if (!isCurrent()) return;
        this.older = "failed";
        console.log(`claude-chat: couldn't read the older messages: ${error}`);
      }
      cx.notify();
    });
  }

  findField(c) {
    return h_flex().id("find-field").gap(8).px(12).h(36).items_center().rounded(18)
      .bg(c.field).border_1().border_color(c.blueRing)
      .on_key_down((e, cx) => {
        if (e.key === "up") this.moveFind(-1, cx);
        else if (e.key === "down") this.moveFind(1, cx);
        else if (e.key === "escape") this.closeFind(cx);
        else return;
        cx.stop_propagation();
      })
      .child(svg("mods/claude-chat/icons/search.svg").size(14).text_color(c.meta))
      .child(div().flex_1().min_w(0).text_size(14).text_color(c.text).child(Input.new(this.findInput)));
  }

  findNote() {
    if (!this.findInput.value().trim()) return "";
    const count = this.findResults().length;
    return count === 1 ? "1 message" : `${count} messages`;
  }

  // Each match is its own child of the list, so the list can scroll to one.
  findList(c) {
    const query = this.findInput.value();
    const results = this.findResults();
    const line = (text) => div().px(12).py(8).text_size(12).text_color(c.meta).child(text);
    const row = ({ item, text }, index) => {
      const isMine = item.kind === ItemKind.User;
      const model = modelOf(item.model);
      const pieces = snippetPieces(text, query);
      return v_flex().id(`find-${item.id}`).w_full().px(12).py(8).gap(2).rounded(12).cursor_pointer()
        .bg(index === this.findIndex ? c.press : c.canvas).hover((s) => s.bg(c.press))
        .on_click((_e, cx) => { this.findIndex = index; this.jumpTo(item, cx); })
        .child(h_flex().gap(6).text_size(11)
          .child(div().flex_1().font_medium().text_color(isMine ? c.blue : model.color).child(isMine ? "You" : model.name))
          .child(div().flex_none().text_color(c.meta).child(dayAndClock(item.at))))
        .child(h_flex().w_full().min_w(0).overflow_hidden().text_size(13).text_color(c.text)
          .children(pieces.map((piece, i) => div().whitespace_nowrap()
            .when(i < pieces.length - 1, (el) => el.flex_none())
            .when(i === pieces.length - 1, (el) => el.min_w(0).truncate())
            .when(piece.isMatch, (el) => el.font_semibold().rounded(3).bg(`${c.amber}55`))
            .child(piece.text))));
    };
    const more = results.length - this.findShown;
    return [
      ...results.slice(0, this.findShown).map(row),
      more > 0 && h_flex().justify_center().py(6).text_size(12)
        .child(this.link(c, "find-more", `Show more (${more})`, (cx) => { this.findShown += FIND_STEP; cx.notify(); })),
      results.length === 0 && this.older !== "loading" && line(query.trim()
        ? "No messages have all of those words." : "Finds your messages and Claude's replies, not tool steps."),
      this.older === "loading" && line("Getting the older messages from that Mac…"),
      this.older === "failed" && h_flex().items_center().child(line("Couldn't get the older messages from that Mac."))
        .child(this.link(c, "find-retry", "Try again", (cx) => { this.loadOlder(cx); cx.notify(); })),
    ].filter(Boolean);
  }

  setDropOpen(name, cx) {
    if (name && this.isUsageOpen) this.setUsageOpen(false, cx);
    if (name) {
      this.drop = name;
      this.dropShown = name;
      cx.timer.after(16, (cx) => { if (this.drop === name) { this.isDropDown = true; cx.notify(); } });
    } else {
      this.drop = null;
      this.isDropDown = false;
      cx.timer.after(SHEET_MS, (cx) => { if (!this.drop) { this.dropShown = null; cx.notify(); } });
    }
    cx.notify();
  }

  toggleDrop(name, cx) {
    this.setDropOpen(this.drop === name ? null : name, cx);
  }

  dropSheet(c) {
    const name = this.dropShown;
    const spec = {
      links: { title: "Pull requests and links", height: 380, body: () => this.linksCard(c), note: "" },
      progress: { title: this.activeCard()?.title ?? "Progress", height: Math.max(460, Math.round((this.size?.height ?? 0) * QUESTIONS_SHEET_SHARE)),
        body: () => this.progressSheet(c), note: this.activeCard() ? `${this.activeCard().done} of ${this.activeCard().total} done` : "" },
      questions: { title: "Waiting on you", height: Math.max(460, Math.round((this.size?.height ?? 0) * QUESTIONS_SHEET_SHARE)), body: () => this.questionsList(c), note: `${this.waitingCount()}` },
      find: { title: "Search this chat", height: Math.max(460, Math.round((this.size?.height ?? 0) * QUESTIONS_SHEET_SHARE)), body: () => this.findList(c), note: this.findNote(),
        top: () => this.findField(c), scroll: this.findScroll },
      pins: { title: "Pinned", height: PINS_SHEET_HEIGHT, body: () => this.pinsList(c), note: `${this.pins().length}` },
    }[name];
    if (!spec) return div();
    const isDown = Boolean(this.isDropDown) && this.drop === name;
    // The backdrop sits under the card and hears the same click, which would close the sheet from inside it.
    const card = v_flex().id("drop-card").on_click((_e, cx) => cx.stop_propagation()).w_full().px(12).pt(12).pb(10).gap(8).rounded_bl(22).rounded_br(22).bg(c.canvas).border_b(1).border_color(c.hairline)
      .child(h_flex().px(6).items_center()
        .child(div().flex_1().text_size(15).font_semibold().text_color(c.text).child(spec.title))
        .child(div().text_size(11.5).text_color(c.meta).child(spec.note)))
      .when(Boolean(spec.top), (el) => el.child(spec.top()))
      .child(v_flex().id(`${name}-list`).max_h(spec.height - (spec.top ? 104 : 60)).overflow_y_scrollbar()
        .when(Boolean(spec.scroll), (el) => el.track_scroll(spec.scroll)).children([spec.body()].flat()));
    const backdrop = div().id("drop-backdrop").absolute().left(0).right(0).top(HEADER_HEIGHT).bottom(0)
      .bg("#00000033").opacity(isDown ? 1 : 0).transition("opacity", SHEET_MS)
      .on_click((_e, cx) => this.setDropOpen(null, cx));
    const sheet = div().absolute().left(0).right(0).top(HEADER_HEIGHT).overflow_hidden()
      .h(isDown ? spec.height : 0).transition("height", { duration: SHEET_MS, easing: "ease-out" })
      .child(card);
    return div().absolute().left(0).right(0).top(0).bottom(0).child(backdrop).child(sheet);
  }

  // Complete lines not yet parsed. A remote session's transcript is on its machine.
  // Parses into `transcript` and returns how many lines it read.
  async readNewLines(path, transcript, load = null) {
    // A long session's transcript passes fs.readFile's 64 MB limit and hc exec's 8 MB output cap, so it comes over in
    // pieces by byte offset, only what's new; each piece ends at a whole line, and is parsed before the next is read so
    // the whole file is never held at once.
    const machine = machineOf(this.terminal) || null;
    let count = 0;
    for (;;) {
      const isSkippingPartial = Boolean(this.isSkippingPartialLine);
      this.isSkippingPartialLine = false;
      const { bytes, text } = await this.readChunk(machine, path, isSkippingPartial);
      if (load && this.load !== load) return count;
      if (load) load.aliveAt = Date.now();
      if (bytes === 0) return count;
      this.bytesRead += bytes;
      const lines = text.split("\n").slice(0, -1);
      addLines(transcript, lines);
      count += lines.length;
    }
  }

  async startAtTail(path) {
    const base = await this.pocketBase();
    if (base) {
      const size = await pocketHistorySize(base, this.bareTerminal()).catch((error) => this.pocketFailed(error));
      if (size !== undefined) return this.skipToTail(size);
    }
    const result = await exec("perl", ["-e", SIZE_SCRIPT, path], { on: machineOf(this.terminal), timeout: REMOTE_CHUNK_TIMEOUT_MS });
    const size = Number(result.stdout);
    if (result.code === 0) this.skipToTail(size);
  }

  skipToTail(size) {
    if (!(size > REMOTE_TAIL_BYTES)) return;
    this.bytesRead = size - REMOTE_TAIL_BYTES;
    this.tailStart = this.bytesRead;
    this.isSkippingPartialLine = true;
  }

  async readChunk(machine, path, isSkippingPartial) {
    const size = machine ? REMOTE_CHUNK_BYTES : CHUNK_BYTES;
    const scriptArgs = [CHUNK_SCRIPT, path, String(this.bytesRead), String(size), isSkippingPartial ? "skip" : ""];
    const base = machine ? await this.pocketBase() : null;
    const fromPocket = base ? await pocketHistory(base, this.bareTerminal(), { from: this.bytesRead, length: size, isSkippingPartial }).catch((error) => this.pocketFailed(error)) : undefined;
    const output = fromPocket ?? (machine ? await readCompressed(machine, scriptArgs) : await readPlain(scriptArgs));
    const newline = output.indexOf("\n");
    return { bytes: Number(output.slice(0, newline)), text: output.slice(newline + 1) };
  }

  refresh(cx) {
    const resolved = this.isHostResolved ? this.terminal : localAddress(this.terminal);
    if (resolved !== this.terminal) {
      this.terminal = resolved;
      this.path = null;
      this.setChatFlag("on");
    }
    if (this.isLoading && Date.now() - this.load.aliveAt < (machineOf(this.terminal) ? REMOTE_LOAD_STUCK_MS : LOAD_STUCK_MS)) {
      this.isStale = true;
      return;
    }
    // A read that never came back: start over, since how far it got is unknown.
    if (this.isLoading) this.path = null;
    const path = this.transcriptPath();
    if (!path) {
      this.error = "Waiting for this Claude session to start. Send it a message to begin.";
      this.readError = this.error;
      cx.notify();
      return;
    }
    if (path !== this.path) {
      this.path = path;
      this.transcript = emptyTranscript();
      this.bytesRead = 0;
      Object.assign(this, { tailStart: 0, older: null, lastShown: null });
      if (!machineOf(this.terminal)) this.watch(cx, path);
    }
    this.isLoading = true;
    const load = { aliveAt: Date.now(), startedAt: Date.now() };
    this.load = load;
    cx.spawn(async (cx) => {
      let isFirstLoad = false;
      try {
        // A first load builds the transcript out of sight: drawing it half-read would draw every message so far.
        isFirstLoad = this.transcript.items.length === 0;
        const target = isFirstLoad ? emptyTranscript() : this.transcript;
        if (isFirstLoad && machineOf(this.terminal)) await this.startAtTail(path);
        await this.readNewLines(path, target, load);
        if (this.load !== load || this.path !== path) return;
        this.readAt = load.startedAt;
        this.transcript = target;
        if (isFirstLoad) this.firstShown = Math.max(0, this.transcript.items.length - SHOWN_STEP);
        if (isFirstLoad && this.drop === "find") this.loadOlder(cx);
        this.dropFarBack();
        this.settlePending();
        this.measureImages(cx);
        this.syncPaneName();
        this.updateShelf(cx);
        this.publishHelpers();
        this.clearReadError();
        this.updateArtifacts(cx);
        this.stickToBottom();
      } catch (error) {
        if (this.load !== load) return;
        // What a first load had read so far is dropped, so the next one reads from the start.
        if (isFirstLoad) Object.assign(this, { bytesRead: 0, isSkippingPartialLine: false });
        // A new session writes its transcript only once it gets its first message.
        if (/No such file/.test(String(error))) this.readAt = load.startedAt;
        if (/No such file/.test(String(error))) this.clearReadError();
        else this.error = this.readError = `Couldn't read the transcript: ${error}`;
      } finally {
        if (this.load === load) this.isLoading = false;
        cx.notify();
      }
      if (this.isStale && !this.isLoading) {
        this.isStale = false;
        this.refresh(cx);
      }
    });
  }

  // Other errors, like a message that couldn't be sent, stay until you send again.
  clearReadError() {
    if (this.error === this.readError) this.error = null;
    this.readError = null;
  }

  // Only while you're at the bottom: messages you scrolled up to read, or asked for, stay.
  dropFarBack() {
    const count = this.transcript.items.length;
    if (this.isPinned && this.lastShown === null && count - this.firstShown > SHOWN_LIMIT) this.firstShown = count - SHOWN_STEP;
  }

  // Each message in the transcript answers for one that was sent. Ones that were there before the send don't count, so
  // saying "yes" twice still notices when the second one goes missing.
  settlePending() {
    if (this.pending.length === 0) return;
    const recent = this.transcript.items.filter((i) => i.kind === ItemKind.User).slice(-RECENT_MESSAGES);
    this.pending = this.pending.filter((p) => {
      const isIt = (i) => !p.known.includes(i.id) && !this.claimed.has(i.id) && isSameMessage(i.text, p.text);
      const found = recent.find(isIt);
      if (found?.text.trim() === p.text) this.claimed.add(found.id);
      const queued = found || p.isQueued ? null : this.transcript.enqueued.find(isIt);
      if (queued) {
        this.claimed.add(queued.id);
        p.isQueued = true;
      }
      return !found;
    });
    this.savePending();
  }

  savePending() {
    const saved = this.pending.map(({ id, text, at, isMidTurn, isFailed, known, startedAt }) => ({ id, text, at, isMidTurn, isFailed, known, startedAt }));
    if (saved.length > 0 || shared(sendingKey(this.terminal))) setShared(sendingKey(this.terminal), saved.length > 0 ? saved : null);
  }

  // Messages that were on their way when the panel was reloaded or Herdr closed. The old send may still land, so one
  // is sent again only once that must be over and the transcript doesn't have it.
  resumeSending(cx) {
    this.pending = shared(sendingKey(this.terminal)) ?? [];
    for (const message of this.pending.filter((p) => !p.isFailed)) {
      if (Date.now() - Date.parse(message.at) > RESEND_AGE_LIMIT_MS) {
        this.giveUpSending(message, cx);
        continue;
      }
      const wait = message.startedAt ? Math.max(0, message.startedAt + SEND_LIMIT_MS - Date.now()) : 0;
      this.sendAgainAfter(wait, message, cx, 1);
    }
  }

  // The conversation's last child is an empty marker, so revealing it shows the true bottom: the typing dots,
  // a question card and the reply's footer included.
  scrollToEnd() {
    this.showLatest();
    this.isPinned = true;
    this.stickToBottom();
  }

  showLatest() {
    if ((this.lastShown ?? null) === null) return;
    this.lastShown = null;
    this.firstShown = Math.max(0, this.transcript.items.length - SHOWN_STEP);
  }

  stickToBottom() {
    if (this.isPinned && (this.lastShown ?? null) === null && this.childCount > 0) this.scroll.scroll_to_item(this.childCount - 1);
  }

  // Pinned while the reader is at the bottom; scrolling up to read unpins it until they scroll back down.
  notePosition(cx) {
    cx.timer.after(60, () => { this.isPinned = this.isAtBottom(); });
  }

  visibleItems() {
    const pending = this.pending.map((p) => ({ kind: ItemKind.User, id: p.id, text: p.text, at: p.at, isPending: true, isFailed: p.isFailed, isRetrying: p.isRetrying, isMidTurn: p.isMidTurn }));
    const held = this.held.map((h) => ({ kind: ItemKind.User, id: h.id, text: h.text, at: h.at, isHeld: true }));
    return [...this.transcript.items, ...pending, ...held].slice(this.firstShown ?? 0, this.lastShown ?? undefined);
  }

  isAtBottom() {
    const offset = this.scroll.offset();
    const viewport = this.scroll.viewport_size();
    const content = this.scroll.content_size();
    return content.height === 0 || offset.y + viewport.height >= content.height - 40;
  }

  moveSuggestion(step, cx) {
    const count = this.suggestions?.length ?? 0;
    if (count === 0) return;
    this.suggestionIndex = ((this.suggestionIndex ?? 0) + step + count) % count;
    cx.notify();
  }

  runCommand(text, cx) {
    this.setUsageOpen(false, cx);
    if (this.agent()?.status === "working") {
      this.hold(text);
      return;
    }
    this.sendText(text, cx);
  }

  complete(command, cx) {
    this.suggestionIndex = 0;
    this.draft.set_value(`/${command.name} `);
    this.suggestions = [];
    this.draft.focus();
    cx.notify();
  }

  // Saved at once, or a reload right after would bring back a message that was already sent.
  clearDraft() {
    this.draft.set_value("");
    this.hasDraft = false;
    this.saveDraft();
  }

  // Text that didn't go out returns to the box, above anything typed there since.
  putBack(text) {
    const current = this.draft.value();
    this.draft.set_value(current.trim() ? `${text}\n${current}` : text);
    this.hasDraft = true;
    this.saveDraft();
  }

  // What you type before a new session's chat is up lands in the terminal under it. Once the chat has the keyboard, and
  // Claude Code has drawn its box, that text moves in front of whatever you've typed here since.
  async bringEarlyTyping(startedAt = Date.now(), emptyLooks = 0) {
    if (Date.now() - startedAt > EARLY_TYPING_LIMIT_MS || emptyLooks >= EARLY_TYPING_EMPTY_LOOKS || this.openSheetId(this.terminal)) return;
    let isEmpty = false;
    const openedAt = shared(AUTO_OPENED_KEY)?.[this.terminal] ?? 0;
    if (Date.now() - openedAt < EARLY_TYPING_LIMIT_MS && this.isOnScreen()) {
      this.focusDraftWhenPaneFocused();
      try {
        const box = this.wasPaneFocused && this.agent()?.status !== "blocked" ? readBox(await this.readScreen()) : null;
        isEmpty = Boolean(box) && (!box.text || isHint(box.text));
        // In line with the sends, so neither types into the other's text.
        if (box && !isEmpty) await (this.sendLine = this.sendLine.then(() => this.takeEarlyTyping()).catch((error) => console.log(`claude-chat: couldn't bring over early typing: ${error}`)));
      } catch (error) {
        console.log(`claude-chat: couldn't look for early typing: ${error}`);
      }
    }
    this.lastingCx.timer.after(EARLY_TYPING_LOOK_MS, () => this.bringEarlyTyping(startedAt, isEmpty ? emptyLooks + 1 : 0));
  }

  async takeEarlyTyping() {
    const before = readBox(await this.readScreen());
    if (!before?.text || isHint(before.text) || isPastedChip(before.text)) return;
    // The screen doesn't show a space at the end, so "how " would join the rest as "howdo". A letter after it does.
    await hc(["keys", this.terminal, "x"]);
    const marked = (await this.readChangedBox(before.text)) ?? before;
    const taken = await this.emptyBox(marked);
    const text = marked.text !== before.text && taken.endsWith("x") ? taken.slice(0, -1) : taken;
    if (!text) return;
    const value = `${text}${this.draft.value()}`;
    this.draft.set_value(value);
    this.draft.set_selected_range({ start: value.length, end: value.length });
    this.hasDraft = value.trim().length > 0;
    this.saveDraft();
    this.logSend("brought over what was typed before the chat opened", text);
    this.lastingCx.notify();
  }

  draftKey() {
    return `claude-chat.draft.${this.terminal}`;
  }

  // Herdr reloads a mod's code in place, which would otherwise drop a half-typed message.
  saveDraft() {
    const value = this.draft.value();
    if (value === this.savedDraft) return;
    this.savedDraft = value;
    setShared(this.draftKey(), value);
  }

  toggleVoice(cx) {
    if (this.voice?.state === "recording") return this.finishVoice(cx);
    if (this.voice?.state === "transcribing") return;
    this.voice = { state: "starting" };
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const recording = await startRecording();
        this.voice = { state: "recording", recording, startedAt: Date.now() };
      } catch (error) {
        this.voice = { state: "failed", message: String(error.message ?? error) };
      }
      cx.notify();
    });
  }

  finishVoice(cx) {
    const { recording } = this.voice;
    this.voice = { state: "transcribing", recording };
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await stopRecording(recording);
        const text = await transcribe(recording);
        if (text) {
          this.insertDictation(await adjusted(text));
          this.voice = null;
        } else {
          const detail = await recordingError(recording);
          this.voice = { state: "failed", message: detail ? `Recording failed: ${detail}` : "Didn't catch anything. Try again." };
        }
      } catch (error) {
        this.voice = { state: "failed", message: String(error.message ?? error) };
      }
      cx.notify();
    });
  }

  cancelVoice(cx) {
    const recording = this.voice?.recording;
    this.voice = null;
    if (recording) cx.spawn(async () => { await stopRecording(recording); });
    cx.notify();
  }

  insertDictation(text) {
    const current = this.draft.value();
    const joiner = current && !/\s$/.test(current) ? " " : "";
    this.draft.set_value(`${current}${joiner}${text}`);
    this.hasDraft = true;
    this.draft.focus();
  }

  voiceStrip(c) {
    const voice = this.voice;
    if (!voice || voice.state === "starting") return null;
    if (voice.state === "failed") {
      return h_flex().id("voice-failed").gap(8).px(12).py(6).rounded(14).bg(c.amberWash).text_size(12.5).text_color(c.text)
        .child(div().flex_1().child(voice.message))
        .child(this.link(c, "voice-dismiss", "OK", (cx) => { this.voice = null; cx.notify(); }));
    }
    const isRecording = voice.state === "recording";
    const seconds = isRecording ? Math.floor((Date.now() - voice.startedAt) / 1000) : 0;
    const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
    return h_flex().id("voice").gap(8).px(12).py(6).rounded(14).bg(c.field).border_1().border_color(c.hairline)
      .items_center().text_size(12.5).text_color(c.meta)
      .child(div().w(8).h(8).rounded(4).bg(isRecording ? c.red : c.blue)
        .loop("opacity", { from: 0.3, to: 1, period: isRecording ? 900 : 600 }))
      .child(div().flex_1().child(isRecording ? `Listening  ${clock}` : "Transcribing…"))
      .when(isRecording, (el) => el
        .child(this.link(c, "voice-cancel", "Cancel", (cx) => this.cancelVoice(cx)))
        .child(this.link(c, "voice-done", "Done", (cx) => this.finishVoice(cx))));
  }

  // A paste with no text is usually a screenshot: save it as a file, and for a session on another Mac send it there too.
  pasteImage(cx) {
    const local = `${home()}/.config/herdr-app/data/claude-chat/pastes/paste-${Date.now()}.png`;
    const script = [`set f to open for access POSIX file "${local}" with write permission`, "write (the clipboard as «class PNGf») to f", "close access f"];
    cx.spawn(async (cx) => {
      try {
        await exec("/bin/sh", ["-c", 'mkdir -p "$(dirname "$1")"', "mkdir", local]);
        const saved = await exec("osascript", script.flatMap((line) => ["-e", line]));
        if (saved.code !== 0) throw new Error("the clipboard has no picture");
        const sent = machineOf(this.terminal) ? await this.putOnMachine(local) : local;
        const shown = await this.localImagePath(local);
        this.pastedImages = [...this.pastedImages, { sent, shown }];
        this.attach([sent], cx);
      } catch (error) {
        this.error = `Couldn't paste the image: ${error.message ?? error}`;
        cx.notify();
      }
    });
  }

  async putOnMachine(path) {
    const result = await hc(["put", this.terminal, path]);
    if (result.code !== 0) throw new Error((result.stderr || result.stdout).trim() || "hc put failed");
    return result.stdout.trim().split("\n").pop();
  }

  removePastedImage(image, cx) {
    const value = this.draft.value();
    const quoted = quotePath(image.sent);
    this.draft.set_value(value.replace(`${quoted} `, "").replace(quoted, "").replace(/ {2,}/g, " "));
    this.pastedImages = this.pastedImages.filter((p) => p !== image);
    cx.notify();
  }

  pastedStrip(c) {
    const value = this.draft.value();
    const shown = this.pastedImages.filter((p) => value.includes(p.sent));
    if (shown.length === 0) return null;
    return h_flex().gap(8).px(4).children(shown.map((img, index) => div().relative().size(PASTE_THUMB).rounded(10).overflow_hidden()
      .border_1().border_color(c.hairline)
      .child(image(img.shown).size(PASTE_THUMB))
      .child(div().id(`paste-x-${index}`).absolute().top(3).right(3).size(18).rounded(9).bg("#000000AA").flex().items_center().justify_center()
        .cursor_pointer().tooltip("Remove").on_click((_e, cx) => this.removePastedImage(img, cx))
        .child(svg("mods/claude-chat/icons/x.svg").size(11).text_color(MESSAGE_TEXT)))));
  }

  attach(paths, cx) {
    if (!paths?.length) return;
    const current = this.draft.value();
    const joiner = current && !/\s$/.test(current) ? " " : "";
    this.draft.set_value(`${current}${joiner}${paths.map(quotePath).join(" ")} `);
    this.hasDraft = true;
    this.draft.focus();
    cx.notify();
  }

  refreshUsage(cx) {
    cx.spawn(async (cx) => {
      try {
        this.usage = await readUsage(home(), this.terminal);
      } catch (error) {
        console.log(`claude-chat: couldn't read usage: ${error}`);
      }
      cx.notify();
    });
  }

  rings(c, size) {
    if (!this.usage?.week || !this.usage?.fiveHour) return div().w(size).h(size);
    return usageRings({
      size,
      week: this.usage.week.percent,
      fiveHour: this.usage.fiveHour.percent,
      weekColor: levelColor(this.usage.week.percent, c, c.blue),
      fiveHourColor: levelColor(this.usage.fiveHour.percent, c, c.teal),
      track: c.ringTrack,
    });
  }


  retry(id, cx) {
    const message = this.pending.find((p) => p.id === id);
    if (!message) return;
    this.pending = this.pending.filter((p) => p !== message);
    this.sendText(message.text, cx);
  }

  // Without --lines: asking for history too takes hc 2.5 seconds after every change on the screen.
  async readScreen() {
    return (await hc(["read", this.terminal])).stdout ?? "";
  }

  // The box once a key just pressed shows in it, or as it still is when nothing changes.
  async readChangedBox(before) {
    const until = Date.now() + KEY_SHOWS_LIMIT_MS;
    for (;;) {
      const box = readBox(await this.readScreen());
      if ((box && box.text !== before) || Date.now() >= until) return box;
      await exec("sleep", ["0.05"]);
    }
  }

  // The message box in the terminal, or null when something else is open there that a message must not go into.
  async openBox(isMidTurn) {
    const screen = await this.readScreen();
    const box = readBox(screen);
    if (box || isMidTurn) return box;
    if (this.agent()?.status === "blocked" && !SIDE_PANEL_HINT.test(screen)) return null;
    await hc(["keys", this.terminal, "esc"]);
    await exec("sleep", ["0.4"]);
    return readBox(await this.readScreen());
  }

  // Empties the box and returns what a person had left in it. Claude's own gray hint looks the same on screen but
  // doesn't go away when cleared.
  async emptyBox(box) {
    if (!box.text || isHint(box.text)) return "";
    await hc(["keys", this.terminal, ...Array(box.rows * 2 + 2).fill("ctrl+u")]);
    const after = await this.readChangedBox(box.text);
    return after?.text === box.text ? "" : box.text;
  }

  // Same shape claude-chat-bar reopens when its handle resizes the sheet (sheetLayout is kept in step there).
  showTerminal({ terminal, title, isOwned, content, key }) {
    const zoom = Number(settings().zoom) || 1;
    const bounds = this.headerBounds;
    const width = bounds ? bounds.width / zoom : this.size.width;
    const height = Math.round(this.size.height * SHEET_SHARE);
    const at = bounds ? { x: bounds.x / zoom, y: (bounds.y + bounds.height) / zoom } : undefined;
    const sheet = { terminal, content, title, isOwned, key: key ?? `sheet-${terminal}`, at, width, height };
    openOverlay({ kind: "window", key: sheet.key, at, width, height, frame: "none", layout: sheetLayout({ ...sheet, surface: this.palette().code }) });
  }

  openSheetId(terminal) {
    return (shared(SHEETS_KEY) ?? {})[`sheet-${terminal}`] ?? null;
  }

  // Rolls a sheet up if it's down; it never ends the terminal, so the next open shows the same session.
  toggleSheet(terminal, open) {
    const id = this.openSheetId(terminal);
    if (id) closeOverlay(id);
    else open();
  }

  isShellAlive() {
    return Boolean(this.shell) && terminals().some((x) => x.address === this.shell && x.state === "live");
  }

  toggleShell(cx) {
    if (this.isShellAlive()) {
      this.toggleSheet(this.shell, () => this.showTerminal({ terminal: this.shell, title: this.shellTitle, isOwned: true }));
      return;
    }
    this.openShell(cx);
  }

  openShell(cx) {
    const folder = terminals().find((x) => x.address === this.terminal)?.cwd;
    const machine = machineOf(this.terminal);
    cx.spawn(async (cx) => {
      const args = ["run", "--json", "--bg", "--no-parent", ...(machine ? ["--on", machine] : []), ...(folder ? ["--cwd", folder] : [])];
      const result = await hc(args);
      const address = result.code === 0 ? JSON.parse(result.stdout).address : null;
      if (!address) {
        this.error = `Couldn't start a shell: ${(result.stderr || result.stdout).trim()}`;
        cx.notify();
        return;
      }
      this.shell = address;
      this.shellTitle = `Shell · ${folder?.replace(home(), "~") ?? ""}`;
      this.showTerminal({ terminal: address, title: this.shellTitle, isOwned: true });
    });
  }

  openClaudeTerminal() {
    if (this.openSheetId(this.terminal)) return;
    this.showTerminal({ terminal: this.terminal, title: `Under the hood · ${this.currentModel().name}'s terminal`, isOwned: false });
  }

  toggleClaudeTerminal() {
    this.toggleSheet(this.terminal, () => this.openClaudeTerminal());
  }

  pick(cx) {
    cx.spawn(async (cx) => {
      try {
        this.attach(await pickFiles({ prompt: "Attach files", multiple: true }), cx);
      } catch (error) {
        this.error = `Couldn't open the file picker: ${error}`;
        cx.notify();
      }
    });
  }

  submit(cx) {
    if (this.replyTo && this.draft.value().trim()) {
      this.draft.set_value(`> ↩ ${this.replyTo.snippet}\n${this.draft.value().trim()}`);
      this.replyTo = null;
    }
    const text = this.draft.value().trim();
    if (!text || !this.terminal) return;
    const ask = this.currentAsk();
    const permission = this.currentPermission();
    const restore = () => this.putBack(text);
    if (ask?.input.questions.length === 1 || permission) {
      this.clearDraft();
      if (permission) this.answerPrompt(permission, denyOutput(text), cx, restore);
      else this.sendAsk(ask, [{ picked: [], other: text }], cx, restore);
      return;
    }
    if (this.dialog) {
      this.clearDraft();
      cx.spawn(async (cx) => {
        const result = await hc(["send", "--force", this.terminal, "--", text]).catch((error) => ({ code: 1, stderr: String(error) }));
        if (result.code !== 0) {
          this.error = `Couldn't answer: ${(result.stderr || result.stdout).trim()}`;
          restore();
        }
        cx.notify();
      });
      return;
    }
    if (!this.shouldHold(text) || USAGE_COMMAND.test(text) || BTW_COMMAND.test(text)) {
      this.send(cx);
      return;
    }
    this.clearDraft();
    this.suggestions = [];
    this.hold(text);
  }

  // Herdr's status says when a question waits; a chat opened on a bare terminal has no status, so a question
  // step with no answer yet in the transcript counts too.
  isAskWaiting() {
    if (this.agent()?.status === "blocked") return true;
    const last = this.transcript.items.at(-1);
    const step = last?.kind === ItemKind.Steps ? last.steps.at(-1) : null;
    return step?.name === "AskUserQuestion" && step.output === null;
  }

  // The prompt the answer-from-chat hook is holding open for the chat, if any (and not already answered here).
  currentRequest() {
    if (!this.requestText || !this.isAskWaiting()) return null;
    const request = parseRequest(this.requestText);
    return request && request.id !== this.answeredRequestId ? request : null;
  }

  currentAsk() {
    const request = this.currentRequest();
    return isAsk(request) ? request : null;
  }

  currentPermission() {
    const request = this.currentRequest();
    return request && !isAsk(request) ? request : null;
  }

  bareTerminal() {
    const machine = machineOf(this.terminal);
    return machine ? this.terminal.slice(machine.length + 1) : this.terminal;
  }

  async readRequestText() {
    const result = await exec("/bin/sh", ["-c", `cat "$HOME/.config/herdr-app/data/claude-chat/${this.bareTerminal()}.request.json" 2>/dev/null`],
      { on: machineOf(this.terminal) || null, timeout: 10000 }).catch(() => null);
    return result?.code === 0 ? result.stdout : null;
  }

  // The hook waits for a file holding the request id on its first line and its decision on the rest.
  answerPrompt(request, output, cx, onFailed) {
    this.answeredRequestId = request.id;
    this.closeAnsweredSheet(cx);
    cx.notify();
    const script = 'printf "%s\\n%s\\n" "$1" "$2" > "$HOME/.config/herdr-app/data/claude-chat/$3.answer.tmp" && mv "$HOME/.config/herdr-app/data/claude-chat/$3.answer.tmp" "$HOME/.config/herdr-app/data/claude-chat/$3.answer"';
    cx.spawn(async (cx) => {
      const result = await exec("/bin/sh", ["-c", script, "sh", request.id, output, this.bareTerminal()], { on: machineOf(this.terminal) || null, timeout: 10000 })
        .catch((error) => ({ code: 1, stderr: String(error) }));
      if (result.code !== 0) {
        this.answeredRequestId = null;
        onFailed?.();
        this.error = `Couldn't answer: ${(result.stderr || result.stdout || "").trim()}`;
      }
      cx.notify();
    });
  }

  watchDialog(cx) {
    if (!this.isAskWaiting()) {
      if (this.dialog || this.requestText) { this.dialog = null; this.requestText = null; cx.notify(); }
      return;
    }
    cx.spawn(async (cx) => {
      const [screen, requestText] = await Promise.all([hc(["read", this.terminal, "--lines", "45"]), this.readRequestText()]);
      this.requestText = requestText;
      const dialog = readDialog(screen.stdout ?? "");
      if (dialog?.key !== this.dialog?.key) {
        this.dialog = dialog;
        this.isAnswering = false;
        this.scrollToEnd();
      }
      cx.notify();
    });
  }

  choose(number, cx) {
    if (!this.dialog || this.isAnswering) return;
    const keys = keysToChoose(this.dialog, number);
    this.isAnswering = true;
    this.closeAnsweredSheet(cx);
    cx.notify();
    cx.spawn(async (cx) => {
      const result = await hc(["keys", this.terminal, ...keys]);
      if (result.code !== 0) this.error = `Couldn't answer: ${(result.stderr || result.stdout).trim()}`;
      cx.notify();
    });
  }

  // Like typing in the terminal, a message sent mid-turn goes straight in and Claude reads it at its next step
  // without being interrupted. Only a slash command waits for the turn to end, since it runs rather than being read.
  shouldHold(text) {
    return this.agent()?.status === "working" && text.trimStart().startsWith("/");
  }

  sendOrHold(text, cx) {
    if (this.shouldHold(text)) this.hold(text);
    else this.sendText(text, cx);
  }

  ticketConfig() {
    if (this.ticketConfigLoaded) return this.ticketConfigValue;
    this.ticketConfigLoaded = true;
    readTextFile(`${home()}/.config/herdr-app/data/claude-chat/tickets.json`)
      .then((text) => { this.ticketConfigValue = JSON.parse(text); })
      .catch((error) => { if (!/No such file|not found/i.test(String(error))) console.log(`claude-chat: bad tickets.json: ${error}`); });
    return null;
  }

  hold(text) {
    const cx = this.lastingCx;
    const entry = newQueueEntry(text);
    this.held = [...this.held, entry];
    this.scrollToEnd();
    cx.notify();
    this.queueCall(cx, QueueOp.Add, JSON.stringify(entry)).then((result) => {
      if (result) return;
      this.held = this.held.filter((h) => h.id !== entry.id);
      this.putBack(text);
      cx.notify();
    });
  }

  async repeated(tries, act, cx) {
    for (let left = tries - 1; ; left -= 1) {
      try {
        return await act();
      } catch (error) {
        if (left <= 0) throw error;
        await new Promise((resolve) => cx.timer.after(QUEUE_RETRY_MS, resolve));
      }
    }
  }

  // Every chat on every Mac polls the same queue file; the file's lock makes sure only one of them gets each message.
  async queueCall(cx, op, arg) {
    const callId = op === QueueOp.List ? "" : newCallId();
    const terminal = this.terminal;
    try {
      const result = await this.repeated(op === QueueOp.List ? 1 : QUEUE_TRIES, () => queueOp(terminal, op, arg, callId), cx);
      if (terminal === this.terminal) this.held = result.queue;
      cx.notify();
      return result;
    } catch (error) {
      // A missed look at the queue is retried on the next poll; only a failed change to it is worth a warning.
      if (op !== QueueOp.List) {
        this.error = `Couldn't reach the message queue: ${error.message ?? error}`;
        cx.notify();
      }
      return null;
    }
  }

  // Only slash commands wait in the queue now, so an empty one is checked rarely; each check is a command on the
  // session's machine, and with many chats open (some on other Macs) frequent checks pile up.
  pollQueue(cx) {
    if (!this.terminal || this.isQueuePolling || this.isQuiet()) return;
    const now = Date.now();
    if (this.held.length === 0 && now - (this.lastQueuePoll ?? 0) < QUEUE_IDLE_POLL_MS) return;
    this.lastQueuePoll = now;
    this.isQueuePolling = true;
    this.queueCall(cx, QueueOp.List).finally(() => { this.isQueuePolling = false; });
  }

  releaseHeld(cx) {
    if (this.held.length === 0 || this.isReleasing || ["working", "blocked"].includes(this.agent()?.status)) return;
    this.isReleasing = true;
    this.queueCall(cx, QueueOp.Next)
      .then((result) => { if (result?.taken) this.sendText(result.taken.text, cx); })
      .finally(() => { this.isReleasing = false; });
  }

  takeHeld(id, cx) {
    return this.queueCall(cx, QueueOp.Take, id).then((result) => result?.taken ?? null);
  }

  sendHeldNow(id) {
    const cx = this.lastingCx;
    this.takeHeld(id, cx).then((message) => { if (message) this.sendText(message.text, cx); });
  }

  editHeld(id) {
    const cx = this.lastingCx;
    this.takeHeld(id, cx).then((message) => {
      if (!message) return;
      this.putBack(message.text);
      this.draft.focus();
      cx.notify();
    });
  }

  deleteHeld(id) {
    const cx = this.lastingCx;
    this.held = this.held.filter((h) => h.id !== id);
    cx.notify();
    this.takeHeld(id, cx);
  }

  interrupt(cx) {
    cx.spawn(async (cx) => {
      const result = await hc(["interrupt", this.terminal]);
      if (result.code !== 0) this.error = `Couldn't interrupt: ${(result.stderr || result.stdout).trim()}`;
      cx.notify();
    });
  }

  send(cx) {
    const text = this.draft.value().trim();
    if (!text || !this.terminal) return;
    this.clearDraft();
    this.suggestions = [];
    this.sendText(text, cx);
  }

  openSideQuestion(question) {
    openOverlay({
      mod: "claude-chat-btw",
      kind: "window",
      key: `btw-${this.terminal}`,
      width: 460,
      height: 520,
      frame: "none",
      props: { terminal: this.terminal, modelName: this.currentModel().name, question: question ?? "" },
    });
  }

  sendText(text, cx) {
    if (!text || !this.terminal) return;
    const btw = text.match(BTW_COMMAND);
    if (btw) {
      this.openSideQuestion(btw[1]);
      return;
    }
    if (USAGE_COMMAND.test(text)) {
      this.setUsageOpen(true, cx);
      return;
    }
    this.error = null;
    this.sentCount = (this.sentCount ?? 0) + 1;
    const known = [...this.transcript.items.filter((i) => i.kind === ItemKind.User).slice(-RECENT_MESSAGES), ...this.transcript.enqueued]
      .filter((i) => isSameMessage(i.text, text)).map((i) => i.id);
    const message = { id: `pending-${Date.now()}-${this.sentCount}`, text, at: new Date().toISOString(), isMidTurn: this.agent()?.status === "working", known };
    this.pending.push(message);
    this.savePending();
    this.scrollToEnd();
    cx.notify();
    this.trySending(message, this.lastingCx, 0);
  }

  // One at a time, so two messages can't be pasted into each other. One that never comes back stops holding up the rest.
  trySending(message, cx, attempt) {
    const send = () => new Promise((resolve, reject) => {
      if (!this.pending.includes(message)) return resolve();
      message.startedAt = Date.now();
      this.savePending();
      cx.timer.after(SEND_LIMIT_MS, () => reject(new Error("no answer")));
      this.deliver(message, cx, attempt > 0).then(resolve, reject);
    });
    this.sendLine = this.sendLine.then(send).catch((error) => this.retrySending(message, error, cx, attempt));
  }

  async deliver(message, cx, isRetry) {
    const { text } = message;
    message.isMidTurn = this.agent()?.status === "working";
    const base = await this.pocketBase();
    if (base) {
      await pocketSend(base, this.bareTerminal(), text);
      this.logSend(`sent through pocket${message.isMidTurn ? " mid-turn" : ""}`, text);
      if (SCREEN_COMMANDS.test(text)) this.openClaudeTerminal();
      this.checkDelivery(message, cx);
      return;
    }
    const box = await this.openBox(message.isMidTurn);
    // A send over a slow link can time out after hc pasted the text but before it pressed Enter.
    if (isRetry && box && (isWhole(box.text, text) || isPastedChip(box.text))) {
      const pressed = await hc(["keys", this.terminal, "enter"]);
      if (pressed.code !== 0) throw new Error((pressed.stderr || pressed.stdout).trim());
      this.logSend("sent by pressing Enter on the half-delivered text", text);
      this.checkDelivery(message, cx);
      return;
    }
    if ((!box && !message.isMidTurn) || (box && isPastedChip(box.text))) {
      this.logSend("not sent: something is open in the terminal", text);
      this.returnToBox(message, `${this.currentModel().name} is waiting on something in the terminal, so your message wasn't sent. It's back in the box.`, cx);
      return;
    }
    const leftover = box ? await this.emptyBox(box) : "";
    if (leftover && !isPartOf(leftover, text)) this.putBack(leftover);
    if (leftover) this.logSend("cleared a draft left in the terminal", leftover);
    const result = await hc(["send", this.terminal, "--", text]);
    this.logSend(result.code === 0 ? `sent${message.isMidTurn ? " mid-turn" : ""}` : `send failed: ${(result.stderr || result.stdout).trim()}`, text);
    if (result.code !== 0) {
      this.returnToBox(message, `Couldn't send: ${(result.stderr || result.stdout).trim()}`, cx);
      return;
    }
    if (SCREEN_COMMANDS.test(text)) this.openClaudeTerminal();
    this.checkDelivery(message, cx);
  }

  returnToBox(message, error, cx) {
    this.error = error;
    this.pending = this.pending.filter((p) => p !== message);
    this.savePending();
    this.putBack(message.text);
    cx.notify();
  }

  giveUpSending(message, cx) {
    message.isFailed = true;
    this.savePending();
    cx.notify();
  }

  retrySending(message, error, cx, attempt) {
    if (!this.pending.includes(message)) return;
    this.logSend(`send failed (try ${attempt + 1}): ${error}`, message.text);
    if (attempt >= SEND_RETRY_DELAYS_MS.length) {
      this.giveUpSending(message, cx);
      return;
    }
    message.isRetrying = true;
    cx.notify();
    this.sendAgainAfter(SEND_RETRY_DELAYS_MS[attempt], message, cx, attempt + 1);
  }

  // A send that seemed to fail may have arrived, so nothing is sent again until the transcript has been read since.
  sendAgainAfter(delay, message, cx, attempt, since = Date.now() + delay) {
    cx.timer.after(delay, (cx) => {
      if (!this.pending.includes(message)) return;
      if (message.isQueued) {
        this.checkDelivery(message, cx);
        return;
      }
      if ((this.readAt ?? 0) >= since || !this.transcriptPath()) {
        this.trySending(message, cx, attempt);
        return;
      }
      if (Date.now() - since > READ_GIVE_UP_MS) {
        this.giveUpSending(message, cx);
        return;
      }
      this.refresh(cx);
      this.sendAgainAfter(READ_WAIT_MS, message, cx, attempt, since);
    });
  }

  // Claude reads a message sent mid-turn only at its next step, which can be minutes away, so it isn't called lost
  // while Claude is still working.
  checkDelivery(message, cx) {
    cx.timer.after(DELIVERY_WAIT_MS, (cx) => {
      if (!this.pending.includes(message)) return;
      if (this.agent()?.status === "working") {
        this.checkDelivery(message, cx);
        return;
      }
      // Not having read the transcript since says nothing about the message, and "try again" would send it twice.
      if ((this.readAt ?? 0) < Date.now() - DELIVERY_FRESH_MS) {
        this.refresh(cx);
        this.checkDelivery(message, cx);
        return;
      }
      this.logSend("not seen in the transcript", message.text);
      this.giveUpSending(message, cx);
    });
  }

  // A plain record of what happened to each message, for when one goes missing.
  logSend(outcome, text) {
    const line = `${new Date().toISOString()} ${this.terminal} ${outcome}: ${text.replace(/\s+/g, " ").slice(0, 120)}`;
    exec("/bin/sh", ["-c", 'mkdir -p "$HOME/.config/herdr-app/data/claude-chat" && printf "%s\\n" "$1" >> "$HOME/.config/herdr-app/data/claude-chat/sends.log"', "sh", line])
      .catch(() => null);
  }

  toggle(id, cx) {
    if (this.expanded.has(id)) this.expanded.delete(id);
    else this.expanded.add(id);
    cx.notify();
  }

  // The pieces of the "In the background" window other than a helper's conversation: the list, a script's header,
  // and the empty state. They read everything from what the chat publishes in shared state.
  initBackgroundPart(cx) {
    const p = props();
    this.part = p.background ? "list" : p.scriptHeader ? "script" : "empty";
    this.selected = p.background?.selected ?? p.scriptHeader?.id ?? null;
    this.geometry = p.background?.geometry ?? null;
    this.partError = p.scriptHeader?.error ?? null;
    if (this.part !== "empty") cx.timer.every(1000, (cx) => cx.notify());
  }

  renderPart() {
    const c = this.palette();
    const root = v_flex().id("part-root").size_full().bg(c.canvas).text_color(c.text).text_size(14).font_family(SYSTEM_FONT);
    if (this.part === "list") return root.child(this.backgroundList(c));
    if (this.part === "script") return root.child(this.scriptHeader(c));
    const hasItems = backgroundState(this.terminal).items.length > 0;
    return root.items_center().justify_center().child(div().text_size(13).text_color(c.meta)
      .child(hasItems ? "Pick a helper or script on the left." : "Nothing running in the background."));
  }

  backgroundList(c) {
    const items = backgroundState(this.terminal).items;
    const now = Date.now();
    const elapsed = (h) => {
      const seconds = Math.max(0, Math.round(((h.endedAt ? Date.parse(h.endedAt) : now) - Date.parse(h.startedAt)) / 1000));
      return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, "0")}s`;
    };
    const statusColor = (h) => ({ [HelperStatus.Running]: c.blue, [HelperStatus.Done]: c.green, [HelperStatus.Failed]: c.red }[h.status]);
    const row = (h) => {
      const isSelected = h.id === this.selected;
      const isHelper = h.kind === BackgroundKind.Helper;
      const tint = isHelper ? modelOf(h.model).color : c.teal;
      const detail = isHelper ? `${modelOf(h.model).name} · ${elapsed(h)}` : `${h.status === HelperStatus.Running ? elapsed(h) : h.status}`;
      return h_flex().id(`bg-${h.id}`).gap(9).items_center().px(9).py(7).rounded(10).cursor_pointer()
        .bg(isSelected ? `${tint}22` : c.canvas).hover((s) => s.bg(isSelected ? `${tint}22` : c.press))
        .on_click(() => { if (!isSelected) openBackground(this.terminal, h.id, this.geometry); })
        .child(div().relative().flex_none().w(26).h(26).rounded(8).bg(`${tint}2E`).flex().items_center().justify_center()
          .child(svg(isHelper ? "mods/claude-chat/icons/bot.svg" : "mods/claude-chat/icons/square-terminal.svg").size(13).text_color(tint))
          .child(div().absolute().right(-2).bottom(-2).w(9).h(9).rounded(5).border_2().border_color(c.canvas).bg(statusColor(h))
            .when(h.status === HelperStatus.Running, (el) => el.loop("opacity", { from: 0.35, to: 1, period: 1000 }))))
        .child(v_flex().flex_1().min_w(0)
          .child(div().truncate().text_size(12.5).font_medium().text_color(c.text).child(h.description))
          .child(div().truncate().text_size(10.5).text_color(c.meta).child(detail)));
    };
    const section = (title, count) => h_flex().px(9).pt(10).pb(3).gap(6).items_center()
      .child(div().text_size(10).font_semibold().text_color(c.meta).child(title.toUpperCase()))
      .child(div().text_size(10).text_color(c.faint).child(String(count)));
    const helpers = items.filter((i) => i.kind === BackgroundKind.Helper);
    const scripts = items.filter((i) => i.kind === BackgroundKind.Script);
    const running = items.filter((i) => i.status === HelperStatus.Running).length;
    return v_flex().size_full().bg(c.header)
      .child(v_flex().flex_none().px(12).pt(12).pb(4)
        .child(div().text_size(14).font_semibold().text_color(c.text).child("In the background"))
        .child(div().text_size(11).text_color(c.meta).child(running > 0 ? `${running} running` : "All done")))
      .child(v_flex().id("bg-list").flex_1().min_h(0).px(5).pb(8).overflow_y_scrollbar()
        .when(helpers.length > 0, (el) => el.child(section("Helpers", helpers.length)).children(helpers.map(row)))
        .when(scripts.length > 0, (el) => el.child(section("Scripts", scripts.length)).children(scripts.map(row))));
  }

  scriptHeader(c) {
    const script = backgroundState(this.terminal).items.find((i) => i.id === this.selected);
    if (!script) return div();
    return this.railHeader(c, {
      eyebrow: "Script", icon: "mods/claude-chat/icons/square-terminal.svg", tint: c.teal,
      title: script.description, subtitle: this.partError ? `Couldn't show its output: ${this.partError}` : script.command,
      isMono: !this.partError, status: script.status,
    });
  }

  // The same view, opened on one helper's conversation, with a box that passes messages to it through the main chat.
  initHelper(cx) {
    this.helper = props().helper;
    this.transcript = emptyTranscript({ isSidechainKept: true });
    this.bytesRead = 0;
    this.expanded = new Set();
    this.imageSizes = new Map();
    this.firstShown = 0;
    this.isPinned = true;
    this.childCount = 0;
    this.scroll = ScrollHandle.new();
    this.helperDraft = TextareaState.new({ placeholder: `Message this helper (${modelOf(this.helper.parentModel).name} passes it on)` });
    this.helperDraft.set_auto_grow(1, 5);
    this.helperDraft.on("submit", (_e, cx) => this.relayToHelper(cx));
    this.relayed = [];
    this.refreshHelper(cx);
    cx.timer.every(HELPER_POLL_MS, (cx) => this.refreshHelper(cx));
  }

  railHeader(c, { eyebrow, icon, tint, title, subtitle, isMono, status }) {
    const statusLabel = { [HelperStatus.Running]: "Running", [HelperStatus.Done]: "Done", [HelperStatus.Failed]: "Failed" }[status];
    const statusColor = { [HelperStatus.Running]: c.blue, [HelperStatus.Done]: c.green, [HelperStatus.Failed]: c.red }[status];
    return h_flex().id("rail-header").flex_none().h(RAIL_HEADER_HEIGHT).px(12).gap(10).items_center()
      .bg(`${tint}1A`).border_b(1).border_color(`${tint}55`).font_family(SYSTEM_FONT)
      .child(div().flex_none().w(30).h(30).rounded(9).bg(`${tint}2E`).flex().items_center().justify_center()
        .child(svg(icon).size(15).text_color(tint)))
      .child(v_flex().flex_1().min_w(0)
        .child(h_flex().gap(6).items_center()
          .child(div().text_size(9.5).font_semibold().text_color(tint).child(eyebrow.toUpperCase()))
          .child(div().flex_none().px(6).rounded(7).bg(`${statusColor}22`).text_size(9.5).font_medium().text_color(statusColor)
            .when(status === HelperStatus.Running, (el) => el.loop("opacity", { from: 0.55, to: 1, period: 1200 }))
            .child(statusLabel)))
        .child(div().truncate().text_size(13).font_semibold().text_color(c.text).child(title))
        .child(div().truncate().text_size(11).text_color(c.meta).when(Boolean(isMono), (el) => el.font_family("SF Mono")).child(subtitle)));
  }

  helperStatus() {
    return (shared(helperStatusKey(this.terminal)) ?? {})[this.helper.id] ?? HelperStatus.Running;
  }

  refreshHelper(cx) {
    if (this.isLoading) return;
    this.isLoading = true;
    cx.spawn(async (cx) => {
      try {
        const machine = machineOf(this.terminal);
        const agentId = (shared(helperStatusKey(this.terminal)) ?? {})[`${this.helper.id}:agent`] ?? this.helper.agentId;
        this.path ??= await findHelperFile({ ...this.helper, agentId }, machine);
        if (!this.path) {
          this.error = "Waiting for the helper to start…";
          return;
        }
        if (await this.readNewLines(this.path, this.transcript) > 0) this.stickToBottom();
        this.error = null;
      } catch (error) {
        this.error = `Couldn't read the helper's conversation: ${error.message ?? error}`;
      } finally {
        this.isLoading = false;
        cx.notify();
      }
    });
  }

  renderHelper() {
    const c = this.palette();
    const status = this.helperStatus();
    const model = modelOf(this.transcript.items.findLast((i) => i.model)?.model ?? this.helper.model);
    const header = this.railHeader(c, {
      eyebrow: `Helper · ${model.name}`, icon: "mods/claude-chat/icons/bot.svg", tint: model.color,
      title: this.helper.description, subtitle: `${this.helper.type} · started by ${modelOf(this.helper.parentModel).name}`, status,
    });
    this.helperTint = model.color;
    return v_flex().id("helper-root").size_full().bg(c.canvas).text_color(c.text).text_size(14).font_family(SYSTEM_FONT)
      .on_size_change((size, cx) => { this.size = size; cx.notify(); })
      .child(header)
      .child(v_flex().flex_1().min_h(0).bg(`${model.color}0D`)
        .child(this.conversation(c, status === HelperStatus.Running ? "working" : "idle")))
      .child(this.helperComposer(c, model));
  }

  helperComposer(c, model) {
    const parent = modelOf(this.helper.parentModel).name;
    const send = (cx) => this.relayToHelper(cx);
    return v_flex().flex_none().px(10).pt(8).pb(8).gap(5).bg(c.header).border_t(1).border_color(`${model.color}55`)
      .when(this.relayed.length > 0, (el) => el.child(div().px(4).text_size(10.5).text_color(c.meta)
        .child(this.relayError ?? `Sent to ${parent} to pass on: "${this.relayed.at(-1)}"`)))
      .child(h_flex().gap(8).items_end()
        .child(div().flex_1().min_w(0).px(10).py(5).rounded(16).bg(c.field).border_1().border_color(`${model.color}66`)
          .child(Textarea.new(this.helperDraft).w_full().text_size(13.5).text_color(c.text)))
        .child(div().id("helper-send").flex_none().w(28).h(28).rounded(14).bg(model.color).flex().items_center().justify_center()
          .cursor_pointer().tooltip(`Send to ${parent}, who passes it to this helper`).on_click((_e, cx) => send(cx))
          .child(svg("mods/claude-chat/icons/arrow-up.svg").size(15).text_color(MESSAGE_TEXT))))
      .child(div().px(4).text_size(10).text_color(c.faint)
        .child(`Helpers only talk to ${parent}. What you write here goes to ${parent} in the main chat, who forwards it.`));
  }

  relayToHelper(cx) {
    const text = this.helperDraft.value().trim();
    if (!text) return;
    const target = this.helper.agentId ?? this.helper.id;
    const message = `To helper "${this.helper.description}" (${target}): ${text}`;
    this.helperDraft.set_value("");
    this.relayed.push(text.length > 60 ? `${text.slice(0, 60)}…` : text);
    this.relayError = null;
    cx.notify();
    cx.spawn(async (cx) => {
      const result = await hc(["send", this.terminal, "--", message]).catch((error) => ({ code: 1, stderr: String(error) }));
      if (result.code !== 0) {
        this.relayError = `Couldn't send: ${(result.stderr || result.stdout).trim()}`;
        this.helperDraft.set_value(text);
      }
      cx.notify();
    });
  }

  helpers() {
    return [...(this.transcript?.helpers?.values() ?? [])].reverse();
  }

  publishHelpers() {
    const statuses = Object.fromEntries([
      ...this.helpers().flatMap((h) => [[h.id, h.status], [`${h.id}:agent`, h.agentId]]),
      ...this.scripts().map((x) => [x.id, x.status]),
    ]);
    const key = JSON.stringify(statuses);
    if (key !== this.publishedHelpers) {
      this.publishedHelpers = key;
      setShared(helperStatusKey(this.terminal), statuses);
    }
    this.publishBackground();
  }

  publishBackground() {
    const pick = (h, kind) => ({ kind, id: h.id, description: h.description, status: h.status, startedAt: h.startedAt, endedAt: h.endedAt,
      ...(kind === BackgroundKind.Helper ? { type: h.type, model: h.model, prompt: h.prompt, agentId: h.agentId } : { command: h.command, outputPath: h.outputPath, taskId: h.taskId }) });
    const state = {
      items: [...this.helpers().map((h) => pick(h, BackgroundKind.Helper)), ...this.scripts().map((x) => pick(x, BackgroundKind.Script))],
      sessionPath: this.path, parentModel: this.currentModel().key,
    };
    const key = JSON.stringify(state);
    if (key === this.publishedBackground) return;
    this.publishedBackground = key;
    setShared(backgroundStateKey(this.terminal), state);
  }

  backgroundGeometry() {
    const zoom = Number(settings().zoom) || 1;
    const bounds = this.headerBounds;
    const width = bounds ? bounds.width / zoom : this.size.width;
    const height = Math.round(this.size.height * BACKGROUND_SHARE);
    const at = bounds ? { x: bounds.x / zoom, y: (bounds.y + bounds.height) / zoom } : undefined;
    return { at, width, height, surface: this.palette().code };
  }

  openBackgroundWindow(selected) {
    this.publishBackground();
    const items = backgroundState(this.terminal).items;
    openBackground(this.terminal, selected ?? defaultSelection(items), this.backgroundGeometry())
      .catch((error) => console.log(`claude-chat: couldn't open the background window: ${error}`));
  }

  toggleBackgroundWindow() {
    const id = this.openSheetId(`background-${this.terminal}`);
    if (id) closeOverlay(id);
    else this.openBackgroundWindow(null);
  }

  // The artifact-viewer mod's manifest for this session, with each picture copied where GPUI's image() can load it.
  updateArtifacts(cx) {
    if (machineOf(this.terminal) || !this.path || this.isReadingArtifacts) return;
    this.isReadingArtifacts = true;
    cx.spawn(async (cx) => {
      try {
        const text = await readTextFile(manifestPath(home(), this.path)).catch(() => null);
        if (text && text !== this.artifactsText) {
          this.artifactsText = text;
          this.manifestArtifacts = await Promise.all(parseManifest(text).map((artifact) => this.withPicture(artifact)));
        }
        const artifacts = artifactsOfChat(this.transcript.items, this.manifestArtifacts ?? []);
        const key = JSON.stringify(artifacts);
        if (key === this.artifactsKey) return;
        this.artifactsKey = key;
        this.artifacts = artifacts;
        setShared(artifactsStateKey(this.terminal), { artifacts });
        cx.notify();
      } catch (error) {
        console.log(`claude-chat: couldn't read the artifacts manifest: ${error}`);
      } finally {
        this.isReadingArtifacts = false;
      }
    });
  }

  async withPicture(artifact) {
    const source = artifact.kind === ArtifactKind.Svg ? artifact.path : artifact.snapshot?.status === "ready" ? artifact.snapshot.file : null;
    if (!source) return { ...artifact, shown: null, aspect: SNAPSHOT_ASPECT };
    const shown = await this.localImagePath(source).catch((error) => {
      console.log(`claude-chat: couldn't copy artifact picture ${source}: ${error}`);
      return null;
    });
    return { ...artifact, shown, aspect: artifact.kind === ArtifactKind.Svg ? await svgAspect(artifact.path) : SNAPSHOT_ASPECT };
  }

  toggleArtifactsWindow(selected = null) {
    const id = this.openSheetId(`artifacts-${this.terminal}`);
    if (id && !selected) return closeOverlay(id);
    openArtifacts(this.terminal, selected ?? this.artifacts?.[0]?.id ?? null, this.backgroundGeometry());
  }

  artifactThumb(c, artifact, width) {
    const height = Math.round(width * Math.min(artifact.aspect ?? SNAPSHOT_ASPECT, 1.4));
    const backdrop = artifact.kind === ArtifactKind.Svg ? SVG_BACKDROP : c.code;
    const frame = div().flex_none().w(width).h(height).rounded(8).overflow_hidden().border_1().border_color(c.hairline).bg(backdrop);
    if (artifact.shown) return frame.child(image(artifact.shown).w(width).h(Math.round(width * (artifact.aspect ?? SNAPSHOT_ASPECT))));
    const label = artifact.kind === ArtifactKind.Markdown ? "MD" : artifact.snapshot?.status === "pending" ? "…" : artifact.kind.toUpperCase();
    return frame.flex().items_center().justify_center().child(div().text_size(11).font_semibold().text_color(c.meta).child(label));
  }

  artifactCard(c, artifact, rowId) {
    const key = `${rowId}-${artifact.id}`;
    return h_flex().id(`artifact-card-${key}`).ml(12).mt(6).p(8).gap(10).items_start().rounded(14)
      .max_w(Math.min(this.bubbleWidth(), 420)).bg(c.theirs)
      .child(div().id(`artifact-thumb-${key}`).cursor_pointer().on_click(() => this.toggleArtifactsWindow(artifact.id))
        .child(this.artifactThumb(c, artifact, 96)))
      .child(v_flex().flex_1().min_w(0).gap(2).pt(2)
        .child(div().text_size(10).font_semibold().text_color(c.blue).child(`ARTIFACT · ${artifact.kind.toUpperCase()}`))
        .child(div().text_size(13).font_semibold().text_color(c.text).child(artifact.title))
        .child(div().truncate().text_size(10.5).text_color(c.meta).child(artifact.path.split("/").pop()))
        .child(h_flex().pt(6).gap(6)
          .child(this.pillButton(c, `artifact-view-${key}`, "View", c.blue, () => this.toggleArtifactsWindow(artifact.id)))
          .child(this.pillButton(c, `artifact-open-${key}`, openLabel(artifact), c.meta, () => openArtifactExternally(artifact)))));
  }

  pillButton(c, id, label, color, action) {
    return div().id(id).px(9).py(3).rounded(10).cursor_pointer().bg(`${color}1F`).hover((s) => s.bg(`${color}33`))
      .text_size(11.5).font_medium().text_color(color)
      .on_click(() => action())
      .child(label);
  }

  // The Artifacts window: the session's artifacts on the left, the chosen one drawn natively on the right.
  initArtifactsPart(cx) {
    this.artifactsPart = true;
    this.artifactSelected = props().artifacts.selected ?? null;
    this.artifactTexts = new Map();
    this.artifactScroll = ScrollHandle.new();
    cx.timer.every(1000, (cx) => cx.notify());
  }

  renderArtifacts() {
    const c = this.palette();
    const { artifacts } = artifactsState(this.terminal);
    const current = artifacts.find((a) => a.id === this.artifactSelected) ?? artifacts[0];
    return h_flex().id("artifacts-root").size_full().bg(c.canvas).text_color(c.text).text_size(14).font_family(SYSTEM_FONT)
      .child(this.artifactList(c, artifacts, current))
      .child(current ? this.artifactDetail(c, current) : v_flex().flex_1().items_center().justify_center()
        .child(div().text_size(13).text_color(c.meta).child("No artifacts in this chat yet.")));
  }

  artifactList(c, artifacts, current) {
    const row = (artifact) => {
      const isSelected = artifact.id === current?.id;
      return h_flex().id(`artifact-row-${artifact.id}`).gap(9).items_center().px(9).py(7).rounded(10).cursor_pointer()
        .bg(isSelected ? `${c.blue}22` : c.header).hover((s) => s.bg(isSelected ? `${c.blue}22` : c.press))
        .on_click((_e, cx) => { this.artifactSelected = artifact.id; cx.notify(); })
        .child(this.artifactThumb(c, artifact, 34))
        .child(v_flex().flex_1().min_w(0)
          .child(div().truncate().text_size(12.5).font_medium().text_color(c.text).child(artifact.title))
          .child(div().truncate().text_size(10.5).text_color(c.meta).child(`${artifact.kind.toUpperCase()} · ${artifact.path.split("/").pop()}`)));
    };
    return v_flex().flex_none().w(ARTIFACT_LIST_WIDTH).h_full().bg(c.header).border_r(1).border_color(c.hairline)
      .child(v_flex().flex_none().px(12).pt(12).pb(4)
        .child(div().text_size(14).font_semibold().text_color(c.text).child("Artifacts"))
        .child(div().text_size(11).text_color(c.meta).child(`${artifacts.length} in this chat`)))
      .child(v_flex().id("artifact-list").flex_1().min_h(0).px(5).pb(8).overflow_y_scrollbar().children(artifacts.map(row)));
  }

  artifactDetail(c, artifact) {
    const width = Math.max(200, (this.size?.width ?? 900) - ARTIFACT_LIST_WIDTH - 40);
    const header = h_flex().flex_none().h(RAIL_HEADER_HEIGHT).px(14).gap(10).items_center().border_b(1).border_color(c.hairline)
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_size(13.5).font_semibold().text_color(c.text).child(artifact.title))
        .child(div().truncate().text_size(10.5).text_color(c.meta).font_family("SF Mono").child(artifact.path)))
      .child(h_flex().id("artifact-open").flex_none().gap(6).items_center().px(10).py(5).rounded(9).cursor_pointer()
        .bg(`${c.blue}1F`).hover((s) => s.bg(`${c.blue}33`)).on_click(() => openArtifactExternally(artifact))
        .child(svg("mods/claude-chat/icons/external-link.svg").size(13).text_color(c.blue))
        .child(div().text_size(12).font_medium().text_color(c.blue).child(openLabel(artifact))));
    return v_flex().flex_1().min_w(0).h_full()
      .on_size_change((size, cx) => { this.size = { width: size.width + ARTIFACT_LIST_WIDTH, height: size.height }; cx.notify(); })
      .child(header)
      .child(v_flex().id(`artifact-body-${artifact.id}`).flex_1().min_h(0).p(16).overflow_y_scrollbar()
        .child(this.artifactBody(c, artifact, width)));
  }

  artifactBody(c, artifact, width) {
    if (artifact.kind === ArtifactKind.Markdown) {
      const key = `${artifact.path}@${artifact.version}`;
      if (!this.artifactTexts.has(key)) {
        this.artifactTexts.set(key, null);
        readTextFile(artifact.path).then((text) => this.artifactTexts.set(key, text ?? "_This file is gone._"))
          .catch((error) => this.artifactTexts.set(key, `_Couldn't read this file: ${error}_`));
      }
      const text = this.artifactTexts.get(key);
      return div().w_full().text_size(13.5).text_color(c.text)
        .child(text === null ? div().text_color(c.meta).child("Loading…") : TextView.markdown(`artifact-md-${artifact.id}-${artifact.version}`, text).selectable(true));
    }
    if (!artifact.shown) {
      const note = artifact.snapshot?.status === "pending" ? "Taking a snapshot…"
        : artifact.snapshot?.error ?? "No snapshot yet. Open it in the browser to see it.";
      return div().text_size(12.5).text_color(c.meta).child(note);
    }
    const shown = Math.min(width, 1280);
    return v_flex().gap(8)
      .child(div().rounded(10).overflow_hidden().border_1().border_color(c.hairline)
        .when(artifact.kind === ArtifactKind.Svg, (el) => el.bg(SVG_BACKDROP))
        .child(image(artifact.shown).w(shown).h(Math.round(shown * (artifact.aspect ?? SNAPSHOT_ASPECT)))))
      .when(artifact.kind === ArtifactKind.Html, (el) => el.child(div().text_size(11).text_color(c.faint)
        .child("A snapshot of the first screen. Open it in the browser to scroll or click.")));
  }

  scripts() {
    return [...(this.transcript?.scripts?.values() ?? [])].reverse();
  }

  pins() {
    const hidden = new Set(shared(pinsHiddenKey(this.terminal)) ?? []);
    const added = new Set(shared(pinsAddedKey(this.terminal)) ?? []);
    const isPinnable = (i) => (i.kind === ItemKind.Bubble || i.kind === ItemKind.User) && !hidden.has(i.id);
    return (this.transcript?.items ?? [])
      .filter((i) => isPinnable(i) && (i.kind === ItemKind.Bubble || added.has(i.id)))
      .map((i) => {
        const marks = splitMarkers(i.text);
        return { item: i, ...marks, pin: marks.pin ?? (added.has(i.id) ? snippetOf(i.text) : null) };
      })
      .filter((p) => p.pin)
      .filter((p, index, all) => !p.status || all.slice(index + 1).every((later) => !later.status))
      .reverse();
  }

  isItemPinned(id) {
    const key = [this.transcript?.items.length ?? 0, ...(shared(pinsHiddenKey(this.terminal)) ?? []), "|", ...(shared(pinsAddedKey(this.terminal)) ?? [])].join(",");
    if (this.pinnedIdsKey !== key) {
      this.pinnedIdsKey = key;
      this.pinnedIds = new Set(this.pins().map((p) => p.item.id));
    }
    return this.pinnedIds.has(id);
  }

  localMarks() {
    const listed = (keyOf) => shared(keyOf(this.terminal)) ?? [];
    return { pinned: listed(pinsAddedKey), unpinned: listed(pinsHiddenKey), answered: listed(questionsDoneKey) };
  }

  showMarks(marks) {
    const local = this.localMarks();
    for (const [name, keyOf] of [["pinned", pinsAddedKey], ["unpinned", pinsHiddenKey], ["answered", questionsDoneKey]]) {
      if (marks[name].join() !== local[name].join()) setShared(keyOf(this.terminal), marks[name]);
    }
  }

  // Shared state is what this Mac shows; the log on the session's machine is what every Mac and the phone agree on.
  async syncMarks() {
    if (!this.terminal || this.helper || this.isSyncingMarks || this.isQuiet()) return;
    this.isSyncingMarks = true;
    const madeBefore = this.marksMade ?? 0;
    try {
      await this.saveMarks();
      const log = await readMarks(this.terminal);
      // Something was marked here meanwhile, so this answer is already old.
      if (madeBefore !== (this.marksMade ?? 0)) return void await this.saveMarks();
      const missing = missingLines(this.localMarks(), log);
      if (missing.length > 0) await addMarks(this.terminal, missing);
      else this.showMarks(log);
    } catch (error) {
      console.log(`claude-chat: marks didn't sync, trying again: ${error}`);
    } finally {
      this.isSyncingMarks = false;
    }
  }

  // Lines not yet in the log. One that can't be written stays here for the next sync.
  async saveMarks() {
    const lines = this.unsavedMarks ?? [];
    if (lines.length === 0) return;
    await addMarks(this.terminal, lines);
    this.unsavedMarks = this.unsavedMarks.slice(lines.length);
  }

  // Shows at once; the next sync, right after, writes it.
  mark(op, id) {
    this.marksMade = (this.marksMade ?? 0) + 1;
    const { pinned, unpinned, answered } = this.localMarks();
    const without = (ids) => ids.filter((other) => other !== id);
    if (op === MarkOp.Answered) this.showMarks({ pinned, unpinned, answered: [...without(answered), id] });
    if (op === MarkOp.Pin) this.showMarks({ pinned: [...without(pinned), id], unpinned: without(unpinned), answered });
    if (op === MarkOp.Unpin) this.showMarks({ pinned: without(pinned), unpinned: [...without(unpinned), id], answered });
    this.unsavedMarks = [...(this.unsavedMarks ?? []), `${op} ${id}`];
    this.syncMarks();
  }

  togglePin(id, cx) {
    if (this.isItemPinned(id)) {
      this.unpin(id, cx);
      return;
    }
    this.mark(MarkOp.Pin, id);
    cx.notify();
  }

  unpin(id, cx) {
    this.mark(MarkOp.Unpin, id);
    if (this.pins().length === 0) this.setDropOpen(null, cx);
    cx.notify();
  }

  pinsList(c) {
    const card = (p) => v_flex().id(`pin-${p.item.id}`).gap(4).px(12).py(10).rounded(14).bg(c.theirs)
      .child(h_flex().gap(6).items_center()
        .child(svg("mods/claude-chat/icons/pin.svg").size(12).text_color(c.blue))
        .child(div().flex_1().min_w(0).truncate().text_size(12.5).font_semibold().text_color(c.text).child(p.pin))
        .child(div().flex_none().text_size(10.5).text_color(c.meta).child(clock(p.item.at)))
        .child(div().id(`unpin-${p.item.id}`).flex_none().px(6).py(1).rounded(6).text_size(11).text_color(c.meta).cursor_pointer()
          .hover((s) => s.bg(c.press)).tooltip("Unpin").on_click((_e, cx) => this.unpin(p.item.id, cx)).child("Unpin")))
      .child(TextView.markdown(`pin-md-${p.item.id}`, p.body).selectable(true));
    return v_flex().gap(8).children(this.pins().map(card));
  }

  agent() {
    return agents().find((a) => a.address === this.terminal) ?? null;
  }

  palette() {
    return settings().dark ? PALETTE.dark : PALETTE.light;
  }

  currentModel() {
    const labelled = terminals().find((x) => x.address === this.terminal)?.labels?.[MODEL_LABEL];
    const lastSpoken = this.transcript.items.findLast((i) => i.model)?.model;
    return modelOf(labelled ?? lastSpoken);
  }

  render() {
    if (this.helper) return this.renderHelper();
    if (this.part) return this.renderPart();
    if (this.artifactsPart) return this.renderArtifacts();
    const c = this.palette();
    const status = this.agent()?.status ?? "unknown";
    return v_flex().id("root").size_full().bg(c.canvas).text_color(c.text).text_size(14).font_family(SYSTEM_FONT)
      .on_drop((event, cx) => this.attach(event.paths, cx))
      .on_size_change((size, cx) => { this.size = size; cx.notify(); })
      .key_context(CHAT_CONTEXT).on_action("claude-chat-find", (_e, cx) => this.openFind(cx))
      .relative()
      .child(this.header(c, status))
      .child(this.conversation(c, status))
      .child(this.footer(c, status))
      .when(Boolean(this.isUsageShown), (el) => el.child(this.usageSheet(c)))
      .when(Boolean(this.dropShown), (el) => el.child(this.dropSheet(c)));
  }

  pinsButton(c) {
    const count = this.pins().length;
    return div().relative().child(this.iconButton(c, "pins-toggle", "mods/claude-chat/icons/pin.svg",
      `${count} pinned`, this.drop === "pins", (cx) => this.toggleDrop("pins", cx)))
      .child(div().absolute().top(-2).right(-2).min_w(14).h(14).px(3).rounded(7).bg(c.meta)
        .flex().items_center().justify_center().text_size(9).font_semibold().text_color(MESSAGE_TEXT).child(String(count)));
  }

  helpersButton(c) {
    const running = [...this.helpers(), ...this.scripts()].filter((h) => h.status === HelperStatus.Running).length;
    return div().relative().child(this.iconButton(c, "helpers-toggle", "mods/claude-chat/icons/layers.svg",
      running > 0 ? `${running} running in the background` : "Helpers and scripts", Boolean(this.openSheetId(`background-${this.terminal}`)),
      () => this.toggleBackgroundWindow()))
      .when(running > 0, (el) => el.child(div().absolute().top(-2).right(-2).min_w(14).h(14).px(3).rounded(7).bg(c.blue)
        .flex().items_center().justify_center().text_size(9).font_semibold().text_color(MESSAGE_TEXT).child(String(running))));
  }

  iconButton(c, id, icon, tip, isActive, action) {
    return div().id(id).flex_none().w(28).h(28).rounded(8).flex().items_center().justify_center().cursor_pointer()
      .bg(isActive ? `${c.blue}26` : c.header).tooltip(tip).hover((s) => s.bg(isActive ? `${c.blue}33` : c.iconHover))
      .on_click((_e, cx) => action(cx))
      .child(svg(icon).size(16).text_color(isActive ? c.blue : c.meta));
  }

  header(c, status) {
    const t = theme();
    const dot = { working: t.working, blocked: t.blocked, done: t.done, idle: t.idle }[status] ?? t.unknown;
    const model = this.currentModel();
    const space = this.agent()?.space_name;
    const folder = this.folder();
    const computerColor = shared(COMPUTER_COLORS_KEY)?.[machineOf(this.terminal)] ?? c.meta;
    const avatar = div().relative().flex_none().w(28).h(28).rounded(14).bg(c.avatar).flex().items_center().justify_center()
      .child(image(model.icon).size(17))
      .child(div().absolute().right(-1).bottom(-1).w(9).h(9).rounded(5).border_2().border_color(c.header).bg(dot));
    const where = h_flex().gap(4).items_center().text_size(11).text_color(c.meta).min_w(0)
      .when(Boolean(space), (el) => el.child(div().child(space)))
      .when(Boolean(folder), (el) => el.child(div().text_color(c.faint).child("/"))
        .child(div().text_color(folder?.color ?? c.meta).child(folder?.label ?? "")))
      .child(div().text_color(c.faint).child("·"))
      .child(div().w(6).h(6).rounded(3).bg(computerColor))
      .child(div().truncate().child(this.computerName ?? ""));
    const tokens = chatTokens(this.transcript);
    const cost = this.usage?.cost;
    const tally = v_flex().flex_none().items_end()
      .child(div().text_size(12).font_semibold().text_color(c.text).child(`${formatTokens(tokens.total)} tokens`))
      .when(cost !== null && cost !== undefined, (el) => el.child(div().text_size(10.5).text_color(c.meta).child(`$${cost.toFixed(2)}`)));
    const ring = div().id("usage-ring").flex_none().p(2).child(this.rings(c, 26));
    return h_flex().id("header").flex_none().h(HEADER_HEIGHT).px(12).gap(10).items_center().bg(c.header).border_b(1).border_color(c.hairline)
      .on_mouse_down("left", (e) => { if (e.bounds) this.headerBounds = e.bounds; })
      .child(avatar)
      .child(v_flex().flex_1().min_w(0)
        .child(this.titleField(c, model))
        .child(where))
      .child(h_flex().id("usage-button").flex_none().gap(6).items_center().pl(8).rounded(16).cursor_pointer()
        .when(Boolean(this.isUsageOpen), (el) => el.bg(`${c.blue}26`))
        .hover((s) => s.bg(this.isUsageOpen ? `${c.blue}33` : c.iconHover)).on_click((_e, cx) => this.setUsageOpen(!this.isUsageOpen, cx))
        .child(tally).child(ring))
      .when(Boolean(this.activeCard()), (el) => el.child(this.progressButton(c, this.activeCard())))
      .when(this.waitingCount() > 0, (el) => el.child(this.questionsButton(c)))
      .when(this.pins().length > 0, (el) => el.child(this.pinsButton(c)))
      .when(this.helpers().length + this.scripts().length > 0, (el) => el.child(this.helpersButton(c)))
      .when((this.artifacts?.length ?? 0) > 0, (el) => el.child(this.iconButton(c, "artifacts-toggle", "mods/claude-chat/icons/image.svg",
        `${this.artifacts.length} artifacts`, Boolean(this.openSheetId(`artifacts-${this.terminal}`)), () => this.toggleArtifactsWindow())))
      .when(this.hasShelf(), (el) => el.child(this.iconButton(c, "links-toggle", "mods/claude-chat/icons/git-pull-request.svg",
        "Pull requests and links", this.drop === "links", (cx) => this.toggleDrop("links", cx))))
      .child(this.iconButton(c, "find-toggle", "mods/claude-chat/icons/search.svg", "Search this chat (⌘F)",
        this.drop === "find", (cx) => (this.drop === "find" ? this.closeFind(cx) : this.openFind(cx))))
      .child(this.iconButton(c, "new-shell", "mods/claude-chat/icons/square-terminal.svg", "Shell in this folder",
        Boolean(this.shell && this.openSheetId(this.shell)), (cx) => this.toggleShell(cx)))
      .child(this.iconButton(c, "under-the-hood", "mods/claude-chat/icons/eye.svg", "Under the hood: the real terminal",
        Boolean(this.openSheetId(this.terminal)), () => this.toggleClaudeTerminal()));
  }


  setUsageOpen(isOpen, cx) {
    this.isUsageOpen = isOpen;
    if (isOpen) {
      if (this.drop) this.setDropOpen(null, cx);
      this.isUsageShown = true;
      this.refreshUsage(cx);
      cx.timer.after(16, (cx) => { this.isUsageDropped = true; cx.notify(); });
    } else {
      this.isUsageDropped = false;
      cx.timer.after(SHEET_MS, (cx) => { if (!this.isUsageOpen) { this.isUsageShown = false; cx.notify(); } });
    }
    cx.notify();
  }

  usageSheet(c) {
    const isDropped = Boolean(this.isUsageDropped);
    const backdrop = div().id("usage-backdrop").absolute().left(0).right(0).top(HEADER_HEIGHT).bottom(0)
      .bg("#00000033").opacity(isDropped ? 1 : 0).transition("opacity", SHEET_MS)
      .on_click((_e, cx) => this.setUsageOpen(false, cx));
    const sheet = div().absolute().left(0).right(0).top(HEADER_HEIGHT).overflow_hidden()
      .h(isDropped ? USAGE_SHEET_HEIGHT : 0).transition("height", { duration: SHEET_MS, easing: "ease-out" })
      .child(this.usageCard(c));
    return div().absolute().left(0).right(0).top(0).bottom(0).child(backdrop).child(sheet);
  }

  tokenBreakdown(c) {
    const tokens = chatTokens(this.transcript);
    const part = (label, n) => h_flex().gap(4).child(div().text_color(c.meta).child(label)).child(div().font_medium().text_color(c.text).child(formatTokens(n)));
    return h_flex().gap(14).text_size(11.5)
      .child(part("Read from cache", tokens.cached)).child(part("New input", tokens.fresh)).child(part("Written", tokens.output));
  }

  usageCard(c) {
    const usage = this.usage;
    const resets = (ms) => {
      if (!ms) return "";
      const date = new Date(ms);
      const isToday = date.toDateString() === new Date().toDateString();
      const day = isToday ? "today" : WEEKDAYS[date.getDay()];
      return `Resets ${day} at ${clock(date.toISOString())}`;
    };
    const tokens = (n) => (n >= 1000 ? `${Math.round(n / 1000)}K` : String(n));
    const bar = (percent, color) => div().relative().w_full().h(6).rounded(3).bg(c.ringTrack)
      .child(div().absolute().left(0).top(0).bottom(0).rounded(3).bg(color).w(`${Math.max(0, Math.min(100, percent))}%`));
    const row = (label, window, normal) => {
      const color = levelColor(window.percent, c, normal);
      return v_flex().gap(5)
        .child(h_flex().items_baseline().gap(6)
          .child(div().text_size(17).font_semibold().text_color(color).child(`${window.percent}%`))
          .child(div().text_size(13).font_medium().text_color(c.text).child(label)))
        .child(bar(window.percent, color))
        .child(div().text_size(11).text_color(c.meta).child(resets(window.resetsAt)));
    };
    const contextPercent = usage?.contextSize ? Math.round((usage.contextTokens / usage.contextSize) * 100) : null;
    const compactButton = div().id("compact").flex_none().px(6).py(1).rounded(6).text_color(c.blue)
      .text_size(11).font_medium().cursor_pointer().hover((s) => s.bg(c.press)).tooltip("Summarize the chat so far to free up context")
      .on_click((_e, cx) => this.runCommand("/compact", cx)).child("Compact");
    const contextColor = levelColor(contextPercent ?? 0, c, c.green);
    const contextRow = contextPercent === null ? null : v_flex().gap(5)
      .child(h_flex().items_baseline().gap(6)
        .child(div().text_size(17).font_semibold().text_color(contextColor).child(`${contextPercent}%`))
        .child(div().text_size(13).font_medium().text_color(c.text).child("of the context window")))
      .child(bar(contextPercent, contextColor))
      .child(h_flex().gap(6).items_center()
        .child(div().text_size(11).text_color(c.meta).child(`${tokens(usage.contextTokens)} of ${tokens(usage.contextSize)} tokens`))
        .child(compactButton));
    const footnote = (label, value) => v_flex().flex_1().px(12).py(9).rounded(12).bg(c.canvas)
      .child(div().text_size(11).text_color(c.meta).child(label))
      .child(div().text_size(14).font_semibold().text_color(c.text).child(value));
    const content = !usage?.fiveHour
      ? div().py(6).text_size(12.5).text_color(c.meta).child("Your usage shows up after the next reply.")
      : v_flex().gap(14)
        .child(h_flex().gap(18).items_center()
          .child(this.rings(c, 84))
          .child(v_flex().flex_1().min_w(0).gap(14)
            .child(row("of this 5-hour session", usage.fiveHour, c.teal))
            .child(row("of this week", usage.week, c.blue))
            .when(Boolean(contextRow), (el) => el.child(contextRow))))
        .child(h_flex().gap(8)
          .child(footnote("Tokens this chat", formatTokens(chatTokens(this.transcript).total)))
          .when(usage.cost !== null, (el) => el.child(footnote("Cost this chat", `$${usage.cost.toFixed(2)}`))));
    return v_flex().w_full().px(18).pt(14).pb(10).gap(12).rounded_bl(22).rounded_br(22).bg(c.canvas)
      .border_b(1).border_color(c.hairline)
      .child(h_flex().items_center()
        .child(div().flex_1().text_size(15).font_semibold().text_color(c.text).child("Usage"))
        .child(div().id("usage-close").w(22).h(22).rounded(11).flex().items_center().justify_center()
          .bg(c.hairline).text_size(11).text_color(c.meta).cursor_pointer().hover((s) => s.opacity(0.8))
          .on_click((_e, cx) => this.setUsageOpen(false, cx)).child("✕")))
      .child(content)
      .when(Boolean(usage?.fiveHour), (el) => el.child(this.tokenBreakdown(c)))
      .child(h_flex().justify_center().pt(4).child(div().w(36).h(5).rounded(3).bg(c.faint)));
  }


  conversation(c, status) {
    const items = this.visibleItems();
    const total = this.transcript.items.length + this.pending.length + this.held.length;
    const hidden = Math.min(this.firstShown ?? 0, total);
    const later = total - hidden - items.length;
    const rows = items.map((item, index) => this.withRunFooter(c, this.row(c, item, items[index - 1], items[index + 1]), items, index, status))
      .map((row, index) => (this.foundId && items[index].id === this.foundId ? div().w_full().rounded(14).bg(`${c.amber}33`).child(row) : row));
    const laterRow = h_flex().id("later").justify_center().gap(6).py(8).text_size(12)
      .child(this.link(c, "show-later", `Show later messages (${later})`, (cx) => {
        this.lastShown = later > SHOWN_STEP ? this.lastShown + SHOWN_STEP : null;
        this.isPinned = false;
        cx.notify();
      }))
      .child(this.link(c, "back-to-latest", "Back to the latest", (cx) => { this.scrollToEnd(); cx.notify(); }));
    const earlier = h_flex().id("earlier").justify_center().py(8).text_size(12).text_color(c.blue).cursor_pointer()
      .on_click((_e, cx) => { this.firstShown = Math.max(0, (this.firstShown ?? 0) - SHOWN_STEP); this.isPinned = false; cx.notify(); })
      .child(`Show earlier messages (${hidden})`);
    const isBackgroundOnly = status === "working" && this.transcript.isTurnOver;
    const isTyping = status === "working" && !isBackgroundOnly;
    const hasCard = Boolean(this.currentRequest()) || this.hasScreenDialog();
    this.childCount = (this.error ? 1 : 0) + (hidden > 0 ? 1 : 0) + rows.length + (later > 0 ? 1 : 0) + (isTyping || isBackgroundOnly ? 1 : 0) + (hasCard ? 1 : 0) + 1;
    return v_flex().id("conversation").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll)
      .px(14).pt(8).pb(10)
      .on_scroll_wheel((_e, cx) => this.notePosition(cx))
      .when(hidden > 0, (el) => el.child(earlier))
      .children(rows)
      .when(later > 0, (el) => el.child(laterRow))
      .when(isTyping, (el) => el.child(this.typing(c)))
      .when(isBackgroundOnly, (el) => el.child(div().mt(6).text_size(12).text_color(c.meta).child("Claude's done · a background command is still running")))
      .when(hasCard, (el) => el.child(this.liveDialogCard(c, "chat")))
      .when(Boolean(this.error), (el) => el.child(v_flex().mt(10).gap(4).px(12).py(8).rounded(12).bg(c.amberWash)
        .text_color(c.text).text_size(12.5).child(this.error)
        .when(this.error.startsWith("Couldn't read the transcript"), (box) => box.child(h_flex().gap(4)
          .child(div().text_color(c.meta).child(machineOf(this.terminal) ? "The link to that Mac may be slow; it keeps trying." : "It keeps trying."))
          .child(this.link(c, "show-terminal", "Show the terminal meanwhile", () => this.toggleClaudeTerminal()))))))
      .child(div().h(1));
  }

  withRunFooter(c, element, items, index, status) {
    const item = items[index];
    const isRunEnd = this.isOurs(item) && !this.isOurs(items[index + 1]);
    const isLive = index === items.length - 1 && status === "working" && !this.transcript.isTurnOver;
    if (!isRunEnd || isLive) return element;
    let start = index;
    while (start > 0 && this.isOurs(items[start - 1])) start -= 1;
    const run = items.slice(start, index + 1);
    const tokens = runOutputTokens(this.transcript, run);
    const label = [clock(item.at), tokens ? `${formatTokens(tokens)} tokens` : ""].filter(Boolean).join(" · ");
    return v_flex().w_full().child(element).child(div().pl(12).pt(3).text_size(10.5).text_color(c.meta).child(label));
  }

  liveTokens() {
    const items = this.transcript.items;
    let start = items.length;
    while (start > 0 && this.isOurs(items[start - 1])) start -= 1;
    return runOutputTokens(this.transcript, items.slice(start));
  }

  row(c, item, previous, next) {
    if (item.kind === ItemKind.User) return this.mine(c, item, previous);
    if (item.kind === ItemKind.Bubble) return this.theirs(c, item, previous, next);
    if (item.kind === ItemKind.Steps) return this.steps(c, item, previous);
    if (item.kind === ItemKind.Agent) return this.agentBubble(c, item);
    return h_flex().justify_center().pt(10).pb(2)
      .child(div().max_w(this.bubbleWidth()).text_size(11.5).text_color(c.meta).child(item.text));
  }

  bubbleWidth() {
    return Math.max(240, this.size.width * BUBBLE_SHARE);
  }

  stamp(c, item, previous) {
    const isNewMoment = !previous || !previous.at || !item.at || Date.parse(item.at) - Date.parse(previous.at) > STAMP_GAP_MS;
    return isNewMoment && item.at
      ? h_flex().justify_center().pt(14).pb(6).child(div().text_size(11).font_medium().text_color(c.meta).child(clock(item.at)))
      : null;
  }

  // In a helper's window every "user" message came from the main Claude: the first is its task.
  fromParent(c, item) {
    const parent = modelOf(this.helper.parentModel).name;
    const tint = this.helperTint ?? c.blue;
    const isTask = this.transcript.items.find((i) => i.kind === ItemKind.User) === item;
    const text = item.text.replace(PASTE_TAG, "").trim();
    const lines = text.split("\n");
    const isLong = lines.length > TASK_PREVIEW_LINES;
    const isOpen = this.expanded.has(item.id);
    const shown = isLong && !isOpen ? `${lines.slice(0, TASK_PREVIEW_LINES).join("\n")}…` : text;
    return v_flex().id(`row-${item.id}`).w_full().pt(12).pb(2).child(v_flex().w_full().gap(6).px(12).py(10).rounded(14)
      .bg(c.canvas).border_1().border_color(`${tint}55`)
      .child(h_flex().gap(6).items_center()
        .child(svg(isTask ? "mods/claude-chat/icons/layers.svg" : "mods/claude-chat/icons/message-square.svg").size(12).text_color(tint))
        .child(div().flex_1().text_size(10.5).font_semibold().text_color(tint).child(isTask ? `TASK FROM ${parent.toUpperCase()}` : `MESSAGE FROM ${parent.toUpperCase()}`))
        .child(div().text_size(10.5).text_color(c.meta).child(clock(item.at))))
      .child(TextView.markdown(`task-${item.id}`, shown).selectable(true))
      .when(isLong, (el) => el.child(div().id(`task-more-${item.id}`).text_size(11.5).font_medium().text_color(tint).cursor_pointer()
        .on_click((_e, cx) => this.toggle(item.id, cx)).child(isOpen ? "Show less" : `Show all ${lines.length} lines`))));
  }

  mine(c, item, previous) {
    if (this.helper) return this.fromParent(c, item);
    if (this.answerIndex().answering.has(item.id)) return div();
    const plugin = item.isPending || item.isHeld ? null : parsePluginMessage(item.text);
    if (plugin) return this.pluginCard(c, item, plugin);
    const pasted = splitPastes(item.text);
    if (pasted) return this.pastedMessage(c, item, previous, pasted);
    const stamp = this.stamp(c, item, previous);
    const { quote, body } = splitReply(item.text);
    const isSettled = !item.isPending && !item.isHeld;
    const bubble = v_flex().max_w(this.bubbleWidth()).px(13).py(8).rounded(18).rounded_br(item.isPending ? 18 : 6)
      .bg(item.isHeld ? c.field : c.blue).text_color(item.isHeld ? c.text : MESSAGE_TEXT)
      .border_1().border_color(item.isHeld ? c.blueRing : c.blue).opacity(item.isPending ? 0.7 : 1)
      .children(body.split("\n").map((line) => div().child(line || " ")));
    return this.trackHover(v_flex().id(`row-${item.id}`).w_full().items_end().pt(stamp ? 0 : 10), item)
      .when(Boolean(stamp), (el) => el.child(stamp))
      .when(Boolean(quote), (el) => el.child(this.replyQuote(c, quote, true)))
      .child(h_flex().items_center().gap(4)
        .when(isSettled && !this.helper, (el) => el.child(this.pinButton(c, item)).child(this.copyButton(c, item)))
        .when(isSettled, (el) => el.child(this.replyButton(c, item))).child(bubble))
      .when(!item.isPending && !item.isHeld, (el) => el.child(div().pt(3).pr(4).text_size(10.5).text_color(c.meta).child(clock(item.at))))
      .when(Boolean(item.isPending) && !item.isFailed && !item.isMidTurn, (el) => el.child(div().pt(3).pr(4).text_size(11).text_color(c.meta).child(item.isRetrying ? "Sending… (slow link, still trying)" : "Sending…")))
      .when(Boolean(item.isPending) && !item.isFailed && Boolean(item.isMidTurn), (el) => el.child(h_flex().pt(4).pr(2).gap(2).text_size(11.5).items_center()
        .child(div().pr(4).text_color(c.meta).child("Claude reads it at its next step ·"))
        .child(this.link(c, `now-${item.id}`, "Interrupt and send now", (cx) => this.interrupt(cx)))))
      .when(Boolean(item.isHeld), (el) => el.child(h_flex().pt(4).pr(2).gap(2).text_size(11.5).items_center()
        .child(div().pr(4).text_color(c.meta).child("Waiting until done ·"))
        .child(this.link(c, `now-${item.id}`, "Send now", () => this.sendHeldNow(item.id)))
        .child(this.link(c, `edit-${item.id}`, "Edit", () => this.editHeld(item.id)))
        .child(this.link(c, `del-${item.id}`, "Delete", () => this.deleteHeld(item.id), c.red))))
      .when(Boolean(item.isFailed), (el) => el.child(h_flex().id(`retry-${item.id}`).pt(3).pr(4).gap(4).text_size(11).cursor_pointer()
        .on_click((_e, cx) => this.retry(item.id, cx))
        .child(div().text_color(c.red).child("Not delivered."))
        .child(div().text_color(c.blue).child("Try again"))));
  }

  link(c, id, label, action, color) {
    return div().id(id).px(5).py(1).rounded(6).text_color(color ?? c.blue).cursor_pointer()
      .hover((s) => s.bg(c.press)).on_click((_e, cx) => action(cx)).child(label);
  }

  isOurs(item) {
    return item?.kind === ItemKind.Bubble || item?.kind === ItemKind.Steps;
  }

  measureImages(cx) {
    for (const item of this.transcript.items) {
      const path = item.kind === ItemKind.Bubble ? item.text.trim().match(IMAGE_LINE)?.[2] : null;
      if (path && !this.imageSizes.has(path)) this.measureImage(path, cx);
    }
  }

  // GPUI's image() only loads files under Herdr's own folder, so anything elsewhere is copied in first.
  async localImagePath(path) {
    const root = `${appHome()}/`;
    if (path.startsWith(root)) return path.slice(root.length);
    const name = `${path.replace(/[^\w.-]+/g, "_").slice(-120)}`;
    const relative = `data/claude-chat/images/${name}`;
    await exec("sh", ["-c", 'mkdir -p "$(dirname "$2")" && cp -f "$1" "$2"', "copy", path, `${root}${relative}`]);
    return relative;
  }

  measureImage(path, cx) {
    this.imageSizes.set(path, null);
    cx.spawn(async (cx) => {
      const shown = await this.localImagePath(path).catch((error) => {
        console.log(`claude-chat: couldn't copy image ${path}: ${error}`);
        return null;
      });
      const result = await exec("sips", ["-g", "pixelWidth", "-g", "pixelHeight", path]);
      const width = Number(result.stdout.match(/pixelWidth:\s*(\d+)/)?.[1]);
      const height = Number(result.stdout.match(/pixelHeight:\s*(\d+)/)?.[1]);
      this.imageSizes.set(path, width && height && shown ? { width, height, shown } : { isMissing: true });
      cx.notify();
    });
  }

  openViewer(path) {
    const images = this.transcript.items
      .map((i) => (i.kind === ItemKind.Bubble ? i.text.trim().match(IMAGE_LINE) : null))
      .filter(Boolean)
      .map(([, alt, imagePath]) => ({ alt, path: imagePath, ...this.imageSizes.get(imagePath) }))
      .filter((img) => img.shown);
    const index = Math.max(0, images.findIndex((img) => img.path === path));
    openOverlay({ mod: "claude-chat-viewer", kind: "dialog", width: 0.92, height: 0.92, frame: "none", props: { images, index } });
  }

  picture(c, item) {
    const [, alt, path] = item.text.trim().match(IMAGE_LINE);
    const size = this.imageSizes.get(path);
    if (!size || size.isMissing) {
      return div().px(13).py(8).rounded(18).bg(c.theirs).text_size(12.5).text_color(c.meta).child(size?.isMissing ? `[missing image: ${alt || path}]` : "Loading image…");
    }
    const width = Math.min(this.bubbleWidth(), size.width / 2);
    return div().id(`pic-${item.id}`).rounded(18).overflow_hidden().border_1().border_color(c.hairline).cursor_pointer()
      .on_click(() => this.openViewer(path))
      .child(image(size.shown).w(width).h((width * size.height) / size.width));
  }

  replyQuote(c, quote, isMine) {
    return h_flex().max_w(this.bubbleWidth()).gap(6).pb(3).px(isMine ? 4 : 12).items_center()
      .child(svg("mods/claude-chat/icons/reply.svg").size(11).text_color(c.faint))
      .child(div().min_w(0).truncate().text_size(11.5).text_color(c.meta).child(quote));
  }

  replyButton(c, item) {
    const isShown = this.hoveredId === item.id && !this.helper;
    return div().id(`reply-${item.id}`).flex_none().w(24).h(24).rounded(12).flex().items_center().justify_center()
      .cursor_pointer().opacity(isShown ? 1 : 0).hover((s) => s.bg(c.press)).tooltip("Reply to this")
      .on_click((_e, cx) => {
        this.replyTo = { id: item.id, snippet: snippetOf(item.text), who: item.kind === ItemKind.User ? "your message" : this.currentModel().name };
        this.draft.focus();
        cx.notify();
      })
      .child(svg("mods/claude-chat/icons/reply.svg").size(13).text_color(c.meta));
  }

  trackHover(el, item) {
    return el.on_hover((isHovered, cx) => {
      const next = isHovered ? item.id : this.hoveredId === item.id ? null : this.hoveredId;
      if (next !== this.hoveredId) { this.hoveredId = next; cx.notify(); }
    });
  }

  copyCodeButton(c, item) {
    const isCopied = this.copiedId === item.id;
    const code = [...item.text.matchAll(CODE_FENCE)].map((m) => m[1].replace(/\n$/, "")).join("\n\n");
    return h_flex().id(`copy-code-${item.id}`).ml(8).mt(3).gap(4).items_center().px(6).py(2).rounded(8)
      .cursor_pointer().hover((s) => s.bg(c.press))
      .tooltip("Copy the code")
      .on_click((_e, cx) => {
        cx.write_to_clipboard(code);
        this.copiedId = item.id;
        cx.notify();
        cx.timer.after(COPIED_MS, (cx) => { if (this.copiedId === item.id) { this.copiedId = null; cx.notify(); } });
      })
      .child(svg(`mods/claude-chat/icons/${isCopied ? "check" : "copy"}.svg`).size(12).text_color(isCopied ? c.teal : c.meta))
      .child(div().text_size(11).text_color(isCopied ? c.teal : c.meta).child(isCopied ? "Copied" : "Copy"));
  }

  theirs(c, item, previous, next) {
    const startsRun = !this.isOurs(previous);
    const isFirstBubble = previous?.kind !== ItemKind.Bubble;
    const isLastBubble = next?.kind !== ItemKind.Bubble;
    const model = modelOf(item.model);
    const { quote, body, isImportant, pin, isQuestion, options, isProgress, isDone, isAside } = splitMarkers(item.text);
    if (isProgress && this.isSuperseded(item)) return this.foldedProgress(c, item, body);
    const { updates } = splitMarkers(item.text);
    if (updates.length > 0 && !body) return this.updateLine(c, item, updates);
    const { settles } = splitMarkers(item.text);
    if (settles.length > 0 && !body) return this.settledLine(c, item, settles);
    const question = isQuestion ? this.questionState(item) : null;
    const { card, status, draftTo } = splitMarkers(item.text);
    const done = isDone && !card && !status ? parseDone(body) : null;
    const bubble = card ? this.findingsCard(c, item, { title: card, body, options, question })
      : done ? this.doneCard(c, item, done, { options, question })
      : status ? this.statusCard(c, item, status, body)
      : draftTo ? this.draftCard(c, item, draftTo, body)
      : IMAGE_LINE.test(item.text.trim()) ? this.picture(c, item)
      : div().max_w(this.bubbleWidth()).px(13).py(isProgress || isAside ? 6 : 8).rounded(18)
        .rounded_tl(isFirstBubble && !quote ? 18 : 6).rounded_bl(isLastBubble ? 18 : 6)
        .bg(isImportant ? c.important : isAside || isProgress ? c.canvas : this.helper ? `${this.helperTint ?? c.blue}24` : c.theirs).text_color(c.text)
        .when(isAside || isProgress, (el) => el.border_1().border_color(c.hairline).opacity(0.75))
        .when(Boolean(question) && !question?.isAnswered, (el) => el.border_2().border_color(c.blue))
        .child(TextView.markdown(`md-${item.id}`, linkTickets(body, this.ticketConfig())).selectable(true));
    const tag = (icon, color, label) => h_flex().gap(4).items_center().px(12).pb(3)
      .child(svg(icon).size(11).text_color(color))
      .child(div().text_size(10.5).font_semibold().text_color(color).child(label));
    return this.trackHover(v_flex().id(`row-${item.id}`).w_full().items_start().pt(isFirstBubble ? (startsRun ? 12 : 6) : (quote ? 8 : 2)), item)
      .when(startsRun, (el) => el.child(div().pl(12).pb(3).text_size(11).font_medium().text_color(model.color).child(model.name)))
      .when(Boolean(quote), (el) => el.child(this.replyQuote(c, quote, false)))
      .when(isImportant, (el) => el.child(tag("mods/claude-chat/icons/alert.svg", c.amber, "Important")))
      .when(Boolean(pin), (el) => el.child(tag("mods/claude-chat/icons/pin.svg", c.blue, `Pinned · ${pin}`)))
      .when(Boolean(question), (el) => el.child(tag("mods/claude-chat/icons/question.svg", question.isAnswered ? c.meta : c.blue,
        question.isAnswered ? "Answered" : "Waiting on you")))
      .when(isDone && !done, (el) => el.child(tag("mods/claude-chat/icons/check.svg", c.green, "Done")))
      .when(isProgress, (el) => el.child(tag("mods/claude-chat/icons/layers.svg", c.meta, "Working on it")))
      .child(h_flex().items_center().gap(4).child(bubble).child(this.replyButton(c, item))
        .when(!this.helper, (el) => el.child(this.copyButton(c, item)).child(this.pinButton(c, item)))
        .when(!card && !isProgress && !this.helper, (el) => el.child(this.explainButton(c, item))))
      .when(!card && !done && Boolean(question) && (options.length > 0 || !question.isAnswered), (el) => el.child(this.optionButtons(c, item, options, question.isAnswered,
        question.answer ? splitReply(question.answer.text).body.trim() : null)))
      .when(!card && !done && Boolean(question?.answer) && !options.includes(splitReply(question?.answer?.text ?? "").body.trim()),
        (el) => el.child(this.answerBubble(c, question.answer)))
      .when(item.text.includes("```"), (el) => el.child(this.copyCodeButton(c, item)));
  }

  // Picks sent with the card's button start with its action label; any other reply leaves the suggested ticks as they were.
  // Updates after a card, up to the next card, belong to it; the latest update for a row wins.
  cardStatuses(item) {
    const items = this.transcript.items;
    if (this.statusCache?.count !== items.length) this.statusCache = { count: items.length, byId: new Map() };
    const cached = this.statusCache.byId.get(item.id);
    if (cached) return cached;
    const statuses = new Map();
    this.statusCache.byId.set(item.id, statuses);
    for (const next of items.slice(items.indexOf(item) + 1)) {
      if (next.kind !== ItemKind.Bubble) continue;
      const marks = splitMarkers(next.text);
      if (marks.card) break;
      marks.updates.forEach((u) => statuses.set(u.number, u));
    }
    return statuses;
  }

  updateLine(c, item, updates) {
    const card = [...this.transcript.items.slice(0, this.transcript.items.indexOf(item))].reverse()
      .find((i) => i.kind === ItemKind.Bubble && splitMarkers(i.text).card);
    const titles = card ? new Map(parseFindings(splitMarkers(card.text).body).findings.map((f) => [f.number, f.title])) : new Map();
    const text = updates.map((u) => `${titles.get(u.number) ?? `#${u.number}`}: ${STATUS_LABELS[u.status]}${u.note ? ` (${u.note})` : ""}`).join(" · ");
    return h_flex().id(`row-${item.id}`).w_full().pl(12).pt(2).gap(5).items_center()
      .child(svg("mods/claude-chat/icons/list-checks.svg").size(11).text_color(c.faint))
      .child(div().max_w(this.bubbleWidth()).truncate().text_size(11).text_color(c.meta).child(text));
  }

  settledLine(c, item, settles) {
    return h_flex().id(`row-${item.id}`).w_full().pl(12).pt(2).gap(5).items_center()
      .child(svg("mods/claude-chat/icons/check.svg").size(11).text_color(c.faint))
      .child(div().max_w(this.bubbleWidth()).truncate().text_size(11).text_color(c.meta).child(`Settled: ${settles.join(" · ")}`));
  }

  findingsPicks(item, findings, question, action) {
    const answer = question?.answer ? splitReply(question.answer.text).body.trim() : null;
    if (answer?.startsWith(`${action}:`)) return pickedNumbers(answer);
    this.picks ??= new Map();
    if (!this.picks.has(item.id)) this.picks.set(item.id, new Set(findings.filter((f) => f.isSuggested).map((f) => f.number)));
    return this.picks.get(item.id);
  }

  togglePick(item, number, cx) {
    const picks = this.picks.get(item.id);
    if (picks.has(number)) picks.delete(number);
    else picks.add(number);
    cx.notify();
  }

  // Height can only animate between numbers, so the content is always laid out, measured, and clipped to 0 when shut.
  folding(id, isOpen, content) {
    this.foldHeights ??= new Map();
    const height = this.foldHeights.get(id) ?? 0;
    return div().w_full().overflow_hidden().h(isOpen ? height : 0).opacity(isOpen ? 1 : 0)
      .spring("height", FOLD_SPRING).transition("opacity", FOLD_MOTION)
      .child(content.flex_none().on_size_change((size, cx) => {
        if (Math.abs(size.height - (this.foldHeights.get(id) ?? 0)) < 0.5) return;
        this.foldHeights.set(id, size.height);
        cx.notify();
      }));
  }

  // Laid out like an iOS inset-grouped list: round Reminders-style ticks, two-line cells, a full-width action.
  findingsCard(c, item, { title, body, options, question, isInSheet }) {
    const { intro, findings } = parseFindings(body);
    const isAnswered = Boolean(question?.isAnswered);
    const [action = "Go ahead with these", ...others] = options;
    const answerBody = question?.answer ? splitReply(question.answer.text).body.trim() : null;
    const isPickedByButton = Boolean(answerBody?.startsWith(`${action}:`));
    const picks = this.findingsPicks(item, findings, question, action);
    const statuses = this.cardStatuses(item);
    const doneCount = [...statuses.values()].filter((u) => u.status === "done").length;
    const statusColor = { done: c.green, working: c.blue, skipped: c.meta };
    const statusBadge = (u) => h_flex().flex_none().gap(4).items_center()
      .when(u.status === "done", (el) => el.child(svg("mods/claude-chat/icons/check.svg").size(11).text_color(c.green)))
      .when(u.status === "working", (el) => el.child(div().size(7).rounded(4).bg(c.blue)))
      .child(div().text_size(11.5).font_medium().text_color(statusColor[u.status]).child(STATUS_LABELS[u.status]));
    const key = isInSheet ? `sheet-${item.id}` : item.id;
    const count = findings.filter((f) => picks.has(f.number)).length;
    const tagColor = (tag) => ({ [TagTone.Seen]: c.green, [TagTone.Code]: c.amber, [TagTone.Plain]: c.faint })[tagTone(tag)];
    const tagLine = (finding) => h_flex().gap(10).items_center().children(finding.tags.map((tag) => h_flex().gap(4).items_center()
      .child(div().size(6).rounded(3).bg(tagColor(tag)))
      .child(div().text_size(11.5).text_color(c.meta).child(tag))));
    // Before sending, a tick is a choice; after, it shows where that item stands.
    const tick = (finding) => {
      const isPicked = picks.has(finding.number);
      const status = statuses.get(finding.number)?.status;
      const base = div().id(`pick-${key}-${finding.number}`).flex_none().mt(1).size(22).rounded(11).flex().items_center().justify_center();
      if (!isAnswered) {
        return base.cursor_pointer().on_click((_e, cx) => this.togglePick(item, finding.number, cx))
          .when(isPicked, (el) => el.bg(c.blue).child(svg("mods/claude-chat/icons/check.svg").size(13).text_color(MESSAGE_TEXT)))
          .when(!isPicked, (el) => el.border_2().border_color(c.fieldBorder));
      }
      if (status === "done") return base.bg(c.green).child(svg("mods/claude-chat/icons/check.svg").size(13).text_color(MESSAGE_TEXT));
      if (status === "working") return base.border_2().border_color(c.blue)
        .child(div().size(8).rounded(4).bg(c.blue).loop("opacity", { from: 0.35, to: 1, period: 1400 }));
      if (status === "skipped") return base.bg(c.ringTrack).child(div().w(9).h(2).rounded(1).bg(c.meta));
      return base.border_2().border_color(c.fieldBorder).when(!isPicked, (el) => el.opacity(0.4));
    };
    const section = (label, text) => v_flex().gap(2)
      .child(div().text_size(11.5).font_semibold().text_color(c.meta).child(label))
      .child(div().text_size(13.5).text_color(c.text).child(TextView.markdown(`fd-${key}-${label}-${text.length}`, text).selectable(true)));
    const row = (finding, index) => {
      const rowId = `${item.id}#${finding.number}`;
      const isOpen = this.expanded.has(rowId);
      const hasDetail = Boolean(finding.wrong || finding.fix || finding.extra.length);
      const preview = finding.fix || finding.wrong;
      return v_flex().w_full()
        .when(index > 0, (el) => el.child(div().ml(50).h(1).bg(c.hairline)))
        .child(h_flex().w_full().gap(14).items_start().pl(14).pr(12).py(isInSheet && !isOpen ? 8 : 10)
          .child(tick(finding))
          .child(v_flex().id(`row-open-${key}-${finding.number}`).flex_1().min_w(0).gap(3)
            .when(hasDetail, (el) => el.cursor_pointer().on_click((_e, cx) => this.toggle(rowId, cx)))
            .child(h_flex().gap(8).items_center()
              .child(div().flex_1().min_w(0).text_size(14).font_medium().text_color(isAnswered && !picks.has(finding.number) ? c.meta : c.text)
                .when(statuses.get(finding.number)?.status === "done", (el) => el.line_through()).child(finding.title))
              .when(statuses.has(finding.number), (el) => el.child(statusBadge(statuses.get(finding.number))))
              .when(hasDetail, (el) => el.child(svg(`mods/claude-chat/icons/chevron-${isOpen ? "down" : "right"}.svg`).flex_none().size(13).text_color(c.faint))))
            .when(Boolean(statuses.get(finding.number)?.note), (el) => el.child(div().text_size(12.5).text_color(c.meta).child(statuses.get(finding.number).note)))
            .when(!isInSheet && Boolean(preview), (el) => el.child(div().min_w(0).overflow_hidden()
              .h(isOpen ? 0 : PREVIEW_LINE_HEIGHT).opacity(isOpen ? 0 : 1)
              .transition("height", FOLD_MOTION).transition("opacity", FOLD_MOTION)
              .child(div().truncate().text_size(12.5).text_color(c.meta).child(preview))))
            .when(!isInSheet && finding.tags.length > 0, (el) => el.child(tagLine(finding)))
            .when(hasDetail, (el) => el.child(this.folding(`${key}#${finding.number}`, isOpen, v_flex().gap(10).pt(6)
              .when(Boolean(finding.wrong), (el) => el.child(section("What's wrong", finding.wrong)))
              .when(Boolean(finding.fix), (el) => el.child(section("What I'd do", finding.fix)))
              .when(finding.extra.length > 0, (el) => el.child(div().text_size(13.5).text_color(c.text)
                .child(TextView.markdown(`fx-${key}-${finding.number}`, finding.extra.join("\n"))))))))));
    };
    const verb = /\s+these$/i.test(action) ? action.replace(/\s+these$/i, "") : null;
    const actionLabel = verb ? `${verb} ${count} ${count === 1 ? "Item" : "Items"}` : `${action} (${count})`;
    const textButton = (id, label, onClick) => div().id(id).px(6).py(2).rounded(6).text_size(13).text_color(c.blue)
      .cursor_pointer().hover((s) => s.opacity(0.7)).on_click((_e, cx) => onClick(cx)).child(label);
    const footer = isAnswered
      ? h_flex().justify_center().gap(6).items_center().py(10)
        .child(svg("mods/claude-chat/icons/check.svg").size(12).text_color(c.green))
        .child(div().text_size(12.5).text_color(c.meta).child(isPickedByButton ? `Sent · ${count} of ${findings.length} picked` : question?.answer ? "You replied" : "Answered"))
      : v_flex().gap(4).px(8).pt(8).pb(6)
        .child(div().id(`card-go-${key}`).w_full().h(40).rounded(12).flex().items_center().justify_center()
          .text_size(14).font_semibold().bg(count > 0 ? c.blue : c.press).text_color(count > 0 ? MESSAGE_TEXT : c.meta)
          .when(count > 0, (el) => el.cursor_pointer().hover((s) => s.opacity(0.9))
            .on_click((_e, cx) => this.answer(item, answerText(action, findings, picks), cx)))
          .child(actionLabel))
        .child(h_flex().justify_center().gap(14)
          .children(others.map((label, index) => textButton(`card-opt-${key}-${index}`, label, (cx) => this.answer(item, label, cx))))
          .child(textButton(`card-own-${key}`, "Something else…", (cx) => this.customAnswer(item, cx)))
          .when(Boolean(isInSheet), (el) => el.child(textButton(`card-done-${key}`, "Mark answered", (cx) => this.dismissQuestion(item.id, cx)))));
    return (isInSheet ? v_flex().w_full() : v_flex().w(Math.min(this.bubbleWidth(), FINDINGS_CARD_WIDTH))).rounded(20).overflow_hidden().bg(c.theirs)
      .child(h_flex().gap(10).items_center().px(14).pt(12).pb(intro ? 6 : 10)
        .child(div().flex_none().size(30).rounded(15).bg(c.blue).flex().items_center().justify_center()
          .child(svg("mods/claude-chat/icons/list-checks.svg").size(16).text_color(MESSAGE_TEXT)))
        .child(v_flex().min_w(0)
          .child(div().text_size(15).font_semibold().text_color(c.text).child(title))
          .child(div().text_size(12).text_color(c.meta).child([statuses.size > 0 ? `${doneCount} of ${count || findings.length} done` : isAnswered ? `${findings.length} items` : `${count} of ${findings.length} selected`, isInSheet ? clock(item.at) : null].filter(Boolean).join(" · ")))))
      .when(Boolean(intro), (el) => el.child(div().px(14).pb(10).text_size(13.5).text_color(c.text).child(TextView.markdown(`fi-${key}`, intro).selectable(true))))
      .child(v_flex().mx(6).rounded(14).overflow_hidden().bg(c.field).children(findings.map(row)))
      .child(footer);
  }

  hoverButton(c, { id, icon, tip, isActive, onClick }) {
    const isShown = this.hoveredId === id.item || isActive;
    return div().id(`${id.kind}-${id.item}`).flex_none().w(24).h(24).rounded(12).flex().items_center().justify_center()
      .cursor_pointer().opacity(isShown ? 1 : 0).hover((s) => s.bg(c.press)).tooltip(tip)
      .on_click((_e, cx) => onClick(cx))
      .child(svg(icon).size(13).text_color(isActive ? c.blue : c.meta));
  }

  copyButton(c, item) {
    const isCopied = this.copiedId === item.id;
    return this.hoverButton(c, { id: { kind: "copy", item: item.id }, icon: `mods/claude-chat/icons/${isCopied ? "check" : "copy"}.svg`,
      tip: isCopied ? "Copied" : "Copy", isActive: isCopied, onClick: (cx) => {
        cx.write_to_clipboard(splitMarkers(item.text).body.trim());
        this.copiedId = item.id;
        cx.notify();
        cx.timer.after(COPIED_MS, (cx) => { if (this.copiedId === item.id) { this.copiedId = null; cx.notify(); } });
      } });
  }

  pinButton(c, item) {
    const isPinned = this.isItemPinned(item.id);
    return this.hoverButton(c, { id: { kind: "pin", item: item.id }, icon: "mods/claude-chat/icons/pin.svg",
      tip: isPinned ? "Unpin" : "Pin", isActive: isPinned && this.hoveredId === item.id, onClick: (cx) => this.togglePin(item.id, cx) });
  }

  explainButton(c, item) {
    const isShown = this.hoveredId === item.id;
    return div().id(`explain-${item.id}`).flex_none().w(24).h(24).rounded(12).flex().items_center().justify_center()
      .cursor_pointer().opacity(isShown ? 1 : 0).hover((s) => s.bg(c.press)).tooltip("Explain this more simply")
      .on_click((_e, cx) => this.sendOrHold(`> ↩ ${snippetOf(item.text)}\n${EXPLAIN_PROMPT}`, cx))
      .child(svg("mods/claude-chat/icons/lightbulb.svg").size(13).text_color(c.meta));
  }

  cardShell(c, { icon, tint, title, subtitle }) {
    return v_flex().w(Math.min(this.bubbleWidth(), FINDINGS_CARD_WIDTH)).rounded(20).overflow_hidden().bg(c.theirs)
      .child(h_flex().gap(10).items_center().px(14).pt(12).pb(10)
        .child(div().flex_none().size(30).rounded(15).bg(tint).flex().items_center().justify_center()
          .child(svg(icon).size(16).text_color(MESSAGE_TEXT)))
        .child(v_flex().min_w(0)
          .child(div().truncate().text_size(15).font_semibold().text_color(c.text).child(title))
          .when(Boolean(subtitle), (el) => el.child(div().text_size(12).text_color(c.meta).child(subtitle)))));
  }

  doneChips(c, done) {
    const chip = (label, isChecked) => h_flex().gap(4).items_center().px(8).py(2).rounded(9)
      .bg(isChecked === false ? c.amberWash : c.field).border_1().border_color(isChecked === false ? c.important : c.hairline)
      .child(div().text_size(11.5).font_semibold().text_color(isChecked === false ? c.amber : c.green).child(isChecked === false ? "–" : "✓"))
      .child(div().text_size(11.5).text_color(c.text).child(label));
    const shipped = (label) => div().px(8).py(2).rounded(9).bg(c.field).border_1().border_color(c.hairline)
      .text_size(11.5).text_color(c.meta).child(label);
    return [...done.checked.map((l) => chip(l, true)), ...done.unchecked.map((l) => chip(`Not tried: ${l}`, false)), ...done.shipped.map(shipped)];
  }

  doneCard(c, item, done, { options, question }) {
    const markdown = (key, text) => TextView.markdown(`dn-${item.id}-${key}`, linkTickets(text, this.ticketConfig())).selectable(true);
    const answer = question?.answer ? splitReply(question.answer.text).body.trim() : null;
    const isChecked = Boolean(done.check) && Boolean(question?.isAnswered);
    const chips = this.doneChips(c, done);
    const checkRow = done.check
      ? v_flex().mx(12).mb(8).px(11).py(8).rounded(12).border_2().border_color(isChecked ? c.hairline : c.blue)
        .child(h_flex().gap(8).items_start()
          .child(div().flex_none().pt(1).text_size(10.5).font_semibold().text_color(isChecked ? c.green : c.blue).child(isChecked ? "YOU CHECKED" : "YOUR CHECK"))
          .child(div().flex_1().min_w(0).text_size(13.5).text_color(c.text).child(markdown("chk", done.check))))
        .when(options.length > 0 || !isChecked, (el) => el.child(this.optionButtons(c, item, options, isChecked, answer)))
        .when(isChecked && !options.includes(answer ?? ""), (el) => el.child(div().pt(4).text_size(13).text_color(c.text).child(`You: ${answer ?? "answered"}`)))
      : null;
    const check = (size, tint) => div().flex_none().size(size).rounded(size / 2).bg(tint).flex().items_center().justify_center()
      .child(svg("mods/claude-chat/icons/check.svg").size(size * 0.6).text_color(MESSAGE_TEXT));
    if (done.kind === DoneKind.Line && !checkRow) {
      return h_flex().max_w(this.bubbleWidth()).flex_wrap().gap(6).items_center().px(12).py(8).rounded(18).bg(c.theirs)
        .child(check(18, c.green))
        .child(div().text_size(13.5).text_color(c.text).child(markdown("t", done.title)))
        .children(chips);
    }
    const tint = done.kind === DoneKind.Fix ? c.blue : c.green;
    const head = h_flex().gap(10).items_start().px(14).pt(12).pb(8)
      .child(check(24, tint))
      .child(v_flex().min_w(0).flex_1()
        .child(div().text_size(15).font_semibold().text_color(c.text).child(markdown("t", done.title)))
        .when(Boolean(done.subtitle), (el) => el.child(div().text_size(12.5).text_color(c.meta).child(markdown("s", done.subtitle)))));
    const label = (text, color) => div().flex_none().w(46).pt(2).text_size(10.5).font_semibold().text_color(color).child(text.toUpperCase());
    const flowRow = (key, text, color) => h_flex().gap(8).items_start().child(label(key, color))
      .child(div().flex_1().min_w(0).text_size(13.5).text_color(c.text).child(markdown(key, text)));
    const flow = [["Was", done.was, c.meta], ["Why", done.why, c.meta], ["Now", done.now, c.green]].filter(([, text]) => Boolean(text));
    const askRow = (ask, index) => h_flex().gap(9).items_start().px(14).py(9)
      .when(index > 0, (el) => el.border_t_1().border_color(c.hairline))
      .child(check(18, c.green))
      .child(v_flex().flex_1().min_w(0).gap(2)
        .child(div().pl(7).border_l_2().border_color(c.faint).text_size(12).text_color(c.meta).child(ask.quote))
        .child(div().text_size(13.5).text_color(c.text).child(markdown(`a${index}`, ask.answer || "Done"))));
    return v_flex().w(Math.min(this.bubbleWidth(), FINDINGS_CARD_WIDTH)).rounded(20).overflow_hidden().bg(c.theirs)
      .child(head)
      .when(Boolean(done.try), (el) => el.child(h_flex().mx(12).mb(8).gap(8).items_start().px(11).py(7).rounded(12).bg(`${c.blue}1A`)
        .child(div().flex_none().pt(1).text_size(10.5).font_semibold().text_color(c.blue).child("TRY"))
        .child(div().flex_1().min_w(0).text_size(13).text_color(c.text).child(markdown("try", done.try)))))
      .when(flow.length > 0, (el) => el.child(v_flex().gap(6).px(14).pb(10).children(flow.map(([key, text, color]) => flowRow(key, text, color)))))
      .when(done.bullets.length > 0, (el) => el.child(div().px(14).pb(8).text_size(13.5).text_color(c.text)
        .child(markdown("b", done.bullets.map((b) => `- ${b}`).join("\n")))))
      .when(done.asks.length > 0, (el) => el.child(v_flex().mx(6).mb(6).rounded(14).overflow_hidden().bg(c.field).children(done.asks.map(askRow))))
      .when(done.notes.length > 0, (el) => el.child(div().px(14).pb(8).text_size(13).text_color(c.text).child(markdown("n", done.notes.join("\n\n")))))
      .when(Boolean(checkRow), (el) => el.child(checkRow))
      .when(chips.length > 0, (el) => el.child(h_flex().flex_wrap().gap(6).px(12).py(8).border_t_1().border_color(c.hairline).bg(c.header).children(chips)));
  }

  statusCard(c, item, title, body) {
    const { intro, sections } = parseStatus(body);
    const tones = { "Where we are": c.blue, "What's next": c.teal, "Waiting on you": c.amber };
    const section = (s, index) => v_flex().gap(3).px(14).py(10)
      .when(index > 0, (el) => el.border_t_1().border_color(c.hairline))
      .child(h_flex().gap(6).items_center()
        .child(div().size(7).rounded(4).bg(tones[s.label] ?? c.meta))
        .child(div().text_size(11.5).font_semibold().text_color(c.meta).child(s.label)))
      .child(div().text_size(13.5).text_color(c.text).child(TextView.markdown(`st-${item.id}-${index}`, linkTickets(s.text || "Nothing right now.", this.ticketConfig())).selectable(true)));
    return this.cardShell(c, { icon: "mods/claude-chat/icons/compass.svg", tint: c.teal, title, subtitle: clock(item.at) })
      .when(Boolean(intro), (el) => el.child(div().px(14).pb(10).text_size(13.5).text_color(c.text).child(TextView.markdown(`sti-${item.id}`, intro).selectable(true))))
      .child(v_flex().mx(6).mb(6).rounded(14).overflow_hidden().bg(c.field).children(sections.map(section)));
  }

  draftEditsKey() {
    return `claude-chat.draft-edits.${this.terminal}`;
  }

  draftText(item, body) {
    return (shared(this.draftEditsKey()) ?? {})[item.id] ?? body;
  }

  // The box is made in the click handler, since text states can't be created while drawing.
  startDraftEdit(item, body, cx) {
    this.draftEditors ??= new Map();
    if (!this.draftEditors.has(item.id)) {
      const editor = TextareaState.new({ value: this.draftText(item, body) });
      editor.set_auto_grow(2, DRAFT_EDIT_MAX_ROWS);
      editor.on("change", () => setShared(this.draftEditsKey(), { ...(shared(this.draftEditsKey()) ?? {}), [item.id]: editor.value() }));
      this.draftEditors.set(item.id, editor);
    }
    this.editingDraftId = item.id;
    cx.notify();
    cx.timer.after(16, () => this.draftEditors.get(item.id)?.focus());
  }

  finishDraftEdit(cx) {
    this.editingDraftId = null;
    cx.notify();
  }

  draftCard(c, item, to, body) {
    const isEditing = this.editingDraftId === item.id;
    const text = this.draftText(item, body);
    const isEdited = text !== body;
    const isCopied = this.copiedId === `draft-${item.id}`;
    const action = (id, label, onClick, isPrimary) => div().id(id).flex_1().h(36).rounded(11).flex().items_center().justify_center()
      .text_size(13.5).font_semibold().cursor_pointer().bg(isPrimary ? c.blue : c.field).text_color(isPrimary ? MESSAGE_TEXT : c.blue)
      .hover((s) => s.opacity(0.85)).on_click((_e, cx) => onClick(cx)).child(label);
    const sendText = isEdited
      ? `> ↩ ${snippetOf(item.text)}\nSend this to ${to} in Slack, exactly as written here:\n\n${text}`
      : `> ↩ ${snippetOf(item.text)}\nSend this draft to ${to} in Slack, as written.`;
    const panel = isEditing
      ? div().mx(6).px(8).py(6).rounded(14).bg(c.field).border_1().border_color(c.blueRing)
        .child(Textarea.new(this.draftEditors.get(item.id)).w_full().text_size(13.5).text_color(c.text))
      : div().id(`draft-body-${item.id}`).mx(6).px(12).py(10).rounded(14).bg(c.field).text_size(13.5).text_color(c.text)
        .cursor_text().tooltip("Click to edit").on_click((_e, cx) => this.startDraftEdit(item, body, cx))
        .child(TextView.markdown(`dr-${item.id}-${text.length}`, text));
    return this.cardShell(c, { icon: "mods/claude-chat/icons/mail.svg", tint: c.purple, title: `Draft to ${to}`,
      subtitle: isEditing ? "Editing" : isEdited ? "Edited by you · nothing is sent until you say so" : "Click the text to edit · nothing is sent until you say so" })
      .child(panel)
      .child(h_flex().gap(8).p(8)
        .when(isEditing, (el) => el.child(action(`draft-done-${item.id}`, "Done", (cx) => this.finishDraftEdit(cx), false)))
        .when(!isEditing, (el) => el.child(action(`draft-copy-${item.id}`, isCopied ? "Copied" : "Copy", (cx) => {
          cx.write_to_clipboard(this.draftText(item, body));
          this.copiedId = `draft-${item.id}`;
          cx.notify();
          cx.timer.after(COPIED_MS, (cx) => { if (this.copiedId === `draft-${item.id}`) { this.copiedId = null; cx.notify(); } });
        }, false)))
        .child(action(`draft-send-${item.id}`, "Send in Slack", (cx) => {
          this.editingDraftId = null;
          this.sendOrHold(sendText, cx);
        }, true)));
  }

  pluginCard(c, item, plugin) {
    const question = this.questionState(item);
    const picked = question.answer ? splitReply(question.answer.text).body.trim() : null;
    return v_flex().id(`row-${item.id}`).w_full().items_start().pt(12)
      .child(h_flex().pl(12).pb(3).gap(5).items_center()
        .child(svg("mods/claude-chat/icons/puzzle.svg").size(11).text_color(c.purple))
        .child(div().text_size(11).font_medium().text_color(c.purple).child(`${plugin.plugin} plugin`))
        .child(div().text_size(10.5).text_color(c.meta).child(`· ${clock(item.at)}`)))
      .child(div().max_w(this.bubbleWidth()).px(13).py(8).rounded(18).rounded_tl(6).bg(`${c.purple}1A`)
        .border_1().border_color(question.isAnswered ? c.hairline : `${c.purple}55`)
        .child(TextView.markdown(`plg-${item.id}`, linkTickets(plugin.body, this.ticketConfig())).selectable(true)))
      .child(this.optionButtons(c, item, PLUGIN_OPTIONS, question.isAnswered, picked));
  }

  pastedMessage(c, item, previous, pasted) {
    const stamp = this.stamp(c, item, previous);
    const label = pasted.from ? `From ${pasted.from}` : "Pasted";
    const quoteCard = (text, index) => {
      const id = `${item.id}#paste${index}`;
      const isOpen = this.expanded.has(id);
      const lines = text.split("\n");
      const isLong = lines.length > PASTE_PREVIEW_LINES || text.length > PASTE_PREVIEW_CHARS;
      const shown = isLong && !isOpen ? `${lines.slice(0, PASTE_PREVIEW_LINES).join("\n").slice(0, PASTE_PREVIEW_CHARS)}…` : text;
      return v_flex().id(`paste-${id}`).max_w(this.bubbleWidth()).gap(4).px(12).py(8).rounded(14).bg(c.theirs)
        .border_l_2().border_color(c.purple)
        .child(h_flex().gap(5).items_center()
          .child(svg("mods/claude-chat/icons/quote-out.svg").size(11).text_color(c.purple))
          .child(div().text_size(11).font_semibold().text_color(c.purple).child(label)))
        .child(div().text_size(13).text_color(c.text).child(TextView.markdown(`pst-${id}-${isOpen}`, shown).selectable(true)))
        .when(isLong, (el) => el.child(div().text_size(11.5).text_color(c.blue).cursor_pointer()
          .on_click((_e, cx) => this.toggle(id, cx)).child(isOpen ? "Show less" : "Show all")));
    };
    return this.trackHover(v_flex().id(`row-${item.id}`).w_full().items_end().gap(4).pt(stamp ? 0 : 10), item)
      .when(Boolean(stamp), (el) => el.child(stamp))
      .when(Boolean(pasted.own), (el) => el.child(h_flex().items_center().gap(4).child(this.replyButton(c, item))
        .child(div().max_w(this.bubbleWidth()).px(13).py(8).rounded(18).rounded_br(6).bg(c.blue).text_color(MESSAGE_TEXT)
          .children(pasted.own.split("\n").map((line) => div().child(line || " "))))))
      .children(pasted.pastes.map(quoteCard))
      .child(div().pt(1).pr(4).text_size(10.5).text_color(c.meta).child(clock(item.at)));
  }

  // Another agent talking to this session, e.g. a helper's report: its own color and name, never your blue.
  agentBubble(c, item) {
    const helper = this.helpers().find((h) => h.agentId === item.agentId);
    const model = modelOf(helper?.model);
    const tint = helper ? model.color : c.purple;
    const who = helper ? `${model.name} helper · ${helper.description}` : "Another Claude";
    const body = item.text.split(/\n\s*\n/).map((part) => splitMarkers(part.trim()).body).filter(Boolean).join("\n\n");
    return v_flex().id(`row-${item.id}`).w_full().items_start().pt(12)
      .child(h_flex().pl(12).pb(3).gap(5).items_center()
        .child(svg("mods/claude-chat/icons/bot.svg").size(11).text_color(tint))
        .child(div().text_size(11).font_medium().text_color(tint).child(who))
        .child(div().text_size(10.5).text_color(c.meta).child(`→ ${this.currentModel().name} · ${clock(item.at)}`)))
      .child(div().id(`agent-${item.id}`).max_w(this.bubbleWidth()).px(13).py(8).rounded(18).rounded_tl(6)
        .bg(`${tint}26`).border_1().border_color(`${tint}55`).cursor_pointer()
        .when(Boolean(helper), (el) => el.tooltip("Open this helper").on_click(() => this.openBackgroundWindow(helper.id)))
        .child(TextView.markdown(`md-${item.id}`, body).selectable(true)));
  }

  isSuperseded(item) {
    const items = this.transcript.items;
    for (let i = items.indexOf(item) + 1; i < items.length; i++) {
      if (items[i].kind === ItemKind.User) return false;
      if (items[i].kind === ItemKind.Bubble && !splitMarkers(items[i].text).isProgress) return true;
    }
    return false;
  }

  foldedProgress(c, item, body) {
    const isOpen = this.expanded.has(item.id);
    return div().id(`row-${item.id}`).w_full().pl(12).pt(2).cursor_pointer().on_click((_e, cx) => this.toggle(item.id, cx))
      .child(isOpen
        ? div().max_w(this.bubbleWidth()).text_size(12).text_color(c.meta).child(TextView.markdown(`md-${item.id}`, body))
        : div().max_w(this.bubbleWidth()).truncate().text_size(11).text_color(c.faint).child(`· ${body.replace(/\s+/g, " ")}`));
  }

  // Which of your messages answer which question: a reply quoting it, or a message that is exactly one of its choices.
  answerIndex() {
    const items = this.transcript.items;
    if (this.answers?.count === items.length) return this.answers;
    const answerOf = new Map();
    const answering = new Set();
    const settled = new Set();
    const open = [];
    let sinceLastMessage = [];
    for (const item of items) {
      // The agent's own "> ✓ <snippet>" settles an earlier question of its that got answered some other way or stopped mattering.
      for (const snippet of item.kind === ItemKind.Bubble ? splitMarkers(item.text).settles : []) {
        const question = [...open].reverse().find((q) => !answerOf.has(q.item.id) && !settled.has(q.item.id) && sameSnippet(snippet, q.snippet));
        if (question) settled.add(question.item.id);
      }
      if (item.kind === ItemKind.Bubble && splitMarkers(item.text).isQuestion) {
        const question = { item, snippet: snippetOf(item.text), options: splitMarkers(item.text).options };
        open.push(question);
        sinceLastMessage.push(question);
        continue;
      }
      if (item.kind !== ItemKind.User) continue;
      const asked = sinceLastMessage;
      sinceLastMessage = [];
      if (parsePluginMessage(item.text)) {
        open.push({ item, snippet: snippetOf(item.text), options: PLUGIN_OPTIONS });
        continue;
      }
      const { quote, body } = splitReply(item.text);
      const question = [...open].reverse().find((q) => !answerOf.has(q.item.id)
        && (sameSnippet(quote, q.snippet) || (!quote && q.options.includes(body.trim()))));
      // A plain message right after a turn's questions is the answer to them, even without replying to one.
      if (!question && !quote) asked.filter((q) => !answerOf.has(q.item.id)).forEach((q) => settled.add(q.item.id));
      if (!question) continue;
      answerOf.set(question.item.id, item);
      answering.add(item.id);
    }
    this.answers = { count: items.length, answerOf, answering, settled };
    return this.answers;
  }

  // Reposting a findings card with the same title replaces the older one.
  isCardSuperseded(item) {
    const title = splitMarkers(item.text).card;
    if (!title) return false;
    const items = this.transcript.items;
    if (this.latestCards?.count !== items.length) {
      const latest = new Map();
      items.forEach((i) => { if (i.kind === ItemKind.Bubble && splitMarkers(i.text).card) latest.set(splitMarkers(i.text).card, i.id); });
      this.latestCards = { count: items.length, latest };
    }
    return this.latestCards.latest.get(title) !== item.id;
  }

  questionState(item) {
    const snippet = snippetOf(item.text);
    const options = item.kind === ItemKind.User ? PLUGIN_OPTIONS : splitMarkers(item.text).options;
    const answer = this.answerIndex().answerOf.get(item.id) ?? null;
    const isDismissed = (shared(questionsDoneKey(this.terminal)) ?? []).includes(item.id) || this.isCardSuperseded(item)
      || this.answerIndex().settled.has(item.id);
    return { isAnswered: Boolean(answer) || isDismissed, answer, snippet, options };
  }

  answerBubble(c, answer) {
    const { body } = splitReply(answer.text);
    return h_flex().pl(14).pt(6).gap(6).items_start().max_w(this.bubbleWidth())
      .child(div().pt(6).child(svg("mods/claude-chat/icons/reply.svg").size(12).text_color(c.blue)))
      .child(v_flex().gap(2)
        .child(div().text_size(10.5).font_medium().text_color(c.meta).child(`You answered · ${clock(answer.at)}`))
        .child(div().px(12).py(6).rounded(16).bg(c.blue).text_color(MESSAGE_TEXT)
          .children(body.split("\n").map((line) => div().child(line || " ")))));
  }

  customAnswer(item, cx) {
    this.replyTo = { id: item.id, snippet: snippetOf(item.text), who: this.currentModel().name };
    this.setDropOpen(null, cx);
    this.draft.focus();
    cx.notify();
  }

  answer(item, text, cx) {
    this.sendText(`> ↩ ${snippetOf(item.text)}\n${text}`, cx);
  }

  optionButtons(c, item, options, isAnswered, picked) {
    const pill = (id, label, action, isQuiet) => div().id(id).px(12).py(5).rounded(14)
      .when(label === picked, (el) => el.bg(c.blue))
      .border_1().border_color(label === picked ? c.blue : isAnswered ? c.hairline : isQuiet ? c.fieldBorder : c.blue).text_size(12.5).font_medium()
      .text_color(label === picked ? MESSAGE_TEXT : isAnswered ? c.meta : isQuiet ? c.text : c.blue)
      .when(!isAnswered, (el) => el.cursor_pointer().hover((s) => s.bg(`${c.blue}1A`)).on_click((_e, cx) => action(cx)))
      .child(label);
    return h_flex().flex_wrap().gap(6).pl(2).pt(6).max_w(this.bubbleWidth())
      .children(options.map((option, index) => pill(`opt-${item.id}-${index}`, option, (cx) => this.answer(item, option, cx), false)))
      .when(!isAnswered, (el) => el.child(pill(`opt-${item.id}-own`, options.length > 0 ? "Something else…" : "Answer…",
        (cx) => this.customAnswer(item, cx), true)));
  }

  questions() {
    const items = this.transcript?.items ?? [];
    const done = (shared(questionsDoneKey(this.terminal)) ?? []).join(",");
    if (this.questionCache?.count === items.length && this.questionCache.done === done) return this.questionCache.list;
    const list = this.collectQuestions();
    this.questionCache = { count: items.length, done, list };
    return list;
  }

  collectQuestions() {
    return (this.transcript?.items ?? [])
      .filter((i) => (i.kind === ItemKind.Bubble && splitMarkers(i.text).isQuestion) || (i.kind === ItemKind.User && parsePluginMessage(i.text)))
      .map((item) => {
        const plugin = item.kind === ItemKind.User ? parsePluginMessage(item.text) : null;
        const marks = plugin ? { body: plugin.body, options: PLUGIN_OPTIONS } : splitMarkers(item.text);
        return { item, ...marks, ...this.questionState(item), options: marks.options };
      });
  }

  waitingQuestions() {
    return this.questions().filter((q) => !q.isAnswered).reverse();
  }

  // The hook's request is the prompt when there is one; reading the dialog off the screen is the fallback for a
  // session without the hook.
  hasScreenDialog() {
    return this.agent()?.status === "blocked" && Boolean(this.dialog) && !parseRequest(this.requestText ?? "");
  }

  liveDialogCard(c, place) {
    const ask = this.currentAsk();
    if (ask) return this.askCard(c, ask, place);
    const permission = this.currentPermission();
    if (permission) return this.permissionCard(c, permission, place);
    return this.hasScreenDialog() ? this.dialogCard(c, place) : null;
  }

  waitingCount() {
    const hasLive = Boolean(this.currentRequest()) || this.hasScreenDialog();
    return this.waitingQuestions().length + (hasLive ? 1 : 0);
  }

  permissionCard(c, request, place) {
    const mono = settings().font_family ?? "Geist Mono";
    const { title, code, note } = describeRequest(request);
    const always = suggestionLabel(request.suggestions);
    const choices = [
      { key: "allow", label: "Allow", detail: "Just this once", isPrimary: true, output: () => allowOutput(request, null) },
      ...(always ? [{ key: "always", label: "Always allow", detail: always, output: () => allowOutput(request, request.suggestions) }] : []),
      { key: "deny", label: "Deny", detail: "", output: () => denyOutput("") },
    ];
    const choice = (o, index) => v_flex().id(`${place}-perm-${o.key}`).w_full().gap(1).px(14).py(9)
      .when(index > 0, (el) => el.border_t_1().border_color(c.hairline))
      .cursor_pointer().hover((s) => s.bg(c.press))
      .on_click((_e, cx) => this.answerPrompt(request, o.output(), cx))
      .child(div().text_size(13.5).font_medium().text_color(o.isPrimary ? c.blue : o.key === "deny" ? c.red : c.text).child(o.label))
      .when(Boolean(o.detail), (el) => el.child(div().text_size(12).text_color(c.meta).child(o.detail)));
    return v_flex().w_full().items_start().pt(12)
      .child(this.cardShell(c, { icon: "mods/claude-chat/icons/question.svg", tint: c.amber, title, subtitle: "Claude needs your OK" })
        .child(v_flex().px(10).pb(12).gap(10)
          .when(Boolean(note), (el) => el.child(div().px(4).text_size(12.5).text_color(c.meta).child(note)))
          .when(Boolean(code), (el) => el.child(div().w_full().px(10).py(8).rounded(10).bg(c.code)
            .text_size(11.5).font_family(mono).text_color(c.text).child(code)))
          .child(v_flex().w_full().rounded(14).overflow_hidden().bg(c.canvas).children(choices.map(choice)))
          .child(div().px(4).text_size(11.5).text_color(c.meta).child("Or type below to say no and tell Claude why."))));
  }

  dismissQuestion(id, cx) {
    this.mark(MarkOp.Answered, id);
    if (this.waitingQuestions().length === 0) this.setDropOpen(null, cx);
    cx.notify();
  }

  questionsList(c) {
    const card = (q) => q.card
      ? div().id(`q-${q.item.id}`).child(this.findingsCard(c, q.item, { title: q.card, body: q.body, options: q.options, question: q, isInSheet: true }))
      : v_flex().id(`q-${q.item.id}`).gap(8).px(12).py(10).rounded(14).bg(c.theirs).border_1().border_color(`${c.blue}55`)
      .child(h_flex().gap(6).items_center()
        .child(svg("mods/claude-chat/icons/question.svg").size(12).text_color(c.blue))
        .child(div().flex_1().text_size(10.5).font_semibold().text_color(c.blue).child("WAITING ON YOU"))
        .child(div().text_size(10.5).text_color(c.meta).child(clock(q.item.at))))
      .child(TextView.markdown(`q-md-${q.item.id}`, q.body).selectable(true))
      .child(this.optionButtons(c, q.item, q.options, false))
      .child(h_flex().gap(4).text_size(11.5)
        .child(this.link(c, `q-done-${q.item.id}`, "Mark answered", (cx) => this.dismissQuestion(q.item.id, cx), c.meta)));
    const waiting = this.waitingQuestions();
    const live = this.liveDialogCard(c, "sheet");
    return v_flex().gap(8)
      .when(waiting.length === 0 && !live, (el) => el.child(div().px(6).py(10).text_size(13).text_color(c.meta).child("Nothing waiting on you.")))
      .when(Boolean(live), (el) => el.child(live))
      .children(waiting.map(card));
  }

  // The latest findings card that work has started on and not finished: what the header's progress pill follows.
  activeCard() {
    const items = this.transcript?.items ?? [];
    if (this.activeCardCache?.count === items.length) return this.activeCardCache.card;
    const item = [...items].reverse().find((i) => i.kind === ItemKind.Bubble && splitMarkers(i.text).card);
    const card = item ? this.cardProgress(item) : null;
    this.activeCardCache = { count: items.length, card };
    return card;
  }

  cardProgress(item) {
    const marks = splitMarkers(item.text);
    const statuses = this.cardStatuses(item);
    if (statuses.size === 0) return null;
    const { findings } = parseFindings(marks.body);
    const picked = this.findingsPicks(item, findings, this.questionState(item), marks.options[0] ?? "Go ahead with these");
    const total = picked.size || findings.length;
    const settled = [...statuses.values()].filter((u) => u.status !== "working");
    const done = settled.filter((u) => u.status === "done").length;
    const working = [...statuses.values()].filter((u) => u.status === "working").length;
    if (settled.length >= total) return null;
    return { item, title: marks.card, options: marks.options, body: marks.body, total, done, working };
  }

  progressButton(c, card) {
    const share = card.total > 0 ? card.done / card.total : 0;
    const isActive = this.drop === "progress";
    return h_flex().id("progress-toggle").flex_none().h(28).gap(8).items_center().px(10).rounded(14).cursor_pointer()
      .bg(isActive ? `${c.blue}26` : c.header).hover((s) => s.bg(isActive ? `${c.blue}33` : c.iconHover))
      .tooltip(`${card.title}: ${card.done} of ${card.total} done, ${card.working} in progress`)
      .on_click((_e, cx) => this.toggleDrop("progress", cx))
      .when(card.working > 0, (el) => el.child(div().size(7).rounded(4).bg(c.blue).loop("opacity", { from: 0.35, to: 1, period: 1400 })))
      .child(div().w(PROGRESS_BAR_WIDTH).h(5).rounded(3).bg(c.ringTrack).overflow_hidden()
        .child(div().h_full().rounded(3).bg(c.green).w(Math.round(PROGRESS_BAR_WIDTH * share)).transition("width", FOLD_MOTION)))
      .child(div().text_size(11.5).font_semibold().text_color(c.text).child(`${card.done}/${card.total}`));
  }

  progressSheet(c) {
    const card = this.activeCard();
    if (!card) return div().px(6).py(10).text_size(13).text_color(c.meta).child("Nothing in progress.");
    return this.findingsCard(c, card.item, { title: card.title, body: card.body, options: card.options, question: this.questionState(card.item), isInSheet: true });
  }

  questionsButton(c) {
    const count = this.waitingCount();
    return div().relative().child(this.iconButton(c, "questions-toggle", "mods/claude-chat/icons/question.svg",
      `${count} waiting on you`, this.drop === "questions", (cx) => this.toggleDrop("questions", cx)))
      .child(div().absolute().top(-2).right(-2).min_w(14).h(14).px(3).rounded(7).bg(c.blue)
        .flex().items_center().justify_center().text_size(9).font_semibold().text_color(MESSAGE_TEXT).child(String(count)));
  }

  steps(c, item, previous) {
    const isOpen = this.expanded.has(item.id);
    const isRunning = item.steps.some((s) => s.output === null);
    const hasError = item.steps.some((s) => s.isError);
    const startsRun = !this.isOurs(previous);
    const model = modelOf(item.model);
    const title = h_flex().id(`toggle-${item.id}`).gap(6).items_center().cursor_pointer().py(3).px(10).rounded(12)
      .text_size(12).text_color(hasError ? c.red : c.meta).hover((s) => s.bg(c.press))
      .on_click((_e, cx) => this.toggle(item.id, cx))
      .child(div().text_size(9).text_color(c.faint).child(isOpen ? "▼" : "▶"))
      .child(div().child(stepsTitle(item.steps)))
      .when(isRunning, (el) => el.child(div().w(5).h(5).rounded(3).bg(c.blue).loop("opacity", { from: 0.25, to: 1, period: 1000 })));
    return v_flex().w_full().items_start().pt(startsRun ? 12 : 6)
      .when(startsRun, (el) => el.child(div().pl(12).pb(3).text_size(11).font_medium().text_color(model.color).child(model.name)))
      .child(title)
      .when(isOpen, (el) => el.child(v_flex().w_full().pl(16).pt(2).gap(1).children(item.steps.map((step) => this.step(c, step)))))
      .children(artifactsOfSteps(item.steps, this.manifestArtifacts ?? []).map((artifact) => this.artifactCard(c, artifact, item.id)));
  }

  step(c, step) {
    const isOpen = this.expanded.has(step.id);
    const mono = settings().font_family ?? "Geist Mono";
    const body = [stepDetail(step), step.output ?? "(still running)"].join("\n\n");
    return v_flex().w_full().gap(3)
      .child(h_flex().id(`step-${step.id}`).gap(6).items_center().cursor_pointer().py(2).px(10).rounded(10)
        .text_size(12).text_color(step.isError ? c.red : c.meta).hover((s) => s.bg(c.press))
        .on_click((_e, cx) => this.toggle(step.id, cx))
        .child(div().text_size(9).text_color(c.faint).child(isOpen ? "▼" : "▶"))
        .child(div().truncate().child(stepSummary(step))))
      .when(isOpen, (el) => el.child(div().w_full().mb(4).px(12).py(10).rounded(12).bg(c.code).text_size(11.5).font_family(mono)
        .child(TextView.markdown(`out-${step.id}`, fence(body)).selectable(true))));
  }

  askAnswers(step) {
    if (this.askId !== step.id) {
      this.askId = step.id;
      this.askState = step.input.questions.map(emptyAnswer);
      this.askOtherIndex = null;
      this.isAskSending = false;
    }
    return this.askState;
  }

  isQuickAsk(step) {
    return step.input.questions.length === 1 && !step.input.questions[0].multiSelect;
  }

  pickAsk(step, questionIndex, optionIndex, cx) {
    const answers = this.askAnswers(step);
    answers[questionIndex] = pick(step.input.questions[questionIndex], answers[questionIndex], optionIndex);
    if (this.isQuickAsk(step)) this.sendAsk(step, answers, cx);
    cx.notify();
  }

  startAskOther(step, questionIndex, place, cx) {
    this.askOtherPlace = place;
    this.askOtherInput ??= InputState.new({ placeholder: "Type your answer" });
    if (!this.isAskOtherWired) {
      this.isAskOtherWired = true;
      this.askOtherInput.on("submit", (_e, cx) => this.finishAskOther(true, cx));
      this.askOtherInput.on("blur", (_e, cx) => this.finishAskOther(false, cx));
    }
    this.askOtherInput.set_value(this.askAnswers(step)[questionIndex].other);
    this.askOtherIndex = questionIndex;
    cx.notify();
    cx.timer.after(16, () => this.askOtherInput.focus());
  }

  finishAskOther(isSubmit, cx) {
    const index = this.askOtherIndex;
    if (index === null || index === undefined || !this.askState) return;
    const question = this.askStep?.input.questions[index];
    const value = this.askOtherInput.value();
    const answer = this.askState[index];
    this.askState[index] = question?.multiSelect ? { ...answer, other: value } : { picked: value.trim() ? [] : answer.picked, other: value };
    this.askOtherIndex = null;
    if (isSubmit && this.askStep && this.isQuickAsk(this.askStep) && value.trim()) this.sendAsk(this.askStep, this.askState, cx);
    cx.notify();
  }

  closeAnsweredSheet(cx) {
    if (this.drop === "questions" && this.waitingQuestions().length === 0) this.setDropOpen(null, cx);
  }

  sendAsk(step, answers, cx, onFailed) {
    this.answerPrompt(step, askOutput(step.input.questions, answers), cx, onFailed);
  }

  askCard(c, step, place) {
    this.askStep = step;
    const questions = step.input.questions;
    const answers = this.askAnswers(step);
    const isQuick = this.isQuickAsk(step);
    const canSend = !this.isAskSending && answers.every(isAnswered);
    const mark = (question, isPicked) => div().flex_none().mt(1).size(20).rounded(question.multiSelect ? 6 : 10).flex().items_center().justify_center()
      .when(isPicked, (el) => el.bg(c.blue).child(svg("mods/claude-chat/icons/check.svg").size(12).text_color(MESSAGE_TEXT)))
      .when(!isPicked, (el) => el.border_2().border_color(c.fieldBorder));
    const row = (id, index, content) => h_flex().id(id).w_full().gap(10).items_start().px(14).py(9)
      .when(index > 0, (el) => el.border_t_1().border_color(c.hairline))
      .child(content);
    const option = (question, qi) => (o, oi) => {
      const isPicked = answers[qi].picked.includes(oi);
      return row(`${place}-ask-${qi}-${oi}`, oi, h_flex().flex_1().gap(10).items_start()
        .child(mark(question, isPicked))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(div().text_size(13.5).font_medium().text_color(c.text).child(o.label))
          .when(Boolean(o.description), (el) => el.child(div().text_size(12).text_color(c.meta).child(o.description)))))
        .cursor_pointer().hover((s) => s.bg(c.press))
        .on_click((_e, cx) => this.pickAsk(step, qi, oi, cx));
    };
    const other = (question, qi) => {
      const typed = answers[qi].other.trim();
      if (this.askOtherIndex === qi && this.askOtherPlace === place) {
        return row(`${place}-ask-${qi}-other`, 1, div().flex_1().h(22).text_size(13.5).child(Input.new(this.askOtherInput)));
      }
      return row(`${place}-ask-${qi}-other`, 1, h_flex().flex_1().gap(10).items_start()
        .child(mark(question, Boolean(typed)))
        .child(div().flex_1().text_size(13.5).text_color(typed ? c.text : c.meta).child(typed || "Type something else…")))
        .cursor_pointer().hover((s) => s.bg(c.press))
        .on_click((_e, cx) => this.startAskOther(step, qi, place, cx));
    };
    const section = (question, qi) => v_flex().w_full().gap(6)
      .child(v_flex().px(4).gap(1)
        .when(Boolean(question.header), (el) => el.child(div().text_size(11).font_semibold().text_color(c.meta)
          .child(`${question.header.toUpperCase()}${question.multiSelect ? " · PICK ANY" : ""}`)))
        .child(div().text_size(14).font_medium().text_color(c.text).child(question.question)))
      .child(v_flex().w_full().rounded(14).overflow_hidden().bg(c.canvas)
        .children(question.options.map(option(question, qi)))
        .child(other(question, qi)));
    const send = div().id(`${place}-ask-send`).w_full().py(9).rounded(12).flex().justify_center()
      .text_size(14).font_semibold()
      .bg(canSend ? c.blue : c.press).text_color(canSend ? MESSAGE_TEXT : c.meta)
      .when(canSend, (el) => el.cursor_pointer().on_click((_e, cx) => this.sendAsk(step, answers, cx)))
      .child(this.isAskSending ? "Sending…" : questions.length > 1 ? "Send answers" : "Send answer");
    return v_flex().w_full().items_start().pt(12)
      .child(this.cardShell(c, { icon: "mods/claude-chat/icons/question.svg", tint: c.blue,
        title: questions.length > 1 ? `${questions.length} questions for you` : "A question for you",
        subtitle: isQuick ? "Tap an answer, or type one below" : "Pick your answers, then send" })
        .child(v_flex().px(10).pb(12).gap(14)
          .children(questions.map(section))
          .when(!isQuick || this.isAskSending, (el) => el.child(send))));
  }

  dialogCard(c, place) {
    const dialog = this.dialog;
    const mono = settings().font_family ?? "Geist Mono";
    const option = (o, index) => h_flex().id(`${place}-opt-${o.number}`).w_full().gap(10).items_start().px(14).py(9)
      .when(index > 0, (el) => el.border_t_1().border_color(c.hairline))
      .cursor_pointer().opacity(this.isAnswering ? 0.5 : 1).hover((s) => s.bg(c.press))
      .on_click((_e, cx) => this.choose(o.number, cx))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().text_size(13.5).font_medium().text_color(index === 0 ? c.blue : c.text).child(o.label))
        .when(Boolean(o.detail), (el) => el.child(div().text_size(12).text_color(c.meta).child(o.detail))));
    return v_flex().w_full().items_start().pt(12)
      .child(this.cardShell(c, { icon: "mods/claude-chat/icons/question.svg", tint: c.amber,
        title: "Claude needs your OK", subtitle: "Tap an answer, or type one below" })
        .child(v_flex().px(10).pb(12).gap(10)
          .child(div().px(4).text_size(14).font_medium().text_color(c.text).child(dialog.question))
          .when(dialog.details.length > 0, (el) => el.child(div().w_full().px(10).py(8).rounded(10).bg(c.code)
            .text_size(11.5).font_family(mono).text_color(c.text).child(dialog.details.join("\n"))))
          .child(v_flex().w_full().rounded(14).overflow_hidden().bg(c.canvas).children(dialog.options.map(option)))));
  }

  typing(c) {
    const dotOf = (period) => div().w(7).h(7).rounded(4).bg(c.meta).loop("opacity", { from: 0.25, to: 1, period });
    const tokens = this.liveTokens();
    return h_flex().pt(8).gap(8).items_center()
      .child(h_flex().gap(4).px(14).py(12).rounded(18).rounded_bl(6).bg(c.theirs)
        .child(dotOf(1100)).child(dotOf(1300)).child(dotOf(1500)))
      .when(tokens > 0, (el) => el.child(div().text_size(11).text_color(c.meta).child(`↓ ${formatTokens(tokens)} tokens`)));
  }

  footer(c, status) {
    const isBlocked = status === "blocked" && !this.dialog && !this.currentRequest();
    const name = this.currentModel().name;
    const canSend = Boolean(this.hasDraft);
    const suggestions = this.suggestions ?? [];
    const plusButton = div().id("attach").flex_none().w(30).h(30).rounded(15).mb(4)
      .flex().items_center().justify_center().bg(c.hairline).text_color(c.meta).text_size(18).cursor_pointer()
      .hover((s) => s.bg(c.ringTrack))
      .on_click((_e, cx) => this.pick(cx))
      .child("+");
    const catchUpButton = div().id("catch-up").flex_none().w(30).h(30).rounded(15).mb(4)
      .flex().items_center().justify_center().bg(c.hairline).cursor_pointer().tooltip("Catch me up: status update")
      .hover((s) => s.bg(c.ringTrack))
      .on_click((_e, cx) => this.sendOrHold(CATCH_UP_PROMPT, cx))
      .child(svg("mods/claude-chat/icons/newspaper.svg").size(16).text_color(c.meta));
    const selected = Math.min(this.suggestionIndex ?? 0, Math.max(0, suggestions.length - 1));
    const previousStart = this.suggestionStart ?? 0;
    const start = selected < previousStart ? selected
      : selected >= previousStart + SUGGESTION_ROWS ? selected - SUGGESTION_ROWS + 1
      : Math.min(previousStart, Math.max(0, suggestions.length - SUGGESTION_ROWS));
    this.suggestionStart = start;
    const shown = suggestions.slice(start, start + SUGGESTION_ROWS);
    const moreNote = (text) => div().px(10).pt(2).text_size(10.5).text_color(c.faint).child(text);
    const below = suggestions.length - start - shown.length;
    const suggestionList = v_flex().id("suggestions").px(6).py(6).rounded(14).bg(c.field).border_1().border_color(c.hairline)
      .when(start > 0, (el) => el.child(moreNote(`↑ ${start} more`)))
      .children(shown.map((command, offset) => [command, start + offset]).map(([command, index]) => h_flex().id(`cmd-${command.name}`).gap(10).items_center()
        .px(10).py(6).rounded(9).cursor_pointer().bg(index === (this.suggestionIndex ?? 0) ? c.press : c.field)
        .on_hover((isHovered, cx) => { if (isHovered && this.suggestionIndex !== index) { this.suggestionIndex = index; cx.notify(); } })
        .on_mouse_down("left", (_e, cx) => { this.complete(command, cx); cx.stop_propagation(); })
        .child(div().flex_none().text_size(13).font_medium().text_color(c.text).child(`/${command.name}`))
        .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(c.meta).child(command.description))
        .child(div().flex_none().text_size(10.5).text_color(c.faint).child(command.source))))
      .when(below > 0, (el) => el.child(moreNote(`↓ ${below} more`)));
    const isWorking = status === "working";
    const stopButton = div().id("stop").flex_none().w(30).h(30).rounded(15).mb(4)
      .flex().items_center().justify_center().bg(c.text).cursor_pointer().hover((s) => s.opacity(0.85))
      .on_click((_e, cx) => this.interrupt(cx))
      .child(div().w(10).h(10).rounded(2).bg(c.canvas));
    const sendButton = div().id("send").flex_none().w(30).h(30).rounded(15).mb(4)
      .flex().items_center().justify_center()
      .bg(canSend ? c.blue : c.faint).cursor_pointer()
      .hover((s) => s.opacity(0.85))
      .on_click((_e, cx) => this.submit(cx))
      .child(svg("mods/claude-chat/icons/arrow-up.svg").size(16).text_color(MESSAGE_TEXT));
    const isListening = this.voice?.state === "recording";
    const micButton = div().id("mic").flex_none().w(30).h(30).rounded(15).flex().items_center().justify_center()
      .cursor_pointer().when(isListening, (el) => el.bg(c.red)).when(!isListening, (el) => el.hover((s) => s.bg(c.press)))
      .tooltip(isListening ? "Stop and transcribe" : "Dictate")
      .on_click((_e, cx) => this.toggleVoice(cx))
      .child(svg("mods/claude-chat/icons/mic.svg").size(17).text_color(isListening ? MESSAGE_TEXT : c.meta));
    const field = h_flex().flex_1().items_end().gap(4).pl(4).pr(3).py(3).rounded(20)
      .when(suggestions.length > 0, (el) => el.key_context(PICKER_CONTEXT))
      .on_action("claude-chat-picker-up", (_e, cx) => this.moveSuggestion(-1, cx))
      .on_action("claude-chat-picker-down", (_e, cx) => this.moveSuggestion(1, cx))
      .on_action("claude-chat-picker-close", (_e, cx) => { this.suggestions = []; cx.notify(); }).border_1()
      .border_color(this.isDraftFocused ? c.blueRing : c.fieldBorder).bg(c.field)
      .on_modifiers_changed((e) => { this.isShiftDown = e.modifiers.shift; })
      .on_key_down((e, cx) => {
        this.isShiftDown = e.modifiers.shift;
        if (e.key === "enter" && e.modifiers.shift) {
          this.draft.replace("\n");
          cx.stop_propagation();
        }
        const count = this.suggestions?.length ?? 0;
        if (count > 0 && e.key === "tab") {
          this.complete(this.suggestions[this.suggestionIndex ?? 0], cx);
          cx.stop_propagation();
        }
      })
      .child(div().flex_1().child(Textarea.new(this.draft).w_full().px(10).py(5).text_size(14).text_color(c.text)))
      .child(micButton);
    const voiceStrip = this.voiceStrip(c);
    return v_flex().flex_none().px(12).pt(8).pb(12).gap(8).bg(c.header).border_t(1).border_color(c.hairline)
      .when(isBlocked, (el) => el.child(h_flex().id("blocked").gap(8).px(12).py(8).rounded(14).bg(c.amberWash)
        .cursor_pointer().text_size(12.5).text_color(c.text)
        .on_click(() => this.openClaudeTerminal())
        .child(div().w(7).h(7).rounded(4).bg(c.amber))
        .child(div().flex_1().child(`${name} needs an answer in the terminal`))
        .child(div().font_medium().text_color(c.blue).child("Open"))))
      .when(suggestions.length > 0, (el) => el.child(suggestionList))
      .when(Boolean(this.pastedStrip(c)), (el) => el.child(this.pastedStrip(c)))
      .when(Boolean(this.replyTo), (el) => el.child(h_flex().id("replying").gap(8).px(12).py(6).rounded(14).items_center()
        .bg(c.field).border_1().border_color(c.hairline)
        .child(svg("mods/claude-chat/icons/reply.svg").size(13).text_color(c.blue))
        .child(v_flex().flex_1().min_w(0)
          .child(div().text_size(11).font_medium().text_color(c.blue).child(`Replying to ${this.replyTo?.who ?? ""}`))
          .child(div().truncate().text_size(12).text_color(c.meta).child(this.replyTo?.snippet ?? "")))
        .child(div().id("reply-cancel").w(20).h(20).rounded(10).flex().items_center().justify_center().bg(c.press)
          .text_size(10).text_color(c.meta).cursor_pointer().on_click((_e, cx) => { this.replyTo = null; cx.notify(); }).child("✕"))))
      .when(Boolean(voiceStrip), (el) => el.child(voiceStrip))
      .child(h_flex().items_end().gap(8).child(catchUpButton).child(plusButton).child(field).child(isWorking && !canSend ? stopButton : sendButton));
  }
}
