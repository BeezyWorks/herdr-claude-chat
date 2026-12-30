#!/bin/sh
# Claude Code hook (PreToolUse, AskUserQuestion): saves the question for the claude-chat panel, which draws it as a
# card. Claude Code writes the question to the transcript only once it's answered, so the panel can't read it there.
# Never blocks the question and prints nothing.
[ -n "${HC_TERMINAL_ID:-}" ] || exit 0
DIR="$HOME/.config/herdr-app/data/claude-chat"
mkdir -p "$DIR" && cat > "$DIR/$HC_TERMINAL_ID.ask.json"
exit 0
