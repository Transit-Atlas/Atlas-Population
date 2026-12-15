// Merge the per-area grids into state/province and country tables (CIV-3110). Usage:
//   node src/merge-grid.mjs --out merged <grid.json ...> [--agencies output/grid/agencies/agencies.json]
// Writes grid-areas.csv, grid-countries.csv and summary.md. Every total reads "at least": Atlas counts only the agencies
// it shows publicly, and the agencies it doesn't count are listed by name.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { bandProblems, gridCsv } from './grid.mjs';

const args = process.argv.slice(2);
const take = name => { const i = args.indexOf(`--${name}`); if (i === -1) return undefined; const v = args[i + 1]; args.splice(i, 2); return v; };
const out = resolve(take('out') ?? 'merged');
const agenciesPath = take('agencies');
const grids = await Promise.all(args.map(async f => JSON.parse(await readFile(f, 'utf8'))));

const areas = {}, countries = {}, provenance = [];
for (const { provenance: p, areas: a } of grids) {
  provenance.push({ area: p.area, part: p.part ?? null, country: p.country, population: p.population, agencies: p.atlas.agencies.map(x => x.slug), generatedAt: p.generatedAt });
  for (const [name, row] of Object.entries(a)) {
    // CIV-3293: an area run in parts (California) adds its parts' people and counts together.
    const prev = areas[name];
    if (prev) { prev.population += row.population; row.rows.forEach((r, i) => { for (const k of Object.keys(r.within)) prev.rows[i].within[k] += r.within[k]; }); }
    else areas[name] = structuredClone(row);
    const c = (countries[p.country] ??= { population: 0, rows: row.rows.map(r => ({ ...r, within: Object.fromEntries(Object.keys(r.within).map(k => [k, 0])) })) });
    c.population += row.population;
    row.rows.forEach((r, i) => { for (const k of Object.keys(r.within)) c.rows[i].within[k] += r.within[k]; });
  }
}
// An area run in bands is merged only when every band is there once: a failed band would make it read low, silently.
const problems = bandProblems(provenance);
if (problems.length) {
  console.error(`Not merged: ${problems.join('; ')}. Rerun the missing band (or drop the extra copy), then merge again.`);
  process.exit(1);
}
const distances = Object.keys(grids[0]?.areas ? Object.values(grids[0].areas)[0].rows[0].within : {}).map(Number);
await mkdir(out, { recursive: true });
await writeFile(resolve(out, 'grid-areas.csv'), gridCsv(areas, distances));
await writeFile(resolve(out, 'grid-countries.csv'), gridCsv(countries, distances));
const agencies = agenciesPath ? JSON.parse(await readFile(agenciesPath, 'utf8')) : null;
const pct = (n, d) => (d ? (n / d * 100).toFixed(1) : '0.0');
const def = grids[0]?.provenance.definition;
const md = ['# Coverage grid (CIV-3110)', '', `People within ${distances.join(', ')} m walking distance of a stop with service at each tier or better. "At least": only agencies Atlas shows publicly are counted${agencies ? ` (${agencies.counted.length}); ${agencies.notCounted.length} in Atlas but not shown publicly and ${agencies.notInAtlas?.length ?? 0} not in Atlas at all are not counted, listed in not-counted.md` : ''}.`, ''];
if (def) md.push(`Tiers ${def.tiers.join(', ')} min; periods ${def.periods.join(', ')}; days ${def.days.join(', ')}. Rule: ${def.rule}. ${def.combine}.`, '');
md.push('| Country | People | Day | Period | Tier | ' + distances.map(m => `Within ${m} m`).join(' | ') + ' |', '|---|---:|---|---|---:|' + distances.map(() => '---:').join('|') + '|');
for (const [name, c] of Object.entries(countries)) for (const r of c.rows.filter(r => r.day === 'Weekday' && r.period === 'midday')) {
  md.push(`| ${name} | ${c.population.toLocaleString('en-US')} | ${r.day} | ${r.period} | ${r.tier} | ` + distances.map(m => `at least ${r.within[m].toLocaleString('en-US')} (${pct(r.within[m], c.population)}%)`).join(' | ') + ' |');
}
md.push('', `Areas merged: ${provenance.length}. Full table: grid-areas.csv and grid-countries.csv.`);
await writeFile(resolve(out, 'summary.md'), md.join('\n') + '\n');
await writeFile(resolve(out, 'provenance.json'), JSON.stringify({ generatedAt: new Date().toISOString(), areas: provenance, definition: def ?? null }, null, 2));
console.log(JSON.stringify({ areas: provenance.length, countries: Object.fromEntries(Object.entries(countries).map(([k, v]) => [k, v.population])) }));
