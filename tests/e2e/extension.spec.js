// The real built extension, loaded into Chromium: what a user keeps between
// versions (pins, notes, history, settings) is read back and shown.
const { test, expect, chromium } = require("@playwright/test");
const path = require("node:path");

const EXT = path.resolve(__dirname, "..", "..", "dist", "extension", "chrome");
const TEXT = "BRCA1 and TP53 mutations, with rs121913529, were found in breast cancer patients treated with olaparib.";

let ctx, id, sw;
test.beforeEach(async () => {
  ctx = await chromium.launchPersistentContext("", { channel: "chromium", headless: true,
    args: [`--disable-extensions-except=${EXT}`, `--load-extension=${EXT}`] });
  // Offline: lookups get empty answers.
  await ctx.route(/^https?:\/\//, (r) => r.fulfill({ status: 200, contentType: "application/json", body: "{}" }));
  [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent("serviceworker");
  id = new URL(sw.url()).host;
});
test.afterEach(async () => { await ctx.close(); });

async function scanPasted(page) {
  await page.locator("#btn-paste-text").click();
  await page.locator("#paste-textarea").fill(TEXT);
  await page.locator("#paste-scan").click();
  await expect(page.getByText("BRCA1", { exact: true }).first()).toBeVisible();
}

test("data saved by an earlier version is shown: note, pin, history and a hidden type", async () => {
  // The shapes 1.1.0 writes (recordHistory, saveNotes, savePinnedEntities, saveEnabledTypes).
  await sw.evaluate(() => chrome.storage.local.set({
    biogist_notes: { "gene:BRCA1": "Check in the next cohort" },
    biogist_pinned: ["gene:BRCA1"],
    biogist_history: [{ type: "gene", id: "TP53", url: "https://example.org/paper", title: "Example paper on TP53", ts: Date.now() }],
    biogist_enabled_types: ["gene", "variant", "drug"],
  }));
  const page = await ctx.newPage();
  await page.goto(`chrome-extension://${id}/sidebar.html`);

  await page.locator("#btn-history-inline").click();
  await expect(page.locator("#history-panel")).toContainText("Example paper on TP53");
  await page.locator("#btn-close-history").click();

  await scanPasted(page);
  await expect(page.locator('[title="Unpin"]')).toHaveCount(1);
  await page.getByText("BRCA1", { exact: true }).first().click();
  // The note survives the details being drawn after their lookups.
  await expect(page.locator("#detail-panel .note-box")).toHaveText("Check in the next cohort");
  await page.waitForTimeout(1500);
  await expect(page.locator("#detail-panel .note-box")).toHaveText("Check in the next cohort");
  await expect(page.locator("#detail-panel .note-ui")).toHaveCount(1);
});

test("a note added in the details is saved and shown again", async () => {
  const page = await ctx.newPage();
  await page.goto(`chrome-extension://${id}/sidebar.html`);
  await scanPasted(page);
  await page.getByText("TP53", { exact: true }).first().click();
  await page.getByRole("button", { name: "Add Note" }).click();
  await page.locator(".note-input").fill("Follow up on the p53 assay");
  await page.getByRole("button", { name: "Save Note" }).click();
  await expect(page.locator("#detail-panel .note-box")).toHaveText("Follow up on the p53 assay");
  expect((await sw.evaluate(() => chrome.storage.local.get("biogist_notes"))).biogist_notes).toEqual({ "gene:TP53": "Follow up on the p53 assay" });

  await page.reload();
  await scanPasted(page);
  await page.getByText("TP53", { exact: true }).first().click();
  await expect(page.locator("#detail-panel .note-box")).toHaveText("Follow up on the p53 assay");
});
