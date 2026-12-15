# US + Canada coverage grid (CIV-3110)

How many people live within 200, 400 and 600 m walking distance of a stop with service every N minutes or better, for every Atlas tier, time period and day type, by state/province and country. It runs as `.github/workflows/coverage-grid.yml` (started by hand, read-only against Atlas).

CIV-3293: the runs live in the public Atlas repo, where Actions are free; the study's write-up, findings and older metro study stay in the private Atlas-Editorial repo (`research/canada-transit-coverage-2026-09/`). Results are never committed here: artifacts keep for 1 day, and after each run they are copied to Atlas-Editorial and deleted. California runs in latitude bands (`--part i/n`), which merge-grid adds back together; Canadian OSM extracts fall back to openstreetmap.fr when Geofabrik refuses.

## Ryan's picks (CIV-3110 comments)
- **A, distance:** walking distance on streets, not straight line (option 2).
- **B, days:** Atlas's Weekday, Saturday and Sunday (option 1).
- **C, restrictive feeds:** counted and named, like the map (option 2).
- **D, combined:** each tier counts that tier or better; routes at a stop are never added up (option 1).
- **E, area:** all of both countries, publicly shown agencies only. Totals read "at least", and the hidden and missing agencies are listed by name as not counted (option 1). The hidden-agency check (CIV-3238) runs first, so the checked agencies are public by then.
- **Walking through buildings:** a known limit, with no extra work now.

## Method
1. **Tiers, periods, days** come from Atlas's own rules (`shared/rules/frequency.ts` PUBLIC_TIER_MAXES, `periods.ts` TIME_PERIODS, `days.ts` DAY_TYPES), loaded with tsx. None are typed into the study. The distances (200/400/600 m) are Ryan's study parameters.
2. **A stop's tier** (`stopBestTiers`, `src/grid.mjs`): for each day type and period, the tightest tier at which some route serving the stop passes the map's own frequency filter (`shared/routeHeadwayFilter.ts`). That is the "every N min or less" setting the map uses. One route at a time.
   - A route that passes only on its trunk (the frequent shared middle) counts only its trunk stops at that tier. This is the `map-filter-trunk` rule, CIV-1579.
3. **People:**
   - United States: every 2020 Census block with people, at its inside point.
   - Canada: every 2021 dissemination block with people (GeoSuite DB.csv population), at the block's representative point from StatCan's 2021 block layer (digital boundary file, ArcGIS REST `geo.statcan.gc.ca/.../Digital_boundary_files/MapServer/13`: DBRPLAMX/DBRPLAMY, converted from StatCan Lambert). GeoSuite's DB.csv has no point of its own (smoke run 46196913525), and the boundary file's download refused the runner (run 46199246430). If the layer can't be read, it falls back to dissemination areas, one point each. Block points were the manager's call (2026-11-28), so Canada's 200 m ring is as fine as the US's.
   - Each state's or province's total is all of its people, covered or not.
4. **Walking:**
   - **Network:** OSM ways tagged `highway`, minus motorways and their ramps, ways under construction and `foot=no`, clipped to the stops' reach.
   - **Distance:** from each stop to the network node nearest the person's point, plus the straight bit to that node.
   - **Search:** one bounded search, to 600 m, per day × period × tier, from the stops at that tier or better.
   - **Shortcut:** people more than 600 m from every stop in a straight line are skipped. Walking is never shorter than a straight line.
5. **Border stops:** a state also counts stops of agencies whose area reaches it. For example, Maryland and Virginia agencies serve DC residents.
6. **Not counted:** every US/Canada agency in Atlas's config that the public map doesn't show (`src/not-counted.mjs`), with its recorded reason. Agencies not in Atlas at all are listed from `catalog/not-in-atlas.json` (CIV-2237's leftovers, checked 2026-11-28: 11). Most of CIV-2237's ~100 are now in Atlas hidden, so they appear on the hidden list instead.

## Sources
- **US people:** US Census 2020 TIGER/Line TABBLOCK20 (POP20, INTPTLAT20/INTPTLON20), one zip per state, `www2.census.gov/geo/tiger/TIGER2020/TABBLOCK20/`. Public domain.
- **Canadian people:** Statistics Canada 2021 Census: GeoSuite data package 92-150-X (block population) and the 2021 dissemination block digital boundary file's representative points (ArcGIS REST). Open Government Licence - Canada; credit Statistics Canada.
- **Walking network:** OpenStreetMap via Geofabrik state/province extracts, November 2026. ODbL; credit OpenStreetMap contributors.
- **Service:** Atlas's published route and stop files (`atlas/<slug>.json`, `<slug>-stops-meta.json`), read-only.

## Files
| File | What it does |
|---|---|
| `src/grid.mjs` | Rules loading, stop tiers, walking search, the per-area grid, CSV |
| `src/population.mjs` | Census block points (TIGER .dbf reader, GeoSuite CSV) |
| `src/run-grid-area.mjs` | One state, province or territory → `grid.json`, `grid.csv` |
| `src/not-counted.mjs` | Counted and not-counted agencies → `agencies.json`, `not-counted.md` |
| `src/merge-grid.mjs` | Areas → state/province and country tables, `summary.md` |
| `test/grid.test.mjs` | Tier, trunk, walking, grid, not-counted and .dbf tests |

## Dry run (2026-11-28, Mac, read-only, today's public data)
- District of Columbia ran in 50 s.
  - People: 4,500 blocks, 689,545 people (matches the 2020 census).
  - Service: 7 agencies (WMATA, VRE, MARC, Ride On, Fairfax, ART, DASH), 6,843 stops with service.
  - Network: 325,636 nodes.
- Not-counted list: 566 agencies counted, 111 not counted (Canada 15, US 96).

## Run size (estimate)
- 64 jobs: 50 states, DC, 13 provinces and territories. At most 10 at a time.
- Downloads: about 17 GB of OSM in all, and about 1.5 GB of TIGER block files.
- Big areas (California, Texas, Ontario): 1–3 hours each. Small ones: minutes.
- Full run: roughly 20–40 runner-hours and 3–5 hours of wall time. $0 on standard runners.
