#!/bin/sh
# Claude Code status line: prints nothing (the terminal keeps its plain footer) and saves the status JSON
# (rate limits, context, cost) where the claude-chat panel reads it: one file per Herdr terminal, plus the latest.
DIR="$HOME/.config/herdr-app/data/claude-chat/usage"
mkdir -p "$DIR"
INPUT=$(cat)
printf '%s' "$INPUT" > "$DIR/latest.json.tmp" && mv "$DIR/latest.json.tmp" "$DIR/latest.json"
if [ -n "${HC_TERMINAL_ID:-}" ]; then
  printf '%s' "$INPUT" > "$DIR/$HC_TERMINAL_ID.json.tmp" && mv "$DIR/$HC_TERMINAL_ID.json.tmp" "$DIR/$HC_TERMINAL_ID.json"
fi
exit 0
