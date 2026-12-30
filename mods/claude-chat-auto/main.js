import { View, div } from "gpui-kit";
import { terminals, panes, run, shared, setShared, appHome, home, checking, exec } from "herdr";
import * as fs from "fs/promises";

// The open-chat hook labels each new Claude session's terminal claude.chat=open, on whichever machine it runs.
// This mod lives in the layout of the Mac you look at, so it can open chats for remote sessions too.
const LABEL = "claude.chat";
const OPENED_KEY = "claude-chat.auto-opened";
const CHECK_MS = 250;
const HEARTBEAT_MS = 15000;
const ZOOM_TRIES = 20;

// appHome() can come back relative to home, and reads resolve relative paths elsewhere.
const dataDir = () => `${appHome().startsWith("/") ? appHome() : `${home()}/${appHome()}`}/data/claude-chat`;
const heartbeatPath = () => `${dataDir()}/auto-open.heartbeat`;
const sheetRequestPath = () => `${dataDir()}/open-sheet.json`;
const OPEN_SHEET_KEY = "claude-chat.open-sheet";

export default class AutoOpen extends View {
  init(_props, cx) {
    this.zooming = new Map();
    if (checking()) return;
    exec("hostname", []).then((r) => { this.host = r.stdout.trim(); }).catch((error) => console.log(`claude-chat-auto: no hostname: ${error}`));
    this.beat();
    cx.timer.every(HEARTBEAT_MS, () => this.beat());
    cx.timer.every(CHECK_MS, () => this.check());
    cx.timer.every(CHECK_MS, () => { this.relaySheetRequest(); });
  }

  // Scripts can't reach shared state, so `{"t12": "links"}` in this file opens that panel's sheet.
  async relaySheetRequest() {
    const text = await fs.readFile(sheetRequestPath(), "utf8").catch(() => null);
    if (text === null) return;
    await fs.unlink(sheetRequestPath()).catch((error) => console.log(`claude-chat-auto: could not clear the sheet request: ${error}`));
    try {
      setShared(OPEN_SHEET_KEY, { ...(shared(OPEN_SHEET_KEY) ?? {}), ...JSON.parse(text) });
    } catch (error) {
      console.log(`claude-chat-auto: bad sheet request: ${error}`);
    }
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
      // Another Mac may already have opened the chat in this tab; zooming is per window, so still zoom it here.
      if (allPanes.some((p) => p.tab === pane.tab && p.mod === "claude-chat")) {
        this.zooming.set(pane.tab, 0);
        continue;
      }
      run("pane.split", { direction: "right", pane: pane.pane, mod: "claude-chat", props: { terminal: terminal.address, ...(terminal.address.includes("/") || !this.host ? {} : { host: this.host }) } });
      this.zooming.set(pane.tab, 0);
    }
    setShared(OPENED_KEY, next);
  }

  zoomChat(allPanes, tab, tries) {
    const chat = allPanes.find((p) => p.tab === tab && p.mod === "claude-chat");
    if (chat || tries >= ZOOM_TRIES) this.zooming.delete(tab);
    else this.zooming.set(tab, tries + 1);
    if (chat && !chat.zoomed) run("pane.zoom", { pane: chat.pane });
    // Focusing a pane shows its tab, so only take focus in the tab already on screen, never one opening in the background.
    const isTabShown = allPanes.some((p) => p.tab === tab && p.focused);
    if (chat && isTabShown && !chat.focused) run("pane.focus", { pane: chat.pane });
  }

  render() {
    return div();
  }
}
