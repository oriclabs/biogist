// A small stand-in for the extension APIs BioGist's background uses, enough
// to run the real background scripts in a vm context. State that the
// browser keeps (storage, tabs) lives in `world`, so a test can throw the
// context away, as Chrome does with an idle service worker, and load the
// background again over the same state.

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const SRC = path.join(__dirname, "..", "..", "..", "src", "extension");

function event() {
  const listeners = [];
  return {
    listeners,
    addListener: (fn) => listeners.push(fn),
    removeListener: (fn) => { const i = listeners.indexOf(fn); if (i >= 0) listeners.splice(i, 1); },
    hasListener: (fn) => listeners.includes(fn),
    dispatch: (...args) => listeners.map((fn) => fn(...args))
  };
}

function storageArea(world, name, onChanged) {
  const data = world.storage[name] || (world.storage[name] = {});
  const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
  return {
    get(keys) {
      const out = {};
      if (keys == null) Object.keys(data).forEach((k) => { out[k] = clone(data[k]); });
      else [].concat(keys).forEach((k) => { if (k in data) out[k] = clone(data[k]); });
      return Promise.resolve(out);
    },
    set(items) {
      if (world.quota && name === "session") {
        const size = JSON.stringify(Object.assign({}, data, items)).length;
        if (size > world.quota) return Promise.reject(new Error("QUOTA_BYTES quota exceeded"));
      }
      const changes = {};
      Object.keys(items).forEach((k) => {
        changes[k] = { oldValue: clone(data[k]), newValue: clone(items[k]) };
        data[k] = clone(items[k]);
      });
      onChanged.dispatch(changes, name);
      return Promise.resolve();
    },
    remove(keys) {
      const changes = {};
      [].concat(keys).forEach((k) => {
        if (k in data) { changes[k] = { oldValue: clone(data[k]) }; delete data[k]; }
      });
      if (Object.keys(changes).length) onChanged.dispatch(changes, name);
      return Promise.resolve();
    }
  };
}

// world.tabs: [{ id, url, title, status, active, windowId, blocked }]
function createWorld() {
  return {
    storage: {},
    tabs: [],
    nextTabId: 100,
    injected: {},        // tabId -> files injected so far
    executed: [],        // every executeScript call
    created: [],         // every tabs.create call
    broadcasts: [],      // runtime.sendMessage from the background
    pageEntities: {},    // tabId -> entities the fake content script reports
    alarms: {},
    quota: 0
  };
}

function createApi(world, ctx) {
  const onChanged = world.onChanged || (world.onChanged = event());
  const api = {
    runtime: {
      onMessage: event(),
      onMessageExternal: event(),
      onInstalled: event(),
      lastError: undefined,
      getURL: (p) => "chrome-extension://biogist-test/" + (p || ""),
      sendMessage(msg) {
        world.broadcasts.push(msg);
        return Promise.resolve();
      }
    },
    storage: {
      session: storageArea(world, "session", onChanged),
      local: storageArea(world, "local", onChanged),
      onChanged
    },
    tabs: {
      onUpdated: event(),
      onRemoved: event(),
      onActivated: event(),
      query(q) {
        const tabs = q && q.active ? world.tabs.filter((t) => t.active) : world.tabs.slice();
        return Promise.resolve(tabs.map((t) => Object.assign({}, t)));
      },
      get(id) {
        const tab = world.tabs.find((t) => t.id === id);
        return tab ? Promise.resolve(Object.assign({}, tab)) : Promise.reject(new Error("No tab"));
      },
      create(props) {
        const tab = { id: world.nextTabId++, url: props.url, title: props.url, status: "loading", active: !!props.active, windowId: 1 };
        world.tabs.push(tab);
        world.created.push(props);
        return Promise.resolve(Object.assign({}, tab));
      },
      // Stands in for content.js: answers "scan" only once it is injected,
      // and reports its entities to the background as content.js does.
      sendMessage(tabId, msg) {
        const tab = world.tabs.find((t) => t.id === tabId);
        if (!tab || !(world.injected[tabId] || []).includes("content.js")) {
          return Promise.reject(new Error("Could not establish connection. Receiving end does not exist."));
        }
        if (msg.type === "scan") {
          const entities = world.pageEntities[tabId] || [];
          ctx.deliver({ type: "entities-detected", entities, pageText: "text of " + tab.url, url: tab.url, title: tab.title }, { tab: Object.assign({}, tab) });
          return Promise.resolve({ count: entities.length });
        }
        return Promise.resolve({ ok: true });
      }
    },
    scripting: {
      executeScript(opts) {
        world.executed.push(opts);
        const tab = world.tabs.find((t) => t.id === opts.target.tabId);
        if (!tab || tab.blocked) return Promise.reject(new Error("Cannot access contents of the page"));
        if (opts.func) {
          const loaded = (world.injected[tab.id] || []).includes("content.js");
          return Promise.resolve([{ result: loaded }]);
        }
        world.injected[tab.id] = (world.injected[tab.id] || []).concat(opts.files);
        return Promise.resolve([{ result: undefined }]);
      }
    },
    action: {
      onClicked: event(),
      setBadgeText() {},
      setBadgeBackgroundColor() {}
    },
    alarms: {
      onAlarm: event(),
      create(name, info) { world.alarms[name] = info; },
      clear(name) { delete world.alarms[name]; return Promise.resolve(true); }
    },
    webNavigation: { onCommitted: event() },
    contextMenus: { onClicked: event(), create() {} },
    commands: { onCommand: event() },
    sidePanel: { open() { world.sidebarOpened = (world.sidebarOpened || 0) + 1; return Promise.resolve(); } },
    sidebarAction: {
      open() { world.sidebarOpened = (world.sidebarOpened || 0) + 1; return Promise.resolve(); },
      toggle() {}
    }
  };
  return api;
}

// Timers run 100 times faster, so a 20 s batch timeout takes 0.2 s.
function fastTimers() {
  return {
    setTimeout: (fn, ms) => setTimeout(fn, Math.ceil((ms || 0) / 100)),
    clearTimeout: (t) => clearTimeout(t)
  };
}

// Loads the background for "chrome" (service worker + importScripts) or
// "firefox" (manifest scripts in order) into a fresh context.
function loadBackground(platform, world) {
  const ctx = {};
  const api = createApi(world, ctx);
  const sandbox = Object.assign({ console, Promise, URL, Date, JSON, Set, Object }, fastTimers());
  sandbox.self = sandbox;
  if (platform === "chrome") sandbox.chrome = api;
  else sandbox.browser = api;
  sandbox.importScripts = (...files) => {
    files.forEach((f) => vm.runInContext(fs.readFileSync(path.join(SRC, "common", f), "utf8"), sandbox, { filename: f }));
  };
  vm.createContext(sandbox);

  const manifest = JSON.parse(fs.readFileSync(path.join(SRC, "platform", platform, "manifest.json"), "utf8"));
  if (platform === "chrome") {
    vm.runInContext(fs.readFileSync(path.join(SRC, "platform", "chrome", manifest.background.service_worker), "utf8"), sandbox);
  } else {
    manifest.background.scripts.forEach((f) => {
      const file = fs.existsSync(path.join(SRC, "platform", "firefox", f)) ? path.join(SRC, "platform", "firefox", f) : path.join(SRC, "common", f);
      vm.runInContext(fs.readFileSync(file, "utf8"), sandbox, { filename: f });
    });
  }

  // Sends a runtime message the way the browser does; resolves with the
  // reply, or undefined when the listener does not answer.
  ctx.deliver = (msg, sender) => new Promise((resolve) => {
    let answered = false;
    const results = api.runtime.onMessage.dispatch(msg, sender || {}, (resp) => { answered = true; resolve(resp); });
    if (!answered && !results.includes(true)) resolve(undefined);
  });
  ctx.api = api;
  ctx.sandbox = sandbox;
  return ctx;
}

const tick = (ms) => new Promise((r) => setTimeout(r, ms || 0));

async function waitFor(check, ms) {
  const end = Date.now() + (ms || 3000);
  while (Date.now() < end) {
    const v = await check();
    if (v) return v;
    await tick(5);
  }
  throw new Error("waitFor timed out");
}

module.exports = { createWorld, loadBackground, event, storageArea, tick, waitFor, SRC };
