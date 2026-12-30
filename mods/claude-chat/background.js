// The "In the background" window: one top sheet with every helper and script on the left and the chosen one on
// the right. Picking another item reopens the same overlay key with a new layout, so it swaps in place.
import { openOverlay, shared, setShared, terminals, hc } from "herdr";

export const SHEET_BAR_HEIGHT = 34;
export const BACKGROUND_LIST_WIDTH = 260;
export const SCRIPT_HEADER_HEIGHT = 56;

export const backgroundStateKey = (terminal) => `claude-chat.background.${terminal}`;
export const backgroundSheetKey = (terminal) => `sheet-background-${terminal}`;
const scriptViewersKey = (terminal) => `claude-chat.script-viewers.${terminal}`;

export const BackgroundKind = Object.freeze({ Helper: "helper", Script: "script" });

const machineOf = (address) => (address?.includes("/") ? address.split("/")[0] : "");

// Kept in step with sheetLayout in claude-chat-bar/main.js.
export function sheetLayout({ terminal, content, body, title, isOwned, key, at, width, height, surface }) {
  const inner = body ?? { type: "block", radius: 10, border: { width: 1, color: "border" }, content: content ?? { terminal } };
  return {
    type: "column",
    children: [
      { type: "column", background: surface, padding: [8, 10], children: [inner] },
      { type: "block", size: { px: SHEET_BAR_HEIGHT }, content: { mod: "claude-chat-bar", props: { title, terminal, content, body, isOwned, key, at, width, height, surface } } },
    ],
  };
}

export function backgroundState(terminal) {
  return shared(backgroundStateKey(terminal)) ?? { items: [] };
}

export function defaultSelection(items) {
  return (items.find((i) => i.status === "running") ?? items[0])?.id ?? null;
}

async function scriptViewer(terminal, script) {
  const viewers = shared(scriptViewersKey(terminal)) ?? {};
  const existing = viewers[script.id];
  if (existing && terminals().some((t) => t.address === existing && t.state !== "finished")) return { address: existing };
  const machine = machineOf(terminal);
  const tail = `tail -n +1 -f '${script.outputPath.replaceAll("'", "'\\''")}'`;
  const result = await hc(["run", "--json", "--bg", "--no-parent", ...(machine ? ["--on", machine] : []), tail]);
  const address = result.code === 0 ? JSON.parse(result.stdout).address : null;
  if (!address) return { error: (result.stderr || result.stdout).trim() };
  setShared(scriptViewersKey(terminal), { ...(shared(scriptViewersKey(terminal)) ?? {}), [script.id]: address });
  return { address };
}

function helperProps(state, item) {
  return { id: item.id, description: item.description, type: item.type, model: item.model, prompt: item.prompt,
    agentId: item.agentId, sessionPath: state.sessionPath, parentModel: state.parentModel };
}

async function detailNode(terminal, state, item) {
  if (!item) return { type: "block", content: { mod: "claude-chat", props: { terminal, emptyBackground: true } } };
  if (item.kind === BackgroundKind.Helper) {
    return { type: "block", content: { mod: "claude-chat", props: { terminal, helper: helperProps(state, item) } } };
  }
  const viewer = await scriptViewer(terminal, item);
  return {
    type: "column",
    children: [
      { type: "block", size: { px: SCRIPT_HEADER_HEIGHT }, content: { mod: "claude-chat", props: { terminal, scriptHeader: { id: item.id, error: viewer.error ?? null } } } },
      ...(viewer.address ? [{ type: "block", content: { terminal: viewer.address } }] : []),
    ],
  };
}

// geometry: { at, width, height, surface } from the chat that first opened the window.
export async function openBackground(terminal, selected, geometry) {
  const state = backgroundState(terminal);
  const item = state.items.find((i) => [i.id, i.taskId, i.agentId].includes(selected)) ?? null;
  const body = {
    type: "row",
    radius: 10,
    border: { width: 1, color: "border" },
    divider: { width: 1, color: "border" },
    children: [
      { type: "block", size: { px: BACKGROUND_LIST_WIDTH }, content: { mod: "claude-chat", props: { terminal, background: { selected: item?.id ?? null, geometry } } } },
      await detailNode(terminal, state, item),
    ],
  };
  const key = backgroundSheetKey(terminal);
  const { at, width, height, surface } = geometry;
  openOverlay({ kind: "window", key, at, width, height, frame: "none",
    layout: sheetLayout({ body, title: "In the background", isOwned: false, key, at, width, height, surface }) });
}
