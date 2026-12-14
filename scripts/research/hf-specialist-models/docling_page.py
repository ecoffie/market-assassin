"""P5: run ibm-granite/granite-docling-v2-{500m,2b} on page images (CPU), write DocLang + Markdown per page.

    python docling_page.py --model ibm-granite/granite-docling-v2-500m --revision <sha> --out DIR page1.png page2.png ...
Follows the model card's Transformers quick start (density router, greedy decoding). float32 on CPU.
"""
import argparse, json, time
from pathlib import Path

import torch
from PIL import Image
from transformers import AutoModelForImageTextToText, AutoProcessor
from docling_core.transforms.deserializer.doclang import DocLangDocDeserializer

ap = argparse.ArgumentParser()
ap.add_argument('--model', required=True)
ap.add_argument('--revision', required=True)
ap.add_argument('--out', required=True)
ap.add_argument('--max-new-tokens', type=int, default=8192)
ap.add_argument('pages', nargs='+')
a = ap.parse_args()
out = Path(a.out); out.mkdir(parents=True, exist_ok=True)
torch.set_num_threads(max(1, torch.get_num_threads()))
proc = AutoProcessor.from_pretrained(a.model, revision=a.revision)
model = AutoModelForImageTextToText.from_pretrained(a.model, revision=a.revision, dtype=torch.float32).eval()
log = []
for p in a.pages:
    img = Image.open(p).convert('RGB')
    msgs = [{'role': 'user', 'content': [{'type': 'image', 'image': img}, {'type': 'text', 'text': '<doclang>'}]}]
    prep = lambda fine: proc.apply_chat_template(msgs, add_generation_prompt=True, tokenize=True, return_dict=True,
                                                 return_tensors='pt', processor_kwargs={'fine_route': fine})
    t0 = time.time()
    inputs = prep(False)
    # The 2b checkpoint ships no density router (config has no density_router_hidden_size): it always
    # runs the standard route, so fine_route is recorded as None there.
    fine = None
    if getattr(model.config, 'density_router_hidden_size', None):
        fine = bool(model.model.predict_fine_route(inputs['pixel_values'], inputs['pixel_attention_mask'])[0])
    if fine:
        inputs = prep(True)
    with torch.inference_mode():
        o = model.generate(**inputs, max_new_tokens=a.max_new_tokens, do_sample=False)
    gen = o[0, inputs['input_ids'].shape[1]:]
    dl = proc.decode(gen, skip_special_tokens=False).removesuffix(proc.tokenizer.eos_token)
    stem = Path(p).stem
    (out / f'{stem}.doclang').write_text(dl)
    try:
        md = DocLangDocDeserializer().deserialize_str(dl).export_to_markdown()
        err = None
    except Exception as e:  # recorded, never hidden
        md, err = '', repr(e)[:300]
    (out / f'{stem}.md').write_text(md)
    rec = {'page': stem, 'seconds': round(time.time() - t0, 1), 'fine_route': fine, 'new_tokens': int(gen.shape[0]),
           'hit_token_cap': int(gen.shape[0]) >= a.max_new_tokens, 'md_chars': len(md), 'deserialize_error': err}
    log.append(rec); print(json.dumps(rec), flush=True)
(out / 'log.json').write_text(json.dumps({'model': a.model, 'revision': a.revision, 'pages': log}, indent=1))
