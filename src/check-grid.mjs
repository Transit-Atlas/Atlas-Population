// Does an area's grid.json hold a whole, sensible result? Prints pass or fail and no figures, because the run's log is
// public (CIV-5836). Usage: node src/check-grid.mjs <grid.json>
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

/** What is wrong with a grid report, in words that name no figure. Empty when nothing is. */
export function gridProblems({ provenance, areas }) {
  const wrong = [];
  const { distancesMetres, tiers, periods, days } = provenance.definition;
  if (!(provenance.population.total > 0)) wrong.push('no people were read');
  if (!provenance.atlas.agencies.length) wrong.push('no agencies were read');
  if (!Object.keys(areas).length) wrong.push('no area came out');
  for (const [name, { population, rows }] of Object.entries(areas)) {
    if (rows.length !== tiers.length * periods.length * days.length) wrong.push(`${name}: rows are missing`);
    if (rows.some(r => distancesMetres.some(m => !(r.within[m] >= 0 && r.within[m] <= population)))) wrong.push(`${name}: a count is missing or above the area's people`);
    if (rows.some(r => distancesMetres.some((m, i) => i > 0 && r.within[m] < r.within[distancesMetres[i - 1]]))) wrong.push(`${name}: a longer walk reaches fewer people`);
    if (rows.every(r => distancesMetres.every(m => !r.within[m]))) wrong.push(`${name}: nobody is near any stop`);
  }
  return wrong;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const wrong = gridProblems(JSON.parse(await readFile(process.argv[2], 'utf8')));
  if (wrong.length) { console.error(`::error::The result is wrong: ${wrong.join('; ')}.`); process.exit(1); }
  console.log('The result passes: every row is there and makes sense.');
}
