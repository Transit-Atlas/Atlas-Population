import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// CIV-5836: both research workflows run in this public repo because its Actions are free. Results never land here:
// no artifact, log line or run page holds a figure, nothing is committed, and the figures reach only the private R2 archive. (Moved from Atlas's CIV-3293, CIV-5504 and CIV-5482 workflow tests.)
const load = f => readFileSync(new URL(`../.github/workflows/${f}`, import.meta.url), 'utf8');
const strip = text => text.split('\n').filter(l => !l.trim().startsWith('#')).join('\n');
const grid = load('coverage-grid.yml');
const study = load('study-civ5482-pop2019.yml');

for (const [name, wf] of [['coverage-grid', grid], ['civ-5482 study', study]]) {
  const code = strip(wf);
  // An artifact of a public repo is public. The study's area jobs need each agency's fall-2019 timetable as the pipeline
  // reads it, and those go through a public
  // artifact until they get a private way: the study mustn't run before then (CLOUD-RUN.md).
  test(`${name}: no result is ever an artifact`, () => {
    const names = [...code.matchAll(/actions\/upload-artifact[^\n]*\n(?:(?!\n      - )[\s\S])*?\n\s+name: ([^\n]+)/g)].map(m => m[1]);
    assert.equal(names.length, code.split('actions/upload-artifact').length - 1);
    assert.deepEqual(names, name === 'coverage-grid' ? [] : ['y2019-${{ matrix.slug }}']);
    for (const u of code.split('actions/upload-artifact').slice(1)) assert.equal(u.match(/retention-days:\s*(\d+)/)?.[1], '1');
  });
  test(`${name}: with the archive off, nothing is copied to it and no job waits for a copy`, () => {
    const on = name === 'coverage-grid' ? 'inputs.upload_to_r2' : "(github.event_name != 'workflow_dispatch' || inputs.upload_to_r2)";
    const area = code.slice(code.indexOf('\n  area:'), code.indexOf('\n  summarize:')), summarize = code.slice(code.indexOf('\n  summarize:'));
    assert.ok(area.includes(`if: always() && ${on}\n        uses: ./study/.github/actions/archive-results`));
    assert.ok(summarize.includes(`if: always() && needs.plan.result == 'success' && ${on}`) || summarize.includes(`if: always() && ${on} && needs.plan.result == 'success'`));
    assert.equal(code.split('archive-results').length - 1, 2);
  });
  test(`${name}: no figures on the run page, no commits, no write permission`, () => {
    assert.doesNotMatch(code, /GITHUB_STEP_SUMMARY|git (commit|push)|contents: write/);
    assert.match(code, /^permissions:\n  contents: read\n/m);
    assert.doesNotMatch(code, /: write/);
  });
  test(`${name}: reads Atlas's code from a pinned Atlas checkout, and every job that runs the study installs packages`, () => {
    assert.match(code, /repository: Transit-Atlas\/Atlas\n\s+ref: \$\{\{ inputs\.atlas_ref \|\| 'main' \}\}/);
    const jobs = code.split(/\n  (?=[a-z-]+:\n)/).slice(1).filter(j => /node \$STUDY|cd \$STUDY|\$STUDY\/src/.test(j));
    assert.ok(jobs.length >= 3);
    for (const j of jobs) assert.ok(/npm ci/.test(j), j.split(':')[0]);
  });
  test(`${name}: only the read-only R2 keys, plus the research key handed to the archive copy and nothing else`, () => {
    const keys = [...code.matchAll(/secrets\.(R2_[A-Z_]+)/g)].map(m => m[1]).filter(k => /KEY/.test(k));
    assert.deepEqual([...new Set(keys)].filter(k => !/^R2_(RO|RESEARCH)_/.test(k)), []);
    const steps = code.split(/\n      - /).filter(s => /secrets\.R2_RESEARCH_/.test(s));
    assert.equal(steps.length, 2);
    for (const s of steps) assert.match(s, /uses: \.\/study\/\.github\/actions\/archive-results/);
  });
}

test('study: starts on a study/civ-5482-pop tag or by hand, never on a branch, and runs the pipeline only as a dry run', () => {
  const code = strip(study);
  assert.match(code, /on:\n  push:\n    tags: \['study\/civ-5482-pop\*'\]\n  workflow_dispatch:/);
  assert.doesNotMatch(code, /branches:|schedule:|pull_request/);
  assert.ok([...code.matchAll(/process-gtfs\.ts[^\n]*/g)].every(m => m[0].includes('--dry-run')));
});

test('study: the figures go to the private archive by default', () => {
  const code = strip(study);
  assert.match(code, /upload_to_r2:[\s\S]*?default: true/);
  assert.match(code, /github\.event_name != 'workflow_dispatch' \|\| inputs\.upload_to_r2/);
});

test('coverage-grid: starts only by hand; the archive copy is opt-in', () => {
  const code = strip(grid);
  assert.match(code, /on:\n  workflow_dispatch:/);
  assert.doesNotMatch(code, /push:|schedule:|pull_request/);
  assert.match(code, /upload_to_r2:[\s\S]*?default: false/);
});

// CIV-5504: the grid workflow imports names inline; every one must exist in the sources.
test('coverage-grid: imports only names its sources export', () => {
  const imports = [...grid.matchAll(/const \{([^}]+)\} = await import\('\.\/src\/([\w.]+)'\)/g)];
  assert.ok(imports.length > 0);
  for (const [, names, file] of imports) {
    const src = readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8');
    for (const name of names.split(',').map(n => n.trim().split(/\s+as\s+/)[0]).filter(Boolean))
      assert.match(src, new RegExp(`export (?:const|function|async function) ${name}\\b`), `${file} exports ${name}`);
  }
});

// CIV-4901: apt-get install must follow an apt-get update.
test('workflows: every apt install follows an update', () => {
  for (const wf of [grid, study])
    for (const line of wf.split('\n').filter(l => /apt-get install/.test(l) && !l.trim().startsWith('#')))
      assert.match(line, /apt-get update[^&]*&&[^\n]*apt-get install/);
});

// CIV-5859: Geofabrik refuses some runners; US states get mirrors after it, and a missing extract fails by name.
test('coverage-grid: US states get a mirror after Geofabrik, and the inputs step fails by name when no extract came', () => {
  const code = strip(grid);
  assert.match(code, /const osm2 = ca \? [^\n]+ : us2;/);
  assert.ok(code.includes("['us-south', 'us-west', 'us-midwest', 'us-northeast']"));
  assert.ok(code.includes('for u in $OSM_URL_2; do'));
  assert.match(code, /! get_osm; then[\s\S]*?::error::No OSM extract[\s\S]*?exit 1/);
});

// CIV-5836: a public repo's logs are public too.
test('no figure is printed in a run\'s log', () => {
  const code = strip(grid);
  for (const script of ['run-grid-area', 'merge-grid', 'not-counted']) {
    const calls = [...code.matchAll(new RegExp(`node \\S*src/${script}\\.mjs(?:[^\\n]*\\\\\\n)*[^\\n]*`, 'g'))].map(m => m[0]);
    assert.ok(calls.length >= 1, script);
    for (const c of calls) assert.match(c, /> \/dev\/null$/, script);
  }
  const pop = readFileSync(new URL('../src/pop-2019.mjs', import.meta.url), 'utf8');
  for (const line of pop.split('\n').filter(l => /console\./.test(l))) assert.doesNotMatch(line, /people2019|\.people\b|area_total|JSON\.stringify/);
});

// These jobs hold the archive's write key in a public repo, so a moved tag must never change what they run (Atlas's CIV-5856).
test("every action is pinned to an exact commit, with its version beside it", () => {
  for (const wf of [grid, study])
    for (const [, action] of strip(wf).matchAll(/uses: ([^\n]+)/g))
      assert.match(action, /^\.\/study\/|^[\w-]+\/[\w-]+@[0-9a-f]{40} # v\d/);
});
