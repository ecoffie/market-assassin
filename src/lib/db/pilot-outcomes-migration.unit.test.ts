/**
 * Pins the pilot-outcomes design (20261130_pilot_outcomes.sql, NOT applied) so a later edit cannot quietly drop the
 * rules that make pilot evidence trustworthy: unknown is never a pass, a claim needs ground truth, append-only, no
 * client access.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const sql = readFileSync('supabase/migrations/20261130_pilot_outcomes.sql', 'utf8');

describe('pilot outcomes migration (design)', () => {
  it('is additive and idempotent', () => {
    expect(sql).not.toMatch(/\bDROP\s+TABLE\b/i);
    expect(sql).not.toMatch(/\bALTER\s+TABLE\s+(?!public\.pilot)/i);
    expect(sql.match(/CREATE TABLE (?!IF NOT EXISTS)/g)).toBeNull();
    expect(sql).toMatch(/CREATE INDEX IF NOT EXISTS/);
  });
  it('a pass/agree/fail/disagree needs a ground-truth source, and a failure names its defect class', () => {
    expect(sql).toMatch(/result IN \('unknown', 'not_applicable'\) OR ground_truth_source IS NOT NULL/);
    expect(sql).toMatch(/result NOT IN \('fail', 'disagree'\) OR defect_class IS NOT NULL/);
  });
  it('unknown is its own bucket in the evidence view, never supporting', () => {
    const view = sql.split('CREATE OR REPLACE VIEW public.pilot_standard_evidence')[1].split(';')[0];
    expect(view).toMatch(/FILTER \(WHERE o\.result IN \('pass', 'agree'\)\s+AND \(o\.outcome_type <> 'buyer_decision' OR o\.reviewed_by IS NOT NULL\)\) AS supporting/);
    expect(view).toMatch(/FILTER \(WHERE o\.result = 'unknown'\s+OR \(o\.outcome_type = 'buyer_decision' AND o\.reviewed_by IS NULL/);
    expect(view).toMatch(/\)\s+AS unknown,/);
    expect(view).toMatch(/security_invoker = true/);
  });
  it('outcomes are append-only (trigger refuses UPDATE and DELETE; service role may only SELECT/INSERT)', () => {
    expect(sql).toMatch(/BEFORE UPDATE OR DELETE ON public\.pilot_outcomes/);
    expect(sql).toMatch(/BEFORE TRUNCATE ON public\.pilot_outcomes\s+FOR EACH STATEMENT/);
    expect(sql).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS uq_pilot_outcomes_supersedes ON public\.pilot_outcomes \(supersedes_id\) WHERE supersedes_id IS NOT NULL/);
    expect(sql).toMatch(/BEFORE UPDATE ON public\.pilots\s+FOR EACH ROW EXECUTE FUNCTION public\.pilots_touch_updated_at/);
    expect(sql).toMatch(/GRANT SELECT, INSERT ON TABLE public\.pilot_outcomes TO service_role/);
  });
  it('no client access: RLS on, privileges revoked from PUBLIC/anon/authenticated', () => {
    for (const t of ['pilots', 'pilot_outcomes']) {
      expect(sql).toContain(`ALTER TABLE public.${t} ENABLE ROW LEVEL SECURITY`);
      expect(sql).toContain(`ALTER TABLE public.${t} FORCE ROW LEVEL SECURITY`);
      expect(sql).toContain(`REVOKE ALL ON TABLE public.${t} FROM PUBLIC, anon, authenticated`);
    }
    expect(sql).not.toMatch(/CREATE POLICY/i);
  });
  it('says it is NOT applied and how to apply it', () => {
    expect(sql).toMatch(/NOT APPLIED/);
    expect(sql).toMatch(/--only 20261130_pilot_outcomes\.sql/);
  });
  it('government-only and keyed by agency (Eric: ACC, VA, Navy)', () => {
    expect(sql).toMatch(/agency\s+text NOT NULL CHECK \(agency ~ '\^\[A-Z\]/);
    expect(sql).toMatch(/CHECK \(buyer_kind = 'government_buyer'\)/);
    const view = sql.split('CREATE OR REPLACE VIEW public.pilot_standard_evidence')[1].split(';')[0];
    expect(view).toMatch(/GROUP BY o\.standard_ref, p\.agency/);
  });
  it('MRR fields agreed with Agent 2: report version, demo preset, second reviewer, idempotent import key', () => {
    expect(sql).toMatch(/report_version\s+int CHECK \(report_version IS NULL OR report_version > 0\)/);
    expect(sql).toMatch(/preset_id\s+text CHECK/);
    expect(sql).toMatch(/CHECK \(reviewed_by IS NULL OR reviewed_by <> recorded_by\)/);
    expect(sql).toMatch(/uq_pilot_outcomes_import_key\s+ON public\.pilot_outcomes \(pilot_id, deliverable_ref, standard_ref, observed_at\)/);
  });
  it('the evidence view excludes demo presets and counts an unreviewed buyer decision as unknown', () => {
    const view = sql.split('CREATE OR REPLACE VIEW public.pilot_standard_evidence')[1].split(';')[0];
    expect(view).toMatch(/o\.preset_id IS NULL/);
    expect(view).toMatch(/o\.outcome_type <> 'buyer_decision' OR o\.reviewed_by IS NOT NULL\)\) AS supporting/);
    expect(view).toMatch(/o\.outcome_type = 'buyer_decision' AND o\.reviewed_by IS NULL/);
  });
});
