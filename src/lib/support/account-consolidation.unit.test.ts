import { describe, expect, it } from 'vitest';
import { mergeList, planPipelineRow, rekeyStoragePath } from './account-consolidation';

const FROM = 'pat@acme-example.com';
const TO = 'pat.personal@gmail.com';

describe('mergeList', () => {
  it('keeps every destination value and appends new source values once', () => {
    expect(mergeList(['541512', '236220'], ['236220', '238210'])).toEqual(['541512', '236220', '238210']);
  });
  it('dedupes keywords case-insensitively and drops blanks', () => {
    expect(mergeList(['Roofing'], ['roofing', ' HVAC ', ''])).toEqual(['Roofing', 'HVAC']);
  });
  it('handles null on either side', () => {
    expect(mergeList(null, ['a'])).toEqual(['a']);
    expect(mergeList(['a'], null)).toEqual(['a']);
  });
});

describe('rekeyStoragePath', () => {
  it('moves the source prefix to the destination prefix', () => {
    expect(rekeyStoragePath(`${FROM}/resumes/1-cv.pdf`, FROM, TO)).toBe(`${TO}/resumes/1-cv.pdf`);
  });
  it('refuses a path outside the source prefix', () => {
    expect(rekeyStoragePath('someone@else.com/x.pdf', FROM, TO)).toBeNull();
    expect(rekeyStoragePath(null, FROM, TO)).toBeNull();
  });
});

describe('planPipelineRow', () => {
  it('moves a company-workspace row into the destination personal workspace', () => {
    expect(planPipelineRow({ id: '1', user_email: FROM, owner_email: FROM, workspace_id: 'acme-example.com' }, FROM, TO))
      .toEqual({ id: '1', user_email: TO, owner_email: TO, workspace_id: TO });
  });
  it('keeps a legacy null workspace null and a null owner null', () => {
    expect(planPipelineRow({ id: '2', user_email: FROM, owner_email: null, workspace_id: null }, FROM, TO))
      .toEqual({ id: '2', user_email: TO, owner_email: null, workspace_id: null });
  });
  it('keeps a third-party owner', () => {
    expect(planPipelineRow({ id: '3', user_email: FROM, owner_email: 'boss@acme-example.com', workspace_id: 'acme-example.com' }, FROM, TO).owner_email)
      .toBe('boss@acme-example.com');
  });
  it('refuses a row in someone else\'s workspace', () => {
    expect(() => planPipelineRow({ id: '4', user_email: FROM, owner_email: FROM, workspace_id: 'team-123' }, FROM, TO)).toThrow(/does not own/);
  });
  it('refuses a row that is not the source account\'s', () => {
    expect(() => planPipelineRow({ id: '5', user_email: 'x@y.com', owner_email: null, workspace_id: null }, FROM, TO)).toThrow(/not the source/);
  });
});
