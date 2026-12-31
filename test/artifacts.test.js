import { test } from "node:test";
import assert from "node:assert/strict";
import { artifactsOfChat, artifactsOfSteps, manifestPath, openLabel, openTargets, parseManifest, stepPaths, SHOW_ARTIFACT_TOOL } from "../mods/claude-chat/artifacts.js";

const html = { id: "a1", path: "/private/tmp/s/report.html", title: "Report", kind: "html", version: 1 };
const notes = { id: "a2", path: "/Users/me/.claude/artifacts/notes.md", title: "Notes", kind: "md", version: 1 };
const done = (name, input) => ({ id: `${name}-${JSON.stringify(input)}`, name, input, output: "ok", isError: false });

test("the manifest is found by the transcript's session id", () => {
  assert.equal(manifestPath("/Users/me", "/Users/me/.claude/projects/p/abc-123.jsonl"), "/Users/me/.claude/artifacts/.sessions/abc-123.json");
});

test("a manifest keeps only well-formed artifacts", () => {
  const text = JSON.stringify({ artifacts: [html, { id: "x", path: "/a.pdf", kind: "pdf" }, { path: "/no-id.html", kind: "html" }] });
  assert.deepEqual(parseManifest(text).map((a) => a.id), ["a1"]);
});

test("open targets are local files with no flags, URLs or shell syntax", () => {
  assert.deepEqual(openTargets("open /tmp/a.html"), ["/tmp/a.html"]);
  assert.deepEqual(openTargets("open '/tmp/my file.html' /tmp/b.svg"), ["/tmp/my file.html", "/tmp/b.svg"]);
  assert.deepEqual(openTargets("open -a Zen /tmp/a.html"), []);
  assert.deepEqual(openTargets("open https://example.com"), []);
  assert.deepEqual(openTargets("open /tmp/a.html && rm x"), []);
});

test("Write, Edit, show_artifact and open name their files", () => {
  assert.deepEqual(stepPaths(done("Write", { file_path: "/a.html" })), ["/a.html"]);
  assert.deepEqual(stepPaths(done(SHOW_ARTIFACT_TOOL, { path: "/b.md" })), ["/b.md"]);
  assert.deepEqual(stepPaths(done("Bash", { command: "open /c.svg" })), ["/c.svg"]);
  assert.deepEqual(stepPaths(done("Read", { file_path: "/a.html" })), []);
});

test("a call's artifact is matched even when the manifest resolved its path", () => {
  const steps = [done("Write", { file_path: "/tmp/s/report.html" }), done("Bash", { command: "open /tmp/s/report.html" })];
  assert.deepEqual(artifactsOfSteps(steps, [html, notes]).map((a) => a.id), ["a1"]);
});

test("a running or failed call shows no card", () => {
  const running = { ...done("Write", { file_path: html.path }), output: null };
  const failed = { ...done("Write", { file_path: html.path }), isError: true };
  assert.deepEqual(artifactsOfSteps([running, failed], [html]), []);
});

test("a file outside the manifest shows no card", () => {
  assert.deepEqual(artifactsOfSteps([done("Write", { file_path: "/tmp/other.html" })], [html]), []);
});

test("the chat's artifacts are only those its own calls made, newest first", () => {
  const older = { ...html, addedAt: 1 };
  const newer = { id: "a3", path: "/tmp/s/chart.svg", title: "Chart", kind: "svg", version: 1, addedAt: 2 };
  const stranger = { id: "a4", path: "/Users/me/.claude/artifacts/old.html", title: "Old", kind: "html", version: 1, addedAt: 3 };
  const items = [
    { kind: "bubble", text: "hi" },
    { kind: "steps", steps: [done("Write", { file_path: older.path })] },
    { kind: "steps", steps: [done("Bash", { command: `open ${newer.path}` })] },
  ];
  assert.deepEqual(artifactsOfChat(items, [older, newer, stranger]).map((a) => a.id), ["a3", "a1"]);
});

test("a manifest keeps a claude.ai artifact link and drops any other", () => {
  const entry = { id: "a", path: "/x/page.html", kind: "html" };
  const [published, other] = parseManifest(JSON.stringify({
    artifacts: [{ ...entry, url: "https://claude.ai/code/artifact/0b1c-22" }, { ...entry, id: "b", url: "https://evil.example/artifact/1" }],
  }));
  assert.equal(published.url, "https://claude.ai/code/artifact/0b1c-22");
  assert.equal(other.url, undefined);
  assert.equal(openLabel(published), "Open on claude.ai");
  assert.equal(openLabel(other), "Open in browser");
});

test("a published Artifact call names its file", () => {
  assert.deepEqual(stepPaths({ name: "Artifact", input: { file_path: "/x/page.html" } }), ["/x/page.html"]);
  assert.deepEqual(stepPaths({ name: "Artifact", input: { action: "list" } }), []);
});
