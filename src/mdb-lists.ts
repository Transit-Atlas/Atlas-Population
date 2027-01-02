#!/usr/bin/env npx tsx
/**
 * CIV-5824: the Mobility Database dataset lists for some agencies, written to a file the read takes along, so the token
 * stays on the Mac. Runs from scripts/research/coverage-grid/src inside an Atlas checkout; light (API list calls only).
 *
 *   tsx mdb-lists.ts <out.json> <slug> [<slug>...]
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { mdbDatasetsAsArchive, mdbFeedIdsOf } from '../../../../pipeline/history-v2-fetch-pinned.js';
import { exchangeMdbToken, fetchMdbDatasets } from '../../../../pipeline/mdbApi.js';

const [out, ...slugs] = process.argv.slice(2);
if (!out || !slugs.length) throw new Error('usage: mdb-lists.ts <out.json> <slug>...');
const failed = (status: number) => new Error(`Mobility Database: HTTP ${status}`);
const access = await exchangeMdbToken(readFileSync(resolve(homedir(), '.config/atlas-mdb/token'), 'utf8').trim(), failed as never);
// CATALOG=<pop-2019-feeds.json> adds each agency's other known feed ids (CIV-5482).
const extra = process.env.CATALOG ? (JSON.parse(readFileSync(process.env.CATALOG, 'utf8')).feeds as Record<string, { mdbFeedIds?: string[] }>) : {};
const lists: Record<string, unknown> = {};
for (const slug of slugs) {
  const ids = [...new Set([...mdbFeedIdsOf(JSON.parse(readFileSync(resolve('config/agencies', `${slug}.json`), 'utf8'))), ...(extra[slug]?.mdbFeedIds ?? [])])];
  lists[slug] = await Promise.all(ids.map(async id => ({ id, feeds: mdbDatasetsAsArchive(await fetchMdbDatasets(id, access, failed as never)) })));
  console.log(`${slug}: ${ids.length} feed id(s)`);
}
writeFileSync(out, JSON.stringify(lists));
