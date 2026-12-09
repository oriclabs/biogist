// BioGist — Firefox Background Script (Pull Model)
// Stores entities per tab. Sidebar pulls data — no unsolicited pushes.
// Firefox uses browser.* namespace and sidebar_action instead of sidePanel.
// The shared logic is in background-core.js, loaded before this file.

// Open sidebar when extension icon is clicked
browser.action.onClicked.addListener(() => {
  browser.sidebarAction.toggle();
});

// Context menu
browser.runtime.onInstalled.addListener(() => {
  browser.contextMenus.create({ id: "biogist-lookup", title: "Look up in BioGist", contexts: ["selection"] });
  browser.contextMenus.create({ id: "biogist-scan-selection", title: "Scan selection in BioGist", contexts: ["selection"] });
});

// sidebarAction.open must be called straight from the click, before any
// await. The action itself is handed over through storage (see
// pending-action.js).
browser.contextMenus.onClicked.addListener((info, tab) => {
  const types = { "biogist-lookup": "lookup", "biogist-scan-selection": "scan-text" };
  const type = types[info.menuItemId];
  if (!type || !tab) return;
  browser.sidebarAction.open();
  BioGistPending.queue(browser.storage.session, { type, text: info.selectionText, tabId: tab.id, windowId: tab.windowId });
});

// Keyboard shortcut: scan-page
browser.commands.onCommand.addListener((command, tab) => {
  if (command === "scan-page" && tab) {
    browser.sidebarAction.open();
    BioGistPending.queue(browser.storage.session, { type: "trigger-scan", tabId: tab.id, windowId: tab.windowId });
  }
});

BioGistBackground.install(browser, {});
