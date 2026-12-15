// CIV-5482: the population read's terms, each from its one source.
// - The walk: 10 minutes (the coverage table's own walkMinutes, shared/data/frequent-coverage-metros.json) at the Pop
//   Study's walking speed, WALKING_SPEED_MPS below: 840 m on streets.
// - Every 15: FREQUENT_MINUTES (shared/rules/frequency.ts).
// - The window: the coverage table's frequentServiceWindow (shared/data/frequent-coverage-metros.json, 07:00-19:00),
//   checked against Atlas's FREQUENT_SERVICE_WINDOW_* (shared/rules/periods.ts), which the pipeline reads it with
//   (pipeline/stretchPeriods.ts CHART_WINDOWS). The rule is the coverage study's window-frequent (coverage.mjs).
//   The earlier coverage study counted from 6 AM (the map's AM peak, map-filter-trunk), so its figures differ.
import { readFile } from 'node:fs/promises';
import { WINDOW_RULES } from './coverage.mjs';

/**
 * The Pop Study's walking speed, metres per second: Atlas-Population (CIV-1182) src/coverage.mjs calculateReport's
 * `walkingSpeedMps` default. A study parameter recorded here because that repo is private; 10 min at this speed = 840 m.
 */
export const WALKING_SPEED_MPS = 1.4;

/** The rule this read uses (manager, 2026-12-13: the strict 7:00-19:00 weekday window). */
export const POP_2019_RULE = 'window-frequent';

const SHARED = new URL('../../../../shared/', import.meta.url);

export async function loadPop2019Terms() {
  const { tsImport } = await import('tsx/esm/api');
  const [{ FREQUENT_MINUTES }, periods] = await Promise.all(['rules/frequency.ts', 'rules/periods.ts'].map(f => tsImport(new URL(f, SHARED).href, import.meta.url)));
  const table = JSON.parse(await readFile(new URL('data/frequent-coverage-metros.json', SHARED), 'utf8'));
  const windowKey = WINDOW_RULES[POP_2019_RULE];
  const window = (table.windows ?? []).find(w => w.key === windowKey);
  if (!window) throw new Error(`frequent-coverage-metros.json has no ${windowKey} window`);
  if (window.start !== periods.FREQUENT_SERVICE_WINDOW_START_MIN || window.end !== periods.FREQUENT_SERVICE_WINDOW_END_MIN) {
    throw new Error(`${windowKey} ${window.start}-${window.end} in frequent-coverage-metros.json differs from the pipeline's FREQUENT_SERVICE_WINDOW_* (${periods.FREQUENT_SERVICE_WINDOW_START_MIN}-${periods.FREQUENT_SERVICE_WINDOW_END_MIN})`);
  }
  const walkMinutes = table.source?.walkMinutes;
  if (!Number.isFinite(walkMinutes)) throw new Error('frequent-coverage-metros.json has no source.walkMinutes');
  return {
    rule: POP_2019_RULE,
    frequentMinutes: FREQUENT_MINUTES,
    window: { key: windowKey, startMin: window.start, endMin: window.end },
    walkMinutes, walkingSpeedMps: WALKING_SPEED_MPS, walkMetres: walkMinutes * 60 * WALKING_SPEED_MPS,
    day: 'Weekday',
  };
}
