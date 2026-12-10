// BioGist on the web: scanning pasted text works offline once opened.
//
// Network first, so a new release is picked up on the next visit, with the
// saved copy as the fallback offline. Only this site's own files are kept;
// entity details and page scans need the network anyway. The build replaces
// __BIOGIST_VERSION__, so each release starts a fresh cache.
const CACHE_NAME = "biogist-web-__BIOGIST_VERSION__";

const SHELL = [
  "./",
  "index.html",
  "hgnc-symbols.js",
  "biogist-core.js",
  "manifest.webmanifest",
  "assets/styles.css",
  "assets/favicon.svg",
  "icons/icon16.png",
  "icons/icon48.png",
  "icons/icon128.png"
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE_NAME)
      .then((cache) => Promise.allSettled(SHELL.map((url) => cache.add(url))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== self.location.origin) return;
  e.respondWith(
    fetch(e.request)
      .then((res) => {
        if (res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(e.request, copy));
        }
        return res;
      })
      .catch(() =>
        caches.match(e.request, { ignoreSearch: e.request.mode === "navigate" })
          .then((hit) => hit || (e.request.mode === "navigate" ? caches.match("index.html") : undefined))
          .then((hit) => hit || new Response("BioGist is offline and this file was not saved.", {
            status: 503, headers: { "Content-Type": "text/plain" }
          }))
      )
  );
});
