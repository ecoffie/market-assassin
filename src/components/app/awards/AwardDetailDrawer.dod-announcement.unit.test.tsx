// @vitest-environment jsdom
/**
 * The app's award drawer shows the DoD announcement beside a Defense award that IS on USAspending: the record's value
 * first, the announcement's beside it labelled "from DoD announcement, <date>", and a gap the record leaves empty marked
 * as not in the award record. A contract number shared by different announcements lists all of them.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const authedFetch = vi.hoisted(() => vi.fn());
vi.mock('@/components/app/authHeaders', () => ({ authedFetch }));

import AwardDetailDrawer from './AwardDetailDrawer';

const detail = {
  obligated: 4250000, ceiling: 4250000, ceilingSource: 'base_and_all_options', parentIdvId: null, parentIdvPiid: null,
  popStart: '2025-09-29', popEnd: null, popPotentialEnd: null, recipientName: 'ACME FEDERAL LLC', recipientCity: 'TACOMA',
  recipientState: 'WA', recipientCongressionalDistrict: '', naicsDescription: '', pscDescription: '', fundingAccount: null, usaSpendingUrl: '',
};
const field = (f: string, official: string | null, announced: string) => ({ field: f, official, announced, filled: official === null, source: 'from DoD announcement, 2025-09-28' });
const announcement = {
  check: 'found', source: 'dod_contract_announcements', related: [],
  matched: { description: 'Acme Federal LLC ... barracks renovation ...', announcement_date: '2025-09-28' },
  fields: [field('description', 'BARRACKS RENOVATION JBLM', 'barracks renovation'), field('work_location', null, 'Joint Base Lewis-McChord, Washington')],
};

let root: Root;
let host: HTMLDivElement;
beforeEach(() => { authedFetch.mockReset(); host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host); });
afterEach(() => { act(() => root.unmount()); host.remove(); });
const flush = async () => { for (let i = 0; i < 4; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
const reply = (body: unknown) => authedFetch.mockResolvedValue({ status: 200, json: async () => body });

describe('AwardDetailDrawer — DoD announcement beside the record', () => {
  it('shows the record value first and the announcement beside it, labelled; a gap is marked as filled', async () => {
    reply({ success: true, detail, announcement });
    act(() => root.render(<AwardDetailDrawer awardId="CONT_AWD_W912DW26FA094" email="u@example.com" />));
    await flush();
    const desc = host.querySelector('[data-testid="award-announcement-description"]')!.textContent!;
    expect(desc.indexOf('BARRACKS RENOVATION JBLM')).toBeLessThan(desc.indexOf('barracks renovation'));
    expect(desc).toContain('(award record)');
    expect(desc).toContain('from DoD announcement, 2025-09-28');
    const loc = host.querySelector('[data-testid="award-announcement-work_location"]')!.textContent!;
    expect(loc).toContain('Joint Base Lewis-McChord, Washington');
    expect(loc).toContain('not in the award record; from DoD announcement, 2025-09-28');
    expect(host.textContent).not.toMatch(/\$4,250,000.*DoD announcement/);
  });

  it('lists every announcement when the contract number is shared', async () => {
    reply({ success: true, detail, announcement: { ...announcement, matched: null, fields: [], note: 'More than one DoD announcement names this contract number with a different award (different amount, firm or work location). All are shown; none is picked as the award.', shared: [{ description: 'Patrick SFB fuel', announcement_date: '2025-09-25' }, { description: 'Vandenberg SFB fuel', announcement_date: '2025-09-30' }] } });
    act(() => root.render(<AwardDetailDrawer awardId="X" email="u@example.com" />));
    await flush();
    const el = host.querySelector('[data-testid="award-announcement-shared"]')!;
    expect(el.textContent).toContain('Patrick SFB fuel');
    expect(el.textContent).toContain('Vandenberg SFB fuel');
    expect(el.textContent).toContain('none is picked');
  });

  it('a non-Defense award (no announcement block) renders no announcement section', async () => {
    reply({ success: true, detail });
    act(() => root.render(<AwardDetailDrawer awardId="X" email="u@example.com" />));
    await flush();
    expect(host.querySelector('[data-testid="award-announcement"]')).toBeNull();
  });

  it('a correction that matched no announced action is shown, even with no base announcement matched (Codex P2)', async () => {
    const unmatched = [{ announced_on: '2025-10-29', text: 'CORRECTION: The contract announced on Oct. 23, 2025, to Vitol Aviation Co. ... The correct amount is $50,000,000.', correct_contract_number: null, replaced_contract_number: null }];
    reply({ success: true, detail, announcement: { check: 'found', source: 'dod_contract_announcements', related: [{ description: 'modification' }], matched: null, fields: [], unmatched_corrections: unmatched } });
    act(() => root.render(<AwardDetailDrawer awardId="CONT_AWD_SPE60227D0456" email="u@example.com" />));
    await flush();
    const box = host.querySelector('[data-testid="award-announcement-unmatched-corrections"]');
    expect(box?.textContent).toMatch(/DoD correction, 2025-10-29 \(not matched to an announced action on file\)/);
    expect(box?.textContent).toMatch(/correct amount is \$50,000,000/);
  });

  it('shared-number announcements show each one\'s attached correction (Codex P2)', async () => {
    const corr = [{ announced_on: '2025-10-29', text: 'CORRECTION: ... The correct amount is $50,000,000.', correct_contract_number: null, replaced_contract_number: null }];
    reply({ success: true, detail, announcement: { check: 'found', source: 'dod_contract_announcements', related: [], matched: null, fields: [], note: 'shared',
      shared: [{ description: 'award A', announcement_date: '2025-10-23', corrections: corr }, { description: 'award B', announcement_date: '2025-10-24' }] } });
    act(() => root.render(<AwardDetailDrawer awardId="CONT_AWD_SHARED" email="u@example.com" />));
    await flush();
    const shared = host.querySelector('[data-testid="award-announcement-shared"]');
    expect(shared?.querySelectorAll('[data-testid="award-announcement-corrections"]')).toHaveLength(1);
    expect(shared?.textContent).toMatch(/DoD correction, 2025-10-29/);
  });

  it('a correction attached to a related modification is shown, with or without a base match (Codex P2)', async () => {
    const corr = [{ announced_on: '2025-11-03', text: 'CORRECTION: ... modification ... The correct amount is $15,000,000.', correct_contract_number: null, replaced_contract_number: null }];
    const mod = { description: 'Acme Federal LLC modification P00004', announcement_date: '2025-10-30', action: 'modification', corrections: corr };
    for (const matched of [null, announcement.matched]) {
      reply({ success: true, detail, announcement: { ...announcement, matched, fields: matched ? announcement.fields : [], related: [mod] } });
      act(() => root.render(<AwardDetailDrawer awardId={`CONT_AWD_MOD_${matched ? 'M' : 'N'}`} email="u@example.com" />));
      await flush();
      const box = host.querySelector('[data-testid="award-announcement-related-corrections"]');
      expect(box?.textContent).toContain('modification P00004');
      expect(box?.textContent).toMatch(/DoD correction, 2025-11-03: .*correct amount is \$15,000,000/);
    }
  });

  it('an announcement for another firm or vehicle under a reused number: the reason is shown, nothing is filled (Codex P2)', async () => {
    const note = "The DoD announcement for N0002426F7001 is under a different parent contract (N00024-21-D-4312), not this award's N0002421D9999. Shown for reference; nothing from it is used to fill this record.";
    reply({ success: true, detail, announcement: { check: 'found', source: 'dod_contract_announcements', matched: null, fields: [], note, related: [{ description: 'Alpha Marine LLC ship repair' }] } });
    act(() => root.render(<AwardDetailDrawer awardId="CONT_AWD_N0002426F7001" email="u@example.com" />));
    await flush();
    expect(host.querySelector('[data-testid="award-announcement-note"]')?.textContent).toMatch(/different parent contract/);
    expect(host.querySelector('[data-testid="award-announcement-description"]')).toBeNull();
  });
});
