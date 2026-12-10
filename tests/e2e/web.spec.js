// BioGist web app: layout at desktop, tablet and phone widths, and what a
// reader does: scan text or a page, try an example, choose an entity.
// NCBI and the page-fetching proxy are stand-ins; nothing leaves the machine.
// @ts-check
const { test, expect } = require("@playwright/test");
const { pageProblems, settle } = require("./checks");

const GENE = { 672: { name: "BRCA1", description: "BRCA1 DNA repair associated", organism: { scientificname: "Homo sapiens" }, chromosome: "17", maplocation: "17q21.31", summary: "This gene encodes a nuclear phosphoprotein." } };

/** NCBI answers with BRCA1 for any gene; anything else outside the test server is refused. */
async function useStandIns(context, { page: pageHtml = null } = {}) {
  const refused = [];
  await context.route(/^https?:\/\/(?!localhost)/, (route) => {
    const url = route.request().url();
    if (url.includes("eutils.ncbi.nlm.nih.gov") && url.includes("esearch.fcgi?db=gene")) return route.fulfill({ json: { esearchresult: { idlist: ["672"] } } });
    if (url.includes("eutils.ncbi.nlm.nih.gov") && url.includes("esummary.fcgi?db=gene")) return route.fulfill({ json: { result: GENE } });
    if (url.includes("eutils.ncbi.nlm.nih.gov")) return route.fulfill({ json: { esearchresult: { idlist: [] } } });
    if (url.startsWith("https://api.allorigins.win/") && pageHtml) return route.fulfill({ status: 200, contentType: "text/html", body: pageHtml });
    if (url.startsWith("https://api.allorigins.win/")) return route.fulfill({ status: 403, body: "forbidden" });
    refused.push(url);
    return route.abort();
  });
  return refused;
}

async function openApp(page) {
  await page.goto("/web/index.html");
  await expect(page.locator("#btn-scan")).toBeVisible();
}

const entity = (page, id) => page.locator(".entity-item", { has: page.locator(".entity-name", { hasText: new RegExp(`^${id}$`) }) });

for (const [label, width, height] of [["desktop", 1440, 900], ["laptop", 1024, 768], ["phone", 375, 740]]) {
  test(`${label}: the results fit and read well, and choosing an entity shows its details`, async ({ page, context }) => {
    await useStandIns(context);
    await page.setViewportSize({ width, height });
    await openApp(page);
    await settle(page);
    expect(await page.evaluate(pageProblems)).toEqual([]);

    await page.getByRole("button", { name: "BRCA1 paper" }).click();
    await expect(page.locator("#status-msg")).toContainText(/Found \d+ entities in this text/);
    expect(await page.evaluate(pageProblems)).toEqual([]);

    const scrollBefore = await page.evaluate(() => window.scrollY);
    await entity(page, "BRCA1").first().click();
    await expect(page.locator("#detail-title")).toHaveText("BRCA1");
    await expect(page.locator("#detail-body")).toContainText("17q21.31");
    // The details are on screen, not below it.
    await expect.poll(async () => {
      const r = await page.locator("#detail-panel").boundingBox();
      return r && r.y >= -1 && r.y < height - 100;
    }).toBe(true);
    if (width >= 1024) expect(await page.evaluate(() => window.scrollY)).toBe(scrollBefore);
    expect(await page.evaluate(pageProblems)).toEqual([]);
  });
}

test("an example scans at once, and each entity shows the text it was found in", async ({ page, context }) => {
  await useStandIns(context);
  await openApp(page);
  await page.getByRole("button", { name: "GEO dataset" }).click();
  await expect(entity(page, "ACE2")).toBeVisible();
  await expect(entity(page, "ACE2").locator(".entity-snippet")).toContainText("ACE2");
  await expect(entity(page, "GSE153380")).toBeVisible();
});

test("author initials in a reference are not listed as genes", async ({ page, context }) => {
  await useStandIns(context);
  await openApp(page);
  await page.locator("#text-input").fill("Genera of lactic acid bacteria isolated from a maize dough. Kayodé APP, Galanakis CM, Hounhouigan DJ. Food Microbiol 2026. BRCA1 was not studied.");
  await page.getByRole("button", { name: "Scan text" }).click();
  await expect(entity(page, "BRCA1")).toBeVisible();
  await expect(entity(page, "APP")).toHaveCount(0);
});

test("text with nothing to find says so", async ({ page, context }) => {
  await useStandIns(context);
  await openApp(page);
  await page.locator("#text-input").fill("The weather was mild and the river was calm.");
  await page.getByRole("button", { name: "Scan text" }).click();
  await expect(page.locator("#status-msg")).toContainText("Nothing found in this text");
});

test("Scan text scans the text and Scan page scans the page, each on its own", async ({ page, context }) => {
  await useStandIns(context, { page: "<html><body><script>var TP53;</script><p>KRAS and EGFR were sequenced (GSE62944).</p></body></html>" });
  await openApp(page);
  await page.locator("#text-input").fill("TP53 was mutated.");
  await page.locator("#url-input").fill("https://example.org/paper");

  await page.getByRole("button", { name: "Scan text" }).click();
  await expect(entity(page, "TP53")).toBeVisible();
  await expect(entity(page, "KRAS")).toHaveCount(0);

  await page.getByRole("button", { name: "Scan page" }).click();
  await expect(entity(page, "KRAS")).toBeVisible();
  await expect(entity(page, "EGFR")).toBeVisible();
  await expect(page.locator("#status-msg")).toContainText("on that page");
  // Scripts on the fetched page are not read as text.
  await expect(entity(page, "TP53")).toHaveCount(0);
});

test("a page that can't be read says what to do instead", async ({ page, context }) => {
  await useStandIns(context);
  await openApp(page);
  await page.locator("#url-input").fill("https://example.org/paywalled");
  await page.locator("#url-input").press("Enter");
  await expect(page.locator("#status-msg")).toContainText("Couldn't read that page");
  await expect(page.locator("#status-msg")).toContainText("paste it here instead");
  await expect(page.getByRole("button", { name: "Scan page" })).toBeEnabled();
});

test("keyboard: an entity can be chosen with Tab and Enter", async ({ page, context }) => {
  await useStandIns(context);
  await openApp(page);
  await page.getByRole("button", { name: "BRCA1 paper" }).click();
  const first = page.locator(".entity-item").first();
  await first.focus();
  await page.keyboard.press("Enter");
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator("#detail-title")).not.toHaveText("Details");
});

test("the page shows at once and loads without errors", async ({ page, context }) => {
  await useStandIns(context);
  const errors = [];
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  page.on("pageerror", (e) => errors.push(e.message));
  await openApp(page);
  // Really shown: the shared stylesheet keeps an unmarked page at opacity 0,
  // and Playwright counts that as visible.
  expect(await page.evaluate(() => getComputedStyle(document.querySelector("main")).opacity)).toBe("1");
  await page.waitForLoadState("networkidle");
  expect(errors).toEqual([]);
});
