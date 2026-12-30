import { View, div } from "gpui-kit";
import { terminals, panes, run, shared, setShared, appHome, checking } from "herdr";
import * as fs from "fs/promises";

// The open-chat hook labels each new Claude session's terminal claude.chat=open, on whichever machine it runs.
// This mod lives in the layout of the Mac you look at, so it can open chats for remote sessions too.
const LABEL = "claude.chat";
const OPENED_KEY = "claude-chat.auto-opened";
const CHECK_MS = 1000;
const HEARTBEAT_MS = 15000;
const ZOOM_TRIES = 5;

const heartbeatPath = () => `${appHome()}/data/claude-chat/auto-open.heartbeat`;

export default class AutoOpen extends View {
  init(_props, cx) {
    this.zooming = new Map();
    if (checking()) return;
    this.beat();
    cx.timer.every(HEARTBEAT_MS, () => this.beat());
    cx.timer.every(CHECK_MS, () => this.check());
  }

  beat() {
    setShared("claude-chat.auto-beat", Date.now());
    fs.writeFile(heartbeatPath(), String(Date.now())).catch((error) => console.log(`claude-chat-auto: heartbeat failed: ${error}`));
  }

  check() {
    const allPanes = panes();
    const opened = shared(OPENED_KEY) ?? {};
    for (const [tab, tries] of this.zooming) this.zoomChat(allPanes, tab, tries);
    const wanted = terminals().filter((t) => t.labels?.[LABEL] === "open" && !opened[t.address]);
    if (wanted.length === 0) return;
    const next = { ...opened };
    for (const terminal of wanted) {
      const pane = allPanes.find((p) => p.terminal === terminal.address);
      if (!pane) continue;
      next[terminal.address] = Date.now();
      if (allPanes.some((p) => p.tab === pane.tab && p.mod === "claude-chat")) continue;
      run("pane.split", { direction: "right", pane: pane.pane, mod: "claude-chat", props: { terminal: terminal.address } });
      this.zooming.set(pane.tab, 0);
    }
    setShared(OPENED_KEY, next);
  }

  zoomChat(allPanes, tab, tries) {
    const chat = allPanes.find((p) => p.tab === tab && p.mod === "claude-chat");
    if (chat || tries >= ZOOM_TRIES) this.zooming.delete(tab);
    else this.zooming.set(tab, tries + 1);
    if (chat && !chat.zoomed) run("pane.zoom", { pane: chat.pane });
  }

  render() {
    return div();
  }
}
