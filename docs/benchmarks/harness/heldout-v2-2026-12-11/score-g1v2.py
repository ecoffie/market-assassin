import json,collections,sys
import os; H=os.path.dirname(os.path.abspath(__file__))+'/'
g=json.load(open(H+'grades-pooled.json')); t=json.load(open(H+'thoroughness.json'))
crit=collections.defaultdict(int); allf=collections.defaultdict(int); runc=collections.defaultdict(lambda: collections.defaultdict(int))
inv=collections.defaultdict(int); fail=collections.defaultdict(int); n=collections.defaultdict(int); cost=collections.defaultdict(float)
for r in g['results']:
  for s,x in r['systems'].items():
    n[s]+=1; cost[s]+=x.get('cost_usd') or 0
    if x.get('failed') or x.get('judge_error'): fail[s]+=1
    crit[s]+=x.get('covered_critical',0); allf[s]+=x.get('covered',0); runc[s][r['run']]+=x.get('covered_critical',0)
    inv[s]+=len(x.get('invented') or [])
D=collections.defaultdict(lambda:[0,0,0,0])
for x in t['rows']:
  d=D[x['system']]; d[0]+=x.get('dimensions_investigated',0); d[1]+=x.get('dimensions_total',0); d[2]+=x.get('recommendations_supported',0); d[3]+=x.get('recommendations',0)
print(f"{'system':28} crit  all  runs(crit)   inv fail  dims     recs supp  cost")
for s in sorted(n):
  d=D[s]; print(f"{s:28} {crit[s]:4} {allf[s]:4}  {dict(sorted(runc[s].items()))!s:14} {inv[s]:3} {fail[s]:3}/{n[s]} {d[0]}/{d[1]:<5} {d[2]}/{d[3]} {d[2]/max(1,d[3]):.2f}  ${cost[s]:.2f}")
print()
allpass=True
for m in ['haiku-5.5-medium','luna-6-medium']:
  h,nat,dep=m+'+harness2',m,m+'+depth'
  wins=sum(runc[h][r]>runc[nat][r] for r in ('1','2','3'))
  sh=lambda s: D[s][2]/max(1,D[s][3])
  checks={'crit > natural':crit[h]>crit[nat],'crit > depth':crit[h]>crit[dep],'beats natural >=2/3 runs (%d)'%wins:wins>=2,
   'dims >= natural':D[h][0]>=D[nat][0],'invented <= natural':inv[h]<=inv[nat],'supported share >= natural':sh(h)>=sh(nat),
   'completion >=95%':(n[h]-fail[h])/max(1,n[h])>=0.95}
  for k,v in checks.items(): print(m,k,'PASS' if v else 'FAIL'); allpass&=v
print('G1v2', 'MET' if allpass else 'NOT MET'); print('judge cost', round(g['judge_cost_usd'],2), round(t['judge_cost_usd'],2))
