import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// CIV-5836: both research workflows run in this public repo because its Actions are free. Results never land here:
// every artifact keeps for 1 day, nothing goes on the public run page, nothing is committed, and the figures reach only
// the private R2 archive. (Moved from Atlas's CIV-3293, CIV-5504 and CIV-5482 workflow tests.)
const load = f => readFileSync(new URL(`../.github/workflows/${f}`, import.meta.url), 'utf8');
const strip = text => text.split('\n').filter(l => !l.trim().startsWith('#')).join('\n');
const grid = load('coverage-grid.yml');
const study = load('study-civ5482-pop2019.yml');

for (const [name, wf] of [['coverage-grid', grid], ['civ-5482 study', study]]) {
  const code = strip(wf);
  test(`${name}: every artifact keeps for 1 day`, () => {
    const uploads = code.split('actions/upload-artifact').slice(1);
    assert.ok(uploads.length >= 3);
    for (const u of uploads) assert.equal(u.match(/retention-days:\s*(\d+)/)?.[1], '1');
  });
  test(`${name}: no figures on the run page, no commits, no write permission beyond the archive job's actions: write`, () => {
    assert.doesNotMatch(code, /GITHUB_STEP_SUMMARY|git (commit|push)|contents: write/);
    assert.match(code, /^permissions:\n  contents: read\n/m);
    assert.equal((code.match(/actions: write/g) ?? []).length, 1);
  });
  test(`${name}: reads Atlas's code from a pinned Atlas checkout, and every job that runs the study installs packages`, () => {
    assert.match(code, /repository: Transit-Atlas\/Atlas\n\s+ref: \$\{\{ inputs\.atlas_ref \|\| 'main' \}\}/);
    const jobs = code.split(/\n  (?=[a-z-]+:\n)/).slice(1).filter(j => /node \$STUDY|cd \$STUDY|\$STUDY\/src/.test(j));
    assert.ok(jobs.length >= 3);
    for (const j of jobs) assert.ok(/npm ci/.test(j), j.split(':')[0]);
  });
  test(`${name}: only the read-only R2 keys, plus the research key in the archive job`, () => {
    const keys = [...code.matchAll(/secrets\.(R2_[A-Z_]+)/g)].map(m => m[1]).filter(k => /KEY/.test(k));
    assert.deepEqual([...new Set(keys)].filter(k => !/^R2_(RO|RESEARCH)_/.test(k)), []);
    const archive = code.slice(code.indexOf('\n  archive:'));
    assert.deepEqual(code.slice(0, code.indexOf('\n  archive:')).match(/secrets\.R2_RESEARCH_/g), null);
    assert.match(archive, /R2_RESEARCH_ACCESS_KEY_ID/);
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
