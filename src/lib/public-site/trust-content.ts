/**
 * Copy for the public data-trust pages (/trust and /trust/enterprise).
 *
 * Moved verbatim from the old /app/trust pages (2026-11-28) when the pages became public and
 * indexable. THE HARD RULE (docs/PRD-data-trust-layer.md): every claim maps to a shipped,
 * verified control. Make a claim true before publishing it, and never relabel a `building`
 * capability as live to make the page read better.
 *
 * Enterprise copy source of truth: docs/strategy/mindy-enterprise-onepager.md (keep in sync).
 */

export const TRUST_CONTACT_EMAIL = 'admin@getmindy.ai';

export interface TrustPromise {
  claim: string;
  how: string;
  detail: string;
}

export const TRUST_PROMISES: TrustPromise[] = [
  {
    claim: 'Only you can see your vault',
    how: 'Database-level row security',
    detail:
      'Every company profile, past-performance record, capability, team member, and uploaded document is tied to your account and readable only by our authenticated server on your behalf. It is enforced by the database itself (row-level security), not just by app code — so even a bug can’t hand your data to anyone else.',
  },
  {
    claim: 'We don’t train AI models on your data',
    how: 'Vetted no-training providers only',
    detail:
      'When Mindy uses AI to help draft a proposal or match your evidence, that request is routed only to a vetted allow-list of business API providers that contractually do not train their models on it. Anything carrying your vault data is restricted to that list in code — it can’t fall back to an unvetted provider, even under load. Your vault is never used to improve a model another company could query.',
  },
  {
    claim: 'The AI only ever sees your own data',
    how: 'Permission-filtered retrieval',
    detail:
      'When Mindy retrieves your capabilities and past performance to ground an answer, the search is scoped to your account at the source. The model is handed your rows and only your rows — it cannot reach across into anyone else’s vault.',
  },
  {
    claim: 'Your files stay private',
    how: 'Private storage, signed links',
    detail:
      'Resumes, capability statements, and pricing documents you upload go into private storage. They’re never public. Each download is served through a short-lived signed link that only you can request.',
  },
  {
    claim: 'You can export everything, anytime',
    how: 'One-click JSON export',
    detail:
      'Your vault is yours to take with you. Export your complete data as a single file whenever you want — no support ticket, no waiting.',
  },
  {
    claim: 'You can delete everything, anytime',
    how: 'Permanent, files included',
    detail:
      'Delete your vault yourself and it’s gone — every record and every uploaded file, permanently. If you close your account, your vault is removed with it.',
  },
];

export type CapabilityStatus = 'live' | 'building';

export interface EnterpriseCapability {
  n: string;
  title: string;
  status: CapabilityStatus;
  lede?: string;
  points: { bold: string; rest: string }[];
  kicker?: string;
}

export const ENTERPRISE_CAPABILITIES: EnterpriseCapability[] = [
  {
    n: '1',
    title: 'Private Data Fusion',
    status: 'building',
    lede: 'An isolated workspace where you bring your own data alongside Mindy’s public and proprietary federal intelligence.',
    points: [
      {
        bold: 'Your past-performance library',
        rest: '— so bid/no-bid and capability analysis is grounded in what you’ve actually done',
      },
      {
        bold: 'Your teaming roster and relationships',
        rest: '— partner matching from your network, not a generic list',
      },
      {
        bold: 'Your active pipeline',
        rest: '— pursuits and stages, so Mindy’s read reflects your real position',
      },
    ],
    kicker: 'Analysis no competitor can replicate, because it runs on assets only you have.',
  },
  {
    n: '2',
    title: 'Security & Trust',
    status: 'building',
    points: [
      { bold: 'A signed Data Processing Agreement', rest: 'and written data-handling terms' },
      {
        bold: 'Zero-retention, in writing',
        rest: '— billing already records counts, not the arguments you passed; Enterprise commits that contractually and bypasses our shared public-API response cache for your account',
      },
      { bold: 'SSO / SAML', rest: ', role-based access, and organization audit logs' },
      { bold: 'A security-review packet', rest: 'to fast-track your compliance team’s approval' },
    ],
    kicker:
      'Two-factor authentication is required on paid accounts. Audit logging, login-abuse monitoring, and database-level row isolation are live today for every account — ask and we’ll send the full security overview.',
  },
  {
    n: '3',
    title: 'Capacity & Support',
    status: 'live',
    points: [
      {
        bold: 'A dedicated credit allotment and priority rate limits',
        rest: '— your agents never queue behind free traffic',
      },
      { bold: 'A multi-seat organization', rest: 'under one account, with shared billing' },
      {
        bold: 'A named account contact',
        rest: ', plus optional white-glove market workups delivered as a managed service',
      },
    ],
  },
];

export const ENTERPRISE_HOW: { term: string; detail: string }[] = [
  {
    term: 'Term',
    detail: 'An annual agreement rather than metered credits — a predictable line item, not pay-as-you-go.',
  },
  {
    term: 'Boundary',
    detail: 'An isolated tenant: your workspace, your data, your controls, walled from every other account.',
  },
  {
    term: 'Onboarding',
    detail: 'The DPA and security packet are handled up front, so your team can green-light fast.',
  },
];

export const DESIGN_PARTNER_POINTS: [string, string][] = [
  ['Founder pricing', 'locked for the term'],
  [
    'Direct input on the roadmap',
    '— the private-data and security capabilities get built around real requirements, starting with yours',
  ],
  ['First access', 'to each capability as it ships'],
];
