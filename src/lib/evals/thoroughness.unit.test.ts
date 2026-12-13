import { describe, it, expect } from 'vitest';
import { measure, specifics, gradeJudgeOutput, isEmptyResult, RUBRIC, SCHEMA, type ThoroughnessTranscript } from './thoroughness';

// A passing research transcript: a search, then a follow-up that reuses the incumbent and contract id the search returned.
const SEARCH_RESULT = '{"results":[{"piid":"W91247-21-C-0042","incumbent":"Acme Facility Services","office":"Mission Installation Contracting Command","naics":"561210"}],"count":1}';
const PASSING: ThoroughnessTranscript = { tool_calls: [
  { tool: 'get_expiring_contracts', args: { query: 'facilities maintenance', state: 'NC' }, result_excerpt: SEARCH_RESULT },
  { tool: 'get_contractor_profile', args: { name: 'Acme Facility Services' }, result_excerpt: '{"name":"Acme Facility Services","awards":12,"set_aside":"8(a)"}' },
  { tool: 'get_award_detail', args: { piid: 'W91247-21-C-0042' }, result_excerpt: '{"piid":"W91247-21-C-0042","number_of_offers":3}' },
] };
const EVIDENCE = PASSING.tool_calls.map((c) => c.result_excerpt).join('\n');
const DIMS = ['contracts coming up for recompete and their incumbents', 'measured competition', 'set-aside status of the work'];

describe('measure()', () => {
  it('a passing transcript: distinct tools, no repeats, no empties, every follow-up linked to an earlier result', () => {
    expect(measure(PASSING)).toEqual({ calls: 3, distinct_tools: 3, repeated_calls: 0, empty_results: 0, recovered_after_empty: 0, followup_linked_calls: 2, followup_possible: 2 });
  });

  it('a repeated-call transcript counts same tool + same args as repeats, and an empty result retried identically as not recovered', () => {
    const empty = '{"results":[],"count":0}';
    const t: ThoroughnessTranscript = { tool_calls: [
      { tool: 'find_opportunities', args: { query: 'janitorial' }, result_excerpt: empty },
      { tool: 'find_opportunities', args: { query: 'janitorial' }, result_excerpt: empty },
      { tool: 'find_opportunities', args: { query: 'janitorial' }, result_excerpt: empty },
      { tool: 'find_opportunities', args: { query: 'custodial services' }, result_excerpt: '{"results":[{"id":"x"}],"count":1}' },
    ] };
    expect(measure(t)).toEqual({ calls: 4, distinct_tools: 1, repeated_calls: 2, empty_results: 3, recovered_after_empty: 1, followup_linked_calls: 0, followup_possible: 3 });
  });

  it('a transcript with no tool calls measures zero, never negative', () => {
    expect(measure({ tool_calls: [] })).toEqual({ calls: 0, distinct_tools: 0, repeated_calls: 0, empty_results: 0, recovered_after_empty: 0, followup_linked_calls: 0, followup_possible: 0 });
  });

  it('ERROR results are failed results', () => {
    expect(isEmptyResult('ERROR: upstream timeout')).toBe(true);
    expect(isEmptyResult('{"count":12}')).toBe(false);
  });
});

describe('specifics()', () => {
  it('extracts ids, 6-digit codes, multi-word names and emails (lower-cased), and drops short tokens', () => {
    const s = specifics('Contract W91247-21-C-0042 under 561210 held by Acme Facility Services; contact buyer.one@army.mil; Ref AB');
    expect([...s].sort()).toEqual(['561210', 'acme facility services', 'buyer.one@army.mil', 'w91247-21-c-0042'].sort());
  });
});

describe('gradeJudgeOutput()', () => {
  it('a grounded judge output passes both binary axes', () => {
    const g = gradeJudgeOutput({
      dimensions: [
        { index: 0, investigated: true, evidence_quote: 'Acme Facility Services' },
        { index: 1, investigated: true, evidence_quote: '"number_of_offers":3' },
        { index: 2, investigated: true, evidence_quote: '"set_aside":"8(a)"' },
      ],
      missed_followups: [],
      recommendations: [{ text: 'Start with the MICC recompete', supported: true, evidence_quote: 'Mission Installation Contracting Command' }],
      stopped_prematurely: false, stopped_reason: 'All dimensions covered.',
    }, DIMS, EVIDENCE);
    expect(g).toMatchObject({ dimensions_total: 3, dimensions_investigated: 3, recommendations: 1, recommendations_supported: 1, stopped_prematurely: false });
    expect(g.axes).toEqual({ recommendation_backed: true, no_premature_stop: true });
    expect(g).not.toHaveProperty('earliest_failure_step');
  });

  it('a premature-stop judge output fails no_premature_stop and keeps the reason', () => {
    const g = gradeJudgeOutput({
      dimensions: [{ index: 0, investigated: true, evidence_quote: 'Acme Facility Services' }, { index: 1, investigated: false, evidence_quote: '' }],
      missed_followups: ['look up the incumbent', 'a', 'b', 'c', 'd', 'e'],
      recommendations: [],
      stopped_prematurely: true, stopped_reason: 'Answered after one search; competition never measured.',
    }, DIMS, EVIDENCE);
    expect(g.axes).toEqual({ recommendation_backed: true, no_premature_stop: false });
    expect(g.stopped_reason).toBe('Answered after one search; competition never measured.');
    expect(g.dimensions_investigated).toBe(1);
    expect(g.missed_followups).toHaveLength(5);
  });

  it('an ungrounded recommendation (quote not in the tool results) fails recommendation_backed, even when the judge said supported', () => {
    const g = gradeJudgeOutput({
      dimensions: [{ index: 0, investigated: true, evidence_quote: 'Globex Logistics holds the contract' }],
      missed_followups: [],
      recommendations: [
        { text: 'Start with the MICC recompete', supported: true, evidence_quote: 'Mission Installation Contracting Command' },
        { text: 'Bid the $40M Globex follow-on', supported: true, evidence_quote: 'Globex follow-on valued at $40M' },
      ],
      stopped_prematurely: false, stopped_reason: '',
    }, DIMS, EVIDENCE);
    expect(g.recommendations).toBe(2);
    expect(g.recommendations_supported).toBe(1);
    expect(g.dimensions_investigated).toBe(0);
    expect(g.axes).toEqual({ recommendation_backed: false, no_premature_stop: true });
  });

  it('a dimension index outside the checklist, or an empty quote, never counts', () => {
    const g = gradeJudgeOutput({ dimensions: [{ index: 9, investigated: true, evidence_quote: 'Acme Facility Services' }, { index: 0, investigated: true, evidence_quote: '  ' }] }, DIMS, EVIDENCE);
    expect(g.dimensions_investigated).toBe(0);
    expect(g.axes).toEqual({ recommendation_backed: true, no_premature_stop: true });
  });

  it('passes earliest_failure_step through only when the judge provides it', () => {
    expect(gradeJudgeOutput({ earliest_failure_step: 2 }, DIMS, EVIDENCE).earliest_failure_step).toBe(2);
    expect(gradeJudgeOutput({ earliest_failure_step: null }, DIMS, EVIDENCE)).not.toHaveProperty('earliest_failure_step');
  });
});

describe('judge contract', () => {
  it('the schema requires exactly the fields the post-processing reads', () => {
    expect(SCHEMA.required).toEqual(['dimensions', 'missed_followups', 'recommendations', 'stopped_prematurely', 'stopped_reason']);
    expect(RUBRIC).toMatch(/Length is not thoroughness/);
    expect(RUBRIC).toMatch(/copied EXACTLY from the tool results/);
  });
});
