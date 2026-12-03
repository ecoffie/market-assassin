import { describe, expect, it } from 'vitest';
import type { AppPanel } from './UnifiedSidebar';
import {
  NAV_GROUPS,
  NAV_PANELS,
  canAccessPanel,
  clickActionFor,
  groupForPanel,
  groupSummary,
  isGroupLocked,
  isGroupVisible,
  isGroupInSidebar,
  primaryMember,
  visibleMembers,
} from './nav-groups';

// Every panel the pre-grouping sidebar (NAV_SECTIONS) exposed as a row, minus the two that lost
// their tab in the 2026-12-03 restructure (RETIRED_TABS). The Map is a shell row of its own
// (UnifiedSidebar), not a panel group member.
const PREVIOUSLY_EXPOSED: AppPanel[] = [
  'chat', 'dashboard', 'market-intel',
  'pipeline', 'target-list',
  'pricing', 'proposals',
  'research', 'forecasts', 'recompetes', 'osbp-smb', 'micc-mrr', 'grants',
  'contractors', 'decision-makers',
  'vault', 'team', 'coach',
];

// All matches (alerts) and Vehicle watch (disa-watch): no tab since 2026-12-03, still reachable by
// deep link — each is an alias of the Opportunities group.
const RETIRED_TABS: AppPanel[] = ['alerts', 'disa-watch'];

// Panels that exist (PanelContainer renders them, deep links reach them) but are NOT tabs.
const HIDDEN_PANELS: AppPanel[] = ['my-market', 'contacts', 'library', 'knowledge-base', 'partner-finder', 'dibbs', 'settings', ...RETIRED_TABS];

const free = { userTier: 'free' as const };
const pro = { userTier: 'pro' as const };
const team = { userTier: 'team' as const };

describe('nav groups', () => {
  it('puts every previously exposed panel in exactly one group as a tab', () => {
    for (const panel of PREVIOUSLY_EXPOSED) {
      const owners = NAV_GROUPS.filter((g) => g.members.some((m) => m.panel === panel));
      expect(owners.map((g) => g.id), panel).toHaveLength(1);
    }
  });

  it('has no member that is not a known sidebar panel, and no duplicate members', () => {
    const all = NAV_GROUPS.flatMap((g) => g.members.map((m) => m.panel));
    expect(new Set(all).size).toBe(all.length);
    for (const panel of all) {
      expect(NAV_PANELS[panel], panel).toBeDefined();
      expect(PREVIOUSLY_EXPOSED).toContain(panel);
    }
    expect(all).toHaveLength(PREVIOUSLY_EXPOSED.length);
  });

  it('keeps hidden panels out of the tabs but maps them to one group for highlighting', () => {
    const members = new Set(NAV_GROUPS.flatMap((g) => g.members.map((m) => m.panel)));
    for (const panel of HIDDEN_PANELS) {
      expect(members.has(panel), panel).toBe(false);
      const owners = NAV_GROUPS.filter((g) => g.aliases?.includes(panel));
      expect(owners, panel).toHaveLength(1);
      expect(groupForPanel(panel)?.id).toBe(owners[0].id);
    }
  });

  it('uses the approved labels and order (Eric sign-off, 2026-12-03)', () => {
    expect(NAV_GROUPS.map((g) => g.label)).toEqual([
      'Ask Mindy', 'Opportunities', 'Pipeline', 'Proposals', 'Market Research', 'Account', 'For government',
    ]);
    const tabs = Object.fromEntries(NAV_GROUPS.map((g) => [g.id, g.members.map((m) => `${m.panel}:${m.tab}`)]));
    expect(tabs.opportunities).toEqual([
      'market-intel:SAM Dashboard', 'forecasts:Upcoming buys', 'recompetes:Expiring contracts', 'dashboard:Intel', 'grants:Grants',
    ]);
    expect(tabs.pursuits).toEqual(['pipeline:Opportunities', 'target-list:Offices']);
    expect(tabs.proposals).toEqual(['proposals:Proposals', 'pricing:Pricing']);
    expect(tabs.research).toEqual(['research:Market Research', 'contractors:Companies', 'decision-makers:Government contacts']);
    expect(tabs.account).toEqual(['vault:My Vault', 'team:Team', 'coach:Clients']);
    expect(tabs.government).toEqual(['osbp-smb:SMB market research', 'micc-mrr:KO research workspace']);
    // The removed groups are gone (their pages moved, nothing was deleted).
    for (const id of ['coming-up', 'pricing', 'players']) expect(tabs[id], id).toBeUndefined();
  });

  it('the sidebar rows are Ask Mindy, Opportunities, Pipeline, Proposals, Market Research (Account hidden)', () => {
    expect(NAV_GROUPS.filter((g) => isGroupInSidebar(g, pro)).map((g) => g.label)).toEqual([
      'Ask Mindy', 'Opportunities', 'Pipeline', 'Proposals', 'Market Research',
    ]);
    expect(NAV_GROUPS.filter((g) => isGroupInSidebar(g, { ...pro, canSeePrototypes: true })).map((g) => g.label)).toEqual([
      'Ask Mindy', 'Opportunities', 'Pipeline', 'Proposals', 'Market Research', 'For government',
    ]);
  });

  it('SAM Dashboard renders in the shell (no route href), so the tab never navigates away', () => {
    expect(NAV_PANELS['market-intel'].href).toBeUndefined();
  });

  it('the Account group is not a sidebar row, but still owns its pages', () => {
    const account = NAV_GROUPS.find((g) => g.id === 'account')!;
    expect(isGroupInSidebar(account, pro)).toBe(false);
    expect(groupForPanel('vault')?.id).toBe('account');
    const opps = NAV_GROUPS.find((g) => g.id === 'opportunities')!;
    expect(isGroupInSidebar(opps, pro)).toBe(true);
  });

  it('deep links resolve to the group containing the panel', () => {
    expect(groupForPanel('alerts')?.label).toBe('Opportunities');
    expect(groupForPanel('disa-watch')?.label).toBe('Opportunities');
    expect(groupForPanel('forecasts')?.label).toBe('Opportunities');
    expect(groupForPanel('target-list')?.label).toBe('Pipeline');
    expect(groupForPanel('pricing')?.label).toBe('Proposals');
    expect(groupForPanel('contractors')?.label).toBe('Market Research');
    expect(groupForPanel('contacts')?.label).toBe('Market Research');
    expect(groupForPanel('coach')?.label).toBe('Account');
  });

  it('shows "For government" only to prototype-allowlisted accounts', () => {
    const gov = NAV_GROUPS.find((g) => g.id === 'government')!;
    expect(isGroupVisible(gov, pro)).toBe(false);
    expect(isGroupVisible(gov, { ...pro, canSeePrototypes: true })).toBe(true);
  });

  it('a group click opens its first ACCESSIBLE member — Opportunities opens SAM Dashboard for every tier', () => {
    const opps = NAV_GROUPS.find((g) => g.id === 'opportunities')!;
    expect(primaryMember(opps, pro)?.panel).toBe('market-intel');
    expect(primaryMember(opps, free)?.panel).toBe('market-intel');
    expect(isGroupLocked(opps, free)).toBe(false);
  });

  it('a fully locked group keeps the old locked behaviour on its first member', () => {
    const pursuits = NAV_GROUPS.find((g) => g.id === 'pursuits')!;
    const proposals = NAV_GROUPS.find((g) => g.id === 'proposals')!;
    expect(isGroupLocked(pursuits, free)).toBe(true);
    expect(clickActionFor(primaryMember(pursuits, free)!.panel, free)).toBe('free_preview');
    expect(isGroupLocked(proposals, free)).toBe(true);
    expect(clickActionFor(primaryMember(proposals, free)!.panel, free)).toBe('upgrade');
    expect(clickActionFor('pricing', free)).toBe('upgrade');
  });

  it('keeps per-panel tier locks (Team / Clients, coach mode)', () => {
    expect(canAccessPanel('team', pro)).toBe(false);
    expect(canAccessPanel('team', team)).toBe(true);
    expect(canAccessPanel('coach', pro)).toBe(false);
    expect(canAccessPanel('coach', { ...pro, coachModeAllowed: true })).toBe(true);
    expect(canAccessPanel('settings', free)).toBe(true);
  });

  it('summarises a group by its tab names (the same words the tab bar shows)', () => {
    const opps = NAV_GROUPS.find((g) => g.id === 'opportunities')!;
    expect(groupSummary(opps, pro)).toBe('SAM Dashboard · Upcoming buys · Expiring contracts · Intel · Grants');
    expect(groupSummary(opps, pro)).not.toContain('Market Dashboard');
    for (const g of NAV_GROUPS) {
      const members = visibleMembers(g, pro);
      if (members.length > 1) expect(groupSummary(g, pro)).toBe(members.map((m) => m.tab).join(' · '));
    }
  });
});
