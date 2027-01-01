# CIV-5824: runs on a Colab machine. /content/job.json names the Atlas commit and agencies; /content/r2-ro.env is the
# read-only key, read into this process only and deleted at once. Results go to /content/out.tgz.
import json, os, subprocess, sys, urllib.request

job = json.load(open('/content/job.json'))
env = dict(os.environ, ATLAS_NO_WRITE='1', NODE_OPTIONS='--max-old-space-size=%d' % job['heapMb'])
key_file = '/content/r2-ro.env'
names = {'ATLAS_R2_RO_KEY_ID': 'R2_ACCESS_KEY_ID', 'ATLAS_R2_RO_SECRET': 'R2_SECRET_ACCESS_KEY',
         'ATLAS_R2_ACCOUNT_ID': 'R2_ACCOUNT_ID', 'ATLAS_R2_ARCHIVE_BUCKET_NAME': 'R2_ARCHIVE_BUCKET_NAME'}
for line in open(key_file):
    k, sep, v = line.strip().removeprefix('export ').partition('=')
    if sep and k in names:
        env[names[k]] = v.strip('"\'')
os.remove(key_file)
missing = [v for v in names.values() if v not in env]
if missing:
    sys.exit('key file lacks: ' + ', '.join(missing))

def sh(cmd, **kw):
    subprocess.run(cmd, shell=True, check=True, executable='/bin/bash', **kw)

base = 'https://nodejs.org/dist/latest-v24.x/'
sums = urllib.request.urlopen(base + 'SHASUMS256.txt').read().decode()
digest, tar = next(l.split() for l in sums.splitlines() if l.endswith('linux-x64.tar.xz'))
if not os.path.exists('/content/node/bin/node'):
    urllib.request.urlretrieve(base + tar, '/content/node.tar.xz')
    sh("echo '%s  /content/node.tar.xz' | sha256sum -c - && mkdir -p /content/node && tar -xf /content/node.tar.xz -C /content/node --strip-components=1" % digest)
env['PATH'] = '/content/node/bin:' + env['PATH']

if not os.path.exists('/content/atlas/node_modules'):
    sh('git clone -q https://github.com/Transit-Atlas/Atlas.git /content/atlas && git -C /content/atlas checkout -q %s' % job['sha'])
    sh('npm ci --ignore-scripts --no-audit --no-fund --loglevel=error', cwd='/content/atlas', env=env)
sh('mkdir -p scripts/research/coverage-grid/src && cp /content/service-day.ts scripts/research/coverage-grid/src/', cwd='/content/atlas')
for slug in job['slugs']:
    r = subprocess.run(['npx', 'tsx', 'scripts/research/coverage-grid/src/service-day.ts', slug, '/content/out', '/content/mdb.json'],
                       cwd='/content/atlas', env=env, capture_output=True, text=True)
    # Pipeline lines stay on the machine: only this script's own progress lines are printed.
    print('\n'.join(l for l in r.stdout.splitlines() if l.startswith(slug)), flush=True)
    if r.returncode:
        print(slug, 'FAILED:', r.stderr.strip()[-1500:], flush=True)
sh('mkdir -p /content/out && tar -czf /content/out.tgz -C /content out')
