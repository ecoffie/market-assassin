import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MAC_STALE_MS, macAlertText, macApproval, needsTotal, nextAlert, titleFor } from '../../app/admin/orbital/needs-alert.js';

const NOW = Date.parse('2026-11-30T10:00:00Z');
const ago = (min: number) => new Date(NOW - min * 60e3).toISOString();
const local = (state: string, job: string, minAgo = 2) => ({ local: { state, job, updated: ago(minAgo) } });
const ASK = 'ERIC: allow JOB 7 on the Mac — npm ci in ma-orbouter';

describe('a permission prompt on Eric’s Mac is a needs-Eric item', () => {
  it('pending only for agent "local", state waiting, job starting "ERIC:"', () => {
    expect(macApproval(local('waiting', ASK), NOW)).toBe('pending');
    expect(macApproval(local('waiting', '  ERIC: allow JOB 8'), NOW)).toBe('pending');
    expect(macApproval(local('working', ASK), NOW)).toBe('none'); // it ran: cleared
    expect(macApproval(local('idle', ASK), NOW)).toBe('none');
    expect(macApproval(local('waiting', 'waiting on CI'), NOW)).toBe('none'); // waiting, but not on Eric
    expect(macApproval({ design: { state: 'waiting', job: ASK, updated: ago(1) } }, NOW)).toBe('none'); // other agents never count
    expect(macApproval(undefined, NOW)).toBe('none');
  });
  it('older than 60 minutes (or no time) is stale: never a live alert', () => {
    expect(MAC_STALE_MS).toBe(60 * 60e3);
    expect(macApproval(local('waiting', ASK, 59), NOW)).toBe('pending');
    expect(macApproval(local('waiting', ASK, 61), NOW)).toBe('stale');
    expect(macApproval({ local: { state: 'waiting', job: ASK, updated: '' } }, NOW)).toBe('stale');
    expect(needsTotal({ needs_you_reported: false, agents: local('waiting', ASK, 90) }, NOW)).toBeNull();
  });
});

describe('the Needs you count: batch plus a pending Mac prompt; unknown is never zero', () => {
  const batch = (n: number) => ({ items: Array.from({ length: n }, (_, i) => ({ pr: '#' + i })), say: null });
  it('no batch report and no prompt stays null, not 0', () => {
    expect(needsTotal({ needs_you_reported: false, agents: {} }, NOW)).toBeNull();
  });
  it('a pending prompt alone counts 1, even with no batch report', () => {
    expect(needsTotal({ needs_you_reported: false, agents: local('waiting', ASK) }, NOW)).toBe(1);
  });
  it('adds to a fresh batch; a heartbeat batch with nothing waiting plus no prompt is 0', () => {
    expect(needsTotal({ needs_you_reported: true, batch: batch(2), agents: local('waiting', ASK) }, NOW)).toBe(3);
    expect(needsTotal({ needs_you_reported: true, batch: batch(0), agents: local('idle', 'done') }, NOW)).toBe(0);
  });
  it('a new prompt while the page is open alerts; the tab title reads "(1) Needs you · Mindy Orbital"', () => {
    expect(nextAlert(null, 1, true).alert).toBe(true);
    expect(titleFor('Mindy Orbital', 1)).toBe('(1) Needs you · Mindy Orbital');
    expect(titleFor('Mindy Orbital', null)).toBe('Mindy Orbital');
  });
  it('the toast line is the job without the "ERIC:" prefix', () => {
    expect(macAlertText(local('waiting', ASK))).toBe('allow JOB 7 on the Mac — npm ci in ma-orbouter');
    expect(macAlertText(local('working', ASK))).toBeNull();
  });
});

describe('the scene is wired', () => {
  const src = readFileSync(join(__dirname, '../../..', 'src/app/admin/orbital/orbital-scene.js'), 'utf8');
  it('reads the Mac state each poll, lights Claude Local, counts it in Needs you, and marks stale asks unknown', () => {
    expect(src).toMatch(/MAC = NA\.macApproval\(s\.agents, Date\.now\(\)\);/);
    expect(src).toMatch(/ll\.classList\.toggle\('needs-eric', mac\)/);
    expect(src).toMatch(/WAITING \+ \(mac \? 1 : 0\)/);
    expect(src).toMatch(/Date\.now\(\) - t > NA\.MAC_STALE_MS\) return \{st: 'unknown'/);
    expect(src).toMatch(/'Allow on your Mac: ' \+ mt/);
    expect(src).not.toMatch(/requestPermission/); // notifications still only via the Enable alerts click
    // regression (caught in the browser): a patch comment once swallowed this declaration and crashed the page
    expect(src).toMatch(/^\s*let WAITING = null, waitPrev = null, waitPrimed = false; const BASE_TITLE = document\.title;/m);
  });
});
