// Population points for the US + Canada grid (CIV-3110): the finest census unit each country publishes with a population
// and an inside point, so a 200 m ring means something.
// - United States: 2020 Census blocks, TIGER/Line TABBLOCK20 (POP20, INTPTLAT20/INTPTLON20), one zip per state, public domain.
// - Canada: 2021 Census dissemination blocks from the GeoSuite 2021 data package (92-150-X, DB.csv: DBpop_2021, DBrplat,
//   DBrplong), Open Government Licence - Canada (attribution). Falls back to dissemination areas (DA.csv) if the package
//   has no DB file (to confirm on the first cloud run; prepare-statcan.mjs read DA.csv in September).
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { US_STATE_FIPS } from './bundles.mjs';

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

/** One province's 2021 dissemination blocks (else areas) with people in them, from the GeoSuite package zip. */
export async function caBlockPoints(zipPath, province) {
  const code = PRUID[province];
  if (!code) throw new Error(`No StatCan code for ${province}`);
  const read = async member => (await exec('unzip', ['-p', zipPath, member], { maxBuffer: 2 * 1024 ** 3 })).stdout;
  let level = 'DB', text = await read('*/DB.csv').catch(() => '');
  if (!text.trim()) { level = 'DA'; text = await read('*/DA.csv'); }
  const lines = text.trim().split(/\r?\n/);
  const head = lines.shift().replaceAll('"', '').split(',');
  const col = name => head.findIndex(h => h.toLowerCase() === name.toLowerCase());
  const [id, pop, lat, lon, pr] = [`${level}uid`, `${level}pop_2021`, `${level}rplat`, `${level}rplong`, 'PRuid'].map(col);
  return {
    level: level === 'DB' ? 'dissemination block' : 'dissemination area',
    points: lines.flatMap(line => {
      const v = line.replaceAll('"', '').split(',');
      const population = Number(v[pop]), la = Number(v[lat]), lo = Number(v[lon]);
      const inProvince = pr >= 0 ? v[pr] === code : String(v[id]).startsWith(code);
      return inProvince && population > 0 && Number.isFinite(la) && Number.isFinite(lo) ? [{ id: v[id], population, point: [lo, la], area: province }] : [];
    }),
  };
}
