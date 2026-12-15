#!/usr/bin/env npx tsx
/**
 * CIV-5482, read-only: download one agency's fall-2019 GTFS for the population read, and say which day to read it at.
 *
 *   npx tsx scripts/research/coverage-grid/src/pop-2019-zip.ts --slug ttc --out <dir>
 *
 * Writes <dir>/<slug>.zip and <dir>/<slug>.source.json ({ slug, source, readAt, sha256, ... }).
 * A zip is accepted when its own calendar covers the catalog's refDate (read there), else a full Mon-Fri week inside
 * the catalog's fallSpan (1 Sep-30 Nov 2019): it is read at the first weekday of the first such week, recorded as
 * readAt. The source is found per agency, in this order; the first zip accepted wins:
 *   0. a "url" pinned in catalog/pop-2019-feeds.json;
 *   1. History: the archived zip behind a published 2019 History period (pickZipSource), else the zip the agency config
 *      names for that period (historyZipUrls); the period nearest the catalog's refDate first;
 *   2. the Mobility Database datasets of the agency's feed ids (public hosted URLs); needs MDB_REFRESH_TOKEN (the
 *      Actions secret) or ~/.config/atlas-mdb/token; plus the agency's other known feeds (the catalog's mdbFeedIds:
 *      older or deprecated Mobility Database ids holding the OpenMobilityData copies of 2019);
 *   3. Atlas's own archive (gtfs/archive/<slug>/): a zip whose calendar covers the day.
 * An agency with none is left out, not a failed job: source.json says { leftOut: true, tried } and no zip is written
 * (the workflow skips its pipeline run; the summary names it). source.json records the step as "source".
 * The catalog's supplemental2019 copies (fall-2019 copies of today's supplemental feeds) are downloaded too, for their
 * sha256 and calendar in source.json (supplemental2019); the pipeline run fetches them again by URL, as it does today's.
 * Uses only list and get; nothing is ever written to R2.
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { fallReadDay } from './pop-2019-lib.mjs';

type Feed = { source: string; url?: string | null; note?: string; mdbFeedIds?: string[]; supplemental2019?: Record<string, { url?: string; dataset?: string; inMainFeed?: boolean; note?: string }> };
const arg = (name: string) => { const i = process.argv.indexOf(`--${name}`); return i === -1 ? undefined : process.argv[i + 1]; };
const slug = arg('slug'), out = arg('out');
if (!slug || !out || !/^[a-z0-9][a-z0-9-]*$/.test(slug)) throw new Error('Usage: pop-2019-zip.ts --slug <slug> --out <dir>');
const catalog = JSON.parse(readFileSync(new URL('../catalog/pop-2019-feeds.json', import.meta.url), 'utf8')) as { refDate: string; fallSpan: { start: string; end: string }; feeds: Record<string, Feed> };
const feed = catalog.feeds[slug];
if (!feed) throw new Error(`${slug} is not in catalog/pop-2019-feeds.json`);
mkdirSync(resolve(out), { recursive: true });

/** Days between two YYYYMMDD dates. */
const days = (a: string, b: string) => Math.abs(Date.UTC(+a.slice(0, 4), +a.slice(4, 6) - 1, +a.slice(6)) - Date.UTC(+b.slice(0, 4), +b.slice(4, 6) - 1, +b.slice(6))) / 864e5;
const { start: FALL_START, end: FALL_END } = catalog.fallSpan;
const isFall = (d: string) => FALL_START <= d && d <= FALL_END;
const utc = (d: string) => Date.UTC(+d.slice(0, 4), +d.slice(4, 6) - 1, +d.slice(6));
const ymd = (t: number) => new Date(t).toISOString().slice(0, 10).replace(/-/g, '');
const reason = (e: unknown) => (e instanceof Error ? e.message : String(e)).split('\n')[0].slice(0, 200);

const hist = await import('../../../../pipeline/history-v2-fetch-pinned.js');
const agencyConfig = JSON.parse(readFileSync(resolve('config/agencies', `${slug}.json`), 'utf8')) as { historyMdbFeedIds?: string[]; historyZipUrls?: Record<string, string>; mdbFeedUrl?: string; feedUrl?: string };
const hasR2 = !!(process.env.R2_ACCESS_KEY_ID && process.env.R2_SECRET_ACCESS_KEY && process.env.R2_ACCOUNT_ID && process.env.R2_ARCHIVE_BUCKET_NAME);
const r2 = hasR2 ? await import('../../../../pipeline/r2.js') : null;

type Got = { buf: Buffer; info: Record<string, unknown>; readAt: string };
const tried: string[] = [];

/** Accept a zip when its own calendar covers refDate or a full fall-2019 week (fallReadDay), or failing that the History period's own day. */
async function accept(buf: Buffer, info: Record<string, unknown>, alt?: string, trusted = false): Promise<Got | null> {
  const range = await hist.zipServiceRange(buf);
  const covers = (d: string) => !!range && range.start <= d && d <= range.end;
  const readAt = fallReadDay(range, catalog.refDate, catalog.fallSpan) ?? (alt && covers(alt) ? alt : trusted && alt ? alt : null);
  if (!readAt) { tried.push(`${String(info.url ?? info.archiveKey)}: calendar ${range ? `${range.start}-${range.end}` : 'unreadable'} has no full weekday week in ${FALL_START}-${FALL_END}`); return null; }
  return { buf, info: { ...info, serviceRange: range }, readAt };
}
async function download(url: string): Promise<Buffer | null> {
  const res = await fetch(url);
  if (!res.ok) { tried.push(`${url}: HTTP ${res.status}`); return null; }
  return Buffer.from(await res.arrayBuffer());
}

async function fromHistory(): Promise<Got | null> {
  // The published 2019 periods (R2 sidecars), else the 2019 keys of the agency config's own period zips.
  const periods: Array<{ periodKey: string; refDate: string; feedSha256?: string }> = [];
  if (r2) {
    try {
      for (const key of (await r2.r2ListArchive(`history-v2/${slug}/`)).filter(k => k.endsWith('.json'))) {
        const sc = JSON.parse((await r2.r2GetArchive(key)) ?? '{}') as { refDate?: string; feedSha256?: string };
        if (sc.refDate?.startsWith('2019')) periods.push({ periodKey: key.slice(key.lastIndexOf('/') + 1, -'.json'.length), refDate: sc.refDate, feedSha256: sc.feedSha256 });
      }
    } catch (e) { tried.push(`history sidecars: ${reason(e)}`); }
  } else tried.push('history sidecars: no R2 keys');
  for (const k of Object.keys(agencyConfig.historyZipUrls ?? {})) if (k.startsWith('2019') && !periods.some(p => p.periodKey === k)) periods.push({ periodKey: k, refDate: k });
  if (!periods.length) { tried.push('history: no 2019 period'); return null; }
  periods.sort((a, b) => days(a.refDate, catalog.refDate) - days(b.refDate, catalog.refDate));
  const archiveKeys = r2 ? await r2.r2ListArchive(`gtfs/archive/${slug}/`).catch(() => [] as string[]) : [];
  for (const p of periods) {
    const base = { periodKey: p.periodKey, periodRefDate: p.refDate };
    const pick = hist.pickZipSource(p.periodKey, p.refDate, p.feedSha256, archiveKeys, null);
    if (pick.source?.kind === 'r2' && r2) {
      const buf = await r2.r2GetArchiveBuffer(pick.source.key);
      const got = buf && await accept(buf, { how: 'history-archive', ...base, archiveKey: pick.source.key, why: pick.source.why }, p.refDate, true);
      if (got) return got;
    } else tried.push(`history ${p.periodKey}: ${pick.reason ?? 'no archived zip'}`);
    const cfg = hist.configZipSource(p.periodKey, agencyConfig.historyZipUrls);
    if (cfg.source?.kind === 'url') {
      const buf = await download(cfg.source.url);
      const got = buf && await accept(buf, { how: 'history-config-url', ...base, url: cfg.source.url, why: cfg.source.why }, p.refDate);
      if (got) return got;
    }
  }
  return null;
}

const MAX_MDB_DOWNLOADS = 8;
async function mdbToken(): Promise<string | null> {
  if (process.env.MDB_REFRESH_TOKEN) return process.env.MDB_REFRESH_TOKEN;
  const f = resolve(homedir(), '.config/atlas-mdb/token');
  return existsSync(f) ? readFileSync(f, 'utf8').trim() : null;
}
async function fromMdb(): Promise<Got | null> {
  const ids = [...new Set([...hist.mdbFeedIdsOf(agencyConfig), ...(feed.mdbFeedIds ?? [])])];
  if (!ids.length) { tried.push('mdb: no feed id in the agency config or the catalog'); return null; }
  const refresh = await mdbToken();
  if (!refresh) { tried.push('mdb: no MDB_REFRESH_TOKEN'); return null; }
  const API = 'https://api.mobilitydatabase.org/v1';
  const tok = await fetch(`${API}/tokens`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ refresh_token: refresh }) });
  if (!tok.ok) { tried.push(`mdb: token exchange HTTP ${tok.status}`); return null; }
  const { access_token } = await tok.json() as { access_token: string };
  const feedsById: Array<{ id: string; feeds: ReturnType<typeof hist.mdbDatasetsAsArchive> }> = [];
  for (const id of ids) {
    const all: Array<Parameters<typeof hist.mdbDatasetsAsArchive>[0][number]> = [];
    try {
      for (let offset = 0; ; offset += 100) {
        const res = await fetch(`${API}/gtfs_feeds/${id}/datasets?limit=100&offset=${offset}`, { headers: { Authorization: `Bearer ${access_token}` } });
        if (!res.ok) throw new Error(`datasets HTTP ${res.status}`);
        const page = await res.json() as typeof all;
        if (!Array.isArray(page) || !page.length) break;
        all.push(...page);
        if (page.length < 100) break;
      }
      feedsById.push({ id, feeds: hist.mdbDatasetsAsArchive(all) });
    } catch (e) { tried.push(`mdb ${id}: ${reason(e)}`); }
  }
  // The dataset in force on refDate first (and its download-dated neighbours); then any whose stated window touches
  // fallSpan, then those downloaded from three months before it to one after, each nearest refDate first. The first
  // zip accept() takes wins; at most MAX_MDB_DOWNLOADS are fetched.
  const pick = hist.pickMdbSourceAcross(catalog.refDate, feedsById);
  if (!pick.source) tried.push(`mdb: ${pick.reason}`);
  const all = feedsById.flatMap(f => f.feeds);
  const near = (f: { startDate: string }) => Math.abs(utc(f.startDate) - utc(catalog.refDate));
  const stated = all.filter(f => !f.datedBy && f.startDate <= FALL_END && f.endDate >= FALL_START).sort((a, b) => near(a) - near(b));
  const dlFrom = ymd(utc(FALL_START) - 92 * 864e5), dlTo = ymd(utc(FALL_END) + 31 * 864e5);
  const dated = all.filter(f => f.datedBy && f.startDate >= dlFrom && f.startDate <= dlTo).sort((a, b) => near(a) - near(b));
  const urls = [...new Set([...(pick.source?.kind === 'url' ? [pick.source.url] : []), ...pick.candidates, ...stated.map(f => f.url), ...dated.map(f => f.url)])].slice(0, MAX_MDB_DOWNLOADS);
  if (!urls.length) { tried.push(`mdb ${ids.join(',')}: no dataset near ${FALL_START}-${FALL_END}`); return null; }
  const why = (url: string) => (pick.source?.kind === 'url' && pick.source.url === url ? pick.source.why : `Mobility Database ${all.find(f => f.url === url)?.version ?? url}, a dataset near fall 2019`);
  for (const url of urls) {
    const buf = await download(url);
    const got = buf && await accept(buf, { how: 'mdb', url, why: why(url) });
    if (got) return got;
  }
  return null;
}

async function fromArchive(): Promise<Got | null> {
  if (!r2) { tried.push('archive: no R2 keys'); return null; }
  const keys = (await r2.r2ListArchive(`gtfs/archive/${slug}/`)).filter(k => k.endsWith('.zip'));
  // Name stems are the feed's end date (or "unknown"): a fall-2019 calendar can only be in a zip that ends inside or after
  // fallSpan and by the end of 2020, or an unnamed one.
  const stem = (k: string) => k.slice(k.lastIndexOf('/') + 1).split('-')[0];
  for (const key of keys.filter(k => stem(k) === 'unknown' || (stem(k) >= FALL_START && stem(k) <= '20201231')).sort()) {
    const buf = await r2.r2GetArchiveBuffer(key);
    const got = buf && await accept(buf, { how: 'atlas-archive', archiveKey: key });
    if (got) return got;
  }
  tried.push(`archive: ${keys.length} zip(s), none covers a full week in ${FALL_START}-${FALL_END}`);
  return null;
}

let got: Got | null = null;
if (feed.source === 'url' && feed.url) {
  const buf = await download(feed.url);
  got = buf && await accept(buf, { how: 'catalog-url', url: feed.url, ...(feed.note ? { note: feed.note } : {}) });
}
for (const step of [fromHistory, fromMdb, fromArchive]) {
  if (got) break;
  try { got = await step(); } catch (e) { tried.push(`${step.name}: ${reason(e)}`); }
}
if (!got) {
  // Left out, not failed: the workflow skips this agency's pipeline run and the summary names it with these reasons.
  writeFileSync(resolve(out, `${slug}.source.json`), `${JSON.stringify({ slug, leftOut: true, why: 'no fall-2019 zip from the catalog URL, History, the Mobility Database or the Atlas archive', tried }, null, 2)}\n`);
  console.log(`${slug}: LEFT OUT, no fall-2019 zip. ${tried.join(' | ')}`);
  process.exit(0);
}

const { buf, info, readAt } = got;
const sha256 = createHash('sha256').update(buf).digest('hex');
const outsideFall = !isFall(readAt);
// Provenance of the 2019 supplemental copies the pipeline run will merge (a failed download fails the job, as the
// pipeline's own supplemental download would).
const supplemental2019: Array<Record<string, unknown>> = [];
for (const s of Object.values(feed.supplemental2019 ?? {})) {
  if (!s.url) continue;
  const sbuf = await download(s.url);
  if (!sbuf) throw new Error(`${slug}: 2019 supplemental ${s.url} failed: ${tried.at(-1)}`);
  supplemental2019.push({ url: s.url, dataset: s.dataset ?? null, sha256: createHash('sha256').update(sbuf).digest('hex'), bytes: sbuf.length, serviceRange: await hist.zipServiceRange(sbuf) });
}
writeFileSync(resolve(out, `${slug}.zip`), buf);
writeFileSync(resolve(out, `${slug}.source.json`), `${JSON.stringify({ slug, source: info.how, ...info, readAt, outsideFall, sha256, bytes: buf.length, ...(supplemental2019.length ? { supplemental2019 } : {}) }, null, 2)}\n`);
console.log(`${slug}: ${info.how} read at ${readAt}${outsideFall ? ' (outside fall 2019)' : ''}, ${buf.length} bytes`);
