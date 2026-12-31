// The Artifacts window: one top sheet, opened from the chat's header or an inline artifact card.
import { openOverlay, shared } from "herdr";
import { sheetLayout } from "./background.js";

export const artifactsStateKey = (terminal) => `claude-chat.artifacts.${terminal}`;
export const artifactsSheetKey = (terminal) => `sheet-artifacts-${terminal}`;

export function artifactsState(terminal) {
  return shared(artifactsStateKey(terminal)) ?? { artifacts: [] };
}

// geometry: { at, width, height, surface } from the chat that opened the window, as the background window takes it.
export function openArtifacts(terminal, selected, geometry) {
  const key = artifactsSheetKey(terminal);
  const { at, width, height, surface } = geometry;
  const body = {
    type: "block",
    radius: 10,
    border: { width: 1, color: "border" },
    content: { mod: "claude-chat", props: { terminal, artifacts: { selected } } },
  };
  openOverlay({ kind: "window", key, at, width, height, frame: "none",
    layout: sheetLayout({ body, title: "Artifacts", isOwned: false, key, at, width, height, surface }) });
}
