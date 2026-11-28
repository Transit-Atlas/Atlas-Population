// Population points for the US + Canada grid (CIV-3110): the finest census unit each country publishes with a population
// and an inside point, so a 200 m ring means something.
// - United States: 2020 Census blocks, TIGER/Line TABBLOCK20 (POP20, INTPTLAT20/INTPTLON20), one zip per state, public domain.
// - Canada: 2021 Census dissemination blocks from the GeoSuite 2021 data package (92-150-X, DB.csv: DBpop_2021, DBrplat,
//   DBrplong), Open Government Licence - Canada (attribution). GeoSuite's DB.csv has block population but no point
//   (smoke run 46196913525), so each block's inside point comes from StatCan's 2021 dissemination block boundary file
//   (ldb_000b21a_e, cartographic, Shapefile) when given. Without it, dissemination areas (DA.csv, one point each).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { US_STATE_FIPS } from './bundles.mjs';
import { populationAreas } from './coverage.mjs';

const exec = promisify(execFile);

/** StatCan province and territory codes (PRUID), from the Standard Geographical Classification. */
export const PRUID = {
  'Newfoundland and Labrador': '10', Newfoundland: '10', 'Prince Edward Island': '11', 'Nova Scotia': '12', 'New Brunswick': '13',
  Quebec: '24', Ontario: '35', Manitoba: '46', Saskatchewan: '47', Alberta: '48', 'British Columbia': '59', Yukon: '60',
  'Northwest Territories': '61', Nunavut: '62',
};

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

/** One CSV line into fields (quoted fields may hold commas). */
export function csvFields(line) {
  const out = []; let cur = '', quoted = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (quoted) { if (c === '"' && line[i + 1] === '"') { cur += '"'; i++; } else if (c === '"') quoted = false; else cur += c; }
    else if (c === '"') quoted = true; else if (c === ',') { out.push(cur); cur = ''; } else cur += c;
  }
  out.push(cur); return out;
}

/** The GeoSuite columns for one level: id, population, representative point (names vary: "DApop_2021", "DBpop2021"). */
export function geosuiteColumns(head, level) {
  const find = re => head.findIndex(h => re.test(h.trim()));
  return { id: find(new RegExp(`^${level}uid$`, 'i')), pop: find(new RegExp(`^${level}_?pop_?(20)?21$`, 'i')), lat: find(new RegExp(`^${level}_?rplat$`, 'i')), lon: find(new RegExp(`^${level}_?rplong$`, 'i')), pr: find(/^PRuid$/i) };
}

/** StatCan's 2021 dissemination block boundary file (cartographic, Shapefile, English). */
export const DB_BOUNDARY_URL = 'https://www12.statcan.gc.ca/census-recensement/2021/geo/sip-pis/boundary-limites/files-fichiers/ldb_000b21a_e.zip';

/** Each block's inside point (lon, lat) by DBUID, for one province, from the boundary zip (needs GDAL's ogr2ogr). */
export async function dbInsidePoints(boundaryZip, code, ogr2ogr = 'ogr2ogr') {
  const { stdout } = await exec(ogr2ogr, ['-f', 'GeoJSONSeq', '-t_srs', 'EPSG:4326', '-where', `PRUID='${code}'`, '-select', 'DBUID', '/vsistdout/', `/vsizip/${boundaryZip}`], { maxBuffer: 4 * 1024 ** 3 });
  const features = stdout.split('\n').flatMap(line => { const t = line.replace(/^\x1e/, '').trim(); if (!t) return []; try { return [JSON.parse(t)]; } catch { return []; } })
    .map(f => ({ ...f, properties: { id: String(f.properties.DBUID), population: 0 } }));
  // populationAreas gives each polygon's centroid, or a point inside it when the centroid falls outside.
  return new Map(populationAreas({ type: 'FeatureCollection', features }, 'population').map(a => [a.id, a.point]));
}

/** One province's 2021 dissemination blocks with people in them (else areas), from the GeoSuite package zip. */
export async function caBlockPoints(zipPath, province, { boundaryZip, ogr2ogr } = {}) {
  const code = PRUID[province];
  if (!code) throw new Error(`No StatCan code for ${province}`);
  const read = async member => (await exec('unzip', ['-p', zipPath, member], { encoding: 'latin1', maxBuffer: 2 * 1024 ** 3 })).stdout;
  const parse = (text, level) => {
    const lines = text.trim().split(/\r?\n/); const head = csvFields(lines.shift() ?? '');
    return { lines, head, col: geosuiteColumns(head, level) };
  };
  const inProvince = (v, col) => (col.pr >= 0 ? v[col.pr] === code : String(v[col.id]).startsWith(code));
  const db = parse(await read('*/DB.csv').catch(() => ''), 'DB');
  if (boundaryZip && db.col.id >= 0 && db.col.pop >= 0) {
    const inside = await dbInsidePoints(boundaryZip, code, ogr2ogr);
    let missing = 0;
    const points = db.lines.flatMap(line => {
      const v = csvFields(line); const population = Number(v[db.col.pop]);
      if (!inProvince(v, db.col) || !(population > 0)) return [];
      const point = inside.get(String(v[db.col.id]));
      if (!point) { missing++; return []; }
      return [{ id: v[db.col.id], population, point, area: province }];
    });
    // Every populated block must have a shape; otherwise the province total would quietly shrink.
    if (missing) throw new Error(`${missing} populated ${province} blocks have no shape in the boundary file`);
    if (points.length) return { level: 'dissemination block', points };
  }
  let level = 'DB', table = db;
  if ([table.col.id, table.col.pop, table.col.lat, table.col.lon].some(i => i < 0)) {
    console.error(`GeoSuite DB.csv has no usable id/population/point columns${boundaryZip ? '' : ' and no block boundary file was given'} (header: ${table.head.join(', ') || 'none'}); using DA.csv`);
    level = 'DA'; table = parse(await read('*/DA.csv'), 'DA');
  }
  const { lines, head, col } = table;
  if ([col.id, col.pop, col.lat, col.lon].some(i => i < 0)) throw new Error(`GeoSuite ${level}.csv columns not found; header: ${head.join(', ')}`);
  const points = lines.flatMap(line => {
    const v = csvFields(line);
    const population = Number(v[col.pop]), la = Number(v[col.lat]), lo = Number(v[col.lon]);
    return inProvince(v, col) && population > 0 && Number.isFinite(la) && Number.isFinite(lo) ? [{ id: v[col.id], population, point: [lo, la], area: province }] : [];
  });
  if (!points.length) throw new Error(`No ${level} rows with people for ${province} (PRUID ${code}); header: ${head.join(', ')}; first row: ${lines[0]}`);
  return { level: level === 'DB' ? 'dissemination block' : 'dissemination area', points };
}
