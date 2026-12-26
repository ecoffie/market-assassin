/**
 * Read-only P2 dataset & baseline pool dumper (public USAspending API v2, $0, no API key).
 *
 * Runs production `findFollowOnAnyWinner` on three strictly disjoint T4 label sets:
 *   1. dev109       — scripts/incumbent-eval/followon-labels-109.json (109 KEPT/LOST, dev/train set)
 *   2. holdout47    — scripts/incumbent-eval/labels-holdout.json (47 KEPT/LOST, held-out eval set 1)
 *   3. postcutoff58 — scripts/incumbent-eval/labels-postcutoff-all.json (58 KEPT/LOST, post-cutoff v3 eval set 2)
 *
 * Captures the exact frozen `(parent, pool, narrowed, baseline_result)` handed to production `matchFollowOn`,
 * plus exact per-candidate production screening & `familyMatch` flags (zero TS-to-Python porting drift),
 * and caches all USAspending HTTP responses in `/tmp/mindy-hf-p2-pools/usaspending-cache.json`.
 *
 * Prints aggregate statistics ONLY (never per-case holdout/post-cutoff failures).
 */
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { findFollowOnAnyWinner } from '../../../src/lib/recompete/find-followon-any';
import {
  descriptionTokens,
  familyMatch,
  matchFollowOn,
  MIN_YEARLY_SHARE,
  parentYearlyValue,
  type FollowOnCandidate,
  type FollowOnMatch,
  type FollowOnParentRecord,
} from '../../../src/lib/recompete/followon-match';
import { placeEvidence, placeTerms } from '../../../src/lib/recompete/place-terms';
import { makeReplayFetch, type ReplayCache } from '../../../src/lib/evals/incumbent/replay-cache';
import { scoreRows, type CaseResult } from '../../incumbent-eval/score-rows.mjs';

const ROOT = resolve(process.cwd());
const OUT_DIR = process.env.P2_OUT_DIR ?? '/tmp/mindy-hf-p2-pools';
const API = 'https://api.usaspending.gov/api/v2';

const normPiid = (s: string | null | undefined) => (s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const norm = (s: string | null | undefined) => (s ?? '').trim().replace(/\s+/g, ' ').toUpperCase();

const sameCompany = (a: string | null, b: string | null) => {
  const SUFFIX = new Set(
    'LLC INC INCORPORATED CORP CORPORATION CO COMPANY LTD LIMITED LP LLP PLLC PC THE OF AND JV JOINT VENTURE GROUP'.split(' '),
  );
  const toks = (s: string | null) =>
    new Set(
      (s ?? '')
        .toUpperCase()
        .replace(/\./g, '')
        .replace(/&/g, ' AND ')
        .replace(/[^A-Z0-9 ]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length > 1 && !SUFFIX.has(w)),
    );
  const x = toks(a);
  const y = toks(b);
  if (!x.size || !y.size) return false;
  const [small, big] = x.size <= y.size ? [x, y] : [y, x];
  return [...small].every((w) => big.has(w));
};

type Label = { outcome: string; followon?: string | null; winner?: string | null };

interface ParentWithId extends FollowOnParentRecord {
  generated_id: string;
}

interface CandidateRecord extends FollowOnCandidate {
  recipient_id?: string | null;
  screened_too_small: boolean;
  screened_elsewhere: boolean;
  screened_any: boolean;
  family_no_site: FollowOnMatch['family'];
  family_with_site: FollowOnMatch['family'];
  prod_idf_sim: number;
  prod_has_unique: boolean;
  prod_unique_words: string[];
  prod_score: number;
  is_short: boolean;
}

function enrichCandidates(p: FollowOnParentRecord, rawPool: FollowOnCandidate[]): CandidateRecord[] {
  const end = p.period_of_performance_current_end;
  const yearly = parentYearlyValue(p);
  const tooSmall = (c: FollowOnCandidate) =>
    yearly !== null && typeof c.amount === 'number' && c.amount > 0 && c.amount < MIN_YEARLY_SHARE * yearly;

  // Same deduplication & end-date guard as production followon-match.ts line 207-209.
  const byPiid = new Map<string, FollowOnCandidate>();
  for (const c of rawPool) {
    if (c.piid && c.piid !== p.piid && (!end || !c.end || c.end > end) && !byPiid.has(c.piid)) {
      byPiid.set(c.piid, c);
    }
  }
  const list = [...byPiid.values()];
  if (!list.length) return [];

  const noState = !norm(p.place_of_performance_state);
  const parentNamesPlace = noState && placeTerms(p.description).size > 0;
  const elsewhere = (c: FollowOnCandidate) => parentNamesPlace && placeEvidence(p.description, c.description) !== 'match';

  const docs = [descriptionTokens(p.description), ...list.map((c) => descriptionTokens(c.description))];
  const df = new Map<string, number>();
  for (const d of docs) for (const w of d) df.set(w, (df.get(w) ?? 0) + 1);
  const idf = (w: string) => Math.log((docs.length + 1) / ((df.get(w) ?? 0) + 0.5));
  const pTok = docs[0];
  const pMass = pTok.reduce((s, w) => s + idf(w), 0);
  const monthsBetween = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / (30.44 * 86400e3);

  return list.map((c, i) => {
    const cTok = new Set(docs[i + 1]);
    const shared = pTok.filter((w) => cTok.has(w));
    const sim = pMass > 0 ? shared.reduce((s, w) => s + idf(w), 0) / pMass : 0;
    const unique = list.length >= 3 ? shared.filter((w) => df.get(w) === 2) : [];
    let score = sim + (unique.length ? 0.25 : 0);
    if (p.place_of_performance_state && c.place_state) {
      if (p.place_of_performance_state === c.place_state) score += 0.15;
      else score -= 0.2;
    }
    const office = p.awarding_office?.trim().toUpperCase();
    const sameOffice = !!office && office === c.awarding_office?.trim().toUpperCase();
    if (sameOffice) score += 0.1;
    if (p.psc_code && c.psc_code && p.psc_code === c.psc_code) score += 0.05;
    if (end && c.start) {
      const gap = Math.abs(monthsBetween(end, c.start));
      score += Math.max(0, 0.1 - 0.01 * gap);
    }
    const isShort = !!(c.start && c.end && monthsBetween(c.start, c.end) < 7);
    if (isShort) score -= 0.2;

    const ts = tooSmall(c);
    const ew = elsewhere(c);
    return {
      ...c,
      screened_too_small: ts,
      screened_elsewhere: ew,
      screened_any: ts || ew,
      family_no_site: familyMatch(p, c, false),
      family_with_site: familyMatch(p, c, true),
      prod_idf_sim: Math.round(sim * 10000) / 10000,
      prod_has_unique: unique.length > 0,
      prod_unique_words: unique.slice(0, 5),
      prod_score: Math.round(score * 10000) / 10000,
      is_short: isShort,
    };
  });
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });
  const cachePath = resolve(OUT_DIR, 'usaspending-cache.json');
  const cache: ReplayCache = existsSync(cachePath) ? JSON.parse(readFileSync(cachePath, 'utf8')) : {};
  const replay = makeReplayFetch({ cache, replayOnly: false, maxAttempts: 3, attemptTimeoutMs: 25_000 });
  const memo: typeof fetch = (url, init) => replay.fetch(url, init);

  const post = async (path: string, body: unknown) =>
    (
      await memo(`${API}${path}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
    ).json() as Promise<any>;
  const get = async (path: string) => {
    const r = await memo(`${API}${path}`);
    return r.ok ? ((await r.json()) as any) : null;
  };

  async function loadParent(piid: string): Promise<ParentWithId> {
    const found = await post('/search/spending_by_award/', {
      filters: { award_ids: [piid], award_type_codes: ['A', 'B', 'C', 'D'] },
      fields: [
        'Award ID',
        'Recipient Name',
        'Recipient UEI',
        'Awarding Sub Agency',
        'NAICS',
        'PSC',
        'Start Date',
        'End Date',
        'Description',
        'generated_internal_id',
      ],
      limit: 10,
    });
    const row = (found.results ?? []).find((r: any) => normPiid(r['Award ID']) === normPiid(piid));
    if (!row) throw new Error(`parent ${piid} not found in USAspending`);
    const a = await get(`/awards/${encodeURIComponent(row.generated_internal_id)}/`);
    return {
      generated_id: row.generated_internal_id,
      piid,
      incumbent_name: row['Recipient Name'] ?? null,
      incumbent_uei: row['Recipient UEI'] ?? null,
      incumbent_parent_uei: a?.recipient?.parent_recipient_uei ?? null,
      naics_code: row.NAICS?.code ?? null,
      psc_code: row.PSC?.code ?? null,
      awarding_sub_agency: row['Awarding Sub Agency'] ?? null,
      awarding_office: a?.awarding_agency?.office_agency_name ?? null,
      description: row.Description ?? null,
      place_of_performance_state: a?.place_of_performance?.state_code ?? null,
      period_of_performance_current_end: row['End Date'] ?? null,
      period_of_performance_start: row['Start Date'] ?? null,
      total_obligation: a?.total_obligation ?? null,
      potential_total_value: a?.base_and_all_options ?? null,
    };
  }

  const toParentRecord = (raw: any): ParentWithId => ({
    generated_id: raw.id ?? '',
    piid: raw.piid,
    incumbent_name: raw.recipient ?? null,
    incumbent_uei: raw.uei ?? null,
    incumbent_parent_uei: raw.parent_uei ?? null,
    naics_code: raw.naics ?? null,
    psc_code: raw.psc ?? null,
    awarding_sub_agency: raw.sub_agency ?? null,
    awarding_office: raw.office ?? null,
    description: raw.description ?? raw.full_description ?? null,
    place_of_performance_state: raw.pop_state ?? null,
    period_of_performance_current_end: raw.end ?? null,
    period_of_performance_start: raw.start ?? null,
    total_obligation: raw.amount ?? null,
    potential_total_value: raw.base_and_all_options ?? null,
  });

  const SETS = [
    {
      name: 'dev109',
      file: 'scripts/incumbent-eval/followon-labels-109.json',
      parentFiles: [resolve(OUT_DIR, 'parents-109.json')],
      enrichParentUei: true,
    },
    {
      name: 'holdout47',
      file: 'scripts/incumbent-eval/labels-holdout.json',
      parentFiles: [
        resolve(ROOT, 'docs/benchmarks/runs/2026-12-08/finder-holdout/parents-a.json'),
        resolve(ROOT, 'docs/benchmarks/runs/2026-12-08/finder-holdout/parents-b.json'),
      ],
      enrichParentUei: false,
    },
    {
      name: 'postcutoff58',
      file: 'scripts/incumbent-eval/labels-postcutoff-all.json',
      parentFiles: [resolve(ROOT, 'docs/benchmarks/runs/2026-12-09/incumbent-postcutoff-v2/parents.json')],
      enrichParentUei: false,
    },
  ];

  const allPiidsBySet: Record<string, Set<string>> = {};

  for (const s of SETS) {
    const raw = JSON.parse(readFileSync(resolve(ROOT, s.file), 'utf8'));
    const labels: Record<string, Label> = Object.fromEntries(
      Object.entries<Label>(raw.labels).filter(([, l]) => l.outcome === 'KEPT' || l.outcome === 'LOST'),
    );
    const piids = Object.keys(labels).sort();
    allPiidsBySet[s.name] = new Set(piids);

    console.log(`\n=== Loading ${s.name} (${piids.length} parents) ===`);
    const localParents = new Map<string, ParentWithId>();
    for (const pf of s.parentFiles) {
      if (!existsSync(pf)) continue;
      const pj = JSON.parse(readFileSync(pf, 'utf8'));
      for (const row of pj.parents ?? []) localParents.set(row.piid, toParentRecord(row));
    }

    const parents = new Map<string, ParentWithId>();
    const missingPiids: string[] = [];
    for (const piid of piids) {
      const p = localParents.get(piid);
      if (p) parents.set(piid, p);
      else missingPiids.push(piid);
    }
    if (missingPiids.length) {
      console.log(`  [${s.name}] fetching ${missingPiids.length} parents not in local snapshot from USAspending`);
      let mIdx = 0;
      await Promise.all(
        Array.from({ length: 3 }, async () => {
          while (mIdx < missingPiids.length) {
            const piid = missingPiids[mIdx++];
            parents.set(piid, await loadParent(piid));
          }
        }),
      );
      writeFileSync(cachePath, JSON.stringify(cache));
    }

    if (s.enrichParentUei) {
      let eIdx = 0;
      let eDone = 0;
      await Promise.all(
        Array.from({ length: 4 }, async () => {
          while (eIdx < piids.length) {
            const piid = piids[eIdx++];
            const p = parents.get(piid)!;
            if (!p.incumbent_parent_uei && p.generated_id) {
              try {
                const a = await get(`/awards/${encodeURIComponent(p.generated_id)}/`);
                p.incumbent_parent_uei = a?.recipient?.parent_recipient_uei ?? null;
              } catch {
                // Keep null if USAspending detail endpoint times out
              }
            }
            eDone++;
            if (eDone % 30 === 0 || eDone === piids.length) {
              console.log(`  [${s.name}] enriched parent_uei ${eDone}/${piids.length}`);
            }
          }
        }),
      );
      writeFileSync(cachePath, JSON.stringify(cache));
    }

    const cases: any[] = [];
    const scoreInputs: CaseResult[] = [];
    const t0 = Date.now();
    let cIdx = 0;
    let cDone = 0;
    await Promise.all(
      Array.from({ length: 4 }, async () => {
        while (cIdx < piids.length) {
          const piid = piids[cIdx++];
          const parent = parents.get(piid)!;
          const label = labels[piid];
          let capturedPool: FollowOnCandidate[] = [];
          const capturingMatcher: typeof matchFollowOn = (p, pool) => {
            capturedPool = pool;
            return matchFollowOn(p, pool);
          };
          const res = await findFollowOnAnyWinner(parent, {
            fetchImpl: memo,
            matcher: capturingMatcher,
            signal: AbortSignal.timeout(120_000),
          });
          cDone++;
          if (cDone % 10 === 0 || cDone === piids.length) {
            const sec = ((Date.now() - t0) / 1000).toFixed(1);
            console.log(`  [${s.name}] fetched pools ${cDone}/${piids.length} in ${sec}s (live=${replay.stats.live}, hits=${replay.stats.hits})`);
            writeFileSync(cachePath, JSON.stringify(cache));
          }
          const incomplete = res.status === 'failed' && /incomplete candidate pool/.test(res.error);
          const outcome = res.status === 'ok' ? res.outcome : incomplete ? 'incomplete' : 'failed';
          const award = res.status === 'ok' ? res.award : null;
          const reasons = res.status === 'ok' ? res.reasons : [res.error];
          const narrowed = reasons.some((r) => r.startsWith('search narrowed to fit:'));
          const enriched = enrichCandidates(parent, capturedPool);
          const targetNorm = normPiid(label.followon);
          const inRawPool = !!targetNorm && enriched.some((c) => normPiid(c.piid) === targetNorm);
          const inScreenedPool = !!targetNorm && enriched.some((c) => !c.screened_any && normPiid(c.piid) === targetNorm);

          scoreInputs.push({
            piid,
            label: label.outcome as 'KEPT' | 'LOST',
            outcome,
            found: award?.piid ?? null,
            exact_piid: !!award && !!label.followon && normPiid(award.piid) === targetNorm,
            winner_ok:
              !!award &&
              (label.outcome === 'KEPT' ? res.status === 'ok' && res.outcome === 'kept' : sameCompany(award.recipient_name, label.winner ?? null)),
            sim: res.status === 'ok' ? res.similarity : null,
            reasons,
          });

          cases.push({
            piid,
            label: {
              outcome: label.outcome,
              followon: label.followon ?? null,
              winner: label.winner ?? null,
            },
            parent,
            narrowed,
            baseline: {
              status: res.status,
              outcome,
              found_piid: award?.piid ?? null,
              found_recipient: award?.recipient_name ?? null,
              exact_piid: !!award && !!label.followon && normPiid(award.piid) === targetNorm,
              winner_ok:
                !!award &&
                (label.outcome === 'KEPT'
                  ? res.status === 'ok' && res.outcome === 'kept'
                  : sameCompany(award.recipient_name, label.winner ?? null)),
              similarity: res.status === 'ok' ? res.similarity : null,
              family: res.status === 'ok' ? res.family : null,
              reasons,
            },
            pool_stats: {
              n_raw: enriched.length,
              n_screened: enriched.filter((c) => !c.screened_any).length,
              target_in_raw_pool: inRawPool,
              target_in_screened_pool: inScreenedPool,
            },
            candidates: enriched,
          });
        }
      }),
    );

    cases.sort((a, b) => a.piid.localeCompare(b.piid));
    scoreInputs.sort((a, b) => a.piid.localeCompare(b.piid));
    const summary = scoreRows(scoreInputs);
    const totalRawPairs = cases.reduce((a, c) => a + c.pool_stats.n_raw, 0);
    const totalScreenedPairs = cases.reduce((a, c) => a + c.pool_stats.n_screened, 0);
    const inRaw = cases.filter((c) => c.pool_stats.target_in_raw_pool).length;
    const inScreened = cases.filter((c) => c.pool_stats.target_in_screened_pool).length;
    const narrowedCount = cases.filter((c) => c.narrowed).length;

    const payload = {
      meta: {
        set: s.name,
        labels_file: s.file,
        dataset_status: raw.dataset?.status ?? null,
        fetched_at: new Date().toISOString(),
        n_cases: cases.length,
        total_raw_pairs: totalRawPairs,
        total_screened_pairs: totalScreenedPairs,
        target_in_raw_pool: inRaw,
        target_in_screened_pool: inScreened,
        narrowed_cases: narrowedCount,
        baseline_summary: summary,
      },
      cases,
    };

    const jsonStr = JSON.stringify(payload);
    const digest = createHash('sha256').update(jsonStr).digest('hex').slice(0, 16);
    const outPath = resolve(OUT_DIR, `${s.name}.json`);
    writeFileSync(outPath, jsonStr);
    // Save cache incrementally after each set so restarts never lose work.
    writeFileSync(cachePath, JSON.stringify(cache));

    console.log(
      `${s.name}: cases=${summary.cases} | raw_pairs=${totalRawPairs} screened_pairs=${totalScreenedPairs} | ` +
        `target_in_raw=${inRaw}/${summary.cases} target_in_screened=${inScreened}/${summary.cases} | narrowed=${narrowedCount}`,
    );
    console.log(
      `  baseline followon-match.ts: kept_right=${summary.kept_right} false_kept=${summary.false_kept} ` +
        `lost_right=${summary.lost_right} false_lost=${summary.false_lost} unknown=${summary.unknown} ` +
        `incomplete=${summary.incomplete} failed=${summary.failed} exact_piid=${summary.exact_piid} ` +
        `correct=${summary.kept_right + summary.lost_right}/${summary.cases} | digest=${digest}`,
    );
  }

  // Assert zero overlap across the three sets
  const overlap = (a: Set<string>, b: Set<string>) => [...a].filter((x) => b.has(x)).length;
  console.log(
    `\nZero-overlap check: dev109&holdout47=${overlap(allPiidsBySet.dev109, allPiidsBySet.holdout47)}, ` +
      `dev109&postcutoff58=${overlap(allPiidsBySet.dev109, allPiidsBySet.postcutoff58)}, ` +
      `holdout47&postcutoff58=${overlap(allPiidsBySet.holdout47, allPiidsBySet.postcutoff58)}`,
  );
  console.log(`USAspending cache stats: hits=${replay.stats.hits}, live=${replay.stats.live}, uncached=${replay.stats.uncached}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
