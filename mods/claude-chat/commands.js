// Slash commands the chat can suggest: Claude Code's common built-ins plus the skills and commands on disk.
import * as fs from "fs/promises";

const BUILT_INS = [
  ["btw", "Ask a side question in a floating window"],
  ["clear", "Start a new conversation"],
  ["compact", "Summarize the conversation to free up context"],
  ["context", "Show what's using the context window"],
  ["model", "Switch the model"],
  ["usage", "Show plan usage"],
  ["cost", "Show this session's cost"],
  ["config", "Open settings (opens in the terminal)"],
  ["resume", "Resume an earlier conversation (opens in the terminal)"],
  ["memory", "Edit memory files"],
  ["review", "Review a pull request"],
  ["mcp", "Manage MCP servers (opens in the terminal)"],
  ["help", "Show help"],
].map(([name, description]) => ({ name, description, source: "built-in" }));

const frontmatterField = (text, field) =>
  text.match(new RegExp(`^${field}:\\s*["']?(.+?)["']?\\s*$`, "m"))?.[1]?.trim() ?? "";

async function listDir(path) {
  try {
    return (await fs.exists(path)) ? await fs.readdir(path) : [];
  } catch (error) {
    console.log(`claude-chat: couldn't list ${path}: ${error}`);
    return [];
  }
}

async function readSkills(folder, source) {
  const names = await listDir(folder);
  const skills = await Promise.all(names.map(async (name) => {
    try {
      const file = `${folder}/${name}/SKILL.md`;
      if (!(await fs.exists(file))) return null;
      const text = await fs.readFile(file, "utf8");
      return { name: frontmatterField(text, "name") || name, description: frontmatterField(text, "description"), source };
    } catch (error) {
      console.log(`claude-chat: couldn't read skill ${name}: ${error}`);
      return null;
    }
  }));
  return skills.filter(Boolean);
}

async function readCommands(folder, source) {
  const names = (await listDir(folder)).filter((n) => n.endsWith(".md"));
  return Promise.all(names.map(async (file) => {
    const text = await fs.readFile(`${folder}/${file}`, "utf8").catch(() => "");
    return { name: file.replace(/\.md$/, ""), description: frontmatterField(text, "description"), source };
  }));
}

export async function loadCommands(home, projectFolder) {
  const found = await Promise.all([
    projectFolder ? readSkills(`${projectFolder}/.claude/skills`, "project") : [],
    projectFolder ? readCommands(`${projectFolder}/.claude/commands`, "project") : [],
    readSkills(`${home}/.claude/skills`, "yours"),
    readCommands(`${home}/.claude/commands`, "yours"),
  ]);
  const byName = new Map();
  for (const command of [...found.flat(), ...BUILT_INS]) {
    if (!byName.has(command.name)) byName.set(command.name, command);
  }
  return [...byName.values()];
}

export function matchCommands(commands, draft) {
  const match = draft.match(/^\/([\w:-]*)$/);
  if (!match) return [];
  const query = match[1].toLowerCase();
  const starts = commands.filter((c) => c.name.toLowerCase().startsWith(query));
  const contains = commands.filter((c) => !c.name.toLowerCase().startsWith(query) && c.name.toLowerCase().includes(query));
  return [...starts, ...contains];
}
