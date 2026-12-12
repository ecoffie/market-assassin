import { describe, expect, it } from 'vitest';
import type { CandidateEvidence, UeiResolution } from './uei-name-resolve';
import { addRejected, cleanTypedName, offeredUeis, signalsToInput, suggestionFrom } from './uei-suggest';

const PERSONAL_MAIL_FIXTURE = 'uei-fixture-do-not-contact@gmail.com'; // secret-scan: allow — synthetic provider fixture.

const cand = (uei: string, o: Partial<CandidateEvidence> = {}): CandidateEvidence => ({
  uei, legal_name: `Co ${uei}`, dba_name: null, city: 'Tampa', state: 'FL', exact_name: null, found_by: ['name'],
  corroboration: [], registration_active: true, registration_status: 'Active', mirror_as_of: null, ...o,
});
const res = (cls: UeiResolution['class'], uei: string | null, candidates: CandidateEvidence[]): UeiResolution =>
  ({ class: cls, uei, reason: 'r', candidates, lookups: { name_queries: 1, website_queries: 0, truncated: false } });

describe('signalsToInput: only what the owner already gave us', () => {
  it('uses Vault names, website host, business email domain and state', () => {
    expect(signalsToInput({ legal_name: 'Acme LLC', dba: 'Acme', website: 'https://www.acme.com/x', hq_state: 'fl' }, 'jo@acme.com'))
      .toEqual({ names: [{ value: 'Acme LLC', source: 'vault_legal_name' }, { value: 'Acme', source: 'vault_dba' }], domains: ['acme.com'], state: 'FL' });
  });
  it('ignores personal mail and .gov/.mil; null when nothing to match on', () => {
    expect(signalsToInput(null, PERSONAL_MAIL_FIXTURE)).toBeNull();
    expect(signalsToInput({}, 'jo@army.mil')).toBeNull();
    expect(signalsToInput(null, 'jo@acme.com')).toEqual({ names: [], domains: ['acme.com'], state: null });
  });
});

describe('typed name (chat "we are X") is a user_typed source', () => {
  it('is added first as user_typed; empty, too short or too long is ignored', () => {
    expect(signalsToInput(null, PERSONAL_MAIL_FIXTURE, '  Acme   Federal ')).toEqual({ names: [{ value: 'Acme Federal', source: 'user_typed' }], domains: [], state: null });
    expect(cleanTypedName('ab')).toBe('');
    expect(cleanTypedName('x'.repeat(121))).toBe('');
    expect(signalsToInput(null, PERSONAL_MAIL_FIXTURE, '')).toBeNull();
  });
});

describe('suggestionFrom: never silent, never a guess shown as fact', () => {
  it('EXACT / LIKELY → one suggestion with card fields only (no POC emails)', () => {
    const s = suggestionFrom(res('EXACT', 'AAAAAAAAAAA1', [cand('AAAAAAAAAAA1')]), []);
    expect(s).toEqual({ kind: 'suggest', company: { uei: 'AAAAAAAAAAA1', legal_name: 'Co AAAAAAAAAAA1', dba_name: null, city: 'Tampa', state: 'FL', registration_active: true } });
  });
  it('a rejected top match is never offered again; other candidates become a short list', () => {
    const s = suggestionFrom(res('LIKELY', 'AAAAAAAAAAA1', [cand('AAAAAAAAAAA1'), cand('BBBBBBBBBBB2')]), ['aaaaaaaaaaa1']);
    expect(s.kind).toBe('choose');
    expect(s.kind === 'choose' && s.companies.map((c) => c.uei)).toEqual(['BBBBBBBBBBB2']);
  });
  it('AMBIGUOUS → choose (active first, capped); NONE or all rejected → none', () => {
    const many = [cand('C00000000003', { registration_active: false }), ...['A', 'B', 'D', 'E', 'F', 'G'].map((x) => cand(`${x}0000000000${x}`))];
    const s = suggestionFrom(res('AMBIGUOUS', null, many), []);
    expect(s.kind === 'choose' && s.companies.length).toBe(5);
    expect(s.kind === 'choose' && s.companies.every((c) => c.registration_active)).toBe(true);
    expect(suggestionFrom(res('NONE', null, []), []).kind).toBe('none');
    expect(suggestionFrom(res('AMBIGUOUS', null, [cand('AAAAAAAAAAA1')]), ['AAAAAAAAAAA1']).kind).toBe('none');
  });
  it('UNAVAILABLE is unknown (show nothing), never "none"', () => {
    expect(suggestionFrom(res('UNAVAILABLE', null, []), []).kind).toBe('unknown');
  });
  it('offeredUeis lists exactly what was shown; addRejected dedupes and uppercases', () => {
    expect([...offeredUeis({ kind: 'none' })]).toEqual([]);
    expect(addRejected(['AAAAAAAAAAA1'], 'aaaaaaaaaaa1')).toEqual(['AAAAAAAAAAA1']);
    expect(addRejected(null, 'bbbbbbbbbbb2')).toEqual(['BBBBBBBBBBB2']);
  });
});
