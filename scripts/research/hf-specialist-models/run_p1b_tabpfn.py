"""P1b: TabPFN-v2 on T4 with structured record fields (plan: docs/research/hf-specialist-models/p1b-plan.md).

Same model, sets, scorer and no-peek rules as P1 (run_p1_tabpfn.py). One fixed feature variant: base5 plus five
categoricals (buyer, PSC first character, NAICS sector, place state, competition type), coded from the 109 support
cases only; unseen categories share one OTHER code. Also reports a leave-one-out check on the 109 dev cases
(base5 vs base5+categoricals); it is reported only, never used to choose anything.

    TABPFN_MODEL=/path/tabpfn-v2-classifier-finetuned-zk73skhh.ckpt python run_p1b_tabpfn.py \
        --dev docs/benchmarks/runs/2026-12-14/hf-p1-tabpfn/parents-109.json \
        --post docs/benchmarks/runs/2026-12-14/hf-p1-tabpfn/parents-58.json \
        --out docs/benchmarks/runs/2026-12-14/hf-p1b-tabpfn
"""
import argparse, json, os, sys, time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).parent))
from t4_score import summarize  # noqa: E402
from run_p1_tabpfn import ROOT, IE, base5, facts, load_parents, scored  # noqa: E402

CATS = ('buyer', 'psc1', 'naics2', 'state', 'competed')


def cat_values(p):
    return {'buyer': (p.get('sub_agency') or 'UNK').strip(),
            'psc1': (p.get('psc') or 'U')[:1].upper(),
            'naics2': (p.get('naics') or 'UN')[:2],
            'state': (p.get('pop_state') or 'UNK').strip().upper(),
            'competed': (p.get('extent_competed') or 'UNK').strip().upper()}


def coder(support_rows):
    vocab = {c: {v: i for i, v in enumerate(sorted({cat_values(r)[c] for r in support_rows}))} for c in CATS}
    def code(p):
        v = cat_values(p)
        return [float(vocab[c].get(v[c], len(vocab[c]))) for c in CATS]  # len(vocab) = shared OTHER code
    return code, {c: len(v) for c, v in vocab.items()}


def tabpfn(model_path, seed, cat_idx):
    from tabpfn import TabPFNClassifier
    return TabPFNClassifier(model_path=model_path, device='cpu', random_state=seed,
                            categorical_features_indices=cat_idx or None)


def predict(model_path, seed, cat_idx, Xd, yd, Xt):
    import numpy as np
    clf = tabpfn(model_path, seed, cat_idx)
    clf.fit(np.array(Xd), np.array(yd, dtype=int))
    proba = clf.predict_proba(np.array(Xt))
    k = list(clf.classes_).index(1)
    return [float(v[k]) for v in proba]


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dev', required=True)
    ap.add_argument('--post', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--seeds', default='0,1,2,3,4')
    a = ap.parse_args()
    out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
    model_path = os.environ['TABPFN_MODEL']
    seeds = [int(v) for v in a.seeds.split(',')]

    dev_lab = scored(IE / 'labels.json')
    dev_par = load_parents([a.dev])
    dev_ids = sorted(dev_lab)
    code, vocab_sizes = coder([dev_par[k] for k in dev_ids])
    feats = lambda p: base5(facts(p)) + code(p)
    cat_idx = list(range(5, 10))
    Xd = [feats(dev_par[k]) for k in dev_ids]
    yd = [dev_lab[k] for k in dev_ids]

    # Dev-only LOO check (seed 0): base5 vs base5+categoricals. Note the codes come from all 109, so a category seen
    # only in the held-out case still has its own code here; reported as a rough check only.
    loo = {}
    for name, cols, ci in (('base5', 5, []), ('base5+cats', 10, cat_idx)):
        p = [predict(model_path, 0, ci, [x[:cols] for j, x in enumerate(Xd) if j != i],
                     [y for j, y in enumerate(yd) if j != i], [Xd[i][:cols]])[0] for i in range(len(Xd))]
        loo[name] = summarize(f'TabPFN LOO dev109 {name}', name,
                              [{'id': k, 'kept': yd[i], 'p_keep': p[i]} for i, k in enumerate(dev_ids)])
        print('dev LOO', name, loo[name]['auc'], loo[name]['brier_skill'])

    sets = {
        'holdout47': (scored(IE / 'labels-holdout.json'),
                      load_parents([ROOT / 'docs/benchmarks/runs/2026-12-08/finder-holdout/parents-a.json',
                                    ROOT / 'docs/benchmarks/runs/2026-12-08/finder-holdout/parents-b.json'])),
        'postcutoff58': (scored(IE / 'labels-postcutoff-all.json'), load_parents([a.post])),
    }
    overlap = {n: sorted(set(lab) & set(dev_lab)) for n, (lab, _) in sets.items()}
    if any(overlap.values()):
        raise SystemExit(f'scored set overlaps the support set: {overlap}')

    results, preds = {}, {}
    for name, (lab, par) in sets.items():
        ids = sorted(lab)
        Xt = [feats(par[k]) for k in ids]  # features only; labels joined below for scoring
        unseen = {c: sum(1 for x in Xt if x[5 + i] == vocab_sizes[c]) for i, c in enumerate(CATS)}
        per_seed = []
        for s in seeds:
            t0 = time.time()
            per_seed.append({'seed': s, 'p': predict(model_path, s, cat_idx, Xd, yd, Xt), 'seconds': time.time() - t0})
        rows = lambda p: [{'id': k, 'kept': lab[k], 'p_keep': p[i]} for i, k in enumerate(ids)]
        res = {
            'tabpfn_v2_cats_seed0': summarize('TabPFN-v2-clf base5+categoricals (seed 0)', 'base5+cats', rows(per_seed[0]['p'])),
            'tabpfn_seed_auc': [summarize('s', 'x', rows(ps['p']), bootstrap=0)['auc'] for ps in per_seed],
            'tabpfn_seed_brier_skill': [summarize('s', 'x', rows(ps['p']), bootstrap=0)['brier_skill'] for ps in per_seed],
            'cases_with_unseen_category': unseen,
            'cpu_seconds_per_seed': [round(ps['seconds'], 2) for ps in per_seed],
        }
        results[name] = res
        preds[name] = {'ids': ids, 'kept': [lab[k] for k in ids], 'tabpfn': per_seed}
        print(name, json.dumps(res, default=str, indent=1))
    json.dump({'vocab_sizes_from_109': vocab_sizes, 'dev_loo_check': loo, 'results': results,
               'model_path': os.path.basename(model_path),
               'run_at': time.strftime('%Y-%m-%dT%H:%M:%SZ', time.gmtime())},
              open(out / 'results.json', 'w'), indent=1, default=str)
    json.dump(preds, open(out / 'predictions.json', 'w'))


if __name__ == '__main__':
    main()
