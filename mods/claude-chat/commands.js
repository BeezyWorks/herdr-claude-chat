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
  ["code-review", "Review the current diff for bugs"],
  ["simplify", "Clean up the changed code"],
  ["security-review", "Security review of the pending changes"],
  ["init", "Write a CLAUDE.md for this project"],
  ["loop", "Run a prompt on a repeating interval"],
  ["schedule", "Schedule a cloud agent"],
  ["run", "Launch and drive the app to see a change working"],
  ["rewind", "Go back to an earlier point in the chat (opens in the terminal)"],
  ["permissions", "Manage tool permissions (opens in the terminal)"],
  ["agents", "Manage subagents (opens in the terminal)"],
  ["hooks", "Manage hooks (opens in the terminal)"],
  ["plugin", "Manage plugins (opens in the terminal)"],
  ["add-dir", "Add a working folder"],
  ["export", "Export the conversation"],
  ["status", "Show version, model and account"],
  ["doctor", "Check the installation"],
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

// Plugin skills are invoked as plugin:skill.
async function readPluginSkills(pluginsFolder) {
  const roots = [];
  for (const area of ["synced", "cache"]) {
    for (const group of await listDir(`${pluginsFolder}/${area}`)) {
      for (const plugin of await listDir(`${pluginsFolder}/${area}/${group}`)) roots.push({ plugin, folder: `${pluginsFolder}/${area}/${group}/${plugin}/skills` });
    }
  }
  const found = await Promise.all(roots.map(({ plugin, folder }) => readSkills(folder, plugin)
    .then((skills) => skills.map((skill) => ({ ...skill, name: `${plugin}:${skill.name}` })))));
  return found.flat();
}

export async function loadCommands(home, projectFolder) {
  const found = await Promise.all([
    projectFolder ? readSkills(`${projectFolder}/.claude/skills`, "project") : [],
    projectFolder ? readCommands(`${projectFolder}/.claude/commands`, "project") : [],
    readSkills(`${home}/.claude/skills`, "yours"),
    readCommands(`${home}/.claude/commands`, "yours"),
    readPluginSkills(`${home}/.claude/plugins`),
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
