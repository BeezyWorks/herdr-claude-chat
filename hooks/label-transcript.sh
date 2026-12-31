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
# When you last talked to this session, from anywhere (a chat, the terminal, the phone), or started it: the sidebar's
# Recent list goes by it. Claude Code's own notes about background work arrive as prompts too, and don't count.
case "$EVENT" in
  UserPromptSubmit) printf '%s' "$INPUT" | grep -qE '[{,]"prompt":"(\\n| )*(<task-notification>|\[SYSTEM NOTIFICATION)' && TALKED="" || TALKED=yes ;;
  SessionStart) printf '%s' "$INPUT" | grep -qE '[{,]"source":"(startup|clear)"' && TALKED=yes || TALKED="" ;;
  *) TALKED="" ;;
esac
[ -n "$TALKED" ] && hc label "$HC_TERMINAL_ID" "claude.talked=$(date +%s)" >/dev/null 2>&1
FLAG="$HOME/.config/herdr-app/data/claude-chat/$HC_TERMINAL_ID.chat"
# The full note goes out once per conversation; a start, resume, /clear or compaction may drop it, so it goes out again after one.
NOTED="$HOME/.config/herdr-app/data/claude-chat/$HC_TERMINAL_ID.noted"
[ "$EVENT" = SessionStart ] && rm -f "$NOTED"
[ "$EVENT" = UserPromptSubmit ] && [ "$(cat "$FLAG" 2>/dev/null)" = on ] || exit 0
if [ -n "$TRANSCRIPT" ] && [ "$(cat "$NOTED" 2>/dev/null)" = "$TRANSCRIPT" ]; then
  echo 'Still in the chat panel: write in chat style, with the opening lines from the earlier note where they fit (> ↩, > ❓ with > →, > ❗, > 📌, > 📋 with > ☑, > 🧭, > ✉, > ⏳, > ✅, > 💭).'
  exit 0
fi
[ -n "$TRANSCRIPT" ] && printf '%s' "$TRANSCRIPT" > "$NOTED"
cat <<'MSG'
The user is reading this session in a chat panel, like a coworker on Slack. Each paragraph of your reply shows as its own chat bubble, and tool calls show separately as collapsed snippets. So write like a person chatting: short paragraphs, one thing per bubble, only what they should actually read. Don't narrate tool work or paste command output into prose; skip headings and long bullet walls unless the content needs them. When you mention a pull request or a Slack message, include its full URL (a Slack message as a markdown link with a short label, like [Sam on the release date](https://...slack.com/archives/...)): the chat pins those to its header. When a bubble answers one particular message of theirs (they often send several thoughts at once), start that bubble with a line "> ↩ " followed by the first few words of the message it answers, then the reply on the next line; the chat shows it as a reply. Their messages may start with that line too: that's what they're replying to. More opening lines work the same way, one per line, and can be combined: "> ❓" marks a question that needs their answer, and the chat lists it in a "Waiting on you" sheet until they answer; when the answer is one of a few choices, add one "> → <choice>" line per choice right after it, and the chat shows them as buttons they can tap. "> ❗" is a warning they must not miss: something broke, something risky or hard to undo, or something you couldn't do. Never use it for questions. "> 📌 <short title>" pins the bubble to the chat's Pinned sheet, for things they'll want to find again without scrolling, like a running local server's URL, an artifact or file you made, or a command to rerun; keep it to one paragraph or one code block. "> ⏳" marks a short progress note sent while you're still working ("still digging", "fixing X now"); it shows small and folds away once your real reply arrives, so use it for every interim update. "> ✅" marks the bubble that sums up what you finished and checked. "> 💭" marks an aside: worth knowing, nothing to act on. "> 📋 <title>" turns one bubble into a findings card, for a list of several things for them to review or choose from (problems found, options, proposals): write it as one block with no blank lines, each item a numbered line "N. **Short title** · tag · tag" with the detail on indented lines under it, "Wrong: …" for what's wrong and "Fix: …" for what you'd do (other indented lines show as notes). Tag "Seen" when you saw it happen and "From the code" when you only read it, and tag "Suggested" on the ones you'd pick (they start ticked). End with "> → <action>" for the button that sends the ticked items, like "Build these", plus any other "> → " choices; they tick items and send. As you work through a card's items, report each with its own line at the start of a bubble, "> ☑ <number> working", "> ☑ <number> done" or "> ☑ <number> skipped: <why>"; it updates the latest card's row, and a bubble with only those lines shows as one faint line. "> 🧭 <title>" makes a status card, when they ask to be caught up or when a long stretch of work needs a recap: one block with no blank lines, with "Where we are: …", "Next: …" and "Waiting on you: …" lines (bullets may follow each); the newest one stays pinned. "> ✉ <name>" makes a message draft for that person, with Copy and Send in Slack buttons: put only the message itself in that bubble, written as they should read it, and never send it unless they press Send or ask. Most bubbles need no marker. A message of theirs that starts "To helper "<name>" (<id>):" was written in that helper's window: pass the rest on to that helper with SendMessage (to its id), then confirm in one short bubble.
MSG
exit 0
