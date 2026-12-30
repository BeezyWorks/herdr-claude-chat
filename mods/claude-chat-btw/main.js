// Claude Code's own /btw, shown in a floating window: the question goes to the session's terminal as if typed there,
// and the answer is read back off the terminal's /btw panel, which is then closed.
// Props: { terminal, modelName, question, overlay }.
import { View, div } from "gpui-kit";
import { v_flex, h_flex, TextareaState, Textarea, ScrollHandle, TextView } from "gpui-base";
import { props, closeOverlay, hc, settings } from "herdr";

// macOS's San Francisco, as Messages uses.
const SYSTEM_FONT = ".SystemUIFont";

const POLL_MS = 700;
const GIVE_UP_MS = 180000;
const PANEL_HINT = /esc to close/i;
const PALETTE = {
  light: { canvas: "#FFFFFF", header: "#F7F7F9", hairline: "#E5E5EA", text: "#1C1C1E", meta: "#8E8E93", theirs: "#E9E9EB", blue: "#1F8AFF", field: "#FFFFFF", fieldBorder: "#D1D1D6", press: "#EFEFF4", red: "#E5484D" },
  dark: { canvas: "#1C1C1E", header: "#232325", hairline: "#38383A", text: "#F2F2F7", meta: "#8E8E93", theirs: "#2C2C2E", blue: "#0A84FF", field: "#2C2C2E", fieldBorder: "#3A3A3C", press: "#2C2C2E", red: "#FF6961" },
};

function readPanel(screen, question) {
  const lines = screen.split("\n");
  const hintAt = lines.findLastIndex((line) => PANEL_HINT.test(line));
  if (hintAt < 0) return null;
  const askedAt = lines.slice(0, hintAt).findLastIndex((line) => line.trim().startsWith("/btw"));
  if (askedAt < 0) return null;
  const body = lines.slice(askedAt + 1, hintAt);
  const indent = Math.min(...body.filter((l) => l.trim()).map((l) => l.match(/^\s*/)[0].length));
  const text = body.map((l) => l.slice(Number.isFinite(indent) ? indent : 0)).join("\n").trim();
  return text || null;
}

export default class SideQuestion extends View {
  init(_props, cx) {
    this.messages = [];
    this.isWaiting = false;
    this.scroll = ScrollHandle.new();
    this.draft = TextareaState.new({ placeholder: "Ask a side question" });
    this.draft.set_auto_grow(1, 5);
    this.draft.on("submit", (_e, cx) => this.ask(this.draft.value(), cx));
    const question = props()?.question?.trim();
    if (question) this.ask(question, cx);
    this.draft.focus();
  }

  palette() {
    return settings().dark ? PALETTE.dark : PALETTE.light;
  }

  ask(raw, cx) {
    const question = raw.trim().replace(/\s+/g, " ");
    if (!question || this.isWaiting) return;
    const terminal = props()?.terminal;
    this.draft.set_value("");
    this.messages.push({ isMine: true, text: question });
    this.isWaiting = true;
    this.scrollDown();
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const sent = await hc(["send", terminal, `/btw ${question}`]);
        if (sent.code !== 0) throw new Error((sent.stderr || sent.stdout).trim());
        this.waitForAnswer(question, Date.now(), cx);
      } catch (error) {
        this.finish({ isError: true, text: `Couldn't ask: ${error.message ?? error}` }, cx);
      }
    });
  }

  waitForAnswer(question, startedAt, cx) {
    cx.timer.after(POLL_MS, (cx) => {
      cx.spawn(async (cx) => {
        const screen = await hc(["read", props()?.terminal, "--lines", "60"]);
        const answer = readPanel(screen.stdout ?? "", question);
        if (answer !== null && answer === this.lastRead) {
          this.lastRead = null;
          await hc(["keys", props()?.terminal, "esc"]);
          this.finish({ text: answer }, cx);
          return;
        }
        this.lastRead = answer;
        if (Date.now() - startedAt > GIVE_UP_MS) this.finish({ isError: true, text: "No answer showed up in the terminal." }, cx);
        else this.waitForAnswer(question, startedAt, cx);
      });
    });
  }

  // Leaves the terminal at its prompt, so the chat can keep sending.
  async close() {
    const terminal = props()?.terminal;
    if (!terminal) return;
    const screen = await hc(["read", terminal, "--lines", "12"]);
    if (PANEL_HINT.test(screen.stdout ?? "")) await hc(["keys", terminal, "esc"]);
  }

  finish(message, cx) {
    this.messages.push(message);
    this.isWaiting = false;
    this.scrollDown();
    cx.notify();
  }

  scrollDown() {
    const count = this.messages.length + (this.isWaiting ? 1 : 0);
    if (count > 0) this.scroll.scroll_to_item(count - 1);
  }

  bubble(c, message, index) {
    if (message.isMine) {
      return h_flex().w_full().justify_end().child(v_flex().max_w(330).px(13).py(8).rounded(18).rounded_br(6)
        .bg(c.blue).text_color("#FFFFFF").children(message.text.split("\n").map((line) => div().child(line || " "))));
    }
    return h_flex().w_full().child(div().max_w(380).px(13).py(8).rounded(18).rounded_bl(6).bg(c.theirs)
      .text_color(message.isError ? c.red : c.text)
      .child(TextView.markdown(`btw-${index}`, message.text).selectable(true)));
  }

  render() {
    const c = this.palette();
    const p = props() ?? {};
    const stop = (_e, cx) => cx.stop_propagation();
    const dotOf = (period) => div().w(7).h(7).rounded(4).bg(c.meta).loop("opacity", { from: 0.25, to: 1, period });
    const typing = h_flex().child(h_flex().gap(4).px(14).py(12).rounded(18).rounded_bl(6).bg(c.theirs)
      .child(dotOf(1100)).child(dotOf(1300)).child(dotOf(1500)));
    const header = h_flex().flex_none().h(42).px(14).items_center().bg(c.header).border_b(1).border_color(c.hairline)
      .child(v_flex().flex_1()
        .child(div().text_size(13).font_semibold().text_color(c.text).child("Side question"))
        .child(div().text_size(10.5).text_color(c.meta).child(`${p.modelName ?? "Claude"} · each question stands alone`)))
      .child(div().id("close").w(22).h(22).rounded(11).flex().items_center().justify_center().bg(c.theirs)
        .text_size(10.5).text_color(c.meta).cursor_pointer().hover((s) => s.opacity(0.75))
        .on_mouse_down("left", stop).on_click(() => closeOverlay(p.overlay)).child("✕"));
    const list = v_flex().id("btw-list").flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.scroll).px(12).py(12).gap(8)
      .on_mouse_down("left", stop)
      .children(this.messages.map((m, i) => this.bubble(c, m, i)))
      .when(this.isWaiting, (el) => el.child(typing));
    const field = div().flex_none().px(12).pb(12).pt(6).on_mouse_down("left", stop)
      .child(Textarea.new(this.draft).w_full().px(12).py(8).rounded(18).border_1().border_color(c.fieldBorder)
        .bg(c.field).text_size(13.5).text_color(c.text));
    return v_flex().id("btw").size_full().font_family(SYSTEM_FONT).bg(c.canvas).rounded(16).overflow_hidden().border_1().border_color(c.hairline)
      .child(header).child(list).child(field);
  }
}
