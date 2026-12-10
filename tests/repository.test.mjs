import assert from "node:assert/strict";
import { access, readFile, readdir } from "node:fs/promises";
import { createHash } from "node:crypto";
import test from "node:test";

const BROWSERS = ["chrome", "firefox", "edge"];
const manifest = async (browser) =>
  JSON.parse(await readFile(new URL(`../dist/extension/${browser}/manifest.json`, import.meta.url), "utf8"));

test("build emits every supported target", async () => {
  await Promise.all(["web/index.html", "extension/chrome/manifest.json", "extension/firefox/manifest.json", "extension/edge/manifest.json"]
    .map(path => access(new URL(`../dist/${path}`, import.meta.url))));
});

test("browser packages use the same product version", async () => {
  const versions = await Promise.all(BROWSERS.map(async browser => (await manifest(browser)).version));
  assert.deepEqual(new Set(versions), new Set(["1.2.0"]));
});

test("browser packages contain every runtime entry point", async () => {
  const files = ["background.js", "background-core.js", "pending-action.js", "biopeek-link.js", "content.js", "sidebar.html", "sidebar.js", "biogist-core.js", "hgnc-symbols.js", "icons/icon16.png", "icons/icon48.png", "icons/icon128.png"];
  await Promise.all(BROWSERS.flatMap(browser =>
    files.map(file => access(new URL(`../dist/extension/${browser}/${file}`, import.meta.url)))
  ));
});

// BioGist reads a page only when the user asks for a scan. A content script
// in the manifest would run on every site, mail and banking included.
test("no browser package injects content.js into pages by itself", async () => {
  for (const browser of BROWSERS) {
    const m = await manifest(browser);
    assert.equal(m.content_scripts, undefined, `${browser} declares content_scripts`);
    assert.equal(m.host_permissions, undefined, `${browser} asks for host access at install`);
    assert.ok(m.permissions.includes("activeTab") && m.permissions.includes("scripting"), browser);
    assert.deepEqual(m.optional_host_permissions, ["http://*/*", "https://*/*"], browser);
  }
});

// Ctrl+Shift+B is the bookmarks bar in Chrome, Edge and Firefox; Ctrl+Shift+G
// is "find previous" in all three; Ctrl+Shift+S is Firefox's screenshot.
test("keyboard shortcuts are the same everywhere and free in every browser", async () => {
  const taken = new Set(["Ctrl+Shift+B", "Ctrl+Shift+G", "Ctrl+Shift+S", "Command+Shift+B", "Command+Shift+G", "Command+Shift+S"]);
  const all = [];
  for (const browser of BROWSERS) {
    const m = await manifest(browser);
    const keys = Object.fromEntries(Object.entries(m.commands).map(([name, c]) => [name, c.suggested_key]));
    all.push(JSON.stringify(keys));
    for (const key of Object.values(keys).flatMap(k => Object.values(k))) {
      assert.ok(!taken.has(key), `${browser} uses ${key}`);
    }
  }
  assert.equal(new Set(all).size, 1, all.join(" vs "));
});

test("manifests name Oric Labs as author, carry no email address and link to biolang.dev", async () => {
  for (const browser of BROWSERS) {
    const text = await readFile(new URL(`../dist/extension/${browser}/manifest.json`, import.meta.url), "utf8");
    const m = JSON.parse(text);
    assert.equal(m.author, "Oric Labs", browser);
    assert.ok(!/@[a-z0-9-]+\.(com|org|net|io)\b/i.test(text.replace(/"id": "[^"]+@oriclabs\.com"/, "")), `${browser} manifest has an email address`);
    assert.equal(m.homepage_url, "https://gist.biolang.dev/", browser);
  }
});

test("shipped files point at biolang.dev, not the lang.bio redirect", async () => {
  for (const browser of BROWSERS) {
    const dir = new URL(`../dist/extension/${browser}/`, import.meta.url);
    for (const name of await readdir(dir)) {
      if (!/\.(js|html|json)$/.test(name) || name === "hgnc-symbols.js") continue;
      const text = await readFile(new URL(name, dir), "utf8");
      assert.ok(!/\blang\.bio\b/.test(text), `${browser}/${name} mentions lang.bio`);
    }
  }
});

// The Chrome service worker loads the shared scripts with importScripts; the
// Firefox manifest must list the same files, in order, before background.js.
test("both backgrounds load the shared background scripts", async () => {
  const chrome = await readFile(new URL("../dist/extension/chrome/background.js", import.meta.url), "utf8");
  assert.match(chrome, /importScripts\("pending-action\.js", "background-core\.js"\)/);
  const firefox = await manifest("firefox");
  assert.deepEqual(firefox.background.scripts, ["pending-action.js", "background-core.js", "background.js"]);
});

test("the web app and the extension use the same detection core", async () => {
  const web = await readFile(new URL("../src/web/biogist-core.js", import.meta.url), "utf8");
  const ext = await readFile(new URL("../src/extension/common/biogist-core.js", import.meta.url), "utf8");
  assert.equal(ext.replace(/\r\n/g, "\n"), web.replace(/\r\n/g, "\n"), "src/extension/common/biogist-core.js differs from src/web/biogist-core.js; copy the web one over");
});

// The icons users already have, from the live 1.1.0 store package. A new
// version must not change the product's icon by accident: if the change is
// meant, update these hashes in the same commit.
const STORE_ICONS = {
  "icons/icon16.png": "1f121787f6bead03fb9381161022cd72f9d13b3cd4b5e5f73f314ba00a0e7d46",
  "icons/icon48.png": "5a3c84d51dc5799f8c3c9115d82b1bc8b1267258ecb0de4b534a49bef24188c8",
  "icons/icon128.png": "3aa6db0dad81184a4966f203b36eb3f28655d418135028ec54fa31e8572c867b"
};

test("browser packages keep the published store icons", async () => {
  for (const browser of ["chrome", "firefox", "edge"]) {
    for (const [file, sha256] of Object.entries(STORE_ICONS)) {
      const bytes = await readFile(new URL(`../dist/extension/${browser}/${file}`, import.meta.url));
      assert.equal(createHash("sha256").update(bytes).digest("hex"), sha256, `${browser} ${file}`);
    }
  }
});

const PAGES = ["sidebar.html"];

test("extension pages take their version label from the manifest", async () => {
  for (const page of PAGES) {
    const html = await readFile(new URL(`../dist/extension/chrome/${page}`, import.meta.url), "utf8");
    assert.doesNotMatch(html, /(BioPeek|BioGist|BioKhoj)?\s*<span>v\d+\.\d+|\b(BioPeek|BioGist|BioKhoj) v\d+\.\d+/, page);
  }
});

test("the web app stands alone at gist.biolang.dev and works offline", async () => {
  const html = await readFile(new URL("../dist/web/index.html", import.meta.url), "utf8");
  // It used to sit inside a biolang.dev page with the site's header and loader.
  assert.doesNotMatch(html, /data-component=|src="main\.js"/);
  assert.match(html, /<body class="[^"]*\bcomponents-loaded\b/); // the shared stylesheet hides an unmarked page
  const sw = await readFile(new URL("../dist/web/sw.js", import.meta.url), "utf8");
  const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.ok(sw.includes(`const CACHE_NAME = "biogist-web-${version}";`));
  for (const [, file] of sw.match(/const SHELL = \[([^\]]+)\]/)[1].matchAll(/"([^"]+)"/g)) {
    await readFile(new URL(`../dist/web/${file === "./" ? "index.html" : file}`, import.meta.url));
  }
});
