// BioGist — Unit tests for the page scan in content.js
// The real content.js is injected into a minimal page (tests/unit/helpers/
// fake-page.js) together with the shared gene list and core, the way the
// background injects it, and asked to scan.
// Run with: node --test detection.test.js

const { test } = require('node:test');
const assert = require('node:assert');
const { createPage } = require('./helpers/fake-page');

function scan(text, extra) {
  const page = createPage(Object.assign({ text }, extra || {}));
  page.inject();
  return page.scan();
}
const ofType = (entities, type) => entities.filter(e => e.type === type);
// Arrays from the page's context are copied so deepStrictEqual compares values.
const ids = (entities, type) => [...ofType(entities, type).map(e => e.id)];
const pdbIds = (entities) => [...entities.filter(e => e.subtype === "pdb").map(e => e.id)];

// ── Genes ──

test('Gene detection — author initials in a reference are not genes', () => {
  // From a lactic acid bacteria paper: "APP" and "CM" are Kayodé's and Galanakis's initials.
  const text = 'Genera of lactic acid bacteria isolated from a maize dough. Kayodé APP, Galanakis CM, Hounhouigan DJ. Food Microbiol 2026.';
  assert.deepStrictEqual(ids(scan(text), 'gene'), []);
  assert.deepStrictEqual(ids(scan('Smith J, Kayodé APP. A study.'), 'gene'), []);
  assert.deepStrictEqual(ids(scan("O'Brien JUN, Müller CM and colleagues found JUN up."), 'gene'), ['JUN']);
});

test('Gene detection — gene lists in prose are still genes', () => {
  assert.deepStrictEqual(ids(scan('Human APP, BACE1 and PSEN1 were expressed.'), 'gene'), ['APP', 'BACE1', 'PSEN1']);
  assert.deepStrictEqual(ids(scan('Mutant APP, PSEN1 and Tau mice.'), 'gene'), ['APP', 'PSEN1']);
  assert.deepStrictEqual(ids(scan('In Alzheimer disease, APP and MAPT are central.'), 'gene'), ['APP', 'MAPT']);
});


test('Gene detection — finds known symbols', () => {
  const genes = ids(scan("The BRCA1 and TP53 genes are associated with cancer risk."), "gene");
  assert.ok(genes.includes("BRCA1"), "Should find BRCA1");
  assert.ok(genes.includes("TP53"), "Should find TP53");
});

test('Gene detection — uses the shared HGNC list, not a short list of its own', () => {
  // Neither symbol was in the ~200 genes content.js used to keep by hand.
  const genes = ids(scan("Expression of ZNF217 and SLC2A1 was elevated."), "gene");
  assert.ok(genes.includes("ZNF217"));
  assert.ok(genes.includes("SLC2A1"));
});

test('Gene detection — excludes common English words', () => {
  const genes = ids(scan("THE SET OF ALL GENES CAN MAP TO THIS END. REST AND IMPACT."), "gene");
  for (const word of ["THE", "SET", "ALL", "CAN", "MAP", "END", "REST", "IMPACT"]) {
    assert.ok(!genes.includes(word), "Should exclude " + word);
  }
});

test('Gene detection — counts occurrences', () => {
  const brca1 = ofType(scan("BRCA1 is mutated. BRCA1 testing is important. BRCA1 variants are pathogenic."), "gene").find(g => g.id === "BRCA1");
  assert.ok(brca1, "Should find BRCA1");
  assert.equal(brca1.count, 3, "Should count 3 occurrences");
});

test('Gene detection — does not find non-gene uppercase words', () => {
  assert.equal(ofType(scan("HELLO WORLD TESTING RANDOM UPPERCASE WORDS"), "gene").length, 0);
});

test('Gene detection — finds hyphenated symbols', () => {
  assert.ok(ids(scan("Typing of HLA-A and HLA-B alleles."), "gene").includes("HLA-A"));
});

// ── Variants ──

test('Variant detection — finds rsIDs', () => {
  const v = ids(scan("The variant rs28934576 is associated with cancer. Also rs1801133 is relevant."), "variant");
  assert.ok(v.includes("rs28934576"));
  assert.ok(v.includes("rs1801133"));
});

test('Variant detection — finds HGVS notation', () => {
  const v = ofType(scan("The mutation NM_007294.4:c.5266dupC was identified."), "variant");
  assert.ok(v.some(x => x.subtype === "hgvs"));
});

test('Variant detection — finds ClinVar IDs', () => {
  assert.ok(ofType(scan("See ClinVar VCV000017599 for details."), "variant").some(v => v.subtype === "clinvar"));
});

test('Variant detection — deduplicates', () => {
  const v = ofType(scan("rs28934576 is important. We analyzed rs28934576 again."), "variant");
  assert.equal(v.filter(x => x.id === "rs28934576").length, 1);
});

// ── Accessions ──

test('Accession detection — finds GEO series', () => {
  const geo = ofType(scan("Data deposited in GSE62944."), "accession").find(a => a.id === "GSE62944");
  assert.ok(geo);
  assert.equal(geo.subtype, "geo_series");
});

test('Accession detection — finds SRA runs, BioProject, Ensembl, RefSeq and DOIs', () => {
  const acc = ofType(scan("Run SRR1234567 in PRJNA289974; gene ENSG00000012048; transcript NM_007294.4; see 10.1038/nrg.2016.49."), "accession");
  const found = acc.map(a => a.id);
  assert.ok(found.includes("SRR1234567"));
  assert.ok(found.includes("PRJNA289974"));
  assert.ok(found.includes("ENSG00000012048"));
  assert.ok(acc.some(a => a.subtype === "refseq_mrna"));
  assert.ok(acc.some(a => a.subtype === "doi"));
});

// ── PDB IDs ──

test('PDB — IDs named as PDB entries are found', () => {
  const text = "The structures (PDB 4HHB, PDB ID: 6LU7) and PDB entries 1ABC, 2XYZ and 101M were compared. " +
    "Coordinates from the Protein Data Bank (3J3Q) and https://www.rcsb.org/structure/1TUP were used.";
  const found = pdbIds(scan(text));
  for (const id of ["4HHB", "6LU7", "1ABC", "2XYZ", "101M", "3J3Q", "1TUP"]) {
    assert.ok(found.includes(id), "Should find " + id + " (found " + found.join(",") + ")");
  }
});

test('PDB — everyday tokens with the same shape are not PDB IDs', () => {
  const text = "Reporter assays on the 3UTR and 5UTR, a 401K plan, 100X coverage, a 2WAY ANOVA, 1DAY later. " +
    "Bare IDs such as 4HHB without saying PDB are not taken either.";
  assert.deepStrictEqual(pdbIds(scan(text)), []);
});

test('PDB — lookalikes are refused even right after "PDB"', () => {
  const found = pdbIds(scan("PDB analysis of the 3UTR, 5UTR, 2WAY and 1DAY samples; PDB 401K 100X."));
  assert.deepStrictEqual(found, []);
});

// ── Species ──

test('Species detection — finds Human, Mouse, E. coli, case insensitive', () => {
  assert.ok(ids(scan("This study was conducted in Homo sapiens samples."), "species").includes("Human"));
  assert.ok(ids(scan("Experiments performed in Mus musculus."), "species").includes("Mouse"));
  assert.ok(ids(scan("E. coli K-12 strain was used."), "species").includes("E. coli"));
  assert.ok(ids(scan("The HUMAN genome was sequenced."), "species").includes("Human"));
});

// ── Files ──

test('File links — bio data files on the page are reported', () => {
  const entities = scan("Data files below.", { links: ["https://example.org/data/sample.vcf.gz", "https://example.org/about.html"] });
  assert.deepStrictEqual(ids(entities, "file"), ["https://example.org/data/sample.vcf.gz"]);
});

// ── Whole page ──

test('Full text scan — real abstract', () => {
  const entities = scan(`
    Mutations in BRCA1 and BRCA2 are associated with increased risk of breast
    and ovarian cancer in Homo sapiens. We analyzed variant rs80357906 in a cohort
    from GSE62944 (SRP045636, BioProject PRJNA289974). The reference transcript
    NM_007294.4 was used. See 10.1186/s12864-018-4601-5 for full details.
  `);
  assert.ok(ofType(entities, "gene").length >= 2);
  assert.ok(ofType(entities, "variant").length >= 1);
  assert.ok(ofType(entities, "accession").length >= 3);
  assert.ok(ofType(entities, "species").length >= 1);
});

test('Empty and non-bio text return no entities', () => {
  assert.equal(scan("").length, 0);
  assert.equal(scan("The quick brown fox jumps over the lazy dog. JavaScript is a programming language.").length, 0);
});

// ── Injection ──

test('Injecting twice keeps one listener; the next scan sees the new page text', () => {
  const page = createPage({ text: "BRCA1 is mutated." });
  page.inject();
  const pushState = page.window.history.pushState;
  page.inject();
  page.inject(["content.js"]);
  assert.equal(page.listeners.length, 1, "one onMessage listener");
  assert.equal(page.observers, 0, "no MutationObserver is started on injection");
  assert.strictEqual(page.window.history.pushState, pushState, "history hooks are not wrapped again");

  page.text = "BRCA1 and TP53 are mutated.";
  const genes = ids(page.scan(), "gene");
  assert.deepStrictEqual(genes.sort(), ["BRCA1", "TP53"]);
  assert.equal(page.sent.filter(m => m.type === "entities-detected").length, 1, "one report per scan");
});

test('Injection alone does not scan or report anything', () => {
  const page = createPage({ text: "BRCA1 gene mutation in human genome sequencing", title: "Genome paper" });
  page.inject();
  assert.equal(page.sent.length, 0);
});
