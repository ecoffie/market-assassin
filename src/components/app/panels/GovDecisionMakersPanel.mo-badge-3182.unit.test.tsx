// @vitest-environment jsdom
/**
 * Regression test for #3182 — GovDecisionMakersPanel must show the "M&O contractor procurement"
 * badge even when a SAM contact carries only "Primary Contact" / "Secondary Contact" (role=null),
 * and show a verification badge for unverified shared DOE site domains (buyerType="unknown").
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const EMAIL = 'doe-mo-ui@example.com';

const ROWS = [
  {
    id: 'mo-1',
    contact_fullname: 'Oak Ridge Buyer',
    contact_title: 'Primary Contact',
    contact_email: 'buyer@ornl.gov',
    contact_phone: '865-555-0100',
    department_ind_agency: 'ENERGY, DEPARTMENT OF',
    office: 'Oak Ridge National Laboratory',
    sub_tier: 'ENERGY, DEPARTMENT OF',
    role_category: 'contracting',
    roleCategory: 'M&O contractor procurement',
    role: null,
    pocLabel: 'Primary',
    subAgency: null,
    derivedOffice: null,
    dodaac: null,
    instrumentType: null,
    buyerType: 'mo_contractor',
    buyerTypeNote: 'Contractor-operated facility (Oak Ridge National Laboratory): M&O prime contractor purchasing office, not a federal contracting officer.',
  },
  {
    id: 'shared-1',
    contact_fullname: 'Savannah River Contact',
    contact_title: 'Secondary Contact',
    contact_email: 'contact@srs.gov',
    contact_phone: '803-555-0100',
    department_ind_agency: 'ENERGY, DEPARTMENT OF',
    office: null,
    sub_tier: 'ENERGY, DEPARTMENT OF',
    role_category: 'contracting',
    roleCategory: 'Contracting',
    role: null,
    pocLabel: 'Secondary',
    subAgency: null,
    derivedOffice: null,
    dodaac: null,
    instrumentType: null,
    buyerType: 'unknown',
    buyerTypeNote: 'Shared DOE site domain (Savannah River Site) used by both federal DOE field offices and site M&O contractors — verify affiliation before treating as a federal contracting officer.',
  },
];

async function routedFetch(input: RequestInfo | URL): Promise<Response> {
  const url = new URL(String(input), 'http://localhost');
  if (url.pathname === '/api/app/target-list') return Response.json({ targets: [] });
  if (url.pathname === '/api/app/federal-contacts') {
    const facet = url.searchParams.get('facets');
    if (facet === 'agencies') return Response.json({ success: true, agencyDetail: [{ name: 'ENERGY, DEPARTMENT OF', count: 50 }] });
    if (facet) return Response.json({ success: true, officeDetail: [], subAgencies: [], offices: [] });
    return Response.json({ success: true, total: ROWS.length, emailableTotal: 2, contacts: ROWS });
  }
  return Response.json({});
}

let root: Root;
let host: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(routedFetch));
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const flush = async () => {
  for (let i = 0; i < 6; i++) {
    await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  }
};

describe('#3182 GovDecisionMakersPanel M&O badge when role is null', () => {
  it('renders M&O contractor procurement and shared-site badges even when SAM role is null (pocLabel only)', async () => {
    const { default: GovDecisionMakersPanel } = await import('./GovDecisionMakersPanel');
    act(() => root.render(<GovDecisionMakersPanel email={EMAIL} tier={'pro' as never} />));
    await flush();

    expect(host.textContent).toContain('Oak Ridge Buyer');
    expect(host.textContent).toContain('M&O contractor procurement');
    expect(host.textContent).toContain('Primary POC');
    expect(host.textContent).toContain('Savannah River Contact');
    expect(host.textContent).toContain('DOE site (verify affiliation)');
    expect(host.textContent).toContain('Secondary POC');
  });
});
