/**
 * Demo inputs for the /app/market-research "Edit research scope" form. Public data only.
 *
 * DHA: a real public SAM sources-sought notice (JOMIS), so it carries the notice id.
 * ACC-Orlando (ACC pilot, 2026-11-30): an office-level scope, not a specific notice. It names the
 * contracting office by its public DoDAAC (W900KK, Army Contracting Command - Orlando) so section 9
 * reads that office's buyer history exactly. No notice id or solicitation number is given, because
 * none is claimed: the operator replaces the title and description with their own requirement.
 */
export type WorkspaceDemoPreset = {
  notice_id?: string;
  solicitation_number?: string;
  title: string;
  agency: string;
  sub_agency?: string;
  office: string;
  description: string;
  naics: string;
  psc: string;
  keyword: string;
};

export const DHA_PRESET: WorkspaceDemoPreset = {
  notice_id: '213a2fe3a447465e8f30699c9f056ec4',
  solicitation_number: 'DHA_JOMIS_JMP_20260813',
  title: 'JOMIS Joint Medical Planning, Modeling and Simulation Capabilities',
  agency: 'Defense Health Agency',
  sub_agency: 'Department of Defense',
  office: 'JOMIS Program Management Office',
  description:
    'The Defense Health Agency (DHA), Joint Operational Medicine Information Systems (JOMIS) Program Management Office is conducting market research on joint medical planning, modeling and simulation capabilities. Sources sought notice; responses due 2026-09-13.',
  naics: '541512',
  psc: 'DA01',
  keyword: 'modeling and simulation',
};

export const ACC_ORLANDO_PRESET: WorkspaceDemoPreset = {
  title: 'Engineering support services for Army Contracting Command - Orlando',
  agency: 'Department of the Army',
  office: 'W900KK ACC-ORLANDO',
  description:
    'Demo scope: engineering and technical support services bought by Army Contracting Command - Orlando (office W900KK). Replace this title and description with your requirement before you run the research.',
  naics: '541330',
  psc: 'R425',
  keyword: 'engineering support',
};

export const WORKSPACE_DEMO_PRESETS = [
  { id: 'dha', label: 'Load DHA JOMIS demo inputs', preset: DHA_PRESET },
  { id: 'acc-orlando', label: 'Load ACC-Orlando demo inputs', preset: ACC_ORLANDO_PRESET },
] as const;
