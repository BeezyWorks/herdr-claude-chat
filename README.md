# Claude chat for Herdr

Talk to Claude Code in a Messages-style chat inside the [Herdr](https://herdr.app) desktop app, instead of reading the terminal.
The terminal is still running underneath. The chat reads its transcript and types into it for you.

- Claude's replies come in as chat bubbles. Tool calls show as snippets you can expand.
- Pictures show inline, and clicking one opens a viewer you can page through.
- Questions and permission prompts show as cards you can answer.
- `/` suggests slash commands and skills. `/usage` opens a usage sheet, and `/btw` opens a small side window.
- If you send a message while Claude is working, it waits in the chat. You can send it now, edit it or delete it. ■ stops Claude.
- The mic records your voice and turns it into text on your own Mac (whisper.cpp). The audio never leaves your machine.
- A shelf under the header pins the pull requests and Slack messages the chat is about: the branch's PR, plus any linked in the chat, with each PR's ticket and status (draft, in review, approved, conflicts, merged). Click one to open it. PRs need the `gh` CLI.
- Helpers (subagents) and background scripts get their own sheet: the layers button in the header lists them with a live status. Click a helper to watch its conversation, or a script to watch its output in a real terminal, in a rail on the right of the chat.
- ⌘F (or the magnifier in the header) searches your messages and Claude's replies for the words you type, and jumps to the one you pick. It's plain matching on your Mac, so it uses no tokens.
- Claude can mark a bubble as important, and pin things you'll want again (a dev server's URL, a file it made, a command) to a Pinned sheet in the header.
- The header shows the model, the session's token count and cost, and rings for your 5-hour and weekly limits.
  The buttons on the right open a shell in the project folder and the real terminal ("under the hood").

## Install

You need the Herdr desktop app, Claude Code, and Homebrew.

```sh
git clone https://github.com/BeezyWorks/herdr-claude-chat.git ~/herdr-claude-chat
~/herdr-claude-chat/install.sh
```

After that, any new Claude session you start in Herdr opens as a chat. Run `install.sh` again after a `git pull`.

The first time you use the mic, macOS asks to let Herdr use the microphone. The speech model (about 150 MB) also downloads then.

## What install.sh changes

- It copies `mods/*` into `~/.config/herdr-app/mods` and copies `themes/*` into `~/.config/herdr-app/themes`.
- It copies `claude-mods/*` into `~/.claude/skills`, where new Claude sessions load them. `artifact-viewer` finds the HTML, SVG and Markdown files Claude hands you and takes their pictures, for the chat's Artifacts window. HTML pictures need Chrome or a Playwright Chromium.
- It adds ⌘F for the chat to `~/.config/herdr-app/keys.json`, unless you've already bound it there.
- It adds four hooks to `~/.claude/settings.json`, which it backs up first:
  - `label-transcript.sh` tells the panel where the transcript is, and while the chat is open it asks Claude to write in chat style.
  - `open-chat.sh` opens new sessions in the chat.
  - `answer-from-chat.sh` (PermissionRequest) lets the chat answer permission prompts and Claude's questions. While a chat is open, it hands the prompt to the chat and waits for your answer there. The terminal's own prompt stays up meanwhile, and whichever you answer first wins. With no chat open it does nothing.
  - `usage-capture.sh` is the status line. It saves the usage numbers for the rings. If you already have a status line, it's left alone.

To remove everything, delete those hook entries the `claude-chat*` folders in `~/.config/herdr-app/mods`, and `~/.claude/skills/artifact-viewer`.

## Sessions on other machines

Herdr can run Claude on another machine and show it in your window. A hook on that machine can't open panes in your window, so it only marks the session.
`claude-chat-auto` is a tiny mod that opens the chat for marked sessions from your side. To use it, add it to your layout as a 1px block, for example next to another block in a column:

```json
{ "type": "block", "size": { "px": 1 }, "resizable": false, "content": { "mod": "claude-chat-auto" } }
```

Without it, local sessions still open as chats.

## Other machines

The chat panel runs on the Mac you're sitting at, even when the Claude session is on a remote machine. So voice always uses your local mic.
The hooks have to be on the machine where Claude runs, so run `install.sh` there too.

## Tests

`npm test` (about a minute) runs the real panel code and its real shell scripts against a pretend Herdr, Claude and clock (`test/support/rig.js`):
broken links, reloads mid-send, permission prompts, two Macs at once, and whole days of random use. Run it before `install.sh`.
`npm run test:mine` also opens copies of your own latest chats; it prints only counts.
