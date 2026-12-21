import { describe, expect, it, vi } from 'vitest';
import type Stripe from 'stripe';
import {
  agentMove, actionLabels, bodyToHtml, decideSend, distinctSolicitationsViewed, dunningStageDue, fillPlaceholders, firstNameOf, formatMoney,
  freeTrialNudgeDue, FREE_TRIAL_NUDGE_VIEWS, parseDraft, SOLICITATION_VIEW_TOKENS, typedValuesIn, verifyOpsSecret,
} from './core';
import { stillRelevant, type LiveState } from './live-state';
import { monthlyCents } from './metrics';
import { growthAgentStripeHook, invoiceSubscriptionId, isCancelClick, recoveryFactsFromInvoice } from './stripe-hook';
import { pastDueSubscription } from '@/components/app/PastDueBanner';

const NOW = new Date('2026-12-13T12:00:00Z');

describe('agentMove (Maker-Checker loop, max 3 tries)', () => {
  it('lets checkers pass a row forward', () => {
    expect(agentMove({ status: 'drafted', attempts: 0 }, 'spec_passed')).toEqual({ ok: true, status: 'spec_passed', attempts: 0 });
    expect(agentMove({ status: 'spec_passed', attempts: 1 }, 'ready')).toEqual({ ok: true, status: 'ready', attempts: 1 });
  });
  it('sends a failed check back to the writer and counts it', () => {
    expect(agentMove({ status: 'drafted', attempts: 0 }, 'new')).toEqual({ ok: true, status: 'new', attempts: 1 });
  });
  it('blocks the row on the third failure instead of looping', () => {
    const r = agentMove({ status: 'spec_passed', attempts: 2 }, 'new');
    expect(r).toMatchObject({ ok: true, status: 'blocked', attempts: 3 });
  });
  it('refuses moves reserved for the sender and humans', () => {
    for (const to of ['sent', 'approved', 'shadow_logged', 'awaiting_approval']) {
      expect(agentMove({ status: 'spec_passed', attempts: 0 }, to).ok).toBe(false);
    }
    expect(agentMove({ status: 'new', attempts: 0 }, 'ready').ok).toBe(false); // cannot skip the checkers
    expect(agentMove({ status: 'drafted', attempts: 0 }, 'ready').ok).toBe(false);
    expect(agentMove({ status: 'drafted', attempts: 0 }, 'nonsense').ok).toBe(false);
  });
});

describe('decideSend (two switches must both allow a real email)', () => {
  it('never sends in shadow, paused or unknown modes', () => {
    expect(decideSend('shadow', 'on')).toBe('log');
    expect(decideSend('paused', 'on')).toBe('skip');
    expect(decideSend('weird', 'on')).toBe('log');
  });
  it('asks a human in copilot', () => expect(decideSend('copilot', 'on')).toBe('ask'));
  it('sends in autonomous only when GROWTH_AGENT_SEND is on', () => {
    expect(decideSend('autonomous', 'on')).toBe('send');
    expect(decideSend('autonomous', undefined)).toBe('log');
    expect(decideSend('autonomous', 'true')).toBe('log');
  });
});

describe('drafts and placeholders', () => {
  it('parses Subject + body', () => {
    expect(parseDraft('Subject: Hi {{first_name}}\n\nYour card failed.')).toEqual({ subject: 'Hi {{first_name}}', body: 'Your card failed.' });
    expect(parseDraft('no subject line')).toBeNull();
  });
  it('fills placeholders and reports missing ones', () => {
    expect(fillPlaceholders('Hi {{first_name}}, fix it: {{ portal_url }}', { first_name: 'Dana', portal_url: 'https://x' }))
      .toEqual({ text: 'Hi Dana, fix it: https://x', missing: [] });
    expect(fillPlaceholders('{{savings}}', {}).missing).toEqual(['savings']);
  });
  it('catches typed links, customer ids and dollar amounts', () => {
    expect(typedValuesIn('Pay at https://billing.stripe.com/x for $149.00, cus_ABC123')).toHaveLength(3);
    expect(typedValuesIn('Fix it here: {{portal_url}} ({{amount_due}})')).toEqual([]);
  });
  it('escapes HTML in the body', () => {
    expect(bodyToHtml('<b>hi</b>\n\nhttps://getmindy.ai/app')).toBe('<p>&lt;b&gt;hi&lt;/b&gt;</p>\n<p><a href="https://getmindy.ai/app">https://getmindy.ai/app</a></p>');
  });
});

describe('recovery triggers', () => {
  it('schedules day 3 then day 7 once each', () => {
    const day0 = new Date('2026-12-01T12:00:00Z');
    expect(dunningStageDue(day0, new Date('2026-12-03T12:00:00Z'), ['dunning_day0'])).toBeNull();
    expect(dunningStageDue(day0, new Date('2026-12-04T12:00:00Z'), ['dunning_day0'])).toBe('dunning_day3');
    expect(dunningStageDue(day0, new Date('2026-12-05T12:00:00Z'), ['dunning_day0', 'dunning_day3'])).toBeNull();
    expect(dunningStageDue(day0, new Date('2026-12-08T12:00:00Z'), ['dunning_day0', 'dunning_day3'])).toBe('dunning_day7');
    expect(dunningStageDue(day0, new Date('2026-12-09T12:00:00Z'), ['dunning_day0', 'dunning_day3', 'dunning_day7'])).toBeNull();
  });
  it('builds writer facts without card data', () => {
    const invoice = {
      customer_name: 'Dana Smith', amount_due: 14900, currency: 'usd', attempt_count: 1,
      lines: { data: [{ description: '1 × Mindy Pro (at $149.00 / month)' }] },
    } as unknown as Stripe.Invoice;
    const facts = recoveryFactsFromInvoice(invoice, ['email_open', 'saved_search_created', 'report_generated', 'saved_search_created', 'map_opened'], NOW);
    expect(facts).toMatchObject({ first_name: 'Dana', amount_due: '$149.00', stage: 'dunning_day0', actions_known: true });
    expect(facts.last_3_actions).toEqual(['saved search created', 'report generated', 'map opened']);
    expect(recoveryFactsFromInvoice(invoice, null, NOW)).toMatchObject({ last_3_actions: [], actions_known: false });
  });
  it('names and money are safe', () => {
    expect(firstNameOf('  ana-maria lopez')).toBe('ana-maria');
    expect(firstNameOf('ACME LLC <script>')).toBe('ACME');
    expect(firstNameOf('123 Corp')).toBeNull();
    expect(formatMoney(null, 'usd')).toBeNull();
  });
  it('ignores email opens and link clicks when picking recent actions', () => expect(actionLabels(['email_click', 'link_click', 'login'])).toEqual([]));
});

describe('invoice subscription id (both Stripe API shapes)', () => {
  it('reads the old and the new field', () => {
    expect(invoiceSubscriptionId({ subscription: 'sub_old' } as unknown as Stripe.Invoice)).toBe('sub_old');
    expect(invoiceSubscriptionId({ parent: { subscription_details: { subscription: 'sub_new' } } } as unknown as Stripe.Invoice)).toBe('sub_new');
    expect(invoiceSubscriptionId({} as Stripe.Invoice)).toBeNull();
  });
});

describe('cancel clicks route to a human', () => {
  const ev = (now: boolean, prev: boolean | undefined) => ({
    type: 'customer.subscription.updated',
    data: { object: { cancel_at_period_end: now }, previous_attributes: prev === undefined ? {} : { cancel_at_period_end: prev } },
  }) as unknown as Stripe.Event;
  it('fires only on the false → true change', () => {
    expect(isCancelClick(ev(true, false))).toBe(true);
    expect(isCancelClick(ev(true, undefined))).toBe(false);
    expect(isCancelClick(ev(false, true))).toBe(false);
  });
});

describe('webhook hook is inert unless switched on', () => {
  it('touches nothing when GROWTH_AGENT_QUEUE is not on', async () => {
    vi.stubEnv('GROWTH_AGENT_QUEUE', '');
    const stripe = { subscriptions: { retrieve: vi.fn() } } as unknown as Stripe;
    const from = vi.fn();
    await growthAgentStripeHook({ id: 'evt_1', type: 'invoice.payment_failed', data: { object: {} } } as unknown as Stripe.Event, stripe, { from } as never, NOW);
    expect(from).not.toHaveBeenCalled();
    expect((stripe.subscriptions.retrieve as unknown as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });
  it('never throws into the webhook', async () => {
    vi.stubEnv('GROWTH_AGENT_QUEUE', 'on');
    const stripe = { subscriptions: { retrieve: vi.fn().mockRejectedValue(new Error('stripe down')) } } as unknown as Stripe;
    const event = { id: 'evt_2', type: 'invoice.payment_failed', data: { object: { customer: 'cus_1', subscription: 'sub_1', customer_email: 'a@b.co' } } } as unknown as Stripe.Event;
    await expect(growthAgentStripeHook(event, stripe, {} as never, NOW)).resolves.toBeUndefined();
    vi.unstubAllEnvs();
  });
});

describe('live-state relevance (guardrail 2)', () => {
  const base: LiveState = { customer: 'cus_1', email: 'a@b.co', name: null, pastDue: false, hasAppSubscription: true, interval: 'month', amountDueCents: null, currency: null };
  it('a dunning email is relevant only while still past due', () => {
    expect(stillRelevant('recovery', 'dunning_day3', { ...base, pastDue: true })).toBe(true);
    expect(stillRelevant('recovery', 'dunning_day3', base)).toBe(false);
  });
  it('never upsells a past-due or annual customer', () => {
    const paying = { ...base, appStatus: 'active', appPriceId: 'price_pro_mo', appUnitAmountCents: 14900, appIntervalCount: 1, appQuantity: 1 };
    expect(stillRelevant('expansion', 'annual_offer', paying)).toBe(true);
    // Phase 3: a trial, a Team plan (legacy or seat-based), a canceling sub, or an unknown plan is not offered anything
    expect(stillRelevant('expansion', 'annual_offer', { ...paying, appStatus: 'trialing' })).toBe(false);
    expect(stillRelevant('expansion', 'team_plan', { ...paying, appPriceId: 'price_1TZxaaK5zyiZ50PBzhQJ1Pk8' })).toBe(false);
    expect(stillRelevant('expansion', 'annual_offer', { ...paying, appPriceId: 'price_1UgRmNK5zyiZ50PBB0eGUTYw' })).toBe(false);
    expect(stillRelevant('expansion', 'annual_offer', { ...paying, appCancelAtPeriodEnd: true })).toBe(false);
    expect(stillRelevant('expansion', 'annual_offer', base)).toBe(false);
    expect(stillRelevant('expansion', 'annual_offer', { ...base, pastDue: true })).toBe(false);
    expect(stillRelevant('expansion', 'annual_offer', { ...base, interval: 'year' })).toBe(false);
  });
  it('a free-to-trial nudge is relevant only while the user is still free and not past due', () => {
    const free = { ...base, hasAppSubscription: false, interval: null };
    expect(stillRelevant('expansion', 'free_to_trial_3viewed', free)).toBe(true); // still free → nudge
    // started a trial → the nudge is moot, the sender closes it
    expect(stillRelevant('expansion', 'free_to_trial_3viewed', { ...free, hasAppSubscription: true })).toBe(false);
    // a past-due free user is not nudged to start a trial
    expect(stillRelevant('expansion', 'free_to_trial_3viewed', { ...free, pastDue: true })).toBe(false);
  });
});

describe('free-to-trial value moment (3 solicitations viewed)', () => {
  // `action` is the event's metadata.action — the real emitters log event_type 'tool_use' for every view.
  const ev = (action: string, noticeId: string | null): { action: string | null; noticeId: string | null } => ({ action, noticeId });
  it('counts distinct solicitations: 3 unique notices → due', () => {
    expect(distinctSolicitationsViewed([
      ev('listing_open', 'N1'), ev('open_details', 'N2'), ev('listing_open', 'N3'),
    ])).toBe(3);
    expect(freeTrialNudgeDue(3)).toBe(true);
  });
  it('2 distinct (even with repeats) is not yet a value moment', () => {
    expect(distinctSolicitationsViewed([
      ev('listing_open', 'N1'), ev('listing_open', 'N1'), ev('open_details', 'N2'),
    ])).toBe(2);
    expect(freeTrialNudgeDue(2)).toBe(false);
  });
  it('the same notice viewed twice counts once', () => {
    expect(distinctSolicitationsViewed([
      ev('listing_open', 'N1'), ev('listing_open', 'N1'), ev('listing_open', 'N1'),
    ])).toBe(1);
  });
  it('ignores non-view actions and events with no notice id', () => {
    expect(distinctSolicitationsViewed([
      ev('save_to_pipeline', 'N1'), ev('listing_open', null), ev('map_search', 'N2'),
      ev('open_details', 'N3'), ev('open_details', 'N4'), ev('listing_open', 'N5'),
    ])).toBe(3); // N3, N4, N5 only
  });
  it('unknown (null) is never due — never nudge on a failed read', () => {
    expect(freeTrialNudgeDue(null)).toBe(false);
    expect(freeTrialNudgeDue(undefined as unknown as null)).toBe(false);
  });
  it('the threshold and view tokens are the documented constants', () => {
    expect(FREE_TRIAL_NUDGE_VIEWS).toBe(3);
    expect([...SOLICITATION_VIEW_TOKENS]).toEqual(['listing_open', 'open_details']);
  });
});

describe('ops secret', () => {
  const secret = 'x'.repeat(32);
  it('accepts only the exact bearer secret', () => {
    expect(verifyOpsSecret(`Bearer ${secret}`, secret)).toBe(true);
    expect(verifyOpsSecret(`Bearer ${secret}y`, secret)).toBe(false);
    expect(verifyOpsSecret(null, secret)).toBe(false);
  });
  it('fails closed when the secret is unset or short', () => {
    expect(verifyOpsSecret('Bearer abc', undefined)).toBe(false);
    expect(verifyOpsSecret('Bearer short', 'short')).toBe(false);
  });
});

describe('scorecard math', () => {
  const sub = (amount: number, interval: 'month' | 'year', pct?: number) => ({
    items: { data: [{ quantity: 1, price: { unit_amount: amount, recurring: { interval, interval_count: 1 } } }] },
    discounts: pct ? [{ source: { coupon: { percent_off: pct } } }] : [],
  }) as unknown as Stripe.Subscription;
  it('normalises annual plans to monthly and applies percent coupons', () => {
    expect(monthlyCents(sub(14900, 'month'))).toBe(14900);
    expect(monthlyCents(sub(149000, 'year'))).toBe(12417);
    expect(monthlyCents(sub(14900, 'month', 50))).toBe(7450);
  });
});

describe('past-due banner', () => {
  it('never shows for another product or an MCP plan (appTier null)', () => {
    expect(pastDueSubscription([{ id: 'sx', status: 'past_due', billedTo: 'a', appTier: null }])).toBeNull();
    expect(pastDueSubscription([{ id: 'sy', status: 'unpaid', billedTo: 'a' }])).toBeNull();
  });
  it('shows for past_due or unpaid only', () => {
    expect(pastDueSubscription([{ id: 's1', status: 'active', billedTo: 'a@b.co' }])).toBeNull();
    expect(pastDueSubscription([{ id: 's1', status: 'active', billedTo: 'a', appTier: 'pro' }, { id: 's2', status: 'past_due', billedTo: 'b', appTier: 'pro' }])?.id).toBe('s2');
    expect(pastDueSubscription([{ id: 's3', status: 'unpaid', billedTo: 'b', appTier: 'team' }])?.id).toBe('s3');
    expect(pastDueSubscription(null)).toBeNull();
  });
});

describe('migration: hold keys are normalized (Reviewer B round 2, P1-d)', () => {
  it('normalizes hold and outreach emails on write and compares trimmed lower-case on read', async () => {
    const { readFileSync } = await import('node:fs');
    const sql = readFileSync(new URL('../../../supabase/migrations/20261213_growth_agent_queue.sql', import.meta.url), 'utf8');
    expect(sql).toMatch(/CREATE TRIGGER trg_growth_agent_holds_normalize BEFORE INSERT OR UPDATE OF customer_email ON growth_agent_holds/);
    expect(sql).toMatch(/CREATE TRIGGER trg_growth_agent_outreach_normalize BEFORE INSERT OR UPDATE OF customer_email ON growth_agent_outreach_log/);
    expect(sql).toMatch(/NEW\.customer_email := lower\(btrim\(NEW\.customer_email\)\)/);
    expect(sql.match(/lower\(btrim\(customer_email\)\) = lower\(btrim\(p_email\)\)/g)).toHaveLength(2);
    expect(sql).not.toMatch(/customer_email = lower\(p_email\)/);
  });
});
