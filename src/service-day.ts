#!/usr/bin/env npx tsx
/**
 * CIV-5824 part C, read-only: has the service day got shorter since 2019? One agency, one History period a year.
 * Runs from scripts/research/coverage-grid/src inside an Atlas checkout, on Atlas's own GTFS reading and timetable.
 *
 *   tsx service-day.ts <slug> <out dir> [mdb feeds.json]
 *
 * Per year: the History period whose key is nearest 15 October, its archived zip, read at the sidecar's refDate week.
 * Per day type (Weekday, Saturday, Sunday) and route: trips, first start, last start, evening, late and overnight starts.
 * A year with no archived zip is named as missing, never filled from elsewhere. Uses only list and get.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { ALL_DAYS } from '../../../../shared/rules/days.js';
import { PERIOD_MINUTES } from '../../../../shared/rules/periods.js';
import { dayFirstStartOf, dayStartsOf, serviceAmountsOf, splitTimetable, startsMayBeNightTail } from '../../../../shared/timetable.js';
import { getActiveServiceIds } from '../../../../pipeline/activeServiceIds.js';
import { agencyProcessOptions } from '../../../../pipeline/agencyFeeds.js';
import { configZipSource, missingPeriodRoutes, periodMainRoutes, pickMdbSourceAcross, pickZipSource, zipHistoryRouteKeys, zipServiceRange, type ArchiveFeed } from '../../../../pipeline/history-v2-fetch-pinned.js';
import { readPreparedFeed } from '../../../../pipeline/preparedFeed.js';
import { r2GetArchive, r2GetArchiveBuffer, r2ListArchive } from '../../../../pipeline/r2.js';
import { readWeekOf } from '../../../../pipeline/readWeek.js';
import { buildTimetable } from '../../../../pipeline/timetable.js';

const [slug, out, mdbFile] = process.argv.slice(2);
if (!slug || !out || !/^[a-z0-9][a-z0-9-]*$/.test(slug)) throw new Error('usage: service-day.ts <slug> <out dir>');
const FIRST_YEAR = 2019;
const DAY_TYPES = ['Weekday', 'Saturday', 'Sunday'] as const;
// Mobility Database dataset lists, resolved beforehand so the token never leaves the Mac (public zip URLs only).
const mdbFeeds: Array<{ id: string; feeds: ArchiveFeed[] }> = mdbFile ? (JSON.parse(readFileSync(mdbFile, 'utf8'))[slug!] ?? []) : [];
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e)).split('\n')[0].slice(0, 300);
let reads = 0;

// Everything read is kept on this machine, so a rerun in the same session doesn't read storage or the web again.
const CACHE = process.env.STUDY_CACHE ?? '/content/cache';
mkdirSync(CACHE, { recursive: true });
async function kept(name: string, storage: boolean, get: () => Promise<Buffer | null>): Promise<Buffer | null> {
  const file = resolve(CACHE, createHash('sha256').update(name).digest('hex'));
  if (existsSync(file)) return readFileSync(file);
  if (storage) reads++;
  const got = await get();
  if (got) writeFileSync(file, got);
  return got;
}
const list = async (prefix: string): Promise<string[]> =>
  JSON.parse((await kept(`list:${prefix}`, true, async () => Buffer.from(JSON.stringify(await r2ListArchive(prefix)))))!.toString());

const agency = JSON.parse(readFileSync(resolve('config/agencies', `${slug}.json`), 'utf8'));
const sidecars = (await list(`history-v2/${slug}/`)).filter(k => k.endsWith('.json'));
const zips = await list(`gtfs/archive/${slug}/`);

const periodOf = (key: string) => key.slice(key.lastIndexOf('/') + 1, -'.json'.length);
type Sidecar = { refDate?: string; feedSha256?: string; routes?: Record<string, unknown> };
const sidecarOf = async (key: string): Promise<Sidecar> => JSON.parse((await kept(key, true, async () => { const t = await r2GetArchive(key); return t == null ? null : Buffer.from(t); }))?.toString() ?? '{}');
const ymd8 = (d: string) => d.replace(/-/g, '');
/** Days from 15 October of the date's own year. */
const fromMidOctober = (d: string) => Math.abs(Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6, 8)) - Date.UTC(+d.slice(0, 4), 9, 15));

// A period's year is the year of the day it is read on (refDate). Its key is the feed's end date, which can be a later year.
const byYear = new Map<number, Array<{ key: string; sidecar: Sidecar; ref: string }>>();
for (const key of sidecars) {
  if (Number(periodOf(key).slice(0, 4)) < FIRST_YEAR) continue;
  const sidecar = await sidecarOf(key);
  if (!sidecar.refDate) { console.log(`${slug} ${periodOf(key)} has no read date, left out`); continue; }
  const ref = ymd8(sidecar.refDate);
  const year = Number(ref.slice(0, 4));
  if (year >= FIRST_YEAR) byYear.set(year, [...(byYear.get(year) ?? []), { key, sidecar, ref }]);
}

const median = (v: number[]) => {
  if (!v.length) return null;
  const s = [...v].sort((a, b) => a - b), m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const within = (starts: number[], w: { start: number; end: number }) => starts.filter(t => t >= w.start && t < w.end).length;

const years: unknown[] = [];
for (const year of [...byYear.keys()].sort()) {
  const { key, sidecar, ref } = byYear.get(year)!.sort((a, b) => fromMidOctober(a.ref) - fromMidOctober(b.ref))[0]!;
  const periodKey = periodOf(key);
  const t0 = Date.now();
  try {
    if (!sidecar.refDate) throw new Error('sidecar has no refDate');
    // The History rebuild's own order (archive, config URL, Mobility Database), and its own checks on what a zip holds.
    const required = periodMainRoutes(sidecar as never);
    const archived = pickZipSource(periodKey, sidecar.refDate, sidecar.feedSha256, zips, null);
    const fromConfig = configZipSource(periodKey, agency.historyZipUrls);
    const mdb = pickMdbSourceAcross(sidecar.refDate, mdbFeeds);
    const sources = [
      ...(archived.source?.kind === 'r2' ? [{ kind: 'r2', at: archived.source.key }] : []),
      ...(fromConfig.source?.kind === 'url' ? [{ kind: 'url', at: fromConfig.source.url }] : []),
      ...[...new Set([...(mdb.source?.kind === 'url' ? [mdb.source.url] : []), ...mdb.candidates])].map(at => ({ kind: 'url', at })),
    ];
    const tried: string[] = [];
    let buf: Buffer | null = null, used = '';
    for (const src of sources) {
      const got = await kept(src.at, src.kind === 'r2', async () => {
        if (src.kind === 'r2') return r2GetArchiveBuffer(src.at);
        const res = await fetch(src.at).catch(() => null);
        return res?.ok ? Buffer.from(await res.arrayBuffer()) : null;
      });
      if (!got) { tried.push(`${src.at}: not readable`); continue; }
      const range = await zipServiceRange(got);
      if (src.kind === 'url' && !(range && range.start <= ref && ref <= range.end)) { tried.push(`${src.at}: calendar misses ${ref}`); continue; }
      const keys = await zipHistoryRouteKeys(got);
      const lacks = keys ? missingPeriodRoutes(required, keys) : required;
      if (lacks.length) { tried.push(`${src.at}: lacks ${lacks.length} of ${required.length} routes (${lacks.slice(0, 5).join(', ')})`); continue; }
      buf = got; used = src.at; break;
    }
    if (!buf) { years.push({ year, periodKey, refDate: sidecar.refDate, missing: tried.join('; ') || 'no zip listed anywhere' }); console.log(`${slug} ${year} missing`); continue; }
    const { gtfs } = await readPreparedFeed(buf, undefined, agencyProcessOptions(agency));
    const week = readWeekOf(gtfs, { anchor: sidecar.refDate.replace(/-/g, '') });
    const byDay = new Map(ALL_DAYS.map(day => [day, getActiveServiceIds(week.calendar, week.calendarDates, day, week.referenceDate)]));
    const { index } = splitTimetable(buildTimetable(gtfs, { referenceDate: week.referenceDate, byDay }));
    const names = new Map((gtfs.routes ?? []).map(r => [r.route_id, r.route_short_name || r.route_long_name || r.route_id]));

    const days: Record<string, unknown> = {};
    for (const day of DAY_TYPES) {
      const amounts = serviceAmountsOf(index, day);
      if (!amounts) throw new Error('timetable has no last arrivals');
      const routes = [...amounts.keys()].map(id => {
        const starts = dayStartsOf(index, [id], day);
        return {
          route: names.get(id) ?? id,
          trips: starts.length,
          // Null for a route running round the clock, where the night before can't be told from the morning.
          first: startsMayBeNightTail(starts) ? dayFirstStartOf(index, [id], day) : Math.min(...starts),
          last: Math.max(...starts),
          evening: within(starts, PERIOD_MINUTES.evening),
          late: within(starts, PERIOD_MINUTES.late),
          overnight: within(starts, PERIOD_MINUTES.overnight),
        };
      }).filter(r => r.trips > 0);
      const sum = (f: 'trips' | 'evening' | 'late' | 'overnight') => routes.reduce((n, r) => n + r[f], 0);
      days[day] = {
        routes: routes.length,
        trips: sum('trips'),
        eveningTrips: sum('evening'),
        lateTrips: sum('late'),
        overnightTrips: sum('overnight'),
        medianFirstStart: median(routes.flatMap(r => (r.first == null ? [] : [r.first]))),
        medianLastStart: median(routes.map(r => r.last)),
        routesStartingLate: routes.filter(r => r.last >= PERIOD_MINUTES.late.start).length,
        perRoute: routes,
      };
    }
    years.push({ year, periodKey, refDate: sidecar.refDate, readWeek: week.referenceDate, zip: used, seconds: Math.round((Date.now() - t0) / 1000), days });
  } catch (e) {
    years.push({ year, periodKey, failed: reason(e) });
  }
  console.log(`${slug} ${year} done in ${Math.round((Date.now() - t0) / 1000)} s`);
}
mkdirSync(resolve(out), { recursive: true });
writeFileSync(resolve(out, `${slug}.json`), JSON.stringify({ slug, storageReads: reads, years }));
console.log(`${slug}: ${years.length} years, ${reads} storage reads`);
