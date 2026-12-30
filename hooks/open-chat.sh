#!/bin/bash
# SessionStart: open a new Claude session in Herdr as the chat panel, terminal hidden.
[ -n "${HC_TERMINAL_ID:-}" ] && [ "${CLAUDE_CODE_ENTRYPOINT:-}" = "cli" ] || exit 0
PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
command -v herdr-app >/dev/null && command -v jq >/dev/null || exit 0

source=$(jq -r '.source // empty' 2>/dev/null)
[ "$source" = "startup" ] || [ "$source" = "resume" ] || exit 0

marker="$HOME/.config/herdr-app/data/claude-chat/$HC_TERMINAL_ID.chat-pane"
[ -f "$marker" ] && exit 0

pane=$(herdr-app ls | jq -r --arg t "$HC_TERMINAL_ID" \
  '.spaces[].tabs[].terminals[] | select(.terminal == $t) | .pane' | head -1)
[ -n "$pane" ] || exit 0

args=$(jq -nc --arg p "$pane" --arg t "$HC_TERMINAL_ID" \
  '{direction: "right", pane: $p, mod: "claude-chat", props: {terminal: $t}}')
chat=$(herdr-app do pane.split "$args" | jq -r '.pane // empty')
[ -n "$chat" ] || exit 0

echo "$chat" > "$marker"
herdr-app do pane.zoom "$(jq -nc --arg p "$chat" '{pane: $p}')" >/dev/null
exit 0
