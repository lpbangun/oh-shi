import json,sys,collections
rows=[json.loads(l) for l in open(sys.argv[1])]
c=collections.Counter()
for r in rows:
    if not r.get('ok'): k='error'
    elif r.get('blocked') and not r.get('ats'): k='blocked'
    elif r.get('ats'): k='ats:'+'+'.join(sorted(set(r['ats'])))
    elif r.get('jsonld'): k='jsonld'
    elif r.get('jobLinks',0)>=2: k='custom-with-job-links'
    elif r.get('hiringText'): k='hiring-text-only'
    else: k='nothing'
    c[k]+=1
n=len(rows); print('rendered',n,'avg ms',sum(r.get('ms',0) for r in rows)//max(n,1))
for k,v in c.most_common(): print(f'{k}: {v} ({100*v/n:.0f}%)')
