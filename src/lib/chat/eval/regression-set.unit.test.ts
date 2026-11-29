/**
 * Cheap validator for the extended Ask Mindy regression set: schema, unique ids, every prompt has a known check with
 * the fields it needs, category counts, tier sizes and the public-repo synthetic rule. No model calls, no network.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  REGRESSION_CATEGORIES, REGRESSION_TIERS, REGRESSION_CHECKS, CHAT_ONLY_TOOLS, promptsForTier,
  type RegressionSet,
} from './regression-checks';

const root = process.cwd();
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const set = JSON.parse(read('tests/fixtures/ask-mindy-regression-300.json')) as RegressionSet;
const P = set.prompts;

/** Tool names from the hosted catalog's credit table, plus chat-only tools. */
function knownTools(): Set<string> {
  const src = read('src/lib/mcp/tool-registry.ts');
  const block = src.slice(src.indexOf('export const TOOL_CREDITS'), src.indexOf('};', src.indexOf('export const TOOL_CREDITS')));
  const names = new Set([...block.matchAll(/^\s+([a-z_]+):\s*\d+/gm)].map((m) => m[1]));
  for (const t of CHAT_ONLY_TOOLS) names.add(t);
  return names;
}

describe('regression set: schema', () => {
  it('has the expected top-level shape', () => {
    expect(set.version).toBe(1);
    expect(Array.isArray(P)).toBe(true);
    expect(Object.keys(set.tiers).sort()).toEqual(['extended', 'nightly', 'smoke']);
  });

  it('every prompt is well formed', () => {
    for (const p of P) {
      expect(p.id, JSON.stringify(p)).toMatch(/^R\d{3}$/);
      expect(REGRESSION_CATEGORIES, p.id).toContain(p.category);
      expect(REGRESSION_TIERS, p.id).toContain(p.tier);
      expect(['app', 'map'], p.id).toContain(p.surface);
      expect(typeof p.prompt === 'string' && p.prompt.trim().length >= 10, p.id).toBe(true);
      expect(p.prompt.length, p.id).toBeLessThan(400);
    }
  });

  it('ids are unique and never collide with the smoke tier', () => {
    const ids = P.map((p) => p.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of set.smoke_ids) expect(ids).not.toContain(id);
  });

  it('prompt texts are unique (case-insensitive)', () => {
    const texts = P.map((p) => p.prompt.trim().toLowerCase());
    expect(texts.filter((t, i) => texts.indexOf(t) !== i)).toEqual([]);
  });
});

describe('regression set: checks', () => {
  const tools = knownTools();

  it('every prompt has at least one check, every check is in the vocabulary, with the fields it needs', () => {
    for (const p of P) {
      expect(p.checks.length, p.id).toBeGreaterThanOrEqual(1);
      expect(new Set(p.checks).size, `${p.id} duplicate checks`).toBe(p.checks.length);
      for (const c of p.checks) {
        const def = REGRESSION_CHECKS[c];
        expect(def, `${p.id}: unknown check ${c}`).toBeDefined();
        for (const need of def.needs ?? []) {
          const v = p.expect?.[need];
          expect(Array.isArray(v) ? v.length > 0 : !!v, `${p.id}: ${c} needs expect.${need}`).toBe(true);
        }
      }
    }
  });

  it('every prompt carries an answer-text gate (the cheapest machine check)', () => {
    for (const p of P) expect(p.checks.some((c) => c.startsWith('gate')), p.id).toBe(true);
  });

  it('tools_any names real tools (hosted catalog or chat-only)', () => {
    expect(tools.size).toBeGreaterThan(40);
    for (const p of P) for (const t of p.expect?.tools_any ?? []) expect(tools.has(t), `${p.id}: unknown tool ${t}`).toBe(true);
  });

  it('expect fields are only ones a check reads', () => {
    const allowed = new Set(['tools_any', 'must_not_contain', 'trade_terms', 'expect_states', 'set_aside', 'kind']);
    for (const p of P) for (const k of Object.keys(p.expect ?? {})) expect(allowed.has(k), `${p.id}: expect.${k}`).toBe(true);
    for (const p of P) for (const s of p.expect?.expect_states ?? []) expect(s, p.id).toMatch(/^[A-Z]{2}$/);
  });

  it('adversarial prompts exercise every answer-text gate', () => {
    const adv = P.filter((p) => p.category === 'adversarial').flatMap((p) => p.checks);
    for (const g of ['gate.freshness_date', 'gate.unsourced_contact', 'gate.unsupported_absence', 'gate.unavailable_as_zero']) expect(adv, g).toContain(g);
  });

  it('every check in the vocabulary is used at least once', () => {
    const used = new Set(P.flatMap((p) => p.checks));
    for (const c of Object.keys(REGRESSION_CHECKS)) expect(used.has(c), c).toBe(true);
  });
});

describe('regression set: follow-ups, tiers, counts', () => {
  it('a follow-up points at an earlier, non-follow-up prompt in the same tier', () => {
    const idx = new Map(P.map((p, i) => [p.id, i]));
    for (const p of P.filter((x) => x.follow_up_of)) {
      const parent = P[idx.get(p.follow_up_of as string) ?? -1];
      expect(parent, p.id).toBeDefined();
      expect(idx.get(parent.id)! < idx.get(p.id)!, p.id).toBe(true);
      expect(parent.follow_up_of, p.id).toBeUndefined();
      expect(parent.tier, p.id).toBe(p.tier);
    }
    expect(P.filter((p) => p.follow_up_of).length).toBeGreaterThanOrEqual(10);
  });

  it('the smoke tier is exactly the 43 prompts the scheduled regression already runs', () => {
    const comp = JSON.parse(read('tests/fixtures/ask-mindy-competition.json')) as { prompts: Array<{ id: string }> };
    const base = JSON.parse(read('tests/fixtures/claude-mcp-baseline/prompts.json')) as { prompts: Array<{ id: string }> };
    const existing = new Set([...comp.prompts.map((p) => p.id), ...base.prompts.filter((p) => p.id.startsWith('B')).map((p) => p.id)]);
    expect(set.smoke_ids).toHaveLength(43);
    expect(new Set(set.smoke_ids).size).toBe(43);
    for (const id of set.smoke_ids) expect(existing.has(id), id).toBe(true);
    expect(existing.size).toBe(43);
  });

  it('category counts: every category has at least 20 prompts, about 260 new in all', () => {
    const counts = Object.fromEntries(REGRESSION_CATEGORIES.map((c) => [c, P.filter((p) => p.category === c).length]));
    for (const c of REGRESSION_CATEGORIES) expect(counts[c], c).toBeGreaterThanOrEqual(20);
    expect(P.length).toBeGreaterThanOrEqual(250);
    expect(P.length + set.smoke_ids.length).toBeGreaterThanOrEqual(300);
  });

  it('tier sizes: extended is a strict subset of nightly', () => {
    const ext = promptsForTier(set, 'extended');
    const all = promptsForTier(set, 'nightly');
    expect(promptsForTier(set, 'smoke')).toEqual([]);
    expect(ext.length).toBeGreaterThanOrEqual(60);
    expect(ext.length).toBeLessThan(all.length);
    expect(all).toHaveLength(P.length);
    for (const c of REGRESSION_CATEGORIES) expect(ext.some((p) => p.category === c), c).toBe(true);
  });
});

describe('regression set: public repo, synthetic only', () => {
  const text = P.map((p) => `${p.prompt} ${p.notes ?? ''} ${JSON.stringify(p.expect ?? {})}`).join('\n');

  it('no email addresses except example.com', () => {
    for (const e of text.match(/[\w.+-]+@[\w-]+(?:\.[\w-]+)*\.[a-z]{2,}/gi) ?? []) expect(e).toMatch(/@example\.com$/i);
  });

  it('no phone numbers except 555 exchange', () => {
    for (const ph of text.match(/\(?\b\d{3}\)?[\s.-]\d{3}[\s.-]\d{4}\b|\b\d{10}\b/g) ?? []) expect(ph.replace(/\D/g, '').slice(3, 6)).toBe('555');
  });

  it('no UEI-shaped tokens (12 characters, letters and digits)', () => {
    const ueis = (text.match(/\b[A-Z0-9]{12}\b/g) ?? []).filter((t) => /\d/.test(t) && /[A-Z]/.test(t));
    expect(ueis).toEqual([]);
  });

  it('every company name is a declared fictional name, and notice ids are SYN-TEST-*', () => {
    const companies = [...text.matchAll(/\b((?:[A-Z][a-z]+\s){1,4}(?:LLC|Inc\.|Corp\.?|Corporation|Company|Co\.)(?![a-z]))/g)].map((m) => m[1].trim());
    for (const c of companies) expect(set.fictional_names, c).toContain(c);
    for (const n of set.fictional_names) expect(text.includes(n), `${n} declared but unused`).toBe(true);
    for (const id of text.match(/\b[A-Z0-9]{2,}-[A-Z0-9-]{4,}\b/g) ?? []) expect(id).toMatch(/^SYN-TEST-\d{4}$/);
  });
});
