// Stand-ins for Herdr's drawing: every element records what it was given, so a test can read the text on screen and
// click things by id. Drawing something Herdr would refuse (nothing at all, or NaN) throws here too.
const isDrawable = (child) => child instanceof Drawn || typeof child === "string" || typeof child === "number";
const HANDLERS = new Set(["on_click", "on_mouse_down", "on_hover", "on_size_change", "on_key_down", "on_action", "on_drop", "on_scroll_wheel", "on_modifiers_changed"]);
const STYLED = new Set(["hover", "active", "focus"]);

// Each copy of the panel loads its own copy of this file; they share one kind of element so a test can read any of them.
export const Drawn = (globalThis.herdrDrawn ??= class Drawn {
  constructor(kind, value = null) {
    Object.assign(this, { kind, value, elementId: null, kids: [], handlers: {}, calls: {} });
  }
});

const chain = {
  get(target, name, receiver) {
    if (name in target || typeof name === "symbol" || name === "then") return target[name];
    return (...args) => {
      if (args.some((a) => typeof a === "number" && Number.isNaN(a))) throw new Error(`.${name}(NaN) on ${target.elementId ?? target.kind}`);
      if (name === "id") target.elementId = String(args[0]);
      else if (name === "child") add(target, args[0]);
      else if (name === "children") for (const kid of args[0]) add(target, kid);
      else if (name === "when") { if (typeof args[0] !== "boolean") throw new Error(`.when(${args[0]}) needs true or false`); if (args[0]) args[1](receiver); }
      else if (HANDLERS.has(name)) target.handlers[name] = args.at(-1);
      else if (STYLED.has(name)) args[0](make("style"));
      else target.calls[name] = args;
      return receiver;
    };
  },
  getPrototypeOf: () => Drawn.prototype,
};

function add(parent, kid) {
  if (!isDrawable(kid)) throw new Error(`drew ${kid} inside ${parent.elementId ?? parent.kind}`);
  parent.kids.push(kid);
}

const make = (kind, value) => new Proxy(new Drawn(kind, value), chain);

export const div = () => make("div");
export const v_flex = () => make("div");
export const h_flex = () => make("div");
export const svg = (path) => make("svg", path);
export const image = (path) => make("image", path);
export const Input = { new: (state) => make("input", state) };
export const Textarea = { new: (state) => make("input", state) };
export const TextView = { markdown: (id, text) => {
  if (typeof text !== "string") throw new Error(`markdown ${id} given ${text}`);
  return make("markdown", text).id(id);
} };
export const PathBuilder = { stroke: () => new Proxy({}, { get: (_t, name, self) => (name === "build" ? () => "path" : () => self) }) };
globalThis.window ??= { paint_path: () => make("path") };

export class View {}

// The box you type in. As in Herdr, setting its value from code raises no event; typing does.
class TextState {
  constructor({ value = "" } = {}) { this.text = value; this.listeners = {}; }
  value() { return this.text; }
  set_value(next) { this.text = String(next); }
  set_selected_range() {}
  set_auto_grow() {}
  focus() { this.isFocused = true; }
  replace(text) { this.text += text; }
  on(event, handler) { (this.listeners[event] ??= []).push(handler); return true; }
  emit(event, cx) { for (const handler of this.listeners[event] ?? []) handler({}, cx); }
}
export const TextareaState = { new: (options) => new TextState(options) };
export const InputState = { new: (options) => new TextState(options) };

// A view 800 tall over content the test can size, following the last "scroll to" it was given.
class Scroll {
  constructor() { this.y = 0; this.content = 0; this.lastItem = null; }
  scroll_to_item(index) { this.lastItem = index; this.y = Math.max(0, this.content - 800); }
  offset() { return { x: 0, y: this.y }; }
  viewport_size() { return { width: 600, height: 800 }; }
  content_size() { return { width: 600, height: this.content }; }
}
export const ScrollHandle = { new: () => new Scroll() };

export function* walk(element) {
  if (!(element instanceof Drawn)) return;
  yield element;
  for (const kid of element.kids) yield* walk(kid);
}
export const textOf = (element) => (element instanceof Drawn
  ? [element.kind === "markdown" ? element.value : "", ...element.kids.map(textOf)].filter(Boolean).join("\n") : String(element));
