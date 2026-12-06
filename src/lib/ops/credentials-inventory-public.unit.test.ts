/**
 * This repository is PUBLIC. docs/ops/credentials-inventory.md may describe the generic rotation process only; the
 * inventory itself (which credentials exist, where set, rotation dates/status, who can rotate) lives in the private
 * ops repository. This guard keeps per-credential operational detail from creeping back.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const doc = readFileSync(join(process.cwd(), 'docs', 'ops', 'credentials-inventory.md'), 'utf8');

describe('public credentials doc: process only, no inventory', () => {
  it('keeps the no-values rule and points to the private inventory', () => {
    expect(doc).toMatch(/No values, ever/);
    expect(doc).toMatch(/private ops repository/);
  });
  it('names no credential env vars, has no inventory tables and no dates', () => {
    expect(doc.match(/\b[A-Z][A-Z0-9]*_(?:[A-Z0-9]+_)*(?:KEY|SECRET|TOKEN|PASSWORD|JSON)\b/g) ?? []).toEqual([]);
    expect(doc).not.toMatch(/^\|.*\|\s*$/m);
    expect(doc).not.toMatch(/\b20\d\d-\d\d-\d\d\b/);
  });
  it('never tells operators to put real dates in the public JSON, keeps secrets out of shell history, and checks webhooks', () => {
    expect(doc).toMatch(/Record the dates in the private inventory/);
    expect(doc).toMatch(/leave its\s+`last_rotated` \/ `expires_on` as `null`/);
    expect(doc).toContain('read -rs V && printf \'%s\' "$V" | vercel env add');
    expect(doc).not.toMatch(/printf '…'/);
    expect(doc).toMatch(/signed webhook was received and accepted with the\s+new secret/);
    const json = readFileSync(join(process.cwd(), 'src', 'lib', 'ops', 'credential-expiry.json'), 'utf8');
    expect(json).toMatch(/keep every date null/);
  });
});

