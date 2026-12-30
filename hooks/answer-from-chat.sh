#!/bin/sh
# Claude Code hook (PermissionRequest): while a chat panel is open on this terminal, offers the request to the panel
# and waits for its answer: a permission (allow, always allow, deny) or the answers to a question. The terminal's
# own prompt stays up meanwhile, and whichever answers first wins. With no chat, or once the prompt is answered in
# the terminal, it steps aside with no decision.
[ -n "${HC_TERMINAL_ID:-}" ] || exit 0
DIR="$HOME/.config/herdr-app/data/claude-chat"
[ "$(cat "$DIR/$HC_TERMINAL_ID.chat" 2>/dev/null)" = on ] || exit 0
PATH="$HOME/.local/bin:/opt/homebrew/bin:$PATH"
REQUEST="$DIR/$HC_TERMINAL_ID.request.json"
ANSWER="$DIR/$HC_TERMINAL_ID.answer"
ID="$$-$(date +%s)"
INPUT=$(cat)
printf '{"id":"%s","request":%s}\n' "$ID" "$INPUT" > "$REQUEST.tmp" && mv "$REQUEST.tmp" "$REQUEST"
START=$(date +%s)
LAST_CHECK=$START
# The answer file is the request id on its first line and the hook's output on the rest.
while [ $(( $(date +%s) - START )) -lt 590 ]; do
  grep -q "\"$ID\"" "$REQUEST" 2>/dev/null || exit 0
  if [ "$(head -n 1 "$ANSWER" 2>/dev/null)" = "$ID" ]; then
    tail -n +2 "$ANSWER"
    rm -f "$ANSWER" "$REQUEST"
    exit 0
  fi
  NOW=$(date +%s)
  if [ $(( NOW - START )) -ge 3 ] && [ $(( NOW - LAST_CHECK )) -ge 2 ]; then
    LAST_CHECK=$NOW
    hc get "$HC_TERMINAL_ID" 2>/dev/null | grep -q '"state":"blocked"' || { rm -f "$REQUEST"; exit 0; }
  fi
  sleep 0.3
done
rm -f "$REQUEST"
exit 0
