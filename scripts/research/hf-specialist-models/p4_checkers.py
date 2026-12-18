"""P4 (checkers only): replay recorded answers through two small open checkers. No model runs inside the harness.

  1. urchade/gliner_large-v2.1: zero-shot entities in the answer; an organisation / office / person / contract-number
     entity is GROUNDED when its normalised text occurs in the raw tool JSON of that answer, else FLAGGED.
  2. vectara/hallucination_evaluation_model (HHEM-2.1-open): per answer sentence, consistency with the tool evidence.
     Evidence is cut into ~1,200-character chunks; the sentence's score is the max over its 4 best-overlapping chunks.
     A sentence below 0.5 is FLAGGED.

Input: transcript JSON files in the scripts/eval/mcp-arm shape ({answer, tool_calls:[{tool, args, result_excerpt}]}).
    python p4_checkers.py --out OUT.json transcript1.json transcript2.json ...
Settings are fixed here, not tuned: labels, thresholds 0.5, chunking.
"""
import argparse, json, re, sys, time
from pathlib import Path

GLINER = ('urchade/gliner_large-v2.1', 'abd49a1f1ebc12af1be84d06f6848221cf96dcad')
HHEM = ('vectara/hallucination_evaluation_model', 'de9a5e6ba9ba49531a022dba17e35ffeb2a6fad8')
LABELS = ['organization', 'government agency', 'government office', 'person', 'contract number']
CHECKED = set(LABELS)
ENT_T, HHEM_T, CHUNK, TOPK = 0.5, 0.5, 1200, 4


def norm(s):
    return re.sub(r'[^a-z0-9]+', ' ', s.lower()).strip()


def sentences(text):
    text = re.sub(r'[*_#`>|]', ' ', text)
    parts = re.split(r'(?<=[.!?])\s+|\n+', text)
    return [p.strip() for p in parts if len(p.strip()) >= 25]


def evidence_of(t):
    return '\n'.join(str(c.get('result_excerpt') or '') for c in t.get('tool_calls', []))


def chunks(ev):
    return [ev[i:i + CHUNK] for i in range(0, len(ev), CHUNK)] or ['']


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--out', required=True)
    ap.add_argument('files', nargs='+')
    a = ap.parse_args()
    from gliner import GLiNER
    from transformers import AutoModelForSequenceClassification
    g = GLiNER.from_pretrained(GLINER[0], revision=GLINER[1])
    h = AutoModelForSequenceClassification.from_pretrained(HHEM[0], revision=HHEM[1], trust_remote_code=True).eval()
    results = []
    for f in a.files:
        t = json.load(open(f))
        ans, ev = t.get('answer') or '', evidence_of(t)
        nev = ' ' + norm(ev) + ' '
        t0 = time.time()
        ents = []
        for s in sentences(ans):
            for e in g.predict_entities(s, LABELS, threshold=ENT_T):
                if e['label'] in CHECKED:
                    ne = norm(e['text'])
                    ents.append({'text': e['text'], 'label': e['label'], 'score': round(e['score'], 3),
                                 'grounded': bool(ne) and f' {ne} ' in nev, 'sentence': s[:200]})
        cks = chunks(ev)
        ck_tok = [set(norm(c).split()) for c in cks]
        sents = []
        for s in sentences(ans):
            st = set(norm(s).split())
            best = sorted(range(len(cks)), key=lambda i: -len(st & ck_tok[i]))[:TOPK]
            sc = h.predict([(cks[i], s) for i in best])
            sents.append({'sentence': s[:300], 'hhem_max': round(float(sc.max()), 3), 'flagged': float(sc.max()) < HHEM_T})
        results.append({'file': f, 'id': t.get('id'), 'run': t.get('run'), 'system': t.get('system'),
                        'entities': ents, 'entities_flagged': [e for e in ents if not e['grounded']],
                        'sentences_flagged': [s for s in sents if s['flagged']], 'n_sentences': len(sents),
                        'evidence_chars': len(ev), 'seconds': round(time.time() - t0, 1)})
        r = results[-1]
        print(f"{Path(f).name}: ents {len(ents)} flagged {len(r['entities_flagged'])} | sents {len(sents)} flagged {len(r['sentences_flagged'])} | {r['seconds']}s", flush=True)
    json.dump({'gliner': GLINER, 'hhem': HHEM, 'labels': LABELS, 'thresholds': {'entity': ENT_T, 'hhem': HHEM_T},
               'chunk': CHUNK, 'topk': TOPK, 'results': results}, open(a.out, 'w'), indent=1)


if __name__ == '__main__':
    main()
