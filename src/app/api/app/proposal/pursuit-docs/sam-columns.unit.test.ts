/**
 * The notice-body fallback in pursuit-docs selects from sam_opportunities.
 * PostgREST rejects the WHOLE query when one selected column does not exist
 * (production 2026-12-07: "column sam_opportunities.description_url does not
 * exist"), which nulls the cached title/description/sow_text and pushes the
 * route to a live SAM call. Every selected column must be one the migrations
 * actually create.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '../../../../../..');
const MIGRATIONS = join(ROOT, 'supabase/migrations');

function samOpportunitiesColumns(): Set<string> {
  const cols = new Set<string>();
  for (const f of readdirSync(MIGRATIONS).filter(n => n.endsWith('.sql'))) {
    const sql = readFileSync(join(MIGRATIONS, f), 'utf8');
    const create = sql.match(/CREATE TABLE(?: IF NOT EXISTS)?\s+(?:public\.)?sam_opportunities\s*\(([\s\S]*?)\n\);/i);
    if (create) {
      for (const line of create[1].split('\n')) {
        const m = line.match(/^\s+([a-z_][a-z0-9_]*)\s+[A-Za-z]/);
        if (m) cols.add(m[1]);
      }
    }
    for (const alter of sql.matchAll(/ALTER TABLE\s+(?:public\.)?sam_opportunities\b([\s\S]*?);/gi)) {
      for (const m of alter[1].matchAll(/ADD COLUMN(?: IF NOT EXISTS)?\s+([a-z_][a-z0-9_]*)/gi)) cols.add(m[1]);
    }
  }
  return cols;
}

function samSelects(src: string): string[][] {
  const out: string[][] = [];
  for (const m of src.matchAll(/\.from\('sam_opportunities'\)\s*\.select\('([^']+)'\)/g)) {
    out.push(m[1].split(',').map(c => c.trim()).filter(Boolean));
  }
  return out;
}

describe('pursuit-docs sam_opportunities select', () => {
  const known = samOpportunitiesColumns();
  const src = readFileSync(join(__dirname, 'route.ts'), 'utf8');
  const selects = samSelects(src);

  it('parses the schema and finds the select', () => {
    for (const c of ['notice_id', 'title', 'description', 'sow_text', 'raw_data']) {
      expect(known.has(c)).toBe(true);
    }
    expect(selects.length).toBeGreaterThan(0);
  });

  it('selects only columns that exist on sam_opportunities', () => {
    for (const cols of selects) {
      expect(cols.filter(c => !known.has(c))).toEqual([]);
    }
  });

  it('never reads the non-existent description_url column', () => {
    expect(src).not.toMatch(/description_url/);
  });
});
