'use client';

/**
 * Admin: Ask Mindy review (data-loop plan W4-1). One eligible answer at a time, next to the tool evidence it rested on;
 * the reviewer records Pass / Fail / Cannot verify, the earliest wrong step, a class and a short note.
 *
 * Auth: the Supabase session already in this browser (Bearer). The shared admin password is never sent and the API
 * refuses it. The taxonomy (verdicts, steps, classes, version) is read from src/lib/evals/failure-taxonomy.ts, so
 * freezing v1.0 there changes nothing in this file.
 *
 * Keys (outside the note box): p pass · f fail · c cannot verify · 1–9/0 earliest wrong step · e evidence ·
 * s skip · Enter save.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { getSupabase } from '@/lib/supabase/client';
import { ACTIVE_TAXONOMY_VERSION, EARLIEST_WRONG_STEPS, FAILURE_CLASSES, OTHER_UNCLASSIFIED, VERDICTS, validateLabel, type Verdict } from '@/lib/evals/failure-taxonomy';

interface QueueItem {
  tier: 'sample_failed' | 'sample_unknown' | 'sample_pass' | 'unscored';
  account: string; basis: string; message_id: string; question: string; answer: string;
  evidence: string[]; evidence_truncated: boolean; evidence_result_count: number; tool_result_count: number | null;
  answering_model: string | null;
  quality_sample: { failed: boolean; unknown_reason: string | null; deterministic_flags: Record<string, number> } | null;
}
interface QueueData { items: QueueItem[]; eligible: number; labelled: number; complete: boolean; excluded: Record<string, number> }

const VERDICT_LABEL: Record<Verdict, string> = { pass: 'Pass', fail: 'Fail', cannot_verify: 'Cannot verify' };
const TIER_LABEL: Record<QueueItem['tier'], string> = {
  sample_failed: 'Quality sample: failed', sample_unknown: 'Quality sample: unknown', sample_pass: 'Quality sample: passed', unscored: 'Not sampled',
};

async function authHeader(): Promise<Record<string, string> | null> {
  const sb = getSupabase();
  const token = sb ? (await sb.auth.getSession()).data.session?.access_token : null;
  return token ? { authorization: `Bearer ${token}` } : null;
}

const TOO_MANY = 'Too many requests, try again shortly.';
/** A readable reason for a failed response: 429 is named, otherwise the route's message (or the rate limiter's `error`). */
function reason(status: number, j: { message?: string; error?: string }): string {
  if (status === 429) return TOO_MANY;
  return j.message || j.error || `HTTP ${status}`;
}

async function fetchQueue(): Promise<{ data?: QueueData; error?: string }> {
  const h = await authHeader();
  if (!h) return { error: 'Sign in with your own admin account. The shared admin password cannot review answers.' };
  const r = await fetch('/api/admin/ask-mindy-review/queue?limit=50', { headers: h, cache: 'no-store' });
  const j = await r.json().catch(() => ({})) as { message?: string; error?: string; data?: QueueData };
  return r.ok && j.data ? { data: j.data } : { error: reason(r.status, j) };
}

type Form = { forId: string | null; verdict: Verdict | null; step: string; cls: string; note: string; showEvidence: boolean };
const BLANK_FORM: Form = { forId: null, verdict: null, step: '', cls: '', note: '', showEvidence: false };

export default function AskMindyReviewPage() {
  const [data, setData] = useState<QueueData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [idx, setIdx] = useState(0);
  const [form, setForm] = useState<Form>(BLANK_FORM);
  const [status, setStatus] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  // Synchronous: a second Enter in the same tick runs before React flushes `saving`, so state alone cannot stop a double save.
  const saveInFlight = useRef(false);
  const shownId = useRef<string | null>(null);

  const apply = useCallback((r: { data?: QueueData; error?: string }) => {
    if (r.data) { setData(r.data); setIdx(0); setForm(BLANK_FORM); setStatus(null); setError(null); } else setError(r.error ?? 'Queue unavailable');
    setLoading(false);
  }, []);
  // The queue is not replaced while a label is being written: the write would then advance a list it was not made against.
  const load = useCallback(() => {
    if (saveInFlight.current) return;
    setLoading(true); void fetchQueue().then(apply);
  }, [apply]);
  useEffect(() => {
    let live = true;
    void fetchQueue().then((r) => { if (live) apply(r); });
    return () => { live = false; };
  }, [apply]);

  const item = data?.items[idx] ?? null;
  const itemId = item?.message_id ?? null;
  useEffect(() => { shownId.current = itemId; }, [itemId]);

  // The form belongs to ONE answer: a form last edited for another message_id reads as blank, so no render (and no save)
  // can ever pair an old assessment with a different answer.
  const cur: Form = form.forId === itemId ? form : BLANK_FORM;
  const { verdict, step, cls, note, showEvidence } = cur;
  const edit = useCallback((patch: Partial<Form>) => {
    setForm((prev) => ({ ...(prev.forId === itemId ? prev : BLANK_FORM), ...patch, forId: itemId }));
  }, [itemId]);

  const next = useCallback(() => { setForm(BLANK_FORM); setIdx((i) => i + 1); }, []);
  const skip = useCallback(() => {
    if (saveInFlight.current) return;
    setStatus(null); next();
  }, [next]);

  const label = {
    verdict: verdict ?? '',
    failure_class: verdict === 'fail' && cls ? cls : null,
    earliest_wrong_step: verdict === 'pass' ? null : step || null,
    taxonomy_version: ACTIVE_TAXONOMY_VERSION as string,
  };
  const check = verdict ? validateLabel(label) : { ok: false as const, errors: ['choose a verdict'] };

  const save = useCallback(async () => {
    if (!item || !verdict || !check.ok || saveInFlight.current) return;
    const savedId = item.message_id;
    saveInFlight.current = true;
    setSaving(true); setStatus(null);
    try {
      const h = await authHeader();
      if (!h) { setStatus('Signed out. Sign in again.'); return; }
      const r = await fetch('/api/admin/ask-mindy-review/labels', {
        method: 'POST', headers: { ...h, 'content-type': 'application/json' },
        body: JSON.stringify({ message_id: savedId, verdict, failure_class: label.failure_class, earliest_wrong_step: label.earliest_wrong_step, free_text_reason: note || null }),
      });
      const j = await r.json().catch(() => ({})) as { message?: string; error?: string; errors?: string[] };
      if (!r.ok) { setStatus(`Not saved: ${reason(r.status, j)}${j.errors ? ` (${j.errors.join('; ')})` : ''}`); return; }
      setStatus('Saved.');
      if (shownId.current === savedId) next(); // advance only past the answer that was saved, never a different one
    } catch {
      setStatus('Not saved: network error');
    } finally {
      saveInFlight.current = false;
      setSaving(false);
    }
  }, [item, verdict, check.ok, label.failure_class, label.earliest_wrong_step, note, next]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === 'TEXTAREA' || tag === 'INPUT' || tag === 'SELECT' || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key === 'p') edit({ verdict: 'pass' });
      else if (e.key === 'f') edit({ verdict: 'fail' });
      else if (e.key === 'c') edit({ verdict: 'cannot_verify' });
      else if (e.key === 'e') edit({ showEvidence: !showEvidence });
      else if (e.key === 's') skip();
      else if (e.key === 'Enter') void save();
      else if (/^[0-9]$/.test(e.key)) {
        const s = EARLIEST_WRONG_STEPS[e.key === '0' ? 9 : Number(e.key) - 1];
        if (s) edit({ step: s });
      } else return;
      e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [skip, save, edit, showEvidence]);

  return (
    <main style={{ maxWidth: 1100, margin: '0 auto', padding: '24px 16px', fontFamily: 'system-ui, sans-serif', color: '#111', background: '#fff', minHeight: '100vh' }}>
      <h1 style={{ fontSize: 22, margin: '0 0 4px' }}>Ask Mindy review</h1>
      <p style={{ margin: '0 0 16px', color: '#555', fontSize: 13 }}>
        Taxonomy <code>{ACTIVE_TAXONOMY_VERSION}</code>. Eligible answers only (internal, test, free plan; re-checked now). Keys: p / f / c verdict · 1–9, 0 step · e evidence · s skip · Enter save.
      </p>
      {error && <p role="alert" style={{ color: '#b00020' }}>{error}</p>}
      {loading && <p>Loading…</p>}
      {data && (
        <p style={{ fontSize: 13, color: '#555' }}>
          {data.eligible} eligible · {data.labelled} labelled · showing {Math.min(idx + 1, data.items.length)} of {data.items.length}
          {!data.complete && <b style={{ color: '#b00020' }}> · eligibility read incomplete</b>}
          {' '}<button onClick={load} disabled={saving} style={{ marginLeft: 8 }}>Reload</button>
        </p>
      )}
      {data && !item && !loading && <p>Nothing left to review.</p>}
      {item && (
        <section>
          <p style={{ fontSize: 13 }}>
            <b>{TIER_LABEL[item.tier]}</b> · {item.account} ({item.basis}) · {item.answering_model ?? 'model unknown'}
            {item.quality_sample?.unknown_reason && <> · unknown: {item.quality_sample.unknown_reason}</>}
            {item.quality_sample && Object.keys(item.quality_sample.deterministic_flags).length > 0 && <> · flags: {Object.entries(item.quality_sample.deterministic_flags).map(([k, v]) => `${k} ${v}`).join(', ')}</>}
          </p>
          <h2 style={{ fontSize: 15, margin: '12px 0 4px' }}>Question</h2>
          <div style={{ whiteSpace: 'pre-wrap', background: '#f5f5f5', padding: 12, borderRadius: 6 }}>{item.question || <i>(question not found)</i>}</div>
          <h2 style={{ fontSize: 15, margin: '12px 0 4px' }}>Answer</h2>
          <div style={{ whiteSpace: 'pre-wrap', background: '#f5f5f5', padding: 12, borderRadius: 6, maxHeight: 420, overflow: 'auto' }}>{item.answer}</div>

          {item.evidence_truncated && (
            <div role="alert" style={{ margin: '12px 0', padding: 12, border: '2px solid #b00020', background: '#fdecee', color: '#b00020', fontWeight: 700 }}>
              EVIDENCE TRUNCATED: the stored evidence is cut ({item.evidence_result_count} stored
              {item.tool_result_count !== null ? ` of ${item.tool_result_count} tool results` : ''}, or a result ends in “[cut]”).
              A fact missing from it may be in the part that was not kept: use Cannot verify, not Fail, for “not in evidence”.
            </div>
          )}
          <button onClick={() => edit({ showEvidence: !showEvidence })} style={{ margin: '8px 0' }} aria-expanded={showEvidence}>
            {showEvidence ? 'Hide' : 'Show'} evidence ({item.evidence_result_count}) [e]
          </button>
          {showEvidence && (
            <ol style={{ fontSize: 12, fontFamily: 'ui-monospace, monospace' }}>
              {item.evidence.map((ev, i) => <li key={i} style={{ whiteSpace: 'pre-wrap', wordBreak: 'break-word', marginBottom: 8 }}>{ev}</li>)}
            </ol>
          )}

          <div style={{ display: 'flex', gap: 8, margin: '12px 0', flexWrap: 'wrap' }}>
            {VERDICTS.map((v) => (
              <button key={v} onClick={() => edit({ verdict: v })} aria-pressed={verdict === v}
                style={{ padding: '8px 16px', fontWeight: 700, border: '2px solid #333', background: verdict === v ? '#333' : '#fff', color: verdict === v ? '#fff' : '#333' }}>
                {VERDICT_LABEL[v]} [{v === 'pass' ? 'p' : v === 'fail' ? 'f' : 'c'}]
              </button>
            ))}
          </div>
          {verdict && verdict !== 'pass' && (
            <label style={{ display: 'block', margin: '8px 0' }}>Earliest wrong step{' '}
              <select value={step} onChange={(e) => edit({ step: e.target.value })}>
                <option value="">(choose)</option>
                {EARLIEST_WRONG_STEPS.map((s, i) => <option key={s} value={s}>{i === 9 ? 0 : i + 1}. {s}</option>)}
              </select>
            </label>
          )}
          {verdict === 'fail' && (
            <label style={{ display: 'block', margin: '8px 0' }}>Failure class{' '}
              <select value={cls} onChange={(e) => edit({ cls: e.target.value })}>
                <option value="">(none: open coding)</option>
                {FAILURE_CLASSES.map((c) => <option key={c.id} value={c.id} title={c.definition}>{c.id} ({c.severity})</option>)}
                <option value={OTHER_UNCLASSIFIED}>{OTHER_UNCLASSIFIED}</option>
              </select>
            </label>
          )}
          <label style={{ display: 'block', margin: '8px 0' }}>Note (≤500 characters; no names, emails or phone numbers)
            <textarea value={note} onChange={(e) => edit({ note: e.target.value.slice(0, 500) })} rows={3} style={{ display: 'block', width: '100%' }} />
          </label>
          <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
            <button onClick={() => void save()} disabled={!check.ok || saving}>{saving ? 'Saving…' : 'Save [Enter]'}</button>
            <button onClick={skip} disabled={saving}>Skip [s]</button>
            {verdict && !check.ok && <span style={{ color: '#b00020', fontSize: 13 }}>{check.errors.join('; ')}</span>}
            {status && <span style={{ fontSize: 13 }}>{status}</span>}
          </div>
        </section>
      )}
    </main>
  );
}
