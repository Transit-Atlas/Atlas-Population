import { createHash, createHmac } from 'node:crypto';
import { readFile } from 'node:fs/promises';

export const CANADIAN_REGIONS = new Set([
  'Alberta', 'British Columbia', 'Manitoba', 'New Brunswick', 'Newfoundland',
  'Newfoundland and Labrador', 'Northwest Territories', 'Nova Scotia', 'Ontario',
  'Prince Edward Island', 'Quebec', 'Saskatchewan', 'Yukon',
]);

export const US_REGIONS = new Set([
  'Alabama', 'Alaska', 'Arizona', 'Arkansas', 'California', 'Colorado', 'Connecticut', 'Delaware',
  'District of Columbia', 'Florida', 'Georgia', 'Hawaii', 'Idaho', 'Illinois', 'Indiana', 'Iowa',
  'Kansas', 'Kentucky', 'Louisiana', 'Maine', 'Maryland', 'Massachusetts', 'Michigan', 'Minnesota',
  'Mississippi', 'Missouri', 'Montana', 'Nebraska', 'Nevada', 'New Hampshire', 'New Jersey',
  'New Mexico', 'New York', 'North Carolina', 'North Dakota', 'Ohio', 'Oklahoma', 'Oregon',
  'Pennsylvania', 'Rhode Island', 'South Carolina', 'South Dakota', 'Tennessee', 'Texas', 'Utah',
  'Vermont', 'Virginia', 'Washington', 'West Virginia', 'Wisconsin', 'Wyoming', 'Washington DC',
]);

const PERIODS = ['amPeak', 'midday', 'pmPeak'];
const HOURS = Array.from({ length: 12 }, (_, i) => String(i + 7));
const EARTH_RADIUS = 6_371_000;

const num = (value) => {
  if (value == null || String(value).trim() === '') return null;
  const n = typeof value === 'number' ? value : Number(String(value ?? '').replaceAll(',', ''));
  return Number.isFinite(n) ? n : null;
};

export function pointInGeometry(point, geometry) {
  const inRing = (ring) => {
    let inside = false;
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const a = ring[i]; const b = ring[j];
      if (!a || !b) continue;
      const hit = ((a[1] > point[1]) !== (b[1] > point[1])) && point[0] < ((b[0] - a[0]) * (point[1] - a[1])) / (b[1] - a[1]) + a[0];
      if (hit) inside = !inside;
    }
    return inside;
  };
  const polygon = (rings) => inRing(rings[0]) && !rings.slice(1).some(inRing);
  if (geometry.type === 'Polygon') return polygon(geometry.coordinates);
  if (geometry.type === 'MultiPolygon') return geometry.coordinates.some(polygon);
  return false;
}

function distance(a, b) {
  const lat1 = a[1] * Math.PI / 180; const lat2 = b[1] * Math.PI / 180;
  const dLat = lat2 - lat1; const dLon = (b[0] - a[0]) * Math.PI / 180;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(lat1) * Math.cos(lat2) * Math.sin(dLon / 2) ** 2;
  return 2 * EARTH_RADIUS * Math.asin(Math.sqrt(h));
}

function centroid(geometry) {
  if (geometry.type === 'Point') return geometry.coordinates;
  const rings = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  for (const polygon of rings) {
    const ring = polygon[0]; let area = 0; let x = 0; let y = 0;
    for (let i = 0; i < ring.length - 1; i++) {
      const a = ring[i]; const b = ring[i + 1]; const cross = a[0] * b[1] - b[0] * a[1];
      area += cross; x += (a[0] + b[0]) * cross; y += (a[1] + b[1]) * cross;
    }
    const point = Math.abs(area) < 1e-12 ? ring[0] : [x / (3 * area), y / (3 * area)];
    if (pointInGeometry(point, geometry)) return point;
  }
  const first = rings?.[0]?.[0]?.[0];
  return first ?? null;
}

export function populationAreas(collection, populationProperty) {
  const keys = populationProperty ? [populationProperty] : ['population', 'POP2021', 'POP100', 'Population', 'pop2021'];
  return collection.features.flatMap((feature, index) => {
    const props = feature.properties ?? {};
    const population = keys.map(key => num(props[key])).find(value => value != null);
    const point = centroid(feature.geometry);
    if (population == null || population < 0 || !point) return [];
    return [{
      id: String(props.DAUID ?? props.DGUID ?? props.GEOID ?? props.GEOID20 ?? props.id ?? props.ID ?? `area-${index + 1}`),
      population, point, geometry: feature.geometry, properties: props,
    }];
  });
}

export function metros(collection) {
  return collection.features.map((feature, index) => {
    const p = feature.properties ?? {};
    return {
      id: String(p.CMAUID ?? p.CAUID ?? p.GEOUID ?? p.GEOID ?? p.id ?? p.ID ?? `metro-${index + 1}`),
      name: String(p.CMANAME ?? p.CANAME ?? p.name ?? p.NAME ?? `Metro ${index + 1}`),
      geometry: feature.geometry,
    };
  });
}

/**
 * Which frequency rule decides a qualifying route (CIV-1182, CIV-1179). Set with COVERAGE_RULE:
 * - "map-filter" (the story's numbers): the map's own frequency filter, run through the map's own code
 *   (shared/routeHeadwayFilter.ts, the same expression the PMTiles layer filter uses). A route qualifies at N when
 *   the map draws it at "every N min or less" on weekdays in each of AM peak, midday and PM peak; its stops are the
 *   stops of the rows the map draws in those periods (a route can be drawn by different rows in different periods: TTC 167).
 * - "study": the September 2026 rule, kept so the published figures can be reproduced. It needs Atlas's
 *   headwayByPeriodSustained flag, which drops some very frequent lines.
 * - "no-sustained": the same rule without that flag (a sensitivity check).
 * - "map-filter-trunk" (CIV-1579, Ryan's option 1 on the slowest-branch study): the map-filter rule read on the
 *   route's trunk (routeTrunkHeadwayByPeriod, the frequent shared middle; tiles carry it as tv_) instead of its D1
 *   value. A route that passes on its own D1 value counts every stop the map draws, as map-filter does. A route that
 *   passes only on its trunk counts only its trunk stops (trunkStopMask = 1), so a slower branch's stops are never
 *   counted at the trunk's frequency. Branch stops are left out, never counted at a branch's own value.
 * - "window-frequent" and "window-grading" (CIV-2013): map-filter-trunk judged on one weekday window instead of the AM
 *   peak, midday and PM peak, so a route need not run from 6 AM. The pipeline reads each window exactly as a period
 *   (routeChartWindowHeadway, routeChartWindowTrunkHeadway and routeChartWindowEdgeWaitFail; CIV-238's first- and
 *   last-wait rule applies inside the window): "window-frequent" is rule 9's 07:00-19:00 window, "window-grading" the
 *   weekday grading window, 07:00-22:00. A release without those fields qualifies no route under them.
 */
/** CIV-2013: each window rule's key in the pipeline's chart-window fields (pipeline/tripSets.ts CHART_WINDOWS). */
export const WINDOW_RULES = { 'window-frequent': 'frequentServiceWindow', 'window-grading': 'gradingWindow' };
export const RULES = ['study', 'no-sustained', 'map-filter', 'map-filter-trunk', ...Object.keys(WINDOW_RULES)];
export function coverageRule() {
  const rule = process.env.COVERAGE_RULE || 'study';
  if (!RULES.includes(rule)) throw new Error(`COVERAGE_RULE must be one of ${RULES.join(', ')}`);
  return rule;
}

export const MAP_FILTER_PERIODS = PERIODS;

// The map's own code (TypeScript, loaded through tsx from the repository's node_modules), so this study and the map
// make one decision per route (CIV-1179): the frequency filter and the route grouping the map's lists use.
const SHARED = new URL('../../../../shared/', import.meta.url);
let mapCode = null;
export async function loadMapCode() {
  if (!mapCode) {
    const { tsImport } = await import('tsx/esm/api');
    const [filter, group, runs] = await Promise.all(['routeHeadwayFilter.ts', 'routeGroupKey.ts', 'stopRuns.ts'].map(file => tsImport(new URL(file, SHARED).href, import.meta.url)));
    mapCode = {
      normalizeRouteFilterFeatures: filter.normalizeRouteFilterFeatures,
      routePassesHeadwayFilter: filter.routePassesHeadwayFilter,
      featurePassesHeadwayFilter: filter.featurePassesHeadwayFilter,
      routeGroupKey: group.routeGroupKey,
      decodeStopRuns: runs.decodeStopRuns,
    };
  }
  return mapCode;
}
function requireMapCode() {
  if (!mapCode) throw new Error('call loadMapCode() before qualifyingRoutes()');
  return mapCode;
}

// A row with no weekday times at all (a "Not in service" or deadhead pattern, a span row with no trips in the day's
// hours) is not service: it never sets a gap (CIV-1179: Windsor 1C, VTA Rapid 500, TTC 504 were rejected on these).
export function hasServiceTimes(properties) {
  const periods = properties.headwayByPeriod ?? {}; const hourly = properties.headwayByHour ?? {};
  return PERIODS.some(period => num(periods[period]) != null) || HOURS.some(hour => num(hourly[hour]) != null);
}

export function qualifies(properties, maxHeadwayMinutes = 15, rule = coverageRule()) {
  if (rule.startsWith('map-filter') || rule in WINDOW_RULES) throw new Error('map-filter decides whole routes: use qualifyingRoutes()');
  if (properties.day !== 'Weekday') return false;
  const headways = properties.headwayByPeriod; const sustained = properties.headwayByPeriodSustained;
  if (!headways || (rule === 'study' && !sustained)) return false;
  if (PERIODS.some(period => (rule === 'study' && sustained[period] !== true) || (num(headways[period]) ?? Infinity) > maxHeadwayMinutes)) return false;
  const hourly = properties.headwayByHour;
  return !hourly || HOURS.every(hour => (num(hourly[hour]) ?? Infinity) <= maxHeadwayMinutes);
}

/**
 * The weekday rows of the routes that qualify. Routes are grouped as the map's lists group them (routeGroupKey: the
 * short name, else the route_id, so unnamed routes such as TriMet's MAX lines stay separate).
 */
export function qualifyingRoutes(features, maxHeadwayMinutes = 15, rule = coverageRule()) {
  return qualifyingRows(features, maxHeadwayMinutes, rule).rows;
}

/** The map-filter rule's verdict on grouped weekday rows: the qualifying routes' drawn rows. */
function mapFilterRoutes(weekday, maxHeadwayMinutes, readValue, window) {
  const code = requireMapCode();
  // Copies: the map's normalization stamps route-wide values onto the rows it is given.
  const rows = weekday.map(feature => {
    const properties = { ...feature.properties };
    if (window) Object.assign(properties, windowReading(properties, window, readValue != null));
    else if (readValue && readValue(properties) != null) properties.routeFilterHeadwayByPeriod = readValue(properties);
    return { ...feature, properties };
  });
  code.normalizeRouteFilterFeatures(rows);
  const routes = new Map();
  rows.forEach((row, index) => {
    const key = code.routeGroupKey(row.properties.routeShortName, row.properties.routeId);
    (routes.get(key) ?? routes.set(key, []).get(key)).push({ row, original: weekday[index] });
  });
  const result = new Map();
  for (const [key, route] of routes) {
    const props = route.map(({ row }) => row.properties);
    if (!PERIODS.every(period => code.routePassesHeadwayFilter(props, period, 'Weekday', maxHeadwayMinutes))) continue;
    result.set(key, route.filter(({ row }) => PERIODS.some(period => code.featurePassesHeadwayFilter(row.properties, period, maxHeadwayMinutes))).map(({ original }) => original));
  }
  return result;
}

/**
 * CIV-2013: a row's chart-window reading put in every period the map filter reads, so the map's own filter code judges the
 * window: the filter value (the trunk value when `trunk`), and the window's CIV-238 mask. A row without the window
 * fields has no value, so it never passes.
 */
function windowReading(properties, window, trunk) {
  const value = (trunk ? properties.routeChartWindowTrunkHeadway : properties.routeChartWindowHeadway)?.[window] ?? null;
  const mask = properties.routeChartWindowEdgeWaitFail?.[window] ?? 0;
  const each = v => Object.fromEntries(PERIODS.map(period => [period, v]));
  return {
    routeFilterHeadwayByPeriod: each(value),
    routeTrunkHeadwayByPeriod: each(value),
    routeEdgeWaitFailByPeriod: mask ? each(mask) : undefined,
  };
}

/**
 * The qualifying weekday rows, and for map-filter-trunk the stops each may count. stopsFor(row) is the row's
 * stopOrder, or only its trunk stops for a route that qualifies on its trunk alone; diagnostics count what was read.
 */
export function qualifyingRows(features, maxHeadwayMinutes = 15, rule = coverageRule()) {
  const code = requireMapCode();
  const weekday = features.filter(feature => feature.properties?.day === 'Weekday');
  const allStops = row => (Array.isArray(row.properties?.stopOrder) ? row.properties.stopOrder.map(String) : []);
  if (rule === 'map-filter') {
    const rows = [...mapFilterRoutes(weekday, maxHeadwayMinutes).values()].flat();
    return { rows, stopsFor: allStops, diagnostics: null };
  }
  if (rule === 'map-filter-trunk' || rule in WINDOW_RULES) {
    const window = WINDOW_RULES[rule];
    const diagnostics = { weekdayRows: weekday.length, rowsWithTrunkValue: 0, trunkOnlyRoutes: 0, trunkOnlyRows: 0, rowsSkippedNoMask: 0, rowsSkippedMaskMismatch: 0, ...(window ? { rowsWithWindowValue: 0 } : {}) };
    for (const row of weekday) if (row.properties.routeTrunkHeadwayByPeriod != null) diagnostics.rowsWithTrunkValue++;
    if (window) for (const row of weekday) if (row.properties.routeChartWindowHeadway?.[window] != null) diagnostics.rowsWithWindowValue++;
    const whole = mapFilterRoutes(weekday, maxHeadwayMinutes, undefined, window);
    // A row without the trunk field (an older release) keeps its own D1 value.
    const trunk = mapFilterRoutes(weekday, maxHeadwayMinutes, p => p.routeTrunkHeadwayByPeriod, window);
    const trunkStops = new Map();
    const rows = [...whole.values()].flat();
    for (const [key, route] of trunk) {
      if (whole.has(key)) continue;
      diagnostics.trunkOnlyRoutes++;
      for (const row of route) {
        const stops = allStops(row);
        const mask = row.properties.trunkStopMask;
        if (mask == null) { diagnostics.rowsSkippedNoMask++; continue; }
        const decoded = code.decodeStopRuns(mask);
        if (decoded.length !== stops.length) { diagnostics.rowsSkippedMaskMismatch++; continue; }
        diagnostics.trunkOnlyRows++;
        trunkStops.set(row, stops.filter((_, i) => decoded[i] === 1));
        rows.push(row);
      }
    }
    return { rows, stopsFor: row => trunkStops.get(row) ?? allStops(row), diagnostics };
  }
  const groups = new Map();
  for (const feature of weekday) {
    const p = feature.properties;
    if (!hasServiceTimes(p)) continue;
    const group = `${code.routeGroupKey(p.routeShortName, p.routeId)}::${p.routeBranch ?? ''}`;
    const direction = String(p.directionId ?? p.headsign ?? 'unknown');
    const directions = groups.get(group) ?? new Map();
    const rows = directions.get(direction) ?? [];
    rows.push(feature); directions.set(direction, rows); groups.set(group, directions);
  }
  const result = [];
  for (const directions of groups.values()) {
    if ([...directions.values()].every(rows => rows.every(feature => qualifies(feature.properties ?? {}, maxHeadwayMinutes, rule)))) {
      for (const rows of directions.values()) result.push(...rows);
    }
  }
  return { rows: result, stopsFor: row => (Array.isArray(row.properties?.stopOrder) ? row.properties.stopOrder.map(String) : []), diagnostics: null };
}

// #1367: Atlas's published files. Reads from GitHub runners to data.transitatlas.fyi hit Cloudflare
// bot challenges (403 "Just a moment...") and dropped connections (ECONNRESET / undici "terminated"),
// so when the workflow passes the read-only R2 keys, files are read straight from the R2 bucket over
// S3 (signed GET, no extra packages) and Cloudflare's bot checks are out of the path. Without keys
// (a local run) they come from the public domain. Either way, a thrown network error, including one
// while reading the body, is retried like an error status, with a long backoff.
export const DEFAULT_ATLAS_BASE_URL = 'https://data.transitatlas.fyi';
export const ATLAS_FETCH_HEADERS = { 'User-Agent': 'atlas-coverage-study/1.0', Accept: 'application/json' };
const sleep = ms => new Promise(done => setTimeout(done, ms));

function describeResponse(response, url, body) {
  const by = [response.headers.get('server'), response.headers.get('cf-mitigated') && `cf-mitigated=${response.headers.get('cf-mitigated')}`, response.headers.get('cf-ray') && `cf-ray=${response.headers.get('cf-ray')}`].filter(Boolean).join(' ');
  return `${response.status} ${url}${by ? ` (${by})` : ''}${body ? `: ${body}` : ''}`;
}

/** One request, retried on an error status (except 404) or a thrown network error. */
export async function json(url, { tries = 5, delayMs = 10000, headers = ATLAS_FETCH_HEADERS, label = url } = {}) {
  let lastError;
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      const response = await fetch(url, { headers: typeof headers === 'function' ? headers() : headers });
      if (response.ok) return await response.json();
      const body = (await response.text().catch(() => '')).replace(/\s+/g, ' ').slice(0, 200);
      lastError = new Error(describeResponse(response, label, body));
      if (response.status === 404) throw lastError;
    } catch (error) {
      if (error === lastError) throw error;
      lastError = new Error(`${label}: ${error?.message ?? error}${error?.cause?.code ? ` (${error.cause.code})` : ''}`, { cause: error });
    }
    // 10 s, 20 s, 40 s, 80 s, each plus up to 25% jitter so parallel reads don't retry in lockstep.
    if (attempt < tries - 1) await sleep(delayMs * 2 ** attempt * (1 + Math.random() * 0.25));
  }
  throw lastError;
}

// CIV-1179: count only agencies the public map shows. Hidden, beta-only and staged agencies aren't on the
// public map (some have no published files at all, and their 404s drew Cloudflare challenges on runners).
export function publicMapAgencies(agencies) {
  return agencies.filter(agency => !agency.hiddenInProduction && !agency.betaOnly && !agency.staged);
}

const sha256 = data => createHash('sha256').update(data).digest('hex');
const hmac = (key, data) => createHmac('sha256', key).update(data).digest();

/** AWS Signature V4 headers for an S3 GET (R2 speaks S3). Exported for the signing test. */
export function signS3Get({ host, path, accessKeyId, secretAccessKey, region = 'auto', date = new Date(), payloadHash = 'UNSIGNED-PAYLOAD', extraHeaders = {} }) {
  const amzDate = date.toISOString().replace(/[:-]|\.\d{3}/g, '');
  const day = amzDate.slice(0, 8);
  const headers = { host, ...Object.fromEntries(Object.entries(extraHeaders).map(([k, v]) => [k.toLowerCase(), v])), 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
  const names = Object.keys(headers).sort();
  const signedHeaders = names.join(';');
  const canonical = ['GET', path, '', names.map(n => `${n}:${String(headers[n]).trim()}\n`).join(''), signedHeaders, payloadHash].join('\n');
  const scope = `${day}/${region}/s3/aws4_request`;
  const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
  const key = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), region), 's3'), 'aws4_request');
  const signature = createHmac('sha256', key).update(toSign).digest('hex');
  const { host: _host, ...sent } = headers;
  return { ...sent, Authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}` };
}

/** The read-only R2 settings the workflow passes, or null when this run has none. */
export function atlasR2Config(env = process.env) {
  const accountId = env.R2_ACCOUNT_ID, bucket = env.R2_BUCKET_NAME;
  const accessKeyId = env.R2_RO_ACCESS_KEY_ID, secretAccessKey = env.R2_RO_SECRET_ACCESS_KEY;
  return accountId && bucket && accessKeyId && secretAccessKey ? { accountId, bucket, accessKeyId, secretAccessKey } : null;
}

let announcedSource = false;
/** Read one Atlas file (key like "atlas/ttc.json"): R2 with read-only keys when present, else the public domain. */
export async function atlasJson(key, baseUrl = DEFAULT_ATLAS_BASE_URL, { r2 = atlasR2Config(), ...options } = {}) {
  // A non-default base URL (another environment) is read as given; the keys point at production's bucket.
  const useR2 = r2 && baseUrl.replace(/\/$/, '') === DEFAULT_ATLAS_BASE_URL;
  if (!announcedSource) {
    announcedSource = true;
    console.error(useR2 ? `Atlas files: read from R2 bucket ${r2.bucket} with read-only keys (#1367)` : `Atlas files: read from ${baseUrl} (no read-only R2 keys)`);
  }
  if (!useR2) return json(`${baseUrl.replace(/\/$/, '')}/${key}`, options);
  const host = `${r2.accountId}.r2.cloudflarestorage.com`;
  const path = `/${encodeURIComponent(r2.bucket)}/${key.split('/').map(encodeURIComponent).join('/')}`;
  // Signed per attempt, so a retry after a long backoff carries a fresh date.
  return json(`https://${host}${path}`, { ...options, label: `r2://${r2.bucket}/${key}`, headers: () => ({ Accept: 'application/json', ...signS3Get({ host, path, accessKeyId: r2.accessKeyId, secretAccessKey: r2.secretAccessKey }) }) });
}

export async function coverageForAgencies(allAgencies, baseUrl = DEFAULT_ATLAS_BASE_URL, maxHeadwayMinutes = 15) {
  const agencies = publicMapAgencies(allAgencies);
  await loadMapCode();
  const result = [];
  for (let start = 0; start < agencies.length; start += 6) {
    const batch = agencies.slice(start, start + 6);
    result.push(...await Promise.all(batch.map(async agency => {
      const [routes, stopMeta] = await Promise.all([
        atlasJson(`atlas/${agency.slug}.json`, baseUrl),
        atlasJson(`atlas/${agency.slug}-stops-meta.json`, baseUrl),
      ]);
      const { rows: good, stopsFor, diagnostics } = qualifyingRows(routes.features, maxHeadwayMinutes);
      const ids = new Set(good.flatMap(stopsFor));
      const stops = (stopMeta.stops ?? []).filter(stop => ids.has(String(stop.id)) && num(stop.lat) != null && num(stop.lon) != null).map(stop => ({
        id: String(stop.id), lat: num(stop.lat), lon: num(stop.lon), agency: agency.slug,
      }));
      return { slug: agency.slug, name: agency.name, lastRefreshedAt: agency.lastRefreshedAt, routes: routes.features.length, qualifyingRoutes: good.length, stops, ...(diagnostics ? { trunk: diagnostics } : {}) };
    })));
  }
  return { agencies, coverage: result };
}

export async function atlasCoverage(agencies, baseUrl = DEFAULT_ATLAS_BASE_URL, maxHeadwayMinutes = 15) {
  return coverageForAgencies(agencies.filter(agency => CANADIAN_REGIONS.has(agency.region)), baseUrl, maxHeadwayMinutes);
}

function key(lon, lat) { return `${lon.toFixed(6)},${lat.toFixed(6)}`; }
function cell(lon, lat) { return `${Math.floor(lon / 0.01)},${Math.floor(lat / 0.01)}`; }

function geometryBounds(geometry) {
  const bounds = [Infinity, Infinity, -Infinity, -Infinity];
  const visit = coordinates => {
    if (typeof coordinates[0] === 'number') {
      bounds[0] = Math.min(bounds[0], coordinates[0]); bounds[1] = Math.min(bounds[1], coordinates[1]);
      bounds[2] = Math.max(bounds[2], coordinates[0]); bounds[3] = Math.max(bounds[3], coordinates[1]); return;
    }
    coordinates.forEach(visit);
  };
  visit(geometry.coordinates); return bounds;
}

export function graph(network, bounds) {
  // Points are indexed per 0.01-degree cell (cell -> point key -> node id) rather than in one
  // map of every point: a single Map holds at most 2^24 entries, and California's walking
  // network has more nodes than that ("Map maximum size exceeded", CIV-1179).
  const nodes = []; const cells = new Map(); let edges = 0;
  const add = (point) => {
    const c = cell(...point); let bucket = cells.get(c); if (!bucket) { bucket = new Map(); cells.set(c, bucket); }
    const k = key(point[0], point[1]); const found = bucket.get(k); if (found != null) return found;
    const id = nodes.length; nodes.push({ point, edges: [] }); bucket.set(k, id); return id;
  };
  for (const feature of network.features) {
    if (feature.geometry.type !== 'LineString') continue;
    if (bounds) {
      const featureBounds = geometryBounds(feature.geometry);
      if (featureBounds[2] < bounds[0] || featureBounds[0] > bounds[2] || featureBounds[3] < bounds[1] || featureBounds[1] > bounds[3]) continue;
    }
    const points = feature.geometry.coordinates;
    for (let i = 1; i < points.length; i++) {
      const a = add(points[i - 1]); const b = add(points[i]); if (a === b) continue;
      const metres = distance(points[i - 1], points[i]); nodes[a].edges.push([b, metres]); nodes[b].edges.push([a, metres]); edges++;
    }
  }
  return { nodes, cells, edges };
}

export function nearest(g, point) {
  let best = null; const cx = Math.floor(point[0] / 0.01); const cy = Math.floor(point[1] / 0.01);
  for (let radius = 0; radius <= 100; radius++) {
    for (let x = cx - radius; x <= cx + radius; x++) for (let y = cy - radius; y <= cy + radius; y++) {
      for (const id of g.cells.get(`${x},${y}`)?.values() ?? []) {
        const metres = distance(point, g.nodes[id].point); if (!best || metres < best.metres) best = { id, metres };
      }
    }
    if (best && radius >= 2 && best.metres < (radius - 1) * 1000) break;
  }
  return best;
}

function distancesFromStops(g, stops, limit) {
  const distances = new Array(g.nodes.length).fill(Infinity); const queue = [];
  const push = item => {
    queue.push(item);
    let index = queue.length - 1;
    while (index > 0) {
      const parent = Math.floor((index - 1) / 2);
      if (queue[parent][1] <= queue[index][1]) break;
      [queue[parent], queue[index]] = [queue[index], queue[parent]];
      index = parent;
    }
  };
  const pop = () => {
    const first = queue[0]; const last = queue.pop();
    if (queue.length && last) {
      queue[0] = last;
      let index = 0;
      while (true) {
        const left = index * 2 + 1; const right = left + 1; let smallest = index;
        if (left < queue.length && queue[left][1] < queue[smallest][1]) smallest = left;
        if (right < queue.length && queue[right][1] < queue[smallest][1]) smallest = right;
        if (smallest === index) break;
        [queue[index], queue[smallest]] = [queue[smallest], queue[index]];
        index = smallest;
      }
    }
    return first;
  };
  for (const stop of stops) { const snap = nearest(g, [stop.lon, stop.lat]); if (snap && snap.metres < distances[snap.id]) { distances[snap.id] = snap.metres; push([snap.id, snap.metres]); } }
  while (queue.length) {
    const [id, current] = pop(); if (current !== distances[id] || current > limit) continue;
    for (const [to, edge] of g.nodes[id].edges) { const next = current + edge; if (next <= limit && next < distances[to]) { distances[to] = next; push([to, next]); } }
  }
  return distances;
}

export function calculateReport({ agencies, coverage, population, metroBoundaries, network, metroStops = null, walkMinutes = 10, walkingSpeedMps = 1.4, maxHeadwayMinutes = 15, populationVintage = '2021', populationGeography = 'Statistics Canada dissemination area', populationAssignment = 'Dissemination-area representative point' }) {
  const stops = coverage.flatMap(item => item.stops);
  // #1723: a part of a split bundle picks its metros by the whole bundle's stops (metroStops), so the parts' reports
  // hold the same block groups and merge to the unsplit result.
  const selected = metroBoundaries.filter(metro => (metroStops ?? stops).some(stop => pointInGeometry([stop.lon, stop.lat], metro.geometry)));
  const selectedIds = new Set(selected.map(metro => metro.id));
  const areas = population.flatMap(area => {
    const metro = selected.find(candidate => pointInGeometry(area.point, candidate.geometry));
    return metro ? [{ ...area, metro }] : [];
  });
  const metroBounds = selected.map(metro => geometryBounds(metro.geometry));
  const bounds = metroBounds.length ? [Math.min(...metroBounds.map(row => row[0])) - 0.05, Math.min(...metroBounds.map(row => row[1])) - 0.05, Math.max(...metroBounds.map(row => row[2])) + 0.05, Math.max(...metroBounds.map(row => row[3])) + 0.05] : null;
  const g = graph(network, bounds); const max = walkMinutes * 60 * walkingSpeedMps; const distances = distancesFromStops(g, stops, max);
  const results = areas.map(area => { const snap = nearest(g, area.point); return { id: area.id, population: area.population, covered: Boolean(snap && distances[snap.id] + snap.metres <= max), cmaId: area.metro.id, cmaName: area.metro.name, geometry: area.geometry, properties: area.properties }; });
  const byCma = selected.filter(metro => selectedIds.has(metro.id)).map(metro => {
    const rows = results.filter(row => row.cmaId === metro.id); const total = rows.reduce((sum, row) => sum + row.population, 0); const coveredPopulation = rows.filter(row => row.covered).reduce((sum, row) => sum + row.population, 0);
    return { id: metro.id, name: metro.name, population: total, coveredPopulation, uncoveredPopulation: total - coveredPopulation, coveredPercent: total ? coveredPopulation / total * 100 : 0 };
  });
  const total = byCma.reduce((sum, row) => sum + row.population, 0); const coveredPopulation = byCma.reduce((sum, row) => sum + row.coveredPopulation, 0);
  return {
    generatedAt: new Date().toISOString(),
    definition: { walkMinutes, walkingSpeedMps, frequentHeadwayMinutes: maxHeadwayMinutes, frequentWindow: '07:00–19:00', day: 'Weekday', populationVintage, populationGeography, populationAssignment },
    scope: { agencyCount: agencies.length, selectedCmaCount: selected.length, selectedCmas: selected.map(({ id, name }) => ({ id, name })), atlasCoveragePopulation: total, coveredPopulation, uncoveredPopulation: total - coveredPopulation, coveredPercent: total ? coveredPopulation / total * 100 : 0 },
    byCma,
    agencies: coverage.map(item => ({ slug: item.slug, name: item.name, routeCount: item.routes, qualifyingRouteCount: item.qualifyingRoutes, stopCount: item.stops.length, lastRefreshedAt: item.lastRefreshedAt })),
    diagnostics: { networkNodeCount: g.nodes.length, networkEdgeCount: g.edges, populationAreaCount: results.length, populationAreasOutsideAtlasCmas: population.length - areas.length },
    areas: results.map(({ geometry, properties, ...row }) => row),
    map: { type: 'FeatureCollection', features: results.map(row => ({ type: 'Feature', geometry: row.geometry, properties: { ...row.properties, population: row.population, covered: row.covered, cmaId: row.cmaId, cmaName: row.cmaName } })) },
  };
}

export async function readJson(path) { return JSON.parse(await readFile(path, 'utf8')); }
