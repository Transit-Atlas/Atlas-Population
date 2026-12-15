import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { applyPipelineOverrides, fallReadDay, osmSources } from '../src/pop-2019-lib.mjs';
import { planPop2019 } from '../src/pop-2019-plan.mjs';
import { mergeBands } from '../src/pop-2019-summary.mjs';
import { POP_2019_RULE, WALKING_SPEED_MPS, loadPop2019Terms } from '../src/pop-2019-terms.mjs';

const catalog = JSON.parse(await readFile(new URL('../catalog/pop-2019-feeds.json', import.meta.url), 'utf8'));
const index = JSON.parse(await readFile(new URL('../../../../public/data/index.json', import.meta.url), 'utf8'));

test('the terms: a 10-minute walk at the Pop Study speed is 840 m; every 15 across the 07:00-19:00 window', async () => {
  const t = await loadPop2019Terms();
  assert.equal(t.walkMinutes * 60 * WALKING_SPEED_MPS, t.walkMetres);
  assert.equal(Math.round(t.walkMetres), 840);
  assert.deepEqual([t.window.key, t.window.startMin / 60, t.window.endMin / 60], ['frequentServiceWindow', 7, 19]);
  assert.equal(t.rule, POP_2019_RULE);
  assert.equal(t.rule, 'window-frequent');
});

test('the catalog: 62 two-snapshot feeds plus every History agency, smoke agencies readable', async () => {
  const history = JSON.parse(await readFile(new URL('../../../../shared/data/history-agencies.json', import.meta.url), 'utf8')).slugs;
  assert.equal(catalog.twoSnapshot.length, 62);
  assert.deepEqual(Object.keys(catalog.feeds).sort(), [...new Set([...catalog.twoSnapshot, ...history])].sort());
  for (const s of catalog.smoke) assert.ok(['url', 'auto'].includes(catalog.feeds[s].source), s);
  for (const [s, f] of Object.entries(catalog.feeds)) assert.ok(f.source === 'auto' || (f.source === 'url' && f.url), s);
});

test('the plan: smoke runs its agencies by state or province; full runs every feed; California in 4 latitude bands', () => {
  const smoke = planPop2019(catalog, index, 'smoke');
  assert.deepEqual(smoke.areas.map(a => `${a.area}${a.part ? `#${a.part}` : ''}`), ['California#1/4', 'California#2/4', 'California#3/4', 'California#4/4', 'Nova Scotia', 'Ontario']);
  const full = planPop2019(catalog, index, 'full');
  assert.equal(full.agencies.length, Object.keys(catalog.feeds).length);
  assert.deepEqual(full.areas.filter(a => a.part).map(a => a.part), ['1/4', '2/4', '3/4', '4/4']);
});

test('the plan: areas runs only the rerun areas, with the same agencies and bands as full for them', () => {
  const part = planPop2019(catalog, index, 'areas'), full = planPop2019(catalog, index, 'full');
  assert.deepEqual(part.areas.map(a => a.area), catalog.rerunAreas);
  assert.ok(part.agencies.includes('ctran') && part.agencies.includes('nice'));
  assert.ok(part.areas.find(a => a.area === 'Oregon').agencies.split(',').includes('ctran'));
  for (const a of part.areas) assert.deepEqual(a, full.areas.find(f => f.area === a.area));
});

test('the read day: refDate when covered, else the first weekday of the first full Mon-Fri week in fall 2019', () => {
  const span = catalog.fallSpan, ref = catalog.refDate;
  assert.deepEqual(span, { start: '20190901', end: '20191130' });
  assert.equal(fallReadDay({ start: '20190801', end: '20191231' }, ref, span), ref);
  // IndyGo-like: a calendar from Sun 27 Oct reads Mon 28 Oct; one from Wed 30 Oct waits for the full week of 4 Nov.
  assert.equal(fallReadDay({ start: '20191027', end: '20200301' }, ref, span), '20191028');
  assert.equal(fallReadDay({ start: '20191030', end: '20200301' }, ref, span), '20191104');
  // Ending Wed 4 Sep: no full week (Labour Day week starts Mon 2 Sep, ends Fri 6 Sep).
  assert.equal(fallReadDay({ start: '20190630', end: '20190904' }, ref, span), null);
  assert.equal(fallReadDay({ start: '20190630', end: '20190831' }, ref, span), null);
  assert.equal(fallReadDay(null, ref, span), null);
});

test('study-only settings: supplemental feeds and named settings dropped, entries added, on a copy only', () => {
  const agency = { slug: 'x', supplementalFeedUrls: ['u'], routeSplits: [{ routeShortName: '2600' }], sameNameRoutes: [{ shortName: '1' }] };
  const changed = applyPipelineOverrides(agency, { drop: ['routeSplits'], add: { sameNameRoutes: [{ shortName: '21' }] } });
  assert.deepEqual(changed.dropped, ['routeSplits']);
  assert.deepEqual(changed.supplemental, [{ url: 'u', how: 'leftOut' }]);
  assert.deepEqual(agency, { slug: 'x', sameNameRoutes: [{ shortName: '1' }, { shortName: '21' }] });
  assert.deepEqual(applyPipelineOverrides({ slug: 'y' }).dropped, []);
  // The two settings full run 1 failed on; config/agencies keeps today's settings.
  assert.deepEqual(catalog.feeds['miami-dade-transit'].pipelineOverrides.drop, ['routeSplits']);
  assert.deepEqual(catalog.feeds.metrostlouis.pipelineOverrides.drop, ['sameNameRoutes']);
  assert.equal(catalog.feeds.metrostlouis.pipelineOverrides.add.sameNameRoutes.filter(e => e.shortName === '21').length, 2);
  for (const [s, f] of Object.entries(catalog.feeds)) if (f.mdbFeedIds) assert.ok(f.mdbFeedIds.every(id => /^(mdb|tfs|tld|ntd)-\d+$/.test(id)), s);
});

test('supplemental feeds: a fall-2019 copy swapped in everywhere today\'s URL is named, or dropped when the 2019 main zip has it', () => {
  const agency = { slug: 'x', supplementalFeedUrls: ['rail', 'lrt'], nextServiceDatesFeedUrls: ['rail'], supplementalIdPrefixes: { rail: 'R-' } };
  const changed = applyPipelineOverrides(agency, {}, { rail: { url: 'rail2019', dataset: 'mdb-1-20191016' }, lrt: { inMainFeed: true } });
  assert.deepEqual(agency, { slug: 'x', supplementalFeedUrls: ['rail2019'], nextServiceDatesFeedUrls: ['rail2019'], supplementalIdPrefixes: { 'rail2019': 'R-' } });
  assert.deepEqual(changed.supplemental.map(s => s.how), ['merged', 'inMainFeed']);
  // Like for like: every catalog agency with supplemental feeds today has each one resolved for 2019 (a copy or the
  // main zip), so none is merged into one year only.
  for (const [slug, f] of Object.entries(catalog.feeds)) {
    const urls = index.agencies.find(a => a.slug === slug)?.supplementalFeedUrls ?? [];
    for (const u of urls) assert.ok(f.supplemental2019?.[u]?.url || f.supplemental2019?.[u]?.inMainFeed, `${slug}: ${u} has no 2019 copy or inMainFeed`);
  }
});

test('OSM sources: Geofabrik first, then openstreetmap.fr (Canada: province; US: state, then Census region)', () => {
  assert.deepEqual(osmSources('Nova Scotia'), ['https://download.geofabrik.de/north-america/canada/nova-scotia/nova-scotia-latest.osm.pbf', 'https://download.openstreetmap.fr/extracts/north-america/canada/nova_scotia-latest.osm.pbf']);
  assert.deepEqual(osmSources('Connecticut').slice(1), ['https://download.openstreetmap.fr/extracts/north-america/us-northeast/connecticut-latest.osm.pbf', 'https://download.openstreetmap.fr/extracts/north-america/us-northeast-latest.osm.pbf']);
  // Every area the full run plans has its sources.
  for (const a of planPop2019(catalog, index, 'full').areas) assert.ok(osmSources(a.area).length >= 2, a.area);
});

test('the summary adds an area\'s bands together, and names an area with a band missing', () => {
  const band = (part, p19, pNow) => ({ area: 'California', part, population: { areaPeople: 10 }, leftOut: [], area_total: { 2019: { people: p19, blocks: 1 }, now: { people: pNow, blocks: 1 } }, agencies: [{ slug: 'a', 2019: { routesAt15: 3, people: p19, blocks: 1 }, now: { routesAt15: 4, people: pNow, blocks: 1 } }] });
  const { merged, incomplete } = mergeBands([band('2/2', 5, 7), band('1/2', 1, 2), { area: 'Ontario', part: null, skipped: 'skipped: no agency', leftOut: [{ slug: 'oakville', why: 'x' }], agencies: [], area_total: null }]);
  assert.deepEqual(incomplete, []);
  const ca = merged.find(r => r.area === 'California');
  assert.deepEqual([ca.agencies[0][2019].people, ca.agencies[0].now.people, ca.agencies[0][2019].routesAt15, ca.area_total.now.people, ca.population.areaPeople], [6, 9, 3, 9, 20]);
  assert.equal(merged.find(r => r.area === 'Ontario').skipped, 'skipped: no agency');
  assert.deepEqual(mergeBands([band('1/2', 1, 2)]).incomplete.map(i => i.area), ['California']);
});
