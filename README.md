# Atlas Population

Atlas's population research: how many people live within walking distance of frequent transit, in Canada and the US,
read from Atlas's published data (read-only). The research workflows live here, not in Atlas (CIV-5836); each run checks
out [Transit-Atlas/Atlas](https://github.com/Transit-Atlas/Atlas) at the `atlas_ref` input (default `main`) for its
rules and pipeline, and puts this repo's code at the old Atlas path, `scripts/research/coverage-grid`, so it runs as it
did there. History: Atlas (CIV-3184), then Atlas-Editorial and this repo (CIV-4794), then the studies' own work here.

- `.github/workflows/coverage-grid.yml`: the US and Canada coverage grid, by hand. Method and sources: [GRID.md](GRID.md).
- `.github/workflows/study-civ5482-pop2019.yml`: the CIV-5482 study, fall-2019 service against today's, on a
  `study/civ-5482-pop*` tag or by hand.
- `src/`, `test/`, `catalog/`: the code and its inputs. The tests read Atlas's rule files and agency index, so they run
  with this repo's folders at `scripts/research/coverage-grid` inside an Atlas checkout (after `npm ci` and
  `npm run build:agency-index` there), as the workflows do. How to run and what each needs: [CLOUD-RUN.md](CLOUD-RUN.md).

The CIV-1182 study this repo used to hold (per-province and US-bundle runs) was retired in CIV-5836: it no longer worked
against Atlas's current code. It stays in this repo's git history.

The write-ups and summaries stay in Atlas-Editorial: `research/`.
