import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { directoryOfficeName, directoryRefreshOutcome, nameThatIsNotTheCode } from './directory-office-name';

describe('buying-office directory names', () => {
  it('prefers the SAM current name and falls back to the FPDS historical name', () => {
    expect(directoryOfficeName({
      sam_office_name: 'NAVSUP FLT LOG CTR NORFOLK',
      office_name: 'FLEET LOGISTICS CENTER',
    })).toEqual({ name: 'NAVSUP FLT LOG CTR NORFOLK', source: 'sam_office_name' });
    expect(directoryOfficeName({
      sam_office_name: '  ',
      office_name: 'W07V ENDIST MEMPHIS',
    })).toEqual({ name: 'W07V ENDIST MEMPHIS', source: 'fpds_office_name' });
  });

  it('stays unnamed when the directory row has no name', () => {
    expect(directoryOfficeName({ sam_office_name: null, office_name: '' })).toBeNull();
    expect(directoryOfficeName(null)).toBeNull();
  });

  it('does not treat the office code as a name', () => {
    expect(nameThatIsNotTheCode('FA7000', 'FA7000')).toBe('');
    expect(nameThatIsNotTheCode('FA7000', '10 CONS LGC')).toBe('10 CONS LGC');
    expect(directoryOfficeName({
      dodaac: 'FA7000',
      sam_office_name: 'FA7000',
      office_name: 'FA7000',
    })).toBeNull();
    expect(directoryOfficeName({
      dodaac: 'FA7000',
      sam_office_name: 'fa7000',
      office_name: '10 CONS LGC',
    })).toEqual({ name: '10 CONS LGC', source: 'fpds_office_name' });
  });

  it('a failed current-name pass is not a successful refresh', () => {
    const failed = directoryRefreshOutcome({ samNamesError: 'sam read failed' });
    expect(failed.success).toBe(false);
    expect(failed.httpStatus).toBe(503);
    expect(failed.cronOutcome).toBe('partial');
    expect(failed.disclosure).toBe('sam_office_name: sam read failed');
    expect(directoryRefreshOutcome({ samNamesError: null }).success).toBe(true);
  });

  it('agrees with the cron record on main: an early-signal failure is partial too', () => {
    const failed = directoryRefreshOutcome({ samNamesError: null, earlySignalError: 'bq timeout' });
    expect(failed).toMatchObject({ success: false, httpStatus: 503, cronOutcome: 'partial', disclosure: 'early_signal: bq timeout' });
    expect(directoryRefreshOutcome({ samNamesError: null, earlySignalError: null })).toMatchObject({ success: true, httpStatus: 200 });
  });

  it('the route returns the same verdict it reports', () => {
    const route = readFileSync(join(process.cwd(), 'src/app/api/cron/refresh-dodaac-directory/route.ts'), 'utf8');
    expect(route).toContain('directoryRefreshOutcome({ samNamesError, earlySignalError })');
    expect(route).toContain('reportCronOutcome(JOB, outcome.cronOutcome');
    expect(route).toContain('success: outcome.success');
    expect(route).toContain('{ status: outcome.httpStatus }');
    expect(route).toContain('!dryRun && viaDispatcher');
  });
});
