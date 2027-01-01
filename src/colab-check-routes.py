# CIV-5824: counts three weekday routes per agency, in the first and last year compared, from the raw timetable
# without Atlas code. Runs on the Colab machine after the study. /content/routes.json lists
# {slug, year, readWeek, zip, routes: [{route, trips, first, last}]}; zips come from the study's cache.
import csv, datetime as dt, hashlib, io, json, zipfile

def tables(z):
    names = {n.rsplit('/', 1)[-1]: n for n in z.namelist() if not n.startswith('__MACOSX')}
    if 'trips.txt' in names:
        def read(name):
            if name not in names: return
            for r in csv.DictReader(io.TextIOWrapper(z.open(names[name]), 'utf-8-sig')):
                yield {k.strip(): (v or '').strip() for k, v in r.items() if k}
        yield read
    for n in z.namelist():
        if n.lower().endswith('.zip'): yield from tables(zipfile.ZipFile(io.BytesIO(z.read(n))))

secs = lambda s: (lambda h, m, x: h * 60 + m + x / 60)(*map(int, s.split(':')))
norm = lambda s: s.lstrip('0') or s

for item in json.load(open('/content/routes.json')):
    date = item['readWeek']
    wd = dt.datetime.strptime(date, '%Y%m%d').strftime('%A').lower()
    want = {norm(r['route']) for r in item['routes']}
    starts = {}
    z = zipfile.ZipFile('/content/cache/' + hashlib.sha256(item['zip'].encode()).hexdigest())
    for read in tables(z):
        on = {r['service_id'] for r in read('calendar.txt') if r[wd] == '1' and r['start_date'] <= date <= r['end_date']}
        for r in read('calendar_dates.txt'):
            if r['date'] == date: (on.add if r['exception_type'] == '1' else on.discard)(r['service_id'])
        names = {r['route_id']: norm(r.get('route_short_name') or r.get('route_long_name') or r['route_id']) for r in read('routes.txt')}
        trips = {r['trip_id']: names[r['route_id']] for r in read('trips.txt') if r['service_id'] in on and names[r['route_id']] in want}
        first = {}
        for r in read('stop_times.txt'):
            t, when = r['trip_id'], r.get('departure_time') or r.get('arrival_time')
            if t in trips and when:
                q = int(r['stop_sequence'])
                if t not in first or q < first[t][0]: first[t] = (q, secs(when))
        repeats = {}
        for r in read('frequencies.txt'):
            if r['trip_id'] in first:
                t = secs(r['start_time'])
                while t < secs(r['end_time']):
                    repeats.setdefault(r['trip_id'], []).append(t)
                    t += int(r['headway_secs']) / 60
        for t, (q, when) in first.items():
            starts.setdefault(trips[t], []).extend(repeats.get(t, [when]))
    for x in item['routes']:
        v = sorted(starts.get(norm(x['route']), []))
        raw = [len(v), v[0], v[-1]] if v else [0, None, None]
        same_last = bool(v) and abs(raw[2] - x['last']) < 1
        same_trips = raw[0] == x['trips']
        same_first = x['first'] is None or (bool(v) and abs(raw[1] - x['first']) < 1)
        print('R', json.dumps([item['slug'], item['year'], x['route'], same_trips, same_first, same_last, raw, [x['trips'], x['first'], x['last']]]), flush=True)
