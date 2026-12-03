import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { linkExpiryNote, buildHint } from './market-report';

/** Report sharing PR 2: MCP output and catalog text carry the link's expiry (no owner-controls promise until a screen exists). */
describe('linkExpiryNote', () => {
  it('names the UTC date and no owner controls', () => {
    expect(linkExpiryNote('2031-02-20T23:30:00.000Z')).toBe(' The link expires on February 20, 2031.');
  });
  it('says nothing for no expiry or a bad value (never invents a date)', () => {
    expect(linkExpiryNote(null)).toBe('');
    expect(linkExpiryNote(undefined)).toBe('');
    expect(linkExpiryNote('soon')).toBe('');
  });
});

describe('the AI hint tells the host when the link expires', () => {
  const base = {
    subject: 'widgets',
    summary: { total_market: 1_000_000, naics_count: 3, buying_agencies: 2, top_contractors: 4, recompetes: 1, forecasts: 0 },
    _meta: { degraded: false, sections_grounded: 3 },
  };
  it('with a link and an expiry: summary and how_to_use name the date and the owner controls', () => {
    const h = buildHint({ ...base, deliverable: { html: '<p/>', url: 'https://getmindy.ai/reports/abc', report_id: 'abc', expires_at: '2031-02-20T00:00:00.000Z' } } as never);
    expect(h.summary).toContain('Shareable report: https://getmindy.ai/reports/abc The link expires on February 20, 2031');
    expect(h.how_to_use).toContain('with a Download PDF link. The link expires on February 20, 2031.');
    expect(h.how_to_use).not.toContain('Save-as-PDF');
  });
  it('a link without an expiry (saved before the migration) claims no date', () => {
    const h = buildHint({ ...base, deliverable: { html: '<p/>', url: 'https://getmindy.ai/reports/abc', report_id: 'abc', expires_at: null } } as never);
    expect(h.summary).not.toContain('expires');
    expect(h.how_to_use).not.toContain('expires on');
  });
});

describe('catalog descriptions (both registration paths)', () => {
  const registry = readFileSync(join(process.cwd(), 'src/lib/mcp/tool-registry.ts'), 'utf8');
  const server = readFileSync(join(process.cwd(), 'src/mcp/server.ts'), 'utf8');
  it('tool-registry points at deliverable.expires_at (null = none), promises no owner controls; no print-dialog promise', () => {
    const at = registry.indexOf("name: 'generate_market_report'");
    const desc = registry.slice(at, registry.indexOf('parameters:', at));
    expect(desc).toContain('expires');
    expect(desc).toContain('deliverable.expires_at');
    expect(desc).toContain('null = no expiry recorded');
    expect(desc).not.toContain('extend or revoke');
    expect(desc).not.toContain('after 90 days');
    expect(desc).not.toContain('Save-as-PDF');
  });
  it('server.ts zod registration says the same', () => {
    const at = server.indexOf("'generate_market_report',");
    const desc = server.slice(at, server.indexOf('inputSchema:', at));
    expect(desc).toContain('deliverable.expires_at');
    expect(desc).toContain('null = no expiry recorded');
    expect(desc).not.toContain('extend or revoke');
    expect(desc).not.toContain('after 90 days');
  });
});

describe('Ask Mindy keeps the expiry when it rebuilds the deliverable for the model', () => {
  const chat = readFileSync(join(process.cwd(), 'src/app/api/app/chat/route.ts'), 'utf8');
  it('both rebuilds of `deliverable` carry expires_at, and every parsed type declares it', () => {
    const rebuilds = chat.match(/deliverable: \{ url: parsed\.deliverable\?\.url \?\? null[^}]*\}/g) || [];
    expect(rebuilds).toHaveLength(2);
    for (const r of rebuilds) expect(r).toContain("expires_at: parsed.deliverable?.expires_at ?? null");
    const types = chat.match(/deliverable\?: \{ html\?: string; url\?: string \| null; report_id\?: string \| null[^}]*\}/g) || [];
    expect(types.length).toBeGreaterThanOrEqual(3);
    for (const t of types) expect(t).toContain('expires_at?: string | null');
  });
});

