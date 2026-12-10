// BioGist — Background Service Worker (Pull Model)
// Stores entities per tab. Sidebar pulls data — no unsolicited pushes.
// The shared logic is in background-core.js; this file holds what differs
// in Chrome: the side panel.

importScripts("pending-action.js", "background-core.js");

// Open sidebar when extension icon is clicked
chrome.action.onClicked.addListener(async (tab) => {
  await chrome.sidePanel.open({ tabId: tab.id });
});

// Context menu
chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.create({ id: "biogist-lookup", title: "Look up in BioGist", contexts: ["selection"] });
  chrome.contextMenus.create({ id: "biogist-scan-selection", title: "Scan selection in BioGist", contexts: ["selection"] });
});

// sidePanel.open must be called straight from the click, before any await.
// The action itself is handed over through storage (see pending-action.js).
chrome.contextMenus.onClicked.addListener((info, tab) => {
  const types = { "biogist-lookup": "lookup", "biogist-scan-selection": "scan-text" };
  const type = types[info.menuItemId];
  if (!type || !tab) return;
  chrome.sidePanel.open({ tabId: tab.id });
  BioGistPending.queue(chrome.storage.session, { type, text: info.selectionText, tabId: tab.id, windowId: tab.windowId });
});

// Keyboard shortcut: scan-page
chrome.commands.onCommand.addListener((command, tab) => {
  if (command === "scan-page" && tab) {
    chrome.sidePanel.open({ tabId: tab.id });
    BioGistPending.queue(chrome.storage.session, { type: "trigger-scan", tabId: tab.id, windowId: tab.windowId });
  }
});

BioGistBackground.install(chrome, {
  // Chrome's built-in PDF viewer extension
  isPdfViewerUrl: (url) => url.includes("mhjfbmdgcfjbbpaeojofohoefgiehjai")
});
