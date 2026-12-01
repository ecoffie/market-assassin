import { describe, expect, it } from 'vitest';
import { toMirrorEntity } from './uei-mirror';
import type { LocalEntityHit } from '@/lib/sam/entity-local-fallback';

describe('toMirrorEntity', () => {
  it('maps a local mirror hit to what the resolver reads (synthetic)', () => {
    const hit = {
      asOf: '2026-11-01T00:00:00Z',
      entity: {
        ueiSAM: 'TESTAAAAAAA1', legalBusinessName: 'ZYPHRA ANALYTICS LLC', dbaName: 'Zyphra',
        registrationStatus: 'Active', registrationExpirationDate: '2099-01-01', entityUrl: 'zyphra-test.example',
        physicalAddress: { city: 'Testville', stateOrProvince: 'VA' },
        pointsOfContact: [{ name: 'X', email: 'a@zyphra-test.example' }, { name: 'Y', email: '' }],
      },
    } as unknown as LocalEntityHit;
    expect(toMirrorEntity(hit)).toEqual({
      uei: 'TESTAAAAAAA1', legalBusinessName: 'ZYPHRA ANALYTICS LLC', dbaName: 'Zyphra', city: 'Testville', state: 'VA',
      registrationStatus: 'Active', registrationExpiry: '2099-01-01', entityUrl: 'zyphra-test.example',
      pocEmails: ['a@zyphra-test.example'], asOf: '2026-11-01T00:00:00Z',
    });
  });
});
