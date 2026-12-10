// BioGist — background logic shared by the Chrome service worker and the
// Firefox event page (Pull Model: the sidebar asks, the background answers).
//
// Neither background stays alive. Chrome stops an idle MV3 service worker
// after about 30 seconds and Firefox unloads an idle event page, and every
// global goes with them. Per-tab results and the batch-scan queue therefore
// live in storage.session, which lasts as long as the browser session, and
// the globals below are only a cache of it.

(function (root) {
  "use strict";

  var TAB_PREFIX = "tab:";
  var BATCH_KEY = "batch";
  var BATCH_ALARM = "biogist-batch";

  // The sidebar re-runs the full detector on pageText, so it is kept, but
  // bounded: storage.session holds 10 MB in Chrome and many tabs must fit.
  var PAGE_TEXT_LIMIT = 200000;

  // Scripts a scan needs in the page: the shared gene list and detector
  // first, then the content script that uses them.
  var CONTENT_FILES = ["hgnc-symbols.js", "biogist-core.js", "content.js"];

  // How long a batch URL may take to load before it is skipped, and how long
  // a loaded page gets to finish rendering before it is scanned.
  var BATCH_LOAD_TIMEOUT = 20000;
  var BATCH_SETTLE_DELAY = 1000;

  // ── Per-tab store ──────────────────────────────────────────────────

  // One storage key per tab, so saving a tab does not rewrite every other.
  function createTabStore(area) {
    var cache = null;
    var loading = null;

    function load() {
      if (cache) return Promise.resolve(cache);
      if (!loading) {
        loading = Promise.resolve(area.get(null)).then(function (all) {
          var tabs = {};
          Object.keys(all || {}).forEach(function (key) {
            if (key.indexOf(TAB_PREFIX) === 0) tabs[key.slice(TAB_PREFIX.length)] = all[key];
          });
          cache = tabs;
          return cache;
        }).catch(function () {
          cache = {};
          return cache;
        });
      }
      return loading;
    }

    function write(id, entry) {
      var item = {};
      item[TAB_PREFIX + id] = entry;
      return Promise.resolve(area.set(item)).catch(function () {
        // Over quota: keep the entities, which are what the views need, and
        // drop the page text the sidebar can do without.
        if (!entry.pageText) return;
        var lean = Object.assign({}, entry, { pageText: "" });
        cache[String(id)] = lean;
        item[TAB_PREFIX + id] = lean;
        return Promise.resolve(area.set(item)).catch(function () {});
      });
    }

    // Every operation waits for the one before it, so a merge sent right
    // after a scan report reads what that report stored.
    var queue = null;
    function run(fn) {
      var result = (queue || load()).then(function () { return fn(cache); });
      queue = result.catch(function () {});
      return result;
    }

    return {
      ready: load,
      all: function () {
        return run(function (tabs) { return tabs; });
      },
      get: function (id) {
        return run(function (tabs) { return tabs[String(id)] || null; });
      },
      set: function (id, entry) {
        return run(function (tabs) {
          var stored = Object.assign({}, entry);
          if (stored.pageText && stored.pageText.length > PAGE_TEXT_LIMIT) {
            stored.pageText = stored.pageText.substring(0, PAGE_TEXT_LIMIT);
          }
          tabs[String(id)] = stored;
          return write(id, stored);
        });
      },
      remove: function (id) {
        return run(function (tabs) {
          delete tabs[String(id)];
          return Promise.resolve(area.remove(TAB_PREFIX + id)).catch(function () {});
        });
      },
      clear: function () {
        return run(function (tabs) {
          var keys = Object.keys(tabs).map(function (id) { return TAB_PREFIX + id; });
          Object.keys(tabs).forEach(function (id) { delete tabs[id]; });
          if (keys.length === 0) return;
          return Promise.resolve(area.remove(keys)).catch(function () {});
        });
      }
    };
  }

  // ── Content script injection ───────────────────────────────────────

  // Neither browser injects content.js by itself; BioGist only reads a page
  // the user asked it to scan. A tab that already has the script is just
  // asked to scan again, so the large gene list is not parsed twice.
  function injectAndScan(api, tabId) {
    return Promise.resolve(api.scripting.executeScript({
      target: { tabId: tabId },
      func: function () { return !!window.__biogistLoaded; }
    })).then(function (results) {
      var loaded = results && results[0] && results[0].result === true;
      if (loaded) return;
      return api.scripting.executeScript({ target: { tabId: tabId }, files: CONTENT_FILES });
    }).then(function () {
      return api.tabs.sendMessage(tabId, { type: "scan" });
    });
  }

  // ── Install ────────────────────────────────────────────────────────

  // options.isPdfViewerUrl(url): whether a tab URL is the browser's PDF viewer.
  function install(api, options) {
    options = options || {};
    var store = createTabStore(api.storage.session);
    var batchTimer = null;
    var batchChain = Promise.resolve();

    function notify(msg) {
      try {
        var sent = api.runtime.sendMessage(msg);
        if (sent && sent.catch) sent.catch(function () {});
      } catch (e) {}
    }

    // History persistence
    function recordHistory(entities, title, url) {
      if (!entities || entities.length === 0) return;
      Promise.resolve(api.storage.local.get("biogist_history")).then(function (data) {
        var history = (data && data.biogist_history) || [];
        var ts = Date.now();
        entities.forEach(function (e) {
          history.push({ type: e.type, id: e.id, url: url || "", title: title || "", ts: ts });
        });
        // Cap at 2000 entries
        var trimmed = history.length > 2000 ? history.slice(history.length - 2000) : history;
        api.storage.local.set({ biogist_history: trimmed });
      });
    }

    // ── Batch scan ───────────────────────────────────────────────────
    // The queue is saved after every step and each step is started by a
    // browser event (tab finished loading, alarm), so a batch carries on
    // after the worker has been stopped and started again.

    function getBatch() {
      return Promise.resolve(api.storage.session.get(BATCH_KEY)).then(function (data) {
        return (data && data[BATCH_KEY]) || null;
      });
    }

    function saveBatch(batch) {
      if (!batch) return Promise.resolve(api.storage.session.remove(BATCH_KEY));
      var item = {};
      item[BATCH_KEY] = batch;
      return Promise.resolve(api.storage.session.set(item));
    }

    // Batch steps run one at a time even when a load event, a timer and an
    // alarm arrive together.
    function batchStep(fn) {
      batchChain = batchChain.then(fn).catch(function () {});
      return batchChain;
    }

    function armBatchTimer() {
      clearTimeout(batchTimer);
      batchTimer = setTimeout(function () { checkBatchDeadline(); }, BATCH_LOAD_TIMEOUT + 100);
    }

    function startBatch(urls) {
      return batchStep(function () {
        var batch = { queue: urls.slice(), total: urls.length, done: 0, current: null };
        // Wakes the worker if it is stopped while a page loads. Chrome runs
        // alarms at most every 30 seconds, so the timer handles the usual case.
        if (api.alarms) api.alarms.create(BATCH_ALARM, { periodInMinutes: 0.5 });
        return saveBatch(batch).then(function () { return advanceBatch(batch); });
      });
    }

    function finishBatch(batch) {
      clearTimeout(batchTimer);
      if (api.alarms) api.alarms.clear(BATCH_ALARM);
      return saveBatch(null).then(function () {
        notify({ type: "batch-scan-complete", total: batch.total });
      });
    }

    // Move on to the next URL. Callers hold the batch chain.
    function advanceBatch(batch) {
      if (batch.queue.length === 0) return finishBatch(batch);
      var url = batch.queue.shift();
      batch.done++;
      batch.current = { url: url, tabId: null, step: batch.done, deadline: Date.now() + BATCH_LOAD_TIMEOUT, scanning: false };
      notify({ type: "batch-scan-progress", done: batch.done, total: batch.total, url: url });
      armBatchTimer();

      return Promise.resolve(api.tabs.query({})).then(function (allTabs) {
        var bare = url.replace(/#.*$/, "");
        var existing = (allTabs || []).find(function (t) { return t.url && t.url.replace(/#.*$/, "") === bare; });
        if (existing) {
          // Already open: scan it as it is.
          batch.current.tabId = existing.id;
          batch.current.scanning = true;
          return saveBatch(batch).then(function () { scanBatchTab(batch.current.step, existing.id, 0); });
        }
        return Promise.resolve(api.tabs.create({ url: url, active: false })).then(function (tab) {
          batch.current.tabId = tab.id;
          return saveBatch(batch).then(function () {
            // The page may have finished loading before the id was saved.
            if (tab.status === "complete") onBatchTabComplete(tab.id);
          });
        });
      });
    }

    // Inject and scan, then go on to the next URL once the page has answered
    // (its entities reach the store through "entities-detected").
    function scanBatchTab(step, tabId, delay) {
      setTimeout(function () {
        injectAndScan(api, tabId).catch(function () {
          // Restricted page or permission not granted: skip it.
        }).then(function () {
          batchStep(function () {
            return getBatch().then(function (batch) {
              if (!batch || !batch.current || batch.current.step !== step) return;
              return advanceBatch(batch);
            });
          });
        });
      }, delay);
    }

    function onBatchTabComplete(tabId) {
      return batchStep(function () {
        return getBatch().then(function (batch) {
          if (!batch || !batch.current || batch.current.tabId !== tabId || batch.current.scanning) return;
          batch.current.scanning = true;
          // A slow page still gets the full load timeout to be scanned in.
          batch.current.deadline = Date.now() + BATCH_LOAD_TIMEOUT;
          armBatchTimer();
          return saveBatch(batch).then(function () {
            scanBatchTab(batch.current.step, tabId, BATCH_SETTLE_DELAY);
          });
        });
      });
    }

    // A URL that never finishes loading, or whose scan never answers, is
    // skipped once its deadline passes.
    function checkBatchDeadline() {
      return batchStep(function () {
        return getBatch().then(function (batch) {
          if (!batch) {
            if (api.alarms) api.alarms.clear(BATCH_ALARM);
            return;
          }
          if (batch.current && Date.now() < batch.current.deadline) {
            armBatchTimer();
            return;
          }
          return advanceBatch(batch);
        });
      });
    }

    // ── Messages ─────────────────────────────────────────────────────

    function activeTabId() {
      return Promise.resolve(api.tabs.query({ active: true, currentWindow: true })).then(function (tabs) {
        return tabs && tabs[0] ? tabs[0].id : null;
      });
    }

    function handleMessage(msg, sender, sendResponse) {
      // Content script reports detected entities — store silently, don't forward
      if (msg.type === "entities-detected") {
        var tabId = sender.tab ? sender.tab.id : (msg.tabId || null);
        if (tabId) {
          var title = (sender.tab ? sender.tab.title : msg.title) || "Unknown page";
          var url = (sender.tab ? sender.tab.url : msg.url) || "";
          store.set(tabId, { entities: msg.entities || [], pageText: msg.pageText || "", title: title, url: url });
          // Record to persistent history
          recordHistory(msg.entities || [], title, url);
        }
        return false;
      }

      // Badge updates
      if (msg.type === "badge-count") {
        if (sender.tab) {
          var count = msg.count || 0;
          api.action.setBadgeText({ text: count > 0 ? String(count) : "", tabId: sender.tab.id });
          api.action.setBadgeBackgroundColor({
            color: count > 10 ? "#059669" : count > 0 ? "#0891b2" : "#475569",
            tabId: sender.tab.id
          });
        }
        return false;
      }

      if (msg.type === "scanning") {
        if (sender.tab) {
          api.action.setBadgeText({ text: "...", tabId: sender.tab.id });
          api.action.setBadgeBackgroundColor({ color: "#7c3aed", tabId: sender.tab.id });
        }
        return false;
      }

      // Sidebar requests: get entities for current tab
      if (msg.type === "get-tab-entities") {
        activeTabId().then(function (id) {
          return (id ? store.get(id) : Promise.resolve(null)).then(function (stored) {
            sendResponse({
              entities: stored ? stored.entities : [],
              pageText: stored ? (stored.pageText || "") : "",
              title: stored ? stored.title : "",
              url: stored ? (stored.url || "") : "",
              tabId: id
            });
          });
        });
        return true;
      }

      // Sidebar requests: store entities for a specific tab (after sidebar-initiated scan or merge)
      if (msg.type === "store-tab-entities") {
        if (msg.tabId) {
          store.get(msg.tabId).then(function (prev) {
            return store.set(msg.tabId, {
              entities: msg.entities || [],
              pageText: (prev && prev.pageText) || "",
              title: msg.title || (prev && prev.title) || "",
              url: msg.url || (prev && prev.url) || ""
            });
          });
        }
        return false;
      }

      // Sidebar requests: get all tabs merged
      if (msg.type === "get-all-tab-entities") {
        store.all().then(function (tabs) {
          var all = [];
          var seen = new Set();
          var sources = [];
          Object.keys(tabs).forEach(function (id) {
            var stored = tabs[id];
            if (!stored || !Array.isArray(stored.entities)) return;
            var title = stored.title || "Tab " + id;
            sources.push({ tabId: id, title: title, count: stored.entities.length });
            stored.entities.forEach(function (e) {
              var key = (e.type || "") + ":" + (e.id || "");
              if (!seen.has(key)) {
                seen.add(key);
                all.push(Object.assign({}, e, { source: title }));
              }
            });
          });
          sendResponse({ entities: all, sources: sources, tabCount: sources.length });
        });
        return true;
      }

      // Get entities for a specific tab by ID
      if (msg.type === "get-specific-tab") {
        (msg.tabId ? store.get(msg.tabId) : Promise.resolve(null)).then(function (stored) {
          sendResponse({
            entities: stored ? stored.entities : [],
            pageText: stored ? (stored.pageText || "") : "",
            title: stored ? stored.title : "",
            url: stored ? (stored.url || "") : "",
            tabId: msg.tabId
          });
        });
        return true;
      }

      // Store pasted text entities under a virtual tab ID
      if (msg.type === "store-pasted-entities") {
        store.set("pasted", { entities: msg.entities || [], title: "Pasted text", url: "" });
        return false;
      }

      // Clear entities
      if (msg.type === "clear-tab-entities") {
        if (msg.scope === "all") {
          store.clear();
        } else if (msg.tabId) {
          store.remove(msg.tabId);
        } else {
          activeTabId().then(function (id) { if (id) store.remove(id); });
        }
        return false;
      }

      // Get entity map for co-occurrence (per-tab, not merged)
      if (msg.type === "get-tab-entity-map") {
        store.all().then(function (tabs) {
          var result = {};
          Object.keys(tabs).forEach(function (id) {
            var stored = tabs[id];
            if (stored && Array.isArray(stored.entities) && stored.entities.length > 0) {
              result[id] = { title: stored.title || "Tab " + id, entities: stored.entities };
            }
          });
          sendResponse(result);
        });
        return true;
      }

      // Get entity history
      if (msg.type === "get-entity-history") {
        Promise.resolve(api.storage.local.get("biogist_history")).then(function (data) {
          sendResponse({ history: (data && data.biogist_history) || [] });
        });
        return true;
      }

      // Clear entity history
      if (msg.type === "clear-entity-history") {
        api.storage.local.remove("biogist_history");
        sendResponse({ ok: true });
        return false;
      }

      // Batch scan URLs. The sidebar has already asked for permission to
      // read these sites; without it injection fails and the URL is skipped.
      if (msg.type === "batch-scan") {
        var urls = (msg.urls || []).filter(function (u) { return /^https?:\/\//i.test(u); });
        if (urls.length > 0) startBatch(urls);
        sendResponse({ started: urls.length });
        return false;
      }

      // Inject content script and scan (activeTab mode — no content_scripts in manifest)
      if (msg.type === "inject-and-scan") {
        if (!msg.tabId) return false;
        injectAndScan(api, msg.tabId).then(function (resp) {
          sendResponse(resp || { count: 0 });
        }).catch(function () {
          // Can't inject (browser pages, or no permission for this tab)
          sendResponse({ error: "Cannot scan this page" });
        });
        return true;
      }

      // PDF detection for scan-page
      if (msg.type === "check-pdf") {
        Promise.resolve(api.tabs.get(msg.tabId)).then(function (tab) {
          if (!tab) { sendResponse({ isPdf: false }); return; }
          var isPdf = false;
          if (/\.pdf(\?|#|$)/i.test(tab.url || "")) isPdf = true;
          else if (options.isPdfViewerUrl && options.isPdfViewerUrl(tab.url || "")) isPdf = true;
          else if ((tab.title || "").endsWith(".pdf")) isPdf = true;
          sendResponse({ isPdf: isPdf, url: tab.url, title: tab.title });
        }).catch(function () {
          sendResponse({ isPdf: false });
        });
        return true;
      }

      return false;
    }

    api.runtime.onMessage.addListener(function (msg, sender, sendResponse) {
      if (!msg || typeof msg.type !== "string") return false;
      return handleMessage(msg, sender, sendResponse);
    });

    // Batch steps are driven by tab events, so they keep running whichever
    // worker instance receives them.
    api.tabs.onUpdated.addListener(function (tabId, info) {
      if (info.status === "complete") onBatchTabComplete(tabId);
    });
    if (api.alarms) {
      api.alarms.onAlarm.addListener(function (alarm) {
        if (alarm.name === BATCH_ALARM) checkBatchDeadline();
      });
    }

    // Clean up
    api.tabs.onRemoved.addListener(function (tabId) { store.remove(tabId); });
    api.webNavigation.onCommitted.addListener(function (details) {
      if (details.frameId === 0) {
        store.remove(details.tabId);
        // Notify sidebar that this tab navigated (so it can clear stale results)
        notify({ type: "tab-navigated", tabId: details.tabId });
      }
    });

    // Tab switch — just notify sidebar to pull new data (no entity payload)
    api.tabs.onActivated.addListener(function (activeInfo) {
      notify({ type: "tab-switched", tabId: activeInfo.tabId });
    });

    return { store: store, injectAndScan: function (tabId) { return injectAndScan(api, tabId); } };
  }

  root.BioGistBackground = {
    install: install,
    createTabStore: createTabStore,
    CONTENT_FILES: CONTENT_FILES,
    BATCH_LOAD_TIMEOUT: BATCH_LOAD_TIMEOUT
  };
})(typeof self !== "undefined" ? self : this);
