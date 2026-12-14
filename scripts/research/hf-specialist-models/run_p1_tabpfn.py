"""P1: TabPFN-v2 (Prior-Labs/TabPFN-v2-clf) on T4 incumbent retention, zero training.

Support set (in-context) = the 109 scored T4 dev cases (scripts/incumbent-eval/labels.json). Scored blind on:
  - holdout 47: finder hold-out labels (labels-holdout.json), facts frozen in docs/benchmarks/runs/2026-12-08/finder-holdout/
  - post-cutoff 58: T4 post-cutoff v3 (labels-postcutoff-all.json)
No label of a scored set is read before prediction; labels are joined only in the scoring step. Nothing is tuned:
feature sets, model file, seed and pass marks are fixed in docs/research/hf-specialist-models/p1-plan.md before the run.

Comparators under the SAME protocol (fit on 109, predict the set): the T4 no-model logistic baseline (identical
features and fitting code to run-eval.mts). Ledger rows (LOO baselines, LLM rows) are quoted from the ledger, not here.

    TABPFN_MODEL=/path/tabpfn-v2-classifier-finetuned-zk73skhh.ckpt python run_p1_tabpfn.py \
        --dev /tmp/t4/parents-109.json --post /tmp/t4/parents-58.json --out docs/benchmarks/runs/2026-12-14/hf-p1-tabpfn
"""
import argparse, json, math, os, re, sys, time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from t4_score import summarize  # noqa: E402

ROOT = Path(__file__).resolve().parents[3]
IE = ROOT / 'scripts' / 'incumbent-eval'


def num(v):
    try:
        f = float(v)
        return f if math.isfinite(f) else None
    except (TypeError, ValueError):
        return None


def facts(p):
    return {'start': p.get('start'), 'end': p.get('end'), 'offers': num(p.get('offers')), 'set_aside': p.get('set_aside'),
            'extent_competed': p.get('extent_competed'), 'value': num(p.get('base_and_all_options')),
            'agency': p.get('agency') or p.get('sub_agency'), 'psc': p.get('psc'), 'naics': p.get('naics')}


def years(f):
    from datetime import date
    if f['start'] and f['end']:
        d = (date.fromisoformat(f['end'][:10]) - date.fromisoformat(f['start'][:10])).days * 864e5
        return d / 3.156e10
    return 3


def base5(f):
    """run-eval.mts features() without the intercept, same transforms and defaults."""
    sa = f['set_aside'] or ''
    return [math.log1p(f['offers'] if f['offers'] is not None else 2),
            1.0 if re.search(r'SET.ASIDE|8A|HUBZONE|SDVOSB|WOMEN|BUY INDIAN', sa, re.I) and not re.search(r'NO SET ASIDE', sa, re.I) else 0.0,
            1.0 if re.search(r'EXCLUSION|SAP', f['extent_competed'] or '', re.I) else 0.0,
            math.log10(max(1e5, f['value'] if f['value'] is not None else 1e7)) - 7, years(f) / 5]


def fit_predict(train_x, train_y, x):
    """run-eval.mts fitPredict(): 500 steps of gradient descent, lr 0.5, L2 0.01, intercept first."""
    X = [[1.0] + r for r in train_x]
    w = [0.0] * len(X[0])
    for _ in range(500):
        g = [0.0] * len(w)
        for xi, yi in zip(X, train_y):
            p = 1 / (1 + math.exp(-sum(a * b for a, b in zip(xi, w))))
            for j, v in enumerate(xi):
                g[j] += (p - (1 if yi else 0)) * v
        w = [v - 0.5 * (g[j] / len(X) + 0.01 * v) for j, v in enumerate(w)]
    xx = [1.0] + x
    return 1 / (1 + math.exp(-sum(a * b for a, b in zip(xx, w))))


def load_parents(paths):
    out = {}
    for p in paths:
        for r in json.load(open(p))['parents']:
            out[r['piid']] = r
    return out


def scored(labels_file):
    L = json.load(open(labels_file))['labels']
    return {k: v['outcome'] == 'KEPT' for k, v in L.items() if v['outcome'] in ('KEPT', 'LOST')}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dev', required=True)
    ap.add_argument('--post', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--seeds', default='0,1,2,3,4')
    a = ap.parse_args()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)

    dev_lab = scored(IE / 'labels.json')
    dev_par = load_parents([a.dev])
    missing = [k for k in dev_lab if k not in dev_par]
    if missing:
        raise SystemExit(f'dev facts missing for {missing}')
    dev_ids = sorted(dev_lab)
    Xd = [base5(facts(dev_par[k])) for k in dev_ids]
    yd = [dev_lab[k] for k in dev_ids]

    # Fidelity: LOO logistic on rebuilt facts vs archived 2026-12-06 baseline rows.
    arch = {r['id']: r['p_keep'] for r in json.load(open(ROOT / 'docs/benchmarks/runs/2026-12-06/incumbent-eval/runs/facts/baseline.json'))['rows']}
    loo = {k: fit_predict([x for j, x in enumerate(Xd) if j != i], [y for j, y in enumerate(yd) if j != i], Xd[i]) for i, k in enumerate(dev_ids)}
    diffs = sorted(((abs(loo[k] - arch[k]), k) for k in dev_ids), reverse=True)
    fidelity = {'max_abs_diff': diffs[0][0], 'cases_diff_gt_0.01': sum(1 for d, _ in diffs if d > 0.01), 'worst': diffs[:5]}
    print('fidelity vs archived baseline:', fidelity)

    sets = {
        'holdout47': (scored(IE / 'labels-holdout.json'),
                      load_parents([ROOT / 'docs/benchmarks/runs/2026-12-08/finder-holdout/parents-a.json',
                                    ROOT / 'docs/benchmarks/runs/2026-12-08/finder-holdout/parents-b.json'])),
        'postcutoff58': (scored(IE / 'labels-postcutoff-all.json'), load_parents([a.post])),
    }
    overlap = {n: sorted(set(lab) & set(dev_lab)) for n, (lab, _) in sets.items()}
    if any(overlap.values()):
        raise SystemExit(f'scored set overlaps the support set: {overlap}')

    import numpy as np
    from tabpfn import TabPFNClassifier
    model_path = os.environ['TABPFN_MODEL']
    results, preds = {}, {}
    for name, (lab, par) in sets.items():
        ids = sorted(lab)
        miss = [k for k in ids if k not in par]
        if miss:
            raise SystemExit(f'{name}: facts missing for {miss}')
        Xt = [base5(facts(par[k])) for k in ids]  # features only; labels joined below for scoring
        p_log = [fit_predict(Xd, yd, x) for x in Xt]
        per_seed = []
        for s in [int(v) for v in a.seeds.split(',')]:
            clf = TabPFNClassifier(model_path=model_path, device='cpu', random_state=s)
            t0 = time.time()
            clf.fit(np.array(Xd), np.array(yd, dtype=int))
            proba = clf.predict_proba(np.array(Xt))
            kept_col = list(clf.classes_).index(1)
            per_seed.append({'seed': s, 'p': [float(v[kept_col]) for v in proba], 'seconds': time.time() - t0})
        rows = lambda p: [{'id': k, 'kept': lab[k], 'p_keep': p[i]} for i, k in enumerate(ids)]
        primary = per_seed[0]
        res = {
            'tabpfn_v2_seed0': summarize('TabPFN-v2-clf (seed 0)', 'base5', rows(primary['p'])),
            'logistic_109_to_set': summarize('logistic, fit on 109 (same protocol)', 'base5', rows(p_log)),
            'tabpfn_seed_auc': [summarize('s', 'x', rows(ps['p']), bootstrap=0)['auc'] for ps in per_seed],
            'tabpfn_seed_brier_skill': [summarize('s', 'x', rows(ps['p']), bootstrap=0)['brier_skill'] for ps in per_seed],
            'cpu_seconds_per_seed': [round(ps['seconds'], 2) for ps in per_seed],
        }
        results[name] = res
        preds[name] = {'ids': ids, 'kept': [lab[k] for k in ids], 'logistic': p_log, 'tabpfn': per_seed}
        print(name, json.dumps({k: v for k, v in res.items()}, default=str, indent=1))
    json.dump({'fidelity': fidelity, 'results': results, 'model_path': os.path.basename(model_path),
               'run_at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())}, open(out / 'results.json', 'w'), indent=1, default=str)
    json.dump(preds, open(out / 'predictions.json', 'w'))


if __name__ == '__main__':
    main()
