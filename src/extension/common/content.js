// BioGist — Content Script
// Scans web pages for biological entities (genes, variants, accessions, bio-files).
// Highlights detected entities and communicates with the sidebar via the background worker.

(function() {
  "use strict";

  // The background injects this file each time a scan is asked for. A second
  // copy would add another message listener and history hooks, so every
  // message would be answered twice; the first copy is kept, and it answers
  // the "scan" message the background sends after injecting.
  if (window.__biogistLoaded) return;
  window.__biogistLoaded = true;

  var detected = [];
  var highlighted = false;

  // ── Gene Symbol Set ─────────────────────────────────────────────────────
  // The background injects hgnc-symbols.js and biogist-core.js before this
  // file, so the page scan uses the same HGNC list and exclusion words as the
  // sidebar instead of a second, shorter list kept by hand.

  var core = window.BioGistCore;
  var GENE_SYMBOLS = core.GENE_SYMBOLS;
  var EXCLUDE = core.EXCLUDE;
  var inAuthorList = core.inAuthorList;

  // ── Detection Functions ──────────────────────────────────────────────────

  // Extract a snippet of text around a position
  function getSnippet(text, pos, radius) {
    radius = radius || 40;
    var start = Math.max(0, pos - radius);
    var end = Math.min(text.length, pos + radius);
    var s = text.substring(start, end).replace(/\s+/g, " ").trim();
    return (start > 0 ? "..." : "") + s + (end < text.length ? "..." : "");
  }

  function detectGenes(text) {
    var results = [];
    var seen = {};
    var re = /\b([A-Z][A-Z0-9]{1,9})\b/g;
    var match;
    while ((match = re.exec(text)) !== null) {
      var symbol = match[1];
      if (!EXCLUDE.has(symbol) && GENE_SYMBOLS.has(symbol) && !inAuthorList(text, match.index, symbol)) {
        if (!seen[symbol]) {
          seen[symbol] = { type: "gene", id: symbol, position: match.index, count: 1, snippet: getSnippet(text, match.index) };
        } else {
          seen[symbol].count++;
        }
      }
    }
    // Also catch gene names with hyphens (e.g. HLA-A, HLA-B)
    var hyphenRe = /\b([A-Z][A-Z0-9]+-[A-Z0-9]+)\b/g;
    while ((match = hyphenRe.exec(text)) !== null) {
      if (GENE_SYMBOLS.has(match[1]) && !seen[match[1]]) {
        seen[match[1]] = { type: "gene", id: match[1], position: match.index, count: 1, snippet: getSnippet(text, match.index) };
      }
    }
    return Object.values(seen);
  }

  function detectVariants(text) {
    var results = [];
    var seen = {};
    var match;

    function addVariant(id, subtype, pos) {
      if (!seen[id]) {
        seen[id] = { type: "variant", id: id, subtype: subtype, position: pos, count: 1, snippet: getSnippet(text, pos) };
      } else {
        seen[id].count++;
      }
    }

    var rsRe = /\b(rs\d{3,12})\b/gi;
    while ((match = rsRe.exec(text)) !== null) addVariant(match[1].toLowerCase(), "rsid", match.index);

    var hgvsRe = /\b((?:NM_|NP_|NC_)\d+(?:\.\d+)?:[cpg]\.\S+?)(?=[\s,;)\]]|$)/g;
    while ((match = hgvsRe.exec(text)) !== null) addVariant(match[1], "hgvs", match.index);

    var clinvarRe = /\b(VCV\d{9,12})\b/g;
    while ((match = clinvarRe.exec(text)) !== null) addVariant(match[1], "clinvar", match.index);

    var cosmicRe = /\b(COSM\d{3,10})\b/g;
    while ((match = cosmicRe.exec(text)) !== null) addVariant(match[1], "cosmic", match.index);

    return Object.values(seen);
  }

  // A PDB ID has the same shape as everyday tokens: 3UTR, 5UTR, 2WAY, 1DAY,
  // 401K, 100X. Shape alone cannot tell 4HHB from 3UTR, so an ID only counts
  // when "PDB" (or "Protein Data Bank", or an RCSB/PDBe entry link) comes
  // shortly before it, as in "PDB 4HHB", "PDB ID: 6LU7" or "PDB entries
  // 1ABC, 2XYZ and 3DEF". Words that are never IDs are refused outright.
  var PDB_LOOKALIKES = /^\d(?:UTR|DAY|WAY|D[A-Z]?|K|X|ST|ND|RD|TH|PM|AM)$/;
  var PDB_CONTEXT = /\bPDB\b|Protein Data Bank|rcsb\.org\/(?:structure|pdb)|pdbe?\/entry/i;
  var PDB_CONTEXT_CHARS = 60;

  function isPdbMention(text, id, pos) {
    if (!/[A-Z]/.test(id.slice(1))) return false;   // all digits: a number
    // Leading digits are collapsed so 401K and 100X are tested as 4K and 1X.
    if (PDB_LOOKALIKES.test(id.replace(/^(\d)\d*/, "$1"))) return false;
    var before = text.substring(Math.max(0, pos - PDB_CONTEXT_CHARS), pos);
    return PDB_CONTEXT.test(before);
  }

  function detectAccessions(text) {
    var results = [];
    var seen = new Set();
    var match;

    var patterns = [
      // GEO
      { re: /\b(GSE\d{3,8})\b/g, subtype: "geo_series" },
      { re: /\b(GSM\d{3,8})\b/g, subtype: "geo_sample" },
      { re: /\b(GPL\d{2,6})\b/g, subtype: "geo_platform" },
      // SRA / ENA / DDBJ
      { re: /\b(SRR\d{5,10})\b/g, subtype: "sra_run" },
      { re: /\b(SRX\d{5,10})\b/g, subtype: "sra_experiment" },
      { re: /\b(SRP\d{5,10})\b/g, subtype: "sra_project" },
      { re: /\b(SRS\d{5,10})\b/g, subtype: "sra_sample" },
      { re: /\b(ERR\d{5,10})\b/g, subtype: "ena_run" },
      { re: /\b(ERX\d{5,10})\b/g, subtype: "ena_experiment" },
      { re: /\b(DRR\d{5,10})\b/g, subtype: "dra_run" },
      // BioProject / BioSample
      { re: /\b(PRJNA\d{4,8})\b/g, subtype: "bioproject" },
      { re: /\b(PRJEB\d{4,8})\b/g, subtype: "bioproject_eu" },
      { re: /\b(PRJDB\d{4,8})\b/g, subtype: "bioproject_jp" },
      { re: /\b(SAMN\d{6,10})\b/g, subtype: "biosample" },
      { re: /\b(SAME\d{6,10})\b/g, subtype: "biosample_eu" },
      // Assemblies
      { re: /\b(GCA_\d{9}\.\d+)\b/g, subtype: "genbank_assembly" },
      { re: /\b(GCF_\d{9}\.\d+)\b/g, subtype: "refseq_assembly" },
      // Ensembl
      { re: /\b(ENSG\d{11})\b/g, subtype: "ensembl_gene" },
      { re: /\b(ENST\d{11})\b/g, subtype: "ensembl_transcript" },
      { re: /\b(ENSP\d{11})\b/g, subtype: "ensembl_protein" },
      // RefSeq transcripts / proteins
      { re: /\b(NM_\d{6,9}(?:\.\d+)?)\b/g, subtype: "refseq_mrna" },
      { re: /\b(NP_\d{6,9}(?:\.\d+)?)\b/g, subtype: "refseq_protein" },
      { re: /\b(NC_\d{6,9}(?:\.\d+)?)\b/g, subtype: "refseq_chromosome" },
      // PDB IDs (digit 1-9 + 3 letters/digits, e.g. 4HHB, 6LU7, 101M); only
      // where the text names the PDB, see isPdbMention
      { re: /\b([1-9][A-Z0-9]{3})\b/g, subtype: "pdb", accept: isPdbMention },
      // PubMed IDs (PMID: prefix)
      { re: /PMID:\s*(\d{5,9})/g, subtype: "pubmed" },
      // DOI
      { re: /\b(10\.\d{4,9}\/[^\s,;)}\]]+)/g, subtype: "doi" },
    ];

    for (var i = 0; i < patterns.length; i++) {
      var p = patterns[i];
      p.re.lastIndex = 0;
      while ((match = p.re.exec(text)) !== null) {
        var id = match[1];
        if (p.accept && !p.accept(text, id, match.index)) continue;
        var key = p.subtype + ":" + id;
        if (!seen.has(key)) {
          seen.add(key);
          results.push({ type: "accession", id: id, subtype: p.subtype, position: match.index });
        }
      }
    }

    return results;
  }

  // ── Species Detection ──────────────────────────────────────────────────

  function detectSpecies(text) {
    var species = [
      { pattern: /\b(Homo sapiens|human|H\. sapiens)\b/gi, name: "Human", taxid: "9606" },
      { pattern: /\b(Mus musculus|mouse|M\. musculus)\b/gi, name: "Mouse", taxid: "10090" },
      { pattern: /\b(Rattus norvegicus|rat|R\. norvegicus)\b/gi, name: "Rat", taxid: "10116" },
      { pattern: /\b(Drosophila melanogaster|fruit fly|D\. melanogaster)\b/gi, name: "Fruit fly", taxid: "7227" },
      { pattern: /\b(Caenorhabditis elegans|C\. elegans|nematode)\b/gi, name: "C. elegans", taxid: "6239" },
      { pattern: /\b(Danio rerio|zebrafish|D\. rerio)\b/gi, name: "Zebrafish", taxid: "7955" },
      { pattern: /\b(Saccharomyces cerevisiae|yeast|S\. cerevisiae|budding yeast)\b/gi, name: "Yeast", taxid: "4932" },
      { pattern: /\b(Arabidopsis thaliana|A\. thaliana)\b/gi, name: "Arabidopsis", taxid: "3702" },
      { pattern: /\b(Escherichia coli|E\. coli)\b/gi, name: "E. coli", taxid: "562" },
    ];
    var found = [];
    var seen = new Set();
    species.forEach(function(sp) {
      sp.pattern.lastIndex = 0;
      if (sp.pattern.test(text) && !seen.has(sp.name)) {
        seen.add(sp.name);
        found.push({ type: "species", id: sp.name, subtype: sp.taxid });
      }
    });
    return found;
  }

  function detectFileLinks() {
    var results = [];
    var seen = new Set();
    var links = document.querySelectorAll("a[href]");
    var bioExts = /\.(fastq|fq|fasta|fa|fna|vcf|bcf|bam|cram|bed|bedgraph|bigwig|bw|gff|gff3|gtf|sam|tsv|csv|parquet|h5ad|loom|mzml|mzxml|mgf)(\.gz|\.bgz|\.bz2|\.zst)?$/i;

    for (var i = 0; i < links.length; i++) {
      var a = links[i];
      var href = a.href;
      if (!href || seen.has(href)) continue;
      var m = href.match(bioExts);
      if (m) {
        seen.add(href);
        var ext = m[1].toUpperCase();
        if (m[2]) ext += m[2].toUpperCase();
        results.push({
          type: "file",
          id: href,
          subtype: ext,
          text: (a.textContent || "").trim().substring(0, 60)
        });
      }
    }
    return results;
  }

  // ── Page Scanner ─────────────────────────────────────────────────────────

  function getVisibleText() {
    if (!document.body) return "";
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode: function(node) {
        var parent = node.parentElement;
        if (!parent) return NodeFilter.FILTER_REJECT;
        var tag = parent.tagName;
        if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" || tag === "TEMPLATE") {
          return NodeFilter.FILTER_REJECT;
        }
        if (parent.offsetParent === null && tag !== "BODY" && tag !== "HTML") {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      }
    });

    var chunks = [];
    var node;
    var charCount = 0;
    var charLimit = 500000;
    while ((node = walker.nextNode())) {
      var t = node.textContent;
      if (t.trim().length > 1) {
        chunks.push(t);
        charCount += t.length;
        if (charCount >= charLimit) break;
      }
    }
    return chunks.join(" ");
  }

  function scanPage() {
    var fullText = getVisibleText();

    var entities = [];
    entities = entities.concat(detectGenes(fullText));
    entities = entities.concat(detectVariants(fullText));
    entities = entities.concat(detectAccessions(fullText));
    entities = entities.concat(detectFileLinks());
    entities = entities.concat(detectSpecies(fullText));

    // Sort by position (files/species without position go last)
    entities.sort(function(a, b) {
      var pa = a.position != null ? a.position : Infinity;
      var pb = b.position != null ? b.position : Infinity;
      return pa - pb;
    });

    return entities;
  }

  // ── Highlighting ─────────────────────────────────────────────────────────

  var HIGHLIGHT_STYLES = {
    gene:      "border-bottom:2px solid #8b5cf6;cursor:pointer;padding-bottom:1px",
    variant:   "border-bottom:2px solid #06b6d4;cursor:pointer;padding-bottom:1px",
    accession: "border-bottom:2px solid #f59e0b;cursor:pointer;padding-bottom:1px"
  };

  function escapeRegExp(s) {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  function highlightEntities(entities) {
    if (highlighted) return;

    // Build lookup sets per type
    var byType = { gene: new Set(), variant: new Set(), accession: new Set() };
    for (var i = 0; i < entities.length; i++) {
      var e = entities[i];
      if (byType[e.type]) byType[e.type].add(e.id);
    }

    // Walk text nodes and collect those containing any entity
    var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    var nodesToReplace = [];
    var node;

    while ((node = walker.nextNode())) {
      var text = node.textContent;
      if (text.trim().length < 2) continue;
      var parent = node.parentElement;
      if (!parent) continue;
      var tag = parent.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT" || tag === "TEXTAREA" || tag === "INPUT") continue;
      if (parent.classList && parent.classList.contains("biogist-hl")) continue;
      if (parent.closest && parent.closest(".biogist-wrap")) continue;

      var hasMatch = false;
      var iter, v;

      // Check genes
      iter = byType.gene.values();
      for (v = iter.next(); !v.done; v = iter.next()) {
        if (text.indexOf(v.value) !== -1) { hasMatch = true; break; }
      }
      // Check variants (case-insensitive for rsIDs)
      if (!hasMatch) {
        var lower = text.toLowerCase();
        iter = byType.variant.values();
        for (v = iter.next(); !v.done; v = iter.next()) {
          if (lower.indexOf(v.value.toLowerCase()) !== -1) { hasMatch = true; break; }
        }
      }
      // Check accessions
      if (!hasMatch) {
        iter = byType.accession.values();
        for (v = iter.next(); !v.done; v = iter.next()) {
          if (text.indexOf(v.value) !== -1) { hasMatch = true; break; }
        }
      }

      if (hasMatch) nodesToReplace.push(node);
    }

    // Replace text nodes in reverse to avoid DOM invalidation
    for (var j = nodesToReplace.length - 1; j >= 0; j--) {
      var tnode = nodesToReplace[j];
      if (!tnode.parentElement) continue;

      var html = tnode.textContent;
      var changed = false;

      // Highlight genes
      var gIter = byType.gene.values();
      for (var g = gIter.next(); !g.done; g = gIter.next()) {
        var gVal = g.value;
        var gRe = new RegExp("\\b(" + escapeRegExp(gVal) + ")\\b", "g");
        var newHtml = html.replace(gRe,
          '<span class="biogist-hl biogist-gene" data-entity="$1" data-type="gene" title="Gene: $1" style="' + HIGHLIGHT_STYLES.gene + '">$1</span>');
        if (newHtml !== html) { html = newHtml; changed = true; }
      }

      // Highlight variants
      var vIter = byType.variant.values();
      for (var vv = vIter.next(); !vv.done; vv = vIter.next()) {
        var vVal = vv.value;
        var vRe = new RegExp("\\b(" + escapeRegExp(vVal) + ")\\b", "gi");
        var newHtml2 = html.replace(vRe,
          '<span class="biogist-hl biogist-variant" data-entity="$1" data-type="variant" title="Variant: $1" style="' + HIGHLIGHT_STYLES.variant + '">$1</span>');
        if (newHtml2 !== html) { html = newHtml2; changed = true; }
      }

      // Highlight accessions
      var aIter = byType.accession.values();
      for (var aa = aIter.next(); !aa.done; aa = aIter.next()) {
        var aVal = aa.value;
        var aRe = new RegExp("\\b(" + escapeRegExp(aVal) + ")\\b", "g");
        var newHtml3 = html.replace(aRe,
          '<span class="biogist-hl biogist-accession" data-entity="$1" data-type="accession" title="Accession: $1" style="' + HIGHLIGHT_STYLES.accession + '">$1</span>');
        if (newHtml3 !== html) { html = newHtml3; changed = true; }
      }

      if (changed) {
        var wrapper = document.createElement("span");
        wrapper.className = "biogist-wrap";
        wrapper.innerHTML = html;
        tnode.parentElement.replaceChild(wrapper, tnode);
      }
    }

    // Attach click handler via event delegation (single listener)
    document.body.addEventListener("click", onHighlightClick, true);
    highlighted = true;
  }

  function onHighlightClick(e) {
    var el = e.target;
    if (!el.classList || !el.classList.contains("biogist-hl")) return;
    var entity = el.dataset.entity;
    var entityType = el.dataset.type;
    if (entity) {
      chrome.runtime.sendMessage({ type: "lookup", text: entity, entityType: entityType });
    }
  }

  function clearHighlights() {
    document.body.removeEventListener("click", onHighlightClick, true);

    var wrappers = document.querySelectorAll(".biogist-wrap");
    for (var i = 0; i < wrappers.length; i++) {
      var wrapper = wrappers[i];
      var parent = wrapper.parentNode;
      if (!parent) continue;
      var textNode = document.createTextNode(wrapper.textContent);
      parent.replaceChild(textNode, wrapper);
      parent.normalize();
    }

    highlighted = false;
  }

  // ── SPA Navigation Detection ─────────────────────────────────────────────
  // Detect URL changes in SPAs (pushState/popstate) and clear stale highlights
  var lastKnownUrl = location.href;

  function checkUrlChange() {
    if (location.href !== lastKnownUrl) {
      lastKnownUrl = location.href;
      clearHighlights();
      detected = [];
      // Re-scan if new page looks bio-relevant
      if (isBioPage()) {
        setTimeout(function() {
          detected = scanPage();
          if (detected.length > 0) {
            var pageText = document.body ? document.body.innerText.substring(0, 500000) : "";
            try {
              chrome.runtime.sendMessage({ type: "entities-detected", entities: detected, pageText: pageText, url: location.href, title: document.title });
              chrome.runtime.sendMessage({ type: "badge-count", count: detected.length });
            } catch(e) {}
          } else {
            try { chrome.runtime.sendMessage({ type: "badge-count", count: 0 }); } catch(e) {}
          }
        }, 2000);
      }
    }
  }

  // Listen for SPA navigation events
  window.addEventListener("popstate", checkUrlChange);
  // Intercept pushState/replaceState
  var origPushState = history.pushState;
  var origReplaceState = history.replaceState;
  history.pushState = function() { origPushState.apply(this, arguments); setTimeout(checkUrlChange, 100); };
  history.replaceState = function() { origReplaceState.apply(this, arguments); setTimeout(checkUrlChange, 100); };

  // ── Message Handling ─────────────────────────────────────────────────────

  chrome.runtime.onMessage.addListener(function(msg, sender, sendResponse) {
    if (msg.type === "scan") {
      try { chrome.runtime.sendMessage({ type: "scanning" }); } catch(e) {}
      if (isPdfPage()) {
        extractPdfText().then(function(pdfText) {
          if (pdfText.length >= 50) {
            detected = [];
            detected = detected.concat(detectGenes(pdfText));
            detected = detected.concat(detectVariants(pdfText));
            detected = detected.concat(detectAccessions(pdfText));
            detected = detected.concat(detectSpecies(pdfText));
          }
          chrome.runtime.sendMessage({
            type: "entities-detected",
            entities: detected,
            url: location.href,
            title: document.title || "PDF Document"
          });
          chrome.runtime.sendMessage({ type: "badge-count", count: detected.length });
        });
        sendResponse({ count: -1 }); // async; badge updates via message
        return true;
      }
      detected = scanPage();
      // Get page text for sidebar to run full detection (methods, drugs, etc.)
      var pageText = document.body ? document.body.innerText.substring(0, 500000) : "";
      chrome.runtime.sendMessage({
        type: "entities-detected",
        entities: detected,
        pageText: pageText,
        url: location.href,
        title: document.title
      });
      sendResponse({ count: detected.length });
      return true;
    }
    if (msg.type === "highlight") {
      highlightEntities(detected);
      sendResponse({ ok: true });
      return true;
    }
    if (msg.type === "clear-highlights") {
      clearHighlights();
      sendResponse({ ok: true });
      return true;
    }
    if (msg.type === "get-entities") {
      sendResponse({ entities: detected });
      return true;
    }
  });

  // ── PDF Support ──────────────────────────────────────────────────────────
  // Detect PDF pages and extract text for entity scanning.
  // Chrome's built-in PDF viewer uses a sandboxed <embed>, so we fetch the
  // PDF bytes directly and pull readable strings from text operators (Tj/TJ).

  function isPdfPage() {
    if (/\.pdf(\?|#|$)/i.test(location.href)) return true;
    if (document.querySelector('embed[type="application/pdf"]')) return true;
    var ct = document.contentType || "";
    if (ct.includes("application/pdf")) return true;
    return false;
  }

  async function extractPdfText() {
    try {
      var resp = await fetch(location.href);
      var buffer = await resp.arrayBuffer();
      var bytes = new Uint8Array(buffer);
      var decoder = new TextDecoder("latin1");
      var raw = decoder.decode(bytes);

      var text = "";
      var match;

      // Extract text from (string) Tj operators
      var tjRe = /\(([^)]{1,500})\)\s*Tj/g;
      while ((match = tjRe.exec(raw)) !== null) {
        text += match[1] + " ";
      }

      // Extract text from [(string)(string)] TJ arrays
      var tjArrayRe = /\[([^\]]{1,2000})\]\s*TJ/gi;
      while ((match = tjArrayRe.exec(raw)) !== null) {
        var inner = match[1];
        var strRe = /\(([^)]{1,500})\)/g;
        var m2;
        while ((m2 = strRe.exec(inner)) !== null) {
          text += m2[1];
        }
        text += " ";
      }

      // Unescape PDF string escape sequences
      text = text
        .replace(/\\n/g, "\n")
        .replace(/\\r/g, "")
        .replace(/\\t/g, " ")
        .replace(/\\\(/g, "(")
        .replace(/\\\)/g, ")")
        .replace(/\\\\/g, "\\")
        .replace(/\\(\d{3})/g, function(_, oct) {
          return String.fromCharCode(parseInt(oct, 8));
        });

      return text;
    } catch (e) {
      return "";
    }
  }

  // ── Bio-page heuristic (decides whether an SPA navigation is re-scanned) ─

  function isBioPage() {
    // Skip our own tools — they contain bio keywords but aren't research pages
    var host = document.location.hostname;
    var path = document.location.pathname;
    if (host === "biolang.dev" || host === "localhost" || host === "127.0.0.1") return false;
    if (/viewer|studio|playground|biogist/i.test(path)) return false;

    var meta = "";
    var descTag = document.querySelector("meta[name='description']");
    if (descTag) meta = descTag.content || "";
    var kwTag = document.querySelector("meta[name='keywords']");
    if (kwTag) meta += " " + (kwTag.content || "");
    var text = (document.title + " " + meta + " " + host).toLowerCase();

    return /gene|genom|protein|sequenc|variant|mutation|snp|rna\b|dna\b|bioinformatics|pubmed|ncbi|biorxiv|medrxiv|nature\.com\/ng|nature\.com\/nbt|cell\.com|sciencedirect|nih\.gov|ebi\.ac\.uk|ensembl|uniprot|clinvar|omim|genbank|pdb\.org|rcsb/i.test(text);
  }

  // No scan starts on load. The script is only injected when the user asks
  // for a scan, and the background follows the injection with a "scan"
  // message; scanning here as well would record every page in the history
  // twice. (The BioPeek hand-off that used to live here is now a message
  // from the sidebar to BioPeek, see biopeek-link.js.)

})();
