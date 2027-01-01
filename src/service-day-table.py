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
for slug in wanted:
    f = os.path.join(results, slug + '.json')
    if not os.path.exists(f):
        gaps.append(f'- {slug}: not read yet')
        continue
    years = json.load(open(f))['years']
    done += 1
    read = [e for e in years if 'days' in e]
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
    for day in table:
        A, B = rows(a['days'][day]), rows(b['days'][day])
        if not A or not B:
            table[day].append(f'| {slug} | {a["year"]}→{b["year"]} | {len(A)}→{len(B)} | no service in one year | | | | |')
            continue
        both = [k for k in A if k in B]
        share = lambda n: f'{100 * n / len(both):.0f}%' if both else '-'
        table[day].append('| ' + ' | '.join([
            slug, f'{a["year"]}→{b["year"]}', f'{len(A)}→{len(B)}',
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
body += ['\n### Fewer than two years read (no comparison)\n', ', '.join(one_year) or 'none',
         '\n### Agencies and years not read\n', *(gaps or ['none']),
         f'- Not tried, no dated History periods: {", ".join(NOT_TRIED)}']
text = open(doc).read()
i, j = text.index('<!-- TABLE -->') + len('<!-- TABLE -->'), text.index('<!-- /TABLE -->')
open(doc, 'w').write(text[:i] + '\n' + '\n'.join(body) + '\n' + text[j:])
print(done, 'of', len(wanted))
