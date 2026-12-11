import { describe, expect, it } from 'vitest';
import { dispositions, labelDecision, leakTerms } from './outcome';

const BACKGROUND =
  'On March 1, 2024, the Army issued the RFP as a small business set-aside for base operations support. ' +
  'The RFP contemplated award on a best-value tradeoff basis considering technical approach, past performance, and price. ' +
  'The agency received six proposals. Acme was rated good under technical approach with a price of $41.2 million; ' +
  'the awardee was rated outstanding with a price of $44.9 million. The contracting officer selected the awardee as the best value. ' +
  'After a debriefing, Acme filed this protest with our Office.';

function decision(o: { opening?: string; ruling?: string; closing?: string; background?: string; discussion?: string } = {}): string {
  return [
    'Matter of: Acme Services, LLC',
    'File: B-422001',
    'Date: May 1, 2024',
    'DIGEST',
    'Protest challenging the evaluation of technical proposals is denied where the evaluation was reasonable.',
    'DECISION',
    o.opening ?? 'Acme Services, LLC, of Reston, Virginia, protests the award of a contract to Beta Corp. under request for proposals (RFP) No. W91-24-R-0001, issued by the Department of the Army. Acme argues that the agency unreasonably evaluated technical proposals.',
    o.ruling ?? 'We deny the protest.',
    'BACKGROUND',
    o.background ?? BACKGROUND,
    'DISCUSSION',
    o.discussion ?? 'We find the evaluation reasonable and consistent with the solicitation. Acme has not shown prejudice.',
    o.closing ?? 'The protest is denied.',
    'Edda Emmanuelli Perez',
    'General Counsel',
  ].join('\n');
}

describe('dispositions', () => {
  it('reads every ruling verb, ignores infinitives, and orders sustained first', () => {
    expect(dispositions('We deny the protest in part and dismiss it in part')).toEqual(['denied', 'dismissed']);
    expect(dispositions('We sustain the protest in part and deny it in part')).toEqual(['sustained', 'denied']);
    expect(dispositions('We deny the protest because there is no basis to sustain it')).toEqual(['denied']);
    expect(dispositions('The protest is dismissed')).toEqual(['dismissed']);
  });
});

describe('labelDecision', () => {
  it('labels from the ruling line and gives the model only the opening and BACKGROUND', () => {
    const r = labelDecision(decision());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.value.outcome).toBe('denied');
    expect(r.value.facts).toContain('Acme argues that the agency unreasonably evaluated');
    expect(r.value.facts).toContain('the awardee was rated outstanding');
    expect(r.value.facts).not.toMatch(/We deny|DISCUSSION|We find|denied where|DIGEST/);
  });

  it('labels a mixed ruling by its strongest disposition and marks it mixed', () => {
    const r = labelDecision(decision({ ruling: 'We sustain the protest in part and deny it in part.', closing: 'We sustain the protest in part and deny it in part.' }));
    expect(r.ok && r.value).toMatchObject({ outcome: 'sustained', mixed: true });
  });

  it('excludes a decision whose closing ruling disagrees with its opening ruling', () => {
    expect(labelDecision(decision({ closing: 'The protest is dismissed.' }))).toMatchObject({ ok: false, reason: 'ruling_closing_disagree' });
  });

  it('excludes a decision with no closing ruling above the signature (text cut off)', () => {
    const cut = decision().split('\nThe protest is denied.')[0];
    expect(labelDecision(cut)).toMatchObject({ ok: false, reason: 'no_closing_ruling' });
  });

  it('excludes reconsideration and costs requests, by title or by the opening', () => {
    expect(labelDecision(decision(), { caseName: 'Acme Services, LLC--Reconsideration' })).toMatchObject({ ok: false, reason: 'not_a_protest' });
    const costs = decision({ opening: 'Acme Services, LLC, requests that our Office recommend that it be reimbursed the costs of filing and pursuing its protest of the award to Beta Corp.' });
    expect(labelDecision(costs)).toMatchObject({ ok: false, reason: 'not_a_protest' });
  });

  it('keeps multi-protester cases and "challenges" openings', () => {
    const multi = decision({ opening: 'Acme Services, LLC, and Delta Inc. protest the award of a contract to Beta Corp. under RFP No. W91-24-R-0001, issued by the Department of the Army. They argue the evaluation was unreasonable.' });
    expect(labelDecision(multi).ok).toBe(true);
    const challenges = decision({ opening: 'Acme Services, LLC challenges the award of a contract to Beta Corp. under RFP No. W91-24-R-0001, issued by the Department of the Army. Acme argues the evaluation was unreasonable.' });
    expect(labelDecision(challenges).ok).toBe(true);
  });

  it('excludes a case whose input would hint at the ruling', () => {
    const leaky = decision({ background: `${BACKGROUND} Our Office sustained an earlier protest of this procurement.` });
    expect(labelDecision(leaky)).toMatchObject({ ok: false, reason: 'facts_leak' });
  });

  it('does not treat an earlier round of corrective action as a leak', () => {
    const r = labelDecision(decision({ background: `${BACKGROUND} In response to an earlier protest, the agency took corrective action and reevaluated proposals.` }));
    expect(r.ok).toBe(true);
  });

  it('caps a long input at a sentence end and marks it truncated', () => {
    const r = labelDecision(decision({ background: BACKGROUND.repeat(10) }), { maxFactsChars: 1500 });
    expect(r.ok && r.value.facts_truncated).toBe(true);
    if (r.ok) {
      expect(r.value.facts.length).toBeLessThanOrEqual(1500);
      expect(r.value.facts.endsWith('.')).toBe(true);
    }
  });
});

describe('leakTerms', () => {
  it('flags ruling language and leaves ordinary facts alone', () => {
    expect(leakTerms('The protest is denied.')).toHaveLength(1);
    expect(leakTerms('We conclude the evaluation was reasonable.')).toHaveLength(1);
    expect(leakTerms('Req. for Dismissal at 4-5.')).toHaveLength(1);
    expect(leakTerms('The agency requested that the protest be dismissed.')).toHaveLength(1);
    expect(leakTerms('Agency Reply to Opposition for Dismissal, May 25, 2017, at 3.')).toHaveLength(1);
    expect(leakTerms('The agency rated the protester acceptable and selected the awardee.')).toEqual([]);
  });
});
