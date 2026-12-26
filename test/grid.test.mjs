import assert from 'node:assert/strict';
import { test } from 'node:test';
import { distance } from '../src/coverage.mjs';
import { boundedDistances, countedAndNot, gridCsv, gridForArea, pointGrid, slotOf, stopBestTiers } from '../src/grid.mjs';
import { gridProblems } from '../src/check-grid.mjs';
import { csvFields, csvRows, dbRepresentativePoints, geosuiteColumns, readDbf as readDbfForTest, statcanLambertToLonLat } from '../src/population.mjs';

const r = { tiers: [10, 15, 30], periods: ['amPeak', 'midday'], days: ['Weekday', 'Sunday'] };

// A stand-in for the map's code: a row passes at N in a period when its routeFilterHeadwayByPeriod there is <= N.
const code = {
  normalizeRouteFilterFeatures() {},
  routeGroupKey: (short, id) => short ?? id,
  featurePassesHeadwayFilter: (p, period, max) => (p.routeFilterHeadwayByPeriod?.[period] ?? Infinity) <= max,
  routePassesHeadwayFilter(rows, period, day, max) { return rows.some(p => (day == null || p.day === day) && code.featurePassesHeadwayFilter(p, period, max)); },
  decodeStopRuns: mask => mask,
};
const row = (props) => ({ properties: { day: 'Weekday', routeShortName: '1', stopOrder: ['a', 'b', 'c'], ...props } });

test('a stop takes the tightest tier any one route there passes, per day and period', () => {
  const best = stopBestTiers([
    row({ routeFilterHeadwayByPeriod: { amPeak: 12, midday: 25 } }),
    row({ routeShortName: '2', stopOrder: ['c', 'd'], routeFilterHeadwayByPeriod: { amPeak: 8 } }),
  ], code, r);
  assert.equal(best.get('a')[slotOf(r, 'Weekday', 'amPeak')], 1); // 12 -> every 15
  assert.equal(best.get('a')[slotOf(r, 'Weekday', 'midday')], 2); // 25 -> every 30
  assert.equal(best.get('c')[slotOf(r, 'Weekday', 'amPeak')], 0); // route 2's every 8 -> every 10; not 12 + 8 added up
  assert.equal(best.get('d')[slotOf(r, 'Weekday', 'midday')], -1);
  assert.equal(best.get('a')[slotOf(r, 'Sunday', 'amPeak')], -1); // no Sunday rows
});

test('a route that passes only on its trunk counts only its trunk stops at that tier', () => {
  const best = stopBestTiers([row({ routeFilterHeadwayByPeriod: { amPeak: 20 }, routeTrunkHeadwayByPeriod: { amPeak: 9 }, trunkStopMask: [0, 1, 1] })], code, r);
  const s = slotOf(r, 'Weekday', 'amPeak');
  assert.equal(best.get('a')[s], 2); // its own value, 20 -> every 30
  assert.equal(best.get('b')[s], 0); // trunk, 9 -> every 10
});

test('walking distances stop at the limit and only touch what they reach', () => {
  const g = { nodes: [{ edges: [[1, 150]] }, { edges: [[0, 150], [2, 300]] }, { edges: [[1, 300]] }] };
  const dist = new Float64Array(3).fill(Infinity);
  const touched = boundedDistances(g, [[0, 20]], 400, dist);
  assert.deepEqual([...dist], [20, 170, Infinity]);
  assert.deepEqual(touched.sort(), [0, 1]);
});

test('the grid counts people at each distance, tier or better, and keeps the whole area as the base', () => {
  // Three nodes on a line, 100 m apart, at the equator; one stop at node 0 with every 10 on weekday mornings.
  const deg = 100 / 111_195;
  const g = { nodes: [0, 1, 2].map(i => ({ point: [i * deg, 0], edges: [] })) };
  g.nodes[0].edges.push([1, 100]); g.nodes[1].edges.push([0, 100], [2, 100]); g.nodes[2].edges.push([1, 100]);
  const nearest = (gr, p) => { let b = null; gr.nodes.forEach((n, id) => { const m = Math.abs(n.point[0] - p[0]) * 111_195; if (!b || m < b.metres) b = { id, metres: m }; }); return b; };
  const best = new Int8Array(4).fill(-1); best[slotOf(r, 'Weekday', 'amPeak')] = 0;
  const points = [{ population: 10, point: [0, 0], area: 'X' }, { population: 5, point: [2 * deg, 0], area: 'X' }, { population: 100, point: [1, 0], area: 'X' }];
  const { areas } = gridForArea({ points, stops: [{ lon: 0, lat: 0, best }], g, nearest, r, distances: [150, 250] });
  assert.equal(areas.X.population, 115);
  const at = (tier, period = 'amPeak') => areas.X.rows.find(x => x.day === 'Weekday' && x.period === period && x.tier === tier).within;
  assert.deepEqual(at(10), { 150: 10, 250: 15 });
  assert.deepEqual(at(30), { 150: 10, 250: 15 }); // every 10 counts at every 30 too
  assert.deepEqual(at(10, 'midday'), { 150: 0, 250: 0 });
  assert.match(gridCsv(areas, [150, 250]).split('\n')[1], /^"X",115,Weekday,amPeak,10,10,8\.70,15,13\.04$/);
});

test('agencies not shown publicly are listed by name, with why, and the rest counted', () => {
  const { counted, notCounted } = countedAndNot([
    { slug: 'a', name: 'A', region: 'Ontario' },
    { slug: 'b', name: 'B', region: 'Texas', shows: 'mac', hiddenReason: 'no route lines' },
    { slug: 'c', name: 'C', region: 'Île-de-France', shows: 'mac' },
    { slug: 'd', name: 'D', region: 'Ohio', shows: 'mac' },
  ]);
  assert.deepEqual(counted.map(a => a.slug), ['a']);
  assert.deepEqual(notCounted.map(a => [a.slug, a.reason]), [['d', 'hidden on the public map'], ['b', 'no route lines']]);
});

test('reads a dBASE table', () => {
  // Header: 32 bytes + 2 fields × 32 + terminator; one record.
  const fields = [['POP20', 4], ['GEOID20', 3]];
  const headerLen = 32 + fields.length * 32 + 1, recordLen = 1 + 7;
  const buf = Buffer.alloc(headerLen + recordLen);
  buf.writeUInt32LE(1, 4); buf.writeUInt16LE(headerLen, 8); buf.writeUInt16LE(recordLen, 10);
  fields.forEach(([name, len], i) => { buf.write(name, 32 + i * 32, 'latin1'); buf[32 + i * 32 + 16] = len; });
  buf[32 + fields.length * 32] = 0x0d;
  buf.write(' ' + '  12' + 'abc', headerLen, 'latin1');
  assert.deepEqual(readDbfForTest(buf), [{ POP20: '12', GEOID20: 'abc' }]);
});

test('reads whole-text CSV records: quoted commas, doubled quotes and a quoted newline stay in their field (CIV-5850)', () => {
  assert.deepEqual(csvRows('"1001","St. John\'s, NL",12\n"1002","say ""hi""\nnow",5\n'), [
    ['1001', "St. John's, NL", '12'],
    ['1002', 'say "hi"\nnow', '5'],
  ]);
});

test('reads GeoSuite columns whatever their spelling, and quoted CSV fields', () => {
  assert.deepEqual(csvFields('"1001","St. John\'s, NL",12'), ['1001', "St. John's, NL", '12']);
  assert.deepEqual(geosuiteColumns(['DBuid', 'DBpop2021', 'DBrplat', 'DBrplong', 'PRuid'], 'DB'), { id: 0, pop: 1, lat: 2, lon: 3, pr: 4 });
  assert.deepEqual(geosuiteColumns(['DAuid', 'DApop_2021', 'DArplat', 'DArplong'], 'DA'), { id: 0, pop: 1, lat: 2, lon: 3, pr: -1 });
});

test('StatCan Lambert points convert to longitude and latitude as GDAL does', () => {
  // gdaltransform -s_srs EPSG:3347 -t_srs EPSG:4326: Charlottetown area and west Toronto.
  for (const [[x, y], [lon, lat]] of [[[8406606.2857, 1621394.5714], [-62.6533188710236, 46.1082065552573]], [[7215000, 924000], [-79.5107672260108, 43.6294299058775]]]) {
    const [a, b] = statcanLambertToLonLat(x, y);
    assert.ok(Math.abs(a - lon) < 1e-5 && Math.abs(b - lat) < 1e-5, `${a},${b} vs ${lon},${lat}`);
  }
});

test('block points page through StatCan\'s layer until the last page', async () => {
  const pages = [
    { features: [{ attributes: { DBUID: '1', DBRPLAMX: 7215000, DBRPLAMY: 924000 } }, { attributes: { DBUID: '2', DBRPLAMX: 7215000, DBRPLAMY: 924000 } }], exceededTransferLimit: true },
    { features: [{ attributes: { DBUID: '3', DBRPLAMX: 7215000, DBRPLAMY: 924000 } }] },
  ];
  const seen = [];
  const fetchImpl = async url => { seen.push(url.searchParams.get('resultOffset')); return { ok: true, json: async () => pages[seen.length - 1] }; };
  const points = await dbRepresentativePoints('35', { fetchImpl, page: 2 });
  assert.deepEqual([...points.keys()], ['1', '2', '3']);
  assert.deepEqual(seen, ['0', '2']);
});

test('latitude bands split an area\'s people with each point in exactly one band (CIV-3293)', async () => {
  const { latitudeBand } = await import('../src/grid.mjs');
  const points = [3, 1, 2, 2, 5, 4, 0, 6].map((lat, k) => ({ point: [0, lat], population: k + 1, area: 'X' }));
  const bands = [1, 2, 3].map(i => latitudeBand(points, i, 3));
  assert.equal(bands.flat().length, points.length);
  assert.equal(bands.flat().reduce((s, p) => s + p.population, 0), points.reduce((s, p) => s + p.population, 0));
  assert.deepEqual(latitudeBand(points, 1, 1), points);
  assert.throws(() => latitudeBand(points, 4, 3));
});

test('merge-grid refuses an area run in bands unless each band is there exactly once (CIV-3293)', async () => {
  const { bandProblems } = await import('../src/grid.mjs');
  const band = (i, n = 4) => ({ area: 'California', part: `${i}/${n}` });
  assert.deepEqual(bandProblems([band(1), band(2), band(3), band(4), { area: 'Oregon', part: null }]), []);
  assert.deepEqual(bandProblems([band(1), band(2), band(4)]), ['California part 3/4 is missing']);
  assert.deepEqual(bandProblems([band(1), band(2), band(2), band(3), band(4)]), ['California part 2/4 appears 2 times']);
  assert.deepEqual(bandProblems([band(1, 2), band(2, 2), { area: 'California', part: null }]), ['California has both a whole run and parts']);

  // The command itself: exits non-zero, names the missing band and writes nothing.
  const { execFile } = await import('node:child_process');
  const { mkdtemp, writeFile, stat } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = await mkdtemp(join(tmpdir(), 'merge-grid-'));
  const grid = part => ({ provenance: { area: 'California', part, country: 'United States', population: {}, atlas: { agencies: [] }, generatedAt: '' }, areas: { California: { population: 10, rows: [{ day: 'Weekday', period: 'midday', tier: 15, within: { 200: 1, 400: 2, 600: 3 } }] } } });
  const files = [];
  for (const part of ['1/3', '3/3']) { const f = join(dir, `${part.replace('/', '-')}.json`); await writeFile(f, JSON.stringify(grid(part))); files.push(f); }
  const out = join(dir, 'merged');
  const result = await new Promise(done => execFile(process.execPath, [new URL('../src/merge-grid.mjs', import.meta.url).pathname, '--out', out, ...files], (error, stdout, stderr) => done({ code: error?.code ?? 0, stderr })));
  assert.equal(result.code, 1);
  assert.match(result.stderr, /California part 2\/3 is missing/);
  await assert.rejects(stat(out));
});

// Moved from Atlas's scriptsCopies-5349 test (CIV-5836).
test('distance is in metres, and pointGrid finds the points within a straight-line distance', () => {
  assert.equal(distance([-79.4, 43.7], [-79.3, 43.8]), 13717.187209731559);
  assert.equal(distance([-79.38, 43.65], [-79.381, 43.651]), 137.2500608654037);
  assert.equal(distance([0, 0], [0, 0]), 0);
  assert.equal(distance([-122.4, 37.8], [-73.9, 40.7]), 4135564.7405409846);
  const grid = pointGrid([[-79.38, 43.65], [-79.381, 43.651], [-79.3, 43.8]]);
  assert.deepEqual(grid.near([-79.38, 43.65], 200).sort(), [0, 1]);
  assert.deepEqual(grid.near([-79.38, 43.65], 100), [0]);
});

// CIV-5836: a run that keeps no results still has to say whether they were right.
test('check-grid passes a whole result and names each fault without a figure', () => {
  const good = () => ({
    provenance: { definition: { distancesMetres: [200, 400], tiers: [15], periods: ['midday'], days: ['Weekday', 'Sunday'] }, population: { total: 987 }, atlas: { agencies: [{ slug: 'a' }] } },
    areas: { Here: { population: 987, rows: [{ within: { 200: 123, 400: 456 } }, { within: { 200: 0, 400: 321 } }] } },
  });
  assert.deepEqual(gridProblems(good()), []);
  const broken = [
    [g => { g.provenance.population.total = 0; }, /no people/],
    [g => { g.provenance.atlas.agencies = []; }, /no agencies/],
    [g => { g.areas = {}; }, /no area/],
    [g => { g.areas.Here.rows.pop(); }, /rows are missing/],
    [g => { delete g.areas.Here.rows[0].within[400]; }, /count is missing/],
    [g => { g.areas.Here.rows[0].within[400] = 988; }, /above the area's people/],
    [g => { g.areas.Here.rows[0].within[400] = 100; }, /longer walk/],
    [g => { for (const r of g.areas.Here.rows) r.within = { 200: 0, 400: 0 }; }, /nobody/],
  ];
  for (const [breakIt, says] of broken) {
    const g = good(); breakIt(g);
    const wrong = gridProblems(g).join('; ');
    assert.match(wrong, says);
    assert.doesNotMatch(wrong, /\d/);
  }
});
