#!/usr/bin/env python3
# CIV-5824: fills the write-up's tables from the per-agency result files.
#   python3 -I service-day-table.py <results dir> <history-agencies.json> <write-up.md>
# Rewrites everything between the TABLE markers. Route names are matched ignoring leading zeros.
import json, os, sys, statistics as st

results, agencies_file, doc = sys.argv[1:4]
slugs = json.load(open(agencies_file))['slugs']
NOT_TRIED = ['ddot', 'grt', 'halifax', 'metrostlouis', 'miami-dade-transit', 'rtd-denver']
wanted = [s for s in slugs if s not in NOT_TRIED]
hm = lambda m: f'{int(m)//60:02d}:{int(m)%60:02d}'

def rows(day):
    out = {}
    for r in day['perRoute']:
        k = r['route'].lstrip('0') or r['route']
        o = out.get(k)
        out[k] = dict(r) if not o else {**o, 'trips': o['trips'] + r['trips'], 'last': max(o['last'], r['last'])}
    return out

table = {d: [] for d in ('Weekday', 'Saturday', 'Sunday')}
gaps, done, one_year = [], 0, []
extra, undated, tally = [], [], {'last': [], 'first': [], 'evening': [], 'late': []}
for slug in wanted:
    f = os.path.join(results, slug + '.json')
    if not os.path.exists(f):
        gaps.append(f'- {slug}: not read yet')
        continue
    years = json.load(open(f))['years']
    done += 1
    read = [e for e in years if 'days' in e]
    absent = [str(y) for y in range(2019, 2027) if y not in {e['year'] for e in years}]
    if absent:
        undated.append(f'- {slug}: {", ".join(absent)}')
    lost = {}
    for e in years:
        if 'days' not in e:
            why = e.get('failed') or ('no zip listed anywhere' if e.get('missing') == 'no zip listed anywhere' else 'the zips found miss the date or lack published routes')
            lost.setdefault(why, []).append(str(e['year']))
    if lost:
        gaps.append(f'- {slug}: ' + '; '.join(f'{", ".join(v)} not read ({k})' for k, v in lost.items()))
    if len(read) < 2:
        one_year.append(f'{slug} ({", ".join(str(e["year"]) for e in read) or "no year"})')
        continue
    a, b = read[0], read[-1]
    A, B = rows(a['days']['Weekday']), rows(b['days']['Weekday'])
    both = [k for k in A if k in B]
    if both:
        med = lambda M, f: st.median(M[k][f] for k in both if M[k][f] is not None)
        total = lambda M, f: sum(M[k][f] for k in both)
        pct = lambda f: f'{total(A, f):,}→{total(B, f):,}'
        extra.append(f'| {slug}{" †" if slug == "stm" else ""} | {a["year"]}→{b["year"]} | {len(both)} | {hm(med(A, "first"))}→{hm(med(B, "first"))} | {pct("evening")} | {pct("late")} |')
        tally['last'].append((slug, med(B, 'last') - med(A, 'last')))
        tally['first'].append((slug, med(B, 'first') - med(A, 'first')))
        for f in ('evening', 'late'):
            if total(A, f):
                tally[f].append((slug, 100 * (total(B, f) / total(A, f) - 1)))
    for day in table:
        A, B = rows(a['days'][day]), rows(b['days'][day])
        if not A or not B:
            table[day].append(f'| {slug} | {a["year"]}→{b["year"]} | {len(A)}→{len(B)} | no service in one year | | | | |')
            continue
        both = [k for k in A if k in B]
        share = lambda n: f'{100 * n / len(both):.0f}%' if both else '-'
        table[day].append('| ' + ' | '.join([
            slug + (' †' if slug == 'stm' else ''), f'{a["year"]}→{b["year"]}', f'{len(A)}→{len(B)}',
            f'{sum(r["trips"] for r in A.values()):,}→{sum(r["trips"] for r in B.values()):,}',
            f'{hm(st.median(r["last"] for r in A.values()))}→{hm(st.median(r["last"] for r in B.values()))}',
            f'{len(both)}: {hm(st.median(A[k]["last"] for k in both))}→{hm(st.median(B[k]["last"] for k in both))}' if both else '0',
            share(sum(A[k]['last'] - B[k]['last'] >= 30 for k in both)),
            share(sum(B[k]['last'] - A[k]['last'] >= 30 for k in both)),
        ]) + ' |')

head = '| Agency | Years | Routes | Trips, all routes | Median last start, all routes | Same routes: median last start | Same routes ending 30+ min earlier | 30+ min later |\n|---|---|---|---|---|---|---|---|'
body = [f'**{done} of {len(wanted)} agencies read so far.** Earliest year read against latest year read, which is not 2019 for every agency.']
for day, lines in table.items():
    body += [f'\n### {day}\n', head, *lines]
body += ['\n### Weekday, same routes: first start, evening trips (7 to 11 PM) and late trips (11 PM to 2 AM)\n',
         '| Agency | Years | Same routes | Median first start | Evening trips | Late trips |\n|---|---|---|---|---|---|', *extra]
body += ['\n### Years with no dated History period\n', *(undated or ['none'])]
body += ['\n### Fewer than two years read (no comparison)\n', ', '.join(one_year) or 'none',
         '\n### Agencies and years not read\n', *(gaps or ['none']),
         f'- Not tried, no dated History periods: {", ".join(NOT_TRIED)}']
text = open(doc).read()
i, j = text.index('<!-- TABLE -->') + len('<!-- TABLE -->'), text.index('<!-- /TABLE -->')
open(doc, 'w').write(text[:i] + '\n' + '\n'.join(body) + '\n' + text[j:])
print(done, 'of', len(wanted))
for f, limit in (('last', 15), ('first', 15), ('evening', 5), ('late', 5)):
    low = [f'{s} {v:+.0f}' for s, v in tally[f] if v <= -limit]
    high = [s for s, v in tally[f] if v >= limit]
    print(f, 'agencies', len(tally[f]), 'down', len(low), low, 'up', len(high))
