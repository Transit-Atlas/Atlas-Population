// One state or province of the US + Canada grid (CIV-3110). Read-only against Atlas (published files, read-only R2 keys
// when given). Usage:
//   node src/run-grid-area.mjs --area "District of Columbia" --index ../../../public/data/index.json \
//     --population <TABBLOCK20 zip | GeoSuite 92-150-X zip> --pbf <state or province .osm.pbf> --out output/grid/dc
// Writes grid.json (the full table and its provenance) and grid.csv (one row per area × day × period × tier).
import { execFile } from 'node:child_process';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { promisify } from 'node:util';
import { atlasJson, graph, nearest, publicMapAgencies, DEFAULT_ATLAS_BASE_URL } from './coverage.mjs';
import { DISTANCES_M, countryOf, gridCsv, gridForArea, latitudeBand, loadAtlasRules, loadMapCode, stopBestTiers } from './grid.mjs';
import { PRUID, caBlockPoints, stateFips, usBlockPoints } from './population.mjs';

const run = promisify(execFile);
const arg = name => { const i = process.argv.indexOf(`--${name}`); return i === -1 ? undefined : process.argv[i + 1]; };
const area = arg('area'), indexPath = arg('index'), populationZip = arg('population'), pbf = arg('pbf');
const out = resolve(arg('out') ?? `output/grid/${String(area).toLowerCase().replace(/\W+/g, '-')}`);
const osmium = arg('osmium') ?? 'osmium';
// CIV-3293: --part i/n runs one latitude band of the area's people (merge-grid adds an area's parts together).
const part = arg('part') ? arg('part').split('/').map(Number) : null;
const baseUrl = arg('base-url') ?? DEFAULT_ATLAS_BASE_URL;
if (!area || !indexPath || !populationZip) throw new Error('needs --area, --index and --population (and --pbf where the area has stops)');
// Every state, province and territory runs, so country totals are whole countries (Nunavut has no Atlas agency yet).
const country = countryOf(area) ?? (PRUID[area] ? 'Canada' : stateFips(area) ? 'United States' : null);
if (!country) throw new Error(`${area} is not a US state or Canadian province or territory`);

const [r, code] = [await loadAtlasRules(), await loadMapCode()];
const index = JSON.parse(await readFile(indexPath, 'utf8'));

// People: every block in the area, covered or not, so totals are the whole state or province.
const population = country === 'Canada' ? await caBlockPoints(populationZip, area) : { level: 'block (2020)', points: await usBlockPoints(populationZip, area) };
const pts = part ? latitudeBand(population.points, part[0], part[1]) : population.points;
if (part) console.log(`part ${part[0]} of ${part[1]}: ${pts.length} of ${population.points.length} points`);
const box = pts.reduce((b, p) => [Math.min(b[0], p.point[0]), Math.min(b[1], p.point[1]), Math.max(b[2], p.point[0]), Math.max(b[3], p.point[1])], [Infinity, Infinity, -Infinity, -Infinity]);
const pad = 0.02; // about 2 km: stops just over the line serve people in the area
const padded = [box[0] - pad, box[1] - pad, box[2] + pad, box[3] + pad];
const inBox = ([lon, lat]) => lon >= padded[0] && lon <= padded[2] && lat >= padded[1] && lat <= padded[3];

// Stops: every publicly shown agency in either country whose own area reaches this one (an agency's bbox is
// [south, west, north, east]; its centre when it has none). Agencies just over a border count for the people they serve.
const reaches = a => {
  if (Array.isArray(a.bbox)) { const [s, w, n, e] = a.bbox; return !(e < padded[0] || w > padded[2] || n < padded[1] || s > padded[3]); }
  return Array.isArray(a.center) && inBox([a.center[1], a.center[0]]);
};
const agencies = publicMapAgencies(index.agencies).filter(a => countryOf(a.region) && (a.region === area || reaches(a)));
const stops = [], perAgency = [];
for (const a of agencies) {
  const [routes, meta] = await Promise.all([atlasJson(`atlas/${a.slug}.json`, baseUrl), atlasJson(`atlas/${a.slug}-stops-meta.json`, baseUrl)]);
  const best = stopBestTiers(routes.features, code, r);
  let kept = 0;
  for (const s of meta.stops ?? []) {
    const row = best.get(String(s.id)); const lon = Number(s.lon), lat = Number(s.lat);
    if (!row || !Number.isFinite(lon) || !Number.isFinite(lat) || !inBox([lon, lat])) continue;
    stops.push({ id: `${a.slug}:${s.id}`, lon, lat, best: row }); kept++;
  }
  perAgency.push({ slug: a.slug, name: a.name, region: a.region, lastRefreshedAt: a.lastRefreshedAt ?? null, routes: routes.features.length, stopsWithService: kept });
}

// Walking network: OSM ways people can walk on, clipped to the stops' reach.
await mkdir(out, { recursive: true });
const sbox = stops.reduce((b, s) => [Math.min(b[0], s.lon), Math.min(b[1], s.lat), Math.max(b[2], s.lon), Math.max(b[3], s.lat)], [Infinity, Infinity, -Infinity, -Infinity]);
const clip = [sbox[0] - 0.01, sbox[1] - 0.01, sbox[2] + 0.01, sbox[3] + 0.01].map(n => n.toFixed(5)).join(',');
const ways = resolve(out, 'walk-ways.osm.pbf'), walk = resolve(out, 'walk.osm.pbf'), clipped = resolve(out, 'walk-clipped.osm.pbf'), seq = resolve(out, 'walk.geojsonseq');
const have = async f => stat(f).then(() => true, () => false);
if (stops.length && !pbf) throw new Error(`${area} has ${stops.length} stops with service: needs --pbf`);
if (stops.length) {
  if (!await have(ways)) await run(osmium, ['tags-filter', pbf, 'w/highway', '-o', ways, '--overwrite']);
  // Not walkable: motorways and their ramps, and ways not built yet.
  if (!await have(walk)) await run(osmium, ['tags-filter', '-i', ways, 'w/highway=motorway,motorway_link,construction,proposed', 'w/foot=no', '-o', walk, '--overwrite']);
  await run(osmium, ['extract', '-b', clip, walk, '-o', clipped, '--overwrite']);
  await run(osmium, ['export', clipped, '-f', 'geojsonseq', '-o', seq, '--overwrite']);
}
// Read line by line: a big state's network is over 512 MB of text, more than one string can hold (CIV-3110 full run,
// "RangeError: Invalid string length"). The graph reads only LineString geometry, so that is all that is kept.
// Only ways near a stop are kept: the rest of a big state's network ran the runner out of memory (rerun 46251451632).
// A block within 600 m walking of a stop is within 600 m of it in a straight line, and so is its nearest street point,
// so everything within 1.2 km of a stop is enough; a way is kept when any of its points lies within four 0.01° cells
// (at least 1.4 km even at 70° N, where a cell is 380 m wide) of a stop's cell. Snapping still adds the block's own distance, so far blocks stay uncovered.
const CELL = 0.01, REACH = 4;
const nearStop = new Set();
for (const s of stops) {
  const cx = Math.floor(s.lon / CELL), cy = Math.floor(s.lat / CELL);
  for (let x = cx - REACH; x <= cx + REACH; x++) for (let y = cy - REACH; y <= cy + REACH; y++) nearStop.add(`${x},${y}`);
}
const features = [];
let waysRead = 0;
if (stops.length) {
  for await (const line of createInterface({ input: createReadStream(seq), crlfDelay: Infinity })) {
    const t = line.replace(/^\x1e/, '').trim(); if (!t) continue;
    let f; try { f = JSON.parse(t); } catch { continue; }
    if (f?.geometry?.type !== 'LineString') continue;
    waysRead++;
    if (f.geometry.coordinates.some(([lon, lat]) => nearStop.has(`${Math.floor(lon / CELL)},${Math.floor(lat / CELL)}`))) features.push({ type: 'Feature', geometry: f.geometry });
  }
  console.log(`walk network: kept ${features.length} of ${waysRead} ways (near a stop)`);
}
const g = graph({ type: 'FeatureCollection', features });

const result = gridForArea({ points: pts, stops, g, nearest, r });
const provenance = {
  generatedAt: new Date().toISOString(), area, country, part: part ? part.join('/') : null,
  definition: { distancesMetres: DISTANCES_M, tiers: r.tiers, periods: r.periods, days: r.days, rule: 'map filter, read on the trunk where only the trunk passes (map-filter-trunk)', combine: 'each tier counts that tier or better; routes at a stop are not added up', distance: 'walking on OSM streets and paths from the block\'s inside point to the stop' },
  population: { level: population.level, source: country === 'Canada' ? `Statistics Canada 2021 Census, GeoSuite 92-150-X${population.level === 'dissemination block' ? ' and StatCan\'s 2021 block layer (representative points)' : ''} (Open Government Licence - Canada)` : 'US Census 2020, TIGER/Line TABBLOCK20 (public domain)', points: pts.length, total: pts.reduce((s, p) => s + p.population, 0) },
  atlas: { baseUrl, agencies: perAgency },
  network: { source: pbf ? pbf.split('/').pop() : null, clipBox: clip, nodes: g.nodes.length, edges: g.edges },
  diagnostics: result.diagnostics,
};
await writeFile(resolve(out, 'grid.json'), JSON.stringify({ provenance, areas: result.areas }));
await writeFile(resolve(out, 'grid.csv'), gridCsv(result.areas));
console.log(JSON.stringify({ out, ...provenance.population, agencies: perAgency.length, stops: stops.length, ...result.diagnostics }, null, 2));
