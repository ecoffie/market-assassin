/**
 * Sub-agency coverage is classified WITH the parent department (2026-12-13). The bare-name census could not tell
 * Interior's "Departmental Offices" ($2.19B FY2025) from Treasury's ($0.66B), or credit a child identity of one
 * department to a same-named office of another.
 */
import { describe, it, expect } from 'vitest';
import { classifySubagency } from './subagency-coverage';

describe('classifySubagency', () => {
  it('a child of the same parent is covered', () => {
    expect(classifySubagency('Department of Homeland Security', 'U.S. Coast Guard')).toEqual({ cls: 'covered', key: 'USCG' });
    expect(classifySubagency('Department of the Treasury', 'Internal Revenue Service')).toEqual({ cls: 'covered', key: 'IRS' });
  });
  it('a child registered under ANOTHER parent is a same-name collision, never coverage', () => {
    const c = classifySubagency('Department of the Treasury', 'U.S. Coast Guard');
    expect(c.cls).not.toBe('covered');
    expect(c.collision).toMatch(/USCG \(child of DHS\)/);
  });
  it('the same unmapped name under two departments is classified per department', () => {
    expect(classifySubagency('Department of the Interior', 'Departmental Offices').cls).toBe('parent_publishes');
    expect(classifySubagency('Department of the Treasury', 'Departmental Offices').cls).toBe('parent_publishes');
    expect(classifySubagency('Department of Commerce', 'Office of the Secretary').cls).toBe('unresolved');
  });
  it('a top-level identity decides on its own name (Army, Navy), and a recorded disposition is reported, not covered', () => {
    expect(classifySubagency('Department of Defense', 'Department of the Army')).toEqual({ cls: 'covered', key: 'ARMY' });
    expect(classifySubagency('Department of Defense', 'Defense Logistics Agency').cls).toBe('dispositioned');
  });
  it('a sub-agency of a department we hold nothing for is unresolved, not "parent publishes"', () => {
    expect(classifySubagency('Department of Education', 'Department of Education').cls).toBe('unresolved');
  });
});
