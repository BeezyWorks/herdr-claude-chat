#!/bin/sh
# Installs the Claude chat panel into the Herdr desktop app on this Mac. Safe to run again (after a git pull, say).
#   1. Copies the mods into Herdr.
#   2. Copies the Messages themes.
#   3. Installs jq, plus ffmpeg and whisper.cpp for voice input, with Homebrew.
#   4. Adds the chat's ⌘F to Herdr's keys.json.
#   5. Copies the Claude Code mods in claude-mods/ into ~/.claude/skills, where every new session loads them.
#   6. Adds the hooks and status line to ~/.claude/settings.json (backed up first).
set -eu
REPO=$(cd "$(dirname "$0")" && pwd)
HERDR="${HERDR_APP_HOME:-$HOME/.config/herdr-app}"
SETTINGS="$HOME/.claude/settings.json"

[ -d "$HERDR" ] || { echo "No Herdr app folder at $HERDR. Install and open Herdr first." >&2; exit 1; }

mkdir -p "$HERDR/mods" "$HERDR/themes"
# Copied, not linked: Herdr doesn't notice edits behind a symlinked mod folder. Run this again after a git pull.
for mod in "$REPO"/mods/*/; do
  name=$(basename "$mod")
  target="$HERDR/mods/$name"
  [ -L "$target" ] && rm "$target"
  mkdir -p "$target"
  rsync -a --delete --exclude '*.d.ts' --exclude jsconfig.json "$mod" "$target/"
done
cp "$REPO"/themes/*.json "$HERDR/themes/"
echo "Copied the mods and themes into Herdr."

# Herdr sees a key before the panel does, so ⌘F in a chat has to be in keys.json. One you've bound yourself is left alone.
KEYS="$HERDR/keys.json"

if command -v brew >/dev/null; then
  for formula in jq ffmpeg whisper-cpp; do
    brew list --formula "$formula" >/dev/null 2>&1 || brew install "$formula"
  done
else
  echo "No Homebrew: install jq (needed), and ffmpeg + whisper-cpp (for voice input) yourself." >&2
fi
command -v jq >/dev/null || { echo "jq is needed to update $SETTINGS." >&2; exit 1; }

if [ -f "$KEYS" ] && ! grep -q '"claude-chat.find"' "$KEYS"; then
  NEW_KEYS=$(jq '."mod:claude-chat" = ({"cmd-f": "claude-chat.find"} + (."mod:claude-chat" // {})) | .global = ({"cmd-f": "claude-chat.find"} + (.global // {}))' "$KEYS")
  printf '%s\n' "$NEW_KEYS" > "$KEYS"
  echo "Added ⌘F for the chat to $KEYS."
fi

# The artifact-viewer mod finds a session's artifacts and takes their pictures; the chat's Artifacts window reads what it writes.
CLAUDE_MODS="$HOME/.claude/skills"
mkdir -p "$CLAUDE_MODS"
for mod in "$REPO"/claude-mods/*/; do
  name=$(basename "$mod")
  mkdir -p "$CLAUDE_MODS/$name"
  rsync -a --delete --exclude .claude-plugin/types "$mod" "$CLAUDE_MODS/$name/"
done
echo "Copied the Claude Code mods to $CLAUDE_MODS (new sessions load them)."

mkdir -p "$(dirname "$SETTINGS")"
[ -f "$SETTINGS" ] || echo '{}' > "$SETTINGS"
cp "$SETTINGS" "$SETTINGS.backup-claude-chat"
HAS_STATUS_LINE=$(jq -r 'if .statusLine and (.statusLine.command // "" | test("usage-capture.sh") | not) then "yes" else "no" end' "$SETTINGS")
jq --arg hooks "$REPO/hooks" --arg hasStatusLine "$HAS_STATUS_LINE" '
  def ours: test("claude-chat|label-transcript.sh|open-chat.sh|usage-capture.sh|capture-ask.sh|answer-from-chat.sh");
  def hook($file; $timeout): {hooks: [{type: "command", command: ("\u0027" + $hooks + "/" + $file + "\u0027"), timeout: $timeout}]};
  def without_ours: map(.hooks |= map(select(.command | ours | not))) | map(select(.hooks | length > 0));
  .hooks.SessionStart = ((.hooks.SessionStart // []) | without_ours) + [hook("label-transcript.sh"; 5), hook("open-chat.sh"; 10)]
  | .hooks.UserPromptSubmit = ((.hooks.UserPromptSubmit // []) | without_ours) + [hook("label-transcript.sh"; 5)]
  | .hooks.PreToolUse = ((.hooks.PreToolUse // []) | without_ours)
  | .hooks.PermissionRequest = ((.hooks.PermissionRequest // []) | without_ours) + [hook("answer-from-chat.sh"; 600)]
  | if $hasStatusLine == "yes" then . else .statusLine = {type: "command", command: ("\u0027" + $hooks + "/usage-capture.sh\u0027"), padding: 0} end
' "$SETTINGS.backup-claude-chat" > "$SETTINGS"
echo "Added the hooks to $SETTINGS (the old copy is $SETTINGS.backup-claude-chat)."
if [ "$HAS_STATUS_LINE" = yes ]; then
  echo "You already have a status line, so it was left alone. The usage rings stay empty until you call" >&2
  echo "  $REPO/hooks/usage-capture.sh  from it (pipe it the same JSON)." >&2
fi

echo
echo "Done. Start a new Claude session in Herdr and it opens as a chat."
echo "Optional: pick the messages-light / messages-dark themes in your Herdr layout to match the chat."
