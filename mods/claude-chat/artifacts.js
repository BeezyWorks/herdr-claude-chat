// The Artifacts window and the inline artifact cards. The artifact-viewer Claude Code mod decides what counts as an
// artifact and takes the HTML snapshots; it writes one manifest per session, which this side only reads.
export const ARTIFACT_LIST_WIDTH = 260;
export const SNAPSHOT_ASPECT = 1600 / 1280;
export const SHOW_ARTIFACT_TOOL = "mcp__artifact-viewer__show_artifact";

export const ArtifactKind = Object.freeze({ Html: "html", Svg: "svg", Markdown: "md" });


export const manifestPath = (home, transcriptPath) =>
  `${home}/.claude/artifacts/.sessions/${transcriptPath.split("/").pop().replace(/\.jsonl$/, "")}.json`;

const KINDS = new Set(Object.values(ArtifactKind));

export function parseManifest(text) {
  const parsed = JSON.parse(text);
  const list = Array.isArray(parsed?.artifacts) ? parsed.artifacts : [];
  return list
    .filter((a) => typeof a?.id === "string" && typeof a.path === "string" && KINDS.has(a.kind))
    .map((a) => ({ ...a, url: isClaudeArtifactUrl(a.url) ? a.url : undefined }));
}

const CLAUDE_ARTIFACT_URL = /^https:\/\/claude\.ai\/(code\/)?artifact\/[A-Za-z0-9-]+$/;

function isClaudeArtifactUrl(url) {
  return typeof url === "string" && CLAUDE_ARTIFACT_URL.test(url);
}

export function openLabel(artifact) {
  return artifact.url ? "Open on claude.ai" : "Open in browser";
}

const OPEN_COMMAND = /^\s*open\s+(.+?)\s*$/;
const OPEN_ARGUMENT = /"([^"]+)"|'([^']+)'|(\S+)/g;

// Kept in step with parseOpenTargets in the artifact-viewer mod, which answers these calls without a browser.
export function openTargets(command) {
  const args = OPEN_COMMAND.exec(command ?? "")?.[1];
  if (!args || /[;&|`$<>]/.test(args)) return [];
  const targets = [...args.matchAll(OPEN_ARGUMENT)].map((m) => m[1] ?? m[2] ?? m[3] ?? "");
  return targets.every((t) => !t.startsWith("-") && !/^[a-z]+:\/\//i.test(t)) ? targets : [];
}

export function stepPaths(step) {
  const input = step.input ?? {};
  if ((step.name === "Write" || step.name === "Edit") && typeof input.file_path === "string") return [input.file_path];
  if (step.name === "Artifact" && typeof input.file_path === "string") return [input.file_path];
  if (step.name === SHOW_ARTIFACT_TOOL && typeof input.path === "string") return [input.path];
  if (step.name === "Bash") return openTargets(input.command);
  return [];
}

// The manifest holds resolved paths (/private/tmp/...), while a call may name the same file as /tmp/... or ~/...
const isSameFile = (manifestPath, named) =>
  manifestPath === named || manifestPath.endsWith(named.replace(/^~(?=\/)/, "")) || named.endsWith(manifestPath);

export function artifactsOfSteps(steps, artifacts) {
  const found = [];
  for (const step of steps) {
    if (step.isError || step.output === null) continue;
    for (const named of stepPaths(step)) {
      const artifact = artifacts.find((a) => isSameFile(a.path, named));
      if (artifact && !found.includes(artifact)) found.push(artifact);
    }
  }
  return found;
}

// Only what this conversation's own tool calls made or opened, newest first: the manifest can hold more.
export function artifactsOfChat(items, artifacts) {
  const steps = items.filter((i) => Array.isArray(i.steps)).flatMap((i) => i.steps);
  return artifactsOfSteps(steps, artifacts).sort((x, y) => (y.addedAt ?? 0) - (x.addedAt ?? 0));
}
