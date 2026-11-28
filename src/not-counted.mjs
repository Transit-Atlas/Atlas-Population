// The agencies the US + Canada grid counts and the ones it lists by name as not counted (CIV-3110, Ryan's pick E1).
// Read from Atlas's agency index (built from config/agencies at run time), so it reflects whatever the hidden-agency
// check (CIV-3238) has made public by then. Usage:
//   node src/not-counted.mjs --index ../../../public/data/index.json --out output/grid/agencies
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { countedAndNot } from './grid.mjs';

const arg = name => { const i = process.argv.indexOf(`--${name}`); return i === -1 ? undefined : process.argv[i + 1]; };
const index = JSON.parse(await readFile(arg('index') ?? '../../../public/data/index.json', 'utf8'));
const out = resolve(arg('out') ?? 'output/grid/agencies');
const { counted, notCounted } = countedAndNot(index.agencies);
// Agencies not in Atlas at all (CIV-2237's leftovers), listed by name too; one already in the index drops out.
const missing = JSON.parse(await readFile(new URL('../catalog/not-in-atlas.json', import.meta.url), 'utf8'));
const inIndex = new Set(index.agencies.map(a => a.name.toLowerCase()));
const notInAtlas = missing.agencies.filter(a => !inIndex.has(a.name.toLowerCase()));
await mkdir(out, { recursive: true });
await writeFile(resolve(out, 'agencies.json'), JSON.stringify({ generatedAt: new Date().toISOString(), counted, notCounted, notInAtlas, notInAtlasCheckedOn: missing.checkedOn }, null, 2));
const by = (rows, key) => rows.reduce((m, r) => ((m[r[key]] ??= []).push(r), m), {});
const md = ['# Agencies not counted', '', `Counted: ${counted.length} publicly shown agencies. Not counted: ${notCounted.length} in Atlas but not shown publicly, and ${notInAtlas.length} not in Atlas at all, listed by name below. Totals read "at least".`, ''];
for (const [country, rows] of Object.entries(by(notCounted, 'country'))) {
  md.push(`## ${country} (${rows.length})`, '');
  for (const [region, list] of Object.entries(by(rows, 'region'))) md.push(`- **${region}:** ${list.map(a => `${a.name} (${a.reason})`).join('; ')}`);
  md.push('');
}
md.push(`## Not in Atlas (${notInAtlas.length}, checked ${missing.checkedOn})`, '');
for (const [region, list] of Object.entries(by(notInAtlas, 'region'))) md.push(`- **${region}:** ${list.map(a => `${a.name} (${a.reason})`).join('; ')}`);
md.push('');
await writeFile(resolve(out, 'not-counted.md'), md.join('\n'));
console.log(JSON.stringify({ counted: counted.length, notCounted: notCounted.length, notInAtlas: notInAtlas.length, byCountry: Object.fromEntries(Object.entries(by(notCounted, 'country')).map(([k, v]) => [k, v.length])) }));
