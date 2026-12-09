// BioGist — hands an action from the background to the sidebar.
//
// A context-menu click or keyboard shortcut opens the sidebar and wants it to
// do something (look up a term, scan a selection, scan the page). A message
// sent right away is lost if the sidebar has not loaded yet, and guessing a
// delay is a race. Instead the background saves the action in
// storage.session; the sidebar takes it when it loads, or straight away
// through storage.onChanged if it is already open, and removes it so it runs
// once.

(function (root) {
  "use strict";

  var KEY = "pendingAction";
  var counter = 0;
  var MAX_AGE = 60000;

  // Background side. action: { type, text?, tabId?, windowId? }
  function queue(area, action) {
    var item = {};
    item[KEY] = Object.assign({ id: Date.now() + "-" + (++counter), ts: Date.now() }, action);
    return Promise.resolve(area.set(item));
  }

  // Sidebar side. windowId: a promise of the sidebar's own window id (or
  // null), so a sidebar open in another window leaves the action alone.
  function listen(api, windowId, handler) {
    var handled = new Set();
    var area = api.storage.session;

    function take(action) {
      if (!action || !action.id || handled.has(action.id)) return;
      // An action whose sidebar never opened should not fire much later.
      if (Date.now() - (action.ts || 0) > MAX_AGE) {
        return Promise.resolve(area.remove(KEY)).catch(function () {});
      }
      return Promise.resolve(windowId).then(function (mine) {
        if (action.windowId != null && mine != null && action.windowId !== mine) return;
        if (handled.has(action.id)) return;
        handled.add(action.id);
        return Promise.resolve(area.remove(KEY)).catch(function () {}).then(function () {
          handler(action);
        });
      });
    }

    // Listen first, then read, so an action saved in between is not missed;
    // the id check stops it running twice.
    api.storage.onChanged.addListener(function (changes, areaName) {
      if (areaName === "session" && changes[KEY] && changes[KEY].newValue) take(changes[KEY].newValue);
    });
    return Promise.resolve(area.get(KEY)).then(function (data) {
      return take(data && data[KEY]);
    });
  }

  root.BioGistPending = { queue: queue, listen: listen, KEY: KEY };
})(typeof self !== "undefined" ? self : this);
