/**
 * Opportunities search accepts a pasted SAM.gov link (customer call 2026-12-12): a teammate sent a
 * sam.gov opportunity URL and the user had to open SAM.gov, copy the solicitation number and paste
 * that instead. The search box now pulls the notice id out of the link and looks it up exactly.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { noticeIdFromSamLink } from '@/lib/sam/sam-link';

const ID = '0a1b2c3d4e5f60718293a4b5c6d7e8f9';

describe('noticeIdFromSamLink', () => {
  it.each([
    [`https://sam.gov/opp/${ID}/view`],
    [`https://sam.gov/workspace/contract/opp/${ID}/view`],
    [`https://www.sam.gov/opp/${ID}/view`],
    [`sam.gov/opp/${ID}/view`],
    [`  https://sam.gov/opp/${ID}/view?keywords=x#description  `],
    [`https://sam.gov/opp/${ID}`],
    [`https://SAM.gov/opp/${ID.toUpperCase()}/view`],
  ])('extracts the notice id from %s', (url) => {
    expect(noticeIdFromSamLink(url)).toBe(ID);
  });

  it('accepts a bare notice id (32 hex, with or without dashes)', () => {
    expect(noticeIdFromSamLink(ID)).toBe(ID);
    expect(noticeIdFromSamLink('0a1b2c3d-4e5f-6071-8293-a4b5c6d7e8f9')).toBe(ID);
  });

  it.each([
    ['cybersecurity'],
    ['N0017426R1003'],
    ['https://example.com/opp/' + ID + '/view'],
    ['https://sam.gov/search/?keywords=drones'],
    ['https://sam.gov/opp/not-a-notice-id/view'],
    ['https://notsam.gov/opp/' + ID + '/view'],
    [''],
  ])('returns null for %s (today\'s keyword search is unchanged)', (raw) => {
    expect(noticeIdFromSamLink(raw)).toBeNull();
  });
});

describe('mi-dashboard route uses the linked notice id', () => {
  const src = readFileSync(join(process.cwd(), 'src/app/api/mi-dashboard/route.ts'), 'utf8');
  it('looks the notice up by notice_id instead of keyword-matching the URL text', () => {
    expect(src).toContain('noticeIdFromSamLink(search)');
    expect(src).toMatch(/\.eq\('notice_id', linkedNoticeId\)/);
  });
});
