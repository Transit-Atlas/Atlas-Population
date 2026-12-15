// The US + Canada coverage grid (CIV-3110): how many people live within 200, 400 and 600 m walking distance of a stop
// with service every N minutes or better, for every Atlas tier, time period and day type, by state/province and country.
//
// Ryan's picks (CIV-3110 comments, 2026-11-27/28): walking distance on streets (A2); Atlas's Weekday/Saturday/Sunday (B1);
// feeds with restrictive terms counted and named (C2); each tier counts that tier or better, routes at a stop never added
// up (D1); the whole of both countries, publicly shown agencies only, totals read "at least", hidden and missing agencies
// listed by name as not counted (E1).
//
// Tiers, periods and day types come from Atlas's own rules (shared/rules/*.ts, loaded with tsx), never typed here. A
// route's reading in a period is the map's own frequency filter (shared/routeHeadwayFilter.ts), read on the route's trunk
// where only the trunk passes (the map-filter-trunk rule, CIV-1579), so a stop's tier is the one the map would show.
import { CANADIAN_REGIONS, US_REGIONS, distance as metres, loadMapCode, publicMapAgencies } from './coverage.mjs';
import { agencyPreviewOnly, agencyShowsPublicly } from '../../../../shared/agencyShows.ts';

const SHARED = new URL('../../../../shared/', import.meta.url);
/** Walking distances, metres (Ryan, CIV-3110: "200m, 400m, 600m"). Study parameters, not Atlas values. */
export const DISTANCES_M = [200, 400, 600];

let rules = null;
/** Atlas's tiers, periods and day types, from the map's own rule files. */
export async function loadAtlasRules() {
  if (!rules) {
    const { tsImport } = await import('tsx/esm/api');
    const [frequency, periods, days] = await Promise.all(['rules/frequency.ts', 'rules/periods.ts', 'rules/days.ts'].map(f => tsImport(new URL(f, SHARED).href, import.meta.url)));
    rules = { tiers: [...frequency.PUBLIC_TIER_MAXES], periods: periods.TIME_PERIODS.map(p => p.key), days: [...days.DAY_TYPES] };
  }
  return rules;
}

/** The slot of a day and period in a stop's tier array. */
export const slotOf = (r, day, period) => r.days.indexOf(day) * r.periods.length + r.periods.indexOf(period);

/**
 * Each stop's best tier per day and period: the index into r.tiers of the tightest tier at which some route serving the
 * stop passes the map's filter there, or -1. One route at a time (D1: routes at a stop are never added up).
 * `code` is loadMapCode()'s map code. Returns Map<stopId, Int8Array(days × periods)>.
 */
export function stopBestTiers(features, code, r) {
  const best = new Map();
  const mark = (stop, slot, tier) => {
    let row = best.get(stop);
    if (!row) { row = new Int8Array(r.days.length * r.periods.length).fill(-1); best.set(stop, row); }
    if (row[slot] === -1 || tier < row[slot]) row[slot] = tier;
  };
  const allStops = row => (Array.isArray(row.properties?.stopOrder) ? row.properties.stopOrder.map(String) : []);
  for (const day of r.days) {
    const dayRows = features.filter(f => f.properties?.day === day).map(f => ({ ...f, properties: { ...f.properties } }));
    code.normalizeRouteFilterFeatures(dayRows);
    // The trunk reading: the same rows with the trunk value as the filter value (a row without one keeps its own).
    const trunkRows = dayRows.map(f => ({ ...f, properties: { ...f.properties, ...(f.properties.routeTrunkHeadwayByPeriod != null ? { routeFilterHeadwayByPeriod: f.properties.routeTrunkHeadwayByPeriod } : {}) } }));
    const routes = new Map();
    dayRows.forEach((row, i) => {
      const key = code.routeGroupKey(row.properties.routeShortName, row.properties.routeId);
      (routes.get(key) ?? routes.set(key, []).get(key)).push(i);
    });
    for (const period of r.periods) {
      const slot = slotOf(r, day, period);
      for (const idx of routes.values()) {
        const whole = idx.map(i => dayRows[i].properties), trunk = idx.map(i => trunkRows[i].properties);
        for (let t = 0; t < r.tiers.length; t++) {
          const tier = r.tiers[t];
          if (code.routePassesHeadwayFilter(whole, period, day, tier)) {
            for (const i of idx) if (code.featurePassesHeadwayFilter(dayRows[i].properties, period, tier)) for (const s of allStops(dayRows[i])) mark(s, slot, t);
            break;
          }
          if (code.routePassesHeadwayFilter(trunk, period, day, tier)) {
            // Passes only on its trunk: only trunk stops count at this tier (a branch's stops never take the trunk's value).
            for (const i of idx) {
              if (!code.featurePassesHeadwayFilter(trunkRows[i].properties, period, tier)) continue;
              const stops = allStops(dayRows[i]); const mask = dayRows[i].properties.trunkStopMask;
              if (mask == null) continue;
              const decoded = code.decodeStopRuns(mask);
              if (decoded.length !== stops.length) continue;
              stops.forEach((s, k) => { if (decoded[k] === 1) mark(s, slot, t); });
            }
            // Its whole-route reading may still pass at a looser tier, so keep looking.
          }
        }
      }
    }
  }
  return best;
}

/** Country of an Atlas region, or null outside the US and Canada. */
export const countryOf = region => (CANADIAN_REGIONS.has(region) ? 'Canada' : US_REGIONS.has(region) ? 'United States' : null);

/**
 * The agencies the study counts (publicly shown, US and Canada) and the ones it lists by name as not counted, each with
 * why (E1). `index` is public/data/index.json's agency list.
 */
export function countedAndNot(agencies) {
  const inScope = agencies.filter(a => countryOf(a.region));
  const shown = new Set(publicMapAgencies(inScope).map(a => a.slug));
  const why = a => a.hiddenReason ?? (agencyPreviewOnly(a) ? 'beta only' : a.staged ? 'staged' : !agencyShowsPublicly(a) ? 'hidden on the public map' : 'not shown');
  return {
    counted: inScope.filter(a => shown.has(a.slug)).map(a => ({ slug: a.slug, name: a.name, region: a.region, country: countryOf(a.region) })),
    notCounted: inScope.filter(a => !shown.has(a.slug)).map(a => ({ slug: a.slug, name: a.name, region: a.region, country: countryOf(a.region), reason: why(a) }))
      .sort((x, y) => x.country.localeCompare(y.country) || x.region.localeCompare(y.region) || x.name.localeCompare(y.name)),
  };
}

/** A coarse grid of points, to find what lies within a straight-line distance (walking is never shorter). */
export function pointGrid(points, cellDeg = 0.01) {
  const cells = new Map();
  points.forEach((p, i) => { const k = `${Math.floor(p[0] / cellDeg)},${Math.floor(p[1] / cellDeg)}`; (cells.get(k) ?? cells.set(k, []).get(k)).push(i); });
  return {
    near(point, limitM) {
      const out = []; const span = Math.ceil(limitM / 1000 / (cellDeg * 111 * Math.cos(point[1] * Math.PI / 180))) + 1;
      const cx = Math.floor(point[0] / cellDeg), cy = Math.floor(point[1] / cellDeg);
      for (let x = cx - span; x <= cx + span; x++) for (let y = cy - span; y <= cy + span; y++) for (const i of cells.get(`${x},${y}`) ?? []) if (metres(point, points[i]) <= limitM) out.push(i);
      return out;
    },
  };
}

/**
 * Walking distance from the nearest source node, up to `limit` metres, into `dist` (a Float64Array of the graph's size,
 * left at Infinity for nodes not reached). `sources` are [nodeId, startMetres]. Returns the nodes touched, so the caller
 * can reset them for the next combination instead of reallocating.
 */
export function boundedDistances(g, sources, limit, dist) {
  const touched = []; const heap = [];
  const push = (id, d) => { heap.push([id, d]); let i = heap.length - 1; while (i > 0) { const p = (i - 1) >> 1; if (heap[p][1] <= heap[i][1]) break; [heap[p], heap[i]] = [heap[i], heap[p]]; i = p; } };
  const pop = () => { const top = heap[0]; const last = heap.pop(); if (heap.length) { heap[0] = last; let i = 0; for (;;) { const l = 2 * i + 1, r = l + 1; let m = i; if (l < heap.length && heap[l][1] < heap[m][1]) m = l; if (r < heap.length && heap[r][1] < heap[m][1]) m = r; if (m === i) break; [heap[m], heap[i]] = [heap[i], heap[m]]; i = m; } } return top; };
  for (const [id, d] of sources) if (d <= limit && d < dist[id]) { if (dist[id] === Infinity) touched.push(id); dist[id] = d; push(id, d); }
  while (heap.length) {
    const [id, d] = pop(); if (d !== dist[id]) continue;
    for (const [to, w] of g.nodes[id].edges) { const n = d + w; if (n <= limit && n < dist[to]) { if (dist[to] === Infinity) touched.push(to); dist[to] = n; push(to, n); } }
  }
  return touched;
}

/**
 * The grid for one area: people within each distance of a stop at each tier or better, for every day and period.
 * - `points`: [{ id, population, point: [lon, lat], area }] (area = state or province name)
 * - `stops`: [{ id, lon, lat, best: Int8Array }] from stopBestTiers
 * - `g`, `nearest(g, point)`: the walking graph (coverage.mjs graph/nearest)
 * Returns { areas: { [area]: { population, rows: [{ day, period, tier, within: { 200: n, 400: n, 600: n } }] } }, diagnostics }.
 */
export function gridForArea({ points, stops, g, nearest, r, distances = DISTANCES_M }) {
  const limit = Math.max(...distances);
  const areas = {};
  for (const p of points) (areas[p.area] ??= { population: 0, rows: null }).population += p.population;
  // Only points within the farthest distance of some stop in a straight line can be covered.
  const stopGrid = pointGrid(stops.map(s => [s.lon, s.lat]));
  const candidates = points.filter(p => stopGrid.near(p.point, limit).length);
  const pointSnaps = candidates.map(p => nearest(g, p.point));
  const stopSnaps = stops.map(s => nearest(g, [s.lon, s.lat]));
  const dist = new Float64Array(g.nodes.length).fill(Infinity);
  const combos = [];
  for (const day of r.days) for (const period of r.periods) for (let t = 0; t < r.tiers.length; t++) combos.push({ day, period, t, slot: slotOf(r, day, period) });
  const counts = Object.fromEntries(Object.keys(areas).map(a => [a, combos.map(() => distances.map(() => 0))]));
  combos.forEach((c, ci) => {
    const sources = [];
    stops.forEach((s, i) => { const b = s.best[c.slot]; if (b !== -1 && b <= c.t && stopSnaps[i]) sources.push([stopSnaps[i].id, stopSnaps[i].metres]); });
    if (!sources.length) return;
    const touched = boundedDistances(g, sources, limit, dist);
    candidates.forEach((p, pi) => {
      const snap = pointSnaps[pi]; if (!snap) return;
      const d = dist[snap.id] + snap.metres;
      distances.forEach((limitM, di) => { if (d <= limitM) counts[p.area][ci][di] += p.population; });
    });
    for (const id of touched) dist[id] = Infinity;
  });
  for (const [area, a] of Object.entries(areas)) {
    a.rows = combos.map((c, ci) => ({ day: c.day, period: c.period, tier: r.tiers[c.t], within: Object.fromEntries(distances.map((m, di) => [m, counts[area][ci][di]])) }));
  }
  return { areas, diagnostics: { points: points.length, candidatePoints: candidates.length, stops: stops.length, networkNodes: g.nodes.length, combinations: combos.length } };
}

/** CSV rows of a grid (one per area × day × period × tier), with the share of the area's people at each distance. */
export function gridCsv(areas, distances = DISTANCES_M) {
  const head = ['area', 'population', 'day', 'period', 'tier', ...distances.flatMap(m => [`within_${m}m`, `share_${m}m`])];
  const lines = [head.join(',')];
  for (const [area, a] of Object.entries(areas)) for (const row of a.rows) {
    lines.push([JSON.stringify(area), a.population, row.day, row.period, row.tier, ...distances.flatMap(m => [row.within[m], a.population ? (row.within[m] / a.population * 100).toFixed(2) : '0.00'])].join(','));
  }
  return lines.join('\n') + '\n';
}

/**
 * CIV-3293: band i of n (1-based) of an area's people, by latitude, each band holding about the same number of points.
 * Every point falls in exactly one band, so the bands' counts add up to the whole area. California ran out of memory as
 * one job (CIV-3110); each band keeps only the stops and walkways near its own people.
 */
export function latitudeBand(points, i, n) {
  if (!(Number.isInteger(i) && Number.isInteger(n) && n >= 1 && i >= 1 && i <= n)) throw new Error(`bad part ${i}/${n}`);
  const lats = points.map(p => p.point[1]).sort((a, b) => a - b);
  const cut = k => (k <= 0 ? -Infinity : k >= n ? Infinity : lats[Math.floor((k * lats.length) / n)]);
  const lo = cut(i - 1), hi = cut(i);
  return points.filter(p => p.point[1] >= lo && p.point[1] < hi);
}

/**
 * Problems with an area run in bands, from each grid's provenance ({ area, part: 'i/n' | null }): a band missing (its
 * job failed; the merge always runs, so the area would read low with no error) or a band given twice (counted twice).
 * Empty when every split area has each of its bands exactly once.
 */
export function bandProblems(provenance) {
  const byArea = new Map();
  for (const p of provenance.filter(p => p.part)) {
    const [i, n] = String(p.part).split('/').map(Number);
    const a = byArea.get(p.area) ?? { n, seen: [] };
    a.n = Math.max(a.n, n); a.seen.push(i); byArea.set(p.area, a);
  }
  const problems = [];
  for (const [area, { n, seen }] of byArea) {
    for (let i = 1; i <= n; i++) {
      const count = seen.filter(s => s === i).length;
      if (count === 0) problems.push(`${area} part ${i}/${n} is missing`);
      if (count > 1) problems.push(`${area} part ${i}/${n} appears ${count} times`);
    }
    if (provenance.some(p => p.area === area && !p.part)) problems.push(`${area} has both a whole run and parts`);
  }
  return problems;
}

export { loadMapCode };
