import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const src = path.join(root, "src");
const dist = path.join(root, "dist");

async function copyTree(from, to) {
  await mkdir(path.dirname(to), { recursive: true });
  await cp(from, to, { recursive: true });
}

await rm(dist, { recursive: true, force: true });
await copyTree(path.join(src, "web"), path.join(dist, "web"));
await copyTree(path.join(src, "extension", "common", "icons"), path.join(dist, "web", "icons"));

// The offline worker's cache is named after the release, so an update
// replaces the old copy instead of mixing files from two releases.
const { version } = JSON.parse(await readFile(path.join(root, "package.json"), "utf8"));
const sw = path.join(dist, "web", "sw.js");
await writeFile(sw, (await readFile(sw, "utf8")).replaceAll("__BIOGIST_VERSION__", version));

for (const browser of ["chrome", "firefox", "edge"]) {
  const platform = browser === "edge" ? "chrome" : browser;
  const out = path.join(dist, "extension", browser);
  await copyTree(path.join(src, "extension", "common"), out);
  await copyTree(path.join(src, "extension", "platform", platform), out);
}

console.log("Built BioGist web, Chrome, Firefox, and Edge outputs in dist/");
