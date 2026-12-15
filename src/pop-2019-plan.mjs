// CIV-5482: the workflow's job lists. smoke = the catalog's smoke agencies; full = every agency in the catalog; areas = only the agencies of the catalog's rerunAreas (a rerun of those areas, merged
// with the full run's other rows).
//   node src/pop-2019-plan.mjs --mode smoke|full|areas --index public/data/index.json
// Prints { agencies: [slug], areas: [{ area, part, agencies: "a,b" }] }. An area in the catalog's splitAreas runs as
// one job per latitude band of its people (part "i/n"; the summary adds the bands together), as the CIV-3110 grid did.
// Each agency's 2019 zip is found at run time by pop-2019-zip.ts; one with none is left out and named, not failed.
import { readFile } from 'node:fs/promises';
import { stateFips, PRUID } from './population.mjs';

export function planPop2019(catalog, index, mode) {
  const areaOf = a => (a.region === 'Newfoundland' ? 'Newfoundland and Labrador' : a.region);
  let slugs = mode === 'smoke' ? catalog.smoke : Object.keys(catalog.feeds).sort();
  if (mode === 'areas') slugs = slugs.filter(s => { const a = index.agencies.find(x => x.slug === s); return a && catalog.rerunAreas.includes(areaOf(a)); });
  for (const s of slugs) if (!catalog.feeds[s]) throw new Error(`${s} is not in the catalog`);
  const byArea = new Map();
  for (const slug of slugs) {
    const agency = index.agencies.find(a => a.slug === slug);
    if (!agency) throw new Error(`${slug} is not in Atlas's agency index`);
    const area = areaOf(agency);
    if (!PRUID[area] && !stateFips(area)) throw new Error(`${slug}: region ${agency.region} is not a US state or Canadian province`);
    for (const a of [area, ...(catalog.alsoInAreas?.[slug] ?? [])]) (byArea.get(a) ?? byArea.set(a, []).get(a)).push(slug);
  }
  const split = catalog.splitAreas ?? {};
  const areas = [...byArea].sort(([a], [b]) => a.localeCompare(b)).flatMap(([area, list]) => {
    const n = split[area];
    return n > 1 ? Array.from({ length: n }, (_, k) => ({ area, part: `${k + 1}/${n}`, agencies: list.join(',') })) : [{ area, part: '', agencies: list.join(',') }];
  });
  return { agencies: slugs, areas };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const arg = name => { const i = process.argv.indexOf(`--${name}`); return i === -1 ? undefined : process.argv[i + 1]; };
  const mode = arg('mode');
  if (!['smoke', 'full', 'areas'].includes(mode)) throw new Error('--mode smoke|full|areas');
  const catalog = JSON.parse(await readFile(new URL('../catalog/pop-2019-feeds.json', import.meta.url), 'utf8'));
  const plan = planPop2019(catalog, JSON.parse(await readFile(arg('index'), 'utf8')), mode);
  console.log(JSON.stringify(plan));
}
