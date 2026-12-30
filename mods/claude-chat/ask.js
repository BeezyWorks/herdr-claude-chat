// Claude Code's prompts, answered from the chat. The answer-from-chat.sh hook (PermissionRequest) saves each prompt
// as it's raised and waits for the chat's answer: a permission decision, or for the AskUserQuestion tool, its answers.

export const ASK_TOOL = "AskUserQuestion";

export function parseRequest(text) {
  try {
    const saved = JSON.parse(text);
    const request = saved?.request;
    if (!saved?.id || !request?.tool_name) return null;
    return { id: saved.id, toolName: request.tool_name, input: request.tool_input ?? {}, suggestions: request.permission_suggestions ?? [] };
  } catch {
    return null;
  }
}

export const isAsk = (request) => request?.toolName === ASK_TOOL && Array.isArray(request.input.questions) && request.input.questions.length > 0;

export const emptyAnswer = () => ({ picked: [], other: "" });

export const isAnswered = (answer) => answer.picked.length > 0 || answer.other.trim().length > 0;

export function pick(question, answer, optionIndex) {
  if (!question.multiSelect) return { picked: [optionIndex], other: "" };
  const isPicked = answer.picked.includes(optionIndex);
  const picked = isPicked ? answer.picked.filter((i) => i !== optionIndex) : [...answer.picked, optionIndex];
  return { ...answer, picked: picked.sort((a, b) => a - b) };
}

const decision = (body) => JSON.stringify({ hookSpecificOutput: { hookEventName: "PermissionRequest", decision: body } });

// Claude Code reads a multi-select answer as its labels joined by ", ", the same as its own dialog sends.
export function askOutput(questions, answers) {
  const answerFor = (question, answer) => [...answer.picked.map((i) => question.options[i]?.label), answer.other.trim()].filter(Boolean).join(", ");
  const byQuestion = Object.fromEntries(questions.map((q, i) => [q.question, answerFor(q, answers[i] ?? emptyAnswer())]));
  return decision({ behavior: "allow", updatedInput: { questions, answers: byQuestion } });
}

export const allowOutput = (request, suggestions) => decision({ behavior: "allow",
  ...(request.toolName === "ExitPlanMode" ? { updatedInput: request.input } : {}),
  ...(suggestions?.length ? { updatedPermissions: suggestions } : {}) });

export const denyOutput = (message) => decision({ behavior: "deny", message: message || "The user said no." });

const baseName = (path) => String(path ?? "").split("/").pop();

export function describeRequest(request) {
  const input = request.input;
  switch (request.toolName) {
    case "Bash": return { title: "Run a command", code: input.command ?? "", note: input.description ?? "" };
    case "Edit": case "MultiEdit": return { title: `Edit ${baseName(input.file_path)}`, code: "", note: input.file_path ?? "" };
    case "Write": return { title: `Write ${baseName(input.file_path)}`, code: "", note: input.file_path ?? "" };
    case "Read": return { title: `Read ${baseName(input.file_path)}`, code: "", note: input.file_path ?? "" };
    case "NotebookEdit": return { title: `Edit ${baseName(input.notebook_path)}`, code: "", note: input.notebook_path ?? "" };
    case "WebFetch": return { title: "Open a web page", code: "", note: input.url ?? "" };
    case "WebSearch": return { title: "Search the web", code: "", note: input.query ?? "" };
    case "ExitPlanMode": return { title: "Approve the plan", code: input.plan ?? "", note: "" };
    default: return { title: `Use ${request.toolName}`, code: JSON.stringify(input, null, 2).slice(0, 800), note: "" };
  }
}

export function suggestionLabel(suggestions) {
  const parts = suggestions.flatMap((s) => {
    if (s.type === "addRules") return (s.rules ?? []).map((r) => (r.ruleContent ? `${r.toolName}(${r.ruleContent})` : r.toolName));
    if (s.type === "addDirectories") return (s.directories ?? []).map((d) => `files in ${d}`);
    if (s.type === "setMode") return [`switch to ${s.mode} mode`];
    return [];
  });
  return parts.join(", ");
}
