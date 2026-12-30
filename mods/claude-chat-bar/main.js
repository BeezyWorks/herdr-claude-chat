// The bottom edge of a terminal sheet the chat drops down: its title, a handle that resizes it, and ✕ to roll it up.
// Props: { title, terminal, key, at, width, height, surface }. Rolling it up never ends the terminal; the chat
// reopens the same session. Each open sheet's overlay id is kept in shared "claude-chat.sheets" by key.
import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { props, openOverlay, closeOverlay, settings, shared, setShared } from "herdr";

// macOS's San Francisco, as Messages uses.
const SYSTEM_FONT = ".SystemUIFont";

const SHEET_BAR_HEIGHT = 34;
const MIN_HEIGHT = 160;
const MAX_HEIGHT = 1400;
const SHEETS_KEY = "claude-chat.sheets";

// Kept in step with sheetLayout in claude-chat/background.js.
function sheetLayout({ terminal, content, body, title, isOwned, key, at, width, height, surface }) {
  const inner = body ?? { type: "block", radius: 10, border: { width: 1, color: "border" }, content: content ?? { terminal } };
  return {
    type: "column",
    children: [
      { type: "column", background: surface, padding: [8, 10], children: [inner] },
      { type: "block", size: { px: SHEET_BAR_HEIGHT }, content: { mod: "claude-chat-bar", props: { title, terminal, content, body, isOwned, key, at, width, height, surface } } },
    ],
  };
}

const setSheet = (key, id) => {
  const sheets = { ...(shared(SHEETS_KEY) ?? {}) };
  if (id) sheets[key] = id;
  else delete sheets[key];
  setShared(SHEETS_KEY, sheets);
};

export default class TerminalBar extends View {
  init() {
    const p = props() ?? {};
    if (p.key && p.overlay) setSheet(p.key, p.overlay);
  }

  async close() {
    const p = props() ?? {};
    if ((shared(SHEETS_KEY) ?? {})[p.key] === p.overlay) setSheet(p.key, null);
  }

  zoom() {
    return Number(settings().zoom) || 1;
  }

  startDrag(e, cx) {
    cx.stop_propagation();
    this.drag = { startY: e.position.y, offset: 0 };
    cx.notify();
  }

  moveDrag(e, cx) {
    if (!this.drag) return;
    if (e.pressed_button !== "left") { this.drag = null; cx.notify(); return; }
    this.drag.offset = (e.position.y - this.drag.startY) / this.zoom();
    cx.notify();
  }

  endDrag(cx) {
    if (!this.drag) return;
    const p = props() ?? {};
    const height = Math.round(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, p.height + this.drag.offset)));
    this.drag = null;
    cx.notify();
    if (Math.abs(height - p.height) < 4) return;
    const sheet = { ...p, height };
    openOverlay({ kind: "window", key: p.key, at: p.at, width: p.width, height, frame: "none", layout: sheetLayout(sheet) });
  }

  render() {
    const p = props() ?? {};
    const isDark = Boolean(settings().dark);
    const c = isDark
      ? { text: "#8E8E93", handle: "#5A5A5E", active: "#0A84FF", button: "#3A3A3C", buttonText: "#C7C7CC", line: "#00000040" }
      : { text: "#7C7C82", handle: "#B8B8BE", active: "#1F8AFF", button: "#00000014", buttonText: "#55555A", line: "#00000014" };
    const stop = (_e, cx) => cx.stop_propagation();
    const isDragging = Boolean(this.drag);
    const hint = isDragging ? `${this.drag.offset >= 0 ? "Taller" : "Shorter"} · release to resize` : p.title ?? "Terminal";
    return h_flex().id("bar").size_full().font_family(SYSTEM_FONT).px(12).pb(2).items_center().bg(p.surface ?? "#FFFFFF")
      .rounded_bl(16).rounded_br(16).border_b(1).border_color(c.line)
      .on_mouse_down("left", stop)
      .on_window_mouse_move((e, cx) => this.moveDrag(e, cx))
      .on_window_mouse_up("left", (_e, cx) => this.endDrag(cx))
      .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(isDragging ? c.active : c.text).child(hint))
      .child(div().id("handle").flex_none().w(120).h_full().flex().items_center().justify_center().cursor_row_resize()
        .on_mouse_down("left", (e, cx) => this.startDrag(e, cx))
        .child(div().w(40).h(5).rounded(3).bg(isDragging ? c.active : c.handle)))
      .child(h_flex().flex_1().justify_end()
        .child(div().id("close").w(20).h(20).rounded(10).flex().items_center().justify_center().bg(c.button)
          .text_size(10).text_color(c.buttonText).cursor_pointer().hover((s) => s.opacity(0.75))
          .tooltip("Roll up (keeps it running)")
          .on_click(() => closeOverlay(p.overlay))
          .child("✕")));
  }
}
