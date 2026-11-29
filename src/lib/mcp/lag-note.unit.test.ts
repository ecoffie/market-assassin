import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { lagNoteFor, annotateLag, TIME_SERIES_LAG_TOOLS, DOD_LAG_TEXT, DOD_LAG_SOURCE_URL } from './lag-note';
import { listMcpTools } from './tool-registry';
import { DEFENSE_LAG_LINE } from '@/lib/ask-mindy/outreach-rules';

describe('structured lag note (_meta.lag)', () => {
  it('every listed tool is a real MCP tool; budget and SBA scorecard tools are not time-series award tools', () => {
    const names = new Set(listMcpTools().map((d) => (d as { function?: { name?: string } }).function?.name));
    for (const t of TIME_SERIES_LAG_TOOLS) expect(names.has(t), t).toBe(true);
    expect(TIME_SERIES_LAG_TOOLS.has('get_sba_goaling_share')).toBe(false);
    expect(TIME_SERIES_LAG_TOOLS.has('get_agency_budget_trends')).toBe(false);
  });
  it('carries source + rule + text with no date; the source is the one the answer line links', () => {
    const lag = lagNoteFor('get_recipient_annual_obligations', { _meta: {} });
    expect(lag).toMatchObject({ rule: 'dod_90_day', source: 'USAspending: About the Data', source_url: DOD_LAG_SOURCE_URL, applies: 'unknown' });
    expect(DOD_LAG_TEXT).not.toMatch(/\b20\d\d\b|\bas of\b|current through/i);
    expect(DEFENSE_LAG_LINE).toContain(DOD_LAG_SOURCE_URL);
  });
  it('applies follows the tool\'s own check', () => {
    expect(lagNoteFor('search_past_contracts', { _meta: { lag_note: 'x' } }, { date_from: '2026-10-01' })?.applies).toBe(true);
    expect(lagNoteFor('search_past_contracts', { _meta: {} }, { date_from: '2020-01-01', date_to: '2020-12-31' })?.applies).toBe(false);
    expect(lagNoteFor('search_past_contracts', { _meta: {} }, {})?.applies).toBe('unknown');
    expect(lagNoteFor('get_buying_offices', { _meta: { defense_lag: { applies: true } } })?.applies).toBe(true);
    expect(lagNoteFor('get_buying_offices', { _meta: { defense_lag: null } })?.applies).toBe(false);
    expect(lagNoteFor('get_vehicle_spend_mix', { _meta: {} })?.applies).toBe('unknown');
  });
  it('non-time-series tools get nothing; annotate is additive and never overwrites', () => {
    expect(lagNoteFor('find_opportunities', { _meta: {} })).toBeNull();
    const r: { _meta?: Record<string, unknown> } = {};
    annotateLag('get_contractor_award_history', r);
    expect((r._meta?.lag as { rule?: string })?.rule).toBe('dod_90_day');
    const own = { _meta: { lag: { custom: true }, lag_note: 'kept' } };
    annotateLag('get_agency_spending_detail', own);
    expect(own._meta).toEqual({ lag: { custom: true }, lag_note: 'kept' });
    expect(() => annotateLag('get_agency_spending_detail', null)).not.toThrow();
  });
  it('runMcpTool annotates every result (chat and hosted MCP share it)', () => {
    const src = readFileSync(join(process.cwd(), 'src/lib/mcp/tool-registry.ts'), 'utf8');
    const run = src.slice(src.indexOf('export async function runMcpTool('), src.indexOf('let PARAMS_BY_NAME'));
    expect(run).toMatch(/annotateLag\(name, run\.result, args\)/);
    expect(readFileSync(join(process.cwd(), 'src/lib/mcp/metered.ts'), 'utf8')).toMatch(/await runMcpTool\(/);
  });
});
