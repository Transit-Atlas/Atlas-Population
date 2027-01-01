# CIV-5824: proves each result's year from the dates inside the timetable it was read from, without Atlas code.
# Runs on the Colab machine after the study. /content/check.json lists {slug, year, refDate, readWeek, zip}.
import csv, datetime as dt, hashlib, io, json, os, urllib.request, zipfile

rows = json.load(open('/content/check.json'))
env = {}
if os.path.exists('/content/r2-ro.env'):
    for line in open('/content/r2-ro.env'):
        k, sep, v = line.strip().removeprefix('export ').partition('=')
        if sep: env[k] = v.strip('"\'')
    os.remove('/content/r2-ro.env')
reads = 0
s3 = None

def fetch(at):
    global reads, s3
    f = '/content/cache/' + hashlib.sha256(at.encode()).hexdigest()
    if os.path.exists(f):
        return open(f, 'rb').read()
    if at.startswith('http'):
        data = urllib.request.urlopen(urllib.request.Request(at, headers={'User-Agent': 'study-check'}), timeout=600).read()
    else:
        if s3 is None:
            import boto3
            s3 = boto3.client('s3', endpoint_url='https://%s.r2.cloudflarestorage.com' % env['ATLAS_R2_ACCOUNT_ID'], region_name='auto',
                              aws_access_key_id=env['ATLAS_R2_RO_KEY_ID'], aws_secret_access_key=env['ATLAS_R2_RO_SECRET'])
        reads += 1
        data = s3.get_object(Bucket=env['ATLAS_R2_ARCHIVE_BUCKET_NAME'], Key=at)['Body'].read()
    os.makedirs('/content/cache', exist_ok=True)
    open(f, 'wb').write(data)
    return data

day = lambda s: dt.datetime.strptime(s.strip(), '%Y%m%d').date()

def calendars(z, out):
    # out: list of (first, last, weekdays or None, removed-dates set) per service, across nested zips too.
    names = {n.rsplit('/', 1)[-1]: n for n in z.namelist() if not n.startswith('__MACOSX')}
    def table(name):
        if name not in names: return []
        return [{k.strip(): (v or '').strip() for k, v in r.items() if k} for r in csv.DictReader(io.TextIOWrapper(z.open(names[name]), 'utf-8-sig'))]
    removed = {}
    added = []
    for r in table('calendar_dates.txt'):
        if r['exception_type'] == '1': added.append(day(r['date']))
        else: removed.setdefault(r['service_id'], set()).add(day(r['date']))
    for r in table('calendar.txt'):
        wd = [r[d] == '1' for d in ('monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday')]
        if any(wd): out.append((day(r['start_date']), day(r['end_date']), wd, removed.get(r['service_id'], set())))
    out.extend((d, d, None, set()) for d in added)
    for n in z.namelist():
        if n.lower().endswith('.zip'): calendars(zipfile.ZipFile(io.BytesIO(z.read(n))), out)

results = []
for row in rows:
    try:
        spans = []
        calendars(zipfile.ZipFile(io.BytesIO(fetch(row['zip']))), spans)
        if not spans: raise ValueError('no calendar in the zip')
        first, last = min(s[0] for s in spans), max(s[1] for s in spans)
        w = day(row['readWeek'])
        monday = w - dt.timedelta(days=w.weekday())
        week = [monday + dt.timedelta(days=i) for i in range(7)]
        running = sum(1 for d in week if any(a <= d <= b and (wd is None or (wd[d.weekday()] and d not in gone)) for a, b, wd, gone in spans))
        years = {str(row['year']), row['refDate'].replace('-', '')[:4], row['readWeek'][:4]}
        ref = day(row['refDate'].replace('-', ''))
        results.append(dict(row, first=str(first), last=str(last), daysRunning=running, refInside=first <= ref <= last,
                            ok=len(years) == 1 and first <= w <= last and running >= 5))
    except Exception as e:
        results.append(dict(row, ok=False, error=type(e).__name__ + ': ' + str(e)[:150]))
    r = results[-1]
    if not r['ok'] or not r.get('refInside'):
        print('LOOK', r['slug'], r['year'], r['refDate'], r['readWeek'], r.get('first'), r.get('last'), r.get('daysRunning'), r.get('error', ''), flush=True)
json.dump(results, open('/content/check-out.json', 'w'))
print('checked', len(results), 'ok', sum(r['ok'] for r in results), 'storage reads', reads)
