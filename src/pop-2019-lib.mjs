// CIV-5482: small pure pieces of the population study, shared by pop-2019-zip.ts, the workflow and the tests.
import { PRUID, stateFips } from './population.mjs';

const utc = d => Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6));
const ymd = t => new Date(t).toISOString().slice(0, 10).replace(/-/g, '');

/**
 * The day to read a 2019 zip at (YYYYMMDD): refDate when the zip's calendar covers it; else the first weekday in the
 * span (the catalog's fallSpan, 1 Sep-30 Nov 2019) whose whole Mon-Fri week lies inside the calendar, since the
 * pipeline reads the week of ATLAS_RUN_AT and a part week would read short. Null when there is none.
 */
export function fallReadDay(range, refDate, span) {
  if (!range) return null;
  if (range.start <= refDate && refDate <= range.end) return refDate;
  for (let t = utc(span.start); t <= utc(span.end); t += 864e5) {
    const dow = new Date(t).getUTCDay();
    if (dow < 1 || dow > 5) continue;
    const mon = ymd(t - (dow - 1) * 864e5), fri = ymd(t + (5 - dow) * 864e5);
    if (range.start <= mon && fri <= range.end) return ymd(t);
  }
  return null;
}

/**
 * Study-only pipeline settings for the 2019 read, applied to the runner's copy of public/data/index.json (never to
 * config/agencies/*.json, so the map's configs are untouched). Returns what changed, for source.json.
 *
 * Supplemental feeds, so both years read the same feeds (like for like): each of today's supplementalFeedUrls is looked
 * up in the catalog's supplemental2019, keyed by today's URL:
 *   { url }        its fall-2019 copy: today's URL is swapped for it everywhere the agency's settings name it
 *                  (supplementalFeedUrls, nextServiceDatesFeedUrls, supplementalIdPrefixes...), so the pipeline merges
 *                  it exactly as it merges today's feed, read at the same day as the main 2019 zip ("merged");
 *   { inMainFeed } the 2019 main zip already carries that service (the feed was split later), so it is dropped from the
 *                  2019 read only ("inMainFeed");
 *   absent         no fall-2019 copy found: dropped from the 2019 read ("leftOut") and flagged in the summary as not
 *                  like for like (today's read still has it). The test requires an entry for every supplemental feed of
 *                  a catalog agency, so this only happens for a feed added to an agency after the catalog was checked.
 * The catalog's pipelineOverrides may also drop settings that only fit today's feed ({ drop: [key] }) or add entries
 * the 2019 feed needs ({ add: { key: [entry] } }, appended to today's list).
 */
export function applyPipelineOverrides(agency, overrides = {}, supplemental2019 = {}) {
  const changed = { dropped: [], added: {}, supplemental: [] };
  for (const url of agency.supplementalFeedUrls ?? []) {
    const then = supplemental2019[url];
    if (then?.url) {
      renameUrl(agency, url, then.url);
      changed.supplemental.push({ url, how: 'merged', url2019: then.url, ...(then.dataset ? { dataset: then.dataset } : {}) });
    } else {
      agency.supplementalFeedUrls = agency.supplementalFeedUrls.filter(u => u !== url);
      changed.supplemental.push({ url, how: then?.inMainFeed ? 'inMainFeed' : 'leftOut' });
    }
  }
  if (Array.isArray(agency.supplementalFeedUrls) && !agency.supplementalFeedUrls.length) delete agency.supplementalFeedUrls;
  for (const key of overrides.drop ?? []) {
    if (agency[key] == null) continue;
    delete agency[key];
    changed.dropped.push(key);
  }
  for (const [key, entries] of Object.entries(overrides.add ?? {})) {
    agency[key] = [...(Array.isArray(agency[key]) ? agency[key] : []), ...entries];
    changed.added[key] = entries;
  }
  return changed;
}

/** Swap one feed URL for another in every top-level setting that names it (a list entry or an object key). */
function renameUrl(agency, from, to) {
  for (const [key, v] of Object.entries(agency)) {
    if (Array.isArray(v)) agency[key] = v.map(x => (x === from ? to : x));
    else if (v && typeof v === 'object' && Object.hasOwn(v, from)) agency[key] = Object.fromEntries(Object.entries(v).map(([k, x]) => [k === from ? to : k, x]));
  }
}

// openstreetmap.fr files US states under the Census Bureau's four regions (Census Regions and Divisions of the United
// States), and has a file for only some states; a state without one is read from its region's file (the area job clips
// every extract to its stops' box anyway).
const US_REGION = {
  'us-northeast': ['Connecticut', 'Maine', 'Massachusetts', 'New Hampshire', 'New Jersey', 'New York', 'Pennsylvania', 'Rhode Island', 'Vermont'],
  'us-midwest': ['Illinois', 'Indiana', 'Iowa', 'Kansas', 'Michigan', 'Minnesota', 'Missouri', 'Nebraska', 'North Dakota', 'Ohio', 'South Dakota', 'Wisconsin'],
  'us-south': ['Alabama', 'Arkansas', 'Delaware', 'District of Columbia', 'Florida', 'Georgia', 'Kentucky', 'Louisiana', 'Maryland', 'Mississippi', 'North Carolina', 'Oklahoma', 'South Carolina', 'Tennessee', 'Texas', 'Virginia', 'West Virginia'],
  'us-west': ['Alaska', 'Arizona', 'California', 'Colorado', 'Hawaii', 'Idaho', 'Montana', 'Nevada', 'New Mexico', 'Oregon', 'Utah', 'Washington', 'Wyoming'],
};
export const usRegionOf = area => Object.keys(US_REGION).find(r => US_REGION[r].includes(area)) ?? null;

/**
 * The OSM extracts to try for an area, in order: Geofabrik, then openstreetmap.fr (Canada: the province's file, as
 * coverage-grid.yml; US: the state's file, then its Census region's file).
 */
export function osmSources(area) {
  const slug = area.toLowerCase().replace(/ /g, '-'), under = slug.replace(/-/g, '_');
  const FR = 'https://download.openstreetmap.fr/extracts/north-america';
  if (PRUID[area] != null) return [`https://download.geofabrik.de/north-america/canada/${slug}/${slug}-latest.osm.pbf`, `${FR}/canada/${under}-latest.osm.pbf`];
  if (!stateFips(area)) throw new Error(`${area} is not a US state or Canadian province`);
  const region = usRegionOf(area);
  if (!region) throw new Error(`${area} has no Census region in pop-2019-lib.mjs`);
  return [`https://download.geofabrik.de/north-america/us/${slug}-latest.osm.pbf`, `${FR}/${region}/${under}-latest.osm.pbf`, `${FR}/${region}-latest.osm.pbf`];
}

// CLI for the workflow's process job: apply the study-only settings to the runner's index copy and record them.
//   node src/pop-2019-lib.mjs --apply-overrides <slug> <public/data/index.json> <slug.source.json>
if (import.meta.url === `file://${process.argv[1]}` && process.argv[2] === '--apply-overrides') {
  const { readFile, writeFile } = await import('node:fs/promises');
  const [slug, indexPath, sourcePath] = process.argv.slice(3);
  const catalog = JSON.parse(await readFile(new URL('../catalog/pop-2019-feeds.json', import.meta.url), 'utf8'));
  const index = JSON.parse(await readFile(indexPath, 'utf8'));
  const agency = index.agencies.find(a => a.slug === slug);
  if (!agency) throw new Error(`${slug} is not in ${indexPath}`);
  const overrides = catalog.feeds[slug]?.pipelineOverrides ?? {};
  const changed = applyPipelineOverrides(agency, overrides, catalog.feeds[slug]?.supplemental2019 ?? {});
  await writeFile(indexPath, JSON.stringify(index));
  const src = JSON.parse(await readFile(sourcePath, 'utf8'));
  await writeFile(sourcePath, `${JSON.stringify({ ...src, studySettings: { dropped: changed.dropped, added: changed.added, ...(overrides.why ? { why: overrides.why } : {}) }, supplemental: changed.supplemental.map(sp => ({ ...sp, ...(src.supplemental2019?.find(d => d.url === sp.url2019) ?? {}), url: sp.url })), supplementalLeftOut: changed.supplemental.some(sp => sp.how === 'leftOut') }, null, 2)}\n`);
  console.log(`${slug}: study-only settings for the 2019 read: dropped [${changed.dropped.join(', ')}], added [${Object.entries(changed.added).map(([k, v]) => `${k} x${v.length}`).join(', ')}], supplemental [${changed.supplemental.map(sp => `${sp.how}${sp.dataset ? ` ${sp.dataset}` : ''}`).join(', ')}]`);
}
