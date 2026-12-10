// Checks shared by the BioGist browser tests. pageProblems and settle are
// the same checks as BioKhoj's tests (tests/e2e/fixtures.js there).
// @ts-check

// ── Checks on what is shown ───────────────────────────────────────────

/**
 * Layout and readability problems on the page as rendered:
 * - the page scrolls sideways, or something sticks out past the right edge;
 * - a control is smaller than 24 x 24 px (WCAG 2.2 target size), except a link
 *   inside a sentence;
 * - a control has no accessible name;
 * - text is under WCAG AA contrast (4.5:1, or 3:1 for large text);
 * - text is smaller than 11 px.
 */
function pageProblems() {
  const problems = [];
  const parse = (c) => {
    const m = c.match(/rgba?\(([^)]+)\)/);
    if (!m) return null;
    const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number);
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 };
  };
  const lum = ({ r, g, b }) => {
    const f = (v) => ((v /= 255) <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  const blend = (t, b) => ({ r: t.r * t.a + b.r * (1 - t.a), g: t.g * t.a + b.g * (1 - t.a), b: t.b * t.a + b.b * (1 - t.a), a: 1 });
  const background = (el) => {
    const stack = [];
    for (let e = el; e; e = e.parentElement) {
      const s = getComputedStyle(e);
      if (s.backgroundImage !== "none" && !s.backgroundImage.startsWith("url(")) return null;
      const c = parse(s.backgroundColor);
      if (c && c.a > 0) { stack.push(c); if (c.a >= 1) break; }
    }
    let bg = { r: 255, g: 255, b: 255, a: 1 };
    for (const c of stack.reverse()) bg = blend(c, bg);
    return bg;
  };
  const name = (el) => (el.getAttribute("aria-label") || el.getAttribute("title") || el.textContent || el.getAttribute("placeholder") || el.id || "").replace(/\s+/g, " ").trim().slice(0, 40);
  const visible = (el) => {
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    return r.width > 0 && r.height > 0 && s.visibility !== "hidden" && Number(s.opacity) > 0.1 && !el.closest('[aria-hidden="true"]');
  };

  const doc = document.documentElement;
  if (doc.scrollWidth > doc.clientWidth + 1) problems.push(`page scrolls sideways (${doc.scrollWidth}px wide in ${doc.clientWidth}px)`);

  for (const el of document.querySelectorAll("body *")) {
    if (!visible(el)) continue;
    const r = el.getBoundingClientRect();
    const s = getComputedStyle(el);
    const scrolls = (e) => { const o = getComputedStyle(e).overflowX; return o === "auto" || o === "scroll" || o === "hidden"; };
    let clipped = false;
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) if (scrolls(p)) { clipped = true; break; }
    if (!clipped && r.right > innerWidth + 1) problems.push(`sticks out past the right edge: ${el.tagName.toLowerCase()} "${name(el)}"`);

    const interactive = el.matches("button, a[href], select, input:not([type=hidden]), textarea, [role=button], [role=tab], summary");
    if (interactive) {
      // A custom switch hides its checkbox and draws the control on its label.
      const target = el.matches("input.sr-only, input[type=checkbox][class*=sr-only]") ? el.closest("label") || el : el;
      const t = target.getBoundingClientRect();
      // WCAG exempts a control that sits inline in a sentence.
      const inSentence = (s.display === "inline" || s.display === "inline-block") && el.parentElement && el.parentElement.matches("p, li, span") &&
        /\S/.test((el.parentElement.textContent || "").replace(el.textContent || "", ""));
      if (!inSentence && (t.width < 24 || t.height < 24)) problems.push(`target ${Math.round(t.width)}x${Math.round(t.height)}px under 24px: "${name(el)}"`);
      const labelled = el.getAttribute("aria-label") || el.getAttribute("aria-labelledby") || el.getAttribute("title") || (el.labels && el.labels.length) || (el.textContent || "").trim() || el.getAttribute("placeholder");
      if (!labelled) problems.push(`control has no name: ${el.outerHTML.slice(0, 90)}`);
    }

    const text = [...el.childNodes].filter((n) => n.nodeType === 3).map((n) => n.textContent).join("").trim();
    if (!text || el.closest("svg")) continue;
    const fg = parse(s.color);
    const bg = background(el);
    if (fg && bg) {
      const [hi, lo] = [lum(blend(fg, bg)), lum(bg)].sort((a, b) => b - a);
      const ratio = (hi + 0.05) / (lo + 0.05);
      const size = parseFloat(s.fontSize);
      const need = size >= 24 || (Number(s.fontWeight) >= 700 && size >= 18.66) ? 3 : 4.5;
      if (ratio < need) problems.push(`contrast ${ratio.toFixed(2)}:1 under ${need}: "${text.slice(0, 30)}" (${s.color})`);
    }
    if (parseFloat(s.fontSize) < 11) problems.push(`text ${s.fontSize} under 11px: "${text.slice(0, 30)}"`);
  }
  return [...new Set(problems)];
}
async function settle(page) {
  await page.addStyleTag({ content: "*, *::before, *::after { transition: none !important; animation: none !important; }" });
}
module.exports = { pageProblems, settle };
