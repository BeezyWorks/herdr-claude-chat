// Full-size picture viewer for the chat, paging through every picture in the conversation.
// Props: { images: [{ shown, path, width, height, alt }], index, overlay }.
import { View, div, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { props, closeOverlay, exec } from "herdr";

// macOS's San Francisco, as Messages uses.
const SYSTEM_FONT = ".SystemUIFont";

const PAGE_PADDING = 64;
const CHROME_HEIGHT = 56;

export default class Viewer extends View {
  init(initial, cx) {
    this.index = props()?.index ?? 0;
    this.size = { width: 1000, height: 800 };
    this.keys = cx.focus_handle();
    this.keys.focus();
  }

  images() {
    return props()?.images ?? [];
  }

  go(step, cx) {
    const count = this.images().length;
    this.index = Math.min(count - 1, Math.max(0, this.index + step));
    cx.notify();
  }

  key(e, cx) {
    if (e.key === "left") this.go(-1, cx);
    if (e.key === "right") this.go(1, cx);
    if (e.key === "escape" || e.key === "space") closeOverlay(props()?.overlay);
  }

  arrow(id, label, isEnabled, step) {
    return div().id(id).flex_none().w(40).h(40).rounded(20).flex().items_center().justify_center()
      .bg(isEnabled ? "#FFFFFF26" : "#FFFFFF0D").text_color(isEnabled ? "#FFFFFF" : "#FFFFFF40")
      .text_size(20).cursor_pointer().hover((s) => s.bg("#FFFFFF40"))
      .on_click((_e, cx) => this.go(step, cx))
      .child(label);
  }

  render() {
    const images = this.images();
    const current = images[this.index];
    if (!current) return div().size_full().bg("#000000");
    const roomWidth = this.size.width - PAGE_PADDING * 2 - 100;
    const roomHeight = this.size.height - CHROME_HEIGHT * 2 - 20;
    const scale = Math.min(roomWidth / current.width, roomHeight / current.height, 1);
    const top = h_flex().flex_none().h(CHROME_HEIGHT).px(18).items_center().gap(12)
      .child(div().flex_1().truncate().text_size(13.5).font_medium().text_color("#FFFFFFE6").child(current.alt || ""))
      .child(div().text_size(12.5).text_color("#FFFFFF99").child(`${this.index + 1} of ${images.length}`))
      .child(div().id("open").px(10).py(4).rounded(10).text_size(12.5).text_color("#FFFFFFCC").cursor_pointer()
        .hover((s) => s.bg("#FFFFFF26")).on_click(() => exec("open", [current.path])).child("Open"))
      .child(div().id("close").w(28).h(28).rounded(14).flex().items_center().justify_center().bg("#FFFFFF26")
        .text_size(12).text_color("#FFFFFF").cursor_pointer().hover((s) => s.bg("#FFFFFF40"))
        .on_click(() => closeOverlay(props()?.overlay)).child("✕"));
    const strip = h_flex().flex_none().h(CHROME_HEIGHT).justify_center().items_center().gap(6)
      .children(images.map((img, i) => div().id(`thumb-${i}`).w(40).h(30).rounded(5).overflow_hidden().cursor_pointer()
        .border_2().border_color(i === this.index ? "#FFFFFF" : "#00000000").opacity(i === this.index ? 1 : 0.55)
        .on_click((_e, cx) => { this.index = i; cx.notify(); })
        .child(image(img.shown).w(40).h(30))));
    return v_flex().id("root").size_full().font_family(SYSTEM_FONT).bg("#0B0B0CF2").track_focus(this.keys).on_key_down((e, cx) => this.key(e, cx))
      .on_size_change((size, cx) => { this.size = size; cx.notify(); })
      .child(top)
      .child(h_flex().flex_1().min_h(0).items_center().justify_between().px(16)
        .child(this.arrow("prev", "‹", this.index > 0, -1))
        .child(div().rounded(10).overflow_hidden().child(image(current.shown).w(current.width * scale).h(current.height * scale)))
        .child(this.arrow("next", "›", this.index < images.length - 1, 1)))
      .child(images.length > 1 ? strip : div().h(CHROME_HEIGHT));
  }
}
