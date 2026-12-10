# BioGist changelog

## 1.2.0

### Detection
- **Author initials:** initials in author lists are no longer reported as genes. "Kayodé APP, Galanakis CM" was read as the APP gene, while "Human APP, BACE1 and PSEN1" is still found.
- **PDB IDs:** an ID counts only with PDB context nearby, so 3UTR, 5UTR, 2WAY and 1DAY no longer match. A bare "4HHB" with no context isn't detected.
- **Shared gene list:** the page scan uses the same HGNC list and exclusions as the sidebar.

### Extension
- **Scan results survive** the browser restarting the extension's background worker. Batch scans wait for each page to load and resume if stalled.
- **Firefox matches Chrome:** it scans on request only, with "Allow BioGist on <site>" when access is needed.
- **Shortcuts:** Alt+Shift+G toggles the sidebar and Alt+Shift+S scans, in both browsers. Ctrl+Shift+S was Firefox's screenshot shortcut.
- **BioPeek:** data-file links open in BioPeek when it's installed, and in the biolang.dev viewer otherwise.
- **Notes show again:** a saved note disappeared from an entity's details as soon as its lookups finished, so notes seemed lost. Notes, pins, history and settings from 1.1.0 all carry over.
- **Safe links:** only http(s) links become clickable.
- **Contrast:** text meets WCAG AA in both themes.

### Web app
- **New address: gist.biolang.dev.** The web app is published from this repository instead of a copy on biolang.dev, which redirects there. It no longer loads the biolang.dev header, and scanning pasted text works offline once the page has been opened. The extensions' homepage link points there.
- **Layout:** source text, entities and details sit side by side, so the details of the chosen entity are always in view. On a phone, choosing an entity scrolls to its details.
- **Scanning:** *Scan text* and *Scan page* are separate, and the examples scan as soon as they're clicked.
- **Context:** each entity shows the text it was found in.
- **Messages:** you see "Nothing found" when the text has no entities. When a page can't be read, you're told so and offered pasting the text instead.
- **Keyboard:** entities can be chosen from the keyboard.

## 1.1.0

Published 2026-03-21.
