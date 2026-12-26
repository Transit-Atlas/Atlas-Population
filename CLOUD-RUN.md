# Running the studies (CIV-5836)

Both workflows start from the Actions tab (the CIV-5482 study also from a pushed `study/civ-5482-pop*` tag). They read
Atlas's current published data and run on GitHub's free runners because this repo is public. Nothing is committed here.

## Public-repo rules
- An artifact, a run's log and its summary page are all public here, so none of them may hold a result.
- **Don't run the CIV-5482 study yet.** It still passes each agency's fall-2019 timetable, as the pipeline reads it,
  between its jobs as a public 1-day artifact. Those files hold 2019 frequencies, which count as draft results. They need
  a private way first (CIV-5836).
- Figures reach only the private R2 archive bucket (`research/<study>/<run id>/`), by `upload_to_r2` (on by default for
  the CIV-5482 study, off for the grid). Each area copies its own result there, and the summary job reads them back.
- With `upload_to_r2` off, a run keeps nothing: each area only says whether its result passes (`src/check-grid.mjs`).

## Inputs
- `atlas_ref`: the Atlas branch, tag or commit whose rules and pipeline the run reads. Default `main`; pin a commit to
  repeat a run exactly.
- Coverage grid: `mode` (smoke or full) and `areas`. Study: `mode` (full, smoke, areas); a tag's name sets it the same way
  (`smoke` or `areas` in the tag name).

## Secrets
`R2_ACCOUNT_ID`, `R2_BUCKET_NAME`, `R2_ARCHIVE_BUCKET_NAME`, `R2_RO_ACCESS_KEY_ID`, `R2_RO_SECRET_ACCESS_KEY` (read-only keys);
`R2_RESEARCH_ACCESS_KEY_ID`, `R2_RESEARCH_SECRET_ACCESS_KEY` (archive write, only for the copy); for the study also
`R2_PUBLIC_URL` (raw bucket host) and `MDB_REFRESH_TOKEN` (Mobility Database, read-only lists).

## Cost
The CIV-5482 full run (49196852338) used about 745 job-minutes over 111 jobs.
