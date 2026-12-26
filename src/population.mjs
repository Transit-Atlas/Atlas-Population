// Population points for the US + Canada grid (CIV-3110): the finest census unit each country publishes with a population
// and an inside point, so a 200 m ring means something.
// - United States: 2020 Census blocks, TIGER/Line TABBLOCK20 (POP20, INTPTLAT20/INTPTLON20), one zip per state, public domain.
// - Canada: 2021 Census dissemination blocks from the GeoSuite 2021 data package (92-150-X, DB.csv: DBpop_2021, DBrplat,
//   DBrplong), Open Government Licence - Canada (attribution). GeoSuite's DB.csv has block population but no point
//   (smoke run 46196913525), so each block's representative point comes from StatCan's 2021 block layer (digital
//   boundary file, ArcGIS REST: DBRPLAMX/DBRPLAMY). If that layer can't be read, dissemination areas (DA.csv).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { US_STATE_FIPS } from './bundles.mjs';

const exec = promisify(execFile);
// CSV goes through Atlas's one reader (pipeline/parseGtfs.ts, CIV-5850); tsx loads the .ts file under plain node, as coverage.mjs does.
const { tsImport } = await import('tsx/esm/api');
const { parseCsvRecords } = await tsImport(new URL('../../../../pipeline/parseGtfs.ts', import.meta.url).href, import.meta.url);

/** StatCan province and territory codes (PRUID), from the Standard Geographical Classification. */
export const PRUID = {
  'Newfoundland and Labrador': '10', Newfoundland: '10', 'Prince Edward Island': '11', 'Nova Scotia': '12', 'New Brunswick': '13',
  Quebec: '24', Ontario: '35', Manitoba: '46', Saskatchewan: '47', Alberta: '48', 'British Columbia': '59', Yukon: '60',
  'Northwest Territories': '61', Nunavut: '62',
};

// CIV-5504: coverage-grid.yml's US step reads each state's 2020 census blocks from here (CIV-5349 removed it as unused).
export const tigerBlocksUrl = fips => `https://www2.census.gov/geo/tiger/TIGER2020/TABBLOCK20/tl_2020_${fips}_tabblock20.zip`;
export const stateFips = name => US_STATE_FIPS[name === 'Washington DC' ? 'District of Columbia' : name];

/** A dBASE III table as rows of trimmed strings (TIGER/Line .dbf files; no memo fields). */
export function readDbf(buf) {
  const records = buf.readUInt32LE(4), headerLen = buf.readUInt16LE(8), recordLen = buf.readUInt16LE(10);
  const fields = [];
  for (let off = 32; buf[off] !== 0x0d; off += 32) {
    fields.push({ name: buf.toString('latin1', off, off + 11).replace(/\0.*$/, ''), len: buf[off + 16] });
  }
  const rows = [];
  for (let i = 0; i < records; i++) {
    let off = headerLen + i * recordLen;
    if (buf[off] === 0x2a) continue; // deleted
    off += 1;
    const row = {};
    for (const f of fields) { row[f.name] = buf.toString('latin1', off, off + f.len).trim(); off += f.len; }
    rows.push(row);
  }
  return rows;
}

/** One state's 2020 blocks with people in them, from its TABBLOCK20 zip (the .dbf alone: no geometry needed). */
export async function usBlockPoints(zipPath, area) {
  const { stdout } = await exec('unzip', ['-p', zipPath, '*.dbf'], { encoding: 'buffer', maxBuffer: 2 * 1024 ** 3 });
  return readDbf(stdout).flatMap(r => {
    const population = Number(r.POP20), lat = Number(r.INTPTLAT20), lon = Number(r.INTPTLON20);
    return population > 0 && Number.isFinite(lat) && Number.isFinite(lon) ? [{ id: r.GEOID20, population, point: [lon, lat], area }] : [];
  });
}

/** Whole-text CSV records through Atlas's shared reader (parseCsvRecords): a quoted field may hold commas, doubled quotes and newlines (CIV-5850). */
export function csvRows(text) {
  return parseCsvRecords(text);
}

/** One CSV line into fields. */
export function csvFields(line) {
  return csvRows(line)[0] ?? [''];
}

/** The GeoSuite columns for one level: id, population, representative point (names vary: "DApop_2021", "DBpop2021"). */
export function geosuiteColumns(head, level) {
  const find = re => head.findIndex(h => re.test(h.trim()));
  return { id: find(new RegExp(`^${level}uid$`, 'i')), pop: find(new RegExp(`^${level}_?pop_?(20)?21$`, 'i')), lat: find(new RegExp(`^${level}_?rplat$`, 'i')), lon: find(new RegExp(`^${level}_?rplong$`, 'i')), pr: find(/^PRuid$/i) };
}

/** StatCan's 2021 dissemination block layer (digital boundary file, ArcGIS REST): each block's representative point. */
export const DB_POINTS_URL = 'https://geo.statcan.gc.ca/geo_wa/rest/services/2021/Digital_boundary_files/MapServer/13/query';

/**
 * EPSG:3347 (NAD83 / Statistics Canada Lambert: conformal conic, parallels 49 and 77, origin 63.390675 N 91.866667 W,
 * false easting 6,200,000, northing 3,000,000, GRS80) to [lon, lat]. Snyder's inverse, iterated for latitude.
 */
export function statcanLambertToLonLat(x, y) {
  const a = 6378137, f = 1 / 298.257222101, e = Math.sqrt(2 * f - f * f), rad = Math.PI / 180;
  const m = p => Math.cos(p) / Math.sqrt(1 - e * e * Math.sin(p) ** 2);
  const t = p => Math.tan(Math.PI / 4 - p / 2) / ((1 - e * Math.sin(p)) / (1 + e * Math.sin(p))) ** (e / 2);
  const p1 = 49 * rad, p2 = 77 * rad, p0 = 63.390675 * rad, l0 = -91.86666666666666 * rad;
  const n = (Math.log(m(p1)) - Math.log(m(p2))) / (Math.log(t(p1)) - Math.log(t(p2)));
  const F = m(p1) / (n * t(p1) ** n), r0 = a * F * t(p0) ** n;
  const dx = x - 6200000, dy = r0 - (y - 3000000);
  const r = Math.sign(n) * Math.hypot(dx, dy), theta = Math.atan2(dx, dy);
  const tt = (r / (a * F)) ** (1 / n);
  let lat = Math.PI / 2 - 2 * Math.atan(tt);
  for (let i = 0; i < 10; i++) lat = Math.PI / 2 - 2 * Math.atan(tt * ((1 - e * Math.sin(lat)) / (1 + e * Math.sin(lat))) ** (e / 2));
  return [(theta / n + l0) / rad, lat / rad];
}

/** Each block's representative point [lon, lat] by DBUID, for one province, paged from StatCan's block layer. */
export async function dbRepresentativePoints(code, { fetchImpl = fetch, page = 5000 } = {}) {
  const points = new Map();
  for (let offset = 0; ; offset += page) {
    const url = new URL(DB_POINTS_URL);
    for (const [k, v] of Object.entries({ where: `PRUID='${code}'`, outFields: 'DBUID,DBRPLAMX,DBRPLAMY', returnGeometry: 'false', orderByFields: 'DBUID', resultOffset: String(offset), resultRecordCount: String(page), f: 'json' })) url.searchParams.set(k, v);
    let body;
    for (let attempt = 0; ; attempt++) {
      try {
        const res = await fetchImpl(url, { headers: { 'User-Agent': 'Atlas coverage study (github.com/Transit-Atlas/Atlas)' } });
        if (!res.ok) throw new Error(`${res.status} ${url}`);
        body = await res.json(); if (body.error) throw new Error(JSON.stringify(body.error)); break;
      } catch (error) { if (attempt >= 4) throw error; await new Promise(done => setTimeout(done, 5000 * 2 ** attempt)); }
    }
    for (const { attributes: at } of body.features ?? []) {
      if (Number.isFinite(at.DBRPLAMX) && Number.isFinite(at.DBRPLAMY)) points.set(String(at.DBUID), statcanLambertToLonLat(at.DBRPLAMX, at.DBRPLAMY));
    }
    if (!body.exceededTransferLimit && (body.features ?? []).length < page) break;
  }
  return points;
}

/** One province's 2021 dissemination blocks with people in them (else areas), from the GeoSuite package zip. */
export async function caBlockPoints(zipPath, province, { blockPoints = dbRepresentativePoints } = {}) {
  const code = PRUID[province];
  if (!code) throw new Error(`No StatCan code for ${province}`);
  const read = async member => (await exec('unzip', ['-p', zipPath, member], { encoding: 'latin1', maxBuffer: 2 * 1024 ** 3 })).stdout;
  const parse = (text, level) => {
    const [head = [], ...lines] = csvRows(text);
    return { lines, head, col: geosuiteColumns(head, level) };
  };
  const inProvince = (v, col) => (col.pr >= 0 ? v[col.pr] === code : String(v[col.id]).startsWith(code));
  const db = parse(await read('*/DB.csv').catch(() => ''), 'DB');
  if (blockPoints && db.col.id >= 0 && db.col.pop >= 0) {
    let inside = null;
    try { inside = await blockPoints(code); } catch (error) { console.error(`StatCan block points unavailable (${error.message}); using dissemination areas`); }
    if (inside?.size) {
      let missing = 0;
      const points = db.lines.flatMap(line => {
        const v = line; const population = Number(v[db.col.pop]);
        if (!inProvince(v, db.col) || !(population > 0)) return [];
        const point = inside.get(String(v[db.col.id]));
        if (!point) { missing++; return []; }
        return [{ id: v[db.col.id], population, point, area: province }];
      });
      // Every populated block must have a point; otherwise the province total would quietly shrink.
      if (missing) throw new Error(`${missing} populated ${province} blocks have no point in StatCan's block layer`);
      if (points.length) return { level: 'dissemination block', points };
    }
  }
  let level = 'DB', table = db;
  if ([table.col.id, table.col.pop, table.col.lat, table.col.lon].some(i => i < 0)) {
    console.error(`GeoSuite DB.csv has no usable id/population/point columns (header: ${table.head.join(', ') || 'none'}); using DA.csv`);
    level = 'DA'; table = parse(await read('*/DA.csv'), 'DA');
  }
  const { lines, head, col } = table;
  if ([col.id, col.pop, col.lat, col.lon].some(i => i < 0)) throw new Error(`GeoSuite ${level}.csv columns not found; header: ${head.join(', ')}`);
  const points = lines.flatMap(line => {
    const v = line;
    const population = Number(v[col.pop]), la = Number(v[col.lat]), lo = Number(v[col.lon]);
    return inProvince(v, col) && population > 0 && Number.isFinite(la) && Number.isFinite(lo) ? [{ id: v[col.id], population, point: [lo, la], area: province }] : [];
  });
  if (!points.length) throw new Error(`No ${level} rows with people for ${province} (PRUID ${code}); header: ${head.join(', ')}; first row: ${lines[0]}`);
  return { level: level === 'DB' ? 'dissemination block' : 'dissemination area', points };
}
