#!/bin/bash
# SessionStart: open a new Claude session in Herdr as the chat panel, terminal hidden.
# Labels the terminal claude.chat=open; the claude-chat-auto mod, wherever this session is being looked at, opens the chat.
# Without that mod running on this Mac (no fresh heartbeat), opens it here directly, which only works for local sessions.
[ -n "${HC_TERMINAL_ID:-}" ] && [ "${CLAUDE_CODE_ENTRYPOINT:-}" = "cli" ] || exit 0
PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
HEARTBEAT_FRESH_S=60

source=$(jq -r '.source // empty' 2>/dev/null)
[ "$source" = "startup" ] || [ "$source" = "resume" ] || exit 0

hc label "$HC_TERMINAL_ID" claude.chat=open >/dev/null 2>&1

heartbeat="$HOME/.config/herdr-app/data/claude-chat/auto-open.heartbeat"
if [ -f "$heartbeat" ]; then
  age=$(( $(date +%s) - $(cat "$heartbeat") / 1000 ))
  [ "$age" -lt "$HEARTBEAT_FRESH_S" ] && exit 0
fi

command -v herdr-app >/dev/null && command -v jq >/dev/null || exit 0
marker="$HOME/.config/herdr-app/data/claude-chat/$HC_TERMINAL_ID.chat-pane"
[ -f "$marker" ] && exit 0

pane=$(herdr-app ls 2>/dev/null | jq -r --arg t "$HC_TERMINAL_ID" \
  '.spaces[].tabs[].terminals[] | select(.terminal == $t) | .pane' | head -1)
[ -n "$pane" ] || exit 0

args=$(jq -nc --arg p "$pane" --arg t "$HC_TERMINAL_ID" \
  '{direction: "right", pane: $p, mod: "claude-chat", props: {terminal: $t}}')
chat=$(herdr-app do pane.split "$args" | jq -r '.pane // empty')
[ -n "$chat" ] || exit 0

echo "$chat" > "$marker"
herdr-app do pane.zoom "$(jq -nc --arg p "$chat" '{pane: $p}')" >/dev/null
exit 0
