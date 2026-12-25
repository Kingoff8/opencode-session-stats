const assert = require("assert");
const path = require("path");
const Module = require("module");

// Host modules the desktop app provides to plugins: a minimal stand-in is enough for Node tests.
const hostLoad = Module._load;
Module._load = function (request, parent, isMain) {
    if (request === "@opencode/plugin") {
        return {
            defineWindow(setup) {
                return { kind: "window", setup };
            },
        };
    }
    if (request === "@opencode/ui") {
        return new Proxy({}, { get: (_target, name) => (...args) => ({ kind: String(name), args }) });
    }
    return hostLoad.apply(this, arguments);
};

const en = require("../plugins/session-stats/locales/en.json");
const ru = require("../plugins/session-stats/locales/ru.json");
let locale = en;

const state = {
  now: 10000,
  messagePages: {},
  catalog: { data: [], location: { directory: "/tmp" } },
  contextUsage: {},
  resourceCalls: [],
  invalidated: [],
  delays: [],
  events: {},
  popoverCalls: [],
  popoverOpen: false,
  popoverOpenId: "",
  openedSettings: [],
  stores: {},
  fired: 0,
  routed: null,
  sessions: {},
};

Date.now = () => state.now;

global.task = {
  delay(seconds, cb) {
    const h = { seconds, cb, canceled: false, ran: false };
    state.delays.push(h);
    return h;
  },
  cancel(handle) {
    if (handle) handle.canceled = true;
  },
};

function makeSignal() {
  const conns = [];
  return {
    conns,
    Connect(cb) {
      conns.push(cb);
      return { Disconnect() {} };
    },
    Once(cb) {
      conns.push(cb);
    },
    Wait() {},
    Fire() {
      state.fired++;
      for (const cb of conns) cb();
    },
    Version() {
      return state.fired;
    },
  };
}

const Sessions = {
  Routed() {
    return state.routed;
  },
  Get(id) {
    return state.sessions[id] || null;
  },
  Changed: makeSignal(),
  RoutedChanged: makeSignal(),
};

const Models = {
  Changed: makeSignal(),
};

const Store = {
  Value(name, initial) {
    if (state.stores[name]) return state.stores[name];
    const changed = makeSignal();
    let value = initial;
    const entry = {
      changed,
      setCalls: [],
      Get() {
        return value;
      },
      Set(next) {
        if (next === value) return;
        value = next;
        entry.setCalls.push(next);
        for (const cb of changed.conns) cb(next);
      },
      Version() {
        return entry.setCalls.length;
      },
      Changed: changed,
      setExternal(next) {
        value = next;
        for (const cb of changed.conns) cb(next);
      },
      get value() {
        return value;
      },
    };
    state.stores[name] = entry;
    return entry;
  },
};

const Popover = {
  Open(spec) {
    state.popoverOpen = true;
    state.popoverOpenId = spec.id;
    state.popoverCalls.push(spec);
  },
  Toggle(spec) {
    if (state.popoverOpen && state.popoverOpenId === spec.id) {
      state.popoverOpen = false;
      state.popoverOpenId = "";
    } else {
      state.popoverOpen = true;
      state.popoverOpenId = spec.id;
    }
    state.popoverCalls.push(spec);
  },
  Close() {
    state.popoverOpen = false;
    state.popoverOpenId = "";
  },
  IsOpen(id) {
    return state.popoverOpen && state.popoverOpenId === id;
  },
};

const Layout = {
  OpenSettings(page) {
    state.openedSettings.push(page);
  },
};

function messagePageFor(sessionId, apiPath) {
  const pages = state.messagePages[sessionId] || [];
  const match = /[?&]cursor=([^&]+)/.exec(apiPath);
  if (!match) {
    return pages[0] || { data: [], cursor: {} };
  }
  const index = parseInt(decodeURIComponent(match[1]), 10);
  return pages[index] || { data: [], cursor: {} };
}

const Server = {
  EncodeUri(text) {
    return encodeURIComponent(text);
  },
  Invalidate(prefix) {
    state.invalidated.push(prefix);
  },
  Resource(apiPath, version) {
    state.resourceCalls.push({ path: apiPath, version });
    if (apiPath.startsWith("/api/model")) {
      return { json: state.catalog };
    }
    const contextMatch = /^\/api\/experimental\/session\/([^/]+)\/context\/usage/.exec(apiPath);
    if (contextMatch) {
      const usage = state.contextUsage[contextMatch[1]];
      return { json: usage != null ? { data: usage } : null };
    }
    const match = /^\/api\/session\/([^/]+)\/message/.exec(apiPath);
    if (match) {
      return { json: messagePageFor(match[1], apiPath) };
    }
    return { json: null };
  },
  OnEvent(prefix) {
    if (!state.events[prefix]) state.events[prefix] = makeSignal();
    return state.events[prefix];
  },
};

const I18n = {
  T(key, args) {
    let text = typeof locale[key] === "string" ? locale[key] : key;
    if (args) {
      for (const k of Object.keys(args)) {
        text = text.split("{{" + k + "}}").join(String(args[k]));
      }
    }
    return text;
  },
  Locale() {
    return { id: locale === ru ? "ru" : "en" };
  },
};

const services = { Sessions, Server, I18n, Models, Store, Popover, Layout };
const design = { changed: null, slots: {}, popover: null, settingsPage: null, disposing: makeSignal() };

const ctx = {
  GetService(name) {
    return services[name];
  },
  CreateSignal() {
    design.changed = makeSignal();
    return design.changed;
  },
  Disposing: design.disposing,
  AddComposerPill() {
    throw new Error("composer pill must not be registered: the dock slot replaces it");
  },
  AddPopover(spec) {
    design.popover = spec;
    return { Withdraw() {}, Refresh() {} };
  },
  AddSettingsPage(spec) {
    design.settingsPage = spec;
    return { Withdraw() {}, Refresh() {} };
  },
  AddSlot(spec) {
    design.slots[spec.id] = spec;
    return { Withdraw() {}, Refresh() {} };
  },
};

const plugin = require(path.join(__dirname, "..", "plugins", "session-stats", "init.js"));
plugin.setup(ctx);

assert(design.slots.dock, "dock slot registered");
assert.strictEqual(design.slots.dock.at, "composer.before");
assert.strictEqual(design.slots.header.at, "session.header");
assert(design.popover, "popover registered");
assert.strictEqual(design.popover.id, "stats");
assert(design.settingsPage, "settings page registered");
assert.strictEqual(design.settingsPage.id, "settings");
assert.strictEqual(state.stores.position && state.stores.position.value, "left", "position defaults to left");

function emit(type, data) {
  const signal = state.events[type];
  assert(signal, "no listener for " + type);
  for (const cb of signal.conns) cb({ type, data });
}

function runPendingTick() {
  const pending = state.delays.filter((h) => !h.canceled && !h.ran);
  assert(pending.length > 0, "expected a scheduled tick");
  const h = pending[pending.length - 1];
  h.ran = true;
  h.cb();
}

function walk(node, visit) {
  if (node == null) return null;
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = walk(item, visit);
      if (found) return found;
    }
    return null;
  }
  if (typeof node === "object" && node.kind) {
    const hit = visit(node);
    if (hit) return hit;
    for (const arg of node.args) {
      const found = walk(arg, visit);
      if (found) return found;
    }
  }
  return null;
}

function findKind(node, kind) {
  return walk(node, (n) => (n.kind === kind ? n : null));
}

function findKeyed(node, key) {
  return walk(node, (n) => {
    const props = n.args[0];
    return props != null && typeof props === "object" && !Array.isArray(props) && props.key === key ? n : null;
  });
}

function texts(node, out) {
  out = out || [];
  if (node == null) return out;
  if (Array.isArray(node)) {
    for (const n of node) texts(n, out);
    return out;
  }
  if (typeof node === "object" && node.kind) {
    if (node.kind === "text" || node.kind === "icon") out.push(node.args[0]);
    for (const r of node.args.slice(1)) texts(r, out);
  }
  return out;
}

function findRow(node, key) {
  return walk(node, (n) => {
    if (n.kind !== "row") return null;
    const props = n.args[0];
    return props != null && props.key === key ? n : null;
  });
}

const view = {
  Memo(key, version, build) {
    return build();
  },
  Handler(fn) {
    return fn;
  },
  dark: true,
  reducedMotion: false,
};

assert.strictEqual(renderDock("", "/tmp", true), null, "draft has no widget");
assert.strictEqual(renderDock("", "/tmp", false), null, "empty session id has no widget");

function renderDock(sessionId, directory, draft) {
  return design.slots.dock.render(view, { sessionId, directory, draft: draft === true });
}

function pillInfo(sessionId, directory) {
  const dock = renderDock(sessionId, directory, false);
  if (dock == null) return null;
  const pill = findKind(dock, "pill");
  if (!pill) return null;
  const props = pill.args[0];
  return {
    dock,
    pill,
    label: props.text,
    icon: props.icon,
    tone: props.tone,
    drag: findKeyed(dock, "stats-drag"),
    caret: findKeyed(dock, "session-stats-details"),
  };
}

function panelOf(sessionId, directory) {
  return design.popover.render(view, { data: { sessionId, directory } });
}

function activeLaneOf(dock) {
  for (const lane of ["left", "center", "right"]) {
    const zone = findKeyed(dock, "stats-lane-" + lane);
    if (zone && findKind(zone, "dragItem")) return lane;
  }
  return null;
}

function dropOn(lane) {
  const dock = renderDock(sid, "/tmp", false);
  const zone = findKeyed(dock, "stats-lane-" + lane);
  assert(zone, "lane present: " + lane);
  zone.args[0].onDrop({ data: "session-stats-widget" });
}

function modelCalls() {
  return state.resourceCalls.filter((c) => c.path.startsWith("/api/model"));
}

// ---------------------------------------------------------------------------------------------
// 1. Paid session: server cost is authoritative, cache hit is shown, no model catalog is read.

const sid = "ses_test";
state.routed = { id: sid };
state.sessions[sid] = {
  id: sid,
  directory: "/tmp",
  cost: 0.0727,
  version: 5,
  messagesVersion: 5,
  busy: false,
  usage: { input: 2000, output: 40, reasoning: 0, cacheRead: 12000, cacheWrite: 0 },
};
state.messagePages[sid] = [
  {
    data: [
      {
        id: "msg_2",
        type: "assistant",
        time: { created: 4000, firstToken: 5000, streamed: 7000, completed: 7200 },
        tokens: { input: 100, output: 40, reasoning: 0, cache: { read: 0, write: 0 } },
        content: [{ type: "text", text: "hi" }],
      },
      {
        id: "msg_1",
        type: "assistant",
        time: { created: 500, firstToken: 1000, streamed: 3000, completed: 3200 },
        tokens: { input: 900, output: 80, reasoning: 20, cache: { read: 0, write: 0 } },
        content: [{ type: "text", text: "hello" }, { type: "reasoning", text: "r".repeat(80) }],
      },
    ],
    cursor: {},
  },
];

// Context usage endpoint is still loading here: local last-step fallback is shown.
let pill = pillInfo(sid, "/tmp");
assert.strictEqual(pill.label, "20 tok/s \u00b7 $0.073 \u00b7 cache 85.71%", "paid pill label: " + pill.label);
assert.strictEqual(pill.icon, "bolt");
assert.strictEqual(pill.tone, "accent", "idle pill icon is accent blue, like the header chip");
assert.strictEqual(modelCalls().length, 0, "paid session must not read /api/model");
assert.strictEqual(activeLaneOf(pill.dock), "left", "widget starts in the left lane");
assert.strictEqual(findKind(pill.drag, "pill"), pill.pill, "drag item wraps the pill");

const header = design.slots.header.render(view, { sessionId: sid, directory: "/tmp", compact: false });
assert.deepStrictEqual(texts(header), ["bolt", "20 tok/s", "\u00b7", "$0.073", "\u00b7", "cache 85.71%"]);
assert.strictEqual(header.args[0].role, "button");
assert.strictEqual(typeof header.args[0].onHover, "function", "header chip opens details on hover");
assert.strictEqual(typeof header.args[0].onPress, "function", "header chip pins details on click");
// Header chip colors match the native pill: accent bolt while idle, one neutral text color for the label.
assert.strictEqual(header.args[1][0].args[1].color, "text-interactive", "idle header bolt matches the pill accent blue");
for (const child of header.args[1].slice(1)) {
    assert.strictEqual(child.args[1].color, "text-chrome", "header label uses one neutral text color");
}
assert.strictEqual(design.slots.header.render(view, { sessionId: sid, compact: true }), null, "compact header hidden");

let panel = panelOf(sid, "/tmp");
assert.deepStrictEqual(texts(findRow(panel, "stats-speed")), ["Speed", "20 tok/s \u00b7 last step"]);
assert.deepStrictEqual(texts(findRow(panel, "stats-average")), ["Average", "35 tok/s"]);
assert.deepStrictEqual(texts(findRow(panel, "stats-cost")), ["Session cost", "$0.073"]);
assert.deepStrictEqual(texts(findRow(panel, "stats-cache")), ["Cache hit", "85.71%"]);
assert.deepStrictEqual(texts(findRow(panel, "stats-tokens")), ["Last step tokens", "14K in \u00b7 40 out"]);
assert(!texts(panel).includes(en["hint.cost"]), "estimate hint hidden for server cost");

// Caret opens the details popover anchored to the pill.
pill.caret.args[0].onPress();
let popoverCall = state.popoverCalls[state.popoverCalls.length - 1];
assert.strictEqual(popoverCall.id, "stats");
assert.strictEqual(popoverCall.anchorKey, "session-stats-widget");
assert.strictEqual(popoverCall.triggerKey, "session-stats-details");
assert.strictEqual(popoverCall.side, "top");
assert.strictEqual(popoverCall.align, "start");
assert.deepStrictEqual(popoverCall.data, { sessionId: sid, directory: "/tmp" });
Popover.Close();

// ---------------------------------------------------------------------------------------------
// 2. Drag and drop between the three lanes: center, right, and back to left.

const positionStore = state.stores.position;
assert.strictEqual(positionStore.setCalls.length, 0);

pill.drag.args[0].onDragStart();
let dock = renderDock(sid, "/tmp", false);
assert.strictEqual(findKeyed(dock, "stats-lane-left").args[0].fill, "bg-weak", "lanes light up while dragging");
assert.strictEqual(activeLaneOf(dock), "left", "pill stays mounted while dragging");

findKeyed(dock, "stats-lane-center").args[0].onDragOver();
dock = renderDock(sid, "/tmp", false);
assert.strictEqual(findKeyed(dock, "stats-lane-center").args[0].fill, "accent-subtle", "hovered lane highlighted");
assert.strictEqual(findKeyed(dock, "stats-lane-right").args[0].fill, "bg-weak");

dropOn("center");
assert.strictEqual(positionStore.value, "center", "dropping on the middle lane saves center");
assert.deepStrictEqual(positionStore.setCalls, ["center"]);
dock = renderDock(sid, "/tmp", false);
assert.strictEqual(activeLaneOf(dock), "center", "pill renders in the middle lane");
assert.strictEqual(findKeyed(dock, "stats-lane-center").args[0].fill, undefined, "lane highlight cleared after drop");
assert.strictEqual(pillInfo(sid, "/tmp").label, "20 tok/s \u00b7 $0.073 \u00b7 cache 85.71%", "pill content unchanged by moving");
assert.deepStrictEqual(texts(findKind(findKeyed(dock, "session-stats-details"), "icon")), ["chevron-down"]);
findKeyed(dock, "session-stats-details").args[0].onPress();
assert.strictEqual(state.popoverCalls[state.popoverCalls.length - 1].align, "center", "centered pill aligns popover centered");
Popover.Close();

dropOn("center");
assert.deepStrictEqual(positionStore.setCalls, ["center"], "dropping on the same lane writes nothing");

dropOn("right");
assert.strictEqual(positionStore.value, "right", "dropping on the right lane saves right");
dock = renderDock(sid, "/tmp", false);
assert.strictEqual(activeLaneOf(dock), "right", "pill renders in the right lane");
findKeyed(dock, "session-stats-details").args[0].onPress();
assert.strictEqual(state.popoverCalls[state.popoverCalls.length - 1].align, "end", "right pill aligns popover to the end");
Popover.Close();

// Drag item ignores foreign drop payloads from another group or item.
const foreign = findKeyed(renderDock(sid, "/tmp", false), "stats-lane-left");
foreign.args[0].onDrop({ data: "something-else" });
assert.strictEqual(positionStore.value, "right", "foreign drop payload ignored");

// Store changes from another window or a stored value update the position too.
positionStore.setExternal("center");
assert.strictEqual(activeLaneOf(renderDock(sid, "/tmp", false)), "center", "external store change moves the pill");
positionStore.setExternal("left");
assert.strictEqual(activeLaneOf(renderDock(sid, "/tmp", false)), "left", "left restored through the store");

// Russian locale follows the interface language.
locale = ru;
const ruPill = pillInfo(sid, "/tmp");
assert.strictEqual(ruPill.label, "20 tok/s \u00b7 $0.073 \u00b7 \u043a\u044d\u0448 85.71%");
const ruPanel = panelOf(sid, "/tmp");
assert.deepStrictEqual(texts(findRow(ruPanel, "stats-cost")), ["\u0421\u0442\u043e\u0438\u043c\u043e\u0441\u0442\u044c \u0441\u0435\u0441\u0441\u0438\u0438", "$0.073"]);
assert.deepStrictEqual(texts(findRow(ruPanel, "stats-cache")), ["\u041f\u043e\u043f\u0430\u0434\u0430\u043d\u0438\u0435 \u0432 \u043a\u044d\u0448", "85.71%"]);
assert.deepStrictEqual(texts(findRow(ruPanel, "stats-speed")), [
  "\u0421\u043a\u043e\u0440\u043e\u0441\u0442\u044c",
  "20 tok/s \u00b7 \u043f\u043e\u0441\u043b\u0435\u0434\u043d\u0438\u0439 \u0448\u0430\u0433",
]);
assert.strictEqual(findKeyed(ruPill.dock, "session-stats-details").args[0].label, "\u041e\u0442\u043a\u0440\u044b\u0442\u044c \u043f\u043e\u0434\u0440\u043e\u0431\u043d\u043e\u0441\u0442\u0438 \u0441\u0442\u0430\u0442\u0438\u0441\u0442\u0438\u043a\u0438 \u0441\u0435\u0441\u0441\u0438\u0438");
locale = en;

// ---------------------------------------------------------------------------------------------
// 3. Live streaming speed from deltas.

state.now = 10000;
emit("session.step.first-token", { sessionID: sid, assistantMessageID: "msg_3" });
state.now = 10250;
emit("session.text.delta", { sessionID: sid, assistantMessageID: "msg_3", delta: "x".repeat(200) });
state.now = 11000;
emit("session.reasoning.delta", { sessionID: sid, assistantMessageID: "msg_3", delta: "y".repeat(200) });
const pendingAt11000 = state.delays.filter((h) => !h.canceled && !h.ran);
assert.strictEqual(pendingAt11000.length, 1, "one coalesced ticker while streaming");
runPendingTick();
pill = pillInfo(sid, "/tmp");
assert.strictEqual(pill.label, "100 tok/s \u00b7 $0.073 \u00b7 cache 85.71%", "live pill label: " + pill.label);
assert.strictEqual(pill.tone, "success", "live pill icon turns green");
panel = panelOf(sid, "/tmp");
assert.deepStrictEqual(texts(findRow(panel, "stats-speed")), ["Speed", "100 tok/s \u00b7 live"]);
let liveHeader = design.slots.header.render(view, { sessionId: sid, directory: "/tmp", compact: false });
assert.deepStrictEqual(texts(liveHeader), ["bolt", "100 tok/s", "\u00b7", "$0.073", "\u00b7", "cache 85.71%"]);
assert.strictEqual(liveHeader.args[1][0].args[1].color, "status-success", "live header bolt turns green");
for (const child of liveHeader.args[1].slice(1)) {
    assert.strictEqual(child.args[1].color, "text-chrome", "live header numbers stay neutral like the pill label");
}

// Unrelated session's deltas do not affect this session.
emit("session.text.delta", { sessionID: "ses_other", assistantMessageID: "msg_x", delta: "z".repeat(4000) });
runPendingTick();
pill = pillInfo(sid, "/tmp");
assert.strictEqual(pill.label, "100 tok/s \u00b7 $0.073 \u00b7 cache 85.71%", "foreign delta ignored: " + pill.label);

// ---------------------------------------------------------------------------------------------
// 4. Step settles: live estimate is replaced by exact tokens/time, cache hit updates.

state.sessions[sid].messagesVersion = 6;
state.sessions[sid].usage = { input: 1500, output: 180, reasoning: 20, cacheRead: 12000, cacheWrite: 0 };
state.messagePages[sid] = [
  {
    data: [
      {
        id: "msg_3",
        type: "assistant",
        time: { created: 9500, firstToken: 10000, streamed: 11000, completed: 11050 },
        tokens: { input: 1500, output: 180, reasoning: 20, cache: { read: 12000, write: 0 } },
        content: [{ type: "text", text: "done" }, { type: "reasoning", text: "r".repeat(100) }],
      },
      ...state.messagePages[sid][0].data,
    ],
    cursor: {},
  },
];
state.now = 11200;
emit("session.step.streamed", { sessionID: sid, assistantMessageID: "msg_3" });
pill = pillInfo(sid, "/tmp");
assert.strictEqual(pill.label, "200 tok/s \u00b7 $0.073 \u00b7 cache 88.89%", "settled pill label: " + pill.label);
assert.strictEqual(pill.tone, "accent", "settled pill icon returns to accent blue");
panel = panelOf(sid, "/tmp");
assert.deepStrictEqual(texts(findRow(panel, "stats-average")), ["Average", "68 tok/s"]);
assert.deepStrictEqual(texts(findRow(panel, "stats-cache")), ["Cache hit", "88.89%"]);
assert.deepStrictEqual(texts(findRow(panel, "stats-tokens")), ["Last step tokens", "13.5K in \u00b7 200 out"]);

// Server context usage cache hit (what the Context tab shows) takes precedence over the local value.
state.contextUsage[sid] = {
  cache: {
    session: { input: 126, cacheRead: 9874, cacheWrite: 0 },
    last: { input: 10, cacheRead: 90, cacheWrite: 0 },
    misses: 0,
  },
};
pill = pillInfo(sid, "/tmp");
assert.strictEqual(pill.label, "200 tok/s \u00b7 $0.073 \u00b7 cache 98.74%", "server cache pill: " + pill.label);
panel = panelOf(sid, "/tmp");
assert.deepStrictEqual(texts(findRow(panel, "stats-cache")), ["Cache hit", "98.74%"]);
assert.deepStrictEqual(texts(design.slots.header.render(view, { sessionId: sid, directory: "/tmp", compact: false })), [
  "bolt",
  "200 tok/s",
  "\u00b7",
  "$0.073",
  "\u00b7",
  "cache 98.74%",
]);
const contextCalls = state.resourceCalls.filter((c) => c.path.includes("/context/usage"));
assert(contextCalls.length > 0, "context usage endpoint read");
assert.strictEqual(contextCalls[contextCalls.length - 1].path, `/api/experimental/session/${sid}/context/usage?topItems=1`);
assert.strictEqual(contextCalls[contextCalls.length - 1].version, 6);

// Empty session sums fall back to the last step ratio rounded to a whole percent, as the tab does.
state.contextUsage[sid].cache.session = { input: 0, cacheRead: 0, cacheWrite: 0 };
pill = pillInfo(sid, "/tmp");
assert.strictEqual(pill.label, "200 tok/s \u00b7 $0.073 \u00b7 cache 90%", "context last-step fallback: " + pill.label);
delete state.contextUsage[sid];

// ---------------------------------------------------------------------------------------------
// 5. Stale live estimate: ticker stops once deltas go stale.

state.now = 10000 + 50000;
emit("session.step.first-token", { sessionID: sid, assistantMessageID: "msg_4" });
state.now += 250;
emit("session.text.delta", { sessionID: sid, assistantMessageID: "msg_4", delta: "q".repeat(400) });
state.now += 3000;
runPendingTick();
const activeTicks = state.delays.filter((h) => !h.canceled && !h.ran);
assert.strictEqual(activeTicks.length, 0, "ticker stops once deltas go stale");

// ---------------------------------------------------------------------------------------------
// 6. OpenCode Go: server cost is $0, price is estimated from /api/model catalog prices.

const goId = "ses_go";
state.sessions[goId] = {
  id: goId,
  directory: "/tmp",
  cost: 0,
  version: 7,
  messagesVersion: 7,
  busy: false,
  usage: { input: 10000, output: 5000, reasoning: 1000, cacheRead: 40000, cacheWrite: 10000 },
};
state.messagePages[goId] = [
  {
    data: [
      {
        id: "msg_g2",
        type: "assistant",
        model: { providerID: "opencode-go", id: "deepseek-v4.1-flash" },
        cost: 0,
        time: { created: 10000, firstToken: 10500, streamed: 30500, completed: 30600 },
        tokens: { input: 10000, output: 5000, reasoning: 1000, cache: { read: 40000, write: 10000 } },
        content: [{ type: "text", text: "ok" }, { type: "reasoning", text: "r".repeat(1000) }],
      },
    ],
    cursor: { next: "1" },
  },
  {
    data: [
      {
        id: "msg_g1",
        type: "assistant",
        model: { providerID: "opencode-go", id: "deepseek-v4.1-flash" },
        cost: 0,
        time: { created: 0, firstToken: 1000, streamed: 41000, completed: 41100 },
        tokens: { input: 100000, output: 10000, reasoning: 0, cache: { read: 0, write: 0 } },
        content: [],
      },
    ],
    cursor: {},
  },
];
const goCatalog = {
  location: { directory: "/tmp" },
  data: [
    {
      providerID: "opencode-go",
      id: "deepseek-v4.1-flash",
      modelID: "deepseek-v4.1-flash",
      cost: [{ input: 0.15, output: 0.6, cache: { read: 0.003, write: 0 } }],
    },
    {
      providerID: "acme",
      id: "tier-model",
      modelID: "tier-model",
      cost: [
        { input: 1, output: 2, cache: { read: 0.5, write: 0 } },
        { tier: { type: "context", size: 1000 }, input: 2, output: 4, cache: { read: 1, write: 0 } },
      ],
    },
  ],
};
state.contextUsage[goId] = {
  cache: {
    session: { input: 126, cacheRead: 9874, cacheWrite: 0 },
    last: { input: 10, cacheRead: 90, cacheWrite: 0 },
    misses: 0,
  },
};

// While the catalog resource has not answered yet, the price stays $0.00 (not yet estimated).
state.catalog = null;
state.routed = { id: goId };
let goPill = pillInfo(goId, "/tmp");
assert.strictEqual(goPill.label, "300 tok/s \u00b7 $0.00 \u00b7 cache 98.74%", "go loading pill: " + goPill.label);
let goPanel = panelOf(goId, "/tmp");
assert.deepStrictEqual(texts(findRow(goPanel, "stats-cost")), ["Session cost", "$0.00"]);
assert(!texts(goPanel).includes(en["hint.cost"]));

// Catalog arrives: the total is summed over both message pages with the catalog prices.
state.catalog = goCatalog;
goPill = pillInfo(goId, "/tmp");
assert.strictEqual(goPill.label, "300 tok/s \u00b7 ~$0.026 \u00b7 cache 98.74%", "go pill: " + goPill.label);
assert.deepStrictEqual(texts(design.slots.header.render(view, { sessionId: goId, directory: "/tmp", compact: false })), [
  "bolt",
  "300 tok/s",
  "\u00b7",
  "~$0.026",
  "\u00b7",
  "cache 98.74%",
]);
goPanel = panelOf(goId, "/tmp");
assert.deepStrictEqual(texts(findRow(goPanel, "stats-cost")), ["Session cost (estimate)", "~$0.026"]);
assert.deepStrictEqual(texts(findRow(goPanel, "stats-cache")), ["Cache hit", "98.74%"]);
assert.deepStrictEqual(texts(findRow(goPanel, "stats-tokens")), ["Last step tokens", "60K in \u00b7 6K out"]);
assert(texts(goPanel).includes(en["hint.cost"]), "estimate hint shown");

const lastModelCall = modelCalls()[modelCalls().length - 1];
assert.strictEqual(lastModelCall.path, "/api/model?location%5Bdirectory%5D=%2Ftmp");
const pageCalls = state.resourceCalls.filter((c) => c.path.startsWith(`/api/session/${goId}/message`));
assert(pageCalls.some((c) => c.path.includes("limit=100&order=desc") && c.version === 7), "newest page read with messagesVersion");
assert(pageCalls.some((c) => c.path.includes("cursor=1") && c.version === 0), "older page read via cursor");
assert.strictEqual(new Set(pageCalls.map((c) => c.path)).size, 2, "two message pages read for the Go session");

// Catalog changes: modelsVersion advances, the catalog resource is invalidated and read again.
const modelCallsBefore = modelCalls().length;
Models.Changed.conns.forEach((cb) => cb());
assert(state.invalidated.includes("/api/model"), "catalog resource invalidated on Models.Changed");
pillInfo(goId, "/tmp");
const modelCallsAfter = modelCalls();
assert.strictEqual(modelCallsAfter.length, modelCallsBefore + 1);
assert.strictEqual(modelCallsAfter[modelCallsAfter.length - 1].version, 1);

// ---------------------------------------------------------------------------------------------
// 7. Context pricing tier: the largest tier the prompt exceeds applies.

const tierId = "ses_tier";
state.routed = { id: tierId };
state.sessions[tierId] = {
  id: tierId,
  directory: "/tmp",
  cost: 0,
  version: 1,
  messagesVersion: 1,
  busy: false,
  usage: { input: 800, output: 100, reasoning: 0, cacheRead: 500, cacheWrite: 0 },
};
state.messagePages[tierId] = [
  {
    data: [
      {
        id: "msg_t",
        type: "assistant",
        model: { providerID: "acme", id: "tier-model" },
        cost: 0,
        time: { created: 0, firstToken: 0, streamed: 1000, completed: 1100 },
        tokens: { input: 800, output: 100, reasoning: 0, cache: { read: 500, write: 0 } },
        content: [{ type: "text", text: "ok" }],
      },
    ],
    cursor: {},
  },
];
const tierPill = pillInfo(tierId, "/tmp");
assert.strictEqual(tierPill.label, "100 tok/s \u00b7 ~$0.0025 \u00b7 cache 38.46%", "tier pill: " + tierPill.label);

// ---------------------------------------------------------------------------------------------
// 7b. Settings page: widget visibility, metric filters, position, hover and the settings link.

const settingsPage = design.settingsPage;
const renderSettings = () => settingsPage.render(view, {});
const switchNode = (sp, id) => findKeyed(sp, id + "-switch");
let sp = renderSettings();
assert.strictEqual(switchNode(sp, "session-stats-top").args[0].checked, true);
assert.strictEqual(switchNode(sp, "session-stats-bottom").args[0].checked, true);
assert.strictEqual(switchNode(sp, "session-stats-speed").args[0].checked, true);
assert.strictEqual(switchNode(sp, "session-stats-cost").args[0].checked, true);
assert.strictEqual(switchNode(sp, "session-stats-cache").args[0].checked, true);
assert.strictEqual(switchNode(sp, "session-stats-hover").args[0].checked, true);

// Top widget off hides the header chip but keeps the bottom widget.
switchNode(sp, "session-stats-top").args[0].onChange({ checked: false });
assert.strictEqual(state.stores.settings.value.top, false);
assert.strictEqual(design.slots.header.render(view, { sessionId: sid, directory: "/tmp", compact: false }), null, "top widget hidden");
assert.notStrictEqual(renderDock(sid, "/tmp", false), null, "bottom widget stays");

// Bottom widget off hides the dock widget.
sp = renderSettings();
switchNode(sp, "session-stats-bottom").args[0].onChange({ checked: false });
assert.strictEqual(state.stores.settings.value.bottom, false);
assert.strictEqual(renderDock(sid, "/tmp", false), null, "bottom widget hidden");

// Restore both.
sp = renderSettings();
switchNode(sp, "session-stats-top").args[0].onChange({ checked: true });
switchNode(sp, "session-stats-bottom").args[0].onChange({ checked: true });
assert.notStrictEqual(renderDock(sid, "/tmp", false), null);
assert.notStrictEqual(design.slots.header.render(view, { sessionId: sid, directory: "/tmp", compact: false }), null);

// Metric toggles filter both widget labels and the details panel.
sp = renderSettings();
switchNode(sp, "session-stats-speed").args[0].onChange({ checked: false });
let filtered = pillInfo(sid, "/tmp");
assert.strictEqual(filtered.label, "$0.073 \u00b7 cache 88.89%", "speed hidden: " + filtered.label);
let filteredHeader = design.slots.header.render(view, { sessionId: sid, directory: "/tmp", compact: false });
assert.deepStrictEqual(texts(filteredHeader), ["bolt", "$0.073", "\u00b7", "cache 88.89%"]);
let filteredPanel = panelOf(sid, "/tmp");
assert.strictEqual(findRow(filteredPanel, "stats-speed"), null, "speed row hidden");
assert.strictEqual(findRow(filteredPanel, "stats-average"), null, "average row hidden");
assert(findRow(filteredPanel, "stats-cost"), "cost row stays");
assert(!texts(filteredPanel).includes(en["hint"]), "speed hint hidden");

sp = renderSettings();
switchNode(sp, "session-stats-cost").args[0].onChange({ checked: false });
filtered = pillInfo(sid, "/tmp");
assert.strictEqual(filtered.label, "cache 88.89%", "cost hidden: " + filtered.label);
filteredHeader = design.slots.header.render(view, { sessionId: sid, directory: "/tmp", compact: false });
assert.deepStrictEqual(texts(filteredHeader), ["bolt", "cache 88.89%"]);
filteredPanel = panelOf(sid, "/tmp");
assert.strictEqual(findRow(filteredPanel, "stats-cost"), null, "cost row hidden");

sp = renderSettings();
switchNode(sp, "session-stats-cache").args[0].onChange({ checked: false });
filtered = pillInfo(sid, "/tmp");
assert.strictEqual(filtered.label, "\u2014", "all metrics hidden: " + filtered.label);
filteredHeader = design.slots.header.render(view, { sessionId: sid, directory: "/tmp", compact: false });
assert.deepStrictEqual(texts(filteredHeader), ["bolt", "\u2014"]);
filteredPanel = panelOf(sid, "/tmp");
assert.strictEqual(findRow(filteredPanel, "stats-cache"), null, "cache row hidden");
assert(findRow(filteredPanel, "stats-tokens"), "tokens row stays");

sp = renderSettings();
switchNode(sp, "session-stats-speed").args[0].onChange({ checked: true });
switchNode(sp, "session-stats-cost").args[0].onChange({ checked: true });
switchNode(sp, "session-stats-cache").args[0].onChange({ checked: true });

// Position segmented control moves the widget and is reflected in the dock.
sp = renderSettings();
const seg = findKeyed(sp, "session-stats-position-seg");
assert.strictEqual(seg.args[0].value, "left");
seg.args[0].onChange({ value: "right" });
assert.strictEqual(positionStore.value, "right");
assert.strictEqual(activeLaneOf(renderDock(sid, "/tmp", false)), "right", "settings position moves the widget");
sp = renderSettings();
findKeyed(sp, "session-stats-position-seg").args[0].onChange({ value: "left" });
assert.strictEqual(activeLaneOf(renderDock(sid, "/tmp", false)), "left");

// Settings link inside the details panel closes the popover and opens the settings page.
Popover.Open({ id: "stats", anchorKey: "session-stats-widget", data: { sessionId: sid, directory: "/tmp" } });
let linkPanel = panelOf(sid, "/tmp");
let settingsLink = findKeyed(linkPanel, "stats-settings-link");
assert(settingsLink, "settings link present in details panel");
settingsLink.args[0].onPress();
assert.strictEqual(state.openedSettings[state.openedSettings.length - 1], "settings", "settings page opened");
assert.strictEqual(state.popoverOpen, false, "details popover closed after opening settings");

// Hover over the bottom widget opens the details popover after a short delay; moving into the
// popover keeps it open and leaving it closes.
Popover.Close();
let hoverDock = renderDock(sid, "/tmp", false);
findKeyed(hoverDock, "stats-widget-group").args[0].onHover({ entered: true });
let hoverTimer = state.delays.filter((h) => !h.canceled && !h.ran && h.seconds === 0.55).pop();
assert(hoverTimer, "hover schedules the details popup");
assert.strictEqual(Popover.IsOpen("stats"), false, "popup waits for the hover delay");
hoverTimer.ran = true;
hoverTimer.cb();
assert.strictEqual(Popover.IsOpen("stats"), true, "hover opens the details popup");
let hoverCall = state.popoverCalls[state.popoverCalls.length - 1];
assert.strictEqual(hoverCall.triggerKey, "session-stats-widget");
assert.strictEqual(hoverCall.side, "top");
assert.strictEqual(hoverCall.align, "start");

const hoverPanel = panelOf(sid, "/tmp");
hoverPanel.args[0].onHover({ entered: true });
hoverPanel.args[0].onHover({ entered: false });
let closeTimer = state.delays.filter((h) => !h.canceled && !h.ran && h.seconds === 0.3).pop();
assert(closeTimer, "leaving the popup schedules close");
closeTimer.ran = true;
closeTimer.cb();
assert.strictEqual(Popover.IsOpen("stats"), false, "leaving the popup closes it");

// Hover over the header chip opens the same popup on the header side.
Popover.Close();
const hoverHeader = design.slots.header.render(view, { sessionId: sid, directory: "/tmp", compact: false });
hoverHeader.args[0].onHover({ entered: true });
const headerHoverTimer = state.delays.filter((h) => !h.canceled && !h.ran && h.seconds === 0.55).pop();
assert(headerHoverTimer, "header hover schedules the details popup");
headerHoverTimer.ran = true;
headerHoverTimer.cb();
assert.strictEqual(Popover.IsOpen("stats"), true, "header hover opens details");
const headerHoverCall = state.popoverCalls[state.popoverCalls.length - 1];
assert.strictEqual(headerHoverCall.anchorKey, `js:session-stats:slot:session.header:header:${sid}`);
assert.strictEqual(headerHoverCall.side, "bottom");
assert.strictEqual(headerHoverCall.align, "end");
Popover.Close();

// Hover setting off: hovering no longer opens the popup.
sp = renderSettings();
switchNode(sp, "session-stats-hover").args[0].onChange({ checked: false });
findKeyed(renderDock(sid, "/tmp", false), "stats-widget-group").args[0].onHover({ entered: true });
assert.strictEqual(state.delays.filter((h) => !h.canceled && !h.ran && h.seconds === 0.55).length, 0, "hover disabled");
sp = renderSettings();
switchNode(sp, "session-stats-hover").args[0].onChange({ checked: true });

// ---------------------------------------------------------------------------------------------
// 8. Routed session switch resets live state; unknown sessions and drafts hide the widget.

state.routed = { id: "ses_new" };
Sessions.RoutedChanged.conns.forEach((cb) => cb({ id: "ses_new" }));
assert.strictEqual(renderDock("ses_new", "/tmp", false), null, "unknown session hidden");
assert.strictEqual(renderDock("", "/tmp", false), null, "draft hidden");
assert.strictEqual(design.slots.header.render(view, { sessionId: "ses_new", compact: false }), null);
state.sessions.ses_new = { id: "ses_new", directory: "/tmp", cost: 0, version: 1, messagesVersion: 1, busy: true };
state.messagePages.ses_new = [];
const modelCallsBeforeEmpty = modelCalls().length;
pill = pillInfo("ses_new", "/tmp");
assert.strictEqual(pill.label, "\u2014 tok/s \u00b7 $0.00", "empty session label: " + pill.label);
assert.strictEqual(modelCalls().length, modelCallsBeforeEmpty, "empty session must not read /api/model");

design.disposing.Fire();
console.log("ALL TESTS PASSED");
