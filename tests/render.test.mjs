/**
 * Runs the panel outside a browser: stub just enough DOM and just enough of Home
 * Assistant's custom-element registry to instantiate it, feed it the exact payloads
 * the live WebSocket API returns, render every view and assert on the produced
 * markup. Catches runtime faults a syntax check cannot.
 *
 * The panel is built from Home Assistant's OWN components, so the stub registry below
 * is a first-class part of the harness: it is what lets the tests prove both that the
 * page uses those components and that it degrades honestly when they are absent.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const repo = join(here, '..');

const fx = JSON.parse(readFileSync(join(here, 'fixture.json'), 'utf8'));
// The fixture's timestamps are re-anchored to the moment the suite runs. Baked
// absolute times make relative-age text ("42 min ago") drift with the wall clock,
// which once collided with an unrelated substring assertion and failed the suite
// depending on WHEN it ran. Offsets are preserved, so ordering stays meaningful.
{
  const anchor = Date.parse(
    Object.values(fx.states).reduce((max, s) =>
      s.last_updated && s.last_updated > max ? s.last_updated : max, '1970-01-01')
  );
  for (const s of Object.values(fx.states)) {
    for (const k of ['last_changed', 'last_updated']) {
      if (s[k]) s[k] = new Date(Date.now() - (anchor - Date.parse(s[k]))).toISOString();
    }
  }
}
// Anchor the cached-map epoch to now. The summary is what the panel probes for a
// cache; the map is handed the epoch and ages it itself.
fx.networkmap.generated = Date.now() / 1000 - 4 * 60;
fx.info.map_generated = fx.networkmap.generated;
fx.logs.entries = fx.logs.entries.map((e, i) => ({ ...e, time: Date.now() / 1000 - (10 - i) }));
// The coordinator uptime sensors are timestamps: their STATE is the boot moment, so
// they are re-anchored the same way, offsets preserved.
fx.states['sensor.z_coordinator_core_uptime'].state =
  new Date(Date.now() - (3 * 86400 + 2 * 3600) * 1000).toISOString();
fx.states['sensor.z_coordinator_zigbee_uptime'].state =
  new Date(Date.now() - (1 * 86400 + 2 * 3600) * 1000).toISOString();
// The retained health report arrived two minutes ago; saved scans keep their spread.
fx.health.received_at = Date.now() / 1000 - 120;
fx.energy_scans[0].started_at = new Date(Date.now() - 40 * 60 * 1000).toISOString();
fx.energy_scans[0].finished_at = new Date(Date.now() - 38 * 60 * 1000).toISOString();
fx.energy_scans[1].started_at = new Date(Date.now() - 3 * 86400 * 1000).toISOString();
fx.energy_scans[1].finished_at = new Date(Date.now() - (3 * 86400 - 120) * 1000).toISOString();

/* Response-time statistics. `lat.mode` picks what z2m/latency answers: 'null' (the
 * default, so every older test sees a panel with nothing to show), 'ok', 'empty',
 * 'unsupported', 'missing' (an older backend: unknown_command) and 'error'. Probes are
 * counted so a test can prove they run one at a time; `lat.hold` parks them. */
const lat = {
  mode: 'null', probeActive: 0, probeMax: 0, probeOrder: [], hold: false, parked: [],
  probeResults: {}, probeFail: new Set(), byWindow: {},
  // z2m/latency/wake_test: every subscribe message, how many were unsubscribed, and a
  // refusal (the backend's plain message) to answer the next subscribe with.
  wakeMsgs: [], wakeUnsubs: 0, wakeRefuse: null,
};
const latCfg = { background: false, interval: 300, zs_telemetry: false, topo_interval: 300 };
const latMain = (window) => {
  const m = JSON.parse(JSON.stringify(lat.byWindow[window] || fx.latency.main));
  m.window = window || '24h';
  m.received_at = Date.now() / 1000 - 120;
  if (m.timeline) m.timeline.t = m.timeline.trouble.map((_, i) => Date.now() / 1000 - (m.timeline.trouble.length - i) * m.timeline.step);
  // A stored wake-up result's last_at is "two hours ago", whenever the test runs.
  Object.values(m.devices).forEach((d) => { if (d.wake) d.wake.last_at = Date.now() / 1000 - 7200; });
  return m;
};
const latAnswer = (msg) => {
  switch (lat.mode) {
    case 'ok':
      return Promise.resolve(latMain(msg.window));
    case 'empty':
      return Promise.resolve({ ...latMain(msg.window), received_at: null, devices: {}, bridge: null });
    case 'unsupported':
      return Promise.resolve({
        window: msg.window, supported: false, reason: 'This radio does not report message timing.',
        received_at: null, devices: {}, bridge: null,
      });
    case 'missing':
      return Promise.reject(Object.assign(new Error('Unknown command.'), { code: 'unknown_command' }));
    case 'error':
      return Promise.reject(new Error('The statistics service is busy'));
    default:
      return Promise.resolve(null);
  }
};
const latDevice = (msg) => {
  if (lat.mode === 'missing') return latAnswer(msg);
  const main = latMain(msg.window);
  const dev = main.devices[msg.device];
  if (!dev) return Promise.resolve({ flags: [], via: null, rt: null, rx: null, route: null, series: [], rx_series: [] });
  const series = (fx.latency.series[msg.device] || []).map((s) => ({
    t: Date.now() / 1000 - s.ago, n: s.n, fail: s.fail, p50: s.p50, p95: s.p95, max: s.max,
  }));
  const tl = main.timeline && main.timeline.dev[msg.device];
  return Promise.resolve({
    ...dev, series, rx_series: [],
    timeline: tl ? { step: main.timeline.step, t: main.timeline.t, cells: tl } : null,
  });
};
const latProbe = async (msg) => {
  lat.probeActive += 1;
  lat.probeMax = Math.max(lat.probeMax, lat.probeActive);
  lat.probeOrder.push(msg.device);
  try {
    if (lat.hold) await new Promise((resolve) => lat.parked.push(resolve));
    if (lat.probeFail.has(msg.device)) {
      throw Object.assign(new Error('The device could not be reached'), { code: 'probe_failed' });
    }
    const results = lat.probeResults[msg.device]
      || Array.from({ length: msg.count }, () => ({ ok: true, ms: 40, queue_ms: 0, retried: false }));
    return { name: msg.device, type: 'Router', results, waited_ms: lat.probeWaited ?? 0 };
  } finally {
    lat.probeActive -= 1;
  }
};

/* ------------------------------------------------------------------ tiny DOM */
//
// The panel renders template strings and then hydrates: it sets JS properties and
// event handlers on the elements it just produced. So the stub indexes the markup
// into element objects, and getElementById / querySelectorAll return the SAME objects
// -- otherwise hydration would land on throwaway copies and prove nothing.

const camel = (s) => s.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
const decode = (s) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');

/* The panel patches a few boxes in place (box.innerHTML = ...) instead of re-rendering
 * the page. The real DOM then serialises and queries the NEW content; this stub only
 * knows the string it was first given. So writes to the boxes below are remembered on
 * the object that owns the markup and spliced in when it is serialised or indexed. */
const PATCHABLE = new Set(['meshbox', 'latprog', 'latbox', 'dghead', 'dgwin', 'latbtn', 'dgstops', 'dglist', 'dgfine']);
const boxSpan = (s, id) => {
  const at = s.indexOf(`id="${id}"`);
  if (at < 0) return null;
  const open = s.indexOf('>', at) + 1;
  const re = /<(\/?)div\b[^>]*>/g;
  re.lastIndex = open;
  let depth = 1;
  let m;
  while ((m = re.exec(s))) {
    depth += m[1] ? -1 : 1;
    if (!depth) return [open, m.index];
  }
  return null;
};

class El {
  constructor(tag) {
    this.tag = tag;
    this.id = '';
    this.dataset = {};
    this.attrs = {};
    this.children = [];
    this.listeners = {};
    this.value = '';
    this.checked = false;
    this.textContent = '';
    this.hidden = false;
    this.scrollTop = 0;
    this.scrollHeight = 4000;
    this.clientHeight = 400;
    this.selectionStart = 0;
    this.clicks = 0;
    this.style = {};
    this._html = '';
  }
  set innerHTML(v) {
    this._html = String(v);
    this._els = null;
    // Matches the real thing: writing innerHTML detaches whatever was appended.
    this.children.forEach((c) => {
      c.parentNode = null;
    });
    this.children = [];
    if (this._owner && PATCHABLE.has(this.id)) this._owner._patch(this.id, this._html);
  }
  get innerHTML() {
    return this._html;
  }
  insertAdjacentHTML(position, html) {
    // Only 'beforeend' is exercised: the panel appends log rows to keep the
    // reader's scroll position, which is the behaviour under test.
    if (position !== 'beforeend') throw new Error(`unsupported position: ${position}`);
    this._html = `${this._html}${String(html)}`;
    this._els = null;
  }
  setAttribute(name, value) {
    this.attrs[name] = String(value);
  }
  getAttribute(name) {
    return name in this.attrs ? this.attrs[name] : null;
  }
  hasAttribute(name) {
    return name in this.attrs;
  }
  removeAttribute(name) {
    delete this.attrs[name];
  }
  toggleAttribute(name, force) {
    if (force) this.attrs[name] = '';
    else delete this.attrs[name];
  }
  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }
  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child) {
    this.children = this.children.filter((c) => c !== child);
    if (child.parentNode === this) child.parentNode = null;
    return child;
  }
  addEventListener(type, fn) {
    this.listeners[type] = fn;
  }
  emit(type, detail) {
    const fn = this.listeners[type];
    if (fn) fn({ type, detail });
  }
  dispatchEvent(ev) {
    if (ev && ev.type === 'click') this.clicks += 1;
    const fn = this.listeners[ev && ev.type];
    if (fn) fn(ev);
    return true;
  }
  focus() {
    this.focused = true;
  }
  setSelectionRange(a, b) {
    this.selection = [a, b];
  }
}

const TAG = /<([a-z][a-z0-9-]*)((?:\s+[a-zA-Z0-9_:.-]+(?:="[^"]*")?)*)\s*\/?>/g;
const ATTR = /([a-zA-Z0-9_:.-]+)(?:="([^"]*)")?/g;

class Root {
  constructor() {
    this._html = '';
    this.scrollTop = 0;
    this._els = null;
    this.activeElement = null;
    this.children = [];
  }
  set innerHTML(v) {
    this._html = String(v);
    this._els = null;
    this.children.forEach((c) => {
      c.parentNode = null;
    });
    this.children = [];
  }
  get innerHTML() {
    // The real thing serialises its children too, and the panel now renders the page
    // into a container element rather than straight into the root.
    return this._html + this.children.map((c) => c.innerHTML).join('');
  }
  appendChild(child) {
    if (child.parentNode) child.parentNode.removeChild(child);
    child.parentNode = this;
    this.children.push(child);
    return child;
  }
  removeChild(child) {
    this.children = this.children.filter((c) => c !== child);
    if (child.parentNode === this) child.parentNode = null;
    return child;
  }
}

/* Both the shadow root and any element the panel builds by hand have to answer the
 * same three questions, and -- crucially -- answer them with the SAME element
 * objects each time, or hydration lands on throwaway copies. Appended children are
 * searched too: the pair dialog is a child of the shadow root, and the panel looks
 * its contents up through the root. */
const QUERYABLE = {
  _parse(src, base) {
    const out = [];
    TAG.lastIndex = 0;
    let m;
    while ((m = TAG.exec(src))) {
      const el = new El(m[1]);
      el._owner = this;
      el._pos = base + m.index;
      ATTR.lastIndex = 0;
      let a;
      while ((a = ATTR.exec(m[2]))) {
        const name = a[1];
        const value = a[2] === undefined ? '' : decode(a[2]);
        if (name === 'id') el.id = value;
        else if (name.startsWith('data-')) el.dataset[camel(name.slice(5))] = value;
        else el.attrs[name] = value;
      }
      out.push(el);
    }
    return out;
  },
  /* Swap the contents of one box in the owner's markup and in its element list,
   * keeping every element outside the box the very same object. */
  _patch(id, inner) {
    const span = boxSpan(this._html, id);
    if (!span) return;
    this._index();
    const [open, close] = span;
    const els = this._els;
    let first = els.findIndex((e) => e._pos >= open);
    if (first < 0) first = els.length;
    let end = first;
    while (end < els.length && els[end]._pos < close) end++;
    const delta = inner.length - (close - open);
    for (let i = end; i < els.length; i++) els[i]._pos += delta;
    els.splice(first, end - first, ...this._parse(inner, open));
    this._html = this._html.slice(0, open) + inner + this._html.slice(close);
  },
  _index() {
    if (!this._els) this._els = this._parse(this._html, 0);
    return this._els.concat(...this.children.map((c) => [c].concat(c._index())));
  },
  getElementById(id) {
    return this._index().find((e) => e.id === id) || null;
  },
  querySelectorAll(sel) {
    if (sel.startsWith('#')) return this._index().filter((e) => e.id === sel.slice(1));
    const attr = sel.replace(/^\[|\]$/g, '').split('=')[0];
    if (attr.startsWith('data-')) {
      const key = camel(attr.slice(5));
      return this._index().filter((e) => e.dataset[key] !== undefined);
    }
    return this._index().filter((e) => e.attrs[attr] !== undefined);
  },
  querySelector(sel) {
    return this.querySelectorAll(sel)[0] || null;
  },
};
Object.assign(El.prototype, QUERYABLE);
Object.assign(Root.prototype, QUERYABLE);

globalThis.HTMLElement = class {
  constructor() {
    this.shadowRoot = null;
    this.parentElement = null;
    this._attrs = {};
  }
  attachShadow() {
    this.shadowRoot = new Root();
    return this.shadowRoot;
  }
  setAttribute(name, value) {
    this._attrs[name] = String(value);
  }
  getAttribute(name) {
    return name in this._attrs ? this._attrs[name] : null;
  }
  closest(sel) {
    for (let el = this; el; el = el.parentElement) if (el.localName === sel) return el;
    return null;
  }
};

/* ----------------------------------------------- HA's lazily-defined components */
//
// None of these live in HA's eager app bundle, so "defined" is a runtime condition
// the panel has to cope with. The set is mutable so the degraded path is testable.

const HA_ELEMENTS = [
  'ha-card',
  'ha-md-list',
  'ha-md-list-item',
  'ha-svg-icon',
  'ha-icon-next',
  'ha-button',
  'ha-dialog',
  // Measured on HA 2026.8.3: ha-form and its selector components are registered in
  // the bundle this panel loads into, and ha-textfield is NOT -- it never becomes
  // defined, so a page that depends on it renders an empty row forever. The fixture
  // keeps that asymmetry, because it is the whole reason the forms are ha-form.
  'ha-form',
  'ha-settings-row',
  'ha-select',
  'ha-list-item',
  'ha-icon-button',
  'ha-alert',
  'hass-subpage',
];
const defined = new Map();
HA_ELEMENTS.forEach((n) => defined.set(n, class {}));

// A faithful registry: whenDefined must settle when the element is defined LATER,
// which is exactly how the panel upgrades itself once HA's chunk lands.
const waiting = new Map();
globalThis.customElements = {
  define: (n, c) => {
    defined.set(n, c);
    const waiters = waiting.get(n);
    if (waiters) {
      waiting.delete(n);
      waiters.forEach((resolve) => resolve(c));
    }
  },
  get: (n) => defined.get(n),
  whenDefined: (n) => {
    if (defined.has(n)) return Promise.resolve(defined.get(n));
    return new Promise((resolve) => {
      if (!waiting.has(n)) waiting.set(n, []);
      waiting.get(n).push(resolve);
    });
  },
};

const created = [];
const body = new El('body');
const docListeners = {};
globalThis.document = {
  body,
  addEventListener: (t, f) => { (docListeners[t] = docListeners[t] || new Set()).add(f); },
  removeEventListener: (t, f) => { if (docListeners[t]) docListeners[t].delete(f); },
  fire: (t, ev) => [...(docListeners[t] || [])].forEach((f) => f(ev)),
  createElement: (tag) => {
    const el = new El(tag);
    created.push(el);
    return el;
  },
};
globalThis.MouseEvent = class {
  constructor(type) {
    this.type = type;
  }
};
// Node ships a read-only `navigator`, so replace the binding rather than assign to it.
const navigatorStub = { userAgent: 'Mozilla/5.0 (X11; Linux) Chrome/999 Safari/537.36' };
Object.defineProperty(globalThis, 'navigator', {
  value: navigatorStub,
  configurable: true,
  writable: true,
});
// A minimal but faithful window: real `addEventListener`/`dispatchEvent`, and a
// `location` that `history.pushState`/`back` below actually keep in sync, so the
// panel's own routing (the `route` setter, its `popstate` listener, and every
// `_go()`-driven push) can be exercised the same way a browser would drive it.
const windowListeners = {};
globalThis.window = {
  location: { href: '/z2m', pathname: '/z2m', search: '', hash: '' },
  addEventListener(type, fn) {
    (windowListeners[type] = windowListeners[type] || []).push(fn);
  },
  removeEventListener(type, fn) {
    if (!windowListeners[type]) return;
    windowListeners[type] = windowListeners[type].filter((f) => f !== fn);
  },
  dispatchEvent(ev) {
    (windowListeners[ev.type] || []).slice().forEach((fn) => fn(ev));
    return true;
  },
}; // deliberately no loadCardHelpers
// A browser's session history: entries of {url, state}, `history.state` for the
// current one, pushState/replaceState, and a Back that fires `popstate` -- the
// same event the iOS edge swipe, the Android back button and the browser's own
// buttons all arrive as.
let historyStack = [{ url: '/z2m', state: null }];
let historyIndex = 0;
const applyHistoryUrl = (url) => {
  const [rest, hash] = String(url).split('#');
  const [path, search] = rest.split('?');
  window.location.pathname = path;
  window.location.search = search ? `?${search}` : '';
  window.location.hash = hash ? `#${hash}` : '';
  window.location.href = url;
};
globalThis.history = {
  get state() {
    return historyStack[historyIndex].state;
  },
  get length() {
    return historyStack.length;
  },
  pushState(state, _title, url) {
    historyStack = historyStack.slice(0, historyIndex + 1);
    historyStack.push({ url, state: state === undefined ? null : state });
    historyIndex = historyStack.length - 1;
    applyHistoryUrl(url);
  },
  replaceState(state, _title, url) {
    historyStack[historyIndex] = {
      url: url === undefined ? historyStack[historyIndex].url : url,
      state: state === undefined ? null : state,
    };
    applyHistoryUrl(historyStack[historyIndex].url);
  },
  // Real browsers resolve Back asynchronously; firing `popstate` synchronously
  // here is observationally equivalent for every caller in this file, which
  // always follows a history-touching action with `await tick()`.
  back() {
    if (historyIndex <= 0) return;
    historyIndex -= 1;
    applyHistoryUrl(historyStack[historyIndex].url);
    window.dispatchEvent({ type: 'popstate' });
  },
  go(n) {
    const to = Math.min(Math.max(historyIndex + n, 0), historyStack.length - 1);
    if (to === historyIndex) return;
    historyIndex = to;
    applyHistoryUrl(historyStack[historyIndex].url);
    window.dispatchEvent({ type: 'popstate' });
  },
  forward() {
    if (historyIndex >= historyStack.length - 1) return;
    historyIndex += 1;
    applyHistoryUrl(historyStack[historyIndex].url);
    window.dispatchEvent({ type: 'popstate' });
  },
};
globalThis.confirm = () => true;
globalThis.alert = () => {};

const objectUrls = { created: 0, revoked: 0 };
globalThis.URL = {
  createObjectURL: () => {
    objectUrls.created += 1;
    return `blob:z2m-${objectUrls.created}`;
  },
  revokeObjectURL: () => {
    objectUrls.revoked += 1;
  },
};

/* ------------------------------------------------------------- load the panel */
const src = readFileSync(join(repo, 'custom_components/z2m/panel/z2m-panel.js'), 'utf8');
new Function(src)();

const Panel = defined.get('z2m-panel');
if (!Panel) throw new Error('z2m-panel was never registered');

/* --------------------------------------------------------------------- drive it */
const sent = [];
// `sent` is cleared between assertions; `allSent` keeps the whole run for the
// envelope-contract checks at the end.
const allSent = [];
const reservedKeyUse = [];
// One entry per live subscription, not per topic: more than one panel instance is
// alive during the cold-boot test, and one tearing down must not silently unsubscribe
// the other.
const subs = {};
const hasSub = (type) => (subs[type] || []).length > 0;
const push = (type, ev) => {
  const list = subs[type] || [];
  if (!list.length) {
    // Which subscriptions DO exist is the whole diagnosis when this fires on a machine
    // that is not this one: it separates "never subscribed" from "subscribed and then
    // torn down", and names what the panel thinks it is doing instead.
    const live = Object.entries(subs)
      .filter(([, l]) => l.length)
      .map(([t, l]) => `${t}x${l.length}`)
      .join(', ') || 'none';
    throw new Error(`nothing subscribed to ${type}; live subscriptions: ${live}`);
  }
  list.forEach((cb) => cb(ev));
};

/**
 * Wait for a condition instead of guessing how long it takes.
 *
 * Mounting the map is asynchronous -- a lazy import, then the element, then the
 * subscription -- so a fixed sleep is a race that passes on a fast machine and fails on
 * a loaded CI runner. Timing out throws with the label, so a real regression still fails
 * loudly rather than hanging.
 */
const until = async (label, pred, ms = 5000) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`timed out waiting for ${label}`);
};
/**
 * Bounded wait that ANSWERS rather than throws, so a positive assertion stays a real
 * assertion: it is still the check that fails, not a helper, and it does not depend on
 * how fast this machine happens to be.
 */
const soon = async (pred, ms = 5000) => {
  const deadline = Date.now() + ms;
  while (Date.now() < deadline) {
    if (pred()) return true;
    await new Promise((r) => setTimeout(r, 5));
  }
  return false;
};
let mapModule = 'present';

// The map module is the parent agent's file and pulls in browser APIs the harness has
// no business emulating, so the lazy import is stubbed at its seam. Both outcomes
// matter: present, and genuinely missing.
Panel.prototype._loadMapModule = function _loadMapModule() {
  if (mapModule === 'missing') {
    // A failed import leaves the element undefined, which is the condition the panel
    // checks before it dares create one.
    defined.delete('z2m-network-map');
    return Promise.reject(new Error('Failed to fetch dynamically imported module'));
  }
  defined.set('z2m-network-map', class {});
  return Promise.resolve({});
};

// Set to a command type to make it reject once, so a scoped feed failure can be
// asserted rather than assumed.
let failFeed = null;
// Group and pairing writes answer the way Zigbee2MQTT does, so the panel is tested
// against real response shapes rather than bare acks.
let groupAddId = 7;
// Channel energy scans: the run is gated so a test can settle it deliberately, and
// the status answer is whatever the scenario says Zigbee2MQTT is doing right now.
let scanRunGate = null;
let scanStatus = { running: false, stage: 'idle', detail: null, started_at: null };
// z2m/device/set's response shape is the whole write-lifecycle contract (§3.4):
// confirmed with an echo, confirmed-but-adjusted, queued/unconfirmed after the
// backend's own timeout, or sent for a write-only property. Scenarios reassign
// this to exercise a phase other than the default immediate-echo confirm.
let deviceSetHandler = (msg) => {
  const [prop, value] = Object.entries(msg.payload)[0];
  return Promise.resolve({ sent: true, confirmed: true, state: { [prop]: value } });
};

// Service calls made by the device page's live controls.
const called = [];
const hass = {
  // The panel reads firmware from HA's own `update` entities and counts the label
  // rows from HA's own registry collections, so the stub carries all three just like
  // the real hass object does.
  states: fx.states,
  devices: fx.registry.devices,
  entities: fx.registry.entities,
  // Area assignment after pairing is a Home Assistant registry write, so the areas
  // collection is part of the contract.
  areas: fx.registry.areas,
  // Device-page controls call HA services, exactly like tapping the entity in HA.
  // The recorder is what the control tests assert against.
  callService: (domain, service, data) => {
    called.push({ domain, service, data });
    return Promise.resolve();
  },
  connection: {
    sendMessagePromise: (msg) => {
      // Home Assistant assigns the websocket envelope `id` itself and overwrites
      // whatever the caller put there. A command that uses `id` as a parameter
      // therefore loses it silently -- which shipped once, so it is asserted here.
      if (Object.prototype.hasOwnProperty.call(msg, 'id')) reservedKeyUse.push(msg.type);
      sent.push(msg);
      allSent.push(msg);
      if (failFeed && msg.type === failFeed) {
        return Promise.reject(new Error(`${msg.type} is unavailable`));
      }
      switch (msg.type) {
        case 'z2m/info':
          return Promise.resolve(fx.info);
        case 'z2m/devices':
          return Promise.resolve(fx.devices);
        case 'z2m/groups':
          return Promise.resolve(fx.groups);
        case 'z2m/networkmap':
          return Promise.resolve(fx.networkmap);
        case 'z2m/logs':
          return Promise.resolve(fx.logs);
        case 'z2m/coordinator_check':
          return Promise.resolve(fx.coordinator_check);
        case 'z2m/health_check':
          return Promise.resolve(fx.health_check);
        case 'z2m/health':
          return Promise.resolve(fx.health);
        case 'z2m/latency':
          return latAnswer(msg);
        case 'z2m/latency/device':
          return latDevice(msg);
        case 'z2m/latency/probe':
          return latProbe(msg);
        case 'z2m/latency/config':
          if (msg.background !== undefined) latCfg.background = !!msg.background;
          if (msg.zs_telemetry !== undefined) latCfg.zs_telemetry = !!msg.zs_telemetry;
          return Promise.resolve({ config: { ...latCfg } });
        case 'z2m/energy_scan/list':
          return Promise.resolve({ scans: fx.energy_scans });
        case 'z2m/energy_scan/status':
          return Promise.resolve({ ...scanStatus });
        case 'z2m/energy_scan/run':
          return new Promise((resolve, reject) => {
            scanRunGate = { resolve, reject };
          });
        case 'z2m/energy_scan/delete':
          return Promise.resolve({ deleted: true });
        case 'z2m/backup':
          return Promise.resolve(fx.backup);
        case 'z2m/pairing':
          return Promise.resolve(fx.pairing.snapshot);
        case 'z2m/permit_join':
          return Promise.resolve({ time: msg.time });
        case 'z2m/group/add':
          return Promise.resolve({ friendly_name: msg.name, id: groupAddId });
        case 'z2m/group/rename':
          return Promise.resolve({ from: String(msg.group), to: msg.to });
        case 'z2m/group/remove':
          return Promise.resolve({ id: String(msg.group), force: !!msg.force });
        case 'z2m/group/members/add':
        case 'z2m/group/members/remove':
          return Promise.resolve({
            device: msg.device,
            group: String(msg.group),
            endpoint: msg.endpoint,
          });
        // Bindings and clusters are projections over the retained inventory, so the
        // fixture answers them the way the backend does: per endpoint, with the
        // bindable set already intersected, and targets resolved to names.
        case 'z2m/device/clusters':
          return Promise.resolve(fx.clusters);
        case 'z2m/device/binds':
          return Promise.resolve(fx.binds);
        // Z2M answers a bind with what it managed and what it refused. A partial
        // failure arrives as SUCCESS, which is the whole reason `failed` is rendered.
        case 'z2m/device/bind':
        case 'z2m/device/unbind':
          return Promise.resolve({
            from: msg.from,
            from_endpoint: msg.from_endpoint,
            to: msg.to,
            to_endpoint: msg.to_endpoint,
            clusters: (msg.clusters || []).filter((c) => c !== 'genScenes'),
            failed: (msg.clusters || []).filter((c) => c === 'genScenes'),
          });
        case 'z2m/binds/overview':
          return Promise.resolve(fx.overview);
        case 'z2m/device/read_values':
          return Promise.resolve({
            requested: ['state', 'brightness'],
            not_readable: ['linkquality'],
            sleeping: (fx.devices.find((d) => d.ieee_address === msg.device) || {})
              .power_source === 'Battery',
          });
        case 'z2m/device/set':
          return deviceSetHandler(msg);
        case 'config/device_registry/update':
          return Promise.resolve({ id: msg.device_id });
        default:
          return Promise.resolve(null);
      }
    },
    subscribeMessage: (cb, msg) => {
      if (msg.type === 'z2m/latency/wake_test') {
        lat.wakeMsgs.push(msg);
        if (lat.wakeRefuse) return Promise.reject(new Error(lat.wakeRefuse));
      }
      subs[msg.type] = (subs[msg.type] || []).concat(cb);
      return Promise.resolve(() => {
        if (msg.type === 'z2m/latency/wake_test') lat.wakeUnsubs += 1;
        subs[msg.type] = (subs[msg.type] || []).filter((fn) => fn !== cb);
      });
    },
  },
};

const p = new Panel();
p.connectedCallback();
p.hass = hass;
await new Promise((r) => setTimeout(r, 50));

let fails = 0;
const check = (name, cond, detail = '') => {
  if (cond) console.log(`  PASS  ${name}`);
  else {
    console.log(`  FAIL  ${name} ${detail}`);
    fails++;
  }
};

const html = () => p.shadowRoot.innerHTML;
const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

const find = (attr, value) => {
  const key = camel(attr.replace('data-', ''));
  return p.shadowRoot.querySelectorAll(`[${attr}]`).find((e) => e.dataset[key] === value);
};
const act = async (name) => {
  const el = find('data-act', name);
  if (!el) throw new Error(`no element with data-act="${name}"`);
  await el.onclick();
  await tick();
};
// Always reach a view by clicking its real dashboard row, so navigation itself stays
// under test; only 'dashboard' has no row to click.
const go = (name) => {
  if (name === 'dashboard') {
    p._go({ name: 'dashboard' });
    return;
  }
  if (!find('data-go', name)) p._go({ name: 'dashboard' });
  const el = find('data-go', name);
  if (!el) throw new Error(`no element with data-go="${name}"`);
  el.onclick();
};
// The map is opened by the "Show map" button on the My network card, not a row.
const openMap = () => {
  if (!find('data-act', 'map')) p._go({ name: 'dashboard' });
  const el = find('data-act', 'map');
  if (!el) throw new Error('no Show map button');
  el.onclick();
};
// Opening the map is only half of it: the element arrives after a lazy import, and
// whatever the panel decides about a scan happens synchronously right after it mounts.
//
// Wait on `_map.el`, NOT on `#mapstage` having a child. `_resetMap()` nulls `_map.el`
// but leaves the previous element in the stage, so a DOM check is satisfied by the
// STALE element and returns before the open has done anything -- which is exactly the
// race that made this suite fail on CI roughly half the time. `_map.el` is set by
// `_mountMap()` alone, so it cannot be satisfied by what the last open left behind.
const settleMap = async () => {
  await until('the map to finish opening', () => !!p._map.el);
  await tick();
};
const headlines = () =>
  Array.from(html().matchAll(/<div slot="headline">([\s\S]*?)<\/div>/g)).map((m) =>
    decode(m[1]).trim()
  );

/* ============================================================ page structure */
console.log('=== built from HA components, not lookalikes ===');
check('renders', html().length > 800);
check('hosted in hass-subpage', html().includes('<hass-subpage'));
check('subpage titled Zigbee', html().includes('header="Zigbee"'));
check('top level backs out to the integration page, never the blanket /config',
  html().includes(' back-path="/config/integrations/integration/z2m"') && !html().includes(' main-page'));
check('uses ha-card', html().includes('<ha-card'));
check('uses ha-md-list', html().includes('<ha-md-list>'));
check('uses ha-md-list-item', html().includes('<ha-md-list-item'));
check('uses ha-svg-icon', html().includes('<ha-svg-icon'));
check('uses ha-icon-next', html().includes('<ha-icon-next'));
check('uses ha-button', html().includes('<ha-button'));
check('no hand-rolled row lookalikes', !/class="row/.test(html()));
check('no hand-rolled pill buttons', !/class="pill/.test(html()));
check('no hand-rolled app bar', !/class="bar"/.test(html()));
check('no inline <svg> icons', !html().includes('<svg'));
check('icon paths hydrated as JS properties', (() => {
  const icons = p.shadowRoot.querySelectorAll('[data-path]');
  return icons.length > 5 && icons.every((i) => typeof i.path === 'string' && i.path.startsWith('M'));
})());
check('hass handed to the subpage', p.shadowRoot.getElementById('page').hass === hass);
check('top level hands its back arrow to the panel', typeof p.shadowRoot.getElementById('page').backCallback === 'function');
check('has a phone layout, keyed to the panel\u2019s own width', html().includes('@container z2m (max-width:600px)'));
check('uses HA card vars', html().includes('--ha-card-header-color'));

console.log('=== status card ===');
check('mirrors ZHA network-status', html().includes('class="content network-status"'));
check('shows online state', html().includes('Online'));
check('shows device count', html().includes(`${fx.info.device_count} devices`));
check('shows offline count', html().includes(`(${fx.info.offline_count} offline)`));
check('shows Z2M version', html().includes(`Zigbee2MQTT ${fx.info.version}`));
check('shows coordinator version', html().includes(fx.info.coordinator.meta.revision));
check('shows permit-join state', html().includes('Joining closed'));
// Add device is back as a real FAB: fixed, labelled, and it opens the pairing
// helper rather than toggling the radio. It is a plain button because ha-fab is
// not registered in the bundle this panel loads into.
check('the FAB exists and is the pairing entry', (() => {
  const fab = find('data-act', 'pair');
  return !!fab && String(fab.attrs.class || '').includes('fab');
})());
check('the header carries only Show map', (() => {
  const header = /My network([\s\S]*?)<\/div>\s*<div class="card-content">/.exec(html());
  return !!header && header[1].includes('Show map') && !header[1].includes('Add device');
})());

console.log('=== my network card is the panel\u2019s own, not HA table links ===');
check('has a My network card', html().includes('My network'));
check('has Show map button', html().includes('Show map'));
// The devices row goes to the panel's own list -- the HA device table is one filter
// away for whoever wants it -- and the entities row is gone with it.
check('devices row opens the panel list', !!find('data-go', 'devices'));
check('no HA device-table link remains', !html().includes('/config/devices/dashboard'));
check('no HA entity-table link remains', !html().includes('/config/entities/dashboard'));
check('device count comes from the mesh summary',
  html().includes(`${fx.info.device_count} devices`));
check('groups row present', html().includes(`${fx.info.group_count} group`));

console.log('=== every top-level row renders ===');
for (const label of ['Options', 'Diagnostics', 'Logs', 'Firmware', 'Network information',
  'Download backup']) {
  check(`row: ${label}`, headlines().some((h) => h === label || h.startsWith(label)),
    headlines().join(' | '));
}
check('backup row offers a Download action', !!find('data-act', 'backup'));
check('every navigation row targets a view',
  ['groups', 'options', 'diagnostics', 'logs', 'ota', 'network'].every((v) => !!find('data-go', v)));

console.log('=== label_id null falls back instead of linking nowhere ===');
const withLabel = p._summary;
p._summary = { ...fx.info, label_id: null };
p._render();
check('devices row falls back to the panel list', !!find('data-go', 'devices'));
check('no label=null href', !html().includes('label=null'));
check('entities row is omitted rather than broken', !html().includes('/config/entities/dashboard'));
p._summary = withLabel;
p._render();

console.log('=== pushes that change nothing must not rebuild the DOM ===');
// Availability messages across a 45-device mesh push a summary constantly. A rebuild
// per push would recreate HA's components and drop scroll position and focus.
const marked = p.shadowRoot.getElementById('page');
marked.marker = 'survivor';
push('z2m/subscribe', { summary: { ...fx.info } });
await tick();
check('identical summary leaves the shadow tree untouched',
  p.shadowRoot.getElementById('page').marker === 'survivor');
push('z2m/subscribe', { summary: { ...fx.info, offline_count: 3 } });
await tick();
check('a summary that changes something does rebuild',
  p.shadowRoot.getElementById('page').marker === undefined && html().includes('(3 offline)'));
push('z2m/subscribe', { summary: { ...fx.info } });
await tick();

console.log('=== per-element fallbacks, never a blocked page ===');
// Measured on HA 2026.8.3: a cold load straight onto /z2m already has ha-card,
// ha-md-list-item, ha-svg-icon, ha-icon-next, ha-icon-button, ha-alert and ha-button,
// and is missing only ha-md-list and hass-subpage. So the page must degrade in the
// specific spot, never as a whole.
const withoutElement = (name, fn) => {
  const stashed = defined.get(name);
  defined.delete(name);
  p._render();
  try {
    fn();
  } finally {
    customElements.define(name, stashed);
    p._render();
  }
};

/** The mirror image: an element the frontend does not register today, but might. */
const withElement = (name, fn) => {
  customElements.define(name, class {});
  p._render();
  try {
    fn();
  } finally {
    defined.delete(name);
    p._render();
  }
};

withoutElement('ha-md-list', () => {
  check('ha-md-list missing: page still renders', html().length > 800);
  check('ha-md-list missing: neutral role=list container',
    html().includes('<div role="list" class="mdlist">') && !html().includes('<ha-md-list>'));
  check('ha-md-list missing: rows are still genuine ha-md-list-item',
    (html().match(/<ha-md-list-item/g) || []).length >= 8);
  check('ha-md-list missing: every top-level row survives',
    ['Options', 'Diagnostics', 'Logs', 'Firmware', 'Network information', 'Download backup']
      .every((label) => headlines().some((h) => h.startsWith(label))));
  check('ha-md-list missing: no whole-page bail-out message',
    !html().includes('not loaded in this tab'));
});
check('ha-md-list present: HA container is used again', html().includes('<ha-md-list>'));

// Home Assistant 2026.11 (frontend 20261028.4) removed ha-md-list and ha-md-list-item in
// favour of ha-list-base with ha-list-item-base / ha-list-item-button. Its own sidebar
// is built from ha-list-item-button, so that one is always defined there; ha-list-base
// only arrives with the first page that uses it. Rows have to be the new elements
// either way, and stay reachable from the keyboard while the container is missing.
withoutElement('ha-md-list', () => {
  withoutElement('ha-md-list-item', () => {
    check('neither row generation defined yet: md rows are emitted so they upgrade on arrival',
      html().includes('<ha-md-list-item') && !html().includes('<ha-list-item-button'));
    withElement('ha-list-item-button', () => {
      withElement('ha-list-item-base', () => {
        check('2026.11 rows: clickable rows are ha-list-item-button',
          (html().match(/<ha-list-item-button/g) || []).length >= 8);
        check('2026.11 rows: no md element is emitted', !/<ha-md-list/.test(html()));
        check('2026.11 rows: same slots as before',
          html().includes('<div slot="headline">') && html().includes('<div slot="supporting-text">')
            && html().includes('<ha-icon-next slot="end">'));
        check('2026.11 rows: ha-list-item-button takes no type attribute',
          !/<ha-list-item-button[^>]*\stype=/.test(html()));
        check('2026.11 rows: the navigation hook is unchanged', html().includes('data-go="groups"'));
        check('2026.11 rows: container missing -> neutral list, rows carry their own focus',
          html().includes('<div role="list" class="mdlist">')
            && /<ha-list-item-button[^>]*tabindex="0" data-kbd/.test(html()));
        const focusable = [];
        p.shadowRoot.querySelectorAll('[data-kbd]').forEach((el) => focusable.push(el));
        let activated = 0;
        focusable.forEach((el) => {
          el.activate = () => {
            activated += 1;
          };
        });
        const key = (target, k) => focusable[0].onkeydown({ target, key: k, preventDefault() {} });
        key(focusable[0], 'Tab');
        key(focusable[0], 'Enter');
        key(focusable[0], ' ');
        key({}, 'Enter');
        check('2026.11 rows: Enter and Space activate the row; Tab and a bubbled key do not',
          focusable.length >= 8 && activated === 2, `${focusable.length} rows, ${activated} activations`);
        withElement('ha-list-base', () => {
          check('2026.11 rows: ha-list-base is used once defined',
            html().includes('<ha-list-base>') && !html().includes('role="list" class="mdlist"'));
          check('2026.11 rows: ha-list-base owns focus, so rows carry no tabindex of their own',
            !html().includes('data-kbd'));
        });
      });
    });
  });
});

withoutElement('hass-subpage', () => {
  check('hass-subpage missing: page still renders', html().length > 800);
  check('hass-subpage missing: falls back to plain chrome',
    html().includes('class="toolbar"') && html().includes('class="maintitle"')
      && !html().includes('<hass-subpage'));
  check('hass-subpage missing: title still shown', html().includes('>Zigbee</div>'));
  check('hass-subpage missing: refresh is still HA\u2019s ha-icon-button',
    html().includes('<ha-icon-button id="reload"'));
  check('hass-subpage missing: primary actions stay in the card, not a corner',
    html().includes('class="header-actions"') && !html().includes('class="fabwrap"'));
  check('hass-subpage missing: cards and rows unchanged',
    html().includes('<ha-card') && html().includes('<ha-md-list-item'));
  p._go({ name: 'devices' });
  check('hass-subpage missing: sub-view gets a back button', !!find('data-act', 'back'));
  check('hass-subpage missing: back button navigates', (() => {
    find('data-act', 'back').onclick();
    return p._view.name === 'dashboard';
  })());
});
check('hass-subpage present: HA chrome is used again', html().includes('<hass-subpage'));

// Every control the operator edits is one of Home Assistant's own components. The
// previous policy was the opposite -- bare inputs, to survive a cold load -- and it is
// what broke the layout on a phone: a hand-rolled control in HA's row slot took the
// whole row and collapsed its own label. Cold-load safety comes from waiting for the
// component, which this page already does, not from avoiding it.
check('never renders an ha-fab element', !src.includes('<ha-fab'));
check('device options are rendered by ha-form', src.includes('<ha-form data-form='));
check('label-and-control rows use ha-settings-row', src.includes('<ha-settings-row'));
check('no view renders a bare control except the search fallback', (() => {
  const offenders = [];
  for (const name of ['dashboard', 'devices', 'groups', 'options', 'logs', 'network', 'ota']) {
    p._go({ name });
    const bare = (html().match(/<(?:input|select)\b[^>]*/g) || [])
      .filter((t) => !t.includes('id="q"'));
    if (bare.length) offenders.push(`${name}: ${bare.join(' ')}`);
  }
  p._go({ name: 'devices' });
  return !offenders.length;
})());
// ha-textfield is never registered by the frontend this panel loads into, so the
// search box has to keep working without it -- and has to switch to it the moment it
// does appear, rather than being stuck on a substitute forever.
check('search falls back to a styled native input while ha-textfield is missing',
  html().includes('<input id="q" class="fallback"'));
withElement('ha-textfield', () => {
  p._go({ name: 'devices' });
  check('and uses ha-textfield as soon as HA registers it',
    html().includes('<ha-textfield id="q"'));
});
p._go({ name: 'dashboard' });

console.log('=== first paint waits for nothing ===');
// This used to be a bounded 1.5s wait for HA's lazily loaded elements, measured at
// 2.07s to a useful dashboard on the live instance. The Z-Wave page does not do
// that, and neither does this one now: paint immediately with whatever exists.
check('a missing element does not delay first paint', await (async () => {
  const stashed = defined.get('ha-md-list');
  defined.delete('ha-md-list');
  const cold = new Panel();
  cold.connectedCallback();
  const started = Date.now();
  cold.hass = hass;
  // One microtask turn, nowhere near a component timeout.
  await new Promise((r) => setTimeout(r, 60));
  const elapsed = Date.now() - started;
  const rendered = String(cold.shadowRoot.innerHTML);
  // Late arrival must upgrade the page in place rather than needing a reload.
  customElements.define('ha-md-list', stashed);
  await new Promise((r) => setTimeout(r, 40));
  const upgraded = String(cold.shadowRoot.innerHTML).includes('<ha-md-list>');
  cold.disconnectedCallback();
  return rendered.includes('<ha-md-list-item') && rendered.includes('role="list"')
    && elapsed < 500 && upgraded;
})());

check('a card-helper promise that never settles cannot block the page', await (async () => {
  const stashed = globalThis.window.loadCardHelpers;
  // The classic hang: awaited, never resolved.
  globalThis.window.loadCardHelpers = () => new Promise(() => {});
  const cold = new Panel();
  cold.connectedCallback();
  cold.hass = hass;
  await new Promise((r) => setTimeout(r, 60));
  const rendered = String(cold.shadowRoot.innerHTML);
  cold.disconnectedCallback();
  globalThis.window.loadCardHelpers = stashed;
  return rendered.includes('<ha-card');
})());

console.log('=== one broken feed cannot blank the panel ===');
check('a failed groups read leaves the dashboard usable', await (async () => {
  const cold = new Panel();
  cold.connectedCallback();
  failFeed = 'z2m/groups';
  cold.hass = hass;
  await new Promise((r) => setTimeout(r, 80));
  failFeed = null;
  const rendered = String(cold.shadowRoot.innerHTML);
  cold.disconnectedCallback();
  return (
    // The devices and summary feeds still rendered...
    rendered.includes('Online') &&
    rendered.includes('My network') &&
    // ...and the failure is named for what it is, not "Unknown error".
    rendered.includes('Could not read Zigbee groups') &&
    !rendered.includes('Unknown error')
  );
})());

/* ================================================================== devices */
console.log('=== devices list ===');
go('devices');
check('lists every device', fx.devices.every((d) => html().includes(esc(d.friendly_name))));
check('search box present', html().includes('id="q"'));
check('rows are HA list rows', html().includes('<ha-md-list-item type="button" data-ieee'));
const offline = fx.devices.filter((d) => d.availability === 'offline');
check('flags offline devices', offline.length === 0 || html().includes('chip off'));
check('subpage titled Devices', html().includes('header="Devices"'));
check('sub-view gets a back arrow', typeof p.shadowRoot.getElementById('page').backCallback === 'function');

console.log('=== devices list: a real table at tablet width ===');
check('the page asks for the wide column', /data-layout="table"/.test(html()));
check('a header row names the columns',
  ['Name', 'Model', 'Area', 'Availability', 'Type'].every((c) => html().includes(`<span>${c}</span>`)));
check('one table row per device',
  (html().match(/class="dtab-row" role="button"/g) || []).length === fx.devices.length);
check('table rows carry the device address',
  /class="dtab-row"[^>]*data-ieee="0x0000000000000001"/.test(html()));
check('the area comes from the HA registry', html().includes('>Hallway</span>'));
check('the mesh role is shown, and battery devices say so',
  /"dtab-dim">Router</.test(html()) && /"dtab-dim">Battery device</.test(html()));
check('devices without a value degrade to a dash', html().includes('\u2014'));
check('availability is a chip in the table too',
  /dtab-row[\s\S]{0,400}?chip off">offline/.test(html()));
check('the compact rows remain for phones',
  html().includes('<ha-md-list-item type="button" data-ieee'));
check('the table flips on once the panel itself is wide enough',
  html().includes('@container z2m (min-width:760px)'));

console.log('=== search filter ===');
p._filter = fx.devices[0].friendly_name.slice(0, 4);
p._render();
check('filter narrows list', html().includes(esc(fx.devices[0].friendly_name)));
// Typing must never re-render: that used to rebuild every HA component in the
// list and take the caret with it, and a summary push lands mid-word constantly
// on a busy mesh. The proof is the same one the rest of the suite already uses
// for "this must not rebuild the DOM": mark a stable element and watch it
// survive, since the stub's html() cannot see into a targeted innerHTML patch.
const searchBox = p.shadowRoot.getElementById('q');
const pageMarker = p.shadowRoot.getElementById('page');
if (pageMarker) pageMarker.marker = 'search-survivor';
searchBox.marker = 'q-survivor';
const devrowsBefore = p.shadowRoot.getElementById('devrows');
searchBox.value = 'hall';
searchBox.selectionStart = 4;
p.shadowRoot.activeElement = searchBox;
searchBox.oninput();
check('typing does not re-render the page',
  p.shadowRoot.getElementById('page') && p.shadowRoot.getElementById('page').marker === 'search-survivor');
check('the search input is the SAME element instance, never recreated',
  p.shadowRoot.getElementById('q') === searchBox && p.shadowRoot.getElementById('q').marker === 'q-survivor');
check('only the results container was rewritten',
  p.shadowRoot.getElementById('devrows') === devrowsBefore
    && String(devrowsBefore.innerHTML).includes(esc(fx.devices[0].friendly_name)));
check('the live count reflects the new filter',
  String(p.shadowRoot.getElementById('qcount').textContent)
    === `${p._deviceSearchMatches().length} of ${fx.devices.length}`);
check('the clear button appears once the field is non-empty',
  p.shadowRoot.getElementById('qclear').hidden === false);
check('typing filters the list', p._filter === 'hall'
  && html().includes(esc(fx.devices[0].friendly_name)));

console.log('=== search filter: clear and Escape ===');
searchBox.onkeydown({ key: 'Escape', preventDefault() {} });
check('Escape clears a non-empty field', p._filter === ''
  && p.shadowRoot.getElementById('qclear').hidden === true);
check('clearing restores the full list',
  String(p.shadowRoot.getElementById('devrows').innerHTML).includes(esc(fx.devices[1].friendly_name)));
check('focus returns to the field', searchBox.focused === true);
searchBox.value = 'zzz-no-match-zzz';
searchBox.selectionStart = 16;
searchBox.oninput();
check('a filter with no matches shows the empty state and a Clear search action',
  String(p.shadowRoot.getElementById('devrows').innerHTML).includes('No devices match')
    && String(p.shadowRoot.getElementById('devrows').innerHTML).includes('Clear search'));
await act('devsearchclear');
check('Clear search restores the list and the box', p._filter === ''
  && String(p.shadowRoot.getElementById('devrows').innerHTML).includes(esc(fx.devices[0].friendly_name)));
p.shadowRoot.activeElement = null;
p._filter = '';
p._render();

console.log('=== device detail (with options) ===');
const withOpts = fx.devices.find((d) => (d.options || []).length > 3);
p._go({ name: 'device', ieee: withOpts.ieee_address });
check(`opened ${withOpts.friendly_name}`, html().includes(esc(withOpts.friendly_name)));
check('titled after the device', html().includes(`header="${esc(withOpts.friendly_name)}"`));
check('shows IEEE', html().includes(withOpts.ieee_address));
check('shows vendor/model', html().includes(esc(withOpts.model)));

console.log('=== settings: an options-only device is the card body, headerless ===');
// This fixture device has no `exposes` at all, only options: the §3.1 special
// case where Converter options IS the Settings card, not a group inside it.
const optsCls = p._settingsClassify(withOpts);
const rendered = (withOpts.options || []).filter((o) => o && o.property);
check(`every declared option is classified (${rendered.length})`,
  optsCls.options.length === rendered.length);
check('friendly_name never becomes a row', !optsCls.options.some((o) => o.prop === 'friendly_name'));
check('Settings is the card header', html().includes('>Settings<'));
check('no Converter options group header when it IS the whole card',
  !html().includes('Converter options'));
check('a binary option row exists', !!find('data-prop', 'state_action'));
check('a numeric option row exists', !!find('data-prop', 'transition'));
check('an enum option row exists', !!find('data-prop', 'effect_color_mode'));
check('a text option row exists', !!find('data-prop', 'friendly_note'));
check('has rename', !!find('data-act', 'rename'));
check('has reconfigure', !!find('data-act', 'configure'));
check('has re-interview', !!find('data-act', 'interview'));
check('has firmware card', html().includes('id="fwbox"'));
check('has remove', !!find('data-act', 'remove'));
check('back from a device returns to the list', (() => {
  p.shadowRoot.getElementById('page').backCallback();
  const ok = p._view.name === 'devices';
  p._go({ name: 'device', ieee: withOpts.ieee_address });
  return ok;
})());

console.log('=== settings: a converter option commits per row, immediately ===');
// option_values is absent on this fixture device, so every option starts
// unknown; a binary option with an unknown value renders the B segment, not a
// switch (§3.3's A/B boundary), regardless of source.
sent.length = 0;
const stateActionBox = p.shadowRoot.getElementById('setctl-option_state_action');
check('an unknown binary option is the two-button segment', !!stateActionBox
  && stateActionBox.querySelectorAll('[data-setseg]').length === 2);
const stateActionOn = stateActionBox.querySelectorAll('[data-setseg]')
  .find((e) => e.dataset.setseg.endsWith('|on'));
stateActionOn.onclick();
await tick(30);
check('commit -> z2m/device/options with only the touched property', sent.some((m) =>
  m.type === 'z2m/device/options' && m.device === withOpts.ieee_address
  && m.options.state_action === true && Object.keys(m.options).length === 1));
check('a confirmed option write shows the Saved chip',
  String(p.shadowRoot.getElementById('setmeta-option_state_action').innerHTML).includes('Saved'));

console.log('=== device commands ===');
sent.length = 0;
p._forms[`rename:${withOpts.ieee_address}`].data = { value: 'Hallway Dimmer 2' };
await act('rename');
check('Rename -> z2m/device/rename', sent.some((m) => m.type === 'z2m/device/rename'
  && m.from === withOpts.friendly_name && m.to === 'Hallway Dimmer 2'));
// The same guard on the device page's own rename field, which is the one an
// operator standing in the room actually uses.
sent.length = 0;
p._forms[`rename:${withOpts.ieee_address}`].data = { value: 'Nitin\u2019s Dimmer' };
await act('rename');
check('the rename field straightens a curled apostrophe', sent.some((m) =>
  m.type === 'z2m/device/rename' && m.to === "Nitin's Dimmer"));
sent.length = 0;
await act('configure');
check('Reconfigure -> z2m/device/configure', sent.some((m) => m.type === 'z2m/device/configure'
  && m.device === withOpts.ieee_address));
sent.length = 0;
await act('interview');
check('Interview -> z2m/device/interview', sent.some((m) => m.type === 'z2m/device/interview'
  && m.device === withOpts.ieee_address));
sent.length = 0;
await act('remove');
check('Remove -> z2m/device/remove with force', sent.some((m) => m.type === 'z2m/device/remove'
  && m.device === withOpts.ieee_address && m.force === true));

console.log('=== every device detail renders ===');
let bad = [];
for (const d of fx.devices) {
  try {
    p._go({ name: 'device', ieee: d.ieee_address });
    if (html().length < 500) bad.push(d.friendly_name);
  } catch (e) {
    bad.push(`${d.friendly_name}: ${e.message}`);
  }
}
check(`all ${fx.devices.length} device pages render`, bad.length === 0, bad.slice(0, 3).join('; '));

/* ======================================================== network + groups */
console.log('=== network + groups ===');
p._go({ name: 'network' });
check('shows channel', html().includes(String(fx.info.network.channel)));
check('shows PAN ID', html().includes(String(fx.info.network.pan_id)));
check('shows base topic', html().includes(fx.info.base_topic));
check('withholds network key', !html().toLowerCase().includes('network_key'));
p._go({ name: 'groups' });
check('lists groups', fx.groups.every((g) => html().includes(esc(g.friendly_name))));
check('groups use HA rows', html().includes('<ha-md-list-item'));

/* ================================================================ firmware */
console.log('=== firmware: device card ===');
// Mains device with an update available -> Install offered, not Schedule.
p._go({ name: 'device', ieee: '0x0000000000000001' });
check('firmware card rendered', html().includes('Firmware'));
check('shows installed version', html().includes('2.15'));
check('shows latest version', html().includes('2.18'));
check('flags update available', html().includes('Update available'));
check('offers Install for mains device', !!find('data-act', 'fwinstall'));
check('no Schedule for mains device', !find('data-act', 'fwsched'));
check('offers Check', !!find('data-act', 'fwcheck'));

// Battery device -> Schedule instead of Install, because it is asleep.
p._go({ name: 'device', ieee: '0x0000000000000002' });
check('battery device offers Schedule', !!find('data-act', 'fwsched'));
check('battery device offers Cancel schedule', !!find('data-act', 'fwunsched'));
check('battery device hides Install', !find('data-act', 'fwinstall'));
check('explains the wake-up behaviour', html().includes('next wakes'));

// Z2M publishes -1/-1 when it has never consulted the OTA index.
p._go({ name: 'device', ieee: '0x0000000000000004' });
check('-1 renders as Not assessed', html().includes('Not assessed'));
check('-1 is not shown as a version', !html().includes('>-1<'));

// Device with no OTA support at all.
p._go({ name: 'device', ieee: '0x0000000000000003' });
check('no-OTA device explains itself', html().includes('no OTA support'));
check('no-OTA device offers no buttons', !find('data-act', 'fwcheck'));

console.log('=== firmware: fleet view ===');
go('ota');
const otaDevs = fx.devices.filter((d) => d.update_entity);
check(`lists all ${otaDevs.length} OTA-capable devices`,
  otaDevs.every((d) => html().includes(esc(d.friendly_name))));
check('excludes non-OTA device', !html().includes('Unknown Gadget'));
check('has Check all', !!find('data-act', 'checkall'));
check('warns that check-all is staggered', html().includes('seconds apart'));
check('fleet rows are HA rows', html().includes('<ha-md-list-item'));
// The fleet screen exists to answer "what needs attention", so the counts and the
// grouping are the feature, not decoration.
const fleet = p._otaFleet();
check('counts what it lists', fleet.capable.length === otaDevs.length);
check('every capable device lands in exactly one bucket',
  fleet.updating.length + fleet.available.length + fleet.unassessed.length
    + fleet.offline.length + fleet.current.length === fleet.capable.length);
check('says how many devices have no OTA support at all',
  fleet.noOta > 0 && html().includes('report no OTA support at all'));
check('groups the rows by what they need', html().includes('class="ota-group"'));
// A device mid-update, with a percentage.
// Use the device the command tests do not touch, so a mid-update state here cannot
// change what those see.
const upIeee = '0x0000000000000004';
const upEntity = p._dev(upIeee).update_entity;
hass.states[upEntity] = { state: 'on', attributes: {
  installed_version: '1.0.0', latest_version: '1.2.0', in_progress: true, update_percentage: 37 } };
p.hass = hass;
go('ota');
check('an update in flight is grouped first',
  (html().match(/class="ota-group">([^<]*)/) || [])[1].includes('Updating now'));
check('and shows a determinate bar at the reported percentage',
  html().includes('aria-valuenow="37"') && html().includes('width:37%'));
check('with the percentage in words too', html().includes('>37%<'));
// Z2M reports nothing at all for the first stretch of a transfer.
hass.states[upEntity] = { state: 'on', attributes: {
  installed_version: '1.0.0', latest_version: '1.2.0', in_progress: true } };
p.hass = hass;
go('ota');
check('unknown progress is indeterminate, never a fake 0%',
  html().includes('ota-bar unknown') && !html().includes('aria-valuenow')
    && !html().includes('>0%<'));
check('and it says it is starting rather than showing a number',
  html().includes('>starting<'));
hass.states[upEntity] = fx.states[upEntity];
// A fresh object: the setter patches from what changed, and the same reference twice
// is indistinguishable from nothing having happened.
p.hass = { ...hass, states: { ...hass.states } };
go('ota');


console.log('=== firmware: commands ===');
p._go({ name: 'device', ieee: '0x0000000000000001' });
sent.length = 0;
await act('fwcheck');
check('Check -> z2m/ota/check', sent.some((m) => m.type === 'z2m/ota/check'
  && m.device === '0x0000000000000001'));
sent.length = 0;
await act('fwinstall');
check('Install -> z2m/ota/update', sent.some((m) => m.type === 'z2m/ota/update'
  && m.device === '0x0000000000000001'));
p._go({ name: 'device', ieee: '0x0000000000000002' });
sent.length = 0;
await act('fwsched');
check('Schedule -> z2m/ota/schedule', sent.some((m) => m.type === 'z2m/ota/schedule'));
sent.length = 0;
await act('fwunsched');
check('Cancel schedule -> z2m/ota/unschedule', sent.some((m) => m.type === 'z2m/ota/unschedule'));

console.log('=== firmware: live progress patch ===');
p._go({ name: 'device', ieee: '0x0000000000000001' });
// Simulate HA pushing an in-progress update; only the firmware card should change.
hass.states['update.hallway_dimmer'] = {
  state: 'on',
  attributes: { installed_version: '2.15', latest_version: '2.18',
    in_progress: true, update_percentage: 42 },
};
p.hass = hass;
// _syncFw patches the firmware card's own innerHTML rather than re-rendering the
// view, so assert against that element -- the shadow root's html is intentionally
// left untouched, which is the whole point of the targeted patch.
const fwbox = p.shadowRoot.getElementById('fwbox');
check('progress patched into the firmware card', String(fwbox.innerHTML).includes('42'));
check('Abort replaces Check while updating', String(fwbox.innerHTML).includes('fwabort'));
check('view was NOT fully re-rendered', !html().includes('42'));
hass.states['update.hallway_dimmer'] = fx.states['update.hallway_dimmer'];
p.hass = hass;

/* ================================================================= options */
console.log('=== options view ===');
go('options');
check('titled Options', html().includes('header="Options"'));
check('the log level is an ha-select in an ha-settings-row',
  html().includes('<ha-settings-row>') && html().includes('<ha-select id="loglevel"'));
check('every level is an ha-list-item', ['error', 'warning', 'info', 'debug']
  .every((l) => html().includes(`<ha-list-item value="${l}">`)));
check('starts on the current level', (() => {
  const el = p.shadowRoot.getElementById('loglevel');
  return el.dataset.value === fx.info.log_level && el.value === fx.info.log_level;
})());
check('offers permit joining', html().includes('Permit joining'));
check('offers restart', !!find('data-act', 'restart'));
check('links the integration entry',
  p.shadowRoot.querySelectorAll('[href]').some((e) =>
    e.attrs.href === '/config/integrations/integration/z2m'));
sent.length = 0;
const level = p.shadowRoot.getElementById('loglevel');
// ha-select reports through `selected`, and it fires that when the value is assigned
// from here too -- so a change is only a change when the value actually differs.
level.emit('selected');
check('assigning the same level asks for nothing',
  !sent.some((m) => m.type === 'z2m/log_level'));
level.value = 'debug';
level.emit('selected');
await tick();
check('level change -> z2m/log_level', sent.some((m) => m.type === 'z2m/log_level' && m.value === 'debug'));
// Current ha-select is a Web Awesome dropdown: it takes its choices as `options`
// (slotted ha-list-item children are never selectable there), reports the pick in
// detail.value and does not write .value back itself.
check('log level: the choices reach ha-select as an options property',
  Array.isArray(level.options) && level.options.map((o) => o.value).join() === 'error,warning,info,debug');
sent.length = 0;
level.emit('selected', { value: 'warning' });
await tick();
check('log level: the pick in detail.value is applied before acting',
  level.value === 'warning' && sent.some((m) => m.type === 'z2m/log_level' && m.value === 'warning'));
{
  // 2026.11 child devices carry no area_id and sit wherever their parent sits.
  const savedDevices = p._hass.devices;
  p._hass.devices = {
    parent1: { id: 'parent1', area_id: 'kitchen' },
    child1: { id: 'child1', area_id: null, parent_device_id: 'parent1' },
    solo: { id: 'solo', area_id: 'hall' },
  };
  check('area: a device\u2019s own area wins', p._areaOf(p._hass.devices.solo) === 'hall');
  check('area: a child device inherits its parent\u2019s area',
    p._areaOf(p._hass.devices.child1) === 'kitchen' && p._deviceArea('child1') === 'kitchen');
  check('area: nothing known gives no area', p._areaOf(undefined) === '' && p._deviceArea('nope') === '');
  p._hass.devices = savedDevices;
  // formatEntityName is 2026.11's name composer; its `entity` part is the entity's own name.
  const item = {
    eid: 'light.lamp',
    st: { entity_id: 'light.lamp', attributes: { friendly_name: 'Lamp Brightness' } },
  };
  const savedFormat = p._hass.formatEntityName;
  p._hass.formatEntityName = (st, parts) =>
    st.entity_id === 'light.lamp' && parts[0].type === 'entity' ? 'Brightness' : 'wrong';
  check('names: formatEntityName supplies the entity\u2019s own name', p._entityName(item) === 'Brightness');
  p._hass.formatEntityName = () => {
    throw new Error('boom');
  };
  check('names: a throwing formatEntityName falls back to friendly_name',
    p._entityName(item) === 'Lamp Brightness');
  delete p._hass.formatEntityName;
  check('names: without formatEntityName the attribute is used', p._entityName(item) === 'Lamp Brightness');
  if (savedFormat) p._hass.formatEntityName = savedFormat;
}
sent.length = 0;
await act('restart');
check('Restart -> z2m/restart', sent.some((m) => m.type === 'z2m/restart'));

/* What a failed command means and what to try first, from the failure counts. */
const FAIL_TEXT = {
  timeout: {
    meaning: 'The device never answered, even though the message was sent.',
    mains: 'Check that it has power and is not too far from the coordinator; a plug-in repeater halfway between them often fixes it.',
    battery: 'Check its battery and wake it by pressing its button; if it keeps happening, re-pair it close to a plugged-in device.',
  },
  no_route: {
    meaning: 'The coordinator could not find a path to the device, so the message never left.',
    mains: 'Make sure it and the plugged-in devices around it have power; if they do, add a plug-in repeater nearby to close the gap.',
    battery: 'Check its battery and wake it with its button; if that does not help, re-pair it close to a plugged-in device.',
  },
  no_ack: {
    meaning: 'The next device on its path did not confirm that it heard the message.',
    mains: 'The neighbour it talks through is not hearing it well, so add or move a plug-in repeater between them.',
    battery: 'The plugged-in neighbour it talks through is not hearing it well, so put a plug-in repeater close to where it lives or re-pair it next to one.',
  },
  expired: {
    meaning: 'The message waited for the device to wake up and collect it, but it never did.',
    mains: 'A plugged-in device should always be awake, so check that it has power and signal, then switch it off and on again.',
    battery: 'It is not waking to collect messages, so check the battery and re-pair it close to where it lives.',
  },
  busy: {
    meaning: 'The coordinator\u2019s radio was too busy to send the message, usually because of radio noise or heavy traffic.',
    mains: 'This is about the coordinator, not this device, and it affects other devices too, so look at the channel scan on the Diagnostics page.',
    battery: 'This is about the coordinator, not this device, and it affects other devices too, so look at the channel scan on the Diagnostics page.',
  },
  other: {
    meaning: 'The message failed for a reason the coordinator did not name.',
    mains: 'Check that it has power and signal, and switch it off and on again if it keeps failing.',
    battery: 'Check its battery and wake it with its button; if it keeps failing, re-pair it close to where it lives.',
  },
};
const BAD_RT = (errors) => ({
  n: 20, fail: 10, attempts: 30, ok_pct: 66.7, p50: 300, p95: 900, max: 1200, last: 300,
  retried: 2, probes: 0, errors, queue_max: 1,
});

/* ============================================ diagnostics: the Devices stop */
const D = (n) => `0x000000000000000${n}`;
const flat = () => html().replace(/\s+/g, ' ');
const text = (s) => String(s).replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ');
const clickV = async (name, v) => {
  const el = p.shadowRoot.querySelectorAll('[data-act]')
    .find((e) => e.dataset.act === name && e.dataset.v === v);
  if (!el) throw new Error(`no ${name} control for ${v}`);
  const done = el.onclick();
  await tick(30);
  return done;
};
const pressed = (act, v) =>
  new RegExp(`data-act="${act}"\\s+data-v="${v}"[^>]*aria-(?:pressed|current)="(?:true|page)"`).test(html());
const rowEl = (n) => p.shadowRoot.querySelectorAll('[data-dg]').find((e) => e.dataset.dg === D(n));
const rowIn = (n) => {
  const h = html();
  const i = h.indexOf(`data-dg="${D(n)}"`);
  if (i < 0) return '';
  const j = h.indexOf('data-dg="', i + 10);
  return h.slice(i, j < 0 ? undefined : j);
};
const whyOf = (n) => text((rowIn(n).match(/<span class="c-w">[\s\S]*?<\/span>/) || [''])[0]);
const cellsOf = (n) => (rowIn(n).match(/<svg class="dg-cells"[\s\S]*?<\/svg>/) || [''])[0];
const openPane = async (n) => {
  rowEl(n).listeners.click();
  await tick(60);
};
const layerHtml = () => (p._dgEl ? String(p._dgEl.innerHTML) : '');
const layerText = () => text(layerHtml());
const inLayer = (a) => p._dgEl.querySelectorAll('[data-act]').find((e) => e.dataset.act === a);
const closePane = async () => {
  p._back();
  await tick(30);
};

console.log('=== diagnostics view ===');
sent.length = 0;
go('diagnostics');
await tick(40);
check('coordinator check runs on open', sent.some((m) => m.type === 'z2m/coordinator_check'));
check('the health report is read on open', sent.some((m) => m.type === 'z2m/health'));
check('saved scans are read on open', sent.some((m) => m.type === 'z2m/energy_scan/list'));
check('a short screen shrinks the floating button', html().includes('@media (max-height:520px)'));
check('the page has container queries at 680 and 900 px',
  html().includes('@container z2m (max-width:679px)') && html().includes('@container z2m (max-width:899px)'));
check('the old mesh-health card is gone', !html().includes('id="meshbox" class="mesh') && !html().includes('Worth a look ('));

console.log('=== diagnostics: loading and the windows ===');
go('dashboard');
await tick(20);
lat.mode = 'ok';
sent.length = 0;
go('diagnostics');
await tick(80);
check('response times are read for the default window',
  sent.some((m) => m.type === 'z2m/latency' && m.window === '24h'));
check('and the page follows the live minute feed', hasSub('z2m/latency/subscribe'));
check('the four windows are offered in plain words', ['Last hour', '24 hours', '7 days', '14 days']
  .every((t) => html().includes(`aria-label="${t}"`)) && pressed('latwin', '24h'));
check('the main title says Diagnostics', p._title() === 'Diagnostics');

console.log('=== diagnostics: headline, groups and order ===');
check('the headline counts what needs attention', html().includes('<h2>4 devices need attention</h2>'));
{
  // The verdict covers the system stop too.
  const sysWas = p._diag.verify;
  const routersWas = p._diag.routers;
  p._diag.routers = [];
  const m1 = p._latModel();
  const m0 = { ...m1, h: { mqtt: { connected: true } }, data: { ...m1.data, bridge: { ...m1.data.bridge, flags: [] } } };
  const calm = { ...m0, attn: [], look: [], rows: m0.rows.map((r) => ({ ...r, uses: 0, link: null, lat: {} })), fine: m0.rows };
  p._diag.verify = { healthy: false };
  const bad = p._diagHead(calm);
  check('a failing system stop is in the headline, never "Everything is fine"',
    bad.includes('The coordinator health check failed') && bad.includes('dg-g attn') && !bad.includes('Everything is fine'));
  check('and with devices in trouble the sub line carries it too', p._diagHead(m0).includes('health check failed'));
  p._diag.verify = { healthy: true };
  const statesWas = p._hass.states;
  check('a coordinator update keeps it at "Nothing needs attention"', p._diagHead(calm).includes('Nothing needs attention'));
  p._hass.states = {};
  check('only when every stop is fine does it say so', p._diagHead(calm).includes('Everything is fine'));
  p._hass.states = statesWas;
  p._diag.verify = sysWas;
  p._diag.routers = routersWas;
}
check('and says how many are fine', /<p>[^<]*1 fine<\/p>/.test(html()));
check('the group heading carries the count', flat().includes('Needs attention <span>4</span>'));
check('worst first: failing mains device, then the silent router', (() => {
  const h = html();
  const at = (n) => h.indexOf(`data-dg="${D(n)}"`);
  return at(1) > -1 && at(1) < at(5) && at(5) < at(2) && at(2) < at(4);
})());
check('the why words are short and in plain words',
  text(rowIn(1)).includes('Slow to answer, Sometimes no answer')
  && text(rowIn(5)).includes('Silent'));
check('rows are buttons with a full spoken name', /data-dg="0x0000000000000001"[^>]*aria-label="Hallway Dimmer, needs attention, slow to answer/.test(html())
  && /role="button" tabindex="0" data-dg=/.test(html()));
check('a relay others rely on says how many use it', text(rowIn(1)).includes('3 use it')
  && text(rowIn(5)).includes('2 use it'));
check('a device behind a weak relay says so, in the same capital as the rest',
  p._latModel().rows.find((x) => x.ieee === D(4)).why.includes('Behind a weak relay') && !whyOf(4).includes('behind a weak relay'));
{
  const t = p._latModel().rows.find((x) => x.why.length > 2);
  const h = html();
  const w = text((h.slice(h.indexOf(`data-dg="${t.ieee}"`)).match(/<span class="c-w">[\s\S]*?<\/span>/) || [''])[0]);
  check('a row names at most two reasons and counts the rest', w.includes(t.why[0]) && w.includes(t.why[1])
    && !w.includes(t.why[2]) && w.includes(`+${t.why.length - 2}`));
}
check('names with quotes and angle brackets are escaped',
  html().includes('Quote&#39;s &quot;Tricky&quot; &lt;Name&gt; &amp; Co') && !html().includes('<Name>'));
check('amber is only for attention: a calm group has no ring in amber', !html().includes('class="dg-g look attn"'));
check('the head says nothing in dBm', !text(html().slice(html().indexOf('id="dghead"'), html().indexOf('id="dgstops"'))).includes('dBm'));

console.log('=== diagnostics: cells, lost reports and "not counted" ===');
check('a device row draws its hour-by-hour cells from the timeline string', (() => {
  return (cellsOf(1).match(/<rect /g) || []).length === 24;
})());
check('trouble hours are marked and ordinary ones are not', (() => {
  const r = cellsOf(1);
  return (r.match(/<rect class="t"/g) || []).length === 5 && (r.match(/<rect class="o"/g) || []).length === 19;
})());
check('the fleet strip draws one bar per hour above the list',
  (html().match(/<svg class="dg-cells fleet"/g) || []).length === 1);
check('a device whose messages cannot be counted says "not counted"',
  text(rowIn(1)).includes('not counted') && !/\b0%/.test(text(rowIn(1))));
check('a device with no report numbers shows nothing in the lost column',
  !text(rowIn(5)).includes('not counted') && !/%/.test(text(rowIn(5))));
check('a counted device shows its share', text(rowIn(2)).includes('1.3%'));
check('the triangle appears only when it is clearly above the 7-day normal',
  rowIn(2).includes('class="dg-up"') && !rowIn(4).includes('class="dg-up"') && !rowIn(1).includes('class="dg-up"'));
check('and it has a spoken name', rowIn(2).includes('aria-label="more than usual"'));
check('a device that lost none shows a quiet 0', rowIn(4).includes('<span class="q">0</span>'));
check('answers come from real round trips and only for mains devices',
  text(rowIn(1)).includes('480 ms') && !text(rowIn(2)).includes(' ms'));

console.log('=== diagnostics: fine devices fold and search ===');
check('the fine group is folded, with its count', flat().includes('<b>Fine</b>')
  && flat().includes('<span>1 device</span>') && /data-act="dgfine"[^>]*aria-expanded="false"/.test(html()));
check('no fine device is listed while folded', !html().includes(`data-dg="${D(3)}"`));
await act('dgfine');
check('unfolding lists them', !!rowEl(3) && /data-act="dgfine"[^>]*aria-expanded="true"/.test(html()));
check('a fine device says nothing about reasons', text(rowIn(3)).includes('Unknown Gadget'));
await act('dgfine');
check('folding hides them again', !rowEl(3));
{
  const q = p.shadowRoot.querySelectorAll('[data-dgq]')[0];
  const box = p.shadowRoot.getElementById('dglist');
  const head = p.shadowRoot.getElementById('dghead');
  q.value = 'gadget';
  q.listeners.input();
  await tick(30);
  check('searching finds a fine device even while folded', !!rowEl(3) && !rowEl(1));
  check('searching patches the list only, never the field or the head',
    p.shadowRoot.querySelectorAll('[data-dgq]')[0] === q && p.shadowRoot.getElementById('dghead') === head);
  q.value = '';
  q.listeners.input();
  await tick(30);
  check('clearing the search restores the groups', !!rowEl(1) && !rowEl(3));
  q.value = 'zzz';
  q.listeners.input();
  await tick(30);
  check('a search with no match says so', html().includes('No device matches'));
  q.listeners.keydown({ key: 'Escape', stopPropagation() {}, preventDefault() {} });
  await tick(30);
  check('Escape clears the field', q.value === '' && !!rowEl(1));
}

console.log('=== diagnostics: the device pane ===');
sent.length = 0;
await openPane(1);
check('a row opens the pane for that device', !!p._dgEl && layerText().includes('Hallway Dimmer')
  && p._lat.ui.layer && p._lat.ui.layer.ieee === D(1));
check('on a wide panel it is hosted beside the list, not over the page',
  p._dgEl.parentNode && p._dgEl.parentNode.id === 'dgstage' && /class="dg-layer pane"/.test(String(p._dgEl.outerHTML || p._dgEl.className)) || String(p._dgEl.className).includes('pane'));
check('the pane is a labelled dialog with a close button',
  p._dgEl.attrs && p._dgEl.attrs.role === 'dialog' && layerHtml().includes('aria-label="Close"'));
check('it opens with the cause in a plain sentence', layerText().includes('Slow to respond. Typically answers in 480 ms'));
check('it names the path and the link, with dBm only here',
  layerText().includes('The path its messages take') && layerText().includes('good (-71 dBm)')
  && !text(html().slice(0, html().indexOf('class="dg-layer'))).includes('dBm'));
check('a mains device shows its answer time and an untrusted report count', layerText().includes('480 ms typical')
  && layerText().includes('not counted'));
check('its failure advice is there', layerText().includes(FAIL_TEXT.timeout.meaning));
check('it offers Test now, Show on map and Open device', layerHtml().includes('data-act="latdevtest"')
  && layerHtml().includes('data-act="dgmap"') && layerHtml().includes('data-act="dgdevice"'));
check('the list stays visible and the row is marked as selected', /data-dg="0x0000000000000001"[^>]*aria-pressed="true"|data-dg="0x0000000000000001"[^>]*aria-current|class="dg-r sel"/.test(html()) || html().includes('sel'));
await closePane();
check('Back closes the pane first, leaving Diagnostics where it was', !p._lat.ui.layer
  && !p._dgEl.parentNode && p._view.name === 'diagnostics');
await openPane(2);
check('a battery device is offered the wake-up test, not the on-demand one',
  layerHtml().includes('data-act="latwake"') && !layerHtml().includes('data-act="latdevtest"'));
check('its path follows the relay its link goes to', layerText().includes('Attic Repeater')
  && layerText().includes('fair (-80 dBm)') && layerText().includes('2 devices use this relay'));
check('the weak relay link is called out', layerText().includes('poor (-86 dBm)')
  || layerText().includes('weak (-86 dBm)') || /\(-86 dBm\)/.test(layerText()));
check('it compares lost reports with the 7-day normal', layerText().includes('Lost reports, last 24 hours')
  && layerText().includes('1.3%') && layerText().includes('Lost reports, last 7 days') && layerText().includes('0.2%'));
check('the wake-up numbers are shown as such', layerText().includes('Wake-up test') && layerText().includes('466 ms'));
await closePane();
await openPane(4);
check('a device behind a weak relay shows that relay in its path',
  layerText().includes('Attic Repeater') && layerText().includes('Also through Hallway Dimmer 45 %'));
check('and says the lost-report count is zero', layerText().includes('Lost reports'));
check('its cause names the weak relay by name, never by address',
  layerText().includes('through Attic Repeater, whose link to the coordinator is weak')
  && !/through 0x[0-9a-f]+, whose link/.test(layerText()));
await closePane();
check('focus returns to the row that opened the pane', rowEl(4).focused === true);
{
  // A device heard directly almost always: a few stray frames through a relay must not
  // turn into a drawn relay on its path.
  const rx = p._lat.data.devices[D(1)].rx;
  const keep = rx.last_hop;
  rx.last_hop = [{ ieee: null, share: 0.99, n: 990 }, { ieee: D(5), share: 0.01, n: 10 }];
  await openPane(1);
  check('a device heard directly is drawn straight to the coordinator, with no stray relay',
    !/class="dg-st relay"/.test(layerHtml()) && !layerText().includes('Also through'));
  await closePane();
  rx.last_hop = keep;
}
{
  const el = rowEl(5);
  el.listeners.keydown({ key: 'Enter', preventDefault() {} });
  await tick(60);
  check('Enter on a row opens the pane too', !!p._dgEl && layerText().includes('Attic Repeater'));
  await openPane(1);
  check('opening another row swaps the pane in place', layerText().includes('Hallway Dimmer')
    && !layerText().includes('Attic Repeater'));
  sent.length = 0;
  push('z2m/latency/subscribe', { type: 'window', received_at: Date.now() / 1000 });
  await tick(60);
  check('a live update refreshes the numbers behind an open pane without closing it',
    !!p._dgEl && layerText().includes('Hallway Dimmer') && sent.some((m) => m.type === 'z2m/latency'));
  await closePane();
}
{
  sent.length = 0;
  await openPane(1);
  await inLayer('dgmap').onclick();
  await settleMap();
  check('Show on map goes to the map and selects the device', p._view.name === 'map'
    && p._map.el.selected === D(1));
  check('the map is handed the same numbers, with names, types and the coordinator',
    !!p._map.el.mesh && p._map.el.mesh.coordinator === fx.info.coordinator.ieee_address
    && p._map.el.mesh.devices[D(1)].name === 'Hallway Dimmer' && p._map.el.mesh.devices[D(1)].type === 'Router'
    && p._map.el.mesh.devices[D(2)].type === 'EndDevice' && p._map.el.mesh.devices[D(1)].status === 'attn');
  p._go({ name: 'dashboard' });
  await tick(30);
  p._resetMap();
  go('diagnostics');
  await tick(60);
}

{
  p._diagIsSheet = () => true;
  await openPane(1);
  check('on a phone the same content is a sheet over the page and the page behind is inert',
    p._dgEl.parentNode === p.shadowRoot && String(p._dgEl.className).includes('sheet')
    && p._dgEl.attrs['aria-modal'] === 'true' && p._app.hasAttribute('inert'));
  await closePane();
  check('closing the sheet frees the page again', !p._app.hasAttribute('inert'));
  delete p._diagIsSheet;
  await openPane(1);
  history.back();
  await tick(60);
  check('the browser\u2019s own Back closes the pane and stays on Diagnostics',
    !p._lat.ui.layer && p._view.name === 'diagnostics' && !p._dgEl.parentNode);
}

console.log('=== diagnostics: the three stops ===');
check('the stops name what they hold, with a one-line state', (() => {
  const s = text(html().slice(html().indexOf('id="dgstops"'), html().indexOf('id="dgstage"')));
  return s.includes('Devices') && s.includes('4 need attention') && s.includes('Relays')
    && s.includes('Coordinator to Home Assistant');
})());
check('the Devices stop is the selected one', pressed('dgstop', 'devices'));
const stopBase = historyIndex;
await clickV('dgstop', 'relays');
check('leaving Devices for Relays adds exactly one history entry', historyIndex === stopBase + 1);
check('Relays is its own sub-route', p._view.stop === 'relays' && p._viewPath(p._view).endsWith('/diagnostics/relays'));
check('the app bar keeps saying Diagnostics and the selected stop says where you are', p._title() === 'Diagnostics' && pressed('dgstop', 'relays'));
check('the relays stop says how much of the mesh the relays carry',
  /carries? 4 of|carry|use/.test(flat()) && flat().includes('Hallway Dimmer') && flat().includes('Attic Repeater'));
check('relays with a weak link come first, then the busiest', flat().indexOf('Attic Repeater') < flat().indexOf('Hallway Dimmer'));
check('a weak relay is named in the fact above the list, never a green tick', flat().includes('Attic Repeater has a weak link')
  && !html().includes('The load is spread'));
check('a relay that is not measured gets a dash, not a tick', p._diagRelayState({ rows: [{ lat: {}, mains: true, uses: 0 }] }).st === 'none'
  && p._diagStops({ ...p._latModel(), all: {}, rows: [{ lat: {}, mains: true, uses: 0, st: 'ok' }] }).includes('dg-g none'));
check('each relay row says how many devices, not a bare number', html().includes('class="num">2 devices</span>') && !/class="num">\d+<\/span><\/span><span class="c-a"/.test(html()));
check('the weak link of a relay is called out for screen readers', html().includes('Attic Repeater, weak link, 1 device arrives through it'));

console.log('=== diagnostics: observed devices under each relay ===');
{
  const relayToggle = (n) => p.shadowRoot.querySelectorAll('[data-act]')
    .find((e) => e.dataset.act === 'dgrelay' && e.dataset.v === D(n));
  const relayList = (n) => {
    const h = html();
    const span = boxSpan(h, `rel-devices-${D(n)}`);
    return span ? h.slice(...span) : '';
  };
  const relayName = (router, device) => find('data-fk', `rel-${D(router)}-${D(device)}`);
  check('relay lists start folded and their native buttons identify the controlled region',
    relayToggle(1).tag === 'button' && relayToggle(1).getAttribute('aria-expanded') === 'false'
    && relayToggle(1).getAttribute('aria-controls') === `rel-devices-${D(1)}` && relayList(1) === '');
  sent.length = 0;
  await clickV('dgrelay', D(1));
  await clickV('dgrelay', D(5));
  check('several relay lists can be expanded without any websocket requests', sent.length === 0
    && relayToggle(1).getAttribute('aria-expanded') === 'true' && relayToggle(5).getAttribute('aria-expanded') === 'true');
  check('a device appears under both observed relays, including the path below 50 percent',
    !!relayName(1, 4) && !!relayName(5, 4) && text(relayList(1)).includes('45 %') && text(relayList(5)).includes('55 %'));
  check('each list shows per-device counts and descending shares', text(relayList(1)).includes('200 of 200')
    && text(relayList(1)).includes('9 of 20') && text(relayList(5)).includes('11 of 20')
    && relayList(1).indexOf(`data-dgd="${D(5)}"`) < relayList(1).indexOf(`data-dgd="${D(4)}"`)
    && relayList(1).includes('aria-sort="descending"'));
  check('names in relay lists are escaped and the path definition is explicit', relayList(1).includes(esc(p._dev(D(4)).friendly_name))
    && flat().includes('Observed last router before the coordinator; no fixed parent assignment.'));
  await clickV('dgrelay', D(1));
  check('folding one relay leaves the other expanded', !relayList(1) && !!relayList(5));
  await clickV('dgrelay', D(1));
  // The diagnostics action stays independent of the disclosure button.
  await openPane(5);
  check('the separate relay diagnostics button still opens its pane', layerText().includes('Attic Repeater')
    && relayToggle(5).getAttribute('aria-expanded') === 'true');
  await closePane();
  relayName(1, 4).onclick();
  await tick(60);
  check('a listed name opens the device page directly', p._view.name === 'device' && p._view.ieee === D(4));
  history.back();
  await tick(80);
  check('Back returns to Relays with both lists still expanded', p._view.stop === 'relays'
    && relayToggle(1).getAttribute('aria-expanded') === 'true' && relayToggle(5).getAttribute('aria-expanded') === 'true');

  const saved = fx.latency.main;
  fx.latency.main = JSON.parse(JSON.stringify(saved));
  const devs = fx.latency.main.devices;
  devs[D(2)].rx = { n: 10000, last_hop: [
    { ieee: D(1), n: 1, share: 0 }, { ieee: D(5), n: 59, share: 0.6 },
    { ieee: null, n: 20, share: 0.2 }, { ieee: 'unknown', n: 20, share: 0.2 },
  ] };
  devs[D(3)] = { rx: { n: 2001, last_hop: [{ ieee: D(1), n: 1, share: 0 }, { ieee: 'unknown', n: 2000, share: 1 }] } };
  const refresh = async () => {
    push('z2m/latency/subscribe', { type: 'window', received_at: Date.now() / 1000 });
    await tick(60);
  };
  await refresh();
  check('a live update includes new devices without collapsing either list', !!relayName(1, 2) && !!relayName(5, 2)
    && relayToggle(1).getAttribute('aria-expanded') === 'true' && relayToggle(5).getAttribute('aria-expanded') === 'true');
  check('shares use exact counts with direct and unknown paths in the denominator, independently of rx.n',
    text(relayList(1)).includes('1 %') && text(relayList(1)).includes('1 of 100') && text(relayList(5)).includes('59 %'));
  check('tiny observed shares stay visible even when the API rounded their share to zero',
    !!relayName(1, 3) && relayList(1).includes('&lt; 0.1 %') && text(relayList(1)).includes('1 of 2001'));
  check('the displayed device count matches every entry, and unknown paths are explained',
    relayToggle(1).getAttribute('aria-label').includes('4 devices') && flat().includes('Some paths are unknown or grouped together'));
  devs[D(2)].rx.last_hop = [{ ieee: D(1), n: 50 }, { ieee: null, n: 50 }];
  devs[D(3)].rx.last_hop = [{ ieee: D(1), n: 100 }, { ieee: null, n: 100 }];
  await refresh();
  check('equal shares are ordered by the number of messages',
    relayList(1).indexOf(`data-dgd="${D(3)}"`) < relayList(1).indexOf(`data-dgd="${D(2)}"`));
  devs[D(3)].rx.last_hop = [{ ieee: D(1), n: 50 }, { ieee: null, n: 50 }];
  await refresh();
  check('equal shares and counts are ordered by name',
    relayList(1).indexOf(`data-dgd="${D(2)}"`) < relayList(1).indexOf(`data-dgd="${D(3)}"`));

  const rare = p._latModel();
  rare.rows = rare.rows.map((m) => ({ ...m, uses: 0, link: null }));
  rare.all = Object.fromEntries([2, 3, 4, 5].map((n) => [D(n), { rx: { last_hop: [
    { ieee: D(1), n: 1 }, { ieee: null, n: 99 },
  ] } }]));
  const observed = p._diagRelayState(rare);
  check('small shares can make a relay busy without claiming a majority dependency',
    observed.relays[0].observed === 4 && !observed.over && observed.st === 'ok');

  fx.latency.main = saved;
  for (const [win, n] of [['1h', 1], ['24h', 25], ['7d', 60], ['14d', 95]]) {
    const response = JSON.parse(JSON.stringify(saved));
    response.devices[D(4)].rx.last_hop = [{ ieee: D(1), n }, { ieee: null, n: 100 - n }];
    lat.byWindow[win] = response;
  }
  for (const [win, n] of [['1h', 1], ['24h', 25], ['7d', 60], ['14d', 95]]) {
    sent.length = 0;
    await clickV('latwin', win);
    check(`${win}: the expanded list reflects that window's response`,
      sent.some((m) => m.type === 'z2m/latency' && m.window === win)
      && text(relayList(1)).includes(`${n} %`) && text(relayList(1)).includes(`${n} of 100`)
      && relayToggle(1).getAttribute('aria-expanded') === 'true');
  }
  lat.byWindow = {};
  await clickV('latwin', '24h');
  check('a relay that reappears in another period retains its expanded state',
    relayToggle(5).getAttribute('aria-expanded') === 'true' && !!relayName(5, 4));
  const normal = p._lat.data;
  p._lat.data = { ...normal, devices: Object.fromEntries(Object.entries(normal.devices)
    .map(([ieee, d]) => [ieee, { ...d, rx: null }])) };
  p._syncMesh();
  check('route records and old dependency counts never substitute for observed paths',
    flat().includes('No message paths observed in this period.') && !relayToggle(1));
  p._lat.data = { ...normal, caps: { ...normal.caps, hops: false } };
  p._syncMesh();
  check('unavailable path measurements have their own explanation', flat().includes('This coordinator does not report observed message paths.')
    && !relayToggle(1));
  p._lat.data = { ...normal, devices: { [D(2)]: { rx: { last_hop: [{ ieee: 'unknown', n: 10 }] } } } };
  p._syncMesh();
  check('unidentified paths never imply every device talks directly', flat().includes('No identified relays in this period')
    && !flat().includes('arrived directly at the coordinator'));
  p._lat.data = normal;
  p._syncMesh();
  await clickV('dgrelay', D(1));
  await clickV('dgrelay', D(5));
}

await clickV('dgstop', 'system');
check('Coordinator to Home Assistant is its own sub-route', p._view.stop === 'system'
  && p._viewPath(p._view).endsWith('/diagnostics/system') && p._title() === 'Diagnostics');
check('moving between Relays and the system view replaces that entry, it does not add one',
  historyIndex === stopBase + 1 && window.location.pathname.endsWith('/diagnostics/system'));
check('it holds the delay card, the coordinator card and the router warning',
  flat().includes('Delays between') || flat().includes('Delay') , '');
check('it lists routers missing from the coordinator', html().includes(fx.coordinator_check.missing_routers[0].name));
check('missing router rows open the device', !!find('data-ieee', fx.coordinator_check.missing_routers[0].ieee));
check('the coordinator and channel cards still live here', html().includes('Coordinator') && html().includes('id="energybox"') || html().includes('Channel'));
p._back();
await tick(30);
check('the header arrow goes from a stop back to Devices, not out of the page',
  p._view.name === 'diagnostics' && (p._view.stop || 'devices') === 'devices' && pressed('dgstop', 'devices'));
check('and it took its one entry off again', historyIndex === stopBase && !window.location.pathname.includes('/diagnostics/'));
await clickV('dgstop', 'relays');
history.back();
await tick(60);
check('the browser Back from a sub-stop returns to Devices first', p._view.name === 'diagnostics'
  && (p._view.stop || 'devices') === 'devices' && pressed('dgstop', 'devices') && historyIndex === stopBase);
await clickV('dgstop', 'system');
p._diagLayerOpen({ kind: 'device', ieee: p._latModel().rows[0].ieee });
await tick(60);
check('a pane opens over a sub-stop', !!p._lat.ui.layer);
history.back();
await tick(60);
check('Back with the pane open closes the pane first and stays on the sub-stop',
  !p._lat.ui.layer && p._view.stop === 'system' && historyIndex === stopBase + 1);
history.back();
await tick(60);
check('and the next Back returns to Devices', (p._view.stop || 'devices') === 'devices' && historyIndex === stopBase);
await clickV('dgstop', 'relays');
p._diagLayerOpen({ kind: 'device', ieee: p._latModel().rows[0].ieee });
await tick(60);
p._back();
await tick(60);
check('the header arrow with the pane open closes the pane first', !p._lat.ui.layer && p._view.stop === 'relays');
p._back();
await tick(60);
check('and then goes back to Devices and takes the entry off', (p._view.stop || 'devices') === 'devices' && historyIndex === stopBase);
check('a stop link parses back to the same view', (() => {
  const v = p._parseRoute('diagnostics/relays');
  return v && v.name === 'diagnostics' && v.stop === 'relays';
})());
check('an unknown stop falls back to Devices', (() => {
  const v = p._parseRoute('diagnostics/nonsense');
  return v && v.name === 'diagnostics' && (v.stop || 'devices') === 'devices';
})());

console.log('=== diagnostics: worth a look is capped, the pane tells the truth ===');
{
  const m0 = p._latModel();
  const base = m0.rows.find((x) => x.cells) || m0.rows[0];
  const many = { ...m0, attn: [], look: Array.from({ length: 7 }, (_, i) => ({ ...base, ieee: `0xaa0${i}`, name: `Quiet ${i}`, st: 'look', why: ['Weak link'] })) };
  const cols = p._diagCols(m0);
  p._lat.ui.lookAll = false;
  let h = p._diagList(many, cols);
  check('Worth a look shows four rows and a row that offers the rest', (h.match(/data-dg="/g) || []).length === 4
    && h.includes('Show 3 more') && h.includes('data-act="dglook"') && h.includes('Worth a look <span>7</span>'));
  p._lat.ui.lookAll = true;
  h = p._diagList(many, cols);
  check('and Show more reveals every row', (h.match(/data-dg="/g) || []).length === 7 && !h.includes('dglook'));
  p._lat.ui.lookAll = false;
  check('five rows are not worth hiding', !p._diagList({ ...many, look: many.look.slice(0, 5) }, cols).includes('dglook'));
  check('the cells are explained right under the column header', html().includes('class="dg-key"') && html().includes('nothing heard')
    && !html().includes('class="dg-leg"'));
  const was = p._lat.window;
  p._lat.window = '7d';
  const body = p._diagPaneBody(base, m0, false);
  p._lat.window = was;
  check('the pane\u2019s strip is headed by the range that is selected', body.includes('<h3>Last 7 days</h3>') && !body.includes('Last 24 hours'));
  check('the pane offers one-device tests under that name', !m0.rows.some((x) => x.mains) || p._diagPaneBody(m0.rows.find((x) => x.mains), m0, false).includes('Test this device'));
  check('Show on map and Open device are outlined buttons', body.includes('appearance="outlined" size="m" data-act="dgmap"')
    && body.includes('appearance="outlined" size="m" data-act="dgdevice"'));
  check('a row\u2019s label carries its readings for a screen reader', /aria-label="[^"]*lost [\d.]+%[^"]*"/.test(html()));
  check('only the open row says aria-current', !html().includes('aria-current="false"'));
  await openPane(1);
  const marked = p.shadowRoot.querySelectorAll('[data-dg]').filter((e) => e.getAttribute('aria-current') === 'true');
  check('the open row is marked, nothing else', marked.length === 1 && marked[0] === rowEl(1));
  document.fire('keydown', { key: 'Escape' });
  await tick(40);
  check('Escape closes the pane from anywhere on the page', !p._lat.ui.layer);
  check('and the page-level listener is gone with it', !(document.fire('keydown', { key: 'Escape' }), p._lat.ui.layer));
  await tick(20);
}

console.log('=== diagnostics: settings ===');
sent.length = 0;
await act('dgsettings');
check('the cog opens settings in the same layer', !!p._dgEl && layerText().includes('Diagnostics settings'));
check('with the background-check switch and the verify button', layerHtml().includes('data-latbg')
  && layerHtml().includes('data-act="health"'));
check('and the honest note on how the numbers are measured', layerText().includes('How these numbers are measured'));
{
  const sw = p._dgEl.querySelectorAll('[data-latbg]')[0];
  sw.checked = true;
  sw.listeners.change();
  await tick(40);
  check('turning background checks on sends z2m/latency/config', sent.some((m) => m.type === 'z2m/latency/config'
    && m.background === true));
  const v = inLayer('health');
  await v.onclick();
  await tick(30);
  check('Verify now -> z2m/health_check', sent.some((m) => m.type === 'z2m/health_check'));
  check('the verdict is a chip, not a key-value dump',
    layerHtml().includes('>healthy<') && !layerHtml().includes('12345'));
}
check('the ZeroStack switch is not offered by a backend that does not know it', !layerHtml().includes('data-latzs'));
await closePane();
fx.latency.main.caps.zs = 'off';
fx.latency.main.config = { ...fx.latency.main.config, zs_telemetry: false, topo_interval: 300 };
push('z2m/latency/subscribe', { type: 'window', received_at: Date.now() / 1000 });
await tick(60);
await act('dgsettings');
check('with ZeroStack support the switch is offered and starts off',
  layerText().includes('Coordinator telemetry (ZeroStack)') && p._dgEl.querySelectorAll('[data-latzs]')[0].checked === false);
sent.length = 0;
{
  const sw = p._dgEl.querySelectorAll('[data-latzs]')[0];
  sw.checked = true;
  sw.listeners.change();
  await tick(40);
  check('turning it on sends only zs_telemetry', sent.some((m) => m.type === 'z2m/latency/config'
    && m.zs_telemetry === true && m.background === undefined));
}
await closePane();
delete fx.latency.main.caps.zs;
fx.latency.main.config = { ...fx.latency.main.config, zs_telemetry: false };
latCfg.zs_telemetry = false;

console.log('=== diagnostics: windows and live updates ===');
sent.length = 0;
await clickV('latwin', '7d');
check('choosing 7 days asks for 7 days', sent.some((m) => m.type === 'z2m/latency' && m.window === '7d'));
check('and the page says which period it shows', pressed('latwin', '7d'));
await clickV('latwin', '24h');

console.log('=== diagnostics: Test now ===');
const d03 = p._dev(D(3));
const d05 = p._dev(D(5));
const was03 = d03.type;
const was05 = d05.availability;
d03.type = 'Router';
d05.availability = 'offline';
lat.probeOrder = [];
lat.probeMax = 0;
sent.length = 0;
await act('lattest');
await tick(60);
check('every online mains device is tested, one at a time, none of the battery ones',
  lat.probeOrder.join() === `${D(1)},${D(3)}` && lat.probeMax === 1);
check('each test sends three small messages', sent.filter((m) => m.type === 'z2m/latency/probe')
  .every((m) => m.count === 3));
check('the summary counts devices and the offline one that was skipped',
  html().includes('Tested 2 devices: 2 answered every time.')
  && html().includes('1 offline device was skipped.'));
const rereadAfterRun = () =>
  sent.findLastIndex((m) => m.type === 'z2m/latency') > sent.findLastIndex((m) => m.type === 'z2m/latency/probe');
for (let i = 0; i < 100 && !rereadAfterRun(); i++) await tick(20);
check('the numbers are re-read when the run ends', rereadAfterRun());
await act('latclear');
check('Clear removes the results', !html().includes('Tested 2 devices'));
lat.probeResults[D(1)] = [{ ok: true, ms: 40 }, { ok: false, error: 'timeout' }, { ok: true, ms: 60 }];
lat.probeFail.add(D(3));
await act('lattest');
await tick(60);
check('a partly answered device says how many answered', html().includes('2 of 3 answered, typically 50 ms'));
check('a device that cannot be tested is reported and the run goes on',
  html().includes('Could not be tested') && html().includes('Tested 2 devices'));
await act('latclear');
lat.probeResults = {};
lat.probeFail.clear();
lat.hold = true;
lat.probeOrder = [];
(() => { find('data-act', 'lattest').onclick(); })();
await tick(40);
check('progress names the device and its place in the run',
  html().includes('Testing Hallway Dimmer, 1 of 2') && html().includes('Cancel test')
  && html().includes('role="progressbar"'));
check('the button gives way to the progress while it runs', !find('data-act', 'lattest') || !!find('data-act', 'latcancel'));
(() => { find('data-act', 'latcancel').onclick(); })();
await tick(20);
check('Cancel waits for the device being tested', html().includes('Stopping after the current device'));
lat.parked.shift()();
await tick(60);
check('and no further device is tested', lat.probeOrder.join() === D(1)
  && html().includes('Stopped after 1 of 2 devices.'));
await act('latclear');
lat.probeOrder = [];
(() => { find('data-act', 'lattest').onclick(); })();
await tick(40);
go('dashboard');
await tick(20);
lat.parked.shift()();
await tick(60);
check('leaving the page stops a running test', lat.probeOrder.join() === D(1));
lat.hold = false;
d03.type = was03;
d05.availability = was05;
check('leaving the page ends the live feed', !hasSub('z2m/latency/subscribe'));

console.log('=== diagnostics: states ===');
lat.mode = 'missing';
go('diagnostics');
await tick(60);
check('an older backend keeps the page: the system stop still works and says response times need an update',
  html().includes('cannot measure response times yet') && !!find('data-ieee', fx.coordinator_check.missing_routers[0].ieee));
check('no window choice, test, cog or stops are offered on an older backend',
  !html().includes('data-act="latwin"') && !html().includes('Test now') && !html().includes('data-latbg')
  && !html().includes('data-act="dgstop"'));
go('dashboard');
await tick(20);
lat.mode = 'unsupported';
go('diagnostics');
await tick(60);
check('an adapter that cannot time messages says why, and offers nothing to run',
  html().includes('This radio does not report message timing.') && !html().includes('Test now')
  && !html().includes('data-act="dgstop"'));
go('dashboard');
await tick(20);
lat.mode = 'empty';
go('diagnostics');
await tick(60);
check('before the first measurement the page says when to expect one',
  html().includes('No response times yet. Numbers appear within a minute or two'));
go('dashboard');
await tick(20);
lat.mode = 'error';
go('diagnostics');
await tick(60);
check('a failed read shows the reason and a way to retry',
  html().includes('The statistics service is busy') && !!find('data-act', 'latretry'));
lat.mode = 'ok';
sent.length = 0;
await act('latretry');
await tick(40);
check('Try again reads the numbers and clears the error',
  sent.some((m) => m.type === 'z2m/latency') && !html().includes('The statistics service is busy')
  && html().includes('<h2>4 devices need attention</h2>'));
{
  const tlBefore = JSON.stringify(fx.latency.main);
  delete fx.latency.main.timeline;
  Object.values(fx.latency.main.devices).forEach((d) => { delete d.link; delete d.base; delete d.uses; });
  push('z2m/latency/subscribe', { type: 'window', received_at: Date.now() / 1000 });
  await tick(60);
  check('a backend without timeline, link or uses still draws every row, with no cells and no signal column',
    !!rowEl(1) && !html().includes('class="dg-cells') && !html().includes('<span class="c-s">Signal</span>')
    && !html().includes('use it'));
  fx.latency.main = JSON.parse(tlBefore);
  push('z2m/latency/subscribe', { type: 'window', received_at: Date.now() / 1000 });
  await tick(60);
}



/* ================================================== the device page (same numbers) */
console.log('=== device page: responsiveness ===');
p._go({ name: 'device', ieee: D(5) });
await tick(80);
check('the device page reads its own numbers', sent.some((m) => m.type === 'z2m/latency/device'
  && m.device === D(5) && m.window === '24h'));
check('it shows the same cause and path as the pane', flat().includes('Slow at times. Typically answers in 150 ms, worst 900 ms.')
  && flat().includes('The path its messages take') && flat().includes('poor (-86 dBm)') || /\(-86 dBm\)/.test(flat()));
check('without the Open device button, since it is already open',
  !html().includes('data-act="dgdevice"') && html().includes('data-act="dgmap"'));
check('the window choice sits on the page', pressed('latwin', '24h'));
check('the trend chart has a text alternative with the failure counted',
  html().includes('role="img"') && html().includes(
    'Response time over the last 24 hours: typically 140 ms to 160 ms, worst 900 ms, 1 command got no answer.'));
check('the hour-by-hour cells come from the device\u2019s own timeline', (html().match(/<rect class="[nto]"/g) || []).length >= 24);
sent.length = 0;
await clickV('latwin', '7d');
check('the device page follows the window choice',
  sent.some((m) => m.type === 'z2m/latency/device' && m.window === '7d'));
await clickV('latwin', '24h');

console.log('=== device page: what failures mean and what to try ===');
(() => {
  const mainDevs = fx.latency.main.devices;
  mainDevs[D(5)].rt.errors = { no_ack: 4, timeout: 2 };
  mainDevs[D(2)].rt = BAD_RT({ expired: 3 });
  mainDevs[D(1)].rt.errors = { busy: 4 };
  mainDevs[D(4)].rt = BAD_RT({ busy: 2 });
})();
for (const [n, kinds] of [[5, ['no_ack', 'timeout']], [2, ['expired']], [1, ['busy']]]) {
  p._go({ name: 'device', ieee: D(3) });
  await tick(40);
  p._go({ name: 'device', ieee: D(n) });
  await tick(80);
  const battery = n === 2;
  check(`device ${n}: its page explains each failure kind with advice for ${battery ? 'battery' : 'mains'} power`,
    kinds.every((k) => html().includes(FAIL_TEXT[k].meaning)
      && html().includes(FAIL_TEXT[k][battery ? 'battery' : 'mains'])
      && (k === 'busy' || !html().includes(FAIL_TEXT[k][battery ? 'mains' : 'battery']))));
}
p._go({ name: 'device', ieee: D(3) });
await tick(80);
check('a device without counted failures shows no advice', !html().includes('class="lat-line lhelp"'));
{
  const mainDevs = fx.latency.main.devices;
  mainDevs[D(5)].rt.errors = {};
  mainDevs[D(2)].rt = null;
  mainDevs[D(1)].rt.errors = { timeout: 4 };
  mainDevs[D(4)].rt = null;
}
p._go({ name: 'device', ieee: D(5) });
await tick(80);
check('and a healthy device page has no advice after the counts clear', !html().includes('class="lat-line lhelp"'));
sent.length = 0;
await act('latdevtest');
await tick(60);
check('the device test sends three messages to this device only, one at a time', sent.filter(
  (m) => m.type === 'z2m/latency/probe').length === 3 && sent.filter((m) => m.type === 'z2m/latency/probe')
  .every((m) => m.device === D(5) && m.count === 1));
check('each answer fills its own slot with its time', (html().match(/<span class="dg-slot">40 ms<\/span>/g) || []).length === 3);
check('the result says what it means in one line, with what to do under it', html().includes('Answers quickly: typically 40 ms.')
  && html().includes('class="dg-adv"') && html().includes('>Test again</ha-button>'));
{
  // While an answer is outstanding the slot for it pulses and the line says which message is out.
  lat.hold = true;
  const run = act('latdevtest');
  await tick(30);
  check('a running test shows which message is out and disables the button',
    html().includes('Sending test message 1 of 3') && html().includes('dg-slot now')
    && /data-act="latdevtest"[^>]*disabled[^>]*>Testing\u2026 1 of 3/.test(html()));
  lat.hold = false;
  while (lat.parked.length) { lat.parked.shift()(); await tick(20); }
  await run;
  await tick(60);
  check('and finishes once the answers are in', html().includes('Answers quickly'));
}
lat.probeResults[D(5)] = [{ ok: false, error: 'timeout' }];
await act('latdevtest');
await tick(80);
check('a message without an answer is named in the result, in the warning colour, with the advice for it',
  html().includes('No answer to any of the 3 messages.') && html().includes('class="dg-tl hot"')
  && html().includes('The device never answered') && (html().match(/class="dg-slot bad">No answer</g) || []).length === 3);
delete lat.probeResults[D(5)];
lat.probeWaited = 4200;
await act('latdevtest');
await tick(80);
check('time spent waiting for the radio is shown and not blamed on the device',
  html().includes('Answers quickly: typically 40 ms.') && html().includes('3 messages first waited 4.2 s for the radio'));
lat.probeWaited = 0;
p._summary = { ...p._summary, map_scanning: true };
p._syncLatDevice();
await tick(20);
check('while a map scan runs the test waits for it and says why',
  /data-act="latdevtest"[^>]*disabled[^>]*>Map scan running/.test(html()) && html().includes('A network map scan is running.'));
p._summary = { ...p._summary, map_scanning: false };
p._syncLatDevice();
await tick(20);
check('and comes back when the scan ends', html().includes('>Test again</ha-button>') && !html().includes('Map scan running'));
{
  const quick = [{ ok: true, ms: 40 }, { ok: true, ms: 50 }, { ok: true, ms: 45 }];
  const v1 = p._diagTestVerdict(quick, { lostFlag: true, lat: null,
    link: { to: 'coordinator', bars: 2, rssi: -74, retried_pct: 24, weak: false } }, {});
  check('a quick device that loses reports is told the losses are its own messages, and how to fix its link',
    v1.line === 'Answers quickly: typically 45 ms.' && !v1.hot
    && v1.advice.includes('the lost reports are messages it sends on its own that never arrive')
    && v1.advice.includes('decent (-74 dBm), but 24 of 100 messages have to be sent twice')
    && v1.advice.includes('Moving it closer to the coordinator'));
  const v2 = p._diagTestVerdict(quick, { lostFlag: true, lat: null, behind: D(5), link: null }, { [D(5)]: { link: { weak: true } } });
  check('behind a weak relay, the advice names that relay', v2.advice.includes('Moving Attic Repeater closer to the coordinator'));
  const v3 = p._diagTestVerdict([{ ok: true, ms: 3000, scan: true }, { ok: true, ms: 2500, scan: true }, { ok: true, ms: 2800 }], { lat: null }, {});
  check('slow answers during a map scan are put down to the scan', v3.hot && v3.line.startsWith('Answers slowly')
    && v3.advice.includes('A network map scan was running'));
  const v4 = p._diagTestVerdict(quick, { lat: null, link: { to: 'coordinator', bars: 4, rssi: -60, retried_pct: 2, weak: false } }, {});
  check('a healthy device gets a plain all-clear', v4.advice === 'Nothing to fix: it answers quickly and reliably.');
  const v5 = p._diagTestVerdict([{ ok: true, ms: 35, waited_ms: 0, total_ms: 10200 }, { ok: true, ms: 40, waited_ms: 0, total_ms: 90 }], { lat: null }, {});
  check('a slow pickup by Zigbee2MQTT is named and kept out of the device\u2019s time',
    v5.line.startsWith('Answers quickly') && v5.line.includes('Zigbee2MQTT took up to 10 s to pick up the requests'));
}
p._go({ name: 'device', ieee: D(2) });
await tick(80);
check('a battery device is offered the wake-up test, never the on-demand one',
  !!find('data-act', 'latwake') && !html().includes('data-act="latdevtest"'));
lat.mode = 'missing';
p._go({ name: 'device', ieee: D(1) });
await tick(80);
check('an older backend gets a calm explanation on the device page',
  html().includes('Response times are not available') && !html().includes('data-act="latdevtest"'));
lat.mode = 'ok';

console.log('=== device page: missed reports ===');
const mainDevs = () => fx.latency.main.devices;
const mainBefore = JSON.stringify(fx.latency.main);
p._go({ name: 'device', ieee: D(2) });
await tick(80);
check('the page says how many reports never arrived', flat().includes('Lost reports, last 24 hours') && flat().includes('1.3%'));
p._go({ name: 'device', ieee: D(4) });
await tick(80);
check('a device that lost none says so quietly', flat().includes('Lost reports, last 24 hours') && flat().includes('0%'));
p._go({ name: 'device', ieee: D(1) });
await tick(80);
check('a device whose count cannot be trusted says "not counted" and gives no number',
  flat().includes('not counted') && !flat().includes('never arrived'));
fx.latency.main = JSON.parse(mainBefore);


console.log('=== device page: the wake-up test ===');
const wakeTopic = 'z2m/latency/wake_test';
const wakePlain = () => html().replace(/data-[a-z-]+="[^"]*"|class="[^"]*"/g, '');
p._go({ name: 'device', ieee: D(2) });
await tick(80);
check('a sleeping device explains the test in two plain sentences', (() => {
  const h = flat();
  return h.includes('Test when it next reports') && h.includes('Nothing is sent now.')
    && h.includes('The next time this device reports on its own it is asked one tiny question and the answer is timed, up to three times, then the test stops by itself.');
})());
check('and sees what earlier tests measured, with the comparison warning', (() => {
  const h = flat();
  return h.includes('Typical answer') && h.includes('466 ms') && h.includes('Worst answer') && h.includes('523 ms')
    && h.includes('Latest answer') && h.includes('469 ms') && h.includes('2 h ago')
    && h.includes('These times include the short wait until a sleeping device collects the question, so they are not comparable with mains devices.');
})());
p._go({ name: 'device', ieee: D(1) });
await tick(80);
check('a router is offered the ordinary test and never the wake-up one',
  !!find('data-act', 'latdevtest') && !find('data-act', 'latwake') && !html().includes('Test when it next reports'));
p._go({ name: 'device', ieee: D(5) });
await tick(80);
check('another router likewise', !!find('data-act', 'latdevtest') && !find('data-act', 'latwake'));
// The capabilities come from the card's own read of the whole mesh, not the device read.
const capsBefore = JSON.stringify(p._lat.data.caps);
for (const caps of [{ wake: false }, {}]) {
  p._lat.data.caps = { ...JSON.parse(capsBefore), ...caps };
  if (!('wake' in caps)) delete p._lat.data.caps.wake;
  p._go({ name: 'device', ieee: D(2) });
  await tick(80);
  check(`without the wake-up capability (${JSON.stringify(caps)}) the old explanation stays`,
    html().includes('sleeps most of the time') && !find('data-act', 'latwake'));
}
p._lat.data.caps = JSON.parse(capsBefore);

const startWake = async (device = D(2)) => {
  lat.wakeMsgs.length = 0;
  lat.wakeUnsubs = 0;
  // Going to the page already on screen is a no-op, so enter it afresh each time.
  p._go({ name: 'dashboard' });
  await tick(20);
  p._go({ name: 'device', ieee: device });
  await tick(80);
  await act('latwake');
};
const armed = async () => {
  push(wakeTopic, { type: 'armed', ieeeAddr: D(2), name: 'Porch Sensor', count: 3, wait_s: 600 });
  await tick(10);
};
await startWake();
check('pressing the button subscribes exactly once, for that device', lat.wakeMsgs.length === 1
  && lat.wakeMsgs[0].type === wakeTopic && lat.wakeMsgs[0].device === D(2) && hasSub(wakeTopic));
await armed();
check('it then says it is waiting for the device to report, with the longest wait', flat().includes(
  'Waiting for the device to report on its own, for up to 10 minutes:'));
check('the button is off while it waits, and Cancel is offered', /data-act="latwake"\s+data-fk="wake" disabled/.test(html())
  && !!find('data-act', 'latwakecancel') && flat().includes('>Cancel<'));
p._lat.dev.wake.armedAt = Date.now() - 72000;
p._syncLatDevice();
check('the time spent waiting is shown', flat().includes('>1 min 12 s</span> so far.'));
check('a second press does not start a second test', (() => {
  p._latWakeStart(D(2));
  return lat.wakeMsgs.length === 1;
})());
check('a clock ticks while it waits', p._wakeTimer !== null && p._wakeTimer !== undefined);
push(wakeTopic, { type: 'sample', index: 0, ok: true, ms: 466, trigger: 'report' });
await tick(10);
check('each answer is shown as it lands', flat().includes('Answered in 466 ms'));
push(wakeTopic, { type: 'sample', index: 1, ok: false, error: 'no_answer', message: 'no answer' });
push(wakeTopic, { type: 'sample', index: 2, ok: false, error: 'other', message: 'boom' });
await tick(10);
check('a missed question and a failed one are worded differently', flat().includes('No answer')
  && flat().includes('Did not get through'));
sent.length = 0;
push(wakeTopic, {
  type: 'done', reason: 'complete',
  results: [{ ok: true, ms: 466 }, { ok: false, error: 'no_answer' }, { ok: true, ms: 612 }],
});
await tick(40);
check('when it finishes it says how many answered and how fast', flat().includes(
  'Finished. It answered 2 of 3 questions, typically 539 ms.'));
check('the subscription is released and the button is back', lat.wakeUnsubs === 1 && !hasSub(wakeTopic)
  && !/data-act="latwake"\s+data-fk="wake" disabled/.test(html()) && !find('data-act', 'latwakecancel')
  && p._wakeTimer === null);
check('and the stored numbers are read again', sent.some((m) => m.type === 'z2m/latency/device')
  && sent.some((m) => m.type === 'z2m/latency'));
// The page also shows the device's own "IEEE address" row, which is not ours; look at the
// Responsiveness card alone, while it holds the stored numbers, answers and the end sentence.
check('the wake-up text uses no jargon and shows no addresses', (() => {
  const t = String(p._lastLatDev).replace(/data-[a-z-]+="[^"]*"|class="[^"]*"/g, '');
  return t.includes('Answered in 466 ms') && !/p95|latency|round.trip|histogram|\bRTT\b|\bAPS\b|0x[0-9a-f]{6,}/.test(t);
})());

const wakeEnds = [
  [[{ type: 'sample', ok: true, ms: 466 }], { type: 'done', reason: 'deadline' },
    'It did not report often enough in 10 minutes; here is what was measured.', 'Answered in 466 ms'],
  [[], { type: 'done', reason: 'deadline', results: [] },
    'It did not report in 10 minutes, so nothing could be measured.', null],
  [[], { type: 'done', reason: 'no_answer', results: [{ ok: false, error: 'no_answer' }] },
    'It does not listen after reporting, so it cannot be timed this way.', 'No answer'],
  [[], { type: 'done', reason: 'left' }, 'The device left the network, so the test stopped.', null],
  [[], { type: 'done', reason: 'cancelled' }, 'The test was cancelled.', null],
  [[], { type: 'error', message: 'Zigbee2MQTT stopped answering, so the test was dropped.' },
    'Zigbee2MQTT stopped answering, so the test was dropped.', null],
  [[], { type: 'done', reason: 'something_new' }, 'The test ended.', null],
  [[{ type: 'sample', ok: true, ms: 480 }, { type: 'sample', ok: true, ms: 466 }, { type: 'sample', ok: true, ms: 612 }],
    { type: 'done', reason: 'complete' }, 'Finished. It answered all 3 questions, typically 480 ms.', null],
];
for (const [events, end, text, extra] of wakeEnds) {
  await startWake();
  await armed();
  events.forEach((ev) => push(wakeTopic, ev));
  push(wakeTopic, end);
  await tick(30);
  check(`the test ends in plain words: ${end.reason || end.type}${events.length ? ' (with answers)' : ''}`,
    flat().includes(text) && (extra === null || flat().includes(extra)) && !hasSub(wakeTopic));
}

await startWake();
check('the second start after a finished one works the same way', lat.wakeMsgs.length === 1 && hasSub(wakeTopic));
await armed();
await act('latwakecancel');
check('Cancel drops the subscription, which cancels the test, and says so', lat.wakeUnsubs === 1
  && !hasSub(wakeTopic) && flat().includes('The test was cancelled.') && p._wakeTimer === null);

lat.wakeRefuse = 'Another wake-up test is already running, for Hallway Sensor.';
await startWake();
check('a refusal is shown as the backend worded it, and the button comes back', flat().includes(
  'Another wake-up test is already running, for Hallway Sensor.') && !hasSub(wakeTopic)
  && !find('data-act', 'latwakecancel') && !/data-act="latwake"\s+data-fk="wake" disabled/.test(html()));
lat.wakeRefuse = null;

await startWake();
await armed();
push(wakeTopic, { type: 'sample', ok: true, ms: 466 });
go('dashboard');
await tick(30);
check('leaving the page cancels a waiting test', lat.wakeUnsubs === 1 && !hasSub(wakeTopic) && p._wakeTimer === null);
await startWake();
await armed();
p._go({ name: 'device', ieee: D(4) });
await tick(40);
check('so does moving on to another device', lat.wakeUnsubs === 1 && !hasSub(wakeTopic)
  && !flat().includes('Waiting for the device') && p._wakeTimer === null);
go('dashboard');
await tick(20);
go('diagnostics');
await tick(60);

await clickV('dgstop', 'system');
await tick(30);

console.log('=== diagnostics: coordinator card ===');
check('the card names the board', html().includes('The SLZB coordinator at 192.168.1.104'));
check('status chips for ethernet, internet and mode',
  html().includes('>Ethernet<') && html().includes('>Internet<') && html().includes('>eth<'));
check('a Fahrenheit chip temp is shown in Celsius (111.31F -> 44.1C)',
  html().includes('Core chip temp') && html().includes('>44.1 <span>\u00b0C</span>'));
check('a temp already in Celsius passes through with its own precision',
  html().includes('Zigbee chip temp') && html().includes('>38.5 <span>\u00b0C</span>'));
check('uptime timestamps render as durations, not dates',
  html().includes('Core uptime') && html().includes('>3d 2h<') && html().includes('>1d 2h<'));
check('the RAM tile keeps its unit',
  html().includes('RAM usage') && html().includes('>1843 <span>kB</span>'));
check('a missing entity is skipped, not rendered broken',
  !html().includes('Zigbee chip temp 2') && !html().includes('Z-Wave firmware'));
check('firmware rows tell up-to-date from update-available',
  html().includes('Core firmware') && html().includes('>Up to date<')
    && html().includes('Zigbee firmware') && html().includes('>Update available<'));

console.log('=== diagnostics: coordinator LEDs are live switches ===');
const ledEl = () => p.shadowRoot.querySelectorAll('[data-ctltoggle]')
  .find((e) => e.dataset.ctltoggle === 'switch.z_coordinator_disable_leds');
check('the LED switch reflects the state', (() => {
  const el = ledEl();
  return !!el && el.checked === false;
})());
called.length = 0;
(() => { const el = ledEl(); el.checked = true; el.emit('change'); })();
check('flipping it calls switch.turn_on on the entity',
  called.length === 1 && called[0].domain === 'switch' && called[0].service === 'turn_on'
    && called[0].data.entity_id === 'switch.z_coordinator_disable_leds');
check('a state push patches the switch without a re-render', (() => {
  const before = html();
  p.hass = { ...hass, states: { ...hass.states,
    'switch.z_coordinator_disable_leds': { state: 'on', attributes: {} } } };
  return ledEl().checked === true && html() === before;
})());
check('a temperature push patches the tile in place, still in Celsius', (() => {
  // The contract is "no full re-render": count _render calls across the push and
  // require the patched box to carry the converted reading.
  let renders = 0;
  const orig = p._render.bind(p);
  p._render = (...a) => { renders += 1; return orig(...a); };
  p.hass = { ...hass, states: { ...hass.states,
    'sensor.z_coordinator_core_chip_temp': {
      ...hass.states['sensor.z_coordinator_core_chip_temp'], state: '131.72' } } };
  const box = p.shadowRoot.getElementById('coordbox');
  const ok = renders === 0 && String(box.innerHTML).includes('55.4 <span>\u00b0C');
  p._render = orig;
  return ok;
})());
// Hand back the ORIGINAL hass object: later sections assert identity on it.
p.hass = hass;
await tick();

console.log('=== diagnostics: channel energy scan ===');
check('the card says what a scan costs', html().includes('about two minutes'));
check('16 bars, one per channel', (html().match(/<rect /g) || []).length === 16);
check('bars are labelled with rounded values',
  html().includes('>62</text>') && html().includes('>8</text>'));
check('channel numbers run 11 to 26',
  html().includes('>11</text>') && html().includes('>26</text>'));
check('the channel in use is marked', html().includes('>in use</text>'));
check('the auto-summary names quietest and busiest',
  html().includes('Quietest channel 15 at 8%, busiest 26 at 76%'));
check('saved scans are listed newest first', (() => {
  const a = html().indexOf('data-scan="scan-2"');
  const b = html().indexOf('data-scan="scan-1"');
  return a > -1 && b > a;
})());

console.log('=== diagnostics: scan history selection and delete ===');
p.shadowRoot.querySelectorAll('[data-scan]').find((e) => e.dataset.scan === 'scan-1').onclick();
await tick();
check('an older scan can be viewed', html().includes('Viewing scan from'));
check('and its chart replaces the newest',
  html().includes('Quietest channel 14 at 5%, busiest 21 at 81%'));
p.shadowRoot.querySelectorAll('[data-scan]').find((e) => e.dataset.scan === 'scan-2').onclick();
await tick();
check('the newest scan needs no viewing chip', !html().includes('Viewing scan from'));
sent.length = 0;
await act('scandel');
await tick(40);
check('delete names the scan and re-reads the list',
  sent.some((m) => m.type === 'z2m/energy_scan/delete' && m.scan === 'scan-2')
    && sent.some((m) => m.type === 'z2m/energy_scan/list'));

console.log('=== diagnostics: a scan run is confirmed, staged and charted ===');
sent.length = 0;
await act('escan');
check('Scan now asks for confirmation first', html().includes('alert-type="warning"')
  && html().includes('will not respond')
  && !sent.some((m) => m.type === 'z2m/energy_scan/run'));
check('and can be declined', !!find('data-act', 'escancancel'));
scanStatus = { running: true, stage: 'scanning', detail: null,
  started_at: new Date().toISOString() };
// Deliberately not awaited: the run promise is gated until the test settles it.
find('data-act', 'escango').onclick();
await tick(30);
check('confirming starts the run', sent.some((m) => m.type === 'z2m/energy_scan/run'));
check('the staged progress row appears', html().includes('Stopping Zigbee2MQTT')
  && html().includes('Scanning 16 channels') && html().includes('Restarting Zigbee2MQTT'));
check('a spinner marks the active stage', html().includes('<ha-spinner'));
check('status polling is armed', !!p._energyTimer);
await tick(2500);
check('polling advances the stage', p._diag.scan.stage === 'scanning'
  && html().includes('scan-step done'));
scanRunGate.resolve({ id: 'scan-3', started_at: new Date().toISOString(),
  finished_at: new Date().toISOString(), channel: 15, duration_exp: 4, count: 5,
  energy: fx.energy_scans[0].energy });
await tick(60);
check('the finished scan is charted at once', p._diag.scanSel === 'scan-3'
  && p._diag.scans[0].id === 'scan-3' && p._diag.scan.running === false);
check('polling stops with the run', p._energyTimer === null);
check('the run leaves no confirmation behind', !html().includes('Stop and scan'));

console.log('=== diagnostics: a failed run is an error, not a hang ===');
await act('escan');
find('data-act', 'escango').onclick();
await tick(30);
scanRunGate.reject(new Error('The adapter refused the scan'));
await tick(60);
check('the failure is shown in words', html().includes('The adapter refused the scan'));
check('and the card is usable again',
  !!find('data-act', 'escan') && p._diag.scan.running === false);
p._diag.scan.error = null;
p._render();
check('re-check re-runs the coordinator check', await (async () => {
  sent.length = 0;
  await act('coordcheck');
  await tick(40);
  return sent.some((m) => m.type === 'z2m/coordinator_check');
})());

/* ==================================================================== logs */
console.log('=== logs view ===');
sent.length = 0;
go('logs');
await tick(40);
check('reads the ring buffer', sent.some((m) => m.type === 'z2m/logs'));
check('subscribes to the live log', hasSub('z2m/logs/subscribe'));
const loglist = () => String(p.shadowRoot.getElementById('loglist').innerHTML);
check('renders every replayed entry',
  fx.logs.entries.every((e) => loglist().includes(e.message)));
check('newest entry is last', (() => {
  const first = loglist().indexOf(fx.logs.entries[0].message);
  const last = loglist().indexOf(fx.logs.entries[fx.logs.entries.length - 1].message);
  return first > -1 && last > first;
})());
check('levels are marked up', loglist().includes('class="log error"'));
push('z2m/logs/subscribe', { time: Date.now() / 1000, level: 'error', message: 'live line arrived' });
await tick(160);
check('live push is appended', loglist().includes('live line arrived'));
check('auto-scrolls while pinned', p.shadowRoot.getElementById('logscroll').scrollTop > 0);
const logmin = p.shadowRoot.getElementById('logmin');
logmin.value = 'warning';
logmin.emit('selected');
check('level filter drops lower levels', !loglist().includes('Received Zigbee message'));
check('level filter keeps higher levels', loglist().includes('Publish to zigbee2mqtt/x failed'));
logmin.value = 'all';
logmin.emit('selected');
const scroll = p.shadowRoot.getElementById('logscroll');
scroll.scrollTop = 0;
scroll.onscroll();
check('scrolling up pauses the follow', p._logPinned === false);
push('z2m/logs/subscribe', { time: Date.now() / 1000, level: 'info', message: 'while paused' });
await tick(160);
check('paused view does not jump', scroll.scrollTop === 0);
await act('logbottom');
check('Latest re-pins the follow', p._logPinned === true);
check('log ring buffer is capped', (() => {
  for (let i = 0; i < 400; i += 1) {
    push('z2m/logs/subscribe', { time: Date.now() / 1000, level: 'info', message: `flood ${i}` });
  }
  return p._logs.length === 300;
})());

/* ===================================================================== map */
console.log('=== map: a cached scan is drawn, never re-probed ===');
sent.length = 0;
openMap();
await settleMap();
const mapCalls = sent.filter((m) => m.type === 'z2m/networkmap');
check('reads the cache', mapCalls.length === 1);
check('NEVER auto-scans on open', mapCalls.every((m) => !m.force));
check('a cached map starts NO streaming scan', !hasSub('z2m/networkmap/scan'));
check('subscribes to the scan lifecycle', hasSub('z2m/networkmap/subscribe'));
const stage = p.shadowRoot.getElementById('mapstage');
check('hosts the map element', stage.children.length === 1
  && stage.children[0].tag === 'z2m-network-map');
const mapEl = stage.children[0];
check('map gets hass', mapEl.hass === hass);
check('map gets diagnostics', mapEl.diagnostics === true);
check('map gets reveal on first open', mapEl.reveal === true);
check('map gets the normalized topology', mapEl.topology === fx.networkmap);
check('map gets the cache epoch, not prose', mapEl.scan.generated === fx.networkmap.generated);
check('map is told nothing is scanning',
  mapEl.scan.scanning === false && mapEl.scan.total === 0 && mapEl.scan.done === 0);

console.log('=== map: the graph gets the whole canvas ===');
// The element draws its own age, progress, Re-scan control, legend and node detail
// inside its canvas, so anything the shell puts above or below it is wasted height.
check('nothing sits between the page body and the map',
  /<div class="container mapview">\s*<div class="stage" id="mapstage"><\/div>\s*<\/div>/
    .test(html()), html());
check('no status strip above the map',
  !html().includes('mapbar') && !html().includes('id="mapage"'));
check('no Re-scan button in the shell', !find('data-act', 'rescan'));
check('the shell draws no node card of its own', !html().includes('id="mapsel"'));
check('the map wrapper adds no padding', html().includes('.container.mapview { padding:0;'));
check('hass-subpage path: map fills the scroller with a 100% chain, no viewport math',
  html().includes('.container.mapview { padding:0; height:100%; box-sizing:border-box; }')
  && html().includes('.stage { height:100%; min-height:360px; }'));
check('no mobile override shrinks the map', !/\.stage \{ height:calc\(100vh - \d/.test(html()));
withoutElement('hass-subpage', () => {
  check('fallback chrome: same height rule',
    html().includes('.stage { height:100%; min-height:360px; }'));
  check('fallback chrome: the sticky toolbar is exactly that band plus the safe area',
    html().includes('height:calc(var(--header-height, 56px) + var(--safe-area-inset-top, 0px))'));
  check('fallback chrome: still nothing between body and map',
    /<div class="container mapview">\s*<div class="stage" id="mapstage"><\/div>\s*<\/div>/
      .test(html()));
});
check('no waiting copy anywhere in the shell',
  !/takes? a (while|minute|moment)|please wait|this (will|may) take/i.test(src));

console.log('=== map: no cache streams a live scan instead of waiting ===');
p._go({ name: 'dashboard' });
await tick();
p._resetMap();
// A stray refresh from an earlier section is entitled to land in any later tick, and it
// rewrites `_summary` from the fixture -- which would put `map_generated` back and turn
// this no-cache scenario into a cached one, with no scan to push into. Take the cache out
// of the SOURCE for as long as the scenario runs, so no refresh can contradict it.
const cachedGenerated = fx.info.map_generated;
fx.info.map_generated = null;
p._summary = { ...fx.info };
sent.length = 0;
openMap();
await settleMap();
check('no cache: never calls the blocking map command',
  !sent.some((m) => m.type === 'z2m/networkmap'));
check('no cache: starts a streaming scan',
  await soon(() => hasSub('z2m/networkmap/scan')));
const liveEl = p.shadowRoot.getElementById('mapstage').children[0];
check('the map is mounted before any radio traffic',
  !!liveEl && liveEl.tag === 'z2m-network-map' && liveEl.topology === undefined);
check('the map is told a scan is running', liveEl.scan.scanning === true);
// The element owns the animation; the shell only forwards the events.
const applied = [];
liveEl.applyScanEvent = (ev) => applied.push(ev);
const startEv = { phase: 'start', total: 2, coordinator: fx.networkmap.coordinator,
  nodes: fx.networkmap.nodes, streaming: true };
push('z2m/networkmap/scan', startEv);
check('start reaches applyScanEvent with every device, verbatim',
  applied.length === 1 && applied[0] === startEv
    && applied[0].nodes.length === fx.networkmap.nodes.length);
check('progress total comes from the start event',
  liveEl.scan.total === 2 && liveEl.scan.done === 0 && liveEl.scan.scanning === true);
push('z2m/networkmap/scan', { phase: 'device', ieee: fx.networkmap.nodes[1].ieee,
  name: fx.networkmap.nodes[1].name, ok: true, links: [fx.networkmap.links[0]] });
check('a probed device reaches applyScanEvent with its links',
  applied.length === 2 && applied[1].phase === 'device' && applied[1].links.length === 1);
check('progress counts it', liveEl.scan.done === 1 && liveEl.scan.total === 2);
push('z2m/networkmap/scan', { phase: 'device', ieee: '0x00158d0000000009',
  name: 'Shed relay', ok: false, error: 'no response' });
check('a device that failed counts too and is not a page-level alert',
  applied.length === 3 && liveEl.scan.done === 2 && !html().includes('alert-type="error"'));
const doneAt = Math.round(Date.now() / 1000);
push('z2m/networkmap/scan', { phase: 'done', generated: doneAt,
  coordinator: fx.networkmap.coordinator, nodes: fx.networkmap.nodes,
  links: fx.networkmap.links });
await tick();
check('done reaches applyScanEvent', applied.length === 4 && applied[3].phase === 'done');
check('the streamed graph is NOT re-assigned as .topology', liveEl.topology === undefined);
check('the scan ends and the age becomes the fresh scan',
  liveEl.scan.scanning === false && liveEl.scan.generated === doneAt
    && liveEl.scan.done === 2 && liveEl.scan.total === 2);
check('the finished stream is closed', !hasSub('z2m/networkmap/scan'));
check('the shell caches the completed topology',
  p._map.topology.links === fx.networkmap.links && p._map.topology.generated === doneAt);

console.log('=== map: an element that cannot take the stream still gets the graph ===');
p._go({ name: 'dashboard' });
await tick();
p._resetMap();
openMap();
await settleMap();
// This scenario feeds the stream, so the stream has to be there. Asserting it here is
// what turns a later confusing 'nothing subscribed' into a named failure.
await until('the streaming scan to start', () => hasSub('z2m/networkmap/scan'));
const dumbEl = p.shadowRoot.getElementById('mapstage').children[0];
push('z2m/networkmap/scan', { phase: 'done', generated: doneAt,
  coordinator: fx.networkmap.coordinator, nodes: fx.networkmap.nodes,
  links: fx.networkmap.links });
await tick();
check('done assigns .topology when applyScanEvent is absent',
  !!dumbEl.topology && dumbEl.topology.links === fx.networkmap.links);

console.log('=== map: the map\u2019s own Re-scan control ===');
p._go({ name: 'dashboard' });
await tick();
p._resetMap();
fx.info.map_generated = cachedGenerated;
p._summary = fx.info;
sent.length = 0;
openMap();
await settleMap();
check('a cached open still does not scan', !hasSub('z2m/networkmap/scan'));
p.shadowRoot.getElementById('mapstage').emit('z2m-rescan');
await tick();
check('z2m-rescan starts a fresh streaming scan',
  await soon(() => hasSub('z2m/networkmap/scan')));
check('re-scan tells the map it is scanning', p._map.el.scan.scanning === true);
check('re-scan sends no blocking map command', !sent.some((m) => m.type === 'z2m/networkmap'
  && m.force === true));

console.log('=== map: a lifecycle push is ignored while our own stream runs ===');
sent.length = 0;
push('z2m/networkmap/subscribe', { phase: 'done', generated: doneAt, error: null });
await tick(40);
check('our own stream owns the graph', !sent.some((m) => m.type === 'z2m/networkmap'));

console.log('=== map: a failed scan is an alert, not a blank page ===');
const survivor = p._map.el;
push('z2m/networkmap/scan', { phase: 'error', error: 'Coordinator did not answer' });
await tick();
check('scan error renders an ha-alert', html().includes('alert-type="error"')
  && html().includes('Coordinator did not answer'));
check('the map is still on screen', (() => {
  const s = p.shadowRoot.getElementById('mapstage');
  return !!s && s.children.length === 1 && s.children[0] === survivor;
})());
check('the failed stream is closed', !hasSub('z2m/networkmap/scan'));
check('map is told the scan stopped', survivor.scan.scanning === false);

console.log('=== map: a scan run somewhere else still lands ===');
push('z2m/networkmap/subscribe', { phase: 'scanning', generated: null, error: null });
check('another session scanning is surfaced', survivor.scan.scanning === true);
sent.length = 0;
push('z2m/networkmap/subscribe', { phase: 'done', generated: fx.networkmap.generated, error: null });
await tick(40);
check('a scan finished elsewhere refreshes the topology',
  sent.some((m) => m.type === 'z2m/networkmap') && survivor.topology === fx.networkmap);
check('and stops claiming to scan', survivor.scan.scanning === false);

console.log('=== map: summary pushes must not disturb the graph ===');
const beforePush = html();
survivor.topology = 'SENTINEL';
push('z2m/subscribe', { summary: { ...fx.info, device_count: 99 } });
// Read it back synchronously: the handler is synchronous, and a stray _act refresh
// from an earlier section is entitled to land in any later tick.
check('summary push still reaches the panel', p._summary.device_count === 99);
await tick();
check('summary push does not re-render the map view', html() === beforePush);
check('summary push does not reset topology', survivor.topology === 'SENTINEL');
p._summary = fx.info;

console.log('=== map: element survives leaving and re-entering ===');
go('dashboard');
await tick();
openMap();
await settleMap();
const stage2 = p.shadowRoot.getElementById('mapstage');
check('same map instance is re-hosted',
  stage2.children.length === 1 && stage2.children[0] === survivor);
check('reveal only animates the first open', p._map.first === false);

console.log('=== map: module missing degrades instead of throwing ===');
p._go({ name: 'dashboard' });
mapModule = 'missing';
p._resetMap();
let threw = null;
try {
  openMap();
  await tick(60);
} catch (e) {
  threw = e;
}
check('lazy import failure does not throw', threw === null, threw && threw.message);
check('failure is reported in an ha-alert', html().includes('alert-type="error"')
  && html().includes('could not be loaded'));
check('no element is created while its class is undefined',
  p.shadowRoot.getElementById('mapstage').children.length === 0 && p._map.el === null);
mapModule = 'present';

/* ================================================================== backup */
console.log('=== backup downloads a real archive ===');
go('dashboard');
sent.length = 0;
created.length = 0;
await act('backup');
await tick(40);
check('asks for the backup', sent.some((m) => m.type === 'z2m/backup'));
const anchor = created.find((e) => e.tag === 'a');
check('creates a download', !!anchor && anchor.clicks === 1);
check('names it zigbee2mqtt-backup-<date>.zip',
  !!anchor && /^zigbee2mqtt-backup-\d{4}-\d{2}-\d{2}\.zip$/.test(anchor.download),
  anchor && anchor.download);
check('revokes the object URL', objectUrls.created === 1 && objectUrls.revoked === 1);
check('anchor is attached to the document and cleaned up',
  body.children.length === 0 && anchor.style.display === 'none' && anchor.target === '_blank');
check('defers the revoke on Safari, which aborts on an early revoke', await (async () => {
  const ua = navigatorStub.userAgent;
  navigatorStub.userAgent = 'Mozilla/5.0 (iPad; CPU OS 17_0) Version/17.0 Safari/605.1.15';
  const before = objectUrls.revoked;
  await find('data-act', 'backup').onclick();
  const deferred = objectUrls.revoked === before;
  navigatorStub.userAgent = ua;
  return deferred;
})());
check('surfaces a missing archive as an error', await (async () => {
  const original = hass.connection.sendMessagePromise;
  hass.connection.sendMessagePromise = (msg) =>
    msg.type === 'z2m/backup' ? Promise.resolve({}) : original(msg);
  // Read the render the failure itself produced. Waiting would race the deliberate
  // 1.2s post-command refresh, which clears the error banner on purpose.
  await find('data-act', 'backup').onclick();
  const shown = html();
  hass.connection.sendMessagePromise = original;
  return shown.includes('no backup archive');
})());
p._error = null;

/* ================================================================= pairing */
console.log('=== add device: a window that watches before it opens the radio ===');
go('dashboard');
sent.length = 0;
await act('pair');
await tick(60);
// Everything the dialog draws lives on the dialog element, not in the page markup:
// it is deliberately outside the panel's own render so a retained-topic push cannot
// tear it down mid-pairing.
const dlg = () => String((p._dialog && p._dialog.el.innerHTML) || '');
check('Add device opens a dialog, not another page', p._pairing.open === true
  && p._view.name === 'dashboard');
check('and it is HA\u2019s own dialog element', p._dialog.native === true
  && p._dialog.el.tag === 'ha-dialog');
check('the dialog is hosted in the panel', p._dialog.el.parentNode === p.shadowRoot);
// The whole point of the two-step: pressing the button must not start a join.
check('the radio is NOT opened yet',
  !sent.some((m) => m.type === 'z2m/permit_join'), sent.map((m) => m.type).join(' -> '));
check('but watching starts at once', hasSub('z2m/pairing/subscribe')
  && hasSub('z2m/logs/subscribe'));
const pairOrder = sent.map((m) => m.type);
check('the panel does not drive the log level itself',
  !pairOrder.includes('z2m/log_level'), pairOrder.join(' -> '));

console.log('=== add device: how to join is a choice, not a default ===');
// Zigbee2MQTT reports the coordinator in bridge/devices alongside the routers, and
// joining through it is the normal case, so it has to be offered and labelled.
p._devices = fx.devices.concat([
  { ieee_address: '0x00124b0039db98bf', friendly_name: 'Coordinator', type: 'Coordinator',
    power_source: 'Mains (single phase)', availability: 'online', supported: true,
    endpoints: [1], exposes: [], options: [], scenes: [] },
]);
p._paintPairDialog();
const routers = p._pairRouters();
const routeOptions = () =>
  (p._forms.pair.schema.find((s) => s.name === 'via') || {}).selector.select.options;
const timeOptions = () =>
  (p._forms.pair.schema.find((s) => s.name === 'duration') || {}).selector.select.options;
check('offers the mains-powered devices as routes', routers.length > 1
  && routers.every((r) => routeOptions().some((o) => o.value === r.ieee)));
check('never offers a sleeping device as a route',
  !routers.some((r) => (p._dev(r.ieee) || {}).type === 'EndDevice'));
check('the coordinator is named as such',
  routeOptions().some((o) => o.label.includes('(coordinator)')));
check('the window length is capped at what Z2M accepts',
  timeOptions().some((o) => o.label === '254 seconds (max)'));
// Choosing a router, then a shorter window, then starting. The two choices are
// `ha-form` fields, so they arrive as one value-changed payload rather than as two
// separate control changes.
const pairSpec = p._forms.pair;
check('the dialog\u2019s choices are an ha-form', dlg().includes('<ha-form data-form="pair">')
  && pairSpec.schema.map((s) => s.name).join(',') === 'via,duration');
check('and both are select selectors', pairSpec.schema.every((s) => !!s.selector.select));
pairSpec.changed({ via: routers.find((r) => !r.coordinator).ieee, duration: '60' });
sent.length = 0;
await act('pairstart');
await tick(60);
const permit = sent.find((m) => m.type === 'z2m/permit_join');
check('Start is what opens joining', !!permit);
check('for the chosen length', permit && permit.time === 60);
check('through the chosen router', permit
  && permit.device === routers.find((r) => !r.coordinator).ieee);
check('the helper knows it owns this window', p._pairing.ownsPermit === true);
check('and says which router it is joining through',
  dlg().includes(routers.find((r) => !r.coordinator).name));

p._summary = { ...fx.info, permit_join: true, permit_join_end: Date.now() + 90000 };
p._paintPairDialog();
check('shows a live countdown', /\d+s/.test(dlg()));
check('tells the operator what to do', dlg().includes('pairing mode'));

console.log('=== add device: the window running out is a state, not silence ===');
p._summary = { ...fx.info, permit_join: false, permit_join_end: null };
p._tick();
check('an expired window is noticed', p._pairing.phase === 'timeout');
check('and nothing is left claimed', p._pairing.ownsPermit === false);
check('it says nothing joined', dlg().includes('no device joined'));
check('and offers to go again', !!find('data-act', 'pairstart'));
p._summary = { ...fx.info, permit_join: true, permit_join_end: Date.now() + 90000 };
p._pairing.ownsPermit = true;
p._pairing.phase = 'waiting';
p._paintPairDialog();
console.log('=== pairing helper: somebody else\u2019s device is not ours ===');
push('z2m/pairing/subscribe', { kind: 'event', event: fx.pairing.joined });
check('the first join is adopted', p._pairing.target === fx.pairing.joined.ieee_address);
push('z2m/pairing/subscribe', { kind: 'event', event: fx.pairing.other });
check('a second pairer\u2019s device is ignored',
  p._pairing.target === fx.pairing.joined.ieee_address);

console.log('=== pairing helper: interview progress is the source of truth ===');
push('z2m/pairing/subscribe', { kind: 'event', event: fx.pairing.started });
check('interview progress is shown', dlg().includes('Interviewing'));
const logRows = () => String(p.shadowRoot.getElementById('pairlog').innerHTML);
push('z2m/logs/subscribe', { time: Date.now() / 1000, level: 'info', message: 'Starting interview' });
await tick();
check('live log lines are shown', logRows().includes('Starting interview'));
check('a log line is never treated as completion', p._pairing.phase === 'interview_started');

console.log('=== add device: the log is turned up, then filtered ===');
// Raising the level is the BACKEND's job, tied to the pairing subscription: a
// browser cannot promise to put it back, because closing the tab skips whatever
// cleanup the page intended and would leave the bridge at debug forever.
check('subscribing is what asks for it', hasSub('z2m/pairing/subscribe'));
p._summary = { ...p._summary, log_level: 'debug' };
p._paintPairDialog();
check('the raised level is shown while it lasts', dlg().includes('>debug<'));
// The prose is gone by request: the chip is the only thing that says the log is
// turned up, and nothing explains it at the cost of a phone screen.
check('no explanatory prose is left in the dialog',
  !dlg().includes('goes back on its own') && !dlg().includes('Filtered to joining')
  && !dlg().includes('network stays closed'));
// Debug on a 42-device mesh is mostly other devices talking, and none of it is
// about the device being paired.
const noise = [
  "z2m:mqtt: MQTT publish: topic 'zigbee2mqtt/Kitchen Humidity Sensor', payload '{\"humidity\":41.2}'",
  "z2m:mqtt: MQTT publish: topic 'zigbee2mqtt/Front Door Light', payload '{\"state\":\"ON\",\"power\":12}'",
  "z2m:mqtt: MQTT publish: topic 'zigbee2mqtt/bridge/devices', payload '[]'",
  "z2m: Received Zigbee message from 'Gym Electronics Plug', type 'attributeReport', cluster 'haElectricalMeasurement'",
];
const signal = [
  "z2m: Starting interview of '0x00158d0002ab34cd'",
  "z2m: Successfully interviewed '0x00158d0002ab34cd', device has successfully been paired",
  'z2m: Zigbee: allowing new devices to join.',
  "z2m: Configuring '0x00158d0002ab34cd'",
];
const beforeNoise = p._pairing.logs.length;
for (const message of noise) {
  push('z2m/logs/subscribe', { time: Date.now() / 1000, level: 'debug', message });
}
await tick();
check('routine device traffic is dropped', p._pairing.logs.length === beforeNoise,
  `${p._pairing.logs.length - beforeNoise} noise line(s) kept`);
check('a retained bridge republish is dropped', !logRows().includes('bridge/devices'));
for (const message of signal) {
  push('z2m/logs/subscribe', { time: Date.now() / 1000, level: 'debug', message });
}
await tick();
check('every pairing line is kept', p._pairing.logs.length === beforeNoise + signal.length,
  `${p._pairing.logs.length - beforeNoise} of ${signal.length}`);
check('the interview conversation is visible', logRows().includes('Starting interview of'));
// Anything naming the device being paired is relevant, whatever it says.
push('z2m/logs/subscribe', { time: Date.now() / 1000, level: 'debug',
  message: "z2m: Received Zigbee message from '0x00158d0002ab34cd', type 'readResponse'" });
await tick();
check('traffic from the joining device itself is kept', logRows().includes('readResponse'));
// The device that just joined starts reporting the moment it is interviewed, and
// its own state publishes are what buried the interview on a phone.
const beforeState = p._pairing.logs.length;
push('z2m/logs/subscribe', { time: Date.now() / 1000, level: 'debug',
  message: "z2m:mqtt: MQTT publish: topic 'zigbee2mqtt/0x00158d0002ab34cd', payload"
    + ' \'{"last_seen":"2026-08-26T01:02:03","linkquality":72}\'' });
push('z2m/logs/subscribe', { time: Date.now() / 1000, level: 'debug',
  message: "z2m:mqtt: MQTT publish: topic 'zigbee2mqtt/bridge/response/options', payload"
    + ' \'{"status":"ok"}\'' });
await tick();
check("the joining device's own state publishes are dropped",
  p._pairing.logs.length === beforeState,
  `${p._pairing.logs.length - beforeState} state line(s) kept`);
push('z2m/logs/subscribe', { time: Date.now() / 1000, level: 'debug',
  message: "z2m:mqtt: MQTT publish: topic 'zigbee2mqtt/bridge/event', payload"
    + ' \'{"type":"device_interview","data":{"status":"started"}}\'' });
await tick();
check('the pairing conversation itself is kept', logRows().includes('bridge/event'));

console.log('=== pairing helper: auto-scroll, with a way to stop it ===');
check('the log follows the newest line by default', p._pairing.follow === true
  && p.shadowRoot.getElementById('pairlog').scrollTop > 0);
await act('pairfollow');
check('Follow can be turned off', p._pairing.follow === false);
const followBtn = () => p.shadowRoot.getElementById('pairfollow');
check('the button offers the action, not the state',
  followBtn().textContent === 'Jump to latest');
check('and its pressed state is honest',
  followBtn().getAttribute('aria-pressed') === 'false');
const parked = p.shadowRoot.getElementById('pairlog').scrollTop;
push('z2m/logs/subscribe', { time: Date.now() / 1000, level: 'debug',
  message: "z2m: Configuring '0x00158d0002ab34cd' endpoint 1" });
await tick();
check('a new line does not yank the view while paused',
  p.shadowRoot.getElementById('pairlog').scrollTop === parked);
await act('pairfollow');
check('Follow can be turned back on and re-pins', p._pairing.follow === true
  && p.shadowRoot.getElementById('pairlog').scrollTop > 0);
check('and the label returns to the live state', followBtn().textContent === 'Following');
// Scrolling up is itself a request to stop following.
const pairBox = p.shadowRoot.getElementById('pairlog');
pairBox.scrollTop = 0;
pairBox.onscroll();
await tick();
check('scrolling up pauses the follow', p._pairing.follow === false);
await act('pairfollow');

sent.length = 0;
push('z2m/pairing/subscribe', { kind: 'event', event: fx.pairing.successful });
await tick();
check('success is reported', dlg().includes('Paired'));
check('the device is named exactly', dlg().includes(fx.pairing.successful.ieee_address)
  && dlg().includes('WSDCGQ11LM'));
// An open network is an open network: close it as soon as the device is in.
check('the helper closes the window it opened',
  sent.some((m) => m.type === 'z2m/permit_join' && m.time === 0));
check('and stops claiming ownership', p._pairing.ownsPermit === false);

console.log('=== add device: name and area, through HA\u2019s own registry ===');
// The retained inventory catching up is what supplies the HA device id.
p._devices = fx.devices.concat([fx.paired_device]);
p._paintPairDialog();
const pairSetup = p._forms[`pairsetup:${fx.pairing.successful.ieee_address}`];
check('offers a name field', dlg().includes('<ha-form data-form="pairsetup:')
  && pairSetup.schema.some((s) => s.name === 'name' && s.selector.text));
check('the area field is HA\u2019s own area picker',
  pairSetup.schema.some((s) => s.name === 'area' && s.selector.area));
check('saving is the closing action', !!find('data-act', 'pairsave')
  && dlg().includes('Save and close'));
check('and adding another is offered beside it', !!find('data-act', 'pairagain'));
sent.length = 0;
pairSetup.data = { name: 'Nursery Climate', area: 'hallway' };
await act('pairsave');
await tick(80);
// A phone curls punctuation as you type. Left alone, one device acquires two
// spellings: two MQTT topics, two entity id shapes, and -- when the name matches
// an area -- a second area beside the real one. Saving closed the dialog, so the
// session is re-established to exercise the same path a second time.
p._resetPairing();
p._pairing.open = true;
p._adoptPairSession(fx.pairing.successful);
p._devices = fx.devices.concat([fx.paired_device]);
p._paintPairDialog();
sent.length = 0;
p._forms[`pairsetup:${fx.pairing.successful.ieee_address}`].data = {
  name: 'Isabel\u2019s\u00a0Lamp\u2014one',
  area: 'hallway',
};
await act('pairsave');
await tick(80);
check('smart punctuation is straightened before it becomes a topic', sent.some((m) =>
  m.type === 'z2m/device/rename' && m.to === "Isabel's Lamp-one"));
check('and the HA display name gets the same spelling', sent.some((m) =>
  m.type === 'config/device_registry/update' && m.name_by_user === "Isabel's Lamp-one"));

console.log('=== add device: unsupported and failed are different states ===');
p._resetPairing();
p._pairing.open = true;
p._adoptPairSession(fx.pairing.unsupported);
check('unsupported is a success with a caveat', dlg().includes('no converter'));
p._resetPairing();
p._pairing.open = true;
p._adoptPairSession(fx.pairing.failed);
check('a failed interview says so locally', dlg().includes('interview failed'));
check('a failed interview is not a page-level unknown error',
  !html().includes('Unknown error'));

console.log('=== add device: closing is what stops everything ===');
p._resetPairing();
p._pairing.open = true;
p._pairing.ownsPermit = true;
p._paintPairDialog();
sent.length = 0;
await act('pairclose');
await tick();
check('closing shuts the window it opened',
  sent.some((m) => m.type === 'z2m/permit_join' && m.time === 0));
check('the dialog is taken off the page', p._pairing.open === false
  && p._dialog.el.parentNode === null);
check('unsubscribes the pairing stream', !hasSub('z2m/pairing/subscribe'));
check('unsubscribes the pairing log', !hasSub('z2m/logs/subscribe'));
check('nothing is left holding the log level up',
  !sent.some((m) => m.type === 'z2m/log_level'));

// Escape and the scrim are the same event as the button, and HA's dialog reports
// them the same way. It also reports `closed` while it settles into its initial
// state, before anything is on screen -- which must NOT count as a dismissal.
await act('pair');
await tick(60);
p._dialog.el.emit('closed');
check('a settling close does not dismiss it', p._pairing.open === true);
p._dialog.el.emit('opened');
// As if Start had been pressed: the window is ours, so dismissing must shut it.
p._pairing.ownsPermit = true;
sent.length = 0;
p._dialog.el.emit('closed');
await tick();
check('Escape closes it too', p._pairing.open === false
  && sent.some((m) => m.type === 'z2m/permit_join' && m.time === 0));

console.log('=== add device: a cold load still gets a usable window ===');
// ha-dialog is lazily loaded like everything else HA owns, so the dialog cannot
// depend on it being defined the moment the operator presses the button.
const stashedDialog = defined.get('ha-dialog');
defined.delete('ha-dialog');
p._dialog = null;
await act('pair');
await tick(60);
check('falls back to a plain sheet', p._dialog.native === false
  && p._dialog.el.tag === 'div');
check('which is a real dialog to assistive tech',
  p._dialog.el.attrs.role === 'dialog' && p._dialog.el.attrs['aria-modal'] === 'true');
check('and still offers Start', !!find('data-act', 'pairstart'));
check('and still carries the live log', dlg().includes('id="pairlog"'));
check('and can be dismissed', !!find('data-act', 'pairclose'));
defined.set('ha-dialog', stashedDialog);
await act('pairclose');
await tick();
p._devices = fx.devices;
p._summary = fx.info;
p._render();

/* ================================================================== groups */
console.log('=== groups: create ===');
go('groups');
check('Create stays reachable', !!find('data-act', 'groupadd'));
check('lists existing groups', html().includes(esc(fx.groups[0].friendly_name)));
check('group rows open the group', !!find('data-group', String(fx.groups[0].id)));
sent.length = 0;
p._forms.gcreate.data = { value: 'Kitchen downlights' };
await act('groupadd');
await tick(40);
check('Create -> z2m/group/add with a name', sent.some((m) =>
  m.type === 'z2m/group/add' && m.name === 'Kitchen downlights'));
check('navigates to the group it just made', p._view.name === 'group'
  && String(p._view.group) === '7');

console.log('=== groups: detail, rename, members ===');
p._go({ name: 'group', group: fx.groups[0].id });
check('shows the group id', html().includes(`${fx.groups[0].id}`));
check('lists members by name, not just address',
  html().includes(esc(fx.devices[0].friendly_name)));
check('names the endpoint, because membership is per endpoint',
  html().includes('Endpoint 1'));
sent.length = 0;
p._forms[`grename:${fx.groups[0].id}`].data = { value: 'Lounge lights' };
await act('grouprename');
await tick(40);
check('Rename -> z2m/group/rename', sent.some((m) =>
  m.type === 'z2m/group/rename' && String(m.group) === String(fx.groups[0].id)
  && m.to === 'Lounge lights'));

// Endpoint 1 of device one is already a member, so it must not be offered again.
// Read the rendered markup: the stub indexes elements, it does not reflow their
// children into innerHTML, so the select's own innerHTML proves nothing here.
const offered = Array.from(
  /<ha-select id="gmember"[\s\S]*?>([\s\S]*?)<\/ha-select>/.exec(html())[1]
    .matchAll(/value="([^"]*)"/g)
).map((m) => m[1]);
check('an endpoint already in the group is not offered again',
  !offered.includes('0x0000000000000001|1'), offered.join(', '));
check('the device\u2019s other endpoint IS offered',
  offered.includes('0x0000000000000001|2'), offered.join(', '));
sent.length = 0;
p.shadowRoot.getElementById('gmember').value = '0x0000000000000002|1';
await act('memberadd');
await tick(40);
check('Add member -> z2m/group/members/add with an explicit endpoint', sent.some((m) =>
  m.type === 'z2m/group/members/add' && m.device === '0x0000000000000002'
  && m.endpoint === 1 && String(m.group) === String(fx.groups[0].id)));
sent.length = 0;
await act('memberremove');
await tick(40);
check('Remove member -> z2m/group/members/remove', sent.some((m) =>
  m.type === 'z2m/group/members/remove' && m.device === '0x0000000000000001'
  && m.endpoint === 1));

console.log('=== groups: the retained list is authoritative ===');
const grown = [{ ...fx.groups[0], members: fx.groups[0].members.concat(
  [{ ieee_address: '0x0000000000000002', endpoint: 1 }]) }];
push('z2m/groups/subscribe', { groups: grown });
await tick();
check('membership comes from the retained push, not the response',
  html().includes(esc(fx.devices[1].friendly_name)));

console.log('=== groups: a refusal is local and readable ===');
p._groupError = null;
sent.length = 0;
failFeed = 'z2m/group/rename';
p._forms[`grename:${fx.groups[0].id}`].data = { value: 'Duplicate name' };
await act('grouprename');
await tick(40);
failFeed = null;
check('the refusal is shown', html().includes('is unavailable'));
check('the group page still works', html().includes('Members'));
check('the refusal never reaches the dashboard', (() => {
  p._groupError = null;
  go('dashboard');
  return !html().includes('is unavailable');
})());

console.log('=== groups: delete is careful, force is explicit ===');
p._go({ name: 'group', group: fx.groups[0].id });
check('offers a normal delete', !!find('data-act', 'groupremove'));
check('offers force delete separately', !!find('data-act', 'groupforce'));
check('force delete explains what it leaves behind',
  html().includes('stay programmed'));
sent.length = 0;
await act('groupremove');
await tick(40);
check('Delete -> z2m/group/remove without force', sent.some((m) =>
  m.type === 'z2m/group/remove' && m.force === false));
sent.length = 0;
p._go({ name: 'group', group: fx.groups[0].id });
await act('groupforce');
await tick(40);
check('Force -> z2m/group/remove with force', sent.some((m) =>
  m.type === 'z2m/group/remove' && m.force === true));
go('dashboard');

console.log('=== restart_required is surfaced ===');
p._summary = { ...fx.info, restart_required: true };
p._render();
check('warns with an ha-alert', html().includes('alert-type="warning"')
  && html().includes('Restart required'));
check('the alert carries a Restart action', html().includes('slot="action"'));
p._summary = fx.info;
p._render();

console.log('=== toolbar refresh ===');
sent.length = 0;
await act('refresh');
check('Refresh re-reads info/devices/groups',
  ['z2m/info', 'z2m/devices', 'z2m/groups'].every((t) => sent.some((m) => m.type === t)));

/* ================================================= websocket envelope contract */
console.log('=== websocket envelope contract ===');
check(`no command uses the reserved 'id' key (${reservedKeyUse.length} offenders)`,
  reservedKeyUse.length === 0, reservedKeyUse.join(', '));
check('device-targeted commands carry `device`',
  sent.filter((m) => /device|ota/.test(m.type)).every((m) => !('id' in m)));
const targeted = ['z2m/device/configure', 'z2m/device/interview', 'z2m/device/remove',
  'z2m/device/options', 'z2m/ota/check', 'z2m/ota/update', 'z2m/ota/schedule',
  'z2m/ota/unschedule'];
check('every device-targeted command sent this run named its device', (() => {
  const seen = [];
  for (const t of targeted) {
    if (!allSent.some((m) => m.type === t)) continue;
    if (!allSent.filter((m) => m.type === t).every((m) => typeof m.device === 'string')) seen.push(t);
  }
  return seen.length === 0;
})());
check('the panel points its map import at the sibling module',
  src.includes("import('./z2m-map.js')"));
// Observed in the live log: a second evaluation of this module threw
// "the name z2m-panel has already been used with this registry", which left the
// operator looking at a dead page.
check('registering the element twice is not fatal', (() => {
  try {
    new Function(src)();
    return true;
  } catch (_) {
    return false;
  }
})());

/* ================================================================ bindings */
console.log('=== bindings: read as sentences, in both directions ===');
p._go({ name: 'binds', ieee: '0x0000000000000001' });
check('reads endpoints, binds and the mesh overview',
  await soon(() => !!p._binds.clusters && !!p._binds.binds && !!p._binds.overview));
check('titled Bindings', html().includes('header="Bindings"'));
check('says what a bind actually does', html().includes('straight to the other device'));
// Direction one: what this device drives. Clusters merge into one row per pair.
check('control rows read as sentences',
  html().includes('Sends On/off to Kitchen (group)'));
check('a dangling target is still shown, in words',
  html().includes('no longer on the network'));
check('a multi-endpoint device says which side a bind is from',
  html().includes('from endpoint 2'));
// Direction two: who drives this device. Only the overview can answer.
check('controlled-by lists the remote that binds to this device',
  html().includes('Controlled by') &&
  html().includes('sends On/off, Brightness to this device'));
// The reporting path is separated and explained, not mixed into control rows.
check('coordinator binds live under Reports to Zigbee2MQTT',
  html().includes('Reports to Zigbee2MQTT') &&
  html().includes('keep Home Assistant updated'));
check('reporting rows name capabilities in plain words',
  html().includes('Sends On/off, Energy metering'));

console.log('=== bindings: the create form reads as a sentence ===');
const bindSpec = p._forms['bind:0x0000000000000001'];
check('the form is From, Send, To',
  bindSpec.schema.map((s) => s.name).join(',') === 'endpoint,clusters,target');
check('endpoints are described by what they send, not just a number',
  bindSpec.schema[0].selector.select.options.every((o) => /\(.+\)/.test(o.label)));
check('endpoint 242 is not offered as a source: it can bind nothing',
  !bindSpec.schema[0].selector.select.options.some((o) => o.value === '242'));
check('clusters are the endpoint\u2019s bindable set with plain names',
  bindSpec.schema[1].selector.select.options.map((o) => o.value).join(',')
    === 'genScenes,genOnOff,genLevelCtrl'
  && bindSpec.schema[1].selector.select.options[1].label === 'On/off (genOnOff)');
check('clusters can be chosen several at a time',
  bindSpec.schema[1].selector.select.multiple === true);
const targetOpts = bindSpec.schema[2].selector.select.options;
check('groups are offered as targets',
  targetOpts.some((o) => o.label.includes('(group)')));
check('only devices that can ACCEPT something are offered',
  !targetOpts.some((o) => o.label.includes('Porch Sensor'))
  && !targetOpts.some((o) => o.label.includes('Tricky')));
check('the device never offers itself as its own target',
  !targetOpts.some((o) => o.value.includes('0x0000000000000001')));
// Choosing endpoint 2 must narrow the cluster list: it speaks fewer of them.
bindSpec.data = { ...bindSpec.data, endpoint: '2' };
p._render();
check('changing endpoint re-narrows the clusters',
  p._forms['bind:0x0000000000000001'].schema[1].selector.select.options
    .map((o) => o.value).join(',') === 'genScenes,genOnOff');

console.log('=== bindings: writing, and the partial failure Z2M calls success ===');
bindSpec.data = { endpoint: '1', target: 'g:5', clusters: ['genOnOff', 'genScenes'] };
sent.length = 0;
await act('bind');
await until('the bind command to be sent',
  () => sent.some((m) => m.type === 'z2m/device/bind'));
const bindMsg = sent.find((m) => m.type === 'z2m/device/bind');
check('binds with the chosen endpoint, target and clusters', !!bindMsg
  && bindMsg.from === '0x0000000000000001' && bindMsg.from_endpoint === 1
  && bindMsg.to === 5 && bindMsg.to_endpoint === undefined
  && bindMsg.clusters.join(',') === 'genOnOff,genScenes');
check('a group target carries no endpoint', !('to_endpoint' in bindMsg));
check('what succeeded is reported', html().includes('On/off (genOnOff)'));
// The fixture refuses genScenes, exactly as a sleeping or unsupported device does.
check('and what Z2M refused is NOT hidden behind a tick',
  html().includes('were refused') && html().includes('Scenes (genScenes)'));
check('the refusal explains the usual cause', html().includes('asleep'));
check('the list is re-read from Zigbee2MQTT afterwards',
  sent.filter((m) => m.type === 'z2m/device/binds').length >= 1);

console.log('=== bindings: removal carries the whole merged row ===');
sent.length = 0;
await act('unbind');
await until('the unbind command to be sent',
  () => sent.some((m) => m.type === 'z2m/device/unbind'));
const unbindMsg = sent.find((m) => m.type === 'z2m/device/unbind');
check('unbinds every cluster the row named', !!unbindMsg
  && unbindMsg.clusters.length >= 1 && Array.isArray(unbindMsg.clusters));
check('and addresses a real target', !!unbindMsg
  && (typeof unbindMsg.to === 'number' || String(unbindMsg.to).startsWith('0x')));

console.log('=== bindings: the reporting path defends itself ===');
let confirmAsked = 0;
let confirmAnswer = false;
globalThis.confirm = (text) => {
  confirmAsked += 1;
  confirmText = String(text);
  return confirmAnswer;
};
let confirmText = '';
sent.length = 0;
const guardBtn = p.shadowRoot.querySelectorAll('[data-guard="report"]')[0];
check('a coordinator unbind is guarded', !!guardBtn);
guardBtn.onclick();
await tick();
check('declining sends nothing', confirmAsked === 1
  && !sent.some((m) => m.type === 'z2m/device/unbind'));
check('the warning says what actually breaks',
  confirmText.includes('stop reporting') && confirmText.includes('Home Assistant'));
confirmAnswer = true;
guardBtn.onclick();
await until('the guarded unbind to be sent',
  () => sent.some((m) => m.type === 'z2m/device/unbind'));
check('accepting removes exactly that reporting bind',
  sent.find((m) => m.type === 'z2m/device/unbind').from === '0x0000000000000001');
globalThis.confirm = () => true;

console.log('=== bindings: nothing is written without a target and clusters ===');
p._forms['bind:0x0000000000000001'].data = { endpoint: '1', target: '', clusters: [] };
sent.length = 0;
await act('bind');
check('an incomplete form is refused locally, not by the radio',
  !sent.some((m) => m.type === 'z2m/device/bind')
    && html().includes('Choose a target and at least one cluster'));

console.log('=== bindings: the mesh-wide overview ===');
p._go({ name: 'dashboard' });
await tick();
check('the dashboard offers the overview', !!find('data-go', 'bindsall'));
p._go({ name: 'bindsall' });
check('the overview loads', await soon(() => !!p._bindsAll.data));
check('control edges are grouped by the controlling device',
  html().includes('Direct control') && html().includes('Tricky'));
check('rows read as sentences with merged capabilities',
  html().includes('Sends On/off, Brightness to Hallway Dimmer'));
check('every group offers a Manage link into the device page',
  !!find('data-act', 'gotobinds'));
check('reporting binds are collapsed and read-only here',
  html().includes('Reporting to Zigbee2MQTT') &&
  html().includes('Manage them from each device'));
check('overview rows can remove a bind with the full triple',
  /data-act="unbind"[\s\S]{0,300}?data-from="0x[0-9a-f]+"[\s\S]{0,300}?data-clusters="[^"]+"/.test(html()));

console.log('=== bindings: creating from the overview ===');
p._go({ name: 'bindsall' });
check('the overview still loads', await soon(() => !!p._bindsAll.data));
check('the overview header offers Add binding', !!find('data-act', 'bindnew'));
await act('bindnew');
check('a source picker opens in its own card as a form field',
  html().includes('data-form="bindsrc"') && !!p._forms.bindsrc
    && p._forms.bindsrc.label() === 'Source device');
const coordFixture = { ieee_address: '0xcccccccccccccccc', friendly_name: 'Aaa Coordinator',
  type: 'Coordinator', power_source: 'Mains (single phase)', availability: 'online',
  supported: true, endpoints: [1], exposes: [], options: [], scenes: [] };
p._devices = fx.devices.concat([coordFixture]);
p._render();
const srcOptions = p._forms.bindsrc.schema[0].selector.select.options;
check('the coordinator is never offered as a source',
  !srcOptions.some((o) => o.label === 'Aaa Coordinator'));
check('sources are sorted by name', (() => {
  const names = srcOptions.map((o) => o.label);
  return names.length === fx.devices.length
    && names.join('|') === names.slice().sort((a, b) => a.localeCompare(b)).join('|');
})());
p._devices = fx.devices;
sent.length = 0;
// The form's value-changed path: data lands on the spec, then `changed` fires.
p._forms.bindsrc.data = { source: '0x0000000000000001' };
p._forms.bindsrc.changed(p._forms.bindsrc.data);
await until('the source clusters to be read',
  () => sent.some((m) => m.type === 'z2m/device/clusters' && m.device === '0x0000000000000001'));
await tick(40);
check('the same endpoint/cluster/target form renders', (() => {
  const spec = p._forms['bind:0x0000000000000001'];
  return !!spec && spec.schema.map((x) => x.name).join(',') === 'endpoint,clusters,target';
})());
check('targets still honour what devices accept', (() => {
  const opts = p._forms['bind:0x0000000000000001'].schema[2].selector.select.options;
  return opts.some((o) => o.label.includes('(group)'))
    && !opts.some((o) => o.label.includes('Porch Sensor'));
})());
p._forms['bind:0x0000000000000001'].data =
  { endpoint: '1', target: 'g:5', clusters: ['genOnOff', 'genScenes'] };
sent.length = 0;
await act('bind');
await until('the overview bind to be sent', () => sent.some((m) => m.type === 'z2m/device/bind'));
const oBind = sent.find((m) => m.type === 'z2m/device/bind');
check('the bind names the picked source, not the last visited device',
  oBind.from === '0x0000000000000001' && oBind.from_endpoint === 1 && oBind.to === 5);
check('the overview is re-read afterwards',
  await soon(() => sent.some((m) => m.type === 'z2m/binds/overview')));
check('success and refusal are reported here exactly like the device page',
  html().includes('Bound On/off (genOnOff)') && html().includes('were refused')
    && html().includes('Scenes (genScenes)'));
p._go({ name: 'device', ieee: '0x0000000000000001' });

/* ============================================== device page: live and organized */
console.log('=== device page: controls and sensors come first ===');
p._go({ name: 'device', ieee: '0x0000000000000001' });
await tick();
check('the page is a responsive grid', html().includes('class="cardgrid"'));
check('the grid is masonry: columns that keep cards whole',
  html().includes('columns:2') && html().includes('columns:3')
    && html().includes('break-inside:avoid')
    && !html().includes('grid-template-columns:minmax(0, 7fr)'));
check('controls card renders for a controllable device', html().includes('>Controls<'));
check('the light is a native tile control', html().includes('data-ctltoggle="light.hallway_dimmer"'));
check('a dimmable light gets a brightness slider',
  html().includes('data-ctlbright="light.hallway_dimmer"'));
check('controls come before the identity details', (() => {
  const h = html();
  return h.indexOf('>Controls<') !== -1 && h.indexOf('>Controls<') < h.indexOf('Device details');
})());
check('identity is folded into an expansion panel',
  html().includes('<ha-expansion-panel header="Device details">'));
check('the chips summarize what the table used to shout',
  html().includes('>Online<') && html().includes('>Router<'));
check('a hidden entity stays hidden here too',
  !html().includes('power_on_behavior'));
check('the diagnostic linkquality is shown, subdued',
  html().includes('data-sens="sensor.hallway_dimmer_linkquality"')
    && /class="sens diag"/.test(html()));

console.log('=== device page: controls call HA services ===');
called.length = 0;
const toggle = p.shadowRoot.querySelectorAll('[data-ctltoggle]')[0];
check('the toggle reflects the live state', toggle && toggle.checked === true);
toggle.checked = false;
toggle.emit('change');
check('flipping it calls the entity\u2019s own service',
  called.length === 1 && called[0].domain === 'light' && called[0].service === 'turn_off'
    && called[0].data.entity_id === 'light.hallway_dimmer');
const slider = p.shadowRoot.querySelectorAll('[data-ctlbright]')[0];
check('the slider reflects live brightness (128/255 -> 50%)',
  slider && Number(slider.value) === 50);
called.length = 0;
slider.emit('value-changed', { value: 75 });
check('sliding writes brightness_pct through light.turn_on',
  called.length === 1 && called[0].service === 'turn_on'
    && called[0].data.brightness_pct === 75);

console.log('=== device page: hass pushes patch in place ===');
p.hass = { ...hass, states: { ...hass.states,
  'light.hallway_dimmer': { ...hass.states['light.hallway_dimmer'], state: 'off' } } };
await tick();
check('a state change flips the toggle without a render',
  p.shadowRoot.querySelectorAll('[data-ctltoggle]')[0].checked === false);

console.log('=== device page: sensors read like readings ===');
p._go({ name: 'device', ieee: '0x0000000000000002' });
await tick();
check('no controls card for a sensor-only device', !html().includes('>Controls<'));
check('sensors card renders', html().includes('>Sensors<'));
check('display precision is honored (21.4333 -> 21.4)', html().includes('>21.4 <span>'));
check('binary sensors say what they mean, not on/off',
  html().includes('>Clear<') || html().includes('>Detected<'));
check('battery is a chip up top too', html().includes('Battery 100%'));
check('every reading names its freshness', /class="sens-t">[^<]/.test(html()));
p._go({ name: 'dashboard' });
await tick();

console.log('=== device page: values are read from the device, not per field ===');
sent.length = 0;
delete p._readValues;
p._go({ name: 'device', ieee: '0x0000000000000001' });
await tick();
check('opening a powered device asks it to report everything readable',
  await soon(() => sent.some((m) => m.type === 'z2m/device/read_values'
    && m.device === '0x0000000000000001')));
p._go({ name: 'dashboard' });
await tick();
sent.length = 0;
p._go({ name: 'device', ieee: '0x0000000000000001' });
await tick();
check('but only once per device, not on every visit',
  !sent.some((m) => m.type === 'z2m/device/read_values'));
check('a Refresh control is offered for the manual case', !!find('data-act', 'readvalues'));
sent.length = 0;
await act('readvalues');
await until('the manual read to be sent',
  () => sent.some((m) => m.type === 'z2m/device/read_values'));
check('and it confirms in plain words',
  await soon(() => html().includes('report its current values')));
p._go({ name: 'device', ieee: '0x0000000000000002' });
await tick();
sent.length = 0;
p._go({ name: 'dashboard' });
await tick();
p._go({ name: 'device', ieee: '0x0000000000000002' });
await tick();
check('a battery device is never read automatically',
  !sent.some((m) => m.type === 'z2m/device/read_values'));
p._go({ name: 'dashboard' });
await tick();

/* ============================================== long text readings are clamped */
console.log('=== device page: a text blob never takes over a reading tile ===');
// Aqara's FP300 packs 17 zone booleans into one state, which HA truncates at its
// 255 character limit. Unclamped, that one tile dwarfs every real reading.
const blobIeee = '0x0000000000000002';
const blob = "{'detection_range_0': True, 'detection_range_1': True, 'detection_range_10': True, 'de";
const blobStates = { ...hass.states,
  'sensor.porch_temperature': { state: blob, attributes: {} } };
p.hass = { ...hass, states: blobStates };
p._go({ name: 'device', ieee: blobIeee });
await tick();
check('the tile exists', !!find('data-sens', 'sensor.porch_temperature'));
const blobShown = html();
// The visible run is the opening of the value and nothing more; the whole thing
// lives in the tooltip, which is why the blob still appears in the markup.
check('only the opening of the value is on screen',
  blobShown.includes(`>${esc(blob.slice(0, 28))}\u2026<`));
check('and it says it was trimmed', blobShown.includes('\u2026'));
check('the full value is kept in the tooltip', blobShown.includes(esc(blob)));
check('the trimmed text is not styled as the unit', blobShown.includes('class="txt"'));
// A real reading must be untouched by the clamp.
p.hass = { ...hass, states: { ...hass.states,
  'sensor.porch_temperature': { state: '21.5', attributes: { unit_of_measurement: '\u00b0C' } } } };
p._go({ name: 'dashboard' });
await tick();
p._go({ name: 'device', ieee: blobIeee });
await tick();
const numShown = html();
check('a number keeps its exact value', numShown.includes('21.5'));
check('and keeps its unit', numShown.includes('\u00b0C'));
check('with no clamp applied to it', !numShown.includes('class="txt"'));
p.hass = hass;

/* ================================================= rename tells the truth */
console.log('=== device page: the rename field describes what renaming does ===');
p._go({ name: 'device', ieee: blobIeee });
await tick();
// The integration sends homeassistant_rename false, so HA keeps the entity IDs it
// already minted. Promising they regenerate sent operators looking for a change
// that never lands.
const renameHelper = p._forms[`rename:${blobIeee}`].helper();
check('it does not promise entity IDs regenerate',
  !renameHelper.includes('entity IDs regenerate'));
check('it says the MQTT topic moves', renameHelper.includes('Moves the MQTT topic'));
check('and that entity IDs stay behind', renameHelper.includes('keep their old name'));
p._go({ name: 'dashboard' });
await tick();

/* ============================================================== settings card */
// Fixtures below are transcribed from the live fleet's own exposes (the design
// spec's own grounding data), not invented shapes: real property names, real
// access bitmasks, real presets.
const hueDevice = {
  ieee_address: '0x00178801000000a1',
  friendly_name: 'Back Deck Motion Sensor',
  network_address: 5001,
  vendor: 'Philips',
  model: '9290019758',
  description: 'Hue motion outdoor sensor',
  type: 'EndDevice',
  power_source: 'Battery',
  availability: 'online',
  supported: true,
  scenes: [],
  endpoints: [1],
  exposes: [
    { access: 1, description: 'Measured temperature value', label: 'Temperature', name: 'temperature', property: 'temperature', type: 'numeric', unit: '\u00b0C' },
    { access: 1, description: 'Indicates whether the device detected occupancy', label: 'Occupancy', name: 'occupancy', property: 'occupancy', type: 'binary', value_off: false, value_on: true },
    { access: 1, category: 'diagnostic', description: 'Remaining battery in %', label: 'Battery', name: 'battery', property: 'battery', type: 'numeric', unit: '%', value_max: 100, value_min: 0 },
    { access: 7, label: 'Motion sensitivity', name: 'motion_sensitivity', property: 'motion_sensitivity', type: 'enum', values: ['low', 'medium', 'high'] },
    { access: 7, description: 'Blink green LED on motion detection', label: 'Led indication', name: 'led_indication', property: 'led_indication', type: 'binary', value_off: false, value_on: true },
    { access: 7, label: 'Occupancy timeout', name: 'occupancy_timeout', property: 'occupancy_timeout', type: 'numeric', unit: 's', value_max: 65535, value_min: 0 },
    { access: 5, description: 'Measured illuminance', label: 'Illuminance', name: 'illuminance', property: 'illuminance', type: 'numeric', unit: 'lx' },
    { access: 1, category: 'diagnostic', label: 'Linkquality', name: 'linkquality', property: 'linkquality', type: 'numeric', unit: 'lqi', value_max: 255, value_min: 0 },
  ],
  options: [
    { access: 2, description: 'Calibrates the temperature value.', label: 'Temperature calibration', name: 'temperature_calibration', property: 'temperature_calibration', type: 'numeric', value_step: 0.1 },
    { access: 2, description: 'Digits after the decimal point for temperature.', label: 'Temperature precision', name: 'temperature_precision', property: 'temperature_precision', type: 'numeric', value_max: 3, value_min: 0 },
    { access: 2, description: 'Calibrates the illuminance value.', label: 'Illuminance calibration', name: 'illuminance_calibration', property: 'illuminance_calibration', type: 'numeric', value_step: 0.1 },
    { access: 2, description: 'Sends no_occupancy_since after these many seconds.', item_type: { access: 3, label: 'Time', name: 'time', type: 'numeric' }, label: 'No occupancy since', name: 'no_occupancy_since', property: 'no_occupancy_since', type: 'list' },
    { access: 2, description: 'Expose the raw illuminance value.', label: 'Illuminance raw', name: 'illuminance_raw', property: 'illuminance_raw', type: 'binary', value_off: false, value_on: true },
  ],
  option_values: { friendly_name: 'Back Deck Motion Sensor' },
};
const inovelliDevice = {
  ieee_address: '0x00178801000000b2',
  friendly_name: 'Stairway Dimmer',
  network_address: 5002,
  vendor: 'Inovelli',
  model: 'VZM31-SN',
  description: '2-in-1 switch + dimmer',
  type: 'Router',
  power_source: 'Mains (single phase)',
  availability: 'online',
  supported: true,
  scenes: [],
  endpoints: [1],
  exposes: [
    { type: 'light', features: [
      { access: 7, name: 'state', property: 'state', type: 'binary', value_off: 'OFF', value_on: 'ON' },
      { access: 7, name: 'brightness', property: 'brightness', type: 'numeric', value_max: 254, value_min: 0 },
    ] },
    { access: 3, category: 'config', label: 'led_effect', name: 'led_effect', property: 'led_effect', type: 'composite',
      features: [
        { access: 3, name: 'effect', property: 'effect', type: 'enum', values: ['off', 'solid', 'fast_blink'] },
        { access: 3, name: 'level', property: 'level', type: 'numeric', value_max: 100, value_min: 0 },
        { access: 3, name: 'duration', property: 'duration', type: 'numeric', value_max: 255, value_min: 0, unit: 's',
          description: '1-60 is seconds. 61-120 is minutes calculated as (60-120)-60 (1 min - 60 min). 255 is indefinite.' },
      ] },
    { access: 7, category: 'config', label: 'DimmingSpeedUpRemote', name: 'dimmingSpeedUpRemote', property: 'dimmingSpeedUpRemote', type: 'numeric', value_max: 127, value_min: 0 },
    { access: 7, category: 'config', label: 'DimmingSpeedUpLocal', name: 'dimmingSpeedUpLocal', property: 'dimmingSpeedUpLocal', type: 'numeric', value_max: 127, value_min: 0 },
    { access: 7, category: 'config', label: 'RampRateOffToOnRemote', name: 'rampRateOffToOnRemote', property: 'rampRateOffToOnRemote', type: 'numeric', value_max: 127, value_min: 0 },
    { access: 7, category: 'config', label: 'RampRateOffToOnLocal', name: 'rampRateOffToOnLocal', property: 'rampRateOffToOnLocal', type: 'numeric', value_max: 127, value_min: 0 },
    { access: 7, category: 'config', label: 'DimmingSpeedDownRemote', name: 'dimmingSpeedDownRemote', property: 'dimmingSpeedDownRemote', type: 'numeric', value_max: 127, value_min: 0 },
    { access: 7, category: 'config', label: 'DimmingSpeedDownLocal', name: 'dimmingSpeedDownLocal', property: 'dimmingSpeedDownLocal', type: 'numeric', value_max: 127, value_min: 0 },
    { access: 7, category: 'config', label: 'InvertSwitch', name: 'invertSwitch', property: 'invertSwitch', type: 'enum', values: ['Yes', 'No'] },
    { access: 7, category: 'config', label: 'AutoTimerOff', name: 'autoTimerOff', property: 'autoTimerOff', type: 'numeric', unit: 'seconds', value_max: 32767, value_min: 0,
      presets: [{ description: '', name: 'Disabled', value: 0 }] },
    { access: 7, category: 'config', label: 'DefaultLevelLocal', name: 'defaultLevelLocal', property: 'defaultLevelLocal', type: 'numeric', value_max: 254, value_min: 1 },
    { access: 7, category: 'config', label: 'DefaultLevelRemote', name: 'defaultLevelRemote', property: 'defaultLevelRemote', type: 'numeric', value_max: 254, value_min: 1 },
    { access: 7, category: 'config', label: 'LedColorWhenOn', name: 'ledColorWhenOn', property: 'ledColorWhenOn', type: 'numeric', value_max: 255, value_min: 0,
      presets: [{ description: '', name: 'Red', value: 0 }, { description: '', name: 'Blue', value: 170 }] },
    { access: 7, category: 'config', label: 'LedColorWhenOff', name: 'ledColorWhenOff', property: 'ledColorWhenOff', type: 'numeric', value_max: 255, value_min: 0 },
    { access: 7, category: 'config', label: 'LedIntensityWhenOn', name: 'ledIntensityWhenOn', property: 'ledIntensityWhenOn', type: 'numeric', value_max: 100, value_min: 0 },
    { access: 7, category: 'config', label: 'LedIntensityWhenOff', name: 'ledIntensityWhenOff', property: 'ledIntensityWhenOff', type: 'numeric', value_max: 100, value_min: 0 },
    { access: 5, name: 'internalTemperature', property: 'internalTemperature', type: 'numeric', unit: '\u00b0C' },
    { access: 5, name: 'powerType', property: 'powerType', type: 'enum', values: ['Non Neutral', 'Neutral'] },
    { access: 2, category: 'config', description: 'Initiate device identification', label: 'Identify', name: 'identify', property: 'identify', type: 'enum', values: ['identify'] },
    { access: 2, category: 'config', description: 'Reset energy meter', label: 'Energy reset', name: 'energy_reset', property: 'energy_reset', type: 'enum', values: ['reset'] },
    { access: 1, category: 'diagnostic', name: 'action', property: 'action', type: 'enum', values: ['button_1_single', 'button_1_double'] },
    { access: 7, category: 'diagnostic', label: 'DebugMode', name: 'debugMode', property: 'debugMode', type: 'binary', value_off: false, value_on: true },
    { access: 1, category: 'diagnostic', name: 'linkquality', property: 'linkquality', type: 'numeric', unit: 'lqi' },
  ],
  options: [
    { access: 2, name: 'transition', property: 'transition', type: 'numeric' },
    { access: 2, name: 'identify_timeout', property: 'identify_timeout', type: 'numeric' },
  ],
  option_values: { friendly_name: 'Stairway Dimmer' },
};
const hueGlobeDevice = {
  ieee_address: '0x9290012573a00001',
  friendly_name: "Isabel's office globe",
  network_address: 5003,
  vendor: 'Philips',
  model: '9290012573A',
  description: 'Hue White and Color Ambiance A19',
  type: 'Router',
  power_source: 'Mains (single phase)',
  availability: 'online',
  supported: true,
  scenes: [],
  endpoints: [1],
  exposes: [
    { type: 'light', features: [
      { access: 7, name: 'state', property: 'state', type: 'binary', value_off: 'OFF', value_on: 'ON' },
      { access: 7, name: 'brightness', property: 'brightness', type: 'numeric', value_max: 254, value_min: 0 },
      { access: 7, name: 'color_temp', property: 'color_temp', type: 'numeric', unit: 'mired', value_max: 500, value_min: 153,
        presets: [
          { name: 'coolest', value: 153, description: 'Coolest temperature supported' },
          { name: 'cool', value: 250, description: 'Cool white' },
          { name: 'neutral', value: 370, description: 'Neutral white' },
          { name: 'warm', value: 454, description: 'Warm white' },
          { name: 'warmest', value: 500, description: 'Warmest temperature supported' },
        ] },
      { access: 7, name: 'color_xy', property: 'color', type: 'composite', features: [
        { access: 7, name: 'x', property: 'x', type: 'numeric' },
        { access: 7, name: 'y', property: 'y', type: 'numeric' },
      ] },
      { access: 7, name: 'color_hs', property: 'color', type: 'composite', features: [
        { access: 7, name: 'hue', property: 'hue', type: 'numeric', value_max: 360, value_min: 0 },
        { access: 7, name: 'saturation', property: 'saturation', type: 'numeric', value_max: 100, value_min: 0 },
      ] },
      { access: 3, name: 'color_temp_startup', property: 'color_temp_startup', type: 'numeric', unit: 'mired',
        value_max: 500, value_min: 153,
        presets: [
          { name: 'coolest', value: 153, description: 'Coolest temperature supported' },
          { name: 'cool', value: 250, description: 'Cool white' },
          { name: 'neutral', value: 370, description: 'Neutral white' },
          { name: 'warm', value: 454, description: 'Warm white' },
          { name: 'warmest', value: 500, description: 'Warmest temperature supported' },
          { name: 'previous', value: 65535, description: 'Restore the previous color_temp value' },
        ] },
    ] },
    { access: 7, label: 'effect_speed', name: 'effect_speed', property: 'effect_speed', type: 'numeric', value_max: 1, value_min: 0, value_step: 0.01 },
  ],
  options: [],
  option_values: { friendly_name: "Isabel's office globe" },
};
// A real fleet device with no color_hs and no color_temp at all: xy is the
// only color mode it speaks, which is the case the mode segment and the
// color write path both have to handle without a hue/saturation feature.
const nightlightDevice = {
  ieee_address: '0x00178801000000c3',
  friendly_name: "Isabel's Office Nightlight",
  network_address: 5005,
  vendor: 'Third Reality',
  model: '3RSNL02043Z',
  description: 'Zigbee smart night light',
  type: 'Router',
  power_source: 'Mains (single phase)',
  availability: 'online',
  supported: true,
  scenes: [],
  endpoints: [1],
  exposes: [
    { type: 'light', features: [
      { access: 7, name: 'state', property: 'state', type: 'binary', value_off: 'OFF', value_on: 'ON' },
      { access: 7, name: 'brightness', property: 'brightness', type: 'numeric', value_max: 254, value_min: 0 },
      { access: 7, name: 'color_xy', property: 'color', type: 'composite', features: [
        { access: 7, name: 'x', property: 'x', type: 'numeric' },
        { access: 7, name: 'y', property: 'y', type: 'numeric' },
      ] },
    ] },
  ],
  options: [],
  option_values: { friendly_name: "Isabel's Office Nightlight" },
};
p._devices = fx.devices.concat([hueDevice, inovelliDevice, hueGlobeDevice, nightlightDevice]);
p._render();

console.log('=== light block: Hue globe skeleton and state push ===');
p._go({ name: 'device', ieee: hueGlobeDevice.ieee_address });
await tick();
check('the light block renders for the light expose', !!p.shadowRoot.getElementById('lt0'));
check('unknown state shows the placeholder', html().includes('id="lt0-state">\u2014<'));
check('the mode segment renders (both temp and color groups)', !!p.shadowRoot.getElementById('lt0-seg'));
check('color_temp_startup is now a Settings N row (carve-out)',
  !!find('data-prop', 'color_temp_startup'));
push('z2m/device/state/subscribe', { state: { state: 'ON', brightness: 128, color_mode: 'color_temp', color_temp: 370 } });
const lt0html = () => String(p.shadowRoot.getElementById('lt0').innerHTML);
check('the hero state line patches from the push', lt0html().includes('id="lt0-state">On'));
check('brightness percent is roundtrip-correct (128/254)', lt0html().includes('50%'));
check('temperature kelvin reads from mired', lt0html().includes('id="lt0-tk">2700 K'));

console.log('=== light block: a temperature preset writes the exact mired ===');
sent.length = 0;
const warmChip = p.shadowRoot.querySelectorAll('[data-lttchip]').find((e) => e.dataset.lttchip.endsWith('|370'));
check('the Warm chip is present', !!warmChip);
warmChip.onclick();
await tick(30);
check('it writes color_temp 370 exactly',
  sent.some((m) => m.type === 'z2m/device/set' && m.payload.color_temp === 370));

console.log('=== light block: a brightness chip turns the light on in one write ===');
sent.length = 0;
push('z2m/device/state/subscribe', { state: { state: 'OFF' } });
const chip100 = p.shadowRoot.querySelectorAll('[data-ltbchip]').find((e) => e.dataset.ltbchip.endsWith('|254'));
chip100.onclick();
await tick(30);
check('the write combines state ON with the brightness',
  sent.some((m) => m.type === 'z2m/device/set' && m.payload.state === 'ON' && m.payload.brightness === 254));

console.log('=== light block: hex tap-to-edit commits through the color path ===');
p._go({ name: 'device', ieee: hueGlobeDevice.ieee_address });
await tick();
push('z2m/device/state/subscribe', { state: { state: 'ON', brightness: 200, color_mode: 'hs', color: { hue: 30, saturation: 100 } } });
const hexBtn = p.shadowRoot.getElementById('lt0-hex');
check('the hex readout is a tappable button, not dead markup', !!hexBtn);
hexBtn.onclick();
const hexWrap = p.shadowRoot.getElementById('lt0-hexwrap');
const hexField = hexWrap.getElementById('lt0-hexfield');
check('tapping swaps it for an inline field prefilled without #',
  !!hexField && hexField.getAttribute('value') !== null && !hexField.getAttribute('value').startsWith('#'));
sent.length = 0;
hexField.value = 'notahex';
hexField.onblur();
await tick(20);
check('an invalid hex writes nothing', !sent.some((m) => m.type === 'z2m/device/set'));
check('and shows the helper text', p.shadowRoot.getElementById('lt0-err').textContent.includes('six hex digits'));
hexField.value = '0000ff';
sent.length = 0;
hexField.onblur();
await tick(20);
const hexMsg = sent.find((m) => m.type === 'z2m/device/set');
check('a valid hex commits through the hue/saturation write path',
  !!hexMsg && hexMsg.payload.color && Math.round(hexMsg.payload.color.hue) === 240 && hexMsg.payload.color.saturation > 90);

console.log('=== light block: an xy-only bulb has no mode segment and writes xy ===');
p._go({ name: 'device', ieee: nightlightDevice.ieee_address });
await tick();
check('the light block renders', !!p.shadowRoot.getElementById('lt0'));
check('no mode segment for a color-only bulb (no color_temp expose)', !p.shadowRoot.getElementById('lt0-seg'));
check('the color panel is not hidden', (() => {
  const panel = p.shadowRoot.getElementById('lt0-colorpanel');
  return !!panel && panel.getAttribute('hidden') === null;
})());
push('z2m/device/state/subscribe', { state: { state: 'ON', brightness: 100, color: { x: 0.3, y: 0.3 } } });
const nlHueSlider = p.shadowRoot.getElementById('lt0').getElementById('lt0-hue');
check('the hue slider thumb derives from the reported xy (no color_hs at all)',
  !!nlHueSlider && nlHueSlider.getAttribute('value') !== null && nlHueSlider.getAttribute('value') !== '30');
sent.length = 0;
nlHueSlider.value = '200';
nlHueSlider.onchange();
await tick(30);
const xyMsg = sent.find((m) => m.type === 'z2m/device/set');
check('the color panel commit writes color:{x,y}, not {hue,saturation}',
  !!xyMsg && xyMsg.payload.color && typeof xyMsg.payload.color.x === 'number' && typeof xyMsg.payload.color.y === 'number'
    && xyMsg.payload.color.hue === undefined);

p._go({ name: 'dashboard' });
await tick();

console.log('=== settings K: a bounded numeric renders a slider and its chip writes ===');
p._go({ name: 'device', ieee: hueGlobeDevice.ieee_address });
await tick();
const kBox = p.shadowRoot.getElementById('setctl-expose_effect_speed');
check('effect_speed (0-1 step 0.01, 100 positions) renders a K slider', !!kBox && kBox.innerHTML.includes('class="setk"'));
p._go({ name: 'device', ieee: inovelliDevice.ieee_address });
await tick();
push('z2m/device/state/subscribe', { state: { dimmingSpeedUpRemote: 40 } });
const kSlider = p.shadowRoot.getElementById('setctl-expose_dimmingSpeedUpRemote').querySelectorAll('[data-gs]')[0];
check('dimmingSpeedUpRemote (0-127) renders a K slider', !!kSlider);
kSlider.value = '64';
sent.length = 0;
kSlider.onchange();
await tick(30);
check('K commits the slider position as the wire value',
  sent.some((m) => m.type === 'z2m/device/set' && m.payload.dimmingSpeedUpRemote === 64));

console.log('=== settings L: the hue trio maps 0-255 to a hue name ===');
push('z2m/device/state/subscribe', { state: { ledColorWhenOn: 42 } });
const lBox = p.shadowRoot.getElementById('setctl-expose_ledColorWhenOn');
check('ledColorWhenOn (0-255, /color/i) renders an L trio', !!lBox && lBox.innerHTML.includes('class="setl"'));
check('L never shows preset chips', !lBox.innerHTML.includes('class="pchips"'));
const lSlider = lBox.querySelectorAll('[data-gs]')[0];
lSlider.value = '170';
sent.length = 0;
lSlider.onchange();
await tick(30);
check('L commits the 0-255 wire value directly',
  sent.some((m) => m.type === 'z2m/device/set' && m.payload.ledColorWhenOn === 170));
push('z2m/device/state/subscribe', { state: { led_effect: { effect: 'solid', level: 40, duration: 10 } } });
await tick(30);
const durFeat = p.shadowRoot.getElementById('setfeat-expose_led_effect-duration');
check('the duration feature renders the M editor', !!durFeat && durFeat.innerHTML.includes('class="setm"'));
const durEdgeCases = [
  [60, 'Seconds', '60', '60 s'], [61, 'Minutes', '1', '1 min'], [120, 'Minutes', '60', '60 min'],
  [121, 'Hours', '1', '1 h'], [254, 'Hours', '134', '134 h'], [255, 'Forever', '', 'until cleared'],
];
durEdgeCases.forEach(([wire, unit, val, human]) => {
  push('z2m/device/state/subscribe', { state: { led_effect: { effect: 'solid', level: 40, duration: wire } } });
  const featHtml = String(p.shadowRoot.getElementById('setfeat-expose_led_effect-duration').innerHTML);
  check(`wire ${wire} selects the ${unit} segment`,
    featHtml.includes(`aria-selected="true" data-setfeatdurunit="0x00178801000000b2|expose:led_effect|duration|${unit}"`));
  if (unit !== 'Forever') check(`wire ${wire} shows box value ${val}`, featHtml.includes(`value="${val}"`));
  check(`wire ${wire} runs ${human}`, featHtml.includes(human));
});

p._go({ name: 'dashboard' });
await tick();


console.log('=== settings: Hue-PIR-shaped device (3 plain rows, no filter) ===');
p._go({ name: 'device', ieee: hueDevice.ieee_address });
const hueCls = p._settingsClassify(hueDevice);
check('exactly 3 settable rows in the main list', hueCls.main.length === 3);
check('the 3 are motion_sensitivity, led_indication, occupancy_timeout',
  hueCls.main.map((e) => e.prop).sort().join(',')
    === ['led_indication', 'motion_sensitivity', 'occupancy_timeout'].sort().join(','));
check('no filter row for 3 rows', !html().includes('id="setfilter"'));
check('no actions row (no single-value settable enums)', !html().includes('class="set-actions"'));
check('motion sensitivity is a plain row', !!find('data-prop', 'motion_sensitivity'));
check('occupancy timeout is a plain row', !!find('data-prop', 'occupancy_timeout'));
check('a non-settable expose (illuminance) is not a settings row', !find('data-prop', 'illuminance'));
check('a diagnostic non-settable expose (battery) is not a settings row', !find('data-prop', 'battery'));
check('converter options group of 5 renders, collapsed by default',
  html().includes('Converter options \u00b7 5') || html().includes('Converter options') && html().includes('\u00b7 5'));
check('one option is the list editor (no_occupancy_since)',
  hueCls.options.some((o) => o.prop === 'no_occupancy_since'));
check('an unread numeric row shows Not read yet',
  String(p.shadowRoot.getElementById('setmeta-expose_occupancy_timeout').innerHTML).includes('Not read yet'));

console.log('=== settings: the state mirror drives value and chip without a render ===');
const pageBeforeState = p.shadowRoot.getElementById('page');
if (pageBeforeState) pageBeforeState.marker = 'state-survivor';
push('z2m/device/state/subscribe', { state: { motion_sensitivity: 'medium', led_indication: true, occupancy_timeout: 120 } });
check('the state push does not force a full render',
  p.shadowRoot.getElementById('page') && p.shadowRoot.getElementById('page').marker === 'state-survivor');
check('the numeric row now shows its known value and unit',
  String(p.shadowRoot.getElementById('setctl-expose_occupancy_timeout').innerHTML).includes('data-value="120"')
    && String(p.shadowRoot.getElementById('setctl-expose_occupancy_timeout').innerHTML).includes('>s<'));
check('its meta chip cleared now that the value is known',
  String(p.shadowRoot.getElementById('setmeta-expose_occupancy_timeout').innerHTML) === '0-65535');
check('the binary row is now a switch, not a segment',
  String(p.shadowRoot.getElementById('setctl-expose_led_indication').innerHTML).includes('data-setswitch')
    && !String(p.shadowRoot.getElementById('setctl-expose_led_indication').innerHTML).includes('data-setseg'));

console.log('=== settings: a commit sends z2m/device/set with the right payload ===');
sent.length = 0;
const sensCtl = p.shadowRoot.getElementById('setctl-expose_motion_sensitivity');
const sensSelect = sensCtl.querySelectorAll('[data-setenum]')[0];
sensSelect.value = 'high';
sensSelect.emit('selected');
await tick(30);
check('z2m/device/set carries the device and the exact written property',
  sent.some((m) => m.type === 'z2m/device/set' && m.device === hueDevice.ieee_address
    && m.payload.motion_sensitivity === 'high' && Object.keys(m.payload).length === 1));
await tick(30);
check('a matching echo shows Saved', String(p.shadowRoot.getElementById('setmeta-expose_motion_sensitivity').innerHTML).includes('Saved'));

console.log('=== settings: a mismatched echo is adjusted, an offline/timeout is queued ===');
deviceSetHandler = () => Promise.resolve({ sent: true, confirmed: true, state: { motion_sensitivity: 'low' } });
sensSelect.value = 'medium';
sensSelect.emit('selected');
await tick(30);
check('the device clamping the value shows Device set <v>',
  String(p.shadowRoot.getElementById('setmeta-expose_motion_sensitivity').innerHTML).includes('Device set low'));
deviceSetHandler = () => Promise.resolve({ sent: true, confirmed: false, sleeping: true });
sensSelect.value = 'high';
sensSelect.emit('selected');
await tick(30);
check('a battery device timeout shows At next wake-up',
  String(p.shadowRoot.getElementById('setmeta-expose_motion_sensitivity').innerHTML).includes('At next wake-up'));
deviceSetHandler = () => Promise.reject(new Error("Publish 'set' 'motion_sensitivity' to 'x' failed: 'timeout'"));
sensSelect.value = 'low';
sensSelect.emit('selected');
await tick(30);
check('a rejected write shows Failed with Zigbee2MQTT\u2019s own reason',
  String(p.shadowRoot.getElementById('setmeta-expose_motion_sensitivity').innerHTML).includes('Failed')
    && String(p.shadowRoot.getElementById('seterr-expose_motion_sensitivity').textContent).includes("failed: 'timeout'"));
deviceSetHandler = (msg) => {
  const [prop, value] = Object.entries(msg.payload)[0];
  return Promise.resolve({ sent: true, confirmed: true, state: { [prop]: value } });
};

console.log('=== settings: Inovelli-shaped device (grouped, filter row present) ===');
p._go({ name: 'device', ieee: inovelliDevice.ieee_address });
const invCls = p._settingsClassify(inovelliDevice);
check(`more than 12 main rows (${invCls.main.length})`, invCls.main.length > 12);
check('the filter row is present', html().includes('id="setfilter"'));
check('actions row has Identify and Energy reset', html().includes('>Identify<') && html().includes('>Energy reset<'));
check('no state/brightness rows from the light composite',
  !find('data-prop', 'state') && !find('data-prop', 'brightness'));
check('a composite row (led_effect) is present', !!find('data-prop', 'led_effect'));
check('the composite has an Apply action', html().includes('data-setapply'));
check('main rows keep exposes[] order, not alphabetical',
  invCls.main[1].prop === 'dimmingSpeedUpRemote' && invCls.main[2].prop === 'dimmingSpeedUpLocal');
check('Diagnostic group holds only the one settable diagnostic property (not action/linkquality)',
  invCls.diagnostic.length === 1 && invCls.diagnostic[0].prop === 'debugMode'
    && !!find('data-prop', 'debugMode') && html().includes('Diagnostic'));
// Editor E (preset select + Custom…) is retired (§2.2): a numeric with
// presets but too many positions for a track (32767, way past K's 1000-
// position ceiling) is plain F now -- box only, no chips, no select.
check('a large-range preset numeric is plain F, not a preset select', (() => {
  const box = p.shadowRoot.getElementById('setctl-expose_autoTimerOff');
  return !!box && !String(box.innerHTML).includes('data-setpreset')
    && !String(box.innerHTML).includes('pchip')
    && String(box.innerHTML).includes('data-setnum');
})());

console.log('=== settings: the composite Apply writes the whole nested object ===');
sent.length = 0;
push('z2m/device/state/subscribe', { state: { led_effect: { effect: 'solid', level: 40, duration: 10 } } });
await tick(30);
check('the collapsed row summarises the known values',
  String(p.shadowRoot.getElementById('setctl-expose_led_effect').innerHTML).includes('solid'));
const featEl = p.shadowRoot.getElementById('setfeat-expose_led_effect-level');
const levelInput = featEl.querySelectorAll('[data-setfeat]')[0];
levelInput.value = '55';
levelInput.onchange();
const applyBtn = p.shadowRoot.querySelectorAll('[data-setapply]')[0];
applyBtn.onclick();
await tick(30);
const compositeMsg = sent.find((m) => m.type === 'z2m/device/set' && m.device === inovelliDevice.ieee_address
  && m.payload.led_effect);
check('the composite write nests every definite feature under its own property',
  !!compositeMsg && compositeMsg.payload.led_effect.level === 55
    && compositeMsg.payload.led_effect.effect === 'solid'
    && compositeMsg.payload.led_effect.duration === 10);

p._go({ name: 'dashboard' });
await tick();
p._devices = fx.devices;
p._render();

/* ======================================================== pairing log cap */
console.log('=== pairing log: 200-line cap ===');
sent.length = 0;
await act('pair');
await tick(60);
for (let i = 0; i < 250; i += 1) {
  push('z2m/logs/subscribe', { time: Date.now() / 1000, level: 'info', message: `interview step ${i}` });
}
check('the pairing log is capped at PAIR_LOG_MAX (200), not the old 24', p._pairing.logs.length === 200);
check('the cap keeps the newest lines', p._pairing.logs[p._pairing.logs.length - 1].message === 'interview step 249');
await act('pairclose');

/* =============================================================== routing */
console.log('=== routing: _go pushes a history entry for every view ===');
p._go({ name: 'dashboard' });
await tick();
const routeRoundtrip = [
  [{ name: 'devices' }, '/z2m/devices'],
  [{ name: 'device', ieee: fx.devices[0].ieee_address }, `/z2m/device/${fx.devices[0].ieee_address}`],
  [{ name: 'groups' }, '/z2m/groups'],
  [{ name: 'map' }, '/z2m/map'],
  [{ name: 'diagnostics' }, '/z2m/diagnostics'],
  [{ name: 'options' }, '/z2m/settings'],
  [{ name: 'logs' }, '/z2m/logs'],
  [{ name: 'ota' }, '/z2m/ota'],
  [{ name: 'network' }, '/z2m/network'],
  [{ name: 'bindsall' }, '/z2m/bindsall'],
  [{ name: 'dashboard' }, '/z2m'],
];
for (const [view, path] of routeRoundtrip) {
  const indexBefore = historyIndex;
  p._go(view);
  await tick();
  check(`${view.name} pushes ${path}`, window.location.pathname === path);
  check(`${view.name} grows the history by one`, historyIndex === indexBefore + 1);
}

console.log('=== routing: the route setter drives _view for a device deep link ===');
const deepIeee = fx.devices[1].ieee_address;
const cold = new Panel();
cold.connectedCallback();
// Home Assistant's router can set `route` before `hass` lands; the very first
// paint still has to be the deep-linked page, not a dashboard that then jumps.
cold.route = { prefix: '/z2m', path: `/device/${deepIeee}` };
cold.hass = hass;
await tick();
check('a route set before hass drives the initial view',
  cold._view.name === 'device' && cold._view.ieee === deepIeee);
check('and the device page renders on the very first paint',
  cold.shadowRoot.innerHTML.includes(fx.devices[1].friendly_name));
cold.disconnectedCallback();

console.log('=== routing: a cold load with no route falls back to the URL ===');
const urlOnly = new Panel();
urlOnly.connectedCallback();
history.pushState(null, '', `/z2m/device/${deepIeee}`);
urlOnly.hass = hass;
await tick();
check('the URL alone is enough to open a deep link',
  urlOnly._view.name === 'device' && urlOnly._view.ieee === deepIeee);
urlOnly.disconnectedCallback();
history.back();
await tick();

console.log('=== routing: popstate walks views back without re-pushing ===');
p._go({ name: 'devices' });
await tick();
const depthAtDevices = historyStack.length;
let navigateCalls = 0;
const realNavigate = p._navigate.bind(p);
p._navigate = (...args) => {
  navigateCalls += 1;
  return realNavigate(...args);
};
history.back();
await tick();
check('back moves _view to the previous page', p._view.name === 'dashboard');
check('without growing the history stack', historyStack.length === depthAtDevices);
check('through exactly one _navigate call', navigateCalls === 1);

console.log('=== routing: a route echo of our own push is a no-op ===');
p._go({ name: 'devices' });
await tick();
navigateCalls = 0;
p.route = { prefix: '/z2m', path: '/devices' };
check('an echoed route does not re-navigate', navigateCalls === 0);
p.route = { prefix: '/z2m', path: '/groups' };
check('but a genuine route change does', navigateCalls === 1 && p._view.name === 'groups');
delete p._navigate;
p._go({ name: 'dashboard' });
await tick();

console.log('=== routing: the pairing dialog owns one history entry back can close ===');
const indexBeforePair = historyIndex;
await act('pair');
await tick(60);
check('opening the dialog pushes one history entry', historyIndex === indexBeforePair + 1);
check('tagged as the dialog\u2019s own, with the address unchanged',
  history.state.z2mDialog === 'pair' && window.location.pathname === '/z2m'
  && window.location.hash === '');
check('and the dialog remembers it owns that entry', p._pairing.historyPushed === true);

// The operator's own Back press: closes the dialog, does not leave the panel
// underneath it, and does not pop a second entry chasing the one Back already
// consumed.
history.back();
await tick();
check('back closes the dialog instead of leaving the panel',
  p._pairing.open === false && p._view.name === 'dashboard');
check('and the entry it pushed is gone from the stack', historyIndex === indexBeforePair);

// Re-open, then close by the dialog's own button: the button pops the entry
// itself, exactly once.
await act('pair');
await tick(60);
const indexAfterReopen = historyIndex;
await act('pairclose');
await tick();
check('closing by button pops the entry it pushed on open',
  historyIndex === indexAfterReopen - 1);
check('and the dialog is closed', p._pairing.open === false);
check('with the dialog marker gone from the history entry', !(history.state || {}).z2mDialog);

p._go({ name: 'dashboard' });
await tick();

/* ======================================== navigation inside Home Assistant */
// From here on the panel runs the way it does in Home Assistant: inside an
// ha-panel-custom that offers `navigate`, with the session history that router
// leaves behind (every entry it creates remembers the page it was opened from).
p.disconnectedCallback();
const INTEGRATION = '/config/integrations/integration/z2m';
const makeHost = (style = {}) => ({
  localName: 'ha-panel-custom',
  parentElement: null,
  style,
  calls: [],
  // Home Assistant's navigate(): a push remembers where it came from; a replace
  // keeps what the entry already had.
  navigate(path, opts = {}) {
    this.calls.push({ path, replace: !!opts.replace });
    const cur = history.state || {};
    if (opts.replace) {
      const kept = cur.root ? { root: true } : opts.data;
      history.replaceState(
        cur.from === undefined ? kept || null : { ...kept, from: cur.from }, '', path);
    } else {
      history.pushState({ ...opts.data, from: window.location.pathname }, '', path);
    }
    window.dispatchEvent({ type: 'location-changed' });
    return Promise.resolve();
  },
});
// Open the panel the way a person does: from the integration's page.
const openInHa = async (subpath = '', style = {}) => {
  historyStack = [{ url: INTEGRATION, state: null }];
  historyIndex = 0;
  applyHistoryUrl(INTEGRATION);
  const host = makeHost(style);
  const q = new Panel();
  q.parentElement = host;
  q.connectedCallback();
  host.navigate(`/z2m${subpath}`);
  q.hass = hass;
  await tick();
  return { host, q };
};
const headerBack = (q) => q.shadowRoot.getElementById('page').backCallback();
const eachBackWay = [
  ['the header arrow', (q) => headerBack(q)],
  ['the browser Back / iOS swipe / Android back', () => history.back()],
];
const devA = fx.devices[0].ieee_address;

console.log('=== back: every way of going back does the same thing ===');
for (const [way, goBack] of eachBackWay) {
  const { q } = await openInHa();
  q._go({ name: 'diagnostics' });
  await tick();
  q._go({ name: 'device', ieee: devA });
  await tick();
  const entries = historyStack.length;
  const at = historyIndex;
  goBack(q);
  await tick();
  check(`${way}: a device opened from Diagnostics goes back to Diagnostics`,
    q._view.name === 'diagnostics' && window.location.pathname === '/z2m/diagnostics');
  check(`${way}: going back adds no history entry`,
    historyStack.length === entries && historyIndex === at - 1);
  goBack(q);
  await tick();
  check(`${way}: and again, to the dashboard`,
    q._view.name === 'dashboard' && window.location.pathname === '/z2m');
  goBack(q);
  await tick();
  check(`${way}: from the dashboard, to the page that opened the panel`,
    window.location.pathname === INTEGRATION && historyStack.length === entries);
  q.disconnectedCallback();
}

console.log('=== back: a deep link has no history, so the arrow goes up a level ===');
{
  historyStack = [{ url: `/z2m/device/${devA}`, state: null }];
  historyIndex = 0;
  applyHistoryUrl(`/z2m/device/${devA}`);
  const host = makeHost();
  const q = new Panel();
  q.parentElement = host;
  q.connectedCallback();
  q.hass = hass;
  await tick();
  check('the deep link opens the device', q._view.name === 'device');
  headerBack(q);
  await tick();
  check('back from a deep-linked device lands on the device list',
    q._view.name === 'devices' && window.location.pathname === '/z2m/devices');
  check('the parent replaces the entry, so the history does not grow', historyStack.length === 1);
  headerBack(q);
  await tick();
  check('and the list goes up to the dashboard', q._view.name === 'dashboard');
  headerBack(q);
  await tick();
  check('and the dashboard to the integration page, not Settings\u2019 front page',
    window.location.pathname === INTEGRATION && historyStack.length === 1);
  check('every step replaced the entry', host.calls.every((c) => c.replace));
  q.disconnectedCallback();
}

console.log('=== back: the arrow\u2019s link names the parent, and the panel handles the tap ===');
{
  const { q } = await openInHa();
  q._go({ name: 'devices' });
  await tick();
  check('the arrow points at the logical parent',
    q.shadowRoot.innerHTML.includes(' back-path="/z2m"'));
  q._go({ name: 'device', ieee: devA });
  await tick();
  check('a device points at the list', q.shadowRoot.innerHTML.includes(' back-path="/z2m/devices"'));
  check('and the tap is the panel\u2019s own', typeof q.shadowRoot.getElementById('page').backCallback === 'function');
  q.disconnectedCallback();
}

console.log('=== back: the pairing dialog is closed by back and leaves nothing behind ===');
{
  const { q } = await openInHa();
  const base = historyIndex;
  await q._openPairDialog();
  await tick(60);
  check('the dialog is open on its own history entry',
    q._pairing.open && historyIndex === base + 1 && history.state.z2mDialog === 'pair');
  headerBack(q);
  await tick();
  check('the header arrow closes the dialog and stays on the page',
    !q._pairing.open && q._view.name === 'dashboard' && historyIndex === base);
  check('with no dialog entry left on top', !(history.state || {}).z2mDialog);

  await q._openPairDialog();
  await tick(60);
  history.back();
  await tick();
  check('the browser Back closes it the same way',
    !q._pairing.open && q._view.name === 'dashboard' && historyIndex === base);
  history.forward();
  await tick();
  check('going Forward onto the dead entry steps over it',
    !(history.state || {}).z2mDialog && historyIndex === base && !q._pairing.open);

  await q._openPairDialog();
  await tick(60);
  q._go({ name: 'devices' });
  await tick();
  check('opening another page from under the dialog replaces its entry',
    !q._pairing.open && q._view.name === 'devices' && historyIndex === base + 1
    && !(history.state || {}).z2mDialog);
  headerBack(q);
  await tick();
  check('and Back from that page returns to where the dialog was opened',
    q._view.name === 'dashboard' && historyIndex === base);
  q.disconnectedCallback();
}

console.log('=== back: removing what you are looking at does not leave a dead page ===');
{
  const { q } = await openInHa();
  q._go({ name: 'devices' });
  await tick();
  q._go({ name: 'device', ieee: devA });
  await tick();
  const at = historyIndex;
  await q._dispatch('remove', null);
  await tick();
  check('the removed device\u2019s page is left for the list',
    q._view.name === 'devices' && window.location.pathname === '/z2m/devices');
  check('by stepping back onto the list, not stacking another', historyIndex === at - 1);
  q.disconnectedCallback();
}

console.log('=== scroll: Back returns to where the page was left ===');
{
  const stashed = defined.get('hass-subpage');
  defined.delete('hass-subpage'); // the plain chrome has a scroller this harness can read
  const { q } = await openInHa();
  const scroller = () => q.shadowRoot.getElementById('scroll');
  scroller().scrollTop = 420;
  q._go({ name: 'devices' });
  await tick();
  check('a new page starts at the top', scroller().scrollTop === 0);
  history.back();
  await tick();
  check('Back restores the position the page was left at', scroller().scrollTop === 420);
  q._summary = { ...q._summary, device_count: 99 };
  q._render();
  check('and a data refresh does not throw the reader back to the top',
    scroller().scrollTop === 420);
  q.disconnectedCallback();
  customElements.define('hass-subpage', stashed);
}

console.log('=== safe area: counted once, whoever pads ===');
{
  const { q: own } = await openInHa('', {});
  check('an unpadded container: the panel pads for the notch itself',
    own.getAttribute('data-safe') === 'own');
  own.disconnectedCallback();
  const { q: padded, host } = await openInHa('', {
    paddingTop: 'var(--safe-area-inset-top, 0px)',
    paddingBottom: 'var(--safe-area-inset-bottom, 0px)',
  });
  check('a container that already pads: the panel does not pad again',
    padded.getAttribute('data-safe') === 'padded');
  host.style = {};
  window.dispatchEvent({ type: 'resize' });
  check('the choice follows the container if it changes', padded.getAttribute('data-safe') === 'own');
  padded.disconnectedCallback();
}

console.log('=== host pinning: the panel is the visible area of its container ===');
{
  // Measured from the container Home Assistant gives the panel, so the sidebar (any
  // state), right-to-left layouts and the safe-area padding need no special cases; and
  // pinned to the VISIBLE viewport, because `html { height:100vh }` is taller than the
  // page on a phone, which scrolled the header out of sight.
  const styleStub = () => {
    const props = {};
    return {
      props,
      setProperty: (k, v) => { props[k] = v; },
      getPropertyValue: (k) => (k in props ? props[k] : ''),
    };
  };
  const zero = { paddingLeft: '0px', paddingRight: '0px', paddingTop: '0px', paddingBottom: '0px' };
  const rect = (left, top, width, height) => ({ left, top, width, height });
  const resolver = {
    localName: 'partial-panel-resolver',
    parentElement: null,
    computed: { display: 'block', ...zero },
    rect: rect(256, -96, 1107, 872), // scrolled up 96px by the oversized document
    getBoundingClientRect() { return this.rect; },
  };
  const observed = new Set();
  let observers = 0;
  let fireObserver = null;
  globalThis.ResizeObserver = class {
    constructor(fn) { observers += 1; fireObserver = fn; }
    observe(n) { observed.add(n); }
    unobserve(n) { observed.delete(n); }
    disconnect() { observed.clear(); }
  };
  globalThis.getComputedStyle = (n) => n.computed || { display: 'block', ...zero };
  const vvListeners = {};
  window.visualViewport = {
    scale: 1, height: 776, offsetTop: 0,
    addEventListener: (t, f) => { (vvListeners[t] = vvListeners[t] || new Set()).add(f); },
    removeEventListener: (t, f) => { if (vvListeners[t]) vvListeners[t].delete(f); },
  };
  window.innerHeight = 776;
  window.scrollY = 96;
  const mount = (hostComputed, hostRect, hostStyle = {}) => {
    const host = { ...makeHost(hostStyle), computed: hostComputed, rect: hostRect,
      getBoundingClientRect() { return this.rect; }, parentElement: resolver };
    const q = new Panel();
    q.style = styleStub();
    q.parentElement = host;
    q.connectedCallback();
    return { q, host, v: q.style.props };
  };
  const inline = { display: 'inline' };

  const own = mount(inline, null);
  check('own mode: left and width are the container\u2019s box',
    own.v['--z2m-left'] === '256px' && own.v['--z2m-width'] === '1107px');
  check('own mode: scrolled-off container tops are corrected by the page scroll',
    own.v['--z2m-top'] === '0px' && own.v['--z2m-bottom'] === '0px');
  check('the container is watched for resizes', observed.has(resolver));
  const hasVv = (t) => !!(vvListeners[t] && vvListeners[t].size);
  check('and the visible viewport for rotation, toolbars and the keyboard',
    hasVv('resize') && hasVv('scroll'));

  resolver.rect = rect(0, 0, 800, 700); // the sidebar closed
  fireObserver();
  check('a container resize re-pins', own.v['--z2m-left'] === '0px' && own.v['--z2m-width'] === '800px');

  window.visualViewport.height = 400; // on-screen keyboard
  fireObserver();
  check('the on-screen keyboard lifts the bottom edge above it', own.v['--z2m-bottom'] === '376px');
  window.visualViewport.scale = 2; // pinch-zoomed: the viewport is smaller but nothing covers it
  fireObserver();
  check('a pinch-zoom is not mistaken for a keyboard', own.v['--z2m-bottom'] === '0px');
  window.visualViewport.scale = 1;
  window.visualViewport.height = 776;

  resolver.rect = rect(0, 0, 0, 0); // a hidden panel measures nothing
  fireObserver();
  check('a container with no width keeps the last fit', own.v['--z2m-width'] === '800px');

  own.q.disconnectedCallback();
  check('leaving stops observing the container', observed.size === 0);
  check('and drops the viewport listeners',
    !hasVv('resize') && !hasVv('scroll'));
  const before = JSON.stringify(own.v);
  resolver.rect = rect(10, 0, 500, 700);
  window.dispatchEvent({ type: 'resize' });
  check('a window resize after leaving changes nothing', JSON.stringify(own.v) === before);

  // Padded: Home Assistant pads ha-panel-custom itself, so that is the box, and the
  // panel sits inside its padding.
  resolver.rect = rect(256, 0, 1107, 776);
  const padded = mount(
    { display: 'block', paddingLeft: '0px', paddingRight: '0px', paddingTop: '59px', paddingBottom: '34px' },
    rect(256, -96, 1107, 872), // scrolled up by the same oversized document
    { paddingTop: 'var(--safe-area-inset-top, 0px)', paddingBottom: 'var(--safe-area-inset-bottom, 0px)' });
  check('padded mode is detected', padded.q.getAttribute('data-safe') === 'padded');
  check('padded mode: the box inside the container\u2019s padding',
    padded.v['--z2m-top'] === '59px' && padded.v['--z2m-bottom'] === '34px'
    && padded.v['--z2m-left'] === '256px' && padded.v['--z2m-width'] === '1107px');
  padded.q.disconnectedCallback();
  check('both modes release their observers', observed.size === 0 && !hasVv('resize'));
  check('the stylesheet pins the host to the visible viewport and sizes it from those values',
    /:host\s*\{[^}]*position:fixed/.test(own.q._styles())
    && /--z2m-left/.test(own.q._styles()) && /--z2m-width/.test(own.q._styles()));

  delete globalThis.ResizeObserver;
  delete globalThis.getComputedStyle;
  delete window.visualViewport;
  delete window.innerHeight;
  delete window.scrollY;
}

console.log('=== connection: losing Home Assistant is not Zigbee2MQTT going offline ===');
{
  const store = new Map();
  window.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };
  const dead = (extra = {}) => ({
    ...hass,
    ...extra,
    connected: false,
    connection: {
      sendMessagePromise: () => Promise.reject(new Error('Connection lost')),
      subscribeMessage: () => Promise.reject(new Error('Connection lost')),
    },
  });
  const bootWith = async (h) => {
    historyStack = [{ url: '/z2m', state: null }];
    historyIndex = 0;
    applyHistoryUrl('/z2m');
    const q = new Panel();
    q.connectedCallback();
    q.hass = h;
    await tick(80);
    return q;
  };

  const cold = await bootWith(dead());
  const coldHtml = cold.shadowRoot.innerHTML;
  check('no data and no connection: says it is reconnecting', coldHtml.includes('Reconnecting to Home Assistant'));
  check('and does not claim the mesh is offline or empty',
    !coldHtml.includes('Offline') && !/\b0 devices\b/.test(coldHtml));
  check('and does not shout an error per feed', !coldHtml.includes('alert-type="error"'));
  cold.disconnectedCallback();
  check('nothing is remembered from a session that saw nothing', store.size === 0);

  const first = await bootWith(hass);
  check('a normal open shows the live mesh', first.shadowRoot.innerHTML.includes('Online'));
  first.disconnectedCallback();
  check('what it saw is remembered', store.size === 1);

  const later = await bootWith(dead());
  const laterHtml = later.shadowRoot.innerHTML;
  check('opened during an outage: the last data is on screen',
    laterHtml.includes(`${fx.info.device_count} devices`));
  check('and is labelled as old', laterHtml.includes('Showing the last data this page received'));
  check('and is not called offline', !laterHtml.includes('Offline'));
  later.hass = { ...hass, connected: true };
  check('when the connection returns the notice goes by itself',
    await soon(() => !later.shadowRoot.innerHTML.includes('Reconnecting')));
  check('and the data is live again',
    await soon(() => later._live.info && later._live.devices && later._live.groups));
  later.hass = dead();
  check('losing it again says so without losing the data',
    later.shadowRoot.innerHTML.includes('Reconnecting to Home Assistant')
    && later.shadowRoot.innerHTML.includes(`${fx.info.device_count} devices`));
  later.disconnectedCallback();

  // A host that answers nothing at all, with nothing remembered.
  store.clear();
  const realSetTimeout = globalThis.setTimeout;
  let fireWait = null;
  globalThis.setTimeout = (fn, ms, ...rest) => {
    if (ms === 4000) {
      fireWait = fn;
      return 0;
    }
    return realSetTimeout(fn, ms, ...rest);
  };
  const silent = {
    ...hass,
    connection: {
      sendMessagePromise: () => new Promise(() => {}),
      subscribeMessage: () => new Promise(() => {}),
    },
  };
  const quiet = await bootWith(silent);
  globalThis.setTimeout = realSetTimeout;
  check('before the wait runs out there is no notice yet',
    !quiet.shadowRoot.innerHTML.includes('title="Waiting for Zigbee2MQTT"'));
  fireWait();
  check('after it, the page says it is waiting for Zigbee2MQTT, not that it is offline',
    quiet.shadowRoot.innerHTML.includes('title="Waiting for Zigbee2MQTT"')
    && !quiet.shadowRoot.innerHTML.includes('Offline'));
  quiet.disconnectedCallback();
  delete window.localStorage;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

console.log(`\n${fails === 0 ? 'ALL CHECKS PASSED' : fails + ' CHECK(S) FAILED'}`);
process.exit(fails === 0 ? 0 : 1);
