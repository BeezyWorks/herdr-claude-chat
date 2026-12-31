// A pretend set of Macs, each with a Herdr window and Claude sessions, on one clock the test moves by hand.
// The panel's code is the real thing, and so are its shell and Perl scripts: they run on real files in a throwaway
// home folder per Mac. Only Herdr, Claude and time are pretend, so hours of use take seconds and repeat exactly.
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadMod } from "./modules.js";
import { textOf, walk } from "./gpui.js";

const RealDate = globalThis.Date;
const START = RealDate.parse("2026-12-31T09:00:00Z");
const never = () => new Promise(() => {});
let windowCount = 0;
globalThis.herdrWindows ??= new Map();

export const random = (seed) => {
  let state = seed;
  const next = () => {
    state = (state + 0x6D2B79F5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { next, below: (n) => Math.floor(next() * n), pick: (list) => list[Math.floor(next() * list.length)], chance: (p) => next() < p };
};

export class Fleet {
  constructor() {
    Object.assign(this, { now: START, timers: [], busy: 0, order: 0, macs: new Map(), windows: [], sessions: [], failures: [], spawned: 0 });
    this.root = fs.mkdtempSync(path.join(os.tmpdir(), "chat-rig-"));
    const fleet = this;
    globalThis.Date = class extends RealDate {
      constructor(...args) { super(...(args.length ? args : [fleet.now])); }
      static now() { return fleet.now; }
    };
    this.quietLog = console.log;
    this.logs = [];
    console.log = (...args) => this.logs.push(args.join(" "));
  }

  close() {
    globalThis.Date = RealDate;
    console.log = this.quietLog;
    for (const window of this.windows) window.quit();
    fs.rmSync(this.root, { recursive: true, force: true });
  }

  mac(name) {
    if (!this.macs.has(name)) {
      const home = path.join(this.root, name);
      fs.mkdirSync(path.join(home, "bin"), { recursive: true });
      // Scripts that ask the time get the pretend one.
      fs.writeFileSync(path.join(home, "bin/date"), '#!/bin/sh\n[ "$1" = "+%s" ] && echo "$PRETEND_NOW" || exec /bin/date "$@"\n', { mode: 0o755 });
      this.macs.set(name, { name, home });
    }
    return this.macs.get(name);
  }

  async track(work) {
    this.busy += 1;
    try { return await work; } finally { this.busy -= 1; }
  }

  after(ms, action) {
    const timer = { at: this.now + ms, order: this.order++, action };
    this.timers.push(timer);
    return { cancel: () => { this.timers = this.timers.filter((t) => t !== timer); } };
  }

  wait(ms) {
    return ms > 0 ? new Promise((resolve) => this.after(ms, resolve)) : Promise.resolve();
  }

  // Lets everything already under way finish, without moving the clock.
  async settle() {
    for (let quiet = 0; quiet < 3;) {
      await new Promise((resolve) => setImmediate(resolve));
      quiet = this.busy > 0 ? 0 : quiet + 1;
    }
    if (this.failures.length) throw this.failures.shift();
  }

  async pass(ms) {
    const end = this.now + ms;
    for (;;) {
      await this.settle();
      const next = this.timers.reduce((a, b) => (!a || b.at < a.at || (b.at === a.at && b.order < a.order) ? b : a), null);
      if (!next || next.at > end) break;
      this.now = Math.max(this.now, next.at);
      this.timers = this.timers.filter((t) => t !== next);
      next.action();
    }
    this.now = end;
    await this.settle();
  }

  // Moves the clock until something is true, and says what it was waiting for if it never is.
  async until(isTrue, what, limit = 600000) {
    const end = this.now + limit;
    while (!isTrue()) {
      if (this.now >= end) throw new Error(`waited ${limit / 1000}s for ${what}`);
      await this.pass(100);
    }
  }

  // A real program on a pretend Mac.
  spawn(mac, command, args, { cwd } = {}) {
    this.spawned += 1;
    return this.track(new Promise((resolve, reject) => {
      const env = { HOME: mac.home, PATH: `${mac.home}/bin:/usr/bin:/bin`, LANG: "en_US.UTF-8", PRETEND_NOW: String(Math.floor(this.now / 1000)) };
      const child = spawn(command, args, { cwd: cwd && fs.existsSync(cwd) ? cwd : mac.home, env, stdio: ["ignore", "pipe", "pipe"] });
      const out = [];
      const err = [];
      child.stdout.on("data", (data) => out.push(data));
      child.stderr.on("data", (data) => err.push(data));
      child.on("error", reject);
      child.on("close", (code) => {
        // Herdr keeps at most 8 MB of a program's output.
        const stdout = Buffer.concat(out);
        resolve({ code, stdout: stdout.subarray(0, 8 * 1024 * 1024).toString(), stderr: Buffer.concat(err).toString() });
      });
    }));
  }

  session(options = {}) {
    const session = new Session(this, { mac: "air", id: `t${this.sessions.length + 1}`, ...options });
    this.sessions.push(session);
    return session;
  }

  async window(session, options = {}) {
    const window = new Window(this, session, options);
    this.windows.push(window);
    await window.open();
    return window;
  }
}

const DRAFT_WAIT_MS = 60000;
const HC_LIMIT_MS = 30000;
const RULE = "─".repeat(60);

// A Claude Code session in a terminal: takes pasted text, writes the same kinds of transcript lines, takes turns.
export class Session {
  constructor(fleet, { mac, id, turnMs = 4000, stepMs = 1500, hasTranscript = true }) {
    Object.assign(this, { fleet, id, turnMs, stepMs, status: "idle", box: "", above: [], waiting: [], heard: [], keys: [], count: 0, screen: null, hint: "", typedAt: -Infinity, labels: {} });
    this.mac = fleet.mac(mac);
    this.folder = path.join(this.mac.home, ".claude/projects/p");
    fs.mkdirSync(this.folder, { recursive: true });
    this.start(`${id}-a`, hasTranscript);
  }

  start(name, isWritten = true) {
    this.path = path.join(this.folder, `${name}.jsonl`);
    this.labels = { ...this.labels, "claude.transcript": this.path, "claude.chat": "open", "claude.model": "claude-opus-5-6" };
    if (isWritten) this.write({ type: "mode", mode: "normal" });
  }

  stampNow() { return new Date().toISOString(); }
  nextId() { return `${this.id}-${++this.count}`; }

  write(...entries) {
    fs.appendFileSync(this.path, entries.map((e) => `${typeof e === "string" ? e : JSON.stringify(e)}\n`).join(""));
    for (const window of this.fleet.windows) window.fileChanged(this.mac, this.path);
  }

  user(text) { return { type: "user", uuid: this.nextId(), timestamp: this.stampNow(), message: { role: "user", content: text } }; }

  claude(...blocks) {
    const id = this.nextId();
    const content = blocks.map((b) => (typeof b === "string" ? { type: "text", text: b } : b));
    return { type: "assistant", uuid: id, timestamp: this.stampNow(), message: { id: `msg-${id}`, model: "claude-opus-5-6", role: "assistant", content, usage: { input_tokens: 10, output_tokens: 20 } } };
  }

  // What reached Claude, however it got there.
  hear(text) {
    this.heard.push(text);
    this.above.push(`❯ ${text.split("\n")[0]}`);
  }

  // As Claude Code records it: a picture's path becomes a numbered picture.
  recorded(text) {
    let number = 0;
    const shown = text.replace(/"[^"]+\.png"|\S+\.png/g, () => `[Image #${++number}]`);
    return number === 0 ? text : [{ type: "text", text: shown }, ...Array(number).fill({ type: "image", source: { type: "base64", data: "x" } })];
  }

  enter() {
    const text = this.box.trim();
    this.box = "";
    if (!text) return;
    if (this.status === "working") {
      this.waiting.push(text);
      this.write({ type: "queue-operation", operation: "enqueue", timestamp: this.stampNow(), content: text });
      return;
    }
    this.hear(text);
    const command = text.match(/^\/(\S+)\s*([\s\S]*)$/);
    if (command) this.write(this.user(`<command-name>/${command[1]}</command-name>\n<command-args>${command[2]}</command-args>`));
    else this.write(this.user(this.recorded(text)));
    this.work();
  }

  work() {
    this.status = "working";
    const turn = (this.turn = {});
    const isMine = () => this.turn === turn && this.status === "working";
    const step = () => {
      if (!isMine()) return;
      this.takeWaiting();
      this.fleet.after(this.stepMs, step);
    };
    this.fleet.after(this.stepMs, step);
    this.fleet.after(this.turnMs, () => { if (isMine()) this.finish(); });
  }

  takeWaiting() {
    for (const text of this.waiting.splice(0)) {
      this.hear(text);
      this.write({ type: "attachment", uuid: this.nextId(), timestamp: this.stampNow(), attachment: { type: "queued_command", commandMode: "prompt", prompt: text } });
    }
  }

  finish(...reply) {
    this.takeWaiting();
    this.write(this.claude(...(reply.length ? reply : [`Reply ${this.heard.length}`])), { type: "system", subtype: "turn_duration", durationMs: this.turnMs });
    this.status = "idle";
    this.turn = null;
  }

  interrupt() {
    if (this.status !== "working") return;
    this.turn = null;
    this.status = "idle";
    this.write(this.user("[Request interrupted by user]"));
    const text = this.waiting.splice(0).join("\n");
    if (text) { this.box = text; this.enter(); }
  }

  ask(dialog) {
    this.status = "blocked";
    this.turn = null;
    this.screen = `${RULE}\n${dialog}`;
  }

  // Someone starts typing in the terminal itself, as happens before a new session's chat has opened.
  typeInTerminal(text) {
    this.box += text;
    this.typedAt = this.fleet.now;
  }

  key(name) {
    this.keys.push(name);
    // Clears one line, then the empty line's break, as Claude Code does.
    if (name === "ctrl+u") this.box = this.box.endsWith("\n") ? this.box.slice(0, -1) : this.box.slice(0, this.box.lastIndexOf("\n") + 1);
    if (name === "enter" && this.screen === null) this.enter();
    if (name === "enter" && this.status === "blocked") { this.screen = null; this.work(); }
    if (name === "esc") {
      if (this.status === "blocked") { this.screen = null; this.status = "idle"; this.wasDismissed = true; }
      else if (this.status === "working") this.interrupt();
      else this.screen = null;
    }
  }

  view() {
    if (this.screen !== null) return `${this.above.slice(-3).join("\n")}\n${this.screen}\n`;
    const lines = (this.box || this.hint).split("\n").flatMap((l) => l.match(/.{1,58}/g) ?? [""]);
    return `${this.above.slice(-3).join("\n\n⏺ ok\n")}\n\n${RULE}\n${lines.map((l, i) => `${i ? "  " : "❯\u00a0"}${l}`).join("\n")}\n${RULE}\n  ⏵⏵ auto mode on\n`;
  }
}

const context = (window, generation) => {
  const isLive = () => window.generation === generation;
  const guarded = (work) => {
    try { return Promise.resolve(work()).catch((error) => { window.fleet.failures.push(error); }); }
    catch (error) { window.fleet.failures.push(error); return Promise.resolve(); }
  };
  const cx = {
    notify: () => { if (isLive()) window.redraws += 1; },
    spawn: (work) => guarded(() => work(cx)),
    bind_keys: () => {},
    focus_handle: () => ({ focus() {} }),
    stop_propagation: () => {},
    write_to_clipboard: (text) => { window.clipboard = text; },
    timer: {
      after: (ms, action) => window.fleet.after(ms, () => { if (isLive()) guarded(() => action(cx)); }),
      every: (ms, action) => {
        const tick = () => { if (!isLive()) return; guarded(() => action(cx)); window.fleet.after(ms, tick); };
        return window.fleet.after(ms, tick);
      },
    },
  };
  return cx;
};

// What a click or a key press hands its handler: good only until the handler returns, as in Herdr. Work that goes on
// after that has to use the context it is given by init, spawn or a timer.
const contextForOneCall = (lasting) => {
  const state = { isOver: false };
  const check = (target, name) => {
    if (state.isOver) throw new TypeError("cx is no longer valid: it was captured during an earlier call and used later");
    return typeof target[name] === "object" ? new Proxy(target[name], { get: check }) : target[name];
  };
  return { cx: new Proxy(lasting, { get: check }), end: () => { state.isOver = true; } };
};

// One Mac's Herdr window with a chat open on a session, which may be on another Mac.
export class Window {
  constructor(fleet, session, { mac = session.mac.name, mod = "claude-chat/main.js", isShown = true } = {}) {
    Object.assign(this, { fleet, session, mod, isShown, mac: fleet.mac(mac), copy: String(++windowCount), generation: 0, redraws: 0, memory: new Map(), watches: [], overlays: [], ran: [], opened: [], calls: [] });
    this.address = this.isRemote() ? `${session.mac.name}/${session.id}` : session.id;
    // What goes wrong on the way out. Given a call, a test can return { hang, timeout, delay, code, fail, failAfter } for it.
    this.trouble = () => null;
    this.linkMs = this.isRemote() ? 300 : 20;
    this.api = this.herdr();
    globalThis.herdrWindows.set(this.copy, this);
  }

  isRemote() { return this.mac !== this.session.mac; }

  async open() {
    const { default: Panel } = await loadMod(this.mod, this.copy);
    this.panel = new Panel();
    this.start();
    await this.fleet.settle();
  }

  start() {
    this.generation += 1;
    this.cx = context(this, this.generation);
    this.panel.init({}, this.cx);
  }

  // Herdr reloads a saved mod in place: the object stays, its timers and anything it was waiting for do not.
  async reload() {
    this.start();
    await this.fleet.settle();
  }

  quit() { this.generation = -1; }

  // Runs what a person set off, with the short-lived context such a call gets.
  act(handle) {
    const { cx, end } = contextForOneCall(this.cx);
    try { return handle(cx); } finally { end(); }
  }

  terminalOf(session) {
    const address = session.mac === this.mac ? session.id : `${session.mac.name}/${session.id}`;
    return { address, state: "live", cwd: session.mac.home, labels: session.labels, status: { state: session.status } };
  }

  herdr() {
    const { fleet } = this;
    const all = () => fleet.sessions.map((s) => this.terminalOf(s));
    return {
      appHome: () => `${this.mac.home}/.config/herdr-app`,
      home: () => this.mac.home,
      props: () => ({ terminal: this.address }),
      checking: () => false,
      settings: () => ({ zoom: 1, dark: this.isDark }),
      theme: () => ({}),
      window: () => ({ visible: true }),
      terminals: all,
      agents: () => all().map((t, i) => ({ address: t.address, status: fleet.sessions[i].status, tab: `tab-${t.address}`, space: "s1", title: "Claude" })),
      panes: () => all().flatMap((t) => [{ pane: `p-${t.address}`, terminal: t.address, tab: `tab-${t.address}` }, { pane: `c-${t.address}`, mod: "claude-chat", tab: `tab-${t.address}`, name: "Chat", focused: this.isShown }]),
      spaces: () => [{ id: "s1", active: true, tabs: [{ id: `tab-${this.address}`, active: this.isShown }] }],
      shared: (key) => structuredClone(this.memory.get(key)),
      setShared: (key, value) => { this.memory.set(key, structuredClone(value)); this.redraws += 1; return null; },
      run: (...args) => { this.ran.push(args); return null; },
      openOverlay: (spec) => { this.overlays.push(spec); return spec.key; },
      closeOverlay: () => null,
      pickFiles: async () => [],
      watchFolder: (folder) => {
        let finish;
        const watch = new Promise((resolve) => { finish = resolve; });
        watch.cancel = () => { this.watches = this.watches.filter((w) => w.watch !== watch); finish([]); };
        this.watches.push({ folder, watch, finish });
        return watch;
      },
      readTextFile: (file) => fleet.track(fs.promises.readFile(file, "utf8").catch((error) => { if (error.code === "ENOENT") return null; throw error; })),
      writeTextFile: (file, text) => fleet.track((async () => { await fs.promises.mkdir(path.dirname(file), { recursive: true }); await fs.promises.writeFile(file, text); return null; })()),
      exec: (command, args = [], options = {}) => this.call({ kind: "exec", command, args, on: options.on ?? null, timeout: options.timeout ?? 30000 }, () => this.execute(command, args, options)),
      hc: (args) => this.call({ kind: "hc", command: args[0], args, on: this.isRemote() ? this.session.mac.name : null, timeout: 30000 }, () => this.core(args)),
    };
  }

  // Everything the panel asks for outside itself comes through here, over the pretend link.
  async call(call, act) {
    const { generation, fleet } = this;
    this.calls.push({ ...call, at: fleet.now });
    const trouble = this.trouble(call) ?? {};
    if (trouble.hang) return never();
    if (trouble.timeout) { await fleet.wait(call.timeout); throw new Error(`${call.command} took too long and was stopped`); }
    await fleet.wait(trouble.delay ?? (call.on ? this.linkMs : call.kind === "hc" ? this.linkMs : 0));
    if (trouble.fail) throw new Error(trouble.fail);
    if (trouble.code) return { code: trouble.code, stdout: "", stderr: trouble.stderr ?? "failed" };
    const result = await act();
    if (trouble.failAfter) throw new Error(trouble.failAfter);
    return this.generation === generation ? result : never();
  }

  async execute(command, args, { on, cwd }) {
    const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
    if (command === "sleep") { await this.fleet.wait(Number(args[0]) * 1000); return ok(); }
    if (command === "open") { this.opened.push(args[0]); return ok(); }
    if (command === "scutil" || command === "hostname") return ok(on ?? this.mac.name);
    if (command === "gh") return { code: 1, stdout: "", stderr: "no pull requests" };
    if (command === "osascript") {
      const target = args.join(" ").match(/POSIX file "([^"]+)"/)?.[1];
      if (target) fs.writeFileSync(target, "png");
      return ok();
    }
    if (command === "sips") return ok("pixelWidth: 400\npixelHeight: 300\n");
    return this.fleet.spawn(on ? this.fleet.mac(on) : this.mac, command, args, { cwd });
  }

  async core([command, ...rest]) {
    const ok = (stdout = "") => ({ code: 0, stdout, stderr: "" });
    const session = this.fleet.sessions.find((s) => rest.includes(this.terminalOf(s).address));
    if (command === "read") return ok(session.view());
    if (command === "interrupt") { session.interrupt(); return ok(); }
    if (command === "keys") { for (const key of rest.slice(1)) session.key(key); return ok(); }
    if (command === "send") {
      const isForced = rest.includes("--force");
      if (session.status === "blocked" && !isForced) return { code: 1, stdout: "", stderr: "it is blocked on a dialog" };
      // hc waits for a draft someone left in the terminal, and is stopped after 30 seconds; later it types after it.
      const draftWait = session.box && session.status !== "working" ? session.typedAt + DRAFT_WAIT_MS - this.fleet.now : 0;
      if (draftWait > HC_LIMIT_MS) {
        await this.fleet.wait(HC_LIMIT_MS);
        throw new Error("`herdr.hc`: hc took longer than 30 s and was stopped");
      }
      await this.fleet.wait(Math.max(0, draftWait));
      session.box += rest.at(-1);
      if (this.isCutOff) { this.isCutOff = false; throw new Error("timed out after pasting, before Enter"); }
      session.key("enter");
      return ok();
    }
    if (command === "put") return ok(`${this.session.mac.home}/pasted/${path.basename(rest.at(-1))}\n`);
    return ok("{}");
  }

  fileChanged(mac, file) {
    if (mac !== this.mac) return;
    this.fleet.after(30, () => {
      for (const entry of this.watches.filter((w) => file.startsWith(`${w.folder}/`))) {
        this.watches = this.watches.filter((w) => w !== entry);
        entry.finish([file]);
      }
    });
  }

  // What the person does and sees.
  draw() { return this.panel.render(); }
  text() { return textOf(this.draw()); }
  find(id) { return [...walk(this.draw())].find((e) => e.elementId === id) ?? null; }

  async click(id) {
    const target = this.find(id);
    if (!target?.handlers.on_click) throw new Error(`nothing to click called ${id}`);
    this.act((cx) => target.handlers.on_click({}, cx));
    await this.fleet.settle();
  }

  type(text) {
    this.panel.draft.text += text;
    this.act((cx) => this.panel.draft.emit("change", cx));
  }

  async say(text) {
    this.type(text);
    this.act((cx) => this.panel.draft.emit("submit", cx));
    await this.fleet.settle();
  }

  box() { return this.panel.draft.value(); }

  // The bubbles in the conversation that are yours, by state.
  mine() {
    return this.panel.visibleItems().filter((i) => i.kind === "user").map((i) => ({ text: i.text, state: i.isHeld ? "waiting" : i.isFailed ? "failed" : i.isPending ? "sending" : "sent" }));
  }
}

export async function withFleet(test) {
  const fleet = new Fleet();
  try { return await test(fleet); } finally { fleet.close(); }
}
