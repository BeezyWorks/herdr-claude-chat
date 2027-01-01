// Turns a Claude Code transcript (JSONL) into chat items, a line at a time.

const MAX_OUTPUT_CHARS = 8000;
// Claude Code's auto-mode check asking for the same call again: the call is retried, so nothing went wrong.
const HARNESS_RETRY = /^This is not a judgement against/;
const REMINDER = /<system-reminder[^>]*>[\s\S]*?<\/system-reminder[^>]*>/g;
// Claude Code records a long or multi-line message sent from the chat as one pasted block; show that as typed.
// With your own words around it, it is a real paste, and stays marked for the chat to show as a quote.
const PASTED = /<pasted_content[^>]*>([\s\S]*?)<\/pasted_content[^>]*>/g;
const unwrapTyped = (text) => (text.replace(PASTED, "").trim() ? text : text.replace(PASTED, (_m, inner) => inner.trim()));

export const ItemKind = { User: "user", Bubble: "bubble", Steps: "steps", Note: "note", Agent: "agent" };

export const HelperStatus = { Running: "running", Done: "done", Failed: "failed" };
const HELPER_TOOLS = new Set(["Agent", "Task"]);
const BACKGROUND_ID = /(?:running in background with ID|moved to the background \(ID): (\w+)/;
const OUTPUT_FILE = /Output is being written to: (\S+?\.output)/;
// The report itself then comes as a later message; the helper's own transcript has it.
const DELIVERED_ELSEWHERE = /^This agent's report was delivered/;

// A helper's own transcript is all sidechain lines, so its viewer keeps them.
export const emptyTranscript = ({ isSidechainKept = false } = {}) => ({
  items: [], enqueued: [], stepsById: new Map(), helpers: new Map(), scripts: new Map(), lineCount: 0, title: null,
  outputTokens: new Map(), usageByMessage: new Map(), isSidechainKept, isTurnOver: false,
});

export function addLines(transcript, lines) {
  for (const line of lines) {
    transcript.lineCount += 1;
    if (!line.startsWith('{"') || line.includes('"type":"api-request')) continue;
    try {
      addEntry(transcript, JSON.parse(line));
    } catch (error) {
      console.log(`claude-chat: skipped a transcript line: ${error}`);
    }
  }
}

function addEntry(transcript, entry) {
  if (entry.type === "custom-title" && entry.customTitle) transcript.customTitle = entry.customTitle;
  if (entry.type === "ai-title" && entry.aiTitle) transcript.title = entry.aiTitle;
  if ((entry.isSidechain && !transcript.isSidechainKept) || entry.isMeta || entry.isCompactSummary) return;
  if (entry.type === "system" && entry.subtype === "turn_duration") transcript.isTurnOver = true;
  if (entry.type === "user" || entry.type === "assistant" || entry.type === "queue-operation") transcript.isTurnOver = false;
  if (entry.type === "queue-operation" && typeof entry.content === "string" && (addAgentMessage(transcript, entry.content, entry) || addCrossSessionMessage(transcript, entry.content, entry))) return;
  // Claude Code has it, and reads it at its next step.
  if (entry.type === "queue-operation" && entry.operation === "enqueue" && typeof entry.content === "string") {
    transcript.enqueued.push({ id: `enqueued-${entry.timestamp}-${transcript.enqueued.length}`, text: entry.content });
  }
  if (entry.type === "attachment" && entry.attachment?.type === "queued_command" && entry.attachment.commandMode === "prompt") {
    const prompt = String(entry.attachment.prompt ?? "");
    if (addAgentMessage(transcript, prompt, entry) || addCrossSessionMessage(transcript, prompt, entry) || addSessionMessage(transcript, prompt, entry)) return;
    const shown = userText(prompt);
    if (shown && !shown.isNote) transcript.items.push({ kind: ItemKind.User, id: entry.uuid, text: shown.text, at: entry.timestamp });
    return;
  }
  if (entry.type === "queue-operation" && typeof entry.content === "string" && entry.content.includes("<task-notification>")) {
    settleHelper(transcript, entry.content, entry);
  }
  if (entry.type === "user") addUser(transcript, entry);
  if (entry.type === "assistant") addAssistant(transcript, entry);
}

const blocksOf = (content) => (typeof content === "string" ? [{ type: "text", text: content }] : content ?? []);

function addUser(transcript, entry) {
  const blocks = blocksOf(entry.message?.content);
  for (const block of blocks) {
    if (block.type === "tool_result") attachResult(transcript, block, entry);
  }
  const text = blocks.filter((b) => b.type === "text").map((b) => b.text).join("\n");
  if (addAgentMessage(transcript, text, entry) || addCrossSessionMessage(transcript, text, entry) || addSessionMessage(transcript, text, entry)) return;
  if (text.includes("<task-notification>")) settleHelper(transcript, text, entry);
  const hasImage = blocks.some((b) => b.type === "image");
  const shown = userText(text);
  if (shown === null) return;
  if (shown.isNote) {
    const helper = shown.agentId ? [...transcript.helpers.values()].find((h) => h.agentId === shown.agentId) : null;
    const note = helper ? `${helper.description} reported back` : shown.text;
    transcript.items.push({ kind: ItemKind.Note, id: entry.uuid, text: note });
    return;
  }
  const body = [shown.text, hasImage ? "_[image]_" : ""].filter(Boolean).join("\n\n");
  if (body) transcript.items.push({ kind: ItemKind.User, id: entry.uuid, text: body, at: entry.timestamp });
}

// One agent writing to this session (a helper's report): shown as that agent's own bubble, never as the user's.
const AGENT_MESSAGE = /<agent-message from="([^"]+)">\n?([\s\S]*?)<\/agent-message>/;
// Another session writing to this one with `hc send`, which types it into the terminal, so it is logged as if you had.
const SESSION_MESSAGE = /^<hc from="([^"]+)"[^>]*>([\s\S]*)<\/hc>$/;
const TERMINAL = /^([\w-]+\/)?t[0-9a-z]+$/;
const REPORT_INTRO = /^\[Subagent hand-back\][\s\S]*?The report follows:\n/;

function addAgentMessage(transcript, raw, entry) {
  const match = raw.replace(/^\[SYSTEM NOTIFICATION[^\n]*\n/, "").trim().match(AGENT_MESSAGE);
  if (!match || !raw.trim().startsWith("<agent-message") && !raw.includes("\n<agent-message")) return false;
  const [, agentId, inner] = match;
  const text = inner.replace(REPORT_INTRO, "").split("\n").map((line) => line.replace(/^ {2}/, "")).join("\n").trim();
  transcript.seenAgentMessages ??= new Set();
  const key = `${agentId}:${text}`;
  if (transcript.seenAgentMessages.has(key)) return true;
  transcript.seenAgentMessages.add(key);
  transcript.items.push({ kind: ItemKind.Agent, id: entry.uuid ?? `agent-${entry.timestamp}-${agentId}`, agentId, source: "subagent", text, at: entry.timestamp });
  return true;
}

// Another Claude Code session writing to this one (SendMessage between sessions): shown as that session's bubble, named as it calls itself.
const CROSS_SESSION_MESSAGE = /<cross-session-message\b[^>]*?\bfrom-name="([^"]+)"[^>]*>\n?([\s\S]*?)<\/cross-session-message>/;

function addCrossSessionMessage(transcript, raw, entry) {
  const text = raw.replace(/^\[SYSTEM NOTIFICATION[^\n]*\n/, "").trim();
  if (!text.startsWith("<cross-session-message") && !text.includes("\n<cross-session-message")) return false;
  const match = text.match(CROSS_SESSION_MESSAGE);
  if (!match) return false;
  const [, from, inner] = match;
  const body = inner.trim();
  // The sender's socket is named after its process, which is how its terminal can be found.
  const pid = Number(text.match(/<cross-session-message\b[^>]*?\bfrom="uds:[^"]*?\/(\d+)\.sock"/)?.[1]) || null;
  transcript.seenAgentMessages ??= new Set();
  const key = `${from}:${body}`;
  if (transcript.seenAgentMessages.has(key)) return true;
  transcript.seenAgentMessages.add(key);
  transcript.items.push({ kind: ItemKind.Agent, id: entry.uuid ?? `session-${entry.timestamp}-${from}`, agentId: from, source: "chat", pid, text: body, at: entry.timestamp });
  return true;
}

function addSessionMessage(transcript, raw, entry) {
  const match = unwrapTyped(raw.replace(REMINDER, "")).trim().match(SESSION_MESSAGE);
  if (!match) return false;
  // `hc send` signs with the sender's terminal ("t2x"), sometimes followed by its name ("t3 lead").
  const [first, ...rest] = match[1].split(" ");
  const terminal = TERMINAL.test(first) ? first : null;
  transcript.items.push({ kind: ItemKind.Agent, id: entry.uuid, agentId: terminal ? rest.join(" ") || terminal : match[1], source: "chat", terminal, text: unwrapTyped(match[2]).trim(), at: entry.timestamp });
  return true;
}

const tag = (text, name) => text.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`))?.[1]?.trim();

function userText(raw) {
  const text = unwrapTyped(raw.replace(REMINDER, "")).trim();
  if (!text) return null;
  const command = tag(text, "command-name");
  if (command) return { text: [command, tag(text, "command-args")].filter(Boolean).join(" ") };
  const fromAgent = text.match(/^<agent-message from="([^"]+)">/)?.[1];
  if (fromAgent) return { isNote: true, agentId: fromAgent, text: "A helper reported back" };
  if (text.includes("<task-notification>")) {
    return { isNote: true, text: tag(text, "summary") ?? "A background task finished" };
  }
  const output = tag(text, "local-command-stdout");
  if (output) return { isNote: true, text: output.replace(/\u001b\[[0-9;]*m/g, "") };
  if (text.startsWith("<local-command") || text.startsWith("Caveat:")) return null;
  if (text.startsWith("[Request interrupted")) return { isNote: true, text: "You interrupted Claude" };
  return { text };
}

function addAssistant(transcript, entry) {
  const usage = entry.message?.usage;
  if (entry.message?.id && usage) {
    transcript.outputTokens.set(entry.message.id, usage.output_tokens ?? 0);
    transcript.usageByMessage.set(entry.message.id, usage);
  }
  for (const block of entry.message?.content ?? []) {
    if (block.type === "text") addBubbles(transcript, entry, block.text);
    if (block.type === "tool_use" && block.name === "SubagentHandback" && transcript.isSidechainKept) addBubbles(transcript, entry, String(block.input?.message ?? block.input?.report ?? ""));
    else if (block.type === "tool_use") addStep(transcript, entry, block);
  }
}

function addBubbles(transcript, entry, text) {
  splitBubbles(text).forEach((chunk, index) =>
    transcript.items.push({ kind: ItemKind.Bubble, id: `${entry.uuid}-${index}`, text: chunk, at: entry.timestamp, model: entry.message?.model, messageId: entry.message?.id }));
}

const isListLine = (line) => /^\s*([-*+]|\d+[.)])\s/.test(line);
const isAttachable = (chunk) => isListLine(chunk) || chunk.startsWith("```") || chunk.startsWith("|");

export function splitBubbles(text) {
  const paragraphs = [];
  let current = [];
  let isInFence = false;
  for (const line of text.split("\n")) {
    if (/^\s*(```|~~~)/.test(line)) isInFence = !isInFence;
    if (!isInFence && line.trim() === "") {
      if (current.length) paragraphs.push(current.join("\n"));
      current = [];
    } else {
      current.push(line);
    }
  }
  if (current.length) paragraphs.push(current.join("\n"));

  return paragraphs.reduce((bubbles, paragraph) => {
    const previous = bubbles.at(-1);
    const shouldJoin = previous !== undefined
      && (/^#{1,6}\s/.test(previous) && !previous.includes("\n")
        || isAttachable(paragraph) && (previous.trimEnd().endsWith(":") || isAttachable(previous)));
    if (shouldJoin) bubbles[bubbles.length - 1] = `${previous}\n\n${paragraph}`;
    else bubbles.push(paragraph);
    return bubbles;
  }, []);
}

function addStep(transcript, entry, block) {
  const step = { id: block.id, name: block.name, input: block.input ?? {}, output: null, isError: false };
  transcript.stepsById.set(block.id, step);
  if (HELPER_TOOLS.has(block.name)) {
    const input = block.input ?? {};
    transcript.helpers.set(block.id, {
      id: block.id, description: input.description ?? "A helper", type: input.subagent_type ?? "general-purpose",
      model: input.model ?? null, prompt: input.prompt ?? "", agentId: null, status: HelperStatus.Running,
      startedAt: entry.timestamp, endedAt: null, report: null, tokens: null,
    });
  }
  const last = transcript.items.at(-1);
  if (last?.kind === ItemKind.Steps) {
    last.steps.push(step);
    last.messageIds = [...new Set([...(last.messageIds ?? [last.messageId]), entry.message?.id])];
  }
  else transcript.items.push({ kind: ItemKind.Steps, id: `steps-${block.id}`, steps: [step], at: entry.timestamp, model: entry.message?.model, messageId: entry.message?.id });
}

function attachResult(transcript, block, entry) {
  const step = transcript.stepsById.get(block.tool_use_id);
  if (!step) return;
  const text = blocksOf(block.content).map((b) => (b.type === "text" ? b.text : `[${b.type}]`)).join("\n");
  step.output = text.length > MAX_OUTPUT_CHARS ? `${text.slice(0, MAX_OUTPUT_CHARS)}\n… (${text.length - MAX_OUTPUT_CHARS} more characters)` : text;
  step.isError = Boolean(block.is_error) && !HARNESS_RETRY.test(text);
  if (step.name === "Bash" && !HARNESS_RETRY.test(text)) noteScript(transcript, step, text, entry);
  const helper = transcript.helpers.get(block.tool_use_id);
  if (!helper || HARNESS_RETRY.test(text)) return;
  const result = entry.toolUseResult ?? {};
  helper.agentId = result.agentId ?? helper.agentId;
  helper.model = result.resolvedModel ?? helper.model;
  if (result.isAsync) return;
  helper.status = step.isError ? HelperStatus.Failed : HelperStatus.Done;
  const report = text.replace(/\n*agentId: [\s\S]*$/, "").trim();
  helper.report = DELIVERED_ELSEWHERE.test(report) ? null : report;
  helper.tokens = result.totalTokens ?? null;
  helper.endedAt = entry.timestamp;
}

// A command that runs (or was moved) into the background: it keeps writing to an output file and reports when it ends.
function noteScript(transcript, step, text, entry) {
  const taskId = text.match(BACKGROUND_ID)?.[1];
  const outputPath = text.match(OUTPUT_FILE)?.[1];
  if (!taskId || !outputPath) return;
  transcript.scripts.set(step.id, {
    id: step.id, taskId, outputPath, command: step.input.command ?? "", description: step.input.description || firstLine(step.input.command),
    status: HelperStatus.Running, startedAt: entry.timestamp, endedAt: null,
  });
}

function settleHelper(transcript, text, entry) {
  const script = transcript.scripts.get(tag(text, "tool-use-id"));
  if (script) {
    script.status = tag(text, "status") === "completed" ? HelperStatus.Done : HelperStatus.Failed;
    script.endedAt = entry.timestamp;
    return;
  }
  const helper = transcript.helpers.get(tag(text, "tool-use-id"));
  if (!helper) return;
  const status = tag(text, "status");
  helper.status = status === "completed" ? HelperStatus.Done : status === "running" ? HelperStatus.Running : HelperStatus.Failed;
  const result = tag(text, "result");
  helper.report = result && !DELIVERED_ELSEWHERE.test(result) ? result : helper.report;
  helper.agentId = tag(text, "task-id") ?? helper.agentId;
  helper.endedAt = entry.timestamp;
}

const baseName = (path) => String(path ?? "").split("/").pop();
const firstLine = (text) => String(text ?? "").split("\n")[0];

export function stepSummary({ name, input }) {
  switch (name) {
    case "Bash": return input.description || firstLine(input.command);
    case "Read": return `Read ${baseName(input.file_path)}`;
    case "Edit": case "MultiEdit": return `Edited ${baseName(input.file_path)}`;
    case "Write": return `Wrote ${baseName(input.file_path)}`;
    case "Grep": return `Searched for "${input.pattern}"`;
    case "Glob": return `Looked for ${input.pattern}`;
    case "Agent": case "Task": return `Asked a helper: ${input.description ?? "a task"}`;
    case "Skill": return `Used the ${input.skill} skill`;
    case "ToolSearch": return "Looked up a tool";
    case "WebSearch": return `Searched the web for "${input.query}"`;
    case "WebFetch": return `Read ${input.url}`;
    case "AskUserQuestion": return "Asked you a question";
    case "TodoWrite": return "Updated the to-do list";
    default: return name.replace(/^mcp__(.+?)__/, "$1: ").replace(/_/g, " ");
  }
}

const StepGroup = {
  Bash: ["ran a command", "ran {n} commands"],
  Read: ["read a file", "read {n} files"],
  Edit: ["edited a file", "made {n} edits"],
  MultiEdit: ["edited a file", "made {n} edits"],
  Write: ["wrote a file", "wrote {n} files"],
  Grep: ["searched", "searched {n} times"],
  Glob: ["searched", "searched {n} times"],
};

export function stepsTitle(steps) {
  if (steps.length === 1) return stepSummary(steps[0]);
  const counts = new Map();
  for (const step of steps) {
    const key = StepGroup[step.name] ? StepGroup[step.name][1] : "did {n} other things";
    counts.set(key, { forms: StepGroup[step.name] ?? ["did one other thing", "did {n} other things"], n: (counts.get(key)?.n ?? 0) + 1 });
  }
  const parts = [...counts.values()].map(({ forms, n }) => (n === 1 ? forms[0] : forms[1].replace("{n}", n)));
  const sentence = parts.join(", ");
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

export function stepDetail({ name, input }) {
  if (name === "Bash") return `$ ${input.command}`;
  if (name === "Edit") return `${input.file_path}\n\n- ${String(input.old_string).split("\n").join("\n- ")}\n+ ${String(input.new_string).split("\n").join("\n+ ")}`;
  if (name === "Read" || name === "Write") return String(input.file_path);
  return JSON.stringify(input, null, 2);
}

export function runOutputTokens(transcript, items) {
  const ids = new Set(items.flatMap((i) => i.messageIds ?? [i.messageId]).filter(Boolean));
  return [...ids].reduce((sum, id) => sum + (transcript.outputTokens.get(id) ?? 0), 0);
}

export function chatTokens(transcript) {
  const totals = { fresh: 0, cached: 0, output: 0 };
  for (const usage of transcript.usageByMessage.values()) {
    totals.fresh += (usage.input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0);
    totals.cached += usage.cache_read_input_tokens ?? 0;
    totals.output += usage.output_tokens ?? 0;
  }
  return { ...totals, total: totals.fresh + totals.cached + totals.output };
}
