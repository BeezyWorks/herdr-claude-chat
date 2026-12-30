// Parsers for the richer chat pieces: status cards, drafts for other people, plugin requests, pasted text and ticket links.

const STATUS_SECTION = /^(where we are|where things stand|next|next steps|what's next|waiting on you|needs you)\s*:\s*(.*)$/i;

export const StatusSection = Object.freeze({ Now: "Where we are", Next: "What's next", You: "Waiting on you" });

const sectionOf = (label) => {
  const key = label.toLowerCase();
  if (key.startsWith("where")) return StatusSection.Now;
  if (key.startsWith("next") || key.startsWith("what's")) return StatusSection.Next;
  return StatusSection.You;
};

export function parseStatus(body) {
  const sections = [];
  const intro = [];
  for (const line of body.split("\n")) {
    const match = line.trim().match(STATUS_SECTION);
    if (match) sections.push({ label: sectionOf(match[1]), lines: match[2] ? [match[2]] : [] });
    else if (sections.length === 0) intro.push(line);
    else sections[sections.length - 1].lines.push(line.replace(/^ {2,}/, ""));
  }
  return { intro: intro.join("\n").trim(), sections: sections.map((s) => ({ label: s.label, text: s.lines.join("\n").trim() })) };
}

const PLUGIN_MESSAGE = /^The (.+?) plugin sent a message:\s*(?:\[[^\]\n]+\]\s*)?([\s\S]*)$/;

export function parsePluginMessage(text) {
  const match = text.trim().match(PLUGIN_MESSAGE);
  return match ? { plugin: match[1], body: match[2].trim() } : null;
}

const PASTE_BLOCK = /<pasted_content[^>]*>([\s\S]*?)(?:<\/pasted_content[^>]*>|$)/g;
export const PASTE_TAG = /<\/?pasted_content[^>]*>/g;
const PRONOUNS = new Set(["he", "she", "they", "his", "her", "their", "it", "i", "you", "we", "this", "that", "the"]);
const SPEAKER = /\b([a-z]+)'s (?:response|reply|message|answer)|\bfrom ([a-z]+)\b|\b([a-z]+) (?:says|said|wants|wrote|replied|asks|asked)\b/gi;

const speakerOf = (words) => {
  for (const match of words.matchAll(SPEAKER)) {
    const name = (match[1] ?? match[2] ?? match[3]).toLowerCase();
    if (!PRONOUNS.has(name)) return name[0].toUpperCase() + name.slice(1);
  }
  return null;
};

// Your own words, and each pasted block with who it's from when your words say so ("sam's response:", "from Alex").
export function splitPastes(text) {
  const pastes = [...text.matchAll(PASTE_BLOCK)].map((m) => m[1].trim()).filter(Boolean);
  if (pastes.length === 0) return null;
  const own = text.replace(PASTE_BLOCK, "").replace(/\n{3,}/g, "\n\n").trim();
  return { own, pastes, from: speakerOf(own) };
}

// Links every ticket id outside code and existing links, from a local config so no workspace URL lives in the repo.
export function linkTickets(markdown, config) {
  if (!config?.pattern || !config?.url) return markdown;
  const ticket = new RegExp(`(^|[^\\w/\\[-])(${config.pattern})(?![\\w-]|\\]\\()`, "g");
  return markdown.split(/(```[\s\S]*?```|`[^`\n]*`|\[[^\]]*\]\([^)]*\))/g)
    .map((part, index) => (index % 2 === 1 ? part : part.replace(ticket, (_m, lead, id) => `${lead}[${id}](${config.url.replace("{id}", id)})`)))
    .join("");
}

export function collectTickets(texts, config) {
  if (!config?.pattern) return [];
  const ticket = new RegExp(`\\b(${config.pattern})\\b(?:\\s*[(:—–-]\\s*([^)\\n]{4,80}))?`, "g");
  const found = new Map();
  texts.forEach((text) => {
    for (const match of text.matchAll(ticket)) {
      const title = match[2]?.replace(/[*_`]/g, "").trim();
      const existing = found.get(match[1]);
      found.delete(match[1]);
      found.set(match[1], { id: match[1], title: existing?.title ?? title ?? null });
    }
  });
  return [...found.values()].reverse();
}
