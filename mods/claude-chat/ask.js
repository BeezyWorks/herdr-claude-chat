// Claude Code's question dialog (the AskUserQuestion tool), answered from the chat. The capture-ask.sh hook saves
// the question as it's asked (the transcript gets it only once it's answered); the answer goes back as the keys a
// person would press. Each question lists its options, then "Type something else"; a multi-select question
// toggles with space and ends with a Next (or Submit) row. With several questions, a final tab confirms them all.

export function parseAsk(text, transcript) {
  try {
    const saved = JSON.parse(text);
    const questions = saved?.tool_input?.questions;
    if (!Array.isArray(questions) || questions.length === 0) return null;
    if (transcript.stepsById.get(saved.tool_use_id)?.output != null) return null;
    return { id: saved.tool_use_id ?? JSON.stringify(questions), input: { questions } };
  } catch {
    return null;
  }
}

export const emptyAnswer = () => ({ picked: [], other: "" });

export const isAnswered = (answer) => answer.picked.length > 0 || answer.other.trim().length > 0;

export function pick(question, answer, optionIndex) {
  if (!question.multiSelect) return { picked: [optionIndex], other: "" };
  const isPicked = answer.picked.includes(optionIndex);
  const picked = isPicked ? answer.picked.filter((i) => i !== optionIndex) : [...answer.picked, optionIndex];
  return { ...answer, picked: picked.sort((a, b) => a - b) };
}

const down = (count) => Array(Math.max(0, count)).fill("down");

// Steps for one question, starting with the cursor on its first option. A typed answer is a paste plus Enter.
function questionSteps(question, answer) {
  const otherRow = question.options.length;
  const other = answer.other.trim();
  if (!question.multiSelect) {
    return other ? [{ keys: down(otherRow) }, { text: other }] : [{ keys: [...down(answer.picked[0] ?? 0), "enter"] }];
  }
  const steps = [];
  let cursor = 0;
  for (const index of answer.picked) {
    steps.push({ keys: [...down(index - cursor), "space"] });
    cursor = index;
  }
  if (other) return [...steps, { keys: down(otherRow - cursor) }, { text: other }, { keys: ["enter"] }];
  return [...steps, { keys: [...down(otherRow + 1 - cursor), "enter"] }];
}

export function answerSteps(questions, answers) {
  const steps = questions.flatMap((question, index) => questionSteps(question, answers[index] ?? emptyAnswer()));
  return questions.length > 1 ? [...steps, { keys: ["enter"] }] : steps;
}
