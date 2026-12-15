"""P4d step 4: the small model sees only the leftovers of the code steps, never the whole answer.

For each name still flagged after p4d_checker.mts, GLiNER (urchade/gliner_large-v2.1, Apache-2.0, pinned revision) reads
the one sentence that holds it and answers a narrow question: is this span an organisation, office, installation or
person? A leftover that GLiNER does not tag (no entity overlapping the name at or above the threshold) is dropped as a
description ("Deep Dive Agency Research"). Identifier, vehicle and acronym flags never go to the model.
Threshold and labels are fixed here; they are chosen on the build split only.

    python p4d_leftovers.py IN_CHECKER.json OUT.json
"""
import json, re, sys, time

GLINER = ('urchade/gliner_large-v2.1', 'abd49a1f1ebc12af1be84d06f6848221cf96dcad')
LABELS = ['organization', 'government agency', 'government office', 'military installation', 'person']
THRESH = float(__import__('os').environ.get('P4D_THRESH', '0.3'))  # swept on build only


def norm(s):
    return re.sub(r'[^a-z0-9]+', ' ', s.lower()).strip()


def main():
    src, dst = sys.argv[1], sys.argv[2]
    data = json.load(open(src))
    from gliner import GLiNER
    g = GLiNER.from_pretrained(GLINER[0], revision=GLINER[1])
    t0, calls = time.time(), 0
    tp = fp = fn = tn = 0
    for p in data['per_answer']:
        keep = []
        for l in p['leftovers']:
            # Acronyms are not asked: one capitalised token in a sentence is too little for the model to judge.
            if not l['name'] or not l['sentence'] or re.fullmatch(r'[A-Z0-9&]{2,8}', l['name']):
                keep.append({**l, 'model': 'not asked'})
                continue
            calls += 1
            ents = g.predict_entities(l['sentence'], LABELS, threshold=THRESH)
            n = norm(l['name'])
            hit = [e for e in ents if norm(e['text']) and (norm(e['text']) in n or n in norm(e['text']))]
            best = max((e['score'] for e in hit), default=0.0)
            if hit:
                keep.append({**l, 'model': 'entity', 'score': round(best, 3)})
            else:
                l['model'] = 'not an entity'
        p['final'] = keep
        pos, inv = bool(keep), bool(p['judge_invented'])
        tp += pos and inv; fp += pos and not inv; fn += (not pos) and inv; tn += (not pos) and not inv
    secs = time.time() - t0
    s = {'n': len(data['per_answer']), 'model_calls': calls, 'model_seconds_per_answer': round(secs / len(data['per_answer']), 3),
         'threshold': THRESH, 'tp': tp, 'fp': fp, 'fn': fn, 'tn': tn, 'recall': round(tp / (tp + fn), 3), 'fpr': round(fp / (fp + tn), 3)}
    json.dump({**s, 'per_answer': data['per_answer']}, open(dst, 'w'), indent=1)
    print(json.dumps(s))


if __name__ == '__main__':
    main()
