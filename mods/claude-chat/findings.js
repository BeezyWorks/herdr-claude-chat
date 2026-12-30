// A findings card: a bubble that opens with "> 📋 <title>" and lists numbered findings, each
// "N. **Title** · tag · tag" with indented "Wrong: …", "Fix: …" and any other detail lines under it.
// The "Suggested" tag pre-ticks a finding; it isn't shown as a tag.

const ITEM_LINE = /^(\d+)[.)]\s+\*\*(.+?)\*\*\s*(?:[·—–-]\s*(.*))?$/;
const WRONG_LINE = /^(?:wrong|what's wrong|problem):\s*/i;
const FIX_LINE = /^(?:fix|what i'd do|i'd):\s*/i;
const SUGGESTED_TAG = /^suggested$/i;

export const TagTone = Object.freeze({ Seen: "seen", Code: "code", Plain: "plain" });

export const tagTone = (tag) => (/^seen\b/i.test(tag) ? TagTone.Seen : /code|unverified|guess/i.test(tag) ? TagTone.Code : TagTone.Plain);

const newFinding = (match) => {
  const tags = (match[3] ?? "").split("·").map((t) => t.trim()).filter(Boolean);
  return {
    number: Number(match[1]),
    title: match[2].trim(),
    tags: tags.filter((t) => !SUGGESTED_TAG.test(t)),
    isSuggested: tags.some((t) => SUGGESTED_TAG.test(t)),
    wrong: "",
    fix: "",
    extra: [],
  };
};

const withDetail = (finding, line) => {
  if (WRONG_LINE.test(line)) return { ...finding, wrong: line.replace(WRONG_LINE, "") };
  if (FIX_LINE.test(line)) return { ...finding, fix: line.replace(FIX_LINE, "") };
  return { ...finding, extra: [...finding.extra, line] };
};

export function parseFindings(body) {
  const intro = [];
  const findings = [];
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    const item = line.match(ITEM_LINE);
    if (item) findings.push(newFinding(item));
    else if (findings.length === 0) intro.push(raw);
    else if (line) findings[findings.length - 1] = withDetail(findings.at(-1), line);
  }
  return { intro: intro.join("\n").trim(), findings };
}

export const pickedNumbers = (answerBody) => new Set([...answerBody.matchAll(/(?:^|[\s;:,])(\d+)\./g)].map((m) => Number(m[1])));

export const answerText = (label, findings, picked) =>
  `${label}: ${findings.filter((f) => picked.has(f.number)).map((f) => `${f.number}. ${f.title}`).join("; ")}`;
