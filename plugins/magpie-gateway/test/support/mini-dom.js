"use strict";
// A tiny DOM/window stand-in for running panel.js in Node. It supports only the APIs the panel
// uses (nodes, attributes, basic selectors, bubbling events, fake timers) and counts DOM writes
// so the hidden-page regressions can prove that nothing was touched while the page was hidden.
const vm = require("node:vm");

class FakeEvent {
  constructor(type, init = {}) {
    this.type = type;
    this.bubbles = init.bubbles !== false;
    this.cancelable = !!init.cancelable;
    this.isComposing = !!init.isComposing;
    this.key = init.key;
    this.relatedTarget = init.relatedTarget || null;
    this.target = null;
    this.currentTarget = null;
    this.defaultPrevented = false;
    this._stop = false;
  }
  preventDefault() { this.defaultPrevented = true; }
  stopPropagation() { this._stop = true; }
}

class MiniNode {
  constructor(nodeType, ownerDocument) {
    this.nodeType = nodeType;
    this.ownerDocument = ownerDocument;
    this.parentNode = null;
    this.childNodes = [];
    this.__v = undefined;
    this.__kids = undefined;
  }
  get firstChild() { return this.childNodes[0] || null; }
  get lastChild() { return this.childNodes[this.childNodes.length - 1] || null; }
  get isConnected() {
    let node = this;
    while (node.parentNode) node = node.parentNode;
    return node === this.ownerDocument;
  }
  _mutate() { if (this.ownerDocument && this.ownerDocument.__mutate) this.ownerDocument.__mutate(); }
  appendChild(child) { return this.insertBefore(child, null); }
  insertBefore(child, ref) {
    if (child.nodeType === 11) {
      const moved = child.childNodes.slice();
      for (const node of moved) this.insertBefore(node, ref);
      return child;
    }
    if (child.parentNode) child.parentNode.removeChild(child);
    let at = ref ? this.childNodes.indexOf(ref) : -1;
    if (at < 0) at = this.childNodes.length;
    this.childNodes.splice(at, 0, child);
    child.parentNode = this;
    this._mutate();
    return child;
  }
  removeChild(child) {
    const at = this.childNodes.indexOf(child);
    if (at >= 0) {
      this.childNodes.splice(at, 1);
      child.parentNode = null;
      this._mutate();
    }
    return child;
  }
  replaceChild(next, prev) {
    const at = this.childNodes.indexOf(prev);
    if (at < 0) return prev;
    if (next.parentNode) next.parentNode.removeChild(next);
    next.parentNode = this;
    this.childNodes[at] = next;
    prev.parentNode = null;
    this._mutate();
    return prev;
  }
  contains(node) {
    for (let cur = node; cur; cur = cur.parentNode) if (cur === this) return true;
    return false;
  }
}

class MiniText extends MiniNode {
  constructor(data, ownerDocument) { super(3, ownerDocument); this.__data = String(data); }
  get nodeValue() { return this.__data; }
  set nodeValue(value) {
    const next = String(value);
    if (next !== this.__data) { this.__data = next; this._mutate(); }
  }
  get textContent() { return this.__data; }
  set textContent(value) { this.nodeValue = value; }
}

class MiniFragment extends MiniNode {
  constructor(ownerDocument) { super(11, ownerDocument); }
}

function matchesPart(el, part) {
  if (!el || el.nodeType !== 1) return false;
  let rest = part;
  const tag = /^[a-zA-Z][\w-]*/.exec(rest);
  if (tag) {
    if (el.localName !== tag[0].toLowerCase()) return false;
    rest = rest.slice(tag[0].length);
  }
  while (rest.length) {
    if (rest[0] === ".") {
      const m = /^\.([\w-]+)/.exec(rest);
      if (!m) return false;
      if (!String(el.getAttribute("class") || "").split(/\s+/).includes(m[1])) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === "#") {
      const m = /^#([\w-]+)/.exec(rest);
      if (!m) return false;
      if (String(el.getAttribute("id") || "") !== m[1]) return false;
      rest = rest.slice(m[0].length);
    } else if (rest[0] === "[") {
      const end = rest.indexOf("]");
      if (end < 0) return false;
      const body = rest.slice(1, end).trim();
      const m = /^([\w-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\]]*)))?$/.exec(body);
      if (!m) return false;
      const actual = el.getAttribute(m[1]);
      const wanted = m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4];
      if (wanted === undefined) { if (actual === null) return false; }
      else if (actual !== wanted) return false;
      rest = rest.slice(end + 1);
    } else return false;
  }
  return true;
}

function matchesSelector(el, selector) {
  const parts = String(selector).trim().split(/\s+/);
  if (!matchesPart(el, parts[parts.length - 1])) return false;
  let cur = el.parentNode;
  for (let i = parts.length - 2; i >= 0; i--) {
    let found = false;
    while (cur && cur.nodeType === 1) {
      if (matchesPart(cur, parts[i])) { found = true; cur = cur.parentNode; break; }
      cur = cur.parentNode;
    }
    if (!found) return false;
  }
  return true;
}

class MiniElement extends MiniNode {
  constructor(tag, ownerDocument) {
    super(1, ownerDocument);
    this.tagName = String(tag).toUpperCase();
    this.localName = String(tag).toLowerCase();
    this.attributes = new Map();
    this.style = {};
    this.listeners = new Map();
    this._hidden = false;
    this._checked = false;
    this._disabled = false;
    this._selected = false;
    this._value = undefined;
  }
  setAttribute(name, value) {
    const key = String(name);
    const next = String(value);
    if (this.attributes.get(key) === next) return;
    this.attributes.set(key, next);
    this._mutate();
  }
  getAttribute(name) { return this.attributes.has(name) ? this.attributes.get(name) : null; }
  hasAttribute(name) { return this.attributes.has(name); }
  removeAttribute(name) {
    if (this.attributes.delete(name)) this._mutate();
  }
  get className() { return this.attributes.get("class") || ""; }
  set className(value) { this.setAttribute("class", value); }
  get hidden() { return this._hidden; }
  set hidden(value) { const next = !!value; if (next !== this._hidden) { this._hidden = next; this._mutate(); } }
  get checked() { return this._checked; }
  set checked(value) { const next = !!value; if (next !== this._checked) { this._checked = next; this._mutate(); } }
  get disabled() { return this._disabled; }
  set disabled(value) { const next = !!value; if (next !== this._disabled) { this._disabled = next; this._mutate(); } }
  get selected() { return this._selected; }
  set selected(value) { const next = !!value; if (next !== this._selected) { this._selected = next; this._mutate(); } }
  get value() { return this._value !== undefined ? this._value : (this.attributes.has("value") ? this.attributes.get("value") : ""); }
  set value(next) {
    const value = String(next == null ? "" : next);
    if (value !== this._value) { this._value = value; this._mutate(); }
  }
  get textContent() {
    let out = "";
    for (const child of this.childNodes) out += child.textContent;
    return out;
  }
  set textContent(value) {
    const next = value == null ? "" : String(value);
    if (!this.childNodes.length && next === "") return;
    if (this.childNodes.length === 1 && this.childNodes[0].nodeType === 3 && this.childNodes[0].nodeValue === next) return;
    for (const child of this.childNodes) child.parentNode = null;
    this.childNodes = [];
    if (next !== "") {
      const text = new MiniText(next, this.ownerDocument);
      text.parentNode = this;
      this.childNodes.push(text);
    }
    this._mutate();
  }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  dispatchEvent(event) {
    if (!event.target) event.target = this;
    const path = [];
    for (let cur = this; cur; cur = cur.parentNode) path.push(cur);
    if (this.ownerDocument && path[path.length - 1] !== this.ownerDocument) path.push(this.ownerDocument);
    for (const node of path) {
      event.currentTarget = node;
      const list = node.listeners && node.listeners.get(event.type);
      if (list) for (const fn of list.slice()) fn.call(node, event);
      if (event._stop || !event.bubbles) break;
    }
    return !event.defaultPrevented;
  }
  closest(selector) {
    for (let cur = this; cur; cur = cur.parentNode) if (cur.nodeType === 1 && matchesSelector(cur, selector)) return cur;
    return null;
  }
  matches(selector) { return matchesSelector(this, selector); }
  querySelectorAll(selector) {
    const out = [];
    const walk = (node) => {
      for (const child of node.childNodes) {
        if (child.nodeType === 1) {
          if (matchesSelector(child, selector)) out.push(child);
          walk(child);
        }
      }
    };
    walk(this);
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  focus() { if (this.ownerDocument) this.ownerDocument.activeElement = this; }
  blur() { if (this.ownerDocument && this.ownerDocument.activeElement === this) this.ownerDocument.activeElement = this.ownerDocument.body; }
  getBoundingClientRect() { return { left: 0, top: 0, right: 0, bottom: 0, width: 0, height: 0 }; }
  get offsetWidth() { return 0; }
  get offsetHeight() { return 0; }
}

class MiniDocument extends MiniNode {
  constructor(visibilityState) {
    super(9, null);
    this.ownerDocument = null;
    this.__mutate = () => { this.stats.mutations += 1; };
    this.stats = { mutations: 0 };
    this.listeners = new Map();
    this.activeElement = null;
    this.title = "Magpie";
    this._visibilityState = visibilityState || "visible";
    this.documentElement = null;
    this.body = null;
  }
  get visibilityState() { return this._visibilityState; }
  get hidden() { return this._visibilityState === "hidden"; }
  setVisibility(state) {
    const next = state === "hidden" ? "hidden" : "visible";
    if (next === this._visibilityState) return;
    this._visibilityState = next;
    const event = new FakeEvent("visibilitychange", { bubbles: false });
    this.dispatchEvent(event);
  }
  resetMutations() { this.stats.mutations = 0; }
  createElement(tag) { return new MiniElement(tag, this); }
  createElementNS(_ns, tag) { return new MiniElement(tag, this); }
  createTextNode(data) { return new MiniText(data, this); }
  createDocumentFragment() { return new MiniFragment(this); }
  addEventListener(type, fn) {
    if (!this.listeners.has(type)) this.listeners.set(type, []);
    this.listeners.get(type).push(fn);
  }
  dispatchEvent(event) {
    if (!event.target) event.target = this;
    event.currentTarget = this;
    const list = this.listeners.get(event.type);
    if (list) for (const fn of list.slice()) fn.call(this, event);
    return !event.defaultPrevented;
  }
  _walk(node, fn) {
    for (const child of node.childNodes) {
      if (child.nodeType === 1) { fn(child); this._walk(child, fn); }
    }
  }
  getElementById(id) {
    let found = null;
    if (this.documentElement) {
      if (this.documentElement.getAttribute("id") === id) return this.documentElement;
      this._walk(this.documentElement, (el) => { if (!found && el.getAttribute("id") === id) found = el; });
    }
    return found;
  }
  querySelectorAll(selector) {
    const out = [];
    if (this.documentElement) {
      if (matchesSelector(this.documentElement, selector)) out.push(this.documentElement);
      this._walk(this.documentElement, (el) => { if (matchesSelector(el, selector)) out.push(el); });
    }
    return out;
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
}

/** Builds the static skeleton of panel.html with a clean mutation counter. */
function createPanelDocument(options = {}) {
  const doc = new MiniDocument(options.visibility || "visible");
  const html = doc.createElement("html");
  html.setAttribute("lang", "zh-CN");
  doc.appendChild(html);
  doc.documentElement = html;
  const body = doc.createElement("body");
  html.appendChild(body);
  doc.body = body;
  doc.activeElement = body;
  const make = (tag, attrs = {}, parent = body, text) => {
    const el = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) if (k === "hidden") el.hidden = !!v; else el.setAttribute(k, String(v));
    if (text !== undefined) el.textContent = text;
    if (parent) parent.appendChild(el);
    return el;
  };
  const app = make("div", { class: "app", id: "app" });
  const top = make("header", { class: "top" }, app);
  const row = make("div", { class: "top__row" }, top);
  make("span", { class: "brand", "aria-hidden": "true" }, row);
  make("span", { class: "top__title", id: "title" }, row, "Magpie");
  make("span", { class: "top__meta", id: "updated" }, row);
  make("span", { class: "spacer" }, row);
  make("button", { class: "icon", id: "refresh", type: "button" }, row);
  make("div", { class: "tabs", id: "tabs", role: "tablist" }, top);
  make("div", { class: "tools", id: "tools" });
  make("div", { class: "crumbs", id: "crumbs", hidden: true });
  const pin = make("section", { class: "pin", id: "pin", hidden: true });
  make("label", { class: "pin__label", id: "pin-label", for: "pin-select" }, pin, "固定到输入框下方");
  make("select", { class: "pin__select", id: "pin-select" }, pin);
  make("div", { class: "preview", id: "preview", role: "status" }, pin);
  make("section", { class: "tiles", id: "tiles", "aria-label": "概览" });
  make("main", { id: "main" });
  make("div", { class: "tip", id: "tip", role: "tooltip", hidden: true });
  doc.resetMutations();
  return doc;
}

function createWindow(doc) {
  const timeouts = new Map();
  const intervals = new Map();
  let seq = 0;
  const listeners = new Map();
  const win = {
    document: doc,
    innerWidth: 440,
    innerHeight: 900,
    kettu: null,
    MagpiePanelModel: null,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      const list = listeners.get(event.type);
      if (list) for (const fn of list.slice()) fn.call(win, event);
    },
    setTimeout(fn, ms) { const id = ++seq; timeouts.set(id, { fn, ms: Number(ms) || 0 }); return id; },
    clearTimeout(id) { timeouts.delete(id); },
    setInterval(fn, ms) { const id = ++seq; intervals.set(id, { fn, ms: Number(ms) || 0 }); return id; },
    clearInterval(id) { intervals.delete(id); },
    matchMedia() { return { matches: false, addEventListener() {}, addListener() {} }; },
    pendingTimeouts() { return timeouts.size; },
    pendingIntervals() { return intervals.size; },
    runIntervals(ms) { for (const item of intervals.values()) if (item.ms === ms) item.fn(); },
    runTimeouts() {
      const pending = [...timeouts.entries()];
      timeouts.clear();
      for (const [, item] of pending) item.fn();
    }
  };
  win.window = win;
  return win;
}

/** Runs panel.js in a VM with the fake DOM and a recording host. */
function mountPanel(options = {}) {
  const doc = createPanelDocument({ visibility: options.visibility || "visible" });
  const win = createWindow(doc);
  const posted = [];
  const callbacks = { theme: [], locale: [], message: [] };
  const host = {
    locale: options.locale || "zh-CN",
    theme: { mode: options.theme || "light" },
    onTheme(fn) { callbacks.theme.push(fn); },
    onLocale(fn) { callbacks.locale.push(fn); },
    onMessage(fn) { callbacks.message.push(fn); },
    postMessage(message) { posted.push(message); }
  };
  win.kettu = options.host === null ? null : host;
  win.MagpiePanelModel = options.model;
  const sandbox = {
    window: win,
    document: doc,
    Event: FakeEvent,
    CompositionEvent: FakeEvent,
    InputEvent: FakeEvent,
    PointerEvent: FakeEvent,
    KeyboardEvent: FakeEvent,
    console,
    performance: { now: () => 0 }
  };
  vm.createContext(sandbox);
  vm.runInContext(options.source, sandbox, { filename: "panel.js" });
  return {
    doc,
    win,
    host,
    posted,
    sendPanel(message) { for (const fn of callbacks.message.slice()) fn(message); },
    sendStatus(message) { for (const fn of callbacks.message.slice()) fn(message); },
    emitTheme(mode) { for (const fn of callbacks.theme.slice()) fn({ mode }); },
    emitLocale(locale) { for (const fn of callbacks.locale.slice()) fn(locale); },
    hide() { doc.setVisibility("hidden"); },
    show() { doc.setVisibility("visible"); },
    fire(el, type, init) { return el.dispatchEvent(new FakeEvent(type, init || {})); },
    type(text) {
      const input = doc.getElementById("search");
      input.focus();
      input.value = text;
      this.fire(input, "input", { bubbles: true });
      return input;
    },
    routes() { return posted.filter((msg) => msg.type === "route"); },
    refreshes() { return posted.filter((msg) => msg.type === "refresh"); },
    readies() { return posted.filter((msg) => msg.type === "ready"); }
  };
}

module.exports = { FakeEvent, createPanelDocument, createWindow, mountPanel };
