# Coverage study

Atlas's population coverage study (CIV-1182): how many people live within a 10-minute walk of frequent service, in
Canada and the US, read from Atlas's published data (read-only). Moved here from Atlas-Editorial on 2026-12-09
(CIV-4794), with its history; before that it lived in Atlas (CIV-3184).

- `src/`, `test/`, `catalog/`: the study code and its inputs. `npm test` runs the tests.
- `.github/workflows/coverage-study.yml`: the cloud run (one job per province and US bundle). Plan and costs: [CLOUD-RUN.md](CLOUD-RUN.md).
- `.github/workflows/coverage-grid.yml`: the grid pass. Method and sources: [GRID.md](GRID.md).

Both workflows check out Transit-Atlas/Atlas as the working root and put this repo at its old Atlas path,
`docs/research/canada-transit-coverage-2026-09`, so the code runs as it did there.

The write-ups and summaries stay in Atlas-Editorial: `research/canada-transit-coverage-2026-09/`.
