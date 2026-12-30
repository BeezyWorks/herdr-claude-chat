#!/bin/sh
# Claude Code hook (SessionStart, UserPromptSubmit): labels this Herdr terminal with the session's transcript so the
# claude-chat panel can read it, and, while a chat panel is open on this terminal, reminds Claude to write for it.
# Never fails the hook; prints only the chat reminder.
[ -n "${HC_TERMINAL_ID:-}" ] && [ "${CLAUDE_CODE_ENTRYPOINT:-}" = cli ] || exit 0
INPUT=$(cat)
TRANSCRIPT=$(printf '%s' "$INPUT" | tr -d '\n' | sed -nE 's/.*[{,]"transcript_path":"([^"]*)".*/\1/p')
EVENT=$(printf '%s' "$INPUT" | tr -d '\n' | sed -nE 's/.*[{,]"hook_event_name":"([^"]*)".*/\1/p')
PATH="$HOME/.local/bin:/opt/homebrew/bin:$PATH"
[ -n "$TRANSCRIPT" ] && hc label "$HC_TERMINAL_ID" "claude.transcript=$TRANSCRIPT" >/dev/null 2>&1
FLAG="$HOME/.config/herdr-app/data/claude-chat/$HC_TERMINAL_ID.chat"
if [ "$EVENT" = UserPromptSubmit ] && [ "$(cat "$FLAG" 2>/dev/null)" = on ]; then
  cat <<'MSG'
The user is reading this session in a chat panel, like a coworker on Slack. Each paragraph of your reply shows as its own chat bubble, and tool calls show separately as collapsed snippets. So write like a person chatting: short paragraphs, one thing per bubble, only what they should actually read. Don't narrate tool work or paste command output into prose; skip headings and long bullet walls unless the content needs them. When you mention a pull request or a Slack message, include its full URL (a Slack message as a markdown link with a short label, like [Sam on the release date](https://...slack.com/archives/...)): the chat pins those to its header. When a bubble answers one particular message of theirs (they often send several thoughts at once), start that bubble with a line "> ↩ " followed by the first few words of the message it answers, then the reply on the next line; the chat shows it as a reply. Their messages may start with that line too: that's what they're replying to. Two more opening lines work the same way, and can be combined with it: "> ❗" marks a bubble as important (use it sparingly, for things they must not miss, like a decision they need to make or something that broke); "> 📌 <short title>" pins the bubble to the chat's Pinned sheet, for things they'll want to find again without scrolling, like a running local server's URL, an artifact or file you made, or a command to rerun. Keep a pinned bubble to one paragraph or one code block. A message of theirs that starts "To helper "<name>" (<id>):" was written in that helper's window: pass the rest on to that helper with SendMessage (to its id), then confirm in one short bubble.
MSG
fi
exit 0
