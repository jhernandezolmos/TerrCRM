/* eslint-disable @typescript-eslint/no-this-alias -- walks a linked tree from the current node */
// Read as text by Vite. Runs ONLY inside QuickJS, never in the browser's own engine.
// This is the document that page code sees. It keeps its own tree and sends plain JSON changes to the renderer, which
// checks each one against the allow-list. A guest can change its own globals, so nothing here is a security boundary.
export default function install(send, start) {
  "use strict";
  const global = globalThis;
  const toJson = JSON.stringify, fromJson = JSON.parse;
  const { initial, viewer, context, events } = fromJson(start);
  const HTML = "http://www.w3.org/1999/xhtml", SVG = "http://www.w3.org/2000/svg";
  const changes = [], freed = [], byId = new Map(), requests = new Map(), timers = new Map(), listening = new Set();
  let next = initial.next, serial = 1, frames = 1;

  function call(...message) {
    const reply = send(toJson(message));
    if (typeof reply !== "string") throw new Error("This operation is unavailable in a page");
    return fromJson(reply).value;
  }
  function flush() {
    if (freed.length) changes.push(["f", freed.splice(0)]);
    if (changes.length) call("flush", changes.splice(0));
  }
  const change = (...op) => { changes.push(op); };
  const ask = (...message) => { flush(); return call(...message); };
  const text = value => typeof value === "string" ? value : Array.isArray(value) || (value && typeof value === "object" && !(value instanceof Error))
    ? (() => { try { return toJson(value); } catch { return String(value); } })() : String(value);
  const describe = e => e instanceof Error ? e.name + ": " + e.message + (e.stack ? "\n" + e.stack : "") : text(e);
  const log = (level, values) => { call("log", level, values.map(v => v instanceof Error ? describe(v) : text(v)).join(" ").slice(0, 4000)); };
  const report = e => log("error", [e]);

  // Text can't become code: no eval and no Function constructor.
  for (const fn of [function () {}, async function () {}, function* () {}, async function* () {}])
    Object.defineProperty(Object.getPrototypeOf(fn), "constructor", { value: function () { throw new TypeError("Creating code from text is unavailable"); } });
  global.Function = function () { throw new TypeError("Creating code from text is unavailable"); };
  global.Function.prototype = Object.getPrototypeOf(function () {});
  delete global.eval;

  const weak = new FinalizationRegistry(id => { byId.delete(id); freed.push(id); });
  const kebab = s => s.startsWith("--") ? s : s.replace(/^(webkit|moz|ms)(?=[A-Z])/, "-$1").replace(/[A-Z]/g, c => "-" + c.toLowerCase());
  const camel = s => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());

  class Event {
    constructor(type, init = {}) {
      this.type = String(type); this.bubbles = !!init.bubbles; this.cancelable = !!init.cancelable; this.composed = false;
      this.detail = init.detail ?? null; this.target = null; this.currentTarget = null; this.eventPhase = 0;
      this.defaultPrevented = false; this.isTrusted = false; this.timeStamp = call("now"); this._stop = 0;
    }
    get cancelBubble() { return this._stop > 0; }
    get returnValue() { return !this.defaultPrevented; }
    preventDefault() { if (this.cancelable) this.defaultPrevented = true; }
    stopPropagation() { this._stop = Math.max(this._stop, 1); }
    stopImmediatePropagation() { this._stop = 2; }
    composedPath() { return pathOf(this.target); }
  }
  class CustomEvent extends Event {}
  class UIEvent extends Event { constructor(type, init = {}) { super(type, init); for (const k in init) if (!(k in this)) this[k] = init[k]; } }

  class EventTarget {
    addEventListener(type, fn, options) {
      if (!fn) return;
      const o = typeof options === "object" && options ? options : { capture: !!options };
      const map = this._on ??= new Map(), list = map.get(type) ?? map.set(type, []).get(type);
      if (list.some(l => l.fn === fn && l.capture === !!o.capture)) return;
      list.push({ fn, capture: !!o.capture, once: !!o.once });
      o.signal?.addEventListener?.("abort", () => this.removeEventListener(type, fn, o));
      if (events.includes(type) && !listening.has(type)) { listening.add(type); change("listen", type); }
    }
    removeEventListener(type, fn, options) {
      const capture = typeof options === "object" && options ? !!options.capture : !!options;
      const list = this._on?.get(type), at = list?.findIndex(l => l.fn === fn && l.capture === capture) ?? -1;
      if (at >= 0) this._on.set(type, list.toSpliced(at, 1));
    }
    dispatchEvent(event) { return dispatch(this, event); }
  }
  for (const type of events) Object.defineProperty(EventTarget.prototype, "on" + type, {
    configurable: true,
    get() { return this._handlers?.[type] ?? null; },
    set(fn) {
      const all = this._handlers ??= {};
      if (all[type]) this.removeEventListener(type, all[type]);
      all[type] = typeof fn === "function" ? fn : null;
      if (all[type]) this.addEventListener(type, fn);
    },
  });
  const windowEvents = new EventTarget();
  function pathOf(target) {
    const path = [];
    for (let n = target; n; n = n._parent) path.push(n);
    if (path.at(-1) === root || path.at(-1) === head) path.push(document);
    if (path.at(-1) === document) path.push(windowEvents);
    return path;
  }
  function run(node, event, capture) {
    for (const l of node._on?.get(event.type) ?? []) {
      if (l.capture !== capture) continue;
      if (event._stop === 2) return;
      if (l.once) node.removeEventListener(event.type, l.fn, l.capture);
      event.currentTarget = node === windowEvents ? global : node;
      try {
        const out = typeof l.fn === "function" ? l.fn.call(event.currentTarget, event) : l.fn.handleEvent(event);
        if (out && typeof out.then === "function") out.then(undefined, report);
      } catch (e) { report(e); }
    }
  }
  function dispatch(target, event) {
    const path = pathOf(target);
    event.target = target === windowEvents ? global : target;
    global.event = event;
    event.eventPhase = 1;
    for (const n of path.slice(1).reverse()) { if (event._stop) break; run(n, event, true); }
    event.eventPhase = 2;
    if (!event._stop) { run(target, event, true); if (event._stop < 2) run(target, event, false); }
    event.eventPhase = 3;
    if (event.bubbles) for (const n of path.slice(1)) { if (event._stop) break; run(n, event, false); }
    event.currentTarget = null; event.eventPhase = 0;
    global.event = undefined;
    return !event.defaultPrevented;
  }

  class Node extends EventTarget {
    get ownerDocument() { return this === document ? null : document; }
    get parentNode() { return this._parent ?? (this === root || this === head ? document : null); }
    get parentElement() { return this._parent instanceof Element ? this._parent : null; }
    get firstChild() { return this._first ?? null; }
    get lastChild() { return this._last ?? null; }
    get nextSibling() { return this._next ?? null; }
    get previousSibling() { return this._prev ?? null; }
    get childNodes() { const out = []; for (let n = this._first; n; n = n._next) out.push(n); out.item = i => out[i] ?? null; return out; }
    get isConnected() { let n = this; while (n._parent) n = n._parent; return n === root || n === head || n === document; }
    get textContent() { let out = ""; for (let n = this._first; n; n = n._next) if (n.nodeType !== 8) out += n.textContent; return out; }
    set textContent(value) {
      const s = value == null ? "" : String(value);
      if (this._first && this._first === this._last && this._first.nodeType === 3 && s) { this._first.data = s; return; }
      while (this._first) this.removeChild(this._first);
      if (s) this.appendChild(document.createTextNode(s));
    }
    get nodeValue() { return null; }
    set nodeValue(_v) { /* Only text nodes have one. */ }
    hasChildNodes() { return !!this._first; }
    contains(node) { for (let n = node; n; n = n._parent) if (n === this) return true; return false; }
    getRootNode() { let n = this; while (n._parent) n = n._parent; return n === root || n === head ? document : n; }
    isSameNode(node) { return this === node; }
    normalize() { /* Text nodes are never split here. */ }
    compareDocumentPosition(other) {
      if (this === other) return 0;
      if (this.contains(other)) return 20;
      if (other.contains(this)) return 10;
      const a = pathOf(this).reverse(), b = pathOf(other).reverse();
      let i = 0; while (a[i] && a[i] === b[i]) i++;
      for (let n = a[i]; n; n = n._next) if (n === b[i]) return 4;
      return 2;
    }
    appendChild(node) { return this.insertBefore(node, null); }
    insertBefore(node, before) {
      if (!(node instanceof Node)) throw new TypeError("Expected a node");
      before ??= null;
      if (node === before) return node;
      if (node.nodeType === 11) { for (const child of node.childNodes) this.insertBefore(child, before); return node; }
      if (node.contains(this)) throw new Error("A node can't contain itself");
      if (before && before._parent !== this) throw new Error("The reference node is not a child of this node");
      if (node._parent) unlink(node);
      const prev = before ? before._prev : this._last;
      node._parent = this; node._next = before; node._prev = prev ?? null;
      if (prev) prev._next = node; else this._first = node;
      if (before) before._prev = node; else this._last = node;
      if (this._id) change("i", this._id, node._id, before?._id ?? 0);
      return node;
    }
    removeChild(node) {
      if (node?._parent !== this) throw new Error("The node to remove is not a child of this node");
      unlink(node);
      if (this._id) change("r", node._id);
      return node;
    }
    replaceChild(node, old) { this.insertBefore(node, old); return this.removeChild(old); }
    remove() { this._parent?.removeChild(this); }
    cloneNode(deep) {
      const copy = this.nodeType === 1 ? document.createElementNS(this.namespaceURI, this.localName) : this.nodeType === 3 ? document.createTextNode(this.data)
        : this.nodeType === 8 ? document.createComment(this.data) : document.createDocumentFragment();
      if (this.nodeType === 1) for (const [k, v] of this._attrs) copy.setAttribute(k, v);
      if (deep) for (let n = this._first; n; n = n._next) copy.appendChild(n.cloneNode(true));
      return copy;
    }
  }
  function unlink(node) {
    const p = node._parent;
    if (node._prev) node._prev._next = node._next; else p._first = node._next;
    if (node._next) node._next._prev = node._prev; else p._last = node._prev;
    node._parent = node._next = node._prev = null;
  }
  const nodes = list => list.map(n => n instanceof Node ? n : document.createTextNode(String(n)));
  const parentMethods = {
    append(...list) { for (const n of nodes(list)) this.appendChild(n); },
    prepend(...list) { const first = this._first ?? null; for (const n of nodes(list)) this.insertBefore(n, first); },
    replaceChildren(...list) { while (this._first) this.removeChild(this._first); this.append(...list); },
    querySelector(q) { return find(this, q, true)[0] ?? null; },
    querySelectorAll(q) { const out = find(this, q, false); out.item = i => out[i] ?? null; return out; },
    getElementsByTagName(tag) { return this.querySelectorAll(tag); },
    getElementsByClassName(names) { return this.querySelectorAll(String(names).trim().split(/\s+/).map(n => "." + n).join("")); },
  };
  const childMethods = {
    before(...list) { const p = this._parent; if (p) for (const n of nodes(list)) p.insertBefore(n, this); },
    after(...list) { const p = this._parent, at = this._next ?? null; if (p) for (const n of nodes(list)) p.insertBefore(n, at); },
    replaceWith(...list) { this.before(...list); this.remove(); },
  };
  const lists = {
    children() { return this.childNodes.filter(n => n.nodeType === 1); },
    firstElementChild() { return this.children[0] ?? null; },
    lastElementChild() { return this.children.at(-1) ?? null; },
    childElementCount() { return this.children.length; },
  };
  function mix(target, methods) { for (const k in methods) Object.defineProperty(target.prototype, k, { value: methods[k], configurable: true, writable: true }); }
  function getters(target, methods) { for (const k in methods) Object.defineProperty(target.prototype, k, { get: methods[k], configurable: true }); }
  const find = (node, q, one) => node === document ? find(root, q, one)
    : node._id ? ask("query", node._id, String(q), one).map(id => byId.get(id)?.deref()).filter(Boolean) : [];

  class CharacterData extends Node {
    get data() { return this._data; }
    set data(v) { const s = v == null ? "" : String(v); if (s === this._data) return; this._data = s; change("d", this._id, s); }
    get nodeValue() { return this._data; } set nodeValue(v) { this.data = v; }
    get textContent() { return this._data; } set textContent(v) { this.data = v; }
    get length() { return this._data.length; }
  }
  mix(CharacterData, childMethods);
  class Text extends CharacterData { get nodeType() { return 3; } get nodeName() { return "#text"; } }
  class Comment extends CharacterData { get nodeType() { return 8; } get nodeName() { return "#comment"; } }
  class DocumentFragment extends Node { get nodeType() { return 11; } get nodeName() { return "#document-fragment"; } }
  mix(DocumentFragment, parentMethods); getters(DocumentFragment, lists);

  class ClassList {
    constructor(el) { this._el = el; }
    get _all() { return (this._el.getAttribute("class") ?? "").split(/\s+/).filter(Boolean); }
    get length() { return this._all.length; }
    get value() { return this._el.className; }
    _save(all) { this._el.setAttribute("class", [...new Set(all)].join(" ")); }
    contains(name) { return this._all.includes(name); }
    add(...names) { this._save([...this._all, ...names]); }
    remove(...names) { this._save(this._all.filter(n => !names.includes(n))); }
    replace(a, b) { const has = this.contains(a); if (has) this._save(this._all.map(n => n === a ? b : n)); return has; }
    toggle(name, force) { const on = force ?? !this.contains(name); if (on) this.add(name); else this.remove(name); return on; }
    forEach(fn) { this._all.forEach(fn); }
    [Symbol.iterator]() { return this._all[Symbol.iterator](); }
    toString() { return this.value; }
  }
  function styleOf(el) {
    const parse = () => new Map((el.getAttribute("style") ?? "").split(/;(?![^(]*\))/).map(s => { const i = s.indexOf(":"); return [s.slice(0, i).trim(), s.slice(i + 1).trim()]; }).filter(([k, v]) => k && v));
    const save = map => map.size ? el.setAttribute("style", [...map].map(([k, v]) => k + ": " + v).join("; ")) : el.removeAttribute("style");
    const methods = {
      setProperty(k, v, important) { const map = parse(); if (v == null || v === "") map.delete(k); else map.set(k, String(v) + (important ? " !important" : "")); save(map); },
      removeProperty(k) { const map = parse(), old = map.get(k) ?? ""; map.delete(k); save(map); return old; },
      getPropertyValue: k => parse().get(k) ?? "",
    };
    return new Proxy({}, {
      has: (_, k) => typeof k === "string",
      get: (_, k) => typeof k !== "string" ? undefined : k in methods ? methods[k] : k === "cssText" ? el.getAttribute("style") ?? "" : methods.getPropertyValue(kebab(k)),
      set: (_, k, v) => { if (k === "cssText") { if (v) el.setAttribute("style", v); else el.removeAttribute("style"); } else methods.setProperty(kebab(String(k)), v); return true; },
    });
  }

  class Element extends Node {
    get nodeType() { return 1; }
    get localName() { return this._tag; }
    get tagName() { return this.namespaceURI === HTML ? this._tag.toUpperCase() : this._tag; }
    get nodeName() { return this.tagName; }
    get namespaceURI() { return this._ns; }
    get attributes() { return [...this._attrs].map(([name, value]) => ({ name, value, localName: name, specified: true })); }
    getAttribute(name) { return this._attrs.get(this._ns === HTML ? String(name).toLowerCase() : String(name)) ?? null; }
    setAttribute(name, value) {
      const k = this._ns === HTML ? String(name).toLowerCase() : String(name), v = String(value);
      if (this._attrs.get(k) === v) return;
      this._attrs.set(k, v); change("a", this._id, k, v);
    }
    setAttributeNS(_ns, name, value) { this.setAttribute(name, value); }
    removeAttribute(name) { const k = this._ns === HTML ? String(name).toLowerCase() : String(name); if (this._attrs.delete(k)) change("a", this._id, k, null); }
    removeAttributeNS(_ns, name) { this.removeAttribute(name); }
    hasAttribute(name) { return this.getAttribute(name) !== null; }
    hasAttributes() { return this._attrs.size > 0; }
    getAttributeNames() { return [...this._attrs.keys()]; }
    toggleAttribute(name, force) { const on = force ?? !this.hasAttribute(name); if (on) this.setAttribute(name, ""); else this.removeAttribute(name); return on; }
    get classList() { return this._classes ??= new ClassList(this); }
    get style() { return this._style ??= styleOf(this); }
    set style(v) { this.style.cssText = v; }
    get dataset() {
      return this._data ??= new Proxy({}, {
        get: (_, k) => typeof k === "string" ? this.getAttribute("data-" + kebab(k)) ?? undefined : undefined,
        set: (_, k, v) => { this.setAttribute("data-" + kebab(k), v); return true; },
        has: (_, k) => typeof k === "string" && this.hasAttribute("data-" + kebab(k)),
        deleteProperty: (_, k) => { this.removeAttribute("data-" + kebab(k)); return true; },
        ownKeys: () => this.getAttributeNames().filter(n => n.startsWith("data-")).map(n => camel(n.slice(5))),
        getOwnPropertyDescriptor: (_, k) => ({ value: this.dataset[k], enumerable: true, configurable: true }),
      });
    }
    get nextElementSibling() { let n = this._next; while (n && n.nodeType !== 1) n = n._next; return n ?? null; }
    get previousElementSibling() { let n = this._prev; while (n && n.nodeType !== 1) n = n._prev; return n ?? null; }
    get innerHTML() { return ask("html", this._id); }
    set innerHTML(v) { this.replaceChildren(...parseHtml(v, this)); }
    get outerHTML() { const box = document.createElement("div"); box.append(this.cloneNode(true)); return box.innerHTML; }
    insertAdjacentHTML(where, v) { this._adjacent(where, parseHtml(v, /^(beforebegin|afterend)$/i.test(where) ? this._parent ?? root : this)); }
    insertAdjacentElement(where, el) { this._adjacent(where, [el]); return el; }
    insertAdjacentText(where, v) { this._adjacent(where, [String(v)]); }
    _adjacent(where, list) { this[{ beforebegin: "before", afterbegin: "prepend", beforeend: "append", afterend: "after" }[String(where).toLowerCase()]](...list); }
    matches(q) { return ask("matches", this._id, String(q)); }
    closest(q) { for (let n = this; n instanceof Element; n = n._parent) if (n.matches(q)) return n; return null; }
    getBoundingClientRect() { return ask("rect", this._id); }
    getClientRects() { return [this.getBoundingClientRect()]; }
    focus() { change("call", this._id, "focus"); }
    blur() { change("call", this._id, "blur"); }
    select() { change("call", this._id, "select"); }
    scrollIntoView() { change("call", this._id, "scrollIntoView"); }
    checkValidity() { return ask("get", this._id, "valid"); }
    reportValidity() { return this.checkValidity(); }
    click() { dispatch(this, new UIEvent("click", { bubbles: true, cancelable: true, button: 0 })); }
    setPointerCapture() { /* Pointer events already reach the whole page. */ }
    releasePointerCapture() { /* See setPointerCapture. */ }
    reset() { for (const el of this.querySelectorAll("input,textarea,select")) { if ("checked" in el && /checkbox|radio/.test(el.type)) el.checked = el.hasAttribute("checked"); else el.value = el.getAttribute("value") ?? ""; } }
  }
  mix(Element, parentMethods); mix(Element, childMethods); getters(Element, lists);
  const define = (target, name, get, set) => Object.defineProperty(target.prototype, name, { get, set, configurable: true, enumerable: true });
  class HTMLElement extends Element {}
  class SVGElement extends Element {}
  for (const [prop, attr] of Object.entries({ id: "id", className: "class" })) define(Element, prop, function () { return this.getAttribute(attr) ?? ""; }, function (v) { this.setAttribute(attr, v); });
  for (const prop of ["title", "lang", "dir", "type", "name", "placeholder", "src", "alt", "label", "min", "max", "step", "pattern", "inputMode", "scope", "dateTime"])
    define(HTMLElement, prop, function () { return this.getAttribute(prop) ?? (prop === "type" && this._tag === "input" ? "text" : ""); }, function (v) { this.setAttribute(prop, v); });
  define(HTMLElement, "htmlFor", function () { return this.getAttribute("for") ?? ""; }, function (v) { this.setAttribute("for", v); });
  for (const prop of ["tabIndex", "rowSpan", "colSpan", "rows", "cols", "maxLength", "size"])
    define(HTMLElement, prop, function () { return Number(this.getAttribute(prop) ?? (prop === "tabIndex" ? -1 : 0)); }, function (v) { this.setAttribute(prop, v); });
  for (const prop of ["hidden", "disabled", "required", "readOnly", "multiple", "open", "draggable"])
    define(HTMLElement, prop, function () { return this.hasAttribute(prop) && this.getAttribute(prop) !== "false"; }, function (v) { if (prop === "draggable") this.setAttribute(prop, !!v); else this.toggleAttribute(prop, !!v); });
  for (const prop of ["offsetWidth", "offsetHeight", "offsetTop", "offsetLeft", "clientWidth", "clientHeight", "scrollWidth", "scrollHeight"])
    define(Element, prop, function () { return ask("get", this._id, prop); }, undefined);
  for (const prop of ["scrollTop", "scrollLeft"]) define(Element, prop, function () { return ask("get", this._id, prop); }, function (v) { change("p", this._id, prop, Number(v)); });
  define(HTMLElement, "innerText", function () { return this.textContent; }, function (v) { this.textContent = v; });
  // Form state lives in the browser, because the person types there.
  const live = (target, prop, cast) => define(target, prop, function () { return ask("get", this._id, prop); }, function (v) { change("p", this._id, prop, cast(v)); });
  const string = v => v == null ? "" : String(v);
  class HTMLInputElement extends HTMLElement {
    get valueAsNumber() { return this.value === "" ? NaN : Number(this.value); }
    get form() { return this.closest("form"); }
  }
  class HTMLTextAreaElement extends HTMLElement { get form() { return this.closest("form"); } }
  class HTMLSelectElement extends HTMLElement {
    get options() { return this.querySelectorAll("option"); }
    get selectedOptions() { return this.options.filter(o => o.selected); }
    get form() { return this.closest("form"); }
  }
  class HTMLOptionElement extends HTMLElement { get text() { return this.textContent; } }
  class HTMLFormElement extends HTMLElement {
    get elements() { return this.querySelectorAll("input,select,textarea,button"); }
    requestSubmit() { dispatch(this, new Event("submit", { bubbles: true, cancelable: true })); }
  }
  for (const c of [HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement]) live(c, "value", string);
  for (const p of ["checked", "indeterminate"]) live(HTMLInputElement, p, Boolean);
  for (const c of [HTMLInputElement, HTMLTextAreaElement]) for (const p of ["selectionStart", "selectionEnd"]) live(c, p, Number);
  live(HTMLSelectElement, "selectedIndex", Number); live(HTMLOptionElement, "selected", Boolean);
  define(HTMLOptionElement, "value", function () { return this.getAttribute("value") ?? this.textContent; }, function (v) { this.setAttribute("value", v); });
  define(HTMLElement, "value", function () { return this.getAttribute("value") ?? ""; }, function (v) { this.setAttribute("value", v); });
  const classes = { input: HTMLInputElement, textarea: HTMLTextAreaElement, select: HTMLSelectElement, option: HTMLOptionElement, form: HTMLFormElement };

  function track(node, id) { node._id = id; byId.set(id, new WeakRef(node)); weak.register(node, id); return node; }
  function makeElement(tag, ns, id) {
    const node = ns === SVG ? new SVGElement() : new (classes[tag] ?? HTMLElement)();
    node._tag = tag; node._ns = ns; node._attrs = new Map();
    return track(node, id);
  }
  function adopt(item, link) {
    if (item.length === 2) { const t = new Text(); t._data = item[1]; return track(t, item[0]); }
    const [id, tag, svg, attrs, children] = item, el = makeElement(tag, svg ? SVG : HTML, id);
    el._attrs = new Map(attrs);
    for (const child of children) link(el, adopt(child, link));
    return el;
  }
  // The first tree already exists in the browser, so it is linked without sending changes.
  const quiet = (parent, node) => { node._parent = parent; node._prev = parent._last ?? null; node._next = null; if (parent._last) parent._last._next = node; else parent._first = node; parent._last = node; };
  function parseHtml(source, parent) {
    const build = item => {
      if (typeof item === "string") return document.createTextNode(item);
      const el = document.createElementNS(item.svg ? SVG : HTML, item.tag);
      for (const [k, v] of item.attrs) el.setAttribute(k, v);
      for (const child of item.children) el.appendChild(build(child));
      return el;
    };
    return ask("parse", parent._id, String(source ?? "")).map(build);
  }

  class Document extends Node {
    get nodeType() { return 9; }
    get nodeName() { return "#document"; }
    get documentElement() { return root; }
    get body() { return root; }
    get head() { return head; }
    get defaultView() { return global; }
    get readyState() { return "complete"; }
    get visibilityState() { return "visible"; }
    get hidden() { return false; }
    get activeElement() { return byId.get(ask("active"))?.deref() ?? root; }
    get firstChild() { return root; }
    get childNodes() { return [root]; }
    get textContent() { return null; }
    hasFocus() { return true; }
    contains(node) { return node === document || root.contains(node) || head.contains(node); }
    getElementById(id) { return this.querySelector("#" + String(id).replace(/[^\w-]|^\d/g, c => "\\" + c.codePointAt(0).toString(16) + " ")); }
    createElement(tag) { const t = String(tag).toLowerCase(), id = next++; change("c", id, t, false); return makeElement(t, HTML, id); }
    createElementNS(ns, tag) { if (ns !== SVG) return this.createElement(tag); const id = next++; change("c", id, String(tag), true); return makeElement(String(tag), SVG, id); }
    createTextNode(v) { const t = new Text(); t._data = String(v); track(t, next++); change("t", t._id, t._data); return t; }
    createComment(v) { const c = new Comment(); c._data = String(v); track(c, next++); change("t", c._id, "", true); return c; }
    createDocumentFragment() { return new DocumentFragment(); }
    createEvent() { const e = new Event(""); e.initEvent = (type, bubbles, cancelable) => { e.type = type; e.bubbles = !!bubbles; e.cancelable = !!cancelable; }; return e; }
    importNode(node, deep) { return node.cloneNode(deep); }
    addEventListener(type, fn, options) {
      if (type === "DOMContentLoaded" || type === "readystatechange") Promise.resolve().then(() => fn.call(document, new Event(type))).catch(report);
      else super.addEventListener(type, fn, options);
    }
  }
  for (const k of ["querySelector", "querySelectorAll", "getElementsByTagName", "getElementsByClassName"]) Object.defineProperty(Document.prototype, k, { value: parentMethods[k] });
  Document.prototype.append = (...list) => root.append(...list);
  Document.prototype.title = "";
  const document = new Document();
  const root = adopt(initial.root, quiet), head = adopt(initial.head, quiet);

  // Timers and frames.
  const timer = (fn, delay, repeat, args) => {
    if (typeof fn !== "function") throw new TypeError("A function is required");
    const id = serial++;
    timers.set(id, { fn, repeat, args }); call("timer", id, Number(delay) || 0, repeat);
    return id;
  };
  const clear = id => { if (timers.delete(id)) call("clear", id); };
  const painted = new Map();
  function listenWindow(type, fn, options) {
    if (type === "load" || type === "DOMContentLoaded") Promise.resolve().then(() => fn.call(global, new Event(type))).catch(report);
    else windowEvents.addEventListener(type, fn, options);
  }
  class Observer { observe() {} unobserve() {} disconnect() {} takeRecords() { return []; } }
  const locale = l => (Array.isArray(l) ? l[0] : l) ?? viewer.locale;
  const formatter = (kind, prepare) => class {
    constructor(l, options = {}) { this._l = locale(l); this._o = { ...options }; this.format = (...v) => call("intl", kind, this._l, this._o, prepare(...v)); this.select = this.format; }
    resolvedOptions() { return { locale: this._l, timeZone: viewer.timezone, ...this._o }; }
  };
  const when = d => d === undefined ? Date.now() : Number(d instanceof Date ? d : new Date(d));
  const Intl = { NumberFormat: formatter("number", Number), DateTimeFormat: formatter("date", when), RelativeTimeFormat: formatter("relative", (n, unit) => [Number(n), unit]),
    PluralRules: formatter("plural", Number), ListFormat: formatter("list", list => [...list].map(String)) };
  Number.prototype.toLocaleString = function (l, o) { return new Intl.NumberFormat(l, o).format(this); };
  const dateParts = { toLocaleDateString: { dateStyle: "short" }, toLocaleTimeString: { timeStyle: "medium" }, toLocaleString: { dateStyle: "short", timeStyle: "medium" } };
  for (const k in dateParts) Date.prototype[k] = function (l, o) { return new Intl.DateTimeFormat(l, o && Object.keys(o).length ? o : dateParts[k]).format(this); };

  function rpc(method, ...args) {
    return new Promise((resolve, reject) => {
      const id = serial++;
      requests.set(id, { resolve, reject });
      try { call("rpc", id, method, ...args); } catch (e) { requests.delete(id); reject(e); }
    });
  }
  const store = scope => Object.freeze({ get: key => rpc("storage_get", scope, key), set: (key, value, version = 0) => rpc("storage_set", scope, key, value, version) });
  const terr = Object.freeze({
    context: async () => context, viewer: async () => viewer,
    query: (command, input = {}) => rpc("query", command, input),
    run: (command, input = {}, options = {}) => rpc("run", command, input, options.summary),
    external: (name, values = {}) => rpc("external", name, values),
    open: target => { call("open", target); }, toast: message => { call("toast", String(message)); },
    resize: () => { flush(); call("resize"); }, close: (options = {}) => { call("close", !!options.refresh); },
    storage: Object.freeze({ page: store("page"), record: store("record"), user: store("user") }),
  });
  const define1 = (name, value) => Object.defineProperty(global, name, { value, configurable: true, writable: true });
  const env = {
    window: global, self: global, document, terr, Event, CustomEvent, UIEvent, MouseEvent: UIEvent, KeyboardEvent: UIEvent, InputEvent: UIEvent, PointerEvent: UIEvent,
    EventTarget, Node, Element, HTMLElement, SVGElement, Text, Comment, DocumentFragment, Document, HTMLInputElement, HTMLTextAreaElement, HTMLSelectElement, HTMLOptionElement,
    HTMLFormElement, HTMLIFrameElement: class {}, MutationObserver: Observer, ResizeObserver: Observer, IntersectionObserver: Observer, Intl,
    navigator: Object.freeze({ userAgent: "Terr Pages", language: viewer.locale, languages: [viewer.locale], platform: "", maxTouchPoints: 0 }),
    setTimeout: (fn, delay, ...args) => timer(fn, delay, false, args), setInterval: (fn, delay, ...args) => timer(fn, delay, true, args),
    clearTimeout: clear, clearInterval: clear,
    requestAnimationFrame: fn => { const id = frames++; if (!painted.size) call("frame"); painted.set(id, fn); return id; },
    cancelAnimationFrame: id => { painted.delete(id); },
    queueMicrotask: fn => { Promise.resolve().then(fn).catch(report); },
    structuredClone: v => v === undefined ? undefined : fromJson(toJson(v)),
    performance: Object.freeze({ now: () => call("now"), mark() {}, measure() {} }),
    crypto: Object.freeze({ randomUUID: () => call("uuid") }),
    console: Object.freeze(Object.fromEntries(["log", "info", "debug", "warn", "error"].map(k => [k, (...v) => log(k, v)]))),
    addEventListener: listenWindow, removeEventListener: (...a) => windowEvents.removeEventListener(...a), dispatchEvent: e => dispatch(windowEvents, e),
    matchMedia: q => ({ matches: call("media", String(q)), media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }),
    getComputedStyle: el => new Proxy({}, { get: (_, k) => k === "getPropertyValue" ? name => ask("style", el._id, name) : ask("style", el._id, kebab(String(k))) }),
  };
  for (const k in env) define1(k, env[k]);
  for (const [k, prop] of [["innerWidth", "clientWidth"], ["innerHeight", "windowHeight"]]) Object.defineProperty(global, k, { configurable: true, get: () => call("get", root._id, prop) });

  const settle = promise => { promise?.then?.(undefined, e => { report(e); call("toast", "Script stopped. Check the code and data permissions."); }); };
  return function receive(json) {
    const m = fromJson(json);
    if (m.kind === "flush") { flush(); return "{}"; }
    if (m.kind === "module") { settle(global.__terrRun); delete global.__terrRun; }
    if (m.kind === "timer") { const t = timers.get(m.id); if (t) { if (!t.repeat) timers.delete(m.id); try { t.fn.apply(global, t.args); } catch (e) { report(e); } } }
    if (m.kind === "frame") { const all = [...painted.values()]; painted.clear(); for (const fn of all) try { fn(m.now); } catch (e) { report(e); } }
    if (m.kind === "reply") { const r = requests.get(m.id); requests.delete(m.id); if (m.ok) r?.resolve(m.value); else r?.reject(new Error(m.error)); }
    if (m.kind === "event") {
      const target = m.target === "window" ? windowEvents : byId.get(m.target)?.deref();
      if (!target) return "{}";
      const event = new UIEvent(m.data.type, m.data);
      event.isTrusted = true;
      event.relatedTarget = byId.get(m.related)?.deref() ?? null;
      event.submitter = byId.get(m.data.submitterId)?.deref() ?? null;
      dispatch(target, event);
      return toJson({ prevented: event.defaultPrevented });
    }
    return "{}";
  };
}
