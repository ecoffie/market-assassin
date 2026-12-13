#!/usr/bin/env python3
"""
Loop 2 patch step for Suite B: GEPA over ONE instruction, the compliance-matrix extraction prompt
(docs/agents/harness-improvement-loop.md, "Step 3"; Eric 2026-12-12: DSPy + GEPA, light mode, deterministic metric).

GEPA (the DSPy team's optimizer, the engine behind dspy.GEPA) is driven here through its adapter interface rather
than a DSPy module, because the program under test is Mindy's TypeScript pipeline: every evaluation runs
scripts/extraction-eval/gepa-eval.mts, i.e. production windows -> student model -> truth gate -> merge -> scorer, with
only the instruction swapped. The metric is caseMetric (src/lib/evals/extraction/gepa.ts), never a judge.

    python3 -m venv ~/.venvs/mindy-gepa && ~/.venvs/mindy-gepa/bin/pip install -r scripts/extraction-eval/gepa/requirements.txt
    ~/.venvs/mindy-gepa/bin/python scripts/extraction-eval/gepa/optimize.py \
        --student "anthropic/claude-haiku-5.5 (medium)" --reflection anthropic/claude-sonnet-5.5 \
        --budget-usd 10 [--draft] [--candidates 6] [--gold-dir ...] [--snap-dir ...]

Output (git-ignored): scripts/extraction-eval/out/gepa/<run>/
    best_instruction.txt   the winner, or the seed when nothing beat it
    report.json            every candidate with its validation scores, the split, the spend, and DRAFT when any gold
                           file is unreviewed
The winner is only a draft. To keep it, write it into compliance-matrix.ts on a branch (apply-candidate.mts), run
the extraction suite before and after, and let the keep-or-drop gate decide (patch-gate.mts). GEPA's own validation
score never opens a PR.
"""
from __future__ import annotations

import argparse
import hashlib
import json
import os
import re
import ssl
import subprocess
import sys
import time
import urllib.request
from pathlib import Path

import gepa
from gepa.core.adapter import EvaluationBatch

HERE = Path(__file__).resolve().parent
EVAL_DIR = HERE.parent
REPO = EVAL_DIR.parent.parent
COMPONENT = "extraction_instruction"

# Same rule as modelErrors in src/lib/evals/extraction/gepa.ts (the TS side re-checks the student).
REFUSED = re.compile(r"^(?:[\w-]+/)?(?:qwen|deepseek|moonshotai|moonshot|kimi|z-ai|zhipu|thudm|glm|baichuan|minimax|01-ai|yi|xiaomi|baidu|tencent|bytedance|stepfun|internlm|alibaba)[/-]", re.I)
REFLECTION_OK = re.compile(r"^(?:anthropic|openai|google)/", re.I)


def seed_instruction() -> str:
    src = (REPO / "src/lib/proposal/compliance-matrix.ts").read_text()
    m = re.findall(r"const SYSTEM_PROMPT = `([\s\S]*?)`;\n", src)
    if len(m) != 1:
        sys.exit("could not read SYSTEM_PROMPT from compliance-matrix.ts")
    # Undo template-literal escapes so the seed is the exact text production sends.
    return m[0].replace("\\`", "`").replace("\\${", "${").replace("\\\\", "\\")


def split_cases(ids: list[str], val_share: float) -> tuple[list[str], list[str]]:
    """Deterministic: order by sha256(id), the first val_share go to validation. Never random, never by score.
    Train and validation never share a case: reflection must not see the cases the winner is chosen on."""
    if len(ids) < 2:
        raise ValueError("need at least 2 cases for disjoint train and validation sets")
    if not 0 < val_share < 1:
        raise ValueError("--val-share must be between 0 and 1")
    ordered = sorted(ids, key=lambda i: hashlib.sha256(f"gepa-split-v1:{i}".encode()).hexdigest())
    n_val = min(len(ordered) - 1, max(1, round(len(ordered) * val_share)))
    return ordered[n_val:], ordered[:n_val]


class Spend:
    def __init__(self, budget: float):
        self.budget, self.student, self.reflection, self.unmeasured = budget, 0.0, 0.0, False

    @property
    def total(self) -> float:
        return self.student + self.reflection

    def over(self) -> bool:
        return self.unmeasured or self.total >= self.budget


class ExtractionAdapter:
    """GEPA adapter: evaluate = gepa-eval.mts on a batch of notice ids; reflection data = its per-case feedback."""

    # GEPA's own reflection prompt proposes the new instruction (no custom proposer).
    propose_new_texts = None

    def __init__(self, args, spend: Spend, log):
        self.args, self.spend, self.log = args, spend, log
        self.draft_cases = 0

    def evaluate(self, batch, candidate, capture_traces=False):
        remaining = max(0.0, self.spend.budget - self.spend.total)
        cmd = ["npx", "tsx", "--tsconfig", "tsconfig.json", "scripts/extraction-eval/gepa-eval.mts",
               "--model", self.args.student, "--budget-usd", f"{remaining:.4f}"]
        if self.args.models:
            cmd += ["--models", self.args.models]
        if self.args.draft:
            cmd.append("--draft")
        if self.args.gold_dir:
            cmd += ["--gold-dir", self.args.gold_dir]
        if self.args.snap_dir:
            cmd += ["--snap-dir", self.args.snap_dir]
        payload = json.dumps({"instruction": candidate[COMPONENT], "notice_ids": list(batch)})
        if self.spend.over():
            raise RuntimeError("budget reached or spend unknown: evaluator not launched")
        # Once launched, the evaluator may have paid for calls before failing (crash, timeout, bad stdout): without a
        # valid cost report, spend is unknown and the stop callback and later checks refuse further work.
        try:
            r = subprocess.run(cmd, input=payload, capture_output=True, text=True, cwd=REPO, timeout=60 * 60)
            if r.returncode != 0:
                raise RuntimeError(f"gepa-eval.mts failed ({r.returncode}):\n{r.stderr[-2000:]}")
            out = json.loads(r.stdout.strip().splitlines()[-1])
            cost = out["cost_usd"]
            if cost is not None:
                cost = float(cost)
        except Exception as e:
            self.spend.unmeasured = True
            self.log({"event": "evaluate_failed", "error": f"{type(e).__name__}: {str(e)[:300]}", "cost_usd": None})
            raise
        if cost is None:
            self.spend.unmeasured = True
        else:
            self.spend.student += cost
        self.draft_cases = max(self.draft_cases, out["draft_cases"])
        by_id = {c["notice_id"]: c for c in out["cases"]}
        cases = [by_id[i] for i in batch]
        self.log({"event": "evaluate", "n": len(cases), "mean": sum(c["score"] for c in cases) / max(1, len(cases)),
                  "errors": [c["error"] for c in cases if c.get("error")], "spent_usd": round(self.spend.total, 4)})
        return EvaluationBatch(outputs=cases, scores=[float(c["score"]) for c in cases],
                               trajectories=cases if capture_traces else None)

    def make_reflective_dataset(self, candidate, eval_batch, components_to_update):
        rows = []
        for c in eval_batch.trajectories or []:
            rows.append({
                "Inputs": f"Solicitation package {c['notice_id']} (windows of its documents are sent to the model with this instruction).",
                "Generated Outputs": f"Extraction score {c['score']}" + (f" (could not run: {c['error']})" if c.get("error") else ""),
                "Feedback": c.get("feedback") or c.get("error") or "",
            })
        return {COMPONENT: rows}


def model_price(base: str, key: str, ctx, model: str):
    """(input, output) USD per 1M tokens from OpenRouter's public model list; None when not listed."""
    try:
        req = urllib.request.Request(f"{base}/models", headers={"Authorization": f"Bearer {key}"})
        with urllib.request.urlopen(req, context=ctx, timeout=60) as resp:
            for m in json.loads(resp.read()).get("data", []):
                if m.get("id") == model:
                    p = m.get("pricing") or {}
                    return float(p["prompt"]) * 1_000_000, float(p["completion"]) * 1_000_000
    except (OSError, ValueError, KeyError, TypeError):
        return None
    return None


def reflection_lm(model: str, spend: Spend, log):
    base = os.environ.get("OPENROUTER_BASE_URL", "https://openrouter.ai/api/v1")
    key = os.environ.get("OPENROUTER_API_KEY", "proxy-injected")
    ca = os.environ.get("SSL_CERT_FILE") or os.environ.get("REQUESTS_CA_BUNDLE")
    ctx = ssl.create_default_context(cafile=ca) if ca and Path(ca).exists() else ssl.create_default_context()
    price = model_price(base, key, ctx, model)
    log({"event": "reflection_price", "model": model, "usd_per_m_in_out": price})

    max_out = 4000

    def call(prompt):
        messages = prompt if isinstance(prompt, list) else [{"role": "user", "content": prompt}]
        # Admit the call only if its worst case fits: prompt at ~3 chars per token plus the full max_out, at the
        # reflection model's listed price. No price -> refused (unknown is never $0).
        chars = sum(len(m["content"]) if isinstance(m.get("content"), str) else len(json.dumps(m.get("content"))) for m in messages)
        if spend.over() or price is None:
            raise RuntimeError("budget reached or reflection model has no price: reflection call not sent")
        worst = (chars / 3 * price[0] + max_out * price[1]) / 1_000_000
        if spend.total + worst > spend.budget:
            raise RuntimeError(f"budget: reflection worst case ${worst:.4f} would pass the cap; call not sent")
        body = json.dumps({"model": model, "messages": messages, "temperature": 0.7, "max_tokens": max_out,
                           "usage": {"include": True}}).encode()
        req = urllib.request.Request(f"{base}/chat/completions", data=body, headers={
            "Authorization": f"Bearer {key}", "Content-Type": "application/json"})
        # Once sent, a failure (timeout, dropped connection, bad JSON) may still be billed: mark spend unknown so
        # the stop callback and every later admission check refuse further calls.
        try:
            with urllib.request.urlopen(req, context=ctx, timeout=300) as resp:
                data = json.loads(resp.read())
        except Exception as e:
            spend.unmeasured = True
            log({"event": "reflect_failed", "error": type(e).__name__, "cost_usd": None})
            raise
        cost = (data.get("usage") or {}).get("cost")
        if cost is None:
            spend.unmeasured = True
        else:
            spend.reflection += float(cost)
        log({"event": "reflect", "cost_usd": cost, "spent_usd": round(spend.total, 4)})
        return data["choices"][0]["message"]["content"]

    return call


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--student", required=True, help="model id from the models file (the candidate production model)")
    p.add_argument("--reflection", required=True, help="OpenRouter id of a Claude, GPT or Gemini model")
    p.add_argument("--models", help="models file (default: scripts/extraction-eval/models-openrouter.json)")
    p.add_argument("--budget-usd", type=float, required=True, help="hard cap on student + reflection spend")
    p.add_argument("--candidates", type=int, default=6, help="proposals to try (light mode = 6)")
    p.add_argument("--minibatch", type=int, default=2)
    p.add_argument("--val-share", type=float, default=0.5)
    p.add_argument("--draft", action="store_true", help="score DRAFT (unreviewed) gold; the report is marked DRAFT")
    p.add_argument("--gold-dir")
    p.add_argument("--snap-dir")
    p.add_argument("--out")
    p.add_argument("--seed", type=int, default=0)
    args = p.parse_args()

    errs = []
    if REFUSED.search(args.student) or REFUSED.search(args.reflection):
        errs.append("a model vendor not allowed in loop 2")
    if not REFLECTION_OK.search(args.reflection):
        errs.append("the reflection model must be anthropic/, openai/ or google/")
    if errs:
        sys.exit("; ".join(errs))

    gold_dir = Path(args.gold_dir) if args.gold_dir else EVAL_DIR / "gold"
    gold = {f.stem: json.loads(f.read_text()) for f in sorted(gold_dir.glob("*.json"))}
    ids = [i for i, g in gold.items() if args.draft or g.get("reviewed_by")]
    if len(ids) < 2:
        sys.exit(f"need at least 2 gold cases ({len(gold)} files, {len(ids)} usable; pass --draft to use unreviewed ones)")
    draft = any(not gold[i].get("reviewed_by") for i in ids)
    train, val = split_cases(ids, args.val_share)

    run = time.strftime("%Y%m%dT%H%M%S")
    out = Path(args.out) if args.out else EVAL_DIR / "out" / "gepa" / run
    out.mkdir(parents=True, exist_ok=True)
    log_f = (out / "log.jsonl").open("a")

    def log(e):
        e["t"] = time.time()
        log_f.write(json.dumps(e) + "\n")
        log_f.flush()
        print(json.dumps(e), file=sys.stderr)

    spend = Spend(args.budget_usd)
    adapter = ExtractionAdapter(args, spend, log)
    seed = {COMPONENT: seed_instruction()}
    # Light mode: the seed on the full validation set, then per proposal a minibatch on the parent and the child plus
    # a full validation pass when accepted.
    max_calls = len(val) * (args.candidates + 1) + args.candidates * 2 * args.minibatch
    log({"event": "start", "student": args.student, "reflection": args.reflection, "train": train, "val": val,
         "draft": draft, "max_metric_calls": max_calls, "budget_usd": args.budget_usd})

    result = gepa.optimize(
        seed_candidate=seed, trainset=train, valset=val, adapter=adapter,
        reflection_lm=reflection_lm(args.reflection, spend, log),
        reflection_minibatch_size=args.minibatch, max_metric_calls=max_calls,
        stop_callbacks=[lambda _state: spend.over()],
        candidate_selection_strategy="pareto", skip_perfect_score=True, seed=args.seed,
        run_dir=str(out / "gepa_state"), display_progress_bar=False, raise_on_exception=False,
    )

    reflections = sum(1 for _ in open(out / "log.jsonl") if '"event": "reflect"' in _)
    if not reflections:
        print("WARNING: no reflection call was made, so no candidate was proposed (see log.jsonl)", file=sys.stderr)
    scores = list(result.val_aggregate_scores)
    best = result.best_idx
    seed_score = scores[0]
    winner = result.candidates[best][COMPONENT] if scores[best] > seed_score else seed[COMPONENT]
    (out / "best_instruction.txt").write_text(winner)
    report = {
        "status": "DRAFT (scored on unreviewed gold; not evidence for a change)" if draft else "scored on reviewed gold",
        "student": args.student, "reflection": args.reflection, "train": train, "val": val,
        "seed_val_score": seed_score, "best_val_score": scores[best], "improved": scores[best] > seed_score,
        "candidates": [{"idx": i, "val_score": s, "parents": result.parents[i],
                        "instruction_sha256": hashlib.sha256(c[COMPONENT].encode()).hexdigest()[:16]}
                       for i, (c, s) in enumerate(zip(result.candidates, scores))],
        "reflection_calls": reflections,
        "spend_usd": {"student": round(spend.student, 4), "reflection": round(spend.reflection, 4),
                      "unmeasured": spend.unmeasured},
        "next": "write best_instruction.txt into compliance-matrix.ts on a branch (apply-candidate.mts), run "
                "`npm run eval -- --suite extraction --config <student>` before and after, then scripts/eval/patch-gate.mts",
    }
    (out / "report.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps({k: report[k] for k in ("status", "seed_val_score", "best_val_score", "improved", "spend_usd")}, indent=2))
    print(f"output: {out}")


if __name__ == "__main__":
    main()
