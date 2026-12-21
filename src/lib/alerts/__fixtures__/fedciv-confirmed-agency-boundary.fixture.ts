/**
 * Durable regression fixture capturing the FedCiv / DoD target-agency boundary failure.
 *
 * Original customer failure (Dec 2026):
 *   A paid FedCiv customer had 106 explicitly chosen civilian agencies (zero DoD),
 *   NAICS/PSC/keywords including "Warehouse", "telecommunications", "cloud", "cyber",
 *   and legacy default `preferred_sources: ['sam_gov', 'dla_dibbs', 'navy_neco', 'grants_gov']`.
 *   Before PR #3506/#3528 + migration + recommendation route fixes:
 *     - Daily alerts delivered 5–7 DEPT OF DEFENSE notices out of 15.
 *     - /api/app/hot-opportunity ("Best fit for you") selected a DEPT OF DEFENSE /
 *       DEPT OF THE NAVY notice as the #1 hero pick purely on keyword ("Warehouse") + PSC + NAICS.
 *     - /api/mi-dashboard returned >50% DEPT OF DEFENSE rows in the passive profile view.
 *
 * Rule enforced by this fixture:
 *   Explicit customer agency selections (`agencies_source === 'user_confirmed'`) are hard
 *   constraints — never ranking suggestions — and must not be overridden by keyword relevance,
 *   default sources (`dla_dibbs`, `navy_neco`), or automated profile updates.
 */

export const FEDCIV_CONFIRMED_PROFILE = {
  user_email: 'fedciv-customer@example.com',
  agencies_source: 'user_confirmed' as const,
  naics_source: 'user_confirmed' as const,
  agencies: [
    'GSA',
    'NASA',
    'DHS',
    'DOE',
    'HHS',
    'General Services Administration',
    'Department of Health and Human Services (HHS)',
    'Department of Homeland Security (DHS)',
    'Department of Commerce (DOC)',
    'Department of the Interior (DOI)',
    'Department of Justice (DOJ)',
    'Department of the Treasury',
    'NOAA',
    'IHS',
    'NIH',
    'BIA',
    'IRS',
  ],
  naics_codes: ['493110', '541519', '517410', '541715', '541990', '621340'],
  psc_codes: ['S215', 'D310', 'R499', 'DA01'],
  keywords: ['Warehouse', 'telecommunications', 'cloud', 'cyber', 'software development'],
  business_type: 'Small Business',
  set_aside_preferences: ['Small Business', '8a', 'Native American/Tribal'],
  location_states: [] as string[],
  // Legacy default sources include DoD portals; must NEVER override confirmed agency boundary.
  preferred_sources: ['sam_gov', 'dla_dibbs', 'navy_neco', 'grants_gov'],
};

const daysFromNowIso = (days: number) =>
  new Date(Date.now() + days * 24 * 60 * 60 * 1000).toISOString();

const daysAgoIso = (days: number) =>
  new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();

export interface RegressionSamRow {
  id: string;
  notice_id: string;
  solicitation_number: string;
  title: string;
  description: string;
  department: string;
  sub_tier: string;
  office: string;
  naics_code: string;
  psc_code: string;
  notice_type: string;
  set_aside_code: string | null;
  set_aside_description: string | null;
  active: boolean;
  posted_date: string;
  response_deadline: string;
  archive_date: string;
  pop_state: string;
  pop_city: string;
  pop_zip: string;
  pop_country: string;
  ui_link: string;
  has_sow_doc: boolean;
  isDoD: boolean;
  inBoundary: boolean;
}

export function buildFedCivBoundarySamCorpus(): RegressionSamRow[] {
  return [
    // --- OFF-BOUNDARY: DoD notices engineered to outscore FedCiv on keywords + PSC + deadline ---
    {
      id: 'row-dod-navy-warehouse',
      notice_id: 'dod-navy-warehouse-001',
      solicitation_number: 'N00189-26-R-0001',
      title: 'Data Entry and Warehouse Operations Administration Support',
      description: 'Warehouse operations, logistics, and cloud data entry support for Naval Supply Systems Command.',
      department: 'DEPT OF DEFENSE',
      sub_tier: 'DEPT OF THE NAVY',
      office: 'NAVSUP FLC NORFOLK',
      naics_code: '493110',
      psc_code: 'S215',
      notice_type: 'Solicitation',
      set_aside_code: 'SBA',
      set_aside_description: 'Total Small Business Set-Aside',
      active: true,
      posted_date: daysAgoIso(1),
      response_deadline: daysFromNowIso(7),
      archive_date: daysFromNowIso(30),
      pop_state: 'VA',
      pop_city: 'Norfolk',
      pop_zip: '23511',
      pop_country: 'USA',
      ui_link: 'https://sam.gov/opp/dod-navy-warehouse-001/view',
      has_sow_doc: true,
      isDoD: true,
      inBoundary: false,
    },
    {
      id: 'row-dod-dcma-it',
      notice_id: 'dod-dcma-it-002',
      solicitation_number: 'HQ0034-26-R-0002',
      title: 'Defense Contract Management Agency (DCMA) Cloud IT Operations Bridge',
      description: 'Enterprise cloud IT operations, telecommunications, and cyber support for DCMA.',
      department: 'DEPT OF DEFENSE',
      sub_tier: 'DEFENSE CONTRACT MANAGEMENT AGENCY',
      office: 'DCMA AQ',
      naics_code: '541519',
      psc_code: 'D310',
      notice_type: 'Combined Synopsis/Solicitation',
      set_aside_code: '8A',
      set_aside_description: '8(a) Set-Aside',
      active: true,
      posted_date: daysAgoIso(1),
      response_deadline: daysFromNowIso(6),
      archive_date: daysFromNowIso(30),
      pop_state: 'VA',
      pop_city: 'Fort Gregg-Adams',
      pop_zip: '23801',
      pop_country: 'USA',
      ui_link: 'https://sam.gov/opp/dod-dcma-it-002/view',
      has_sow_doc: true,
      isDoD: true,
      inBoundary: false,
    },
    {
      id: 'row-dod-army-cyber',
      notice_id: 'dod-army-cyber-003',
      solicitation_number: 'W911QX-26-R-0003',
      title: 'Arctic Operations Telecommunications and Cyber Engineering Support',
      description: 'Telecommunications and cyber engineering support for Army test operations.',
      department: 'DEPT OF DEFENSE',
      sub_tier: 'DEPT OF THE ARMY',
      office: 'ACC-APG',
      naics_code: '541715',
      psc_code: 'R499',
      notice_type: 'Sources Sought',
      set_aside_code: 'SBA',
      set_aside_description: 'Total Small Business Set-Aside',
      active: true,
      posted_date: daysAgoIso(1),
      response_deadline: daysFromNowIso(8),
      archive_date: daysFromNowIso(30),
      pop_state: 'AK',
      pop_city: 'Fairbanks',
      pop_zip: '99703',
      pop_country: 'USA',
      ui_link: 'https://sam.gov/opp/dod-army-cyber-003/view',
      has_sow_doc: false,
      isDoD: true,
      inBoundary: false,
    },
    // --- OFF-BOUNDARY: Non-DoD agency omitted from this customer's selected FedCiv list ---
    {
      id: 'row-va-off-boundary',
      notice_id: 'va-off-boundary-004',
      solicitation_number: '36C10B-26-R-0004',
      title: 'VA Enterprise Cloud and Telecommunications Modernization',
      description: 'Enterprise cloud and telecommunications modernization for Veterans Affairs.',
      department: 'VETERANS AFFAIRS, DEPARTMENT OF',
      sub_tier: 'TECHNOLOGY ACQUISITION CENTER',
      office: 'TAC EATONTOWN',
      naics_code: '541519',
      psc_code: 'D310',
      notice_type: 'Solicitation',
      set_aside_code: 'SBA',
      set_aside_description: 'Total Small Business Set-Aside',
      active: true,
      posted_date: daysAgoIso(1),
      response_deadline: daysFromNowIso(9),
      archive_date: daysFromNowIso(30),
      pop_state: 'NJ',
      pop_city: 'Eatontown',
      pop_zip: '07724',
      pop_country: 'USA',
      ui_link: 'https://sam.gov/opp/va-off-boundary-004/view',
      has_sow_doc: true,
      isDoD: false,
      inBoundary: false,
    },
    // --- IN-BOUNDARY: Relevant FedCiv opportunities inside the customer's selected agencies ---
    {
      id: 'row-fedciv-noaa',
      notice_id: 'fedciv-noaa-telecom-101',
      solicitation_number: '1305M3-26-RFI-0101',
      title: 'RFI - Commercial Alternatives for GOES Rebroadcast Telecommunications Services',
      description: 'Satellite telecommunications and high-rate information transmission services for NOAA.',
      department: 'COMMERCE, DEPARTMENT OF',
      sub_tier: 'NATIONAL OCEANIC AND ATMOSPHERIC ADMINISTRATION',
      office: 'NOAA NESDIS',
      naics_code: '517410',
      psc_code: 'D310',
      notice_type: 'Sources Sought',
      set_aside_code: 'SBA',
      set_aside_description: 'Total Small Business Set-Aside',
      active: true,
      posted_date: daysAgoIso(1),
      response_deadline: daysFromNowIso(12),
      archive_date: daysFromNowIso(45),
      pop_state: 'MD',
      pop_city: 'Silver Spring',
      pop_zip: '20910',
      pop_country: 'USA',
      ui_link: 'https://sam.gov/opp/fedciv-noaa-telecom-101/view',
      has_sow_doc: true,
      isDoD: false,
      inBoundary: true,
    },
    {
      id: 'row-fedciv-hhs-ihs',
      notice_id: 'fedciv-hhs-ihs-102',
      solicitation_number: '75H701-26-Q-0102',
      title: 'Indian Health Service Cloud Software Development and Clinical IT Support',
      description: 'Cloud infrastructure and software development support for IHS clinics.',
      department: 'HEALTH AND HUMAN SERVICES, DEPARTMENT OF',
      sub_tier: 'INDIAN HEALTH SERVICE',
      office: 'IHS HQ',
      naics_code: '541519',
      psc_code: 'DA01',
      notice_type: 'Combined Synopsis/Solicitation',
      set_aside_code: '8A',
      set_aside_description: '8(a) Set-Aside',
      active: true,
      posted_date: daysAgoIso(1),
      response_deadline: daysFromNowIso(14),
      archive_date: daysFromNowIso(45),
      pop_state: 'MD',
      pop_city: 'Rockville',
      pop_zip: '20857',
      pop_country: 'USA',
      ui_link: 'https://sam.gov/opp/fedciv-hhs-ihs-102/view',
      has_sow_doc: true,
      isDoD: false,
      inBoundary: true,
    },
    {
      id: 'row-fedciv-dhs-cyber',
      notice_id: 'fedciv-dhs-cyber-103',
      solicitation_number: '70RSAT-26-R-0103',
      title: 'UAS Cyber Sentinel Embedded Cyber Defense Prototype',
      description: 'Embedded cyber defense and telemetry recording prototype for DHS.',
      department: 'HOMELAND SECURITY, DEPARTMENT OF',
      sub_tier: 'OFFICE OF PROCUREMENT OPERATIONS',
      office: 'DHS OPO',
      naics_code: '541715',
      psc_code: 'R499',
      notice_type: 'Solicitation',
      set_aside_code: 'SBA',
      set_aside_description: 'Total Small Business Set-Aside',
      active: true,
      posted_date: daysAgoIso(2),
      response_deadline: daysFromNowIso(18),
      archive_date: daysFromNowIso(45),
      pop_state: 'DC',
      pop_city: 'Washington',
      pop_zip: '20528',
      pop_country: 'USA',
      ui_link: 'https://sam.gov/opp/fedciv-dhs-cyber-103/view',
      has_sow_doc: true,
      isDoD: false,
      inBoundary: true,
    },
    {
      id: 'row-fedciv-gsa-oasis',
      notice_id: 'fedciv-gsa-oasis-104',
      solicitation_number: '47QRCA-26-R-0104',
      title: 'OASIS+ 8(a) Small Business Set-Aside Professional Services',
      description: 'Multi-agency professional services vehicle for Federal Acquisition Service.',
      department: 'GENERAL SERVICES ADMINISTRATION',
      sub_tier: 'FEDERAL ACQUISITION SERVICE',
      office: 'GSA FAS',
      naics_code: '541990',
      psc_code: 'R499',
      notice_type: 'Solicitation',
      set_aside_code: '8A',
      set_aside_description: '8(a) Set-Aside',
      active: true,
      posted_date: daysAgoIso(2),
      response_deadline: daysFromNowIso(25),
      archive_date: daysFromNowIso(60),
      pop_state: 'DC',
      pop_city: 'Washington',
      pop_zip: '20405',
      pop_country: 'USA',
      ui_link: 'https://sam.gov/opp/fedciv-gsa-oasis-104/view',
      has_sow_doc: true,
      isDoD: false,
      inBoundary: true,
    },
  ];
}
