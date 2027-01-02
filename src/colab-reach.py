# CIV-5824 part H: redoes the CIV-5482 read (people near weekday every-15 service, fall 2019 and December 14, 2026) on a
# Colab machine and saves each catchment's census block ids. /content/job.json: {areas: [{area, part?, agencies}]};
# agencies is a comma-separated list. /content/r2-ro.env is the read-only key, deleted once read; /content/mdb.json the
# Mobility Database lists (so no token leaves the Mac). One /content/out/<name>.tgz per area, kept if it already exists.
import gzip, json, os, subprocess, urllib.request

TAG, AS_OF = 'study/civ-5482-pop-full-3', '2026-12-14T05:00:00+00:00'
job = json.load(open('/content/job.json'))
# Publish switches off for 2019, as in the December 14 run (its workflow step set none).
env = dict(os.environ, ATLAS_NO_WRITE='1', ATLAS_PUBLISH_FLAGS='none', NODE_OPTIONS='--max-old-space-size=%d' % job.get('heapMb', 9500))
names = {'ATLAS_R2_RO_KEY_ID': 'R2_ACCESS_KEY_ID', 'ATLAS_R2_RO_SECRET': 'R2_SECRET_ACCESS_KEY',
         'ATLAS_R2_ACCOUNT_ID': 'R2_ACCOUNT_ID', 'ATLAS_R2_ARCHIVE_BUCKET_NAME': 'R2_ARCHIVE_BUCKET_NAME'}
for line in open('/content/r2-ro.env'):
    k, sep, v = line.strip().removeprefix('export ').partition('=')
    if sep and k in names:
        env[names[k]] = v.strip('"\'')
os.remove('/content/r2-ro.env')
A, S = '/content/atlas', 'scripts/research/coverage-grid'

def sh(cmd, cwd=A, check=True, quiet=True):
    r = subprocess.run(cmd, shell=True, executable='/bin/bash', cwd=cwd, env=env, capture_output=True, text=True)
    if r.returncode and check:
        raise RuntimeError(cmd[:80] + ' -> ' + (r.stderr or r.stdout)[-1200:])
    return r

if not os.path.exists('/content/node/bin/node'):
    base = 'https://nodejs.org/dist/latest-v24.x/'
    sums = urllib.request.urlopen(base + 'SHASUMS256.txt').read().decode()
    digest, tar = next(l.split() for l in sums.splitlines() if l.endswith('linux-x64.tar.xz'))
    urllib.request.urlretrieve(base + tar, '/content/node.tar.xz')
    sh("echo '%s  /content/node.tar.xz' | sha256sum -c - && mkdir -p /content/node && tar -xf /content/node.tar.xz -C /content/node --strip-components=1" % digest, cwd='/content')
env['PATH'] = '/content/node/bin:' + env['PATH']
sh('which osmium || (apt-get update -qq && apt-get install -y -qq osmium-tool) >/dev/null', cwd='/content')

def edit(path, old, new):
    text = open(path).read()
    if new in text: return
    assert old in text, (path, old[:60])
    open(path, 'w').write(text.replace(old, new, 1))

if not os.path.exists(A + '/node_modules'):
    sh('git clone -q https://github.com/Transit-Atlas/Atlas.git %s && git -C %s checkout -q %s' % (A, A, TAG), cwd='/content')
    sh('npm ci --ignore-scripts --no-audit --no-fund --loglevel=error && npm run build:agency-index')
    sh('cp public/data/index.json /content/index.orig.json')
# The Mobility Database lists come from the file, not from a token.
p = A + '/' + S + '/src/pop-2019-zip.ts'
text = open(p).read()
if '/content/mdb.json' not in text:
    i, j = text.index('  const refresh = await mdbToken();'), text.index("  // The dataset in force on refDate first")
    open(p, 'w').write(text[:i] + "  const feedsById = (JSON.parse(readFileSync('/content/mdb.json', 'utf8')) as Record<string, Array<{ id: string; feeds: ReturnType<typeof hist.mdbDatasetsAsArchive> }>>)[slug!] ?? [];\n" + text[j:])
# Keep which blocks each catchment holds.
m = A + '/' + S + '/src/pop-2019.mjs'
edit(m, 'const covered = stops => {', 'const catchments = {};\n  const covered = (stops, key) => {\n    const ids = (catchments[key] = []);')
edit(m, '{ people += p.population; blocks++; }', '{ people += p.population; blocks++; ids.push(p.id); }')
edit(m, '...covered(a.snapshots[2019].near) }, now: { ...a.snapshots.now.counts, ...covered(a.snapshots.now.near) }', "...covered(a.snapshots[2019].near, a.slug + ' 2019') }, now: { ...a.snapshots.now.counts, ...covered(a.snapshots.now.near, a.slug + ' now') }")
edit(m, "2019: covered(agencies.flatMap(a => a.snapshots[2019].near)), now: covered(agencies.flatMap(a => a.snapshots.now.near))", "2019: covered(agencies.flatMap(a => a.snapshots[2019].near), 'area 2019'), now: covered(agencies.flatMap(a => a.snapshots.now.near), 'area now')")
edit(m, '  result.network = {', "  (await import('node:fs')).writeFileSync(resolve(out, 'catchments.json.gz'), (await import('node:zlib')).gzipSync(JSON.stringify(catchments)));\n  result.network = {")

import boto3, datetime
s3 = boto3.client('s3', endpoint_url='https://%s.r2.cloudflarestorage.com' % env['R2_ACCOUNT_ID'], region_name='auto',
                  aws_access_key_id=env['R2_ACCESS_KEY_ID'], aws_secret_access_key=env['R2_SECRET_ACCESS_KEY'])
cutoff = datetime.datetime.fromisoformat(AS_OF)
# "Now" was the published map in that run, which is built with the publish job's switches on.
PUBLISHED = 'ATLAS_HEADLINE_FROM_TRUNK=1 ATLAS_PIECE_READING=1 ATLAS_BRANCH_READINGS=1 ATLAS_PIECES_BY_TRIPS=1'

def process(zip_path, slug, run_at, into, flags=''):
    sh('rm -rf tmp/process-preview/%s' % slug)
    r = sh('%s ATLAS_RUN_AT=%s npx tsx pipeline/process-gtfs.ts %s %s --dry-run' % (flags, run_at, zip_path, slug), check=False)
    os.makedirs(into, exist_ok=True)
    got = sh('cp tmp/process-preview/{0}/{0}.json tmp/process-preview/{0}/{0}-stops-meta.json {1}/'.format(slug, into), check=False)
    if got.returncode:
        print('H', slug, 'PIPELINE FAILED', (r.stderr or r.stdout)[-400:].replace('\n', ' '), flush=True)
    sh('rm -rf tmp/process-preview/%s' % slug)
    return not got.returncode

def prepare(slug):
    now, then = '/content/now/' + slug, '/content/y2019/' + slug
    if os.path.exists(then + '/done'): return
    sh('cp /content/index.orig.json public/data/index.json')
    # December 14's version: the newest zip the archive already held then.
    found = s3.list_objects_v2(Bucket=env['R2_ARCHIVE_BUCKET_NAME'], Prefix='gtfs/archive/%s/' % slug).get('Contents', [])
    old = sorted((o for o in found if o['Key'].endswith('.zip') and o['LastModified'] < cutoff), key=lambda o: o['LastModified'])
    os.makedirs(now, exist_ok=True)
    note = {'slug': slug, 'nowFrom': 'published today (no archived zip from before December 14)'}
    if old:
        s3.download_file(env['R2_ARCHIVE_BUCKET_NAME'], old[-1]['Key'], '/content/now.zip')
        if process('/content/now.zip', slug, AS_OF[:10] + 'T12:00:00Z', now, PUBLISHED):
            note['nowFrom'] = '%s (archived %s)' % (old[-1]['Key'], old[-1]['LastModified'].date())
    if not note['nowFrom'].startswith('gtfs/'):
        for name in (slug + '.json', slug + '-stops-meta.json'):
            sh("curl -fsSL -A 'Atlas coverage study (github.com/Transit-Atlas/Atlas)' -o %s/%s https://data.transitatlas.fyi/atlas/%s" % (now, name, name))
    z = '/content/zip'
    sh('rm -rf %s && npx tsx %s/src/pop-2019-zip.ts --slug %s --out %s' % (z, S, slug, z))
    os.makedirs(then, exist_ok=True)
    sh('cp %s/%s.source.json %s/' % (z, slug, then))
    src = json.load(open('%s/%s.source.json' % (then, slug)))
    if os.path.exists('%s/%s.zip' % (z, slug)):
        sh('node %s/src/pop-2019-lib.mjs --apply-overrides %s public/data/index.json %s/%s.source.json' % (S, slug, z, slug))
        at = src['readAt']
        process('%s/%s.zip' % (z, slug), slug, '%s-%s-%sT12:00:00Z' % (at[:4], at[4:6], at[6:8]), then)
        sh('cp %s/%s.source.json %s/' % (z, slug, then))
    json.dump(note, open(then + '/now.json', 'w'))
    open(then + '/done', 'w').close()
    print('H', slug, '2019', src.get('source'), src.get('readAt'), src.get('bytes'), '| now', note['nowFrom'], flush=True)

os.makedirs('/content/out', exist_ok=True)
for item in job['areas']:
    area, part, agencies = item['area'], item.get('part'), item['agencies']
    name = area.lower().replace(' ', '-') + ('-part-' + part.replace('/', '-of-') if part else '')
    if os.path.exists('/content/out/%s.tgz' % name): continue
    try:
        for slug in agencies.split(','):
            prepare(slug)
        d = A + '/' + S + '/data/grid/' + name.split('-part-')[0]
        os.makedirs(d, exist_ok=True)
        info = json.loads(sh("""node --input-type=module -e "const {PRUID,stateFips}=await import('./src/population.mjs');const {osmSources}=await import('./src/pop-2019-lib.mjs');const a='%s';console.log(JSON.stringify({osm:osmSources(a),pop:PRUID[a]?'https://www12.statcan.gc.ca/census-recensement/2021/geo/aip-pia/geosuite/files-fichiers/2021_92-150-X_eng.zip':'https://www2.census.gov/geo/tiger/TIGER2020/TABBLOCK20/tl_2020_'+stateFips(a)+'_tabblock20.zip'}))" """ % area, cwd=A + '/' + S).stdout)
        ua = "-A 'Atlas coverage study (github.com/Transit-Atlas/Atlas)'"
        if not os.path.exists(d + '/osm.pbf'):
            for url in [u for u in info['osm'] if u]:
                if not sh("curl -fsSL --retry 3 --retry-delay 30 %s -o %s/osm.part '%s' && mv %s/osm.part %s/osm.pbf" % (ua, d, url, d, d), check=False).returncode: break
        # Statistics Canada refuses Colab, so its block file comes from our stored copy, as the study workflow falls back to.
        if not os.path.exists(d + '/blocks.zip') and info['pop'].endswith('2021_92-150-X_eng.zip'):
            s3.download_file(env['R2_ARCHIVE_BUCKET_NAME'], 'research/coverage-inputs/2021_92-150-X_eng.zip', d + '/blocks.zip')
        if not os.path.exists(d + '/blocks.zip'):
            sh("curl -fsSL --retry 5 --retry-delay 30 %s -o %s/blocks.part '%s' && mv %s/blocks.part %s/blocks.zip" % (ua, d, info['pop'], d, d))
        out = '/content/run/' + name
        r = sh('node src/pop-2019.mjs --area "%s" %s --agencies %s --population %s/blocks.zip --pbf %s/osm.pbf --y2019 /content/y2019 --now /content/now --out %s'
               % (area, '--part ' + part if part else '', agencies, d, d, out), cwd=A + '/' + S)
        sh('rm -f %s/*.osm.pbf %s/*.geojsonseq' % (out, out))
        for slug in agencies.split(','):
            sh('mkdir -p %s/sources && cp /content/y2019/%s/%s.source.json /content/y2019/%s/now.json %s/sources/ && mv %s/sources/now.json %s/sources/%s.now.json' % (out, slug, slug, slug, out, out, out, slug))
        sh('tar -czf /content/out/%s.tgz -C %s .' % (name, out), cwd='/content')
        res = json.load(open(out + '/pop-2019.json'))
        print('H DONE', name, json.dumps([[a['slug'], a['2019']['people'], a['now']['people']] for a in res['agencies']]), flush=True)
    except Exception as e:
        print('H FAILED', name, str(e)[-700:].replace('\n', ' '), flush=True)
