// CIV-5482: every area's pop-2019.json into one agency table and one area table (CSV) and summary.md. Counts only.
//   node src/pop-2019-summary.mjs --out <dir> <pop-2019.json>...
// An area run in latitude bands (part i/n) is added together here, only when every band is there once (bandProblems,
// as merge-grid.mjs): a missing band would read low, so that area is named as incomplete instead. Agencies left out
// (no fall-2019 zip, or the pipeline failed on it) and areas skipped (no agency with 2019 files) are named.
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { bandProblems } from './grid.mjs';

/** One report per area: an area's bands summed (people and blocks); counts that don't depend on the band kept once. */
export function mergeBands(reports) {
  const problems = bandProblems(reports.map(r => ({ area: r.area, part: r.part ?? null })));
  const byArea = new Map();
  for (const r of reports) (byArea.get(r.area) ?? byArea.set(r.area, []).get(r.area)).push(r);
  const merged = [], incomplete = [];
  for (const [area, list] of byArea) {
    const bad = problems.filter(p => p.startsWith(`${area} `));
    if (bad.length) { incomplete.push({ area, why: bad.join('; ') }); continue; }
    if (list.length === 1) { merged.push(list[0]); continue; }
    const add = (a, b) => ({ ...a, people: (a?.people ?? 0) + (b?.people ?? 0), blocks: (a?.blocks ?? 0) + (b?.blocks ?? 0) });
    const sorted = [...list].sort((a, b) => Number(String(a.part).split('/')[0]) - Number(String(b.part).split('/')[0]));
    const first = sorted[0];
    const agencies = first.agencies.map(a => {
      const parts = sorted.map(r => r.agencies.find(x => x.slug === a.slug));
      return { ...a, 2019: parts.reduce((s, p) => add(s, p?.[2019]), { ...a[2019], people: 0, blocks: 0 }), now: parts.reduce((s, p) => add(s, p?.now), { ...a.now, people: 0, blocks: 0 }) };
    });
    const totals = sorted.filter(r => r.area_total);
    merged.push({
      ...first, part: null, parts: sorted.length, agencies,
      area_total: totals.length ? { 2019: totals.reduce((s, r) => add(s, r.area_total[2019]), { people: 0, blocks: 0 }), now: totals.reduce((s, r) => add(s, r.area_total.now), { people: 0, blocks: 0 }) } : null,
      population: { ...first.population, areaPeople: sorted.reduce((s, r) => s + (r.population?.areaPeople ?? 0), 0) },
    });
  }
  return { merged, incomplete };
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const i = process.argv.indexOf('--out');
  const out = resolve(process.argv[i + 1]);
  const files = process.argv.slice(2).filter((_, k) => k !== i - 2 && k !== i - 1);
  const { merged: reports, incomplete } = mergeBands(await Promise.all(files.map(async f => JSON.parse(await readFile(f, 'utf8')))));
  const change = (a, b) => (a ? ((b - a) / a * 100).toFixed(1) : '');
  const agencyRows = [['area', 'agency', 'source', 'read_2019', 'outside_fall', 'study_settings', 'routes_at_15_2019', 'routes_at_15_now', 'people_2019', 'people_now', 'change_pct']];
  const areaRows = [['area', 'area_people', 'people_2019', 'people_now', 'change_pct']];
  const leftOut = [], skipped = [];
  // Supplemental feeds (pop-2019-lib.mjs applyPipelineOverrides): merged from a fall-2019 copy, already in the 2019 main
  // zip, or left out of 2019 only (the one case that isn't like for like).
  const SUPP = { merged: d => `2019 supplemental merged (${d ?? 'catalog copy'})`, inMainFeed: () => 'supplemental in 2019 main zip', leftOut: () => 'no 2019 supplemental: not like for like' };
  const settings = s => [...(s?.studySettings?.dropped ?? []).filter(k => k !== 'supplementalFeedUrls').map(k => `dropped ${k}`), ...Object.entries(s?.studySettings?.added ?? {}).map(([k, v]) => `added ${v.length} ${k}`), ...(s?.supplemental ?? []).map(sp => SUPP[sp.how]?.(sp.dataset) ?? sp.how), ...(!s?.supplemental && s?.supplementalLeftOut ? ['no supplemental feed'] : [])].join('; ');
  for (const r of reports.sort((a, b) => a.area.localeCompare(b.area))) {
    for (const l of r.leftOut ?? []) leftOut.push([r.area, l.slug, l.why]);
    if (r.skipped) { skipped.push([r.area, r.skipped]); continue; }
    for (const a of r.agencies) agencyRows.push([r.area, a.slug, a.source?.source ?? '', a.source?.readAt ?? '', a.source?.outsideFall ? 'yes' : '', settings(a.source), a[2019].routesAt15, a.now.routesAt15, a[2019].people, a.now.people, change(a[2019].people, a.now.people)]);
    areaRows.push([r.area, r.population?.areaPeople ?? '', r.area_total[2019].people, r.area_total.now.people, change(r.area_total[2019].people, r.area_total.now.people)]);
  }
  const csv = rows => `${rows.map(row => row.map(v => (/[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v)).join(',')).join('\n')}\n`;
  await mkdir(out, { recursive: true });
  await writeFile(resolve(out, 'agencies.csv'), csv(agencyRows));
  await writeFile(resolve(out, 'areas.csv'), csv(areaRows));
  const d = reports.find(r => r.definition)?.definition;
  await writeFile(resolve(out, 'summary.md'), [
    '# CIV-5482: people near weekday every-15 service, fall 2019 and now', '',
    d ? `People within a ${d.walkMinutes}-minute walk (${d.walkMetres} m on streets at ${d.walkingSpeedMps} m/s) of stops with weekday service every ${d.frequentMinutes} minutes or better across ${d.window.key} (${d.window.startMin / 60}:00-${d.window.endMin / 60}:00, rule ${d.rule}), on today's population and walking network. The earlier coverage study counted from 6 AM, so its figures differ.` : '', '',
    `${areaRows.length - 1} areas, ${agencyRows.length - 1} agencies. Agency rows count people near that agency's own stops; area rows count all its agencies' stops together (routes never added up).`, '',
    ...(leftOut.length ? ['## Left out', '', ...leftOut.map(([a, s, why]) => `- ${s} (${a}): ${why}`), ''] : []),
    ...(skipped.length ? ['## Areas skipped', '', ...skipped.map(([a, why]) => `- ${a}: ${why}`), ''] : []),
    ...(incomplete.length ? ['## Areas not merged (a band missing or doubled)', '', ...incomplete.map(({ area, why }) => `- ${area}: ${why}`), ''] : []),
  ].join('\n'));
  console.log(`${agencyRows.length - 1} agencies, ${areaRows.length - 1} areas, ${leftOut.length} left out, ${skipped.length} skipped, ${incomplete.length} incomplete -> ${out}`);
}
