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

BioGist is MIT licensed.


## History

This repository starts at the extraction. BioGist was developed inside the
BioLang monorepo under `website/extension/biogist`, and that history is
preserved there: it is reachable in
[oriclabs/biolang](https://github.com/oriclabs/biolang) up to commit
`00a624e`, the commit that removed the sources once this repository existed.
