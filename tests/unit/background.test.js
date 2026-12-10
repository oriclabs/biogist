// BioGist — background tests, run against the real background scripts with a
// fake browser (tests/unit/helpers/fake-browser.js).
//
// Chrome stops an idle MV3 service worker after about 30 seconds and Firefox
// unloads an idle event page. These tests "restart" the background by
// loading it into a new context over the same browser state, and check that
// scanned tabs and a running batch survive it.

const { test } = require("node:test");
const assert = require("node:assert");
const { createWorld, loadBackground, tick, waitFor } = require("./helpers/fake-browser");

const GENE = (id) => ({ type: "gene", id });
const plain = (v) => JSON.parse(JSON.stringify(v));

function openTab(world, url, extra) {
  const tab = Object.assign({ id: world.nextTabId++, url, title: "Title of " + url, status: "complete", active: false, windowId: 1 }, extra || {});
  world.tabs.push(tab);
  return tab;
}

for (const platform of ["chrome", "firefox"]) {

  test(`${platform}: scanned tabs survive a background restart`, async () => {
    const world = createWorld();
    const a = openTab(world, "https://example.org/a", { active: true });
    const b = openTab(world, "https://example.org/b");

    let bg = loadBackground(platform, world);
    await bg.deliver({ type: "entities-detected", entities: [GENE("BRCA1"), GENE("TP53")], pageText: "BRCA1 TP53" }, { tab: a });
    await bg.deliver({ type: "entities-detected", entities: [GENE("TP53"), GENE("EGFR")], pageText: "TP53 EGFR" }, { tab: b });
    await tick(10);

    // The worker is stopped: everything in its globals is gone.
    bg = loadBackground(platform, world);

    const current = await bg.deliver({ type: "get-tab-entities" });
    assert.deepStrictEqual(plain(current.entities.map((e) => e.id)), ["BRCA1", "TP53"]);
    assert.strictEqual(current.pageText, "BRCA1 TP53");
    assert.strictEqual(current.tabId, a.id);

    const all = await bg.deliver({ type: "get-all-tab-entities" });
    assert.strictEqual(all.tabCount, 2);
    assert.deepStrictEqual(plain(all.entities.map((e) => e.id)).sort(), ["BRCA1", "EGFR", "TP53"]);

    const map = await bg.deliver({ type: "get-tab-entity-map" });
    assert.deepStrictEqual(Object.keys(map).sort(), [String(a.id), String(b.id)].sort());

    const specific = await bg.deliver({ type: "get-specific-tab", tabId: b.id });
    assert.strictEqual(specific.title, b.title);
  });

  test(`${platform}: closing or navigating a tab removes its results from storage`, async () => {
    const world = createWorld();
    const a = openTab(world, "https://example.org/a", { active: true });
    const b = openTab(world, "https://example.org/b");
    let bg = loadBackground(platform, world);
    await bg.deliver({ type: "entities-detected", entities: [GENE("BRCA1")] }, { tab: a });
    await bg.deliver({ type: "entities-detected", entities: [GENE("KRAS")] }, { tab: b });
    await tick(10);

    bg.api.tabs.onRemoved.dispatch(a.id);
    bg.api.webNavigation.onCommitted.dispatch({ tabId: b.id, frameId: 0 });
    await tick(10);
    assert.deepStrictEqual(Object.keys(world.storage.session).filter((k) => k.startsWith("tab:")), []);

    bg = loadBackground(platform, world);
    const all = await bg.deliver({ type: "get-all-tab-entities" });
    assert.strictEqual(all.tabCount, 0);
  });

  test(`${platform}: sidebar merges, pasted text and clearing are persisted`, async () => {
    const world = createWorld();
    const a = openTab(world, "https://example.org/a", { active: true });
    let bg = loadBackground(platform, world);
    await bg.deliver({ type: "entities-detected", entities: [GENE("BRCA1")], pageText: "page" }, { tab: a });
    await bg.deliver({ type: "store-tab-entities", tabId: a.id, entities: [GENE("BRCA1"), { type: "method", id: "RNA-seq" }] });
    await bg.deliver({ type: "store-pasted-entities", entities: [GENE("MYC")] });
    await tick(10);

    bg = loadBackground(platform, world);
    const tab = await bg.deliver({ type: "get-specific-tab", tabId: a.id });
    assert.deepStrictEqual(plain(tab.entities.map((e) => e.id)), ["BRCA1", "RNA-seq"]);
    assert.strictEqual(tab.pageText, "page", "a merge keeps the page text");
    const pasted = await bg.deliver({ type: "get-specific-tab", tabId: "pasted" });
    assert.deepStrictEqual(plain(pasted.entities.map((e) => e.id)), ["MYC"]);

    await bg.deliver({ type: "clear-tab-entities", scope: "all" });
    await tick(10);
    bg = loadBackground(platform, world);
    assert.strictEqual((await bg.deliver({ type: "get-all-tab-entities" })).tabCount, 0);
  });

  test(`${platform}: over the session quota, entities are kept without page text`, async () => {
    const world = createWorld();
    world.quota = 5000;
    const a = openTab(world, "https://example.org/a", { active: true });
    let bg = loadBackground(platform, world);
    await bg.deliver({ type: "entities-detected", entities: [GENE("BRCA1")], pageText: "x".repeat(20000) }, { tab: a });
    await tick(10);

    bg = loadBackground(platform, world);
    const current = await bg.deliver({ type: "get-tab-entities" });
    assert.deepStrictEqual(plain(current.entities.map((e) => e.id)), ["BRCA1"]);
    assert.strictEqual(current.pageText, "");
  });

  test(`${platform}: inject-and-scan injects the gene list, core and content script once`, async () => {
    const world = createWorld();
    const a = openTab(world, "https://example.org/a", { active: true });
    world.pageEntities[a.id] = [GENE("BRCA1")];
    const bg = loadBackground(platform, world);

    const first = await bg.deliver({ type: "inject-and-scan", tabId: a.id });
    assert.strictEqual(first.count, 1);
    assert.deepStrictEqual(plain(world.injected[a.id]), ["hgnc-symbols.js", "biogist-core.js", "content.js"]);

    // A second scan finds the script already there and only asks it to scan.
    world.pageEntities[a.id] = [GENE("BRCA1"), GENE("TP53")];
    const second = await bg.deliver({ type: "inject-and-scan", tabId: a.id });
    assert.strictEqual(second.count, 2);
    assert.strictEqual(world.injected[a.id].length, 3, "files were not injected again");
    await tick(10);
    const stored = await bg.deliver({ type: "get-tab-entities" });
    assert.strictEqual(stored.entities.length, 2);

    const blocked = openTab(world, "chrome://settings", { blocked: true });
    const resp = await bg.deliver({ type: "inject-and-scan", tabId: blocked.id });
    assert.ok(resp.error);
  });

  test(`${platform}: batch scan opens each URL, injects content.js once it loads, and scans it`, async () => {
    const world = createWorld();
    const bg = loadBackground(platform, world);
    const urls = ["https://example.org/p1", "https://example.org/p2"];
    const started = await bg.deliver({ type: "batch-scan", urls: urls.concat(["javascript:alert(1)"]) });
    assert.strictEqual(started.started, 2, "only http(s) URLs are queued");

    for (const url of urls) {
      const tab = await waitFor(() => world.tabs.find((t) => t.url === url));
      world.pageEntities[tab.id] = [GENE("GENE_" + url.slice(-2))];
      // Nothing is injected before the page has loaded.
      assert.ok(!world.injected[tab.id]);
      tab.status = "complete";
      bg.api.tabs.onUpdated.dispatch(tab.id, { status: "complete" }, tab);
      await waitFor(() => world.injected[tab.id]);
      assert.deepStrictEqual(plain(world.injected[tab.id]), ["hgnc-symbols.js", "biogist-core.js", "content.js"]);
    }

    await waitFor(() => world.broadcasts.find((m) => m.type === "batch-scan-complete"));
    const all = await bg.deliver({ type: "get-all-tab-entities" });
    assert.deepStrictEqual(plain(all.entities.map((e) => e.id)).sort(), ["GENE_p1", "GENE_p2"]);
    assert.ok(!world.storage.session.batch, "the finished batch is cleared");
    assert.ok(!world.alarms["biogist-batch"], "the watchdog alarm is cleared");
  });

  test(`${platform}: a batch carries on after the background restarts mid-way`, async () => {
    const world = createWorld();
    let bg = loadBackground(platform, world);
    await bg.deliver({ type: "batch-scan", urls: ["https://example.org/p1", "https://example.org/p2"] });
    const first = await waitFor(() => world.tabs.find((t) => t.url === "https://example.org/p1"));
    world.pageEntities[first.id] = [GENE("BRCA1")];
    assert.ok(world.storage.session.batch, "the queue is in storage");
    assert.ok(world.alarms["biogist-batch"], "a watchdog alarm is set");

    // Worker stopped while the first page loads; its load event wakes a new one.
    bg = loadBackground(platform, world);
    first.status = "complete";
    bg.api.tabs.onUpdated.dispatch(first.id, { status: "complete" }, first);
    const second = await waitFor(() => world.tabs.find((t) => t.url === "https://example.org/p2"));
    world.pageEntities[second.id] = [GENE("TP53")];

    bg = loadBackground(platform, world);
    second.status = "complete";
    bg.api.tabs.onUpdated.dispatch(second.id, { status: "complete" }, second);
    await waitFor(() => world.broadcasts.find((m) => m.type === "batch-scan-complete"));

    const all = await bg.deliver({ type: "get-all-tab-entities" });
    assert.deepStrictEqual(plain(all.entities.map((e) => e.id)).sort(), ["BRCA1", "TP53"]);
  });

  test(`${platform}: a batch page that never loads is skipped when the alarm finds it overdue`, async () => {
    const world = createWorld();
    let bg = loadBackground(platform, world);
    await bg.deliver({ type: "batch-scan", urls: ["https://slow.example.org/", "https://example.org/p2"] });
    await waitFor(() => world.tabs.find((t) => t.url === "https://slow.example.org/"));

    // A new worker, woken only by the alarm, after the deadline has passed.
    bg = loadBackground(platform, world);
    world.storage.session.batch.current.deadline = Date.now() - 1;
    bg.api.alarms.onAlarm.dispatch({ name: "biogist-batch" });
    await waitFor(() => world.tabs.find((t) => t.url === "https://example.org/p2"));
    // Stop the rest of the batch so its timer does not keep the test running.
    delete world.storage.session.batch;
  });

  test(`${platform}: a batch URL already open in a tab is scanned in place`, async () => {
    const world = createWorld();
    const open = openTab(world, "https://example.org/open");
    world.pageEntities[open.id] = [GENE("KRAS")];
    const bg = loadBackground(platform, world);
    await bg.deliver({ type: "batch-scan", urls: ["https://example.org/open#section"] });
    await waitFor(() => world.broadcasts.find((m) => m.type === "batch-scan-complete"));
    assert.strictEqual(world.created.length, 0);
    assert.ok(world.injected[open.id].includes("content.js"));
  });

  test(`${platform}: a context-menu lookup is handed to the sidebar through storage, not a timed message`, async () => {
    const world = createWorld();
    const tab = openTab(world, "https://example.org/a", { active: true, windowId: 7 });
    const bg = loadBackground(platform, world);
    bg.api.contextMenus.onClicked.dispatch({ menuItemId: "biogist-lookup", selectionText: "BRCA1" }, tab);
    await tick(10);
    assert.strictEqual(world.sidebarOpened, 1);
    const pending = world.storage.session.pendingAction;
    assert.strictEqual(pending.type, "lookup");
    assert.strictEqual(pending.text, "BRCA1");
    assert.strictEqual(pending.windowId, 7);
    assert.ok(!world.broadcasts.some((m) => m.type === "lookup"), "no message that a closed sidebar would miss");

    bg.api.commands.onCommand.dispatch("scan-page", tab);
    await tick(10);
    assert.strictEqual(world.storage.session.pendingAction.type, "trigger-scan");
  });
}
