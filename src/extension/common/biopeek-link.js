// BioGist — opens a data file found on a page (FASTQ, VCF, BED, ...) in
// BioPeek, the BioLang file viewer.
//
// The sidebar sends the file's URL to the BioPeek extension, which opens it
// in its own viewer tab. Only the URL travels; BioPeek's viewer downloads the
// file the same way as when the user pastes the URL into it. If BioPeek is
// not installed, the web viewer opens instead, with the URL in the fragment
// (after #), which the browser never sends to biolang.dev.

(function (root) {
  "use strict";

  // BioPeek's ids in the stores. The Edge Add-ons store gives an extension a
  // different id from the Chrome Web Store; Firefox uses the gecko id from
  // BioPeek's manifest. A development build of BioPeek has another id: put
  // it in chrome.storage.local under "biopeek_extension_id" to use it.
  var BIOPEEK_IDS = {
    chromium: [
      "dpeahehokmlmjabfladeafoidnfaodai", // Chrome Web Store
      "oigjgmjlhbagjpkcocadlddpidjhpgmj"  // Edge Add-ons
    ],
    firefox: ["biopeek@oriclabs.com"]
  };
  var DEV_ID_KEY = "biopeek_extension_id";
  var WEB_VIEWER = "https://biolang.dev/viewer";

  function isWebUrl(url) {
    return /^https?:\/\//i.test(String(url || ""));
  }

  function webViewerUrl(fileUrl) {
    return WEB_VIEWER + "#url=" + encodeURIComponent(fileUrl);
  }

  function isFirefox(api) {
    try { return api.runtime.getURL("").indexOf("moz-extension:") === 0; } catch (e) { return false; }
  }

  // Resolves with BioPeek's reply, or null if no extension with that id
  // answered (not installed, disabled, or it refused us).
  function send(api, id, msg) {
    return new Promise(function (resolve) {
      try {
        api.runtime.sendMessage(id, msg, function (resp) {
          void api.runtime.lastError;
          resolve(resp || null);
        });
      } catch (e) {
        resolve(null);
      }
    });
  }

  function candidateIds(api) {
    var ids = (isFirefox(api) ? BIOPEEK_IDS.firefox : BIOPEEK_IDS.chromium).slice();
    return new Promise(function (resolve) {
      try {
        api.storage.local.get(DEV_ID_KEY, function (data) {
          var dev = data && data[DEV_ID_KEY];
          if (typeof dev === "string" && dev && ids.indexOf(dev) === -1) ids.unshift(dev);
          resolve(ids);
        });
      } catch (e) {
        resolve(ids);
      }
    });
  }

  // Resolves with { via: "biopeek", id } or { via: "web", url }.
  function openInBioPeek(api, fileUrl) {
    if (!isWebUrl(fileUrl)) return Promise.reject(new Error("Only http(s) links can be opened"));
    var msg = { type: "open-url", url: fileUrl };
    return candidateIds(api).then(function (ids) {
      var i = 0;
      function next() {
        if (i >= ids.length) {
          var url = webViewerUrl(fileUrl);
          return Promise.resolve(api.tabs.create({ url: url })).then(function () {
            return { via: "web", url: url };
          });
        }
        var id = ids[i++];
        return send(api, id, msg).then(function (resp) {
          return resp && resp.ok ? { via: "biopeek", id: id } : next();
        });
      }
      return next();
    });
  }

  root.BioGistBioPeek = {
    openInBioPeek: openInBioPeek,
    webViewerUrl: webViewerUrl,
    BIOPEEK_IDS: BIOPEEK_IDS,
    DEV_ID_KEY: DEV_ID_KEY
  };
})(typeof self !== "undefined" ? self : this);
