# BioGist

BioGist finds genes, variants, accessions, datasets, and other biological entities in research papers or pasted scientific text. It provides a focused summary, entity details, citations, and exports from either a web app or browser sidebar.

This repository is the source of truth for the BioGist web app and Chrome, Edge, and Firefox extensions. Release ZIPs and copied unpacked builds are generated, not committed.

## Develop

Requirements: Node.js 20 or newer.

```sh
npm install
npm test
npm run build
```

Build outputs are written to `dist/web` and `dist/extension/{chrome,firefox,edge}`.

## Source layout

- `src/web` — standalone text and URL scanner
- `src/extension/common` — shared detection engine and sidebar
- `src/extension/platform` — browser-specific manifests and background scripts
- `tests` — entity detection, export, and repository-shape tests

## Permissions

BioGist reads a page only when asked. The content script is injected on demand (`activeTab` + `scripting`) after a toolbar click, the scan shortcut or the context menu; nothing is injected into pages by the manifest. Batch scan and "Allow BioGist on this site" ask at that moment for the optional host permission of just the sites involved. Scan results per tab are kept in `storage.session`, so they survive the browser stopping the background worker.

Default shortcuts: Alt+Shift+G toggles the sidebar, Alt+Shift+S scans the page (the old Ctrl+Shift+B/G/S are taken by the browsers).

## BioPeek hand-off

"Open in BioPeek" sends a file link to the BioPeek extension with `runtime.sendMessage(<BioPeek id>, { type: "open-url", url })`, trying BioPeek's store ids (see `src/extension/common/biopeek-link.js`). If BioPeek is not installed it opens https://biolang.dev/viewer with the link after `#`. To use an unpacked BioPeek, store its id in `chrome.storage.local` under `biopeek_extension_id`.

BioGist is MIT licensed.


## History

This repository starts at the extraction. BioGist was developed inside the
BioLang monorepo under `website/extension/biogist`, and that history is
preserved there: it is reachable in
[oriclabs/biolang](https://github.com/oriclabs/biolang) up to commit
`00a624e`, the commit that removed the sources once this repository existed.
