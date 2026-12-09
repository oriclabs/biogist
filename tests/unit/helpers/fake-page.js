// A minimal page for running the real content.js in a vm context: one body of
// visible text, optional links, and a chrome.runtime that records messages.
// Files are injected the way the background injects them.

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const COMMON = path.join(__dirname, "..", "..", "..", "src", "extension", "common");
const cache = {};
const read = (f) => cache[f] || (cache[f] = fs.readFileSync(path.join(COMMON, f), "utf8"));

function createPage(opts) {
  opts = opts || {};
  const page = { text: opts.text || "", links: opts.links || [], sent: [], listeners: [], observers: 0 };
  const location = Object.assign({ href: "https://example.org/paper", hostname: "example.org", pathname: "/paper", search: "" }, opts.location || {});
  const parent = { tagName: "P", offsetParent: {}, classList: { contains: () => false }, closest: () => null };

  const document = {
    title: opts.title || "A paper",
    contentType: "text/html",
    location,
    get body() {
      return { innerText: page.text, addEventListener() {}, removeEventListener() {} };
    },
    createTreeWalker(root, what, filter) {
      const nodes = [{ textContent: page.text, parentElement: parent }];
      let i = 0;
      return {
        nextNode() {
          while (i < nodes.length) {
            const n = nodes[i++];
            if (!filter || filter.acceptNode(n) === 1) return n;
          }
          return null;
        }
      };
    },
    querySelectorAll(sel) {
      return sel === "a[href]" ? page.links.map((href) => ({ href, textContent: href })) : [];
    },
    querySelector() { return null; },
    createElement() {
      let text = "";
      return {
        set textContent(v) { text = v; },
        get textContent() { return text; },
        get innerHTML() { return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"); }
      };
    }
  };

  const sandbox = {
    console,
    document,
    location,
    history: { pushState() {}, replaceState() {} },
    NodeFilter: { SHOW_TEXT: 4, FILTER_ACCEPT: 1, FILTER_REJECT: 2 },
    MutationObserver: class { constructor() { page.observers++; } observe() {} disconnect() {} },
    setTimeout: () => 0,
    clearTimeout() {},
    addEventListener() {},
    chrome: {
      runtime: {
        sendMessage(msg) { page.sent.push(msg); },
        onMessage: { addListener(fn) { page.listeners.push(fn); } }
      }
    }
  };
  sandbox.window = sandbox;
  vm.createContext(sandbox);

  page.window = sandbox;
  page.inject = (files) => {
    (files || ["hgnc-symbols.js", "biogist-core.js", "content.js"]).forEach((f) => vm.runInContext(read(f), sandbox, { filename: f }));
  };
  // Sends a message to every listener, as tabs.sendMessage does.
  page.message = (msg) => {
    let reply;
    page.listeners.forEach((fn) => fn(msg, {}, (r) => { reply = r; }));
    return reply;
  };
  // Asks for a scan and returns the entities the page reported.
  page.scan = () => {
    page.sent.length = 0;
    page.message({ type: "scan" });
    const report = page.sent.filter((m) => m.type === "entities-detected").pop();
    return report ? report.entities : [];
  };
  return page;
}

module.exports = { createPage };
