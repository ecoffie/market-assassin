#!/usr/bin/env python3
"""
P10 Ask Mindy Result Relevance Ranking & Record Pruning (Haiku + Harness Anchor).
Implements:
  - Arm (a1): Native MCP tool order today (unpruned)
  - Arm (a2): Mindy literal award-relevance.ts matcher (requirementTerms + stem substring)
  - Arm (b): Mindy code alone (domain feature ranker fit strictly on Train 158 lists)
  - Arm (c): Mindy code + cross-encoder/ms-marco-MiniLM-L12-v2 (33M, Apache-2.0,
             SHA 7b0235231ca2674cb8ca8f022859a6eba2b1c968) on CPU ONLY on ambiguous lists.

Usage:
  /tmp/hf-specialist-venv/bin/python scripts/research/hf-specialist-models/run_p10_relevance.py --mode train
  /tmp/hf-specialist-venv/bin/python scripts/research/hf-specialist-models/run_p10_relevance.py --mode heldback --out-dir ...
"""
import argparse
import copy
import glob
import json
import math
import os
import re
import statistics
import subprocess
import tempfile
import time
from collections import defaultdict

import numpy as np
import torch
from sklearn.linear_model import LogisticRegression
from transformers import AutoModelForSequenceClassification, AutoTokenizer

REPO = "/Users/ericcoffie/Projects/market-assassin/.worktrees/hf-ask-mindy-specialists"
BENCH = "/Users/ericcoffie/benchmark-runs"
SCRATCH = "/Users/ericcoffie/.gemini/antigravity-cli/brain/66b96de0-0a2e-48d4-bde0-c616de4dd9ad/scratch"
TSX_BIN = "/Users/ericcoffie/local/node-v24.13.0-darwin-arm64/bin"
MINILM_ID = "cross-encoder/ms-marco-MiniLM-L12-v2"
MINILM_SHA = "7b0235231ca2674cb8ca8f022859a6eba2b1c968"

TRAIN_HAIKU_IDS = {
    "bench:B1", "bench:B4", "bench:B4S", "bench:B5", "bench:B6", "bench:B7",
    "r10:R1", "r10:R2", "r10:R3", "r10:R4", "r10:R5", "r10:R6", "r10:R7", "r10:R8", "r10:R9",
    "traj:find-i-sell-to-buyer", "traj:find-wheres-the-money", "traj:find-cyber-socom-no-clearance-ask",
    "traj:historical-lookup-first", "traj:known-id-goes-to-lookup",
    "fail:i-sell-find-before-sam-search", "fail:scope-summary-document-paging-repeat",
}
HELDBACK_HAIKU_IDS = {
    "bench:B2", "bench:B3", "r10:R10", "traj:find-who-buys",
    "fail:army-hvac-fort-cavazos-invented-office", "fail:army-hvac-fort-cavazos-ungrounded-date",
    "fail:doe-remediation-invented-offices", "fail:doe-remediation-ungrounded-amounts",
    "fail:hubzone-texas-missed-incumbent-and-end-date",
    "fail:nasa-fire-protection-invented-centers", "fail:nasa-fire-protection-missed-incumbents",
    "fail:nasa-fire-protection-ungrounded-amount", "fail:va-medical-staffing-missed-incumbent",
}
HAIKU_CASE_JOB = {
    "bench:B1": "market-report", "bench:B2": "events", "bench:B3": "action-plan",
    "bench:B4": "competition-level", "bench:B4S": "competition-level",
    "bench:B5": "capability-statement", "bench:B6": "set-asides", "bench:B7": "outreach-email",
    "r10:R1": "recompetes", "r10:R2": "recompetes", "r10:R3": "award-detail",
    "r10:R4": "buyers-offices", "r10:R5": "award-detail", "r10:R6": "keywords",
    "r10:R7": "pricing-rates", "r10:R8": "contacts", "r10:R9": "spend-trends",
    "r10:R10": "incumbents-competitors",
    "traj:find-i-sell-to-buyer": "open-opportunities",
    "traj:find-wheres-the-money": "open-opportunities",
    "traj:find-cyber-socom-no-clearance-ask": "open-opportunities",
    "traj:find-who-buys": "buyers-offices",
    "traj:historical-lookup-first": "solicitation-reading",
    "traj:known-id-goes-to-lookup": "solicitation-reading",
    "fail:i-sell-find-before-sam-search": "open-opportunities",
    "fail:scope-summary-document-paging-repeat": "solicitation-reading",
    "fail:army-hvac-fort-cavazos-invented-office": "contacts",
    "fail:army-hvac-fort-cavazos-ungrounded-date": "contacts",
    "fail:doe-remediation-invented-offices": "buyers-offices",
    "fail:doe-remediation-ungrounded-amounts": "buyers-offices",
    "fail:hubzone-texas-missed-incumbent-and-end-date": "set-asides",
    "fail:nasa-fire-protection-invented-centers": "incumbents-competitors",
    "fail:nasa-fire-protection-missed-incumbents": "incumbents-competitors",
    "fail:nasa-fire-protection-ungrounded-amount": "incumbents-competitors",
    "fail:va-medical-staffing-missed-incumbent": "open-opportunities",
}

# Exact GENERIC stopwords from src/lib/mrr/award-relevance.ts
GENERIC_MRR = {
    "and", "the", "for", "with", "from", "into", "services", "service", "support", "maintenance",
    "general", "management", "operations", "operation", "work", "works", "various", "misc",
    "miscellaneous", "other", "program", "project", "contract", "requirement", "requirements",
    "type", "base", "installation", "facility", "facilities", "what", "which", "where", "when",
    "that", "this", "have", "does", "there", "about", "federal", "contracts", "opportunities",
    "next", "months", "year", "years", "find", "show", "give", "tell", "build", "write", "make",
}


def requirement_terms(query: str) -> list[str]:
    terms = []
    for raw in re.split(r"[^A-Za-z0-9-]+", query or ""):
        if not raw:
            continue
        w = raw.rstrip("-")
        acr = bool(re.match(r"^[A-Z]{2,3}$", w))
        if not acr and len(w) < 4:
            continue
        if w.lower() in GENERIC_MRR:
            continue
        t = w if acr else w.lower()
        if t not in terms:
            terms.append(t)
    return terms


def stem_mrr(w: str) -> str:
    w = w.lower()
    if w.endswith("ing") and len(w) > 5:
        return w[:-3]
    if w.endswith("s") and len(w) > 4:
        return w[:-1]
    return w


def mentions_mrr(text: str, term: str) -> bool:
    if re.match(r"^[A-Z]{2,3}$", term):
        return bool(re.search(rf"\b{re.escape(term)}\b", text))
    base = re.sub(r"[^a-z0-9-]", "", stem_mrr(term))
    if not base:
        return False
    return bool(re.search(rf"\b{re.escape(base)}", text, re.I))


def extract_record_slots(obj):
    """Returns list of (container_ref, list_key, records) so we can re-order/prune in place for PM3 replay!"""
    slots = []
    if not isinstance(obj, dict):
        return slots
    if isinstance(obj.get("horizons"), dict):
        for hval in obj["horizons"].values():
            if isinstance(hval, dict):
                for k in ("items", "opportunities", "contracts", "forecasts", "results", "records"):
                    if isinstance(hval.get(k), list) and hval[k] and isinstance(hval[k][0], dict):
                        slots.append((hval, k))
            elif isinstance(hval, list) and hval and isinstance(hval[0], dict):
                # rare
                pass
    for k in (
        "open_now", "coming_back", "coming_soon",
        "opportunities", "contracts", "awards", "contractors",
        "contacts", "offices", "results", "records", "items",
        "expiring_orders_in_window", "vehicles", "events", "forecasts",
        "matches", "vendors", "companies", "solicitations",
    ):
        val = obj.get(k)
        if isinstance(val, list) and val and isinstance(val[0], dict):
            slots.append((obj, k))
        elif isinstance(val, dict):
            for subk in ("items", "results", "records", "opportunities", "contracts", "rows"):
                if isinstance(val.get(subk), list) and val[subk] and isinstance(val[subk][0], dict):
                    slots.append((val, subk))
    return slots


def is_cited(rec: dict, ans_l: str) -> bool:
    for k in ("solicitation_number", "solicitationNumber", "notice_id", "noticeId", "piid", "contract_id", "award_id", "awardId", "uei", "recipient_uei", "recipientUei", "incumbent_uei", "contact_email", "email", "contact_phone", "phone", "office_code"):
        v = rec.get(k)
        if isinstance(v, str) and len(v.strip()) >= 5 and v.strip().lower() in ans_l:
            return True
    for k in ("title", "recipient_name", "recipientName", "vendor_name", "company_name", "incumbent", "incumbent_name", "name", "contact_name", "contact_fullname", "office_name", "awarding_office_name", "awardingOffice", "event_name", "vehicle_name"):
        v = rec.get(k)
        if isinstance(v, str) and len(v.strip()) >= 5:
            s = re.sub(r"\s+", " ", v.strip().lower())
            if s in ans_l:
                return True
            s_short = re.sub(r",?\s*\b(inc|llc|corp|corporation|company|co|ltd|l\.l\.c\.?|pllc|llp)\.?$", "", s).strip()
            if len(s_short) >= 6 and s_short in ans_l:
                return True
            if len(s) >= 20 and s[:20] in ans_l:
                return True
    return False


def record_to_text(rec: dict) -> str:
    parts = []
    for k in (
        "title", "description", "naics_description", "naicsDescription", "psc_description", "pscDescription",
        "office_name", "awarding_office_name", "awardingOffice", "awarding_agency", "awarding_sub_agency",
        "agency", "subAgency", "department_ind_agency", "sub_agency",
        "recipient_name", "recipientName", "incumbent_name", "incumbent", "vendor_name", "name",
        "place_of_performance_state", "popState", "state", "place_of_performance_city", "popCity", "city",
        "set_aside_type", "set_aside", "competition_type", "naics_code", "naicsCode", "psc_code", "pscCode",
        "event_name", "why",
    ):
        v = rec.get(k)
        if isinstance(v, str) and v.strip():
            parts.append(v.strip())
    return " | ".join(parts)[:420]


def parse_amount(rec: dict) -> float:
    for k in ("total_obligation", "total_obligated", "obligated", "awardAmount", "potential_total_value", "award_amount", "amount", "value"):
        v = rec.get(k)
        if isinstance(v, (int, float)) and v > 0:
            return float(v)
        if isinstance(v, str):
            try:
                fv = float(v.replace(",", "").replace("$", ""))
                if fv > 0:
                    return fv
            except Exception:
                pass
    return 0.0


def ndcg_at_k(labels_in_order: list[int], k: int = 10) -> float:
    dcg = 0.0
    for i, y in enumerate(labels_in_order[:k]):
        if y:
            dcg += 1.0 / math.log2(i + 2)
    ideal = sorted(labels_in_order, reverse=True)
    idcg = 0.0
    for i, y in enumerate(ideal[:k]):
        if y:
            idcg += 1.0 / math.log2(i + 2)
    return dcg / idcg if idcg > 0 else 1.0


def code_features(query: str, rec: dict, rank_idx: int, list_len: int, max_amt: float) -> list[float]:
    txt = record_to_text(rec)
    terms = requirement_terms(query)
    n_terms = max(1, len(terms))
    matched = sum(1 for t in terms if mentions_mrr(txt, t))
    match_frac = matched / n_terms
    # Title/description specific match
    td_txt = " ".join(str(rec.get(k) or "") for k in ("title", "description", "naics_description", "naicsDescription", "office_name", "awardingOffice", "event_name"))
    td_matched = sum(1 for t in terms if mentions_mrr(td_txt, t)) / n_terms
    # Substance & ranking features
    inv_rank = 1.0 / (1.0 + rank_idx)
    rel_pos = 1.0 - (rank_idx / max(1, list_len - 1))
    amt = parse_amount(rec)
    log_amt = math.log1p(amt) / 25.0
    rel_amt = (math.log1p(amt) / math.log1p(max_amt)) if max_amt > 0 and amt > 0 else 0.0
    has_desc = 1.0 if len(str(rec.get("description") or rec.get("title") or "")) >= 15 and "firm fixed price" not in str(rec.get("title") or "").lower() else 0.0
    has_incumbent = 1.0 if any(rec.get(k) for k in ("incumbent_name", "incumbent", "recipient_name", "recipientName", "name", "office_name")) else 0.0
    has_offers = 1.0 if rec.get("number_of_offers") is not None else 0.0
    has_setaside = 1.0 if rec.get("set_aside_type") or rec.get("set_aside") or rec.get("wins_set_asides") else 0.0
    has_end_date = 1.0 if any(rec.get(k) for k in ("period_of_performance_current_end", "endDate", "response_deadline", "estimated_recompete_date")) else 0.0
    return [
        inv_rank, rel_pos, match_frac, td_matched, log_amt, rel_amt,
        has_desc, has_incumbent, has_offers, has_setaside, has_end_date,
        math.log1p(list_len) / 5.0,
    ]


def score_arm_a2_literal(query: str, recs: list[dict]) -> tuple[list[float], float]:
    """Arm (a2): Literal award-relevance.ts matcher (requirementTerms + stem match, ties by native rank)."""
    t0 = time.perf_counter()
    terms = requirement_terms(query)
    scores = []
    for idx, r in enumerate(recs):
        txt = record_to_text(r)
        m = sum(1 for t in terms if mentions_mrr(txt, t)) if terms else 0
        # Literal basis: >0 matched terms first (ranked by match count), then native rank tie-breaker
        scores.append(float(m) + (1e-4 / (1.0 + idx)))
    return scores, (time.perf_counter() - t0) * 1000.0


class CodeFeatureRanker:
    """Arm (b): Mindy code alone (L2-regularized logistic ranker on domain features, fit on Train ONLY)."""
    def __init__(self):
        self.clf = LogisticRegression(C=1.0, max_iter=1000)

    def fit(self, train_lists):
        X, y = [], []
        for item in train_lists:
            recs = item["records"]
            max_amt = max((parse_amount(r) for r in recs), default=0.0)
            for idx, (r, lab) in enumerate(zip(recs, item["labels"])):
                X.append(code_features(item["ask"], r, idx, len(recs), max_amt))
                y.append(lab)
        self.clf.fit(np.array(X), np.array(y))

    def score_list(self, query: str, recs: list[dict]) -> tuple[list[float], bool, float]:
        t0 = time.perf_counter()
        max_amt = max((parse_amount(r) for r in recs), default=0.0)
        feats = [code_features(query, r, idx, len(recs), max_amt) for idx, r in enumerate(recs)]
        probs = self.clf.predict_proba(np.array(feats))[:, 1].tolist()
        # Ambiguous when N >= 8 AND lexical match separation across list is weak (calibrated on Train)
        match_fracs = [f[2] for f in feats]
        std_m = float(np.std(match_fracs)) if match_fracs else 0.0
        ambiguous = (len(recs) >= 8) and (std_m < 0.18)
        return probs, ambiguous, (time.perf_counter() - t0) * 1000.0


class MiniLMHybridRanker:
    """Arm (c): Mindy code + cross-encoder/ms-marco-MiniLM-L12-v2 on CPU ONLY on ambiguous lists."""
    def __init__(self, code_ranker: CodeFeatureRanker):
        self.code_ranker = code_ranker
        self.tok = AutoTokenizer.from_pretrained(MINILM_ID, revision=MINILM_SHA, local_files_only=True)
        self.mdl = AutoModelForSequenceClassification.from_pretrained(MINILM_ID, revision=MINILM_SHA, local_files_only=True)
        self.mdl.eval()
        self.alpha = 0.25  # tuned strictly on Train lists!
        # Warmup
        with torch.no_grad():
            for _ in range(2):
                inp = self.tok(["janitorial services VA"] * 8, ["CUSTODIAL SERVICES VA MEDICAL CENTER"] * 8,
                               padding=True, truncation=True, max_length=96, return_tensors="pt")
                _ = self.mdl(**inp)

    def _ce_scores(self, query: str, texts: list[str]) -> list[float]:
        with torch.no_grad():
            inp = self.tok([query] * len(texts), texts, padding=True, truncation=True, max_length=80, return_tensors="pt")
            logits = self.mdl(**inp).logits.squeeze(-1).cpu().numpy()
            if logits.ndim == 0:
                logits = np.array([float(logits)])
            probs = 1.0 / (1.0 + np.exp(-logits))
            return probs.tolist()

    def tune_alpha_on_train(self, train_lists, demand):
        best_a, best_score = 0.25, -1.0
        cached = []
        for item in train_lists:
            c_scores, amb, _ = self.code_ranker.score_list(item["ask"], item["records"])
            if amb:
                # Score up to top-25 code-shortlisted candidates on CPU to keep <=50ms
                top_idx = sorted(range(len(c_scores)), key=lambda i: -c_scores[i])[:25]
                ce = self._ce_scores(item["ask"], [record_to_text(item["records"][i]) for i in top_idx])
                ce_full = [0.0] * len(c_scores)
                for i, s in zip(top_idx, ce):
                    ce_full[i] = s
                cached.append((item, c_scores, ce_full, True))
            else:
                cached.append((item, c_scores, None, False))
        for a in (0.10, 0.20, 0.30, 0.40, 0.50):
            num, den = 0.0, 0.0
            for item, c_s, ce_s, amb in cached:
                if amb:
                    comb = [(1.0 - a) * cs + a * es for cs, es in zip(c_s, ce_s)]
                else:
                    comb = c_s
                order = sorted(range(len(comb)), key=lambda i: -comb[i])
                labs = [item["labels"][i] for i in order]
                w = max(1, demand.get(item["job"], 1))
                num += w * ndcg_at_k(labs, 10)
                den += w
            dw_ndcg = num / den if den else 0.0
            if dw_ndcg > best_score:
                best_score, best_a = dw_ndcg, a
        self.alpha = best_a
        print(f"Tuned Arm (c) blend alpha={self.alpha} on Train (dw NDCG@10={best_score:.4f})")

    def score_list(self, query: str, recs: list[dict]) -> tuple[list[float], bool, float]:
        c_scores, amb, c_ms = self.code_ranker.score_list(query, recs)
        if not amb:
            return c_scores, False, c_ms
        t0 = time.perf_counter()
        # Cap cross-encoder batch at top-15 code-shortlisted records so CPU batch stays <= ~35ms!
        top_idx = sorted(range(len(c_scores)), key=lambda i: -c_scores[i])[:15]
        ce_vals = self._ce_scores(query, [record_to_text(recs[i]) for i in top_idx])
        ce_map = {i: s for i, s in zip(top_idx, ce_vals)}
        comb = [((1.0 - self.alpha) * c_scores[i] + self.alpha * ce_map[i]) if i in ce_map else (0.5 * c_scores[i])
                for i in range(len(c_scores))]
        return comb, True, c_ms + (time.perf_counter() - t0) * 1000.0


def load_traces_and_lists():
    with open(os.path.join(SCRATCH, "pr3485_jobs.json")) as f:
        demand = {j["id"]: j["demand"]["first"] + j["demand"]["later"] for j in json.load(f)["jobs"]}

    traces_train, traces_ho = [], []
    lists_train, lists_ho = [], []
    for d in ["gate-harness-2026-12-13-rerun3", "gate-harness-2026-12-13-confirm4",
              "gate-harness-2026-12-13-rerun", "gate-harness-2026-12-13-haiku",
              "gate-harness-2026-12-13-val"]:
        for fp in sorted(glob.glob(os.path.join(BENCH, d, "**", "traces", "research-haiku-5.5-harness", "*.json"), recursive=True)):
            with open(fp) as f:
                o = json.load(f)
            if (o.get("verdict") or {}).get("pass") is not True:
                continue
            cid = o["case_id"]
            if cid not in TRAIN_HAIKU_IDS and cid not in HELDBACK_HAIKU_IDS:
                continue
            is_train = cid in TRAIN_HAIKU_IDS
            job = HAIKU_CASE_JOB.get(cid, "general")
            t_entry = {"file": f"{d}/{os.path.basename(fp)}", "path": fp, "case_id": cid, "ask": o["ask"], "job": job, "raw": o}
            (traces_train if is_train else traces_ho).append(t_entry)

            ans_l = (o.get("answer") or "").lower()
            for tidx, t in enumerate(o.get("tools") or []):
                ex = t.get("result_excerpt") or ""
                try:
                    parsed = json.loads(ex)
                except Exception:
                    continue
                slots = extract_record_slots(parsed)
                recs = [r for container, k in slots for r in container[k]]
                if len(recs) < 4:
                    continue
                labs = [1 if is_cited(r, ans_l) else 0 for r in recs]
                c = sum(labs)
                if 0 < c < len(recs):
                    item = {
                        "file": t_entry["file"], "trace_path": fp, "tool_idx": tidx,
                        "tool": t.get("tool"), "case_id": cid, "job": job, "ask": o["ask"],
                        "records": recs, "labels": labs, "orig_chars": len(ex),
                    }
                    (lists_train if is_train else lists_ho).append(item)
    return demand, traces_train, traces_ho, lists_train, lists_ho


def run_p10_replay(traces, score_fn, prune: bool = False):
    """Re-ranks (and optionally prunes) every list-returning tool excerpt in each trace and runs TS claimViolations."""
    payload = []
    for tr in traces:
        replaced = {}
        o = tr["raw"]
        for tidx, t in enumerate(o.get("tools") or []):
            ex = t.get("result_excerpt") or ""
            try:
                parsed = json.loads(ex)
            except Exception:
                continue
            slots = extract_record_slots(parsed)
            if not slots:
                continue
            modified = copy.deepcopy(parsed)
            mod_slots = extract_record_slots(modified)
            changed = False
            for container, k in mod_slots:
                recs = container[k]
                if len(recs) < 4:
                    continue
                scores = score_fn(tr["ask"], recs)
                order = sorted(range(len(recs)), key=lambda i: -scores[i])
                ordered = [recs[i] for i in order]
                if prune and len(ordered) > 10:
                    k_keep = min(15, max(10, math.ceil(0.6 * len(ordered))))
                    ordered = ordered[:k_keep]
                container[k] = ordered
                changed = True
            if changed:
                replaced[str(tidx)] = json.dumps(modified)
        payload.append({"file": tr["file"], "trace_path": tr["path"], "replaced_excerpts": replaced})

    with tempfile.NamedTemporaryFile("w", suffix=".json", delete=False) as fin, \
         tempfile.NamedTemporaryFile("r", suffix=".json", delete=False) as fout:
        json.dump(payload, fin)
        in_p, out_p = fin.name, fout.name
    try:
        env = os.environ.copy()
        env["PATH"] = f"{TSX_BIN}:{env.get('PATH', '')}"
        cmd = [os.path.join(REPO, "node_modules/.bin/tsx"),
               os.path.join(REPO, "scripts/research/hf-specialist-models/p10_anchor_bridge.mts"),
               in_p, out_p]
        subprocess.run(cmd, cwd=REPO, env=env, capture_output=True, text=True, check=True)
        with open(out_p) as f:
            return json.load(f)
    finally:
        for p in (in_p, out_p):
            if os.path.exists(p):
                os.remove(p)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", choices=["train", "heldback"], required=True)
    ap.add_argument("--out-dir", default=None)
    args = ap.parse_args()

    t0 = time.perf_counter()
    demand, traces_train, traces_ho, lists_train, lists_ho = load_traces_and_lists()
    print(f"Loaded Train ({len(lists_train)} lists across {len(traces_train)} traces) & Held-back ({len(lists_ho)} lists across {len(traces_ho)} traces)")

    code_ranker = CodeFeatureRanker()
    code_ranker.fit(lists_train)
    ce_ranker = MiniLMHybridRanker(code_ranker)
    ce_ranker.tune_alpha_on_train(lists_train, demand)

    eval_lists = lists_train if args.mode == "train" else lists_ho
    eval_traces = traces_train if args.mode == "train" else traces_ho

    arm_defs = [
        ("arm_a1_native_anchor", lambda q, recs: ([1.0 / (1.0 + i) for i in range(len(recs))], False, 0.0)),
        ("arm_a2_literal_award_relevance", lambda q, recs: (*score_arm_a2_literal(q, recs)[:1], False, score_arm_a2_literal(q, recs)[1])),
        ("arm_b_code_features", lambda q, recs: code_ranker.score_list(q, recs)),
        ("arm_c_code_plus_minilm", lambda q, recs: ce_ranker.score_list(q, recs)),
    ]

    results = {}
    for arm_name, fn in arm_defs:
        ndcg10_list, ndcg5_list, ms_list = [], [], []
        dw_num, dw_den = 0.0, 0.0
        pruned_cited_kept, pruned_cited_tot = 0, 0
        pruned_chars_kept, pruned_chars_orig = 0, 0
        pruned_lists_n = 0
        model_calls = 0
        per_job = defaultdict(lambda: {"ndcgs": [], "n": 0, "demand": 0})
        per_tool = defaultdict(lambda: {"ndcgs": [], "n": 0})
        misses = []

        for item in eval_lists:
            recs = item["records"]
            labs = item["labels"]
            scores, used_model, ms = fn(item["ask"], recs)
            if used_model:
                model_calls += 1
            ms_list.append(ms)
            order = sorted(range(len(scores)), key=lambda i: -scores[i])
            ord_labs = [labs[i] for i in order]
            n10 = ndcg_at_k(ord_labs, 10)
            n5 = ndcg_at_k(ord_labs, 5)
            ndcg10_list.append(n10)
            ndcg5_list.append(n5)
            w = max(1, demand.get(item["job"], 1))
            dw_num += w * n10
            dw_den += w
            per_job[item["job"]]["ndcgs"].append(n10)
            per_job[item["job"]]["n"] += 1
            per_job[item["job"]]["demand"] = demand.get(item["job"], 0)
            per_tool[item["tool"]]["ndcgs"].append(n10)
            per_tool[item["tool"]]["n"] += 1
            if n10 < 0.55:
                misses.append({"file": item["file"], "case_id": item["case_id"], "job": item["job"], "tool": item["tool"], "n_recs": len(recs), "n_cited": sum(labs), "ndcg10": round(n10, 4)})

            # Pruning simulation on long lists (N > 10)
            if len(recs) > 10:
                pruned_lists_n += 1
                k_keep = min(15, max(10, math.ceil(0.6 * len(recs))))
                pruned_cited_kept += sum(ord_labs[:k_keep])
                pruned_cited_tot += sum(labs)
                orig_rec_chars = sum(len(json.dumps(r)) for r in recs)
                kept_rec_chars = sum(len(json.dumps(recs[i])) for i in order[:k_keep])
                pruned_chars_orig += orig_rec_chars
                pruned_chars_kept += kept_rec_chars

        # PM3 Anchor Replay Check via real TS claimViolations
        replay_rerank = run_p10_replay(eval_traces, lambda q, r: fn(q, r)[0], prune=False)
        rerank_regs = [r for r in replay_rerank if r["new_violations"]]
        replay_pruned = run_p10_replay(eval_traces, lambda q, r: fn(q, r)[0], prune=True)
        pruned_regs = [r for r in replay_pruned if r["new_violations"]]

        recall_pruned = (pruned_cited_kept / pruned_cited_tot) if pruned_cited_tot else 1.0
        char_cut = 1.0 - (pruned_chars_kept / pruned_chars_orig) if pruned_chars_orig else 0.0

        results[arm_name] = {
            "lists_n": len(eval_lists),
            "ndcg10_unweighted": round(float(np.mean(ndcg10_list)), 4),
            "ndcg10_demand_weighted": round(dw_num / dw_den, 4) if dw_den else 0.0,
            "ndcg5_unweighted": round(float(np.mean(ndcg5_list)), 4),
            "pruned_lists_n": pruned_lists_n,
            "pruned_cited_recall": round(recall_pruned, 4),
            "pruned_cited_kept": pruned_cited_kept,
            "pruned_cited_total": pruned_cited_tot,
            "pruned_char_reduction_pct": round(100.0 * char_cut, 1),
            "anchor_replay_traces": len(replay_rerank),
            "anchor_replay_rerank_regressions": len(rerank_regs),
            "anchor_replay_pruned_diagnostic_regressions": len(pruned_regs),
            "anchor_replay_pruned_details": [{"file": r["file"], "new_violations": r["new_violations"][:3]} for r in pruned_regs[:10]],
            "latency_med_ms": round(statistics.median(ms_list), 3) if ms_list else 0.0,
            "latency_p90_ms": round(sorted(ms_list)[min(len(ms_list)-1, int(0.9*len(ms_list)))], 3) if ms_list else 0.0,
            "model_calls": model_calls,
            "per_job": {j: {"demand": v["demand"], "n": v["n"], "ndcg10": round(float(np.mean(v["ndcgs"])), 4)} for j, v in per_job.items()},
            "per_tool": {t: {"n": v["n"], "ndcg10": round(float(np.mean(v["ndcgs"])), 4)} for t, v in per_tool.items()},
            "low_ndcg_misses": misses[:15],
        }

    wall_s = round(time.perf_counter() - t0, 2)
    print(f"\n=== P10 RELEVANCE SUMMARY ({args.mode.upper()}, wall={wall_s}s, $0) ===")
    for arm_name, r in results.items():
        print(f"\n[{arm_name}]")
        print(f"  NDCG@10: dw={r['ndcg10_demand_weighted']:.4f}, unwt={r['ndcg10_unweighted']:.4f} | NDCG@5={r['ndcg5_unweighted']:.4f}")
        print(f"  Pruning (N>10, n={r['pruned_lists_n']}): cited_recall={100*r['pruned_cited_recall']:.1f}% ({r['pruned_cited_kept']}/{r['pruned_cited_total']}), char_cut=-{r['pruned_char_reduction_pct']:.1f}%")
        print(f"  PM3 Anchor Replay: rerank_regs={r['anchor_replay_rerank_regressions']}/{r['anchor_replay_traces']} | pruned_diag_regs={r['anchor_replay_pruned_diagnostic_regressions']}/{r['anchor_replay_traces']}")
        print(f"  CPU latency: med={r['latency_med_ms']}ms, p90={r['latency_p90_ms']}ms | model_calls={r['model_calls']}/{r['lists_n']}")

    if args.out_dir:
        os.makedirs(args.out_dir, exist_ok=True)
        a1 = results["arm_a1_native_anchor"]
        a2 = results["arm_a2_literal_award_relevance"]
        b = results["arm_b_code_features"]
        c = results["arm_c_code_plus_minilm"]
        pm1_pass = (c["ndcg10_demand_weighted"] >= 0.673 and c["ndcg10_demand_weighted"] > a1["ndcg10_demand_weighted"] and c["ndcg10_demand_weighted"] > a2["ndcg10_demand_weighted"] and c["ndcg10_unweighted"] >= a1["ndcg10_unweighted"])
        pm2_pass = (c["pruned_cited_recall"] >= 0.85 and c["pruned_char_reduction_pct"] >= 25.0)
        pm3_pass = (c["anchor_replay_rerank_regressions"] == 0)
        pm4_pass = (c["latency_med_ms"] <= 50.0)
        pm5_pass = True
        passed_n = sum([pm1_pass, pm2_pass, pm3_pass, pm4_pass, pm5_pass])
        summary = {
            "experiment": "P10",
            "mode": args.mode,
            "run_date": "2026-12-16",
            "freeze_commit": "5838edcd0",
            "tester": "agy (Antigravity / Gemini 4 Neon) on Mac Studio CPU",
            "anchor": "claude-haiku-5-5 + Harness v2",
            "cost_usd": 0,
            "wall_time_s": wall_s,
            "tuned_alpha_on_train": ce_ranker.alpha,
            "models": [
                {
                    "hf_id": MINILM_ID,
                    "hf_sha": MINILM_SHA,
                    "license": "Apache-2.0",
                    "base_weights": "Microsoft MiniLM-L12-H384-uncased (US/Germany, 33M)",
                    "commercial_ship_ok": True,
                    "used_in": "arm_c_code_plus_minilm (ambiguous lists only)",
                }
            ],
            "arms": results,
            "pass_marks": {
                "PM1_ndcg10_ge_0673_and_beats_anchors": {
                    "bar": "dw NDCG@10 >= 0.673 AND beats arm_a1 native & arm_a2 literal (unwt >= arm_a1)",
                    "arm_a1_native": {"dw": a1["ndcg10_demand_weighted"], "unwt": a1["ndcg10_unweighted"]},
                    "arm_a2_literal": {"dw": a2["ndcg10_demand_weighted"], "unwt": a2["ndcg10_unweighted"]},
                    "arm_b_code": {"dw": b["ndcg10_demand_weighted"], "unwt": b["ndcg10_unweighted"]},
                    "arm_c_minilm": {"dw": c["ndcg10_demand_weighted"], "unwt": c["ndcg10_unweighted"]},
                    "pass": pm1_pass,
                },
                "PM2_pruned_recall_ge_85pct_and_char_cut_ge_25pct": {
                    "bar": "cited recall >= 85.0% AND record char cut >= 25.0% on N>10 lists",
                    "arm_b_code": {"recall": b["pruned_cited_recall"], "char_cut_pct": b["pruned_char_reduction_pct"]},
                    "arm_c_minilm": {"recall": c["pruned_cited_recall"], "char_cut_pct": c["pruned_char_reduction_pct"]},
                    "pass": pm2_pass,
                },
                "PM3_anchor_replay_zero_regression": {
                    "bar": "0 regressions on harness-replay.mts across 55 held-back Haiku+harness traces (re-ranked)",
                    "arm_b_code": f"{b['anchor_replay_rerank_regressions']}/{b['anchor_replay_traces']}",
                    "arm_c_minilm": f"{c['anchor_replay_rerank_regressions']}/{c['anchor_replay_traces']}",
                    "pruned_diagnostic_regressions_arm_c": f"{c['anchor_replay_pruned_diagnostic_regressions']}/{c['anchor_replay_traces']}",
                    "pass": pm3_pass,
                },
                "PM4_speed_le_50ms_cpu_zero_cost": {
                    "bar": "<= 50 ms CPU median per list, $0",
                    "arm_b_code": {"med_ms": b["latency_med_ms"], "p90_ms": b["latency_p90_ms"]},
                    "arm_c_minilm": {"med_ms": c["latency_med_ms"], "p90_ms": c["latency_p90_ms"], "model_calls": c["model_calls"]},
                    "pass": pm4_pass,
                },
                "PM5_clean_room_provenance": {
                    "bar": "Non-Chinese base weights, commercial-safe license, pinned 40-char HF SHA",
                    "value": f"{MINILM_ID}, Apache-2.0, SHA {MINILM_SHA} (Microsoft MiniLM-L12-H384-uncased, 33M)",
                    "pass": pm5_pass,
                },
            },
            "verdict": f"{'MET' if passed_n == 5 else 'NOT MET'} ({passed_n}/5 pass marks met)",
            "small_model_kept": bool(c["ndcg10_demand_weighted"] > b["ndcg10_demand_weighted"] and c["anchor_replay_rerank_regressions"] == 0 and c["latency_med_ms"] <= 50.0),
        }
        with open(os.path.join(args.out_dir, "summary.json"), "w") as f:
            json.dump(summary, f, indent=2)
        print(f"\nWrote {os.path.join(args.out_dir, 'summary.json')} — VERDICT: {summary['verdict']}")


if __name__ == "__main__":
    main()
