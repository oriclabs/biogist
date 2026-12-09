// BioGist — tests for what the sidebar receives and sends:
// - pending-action.js: context-menu and shortcut actions handed over through
//   storage.session instead of a message sent after a guessed delay
// - biopeek-link.js: opening a data file link in BioPeek, or in the web
//   viewer when BioPeek is not installed
// - core.linkHtml: only http(s) page and API values become links

const { test } = require("node:test");
const assert = require("node:assert");
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const { createWorld, event, storageArea, tick } = require("./helpers/fake-browser");

const COMMON = path.join(__dirname, "..", "..", "src", "extension", "common");

function load(file, extra) {
  const sandbox = Object.assign({ console, Promise, Date, Set, Object }, extra || {});
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(COMMON, file), "utf8"), sandbox);
  return sandbox;
}

function storageApi() {
  const world = createWorld();
  world.onChanged = event();
  return {
    world,
    api: {
      storage: {
        session: storageArea(world, "session", world.onChanged),
        local: storageArea(world, "local", world.onChanged),
        onChanged: world.onChanged
      }
    }
  };
}

// ── pending-action.js ──

test("pending action: a sidebar that loads after the click takes the action once and clears it", async () => {
  const { BioGistPending } = load("pending-action.js");
  const { world, api } = storageApi();
  await BioGistPending.queue(api.storage.session, { type: "lookup", text: "BRCA1", windowId: 1 });

  const seen = [];
  await BioGistPending.listen(api, Promise.resolve(1), (a) => seen.push(a));
  await tick(5);
  assert.deepStrictEqual(seen.map((a) => [a.type, a.text]), [["lookup", "BRCA1"]]);
  assert.ok(!("pendingAction" in world.storage.session), "the action is removed");
});

test("pending action: a sidebar that is already open gets it through storage.onChanged", async () => {
  const { BioGistPending } = load("pending-action.js");
  const { api } = storageApi();
  const seen = [];
  await BioGistPending.listen(api, Promise.resolve(1), (a) => seen.push(a.type));
  await BioGistPending.queue(api.storage.session, { type: "scan-text", text: "TP53 rs123456", windowId: 1 });
  await tick(5);
  await BioGistPending.queue(api.storage.session, { type: "trigger-scan", windowId: 1 });
  await tick(5);
  assert.deepStrictEqual(seen, ["scan-text", "trigger-scan"]);
});

test("pending action: an action saved while the sidebar starts up runs once, not twice", async () => {
  const { BioGistPending } = load("pending-action.js");
  const { api } = storageApi();
  const seen = [];
  // Saved between listen() adding its listener and reading storage.
  const listening = BioGistPending.listen(api, Promise.resolve(1), (a) => seen.push(a.id));
  await BioGistPending.queue(api.storage.session, { type: "lookup", text: "EGFR" });
  await listening;
  await tick(5);
  assert.strictEqual(seen.length, 1);
});

test("pending action: a sidebar in another window, or a stale action, does nothing", async () => {
  const { BioGistPending } = load("pending-action.js");
  const { world, api } = storageApi();
  const seen = [];
  await BioGistPending.listen(api, Promise.resolve(2), (a) => seen.push(a));
  await BioGistPending.queue(api.storage.session, { type: "lookup", text: "KRAS", windowId: 1 });
  await tick(5);
  assert.strictEqual(seen.length, 0);
  assert.ok("pendingAction" in world.storage.session, "left for the sidebar in window 1");

  const { world: w2, api: api2 } = storageApi();
  await api2.storage.session.set({ pendingAction: { id: "old", type: "lookup", text: "MYC", ts: Date.now() - 5 * 60000 } });
  await BioGistPending.listen(api2, Promise.resolve(1), (a) => seen.push(a));
  await tick(5);
  assert.strictEqual(seen.length, 0);
  assert.ok(!("pendingAction" in w2.storage.session), "the stale action is dropped");
});

// ── biopeek-link.js ──

function linkApi(opts) {
  opts = opts || {};
  const calls = { sent: [], created: [] };
  const api = {
    runtime: {
      lastError: undefined,
      getURL: (p) => (opts.firefox ? "moz-extension://abc/" : "chrome-extension://abc/") + (p || ""),
      sendMessage(id, msg, cb) {
        calls.sent.push({ id, msg });
        if (opts.installed === id) {
          api.runtime.lastError = undefined;
          cb({ ok: true });
        } else {
          api.runtime.lastError = { message: "Could not establish connection. Receiving end does not exist." };
          cb(undefined);
          api.runtime.lastError = undefined;
        }
      }
    },
    storage: { local: { get(key, cb) { cb(opts.devId ? { biopeek_extension_id: opts.devId } : {}); } } },
    tabs: { create(props) { calls.created.push(props); return Promise.resolve({ id: 1 }); } }
  };
  return { api, calls };
}

test("BioPeek link: sends the file URL to BioPeek by its store id", async () => {
  const { BioGistBioPeek } = load("biopeek-link.js");
  const edgeId = "oigjgmjlhbagjpkcocadlddpidjhpgmj";
  const { api, calls } = linkApi({ installed: edgeId });
  const result = await BioGistBioPeek.openInBioPeek(api, "https://example.org/data/sample.vcf");
  assert.deepStrictEqual({ via: result.via, id: result.id }, { via: "biopeek", id: edgeId });
  assert.deepStrictEqual(calls.sent.map((c) => c.id), ["dpeahehokmlmjabfladeafoidnfaodai", edgeId]);
  assert.deepStrictEqual(JSON.parse(JSON.stringify(calls.sent[1].msg)), { type: "open-url", url: "https://example.org/data/sample.vcf" });
  assert.strictEqual(calls.created.length, 0);
});

test("BioPeek link: Firefox uses BioPeek's gecko id; a development id is tried first", async () => {
  const { BioGistBioPeek } = load("biopeek-link.js");
  const ff = linkApi({ firefox: true, installed: "biopeek@oriclabs.com" });
  assert.strictEqual((await BioGistBioPeek.openInBioPeek(ff.api, "https://example.org/a.bed")).via, "biopeek");
  assert.deepStrictEqual(ff.calls.sent.map((c) => c.id), ["biopeek@oriclabs.com"]);

  const dev = linkApi({ devId: "devbiopeekid", installed: "devbiopeekid" });
  await BioGistBioPeek.openInBioPeek(dev.api, "https://example.org/a.bed");
  assert.deepStrictEqual(dev.calls.sent.map((c) => c.id), ["devbiopeekid"]);
});

test("BioPeek link: without BioPeek, the web viewer opens with the URL after #", async () => {
  const { BioGistBioPeek } = load("biopeek-link.js");
  const { api, calls } = linkApi({});
  const file = "https://example.org/data/reads.fastq.gz?token=a&b=c";
  const result = await BioGistBioPeek.openInBioPeek(api, file);
  assert.strictEqual(result.via, "web");
  assert.strictEqual(calls.created.length, 1);
  const opened = new URL(calls.created[0].url);
  assert.strictEqual(opened.origin + opened.pathname, "https://biolang.dev/viewer");
  assert.strictEqual(opened.search, "", "nothing in the query string, which the server would see");
  assert.strictEqual(new URLSearchParams(opened.hash.slice(1)).get("url"), file);
});

test("BioPeek link: only http(s) links are sent anywhere", async () => {
  const { BioGistBioPeek } = load("biopeek-link.js");
  const { api, calls } = linkApi({ installed: "dpeahehokmlmjabfladeafoidnfaodai" });
  for (const bad of ["javascript:alert(1)//x.vcf", "data:text/plain,x.vcf", "file:///etc/x.vcf"]) {
    await assert.rejects(BioGistBioPeek.openInBioPeek(api, bad));
  }
  assert.strictEqual(calls.sent.length + calls.created.length, 0);
});

// ── core.linkHtml ──

function core() {
  const sandbox = {
    window: {},
    document: { createElement: () => {
      let t = "";
      // Like a browser: innerHTML escapes & < > but not quotes.
      return { set textContent(v) { t = v; }, get innerHTML() { return t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); } };
    } }
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(COMMON, "biogist-core.js"), "utf8"), sandbox);
  return sandbox.window.BioGistCore;
}

test("linkHtml: http(s) values become links that open with noopener noreferrer", () => {
  const html = core().linkHtml("https://www.ncbi.nlm.nih.gov/gene/672", "NCBI Gene", "color:red");
  assert.strictEqual(html, '<a href="https://www.ncbi.nlm.nih.gov/gene/672" target="_blank" rel="noopener noreferrer" style="color:red">NCBI Gene</a>');
});

test("linkHtml: other schemes are shown as text, not links", () => {
  const c = core();
  for (const url of ["javascript:alert(1)", " javascript:alert(1)", "JaVaScRiPt:alert(1)", "data:text/html,<b>x</b>", "vbscript:x", "file:///etc/passwd", "//evil.example/x"]) {
    const html = c.linkHtml(url, url);
    assert.ok(!/<a\b/.test(html), url + " became a link: " + html);
    assert.ok(!html.includes("<b>"), "text is escaped");
  }
});

test("linkHtml: a quote in the URL cannot end the href attribute", () => {
  const html = core().linkHtml('https://example.org/x" onmouseover="alert(1)', "x");
  assert.ok(!html.includes('" onmouseover'), html);
  assert.ok(html.includes("&quot;"));
});
