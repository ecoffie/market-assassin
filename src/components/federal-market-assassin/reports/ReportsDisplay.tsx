/**
 * REPORTS DISPLAY COMPONENT
 * =========================
 *
 * CRITICAL: This component displays the 8 strategic reports.
 * DO NOT REMOVE OR MODIFY WITHOUT TESTING.
 *
 * REPORTS DISPLAYED:
 * 1. Executive Summary (summary tab)
 * 2. Market Analytics (spending, trends, geographic charts)
 * 3. Government Buyers (contacts at agencies)
 * 4. Subcontracting Opportunities (prime contractors)
 * 5. IDV Contracts (BPAs, IDIQs, GWACs)
 * 6. Similar Awards (past contracts in NAICS)
 * 7. Tribal Contracting (tribal partnerships)
 * 8. OSBP Contacts (small business offices)
 *
 * REQUIRED PROPS:
 * - reports: ComprehensiveReport - all report data
 * - onReset: () => void - callback to start over
 *
 * FEATURES:
 * - Tab navigation between reports
 * - Export to PDF/HTML/JSON
 * - Charts for spending analysis
 * - Pain points modal for agencies
 *
 * Last working version: 2026-01-07
 */

'use client';

import { ComprehensiveReport, CoreInputs } from '@/types/federal-market-assassin';
import { useState, useEffect, useCallback } from 'react';
import { usePagination } from '@/hooks/usePagination';
import LoadMoreButton from '@/components/ui/LoadMoreButton';
import {
  AgencySpendingChart,
  SpendingTrendChart,
  GeographicDistributionChart,
  BudgetComparisonChart,
} from '../charts';
import {
  fetchLiveOpportunities,
  fetchHistoricalContext,
  LiveOpportunity,
  LiveOpportunitiesStats,
  HistoricalContext,
  HistoricalContextResponse,
  getUrgencyBadge as getLiveUrgencyBadge,
  formatDeadline,
  formatCurrency as formatHistoricalCurrency,
} from '@/lib/utils/live-opportunities';

import { MarketAssassinTier, MARKET_ASSASSIN_TIER_FEATURES } from '@/lib/access-codes';
import PricingIntelTab from './PricingIntelTab';

interface ReportsDisplayProps {
  reports: ComprehensiveReport;
  onReset: () => void;
  tier?: MarketAssassinTier;
  onUpgrade?: () => void;
}

interface AgencyForModal {
  name: string;
  contractingOffice?: string;
  subAgency?: string;
  parentAgency?: string;
  spending?: number;
  contractCount?: number;
  location?: string;
  officeId?: string;
  command?: string | null;
}

interface CategorizedPainPoints {
  [category: string]: string[];
}

interface PainPointsApiResponse {
  success: boolean;
  agency: string;
  painPoints: string[];
  priorities?: string[];
  categorized: CategorizedPainPoints;
  ndaaPainPoints: string[];
  count: number;
  priorityCount?: number;
}

type ReportTab =
  | 'analytics'
  | 'buyers'
  | 'subcontracting'
  | 'idvContracts'
  | 'osbpContacts'
  | 'december'
  | 'tribal'
  | 'budget'
  | 'entryPoints'
  | 'pricingIntel';

// Helper function to format currency values intelligently
function formatCurrency(value: number): string {
  const abs = Math.abs(value);
  const sign = value < 0 ? '-' : '';
  const compact = (divisor: number, suffix: string) => `${sign}$${(abs / divisor).toFixed(1).replace(/\.0$/, '')}${suffix}`;
  if (abs >= 1000000000000) {
    return compact(1000000000000, 'T');
  } else if (abs >= 1000000000) {
    return compact(1000000000, 'B');
  } else if (abs >= 1000000) {
    return compact(1000000, 'M');
  } else if (abs >= 1000) {
    return compact(1000, 'K');
  } else {
    return `${sign}$${abs.toFixed(0)}`;
  }
}

// Helper to format Office ID for display
// For DOD expanded agencies, officeId might be "department-of-defense|Dept...|...-USACE"
// We want to show just the command abbreviation (e.g., "USACE") or the numeric ID
function formatOfficeId(rawOfficeId: string | undefined, command?: string | null): string {
  if (!rawOfficeId) return 'N/A';

  // If it's a simple numeric ID, return as-is
  if (/^\d+$/.test(rawOfficeId)) {
    return rawOfficeId;
  }

  // If it contains path separators, extract the command abbreviation
  if (rawOfficeId.includes('|') || rawOfficeId.includes('-')) {
    // Try to extract command abbreviation from the end (e.g., "...-USACE" -> "USACE")
    const parts = rawOfficeId.split(/[-|]/);
    const lastPart = parts[parts.length - 1];
    // Use the command abbreviation if it looks like one (all caps, short)
    if (lastPart && lastPart.length <= 10 && /^[A-Z0-9]+$/.test(lastPart)) {
      return lastPart;
    } else if (command) {
      // Fall back to using the command field directly
      return command;
    }
  }

  // Fall back to command if provided
  if (command) {
    return command;
  }

  return rawOfficeId;
}

export default function ReportsDisplay({ reports, onReset, tier = 'premium', onUpgrade }: ReportsDisplayProps) {
  const [activeTab, setActiveTab] = useState<ReportTab>('analytics');
  const [showAllForExport, setShowAllForExport] = useState(false);
  const [showUpgradeModal, setShowUpgradeModal] = useState(false);

  // Modal state
  const [modalAgency, setModalAgency] = useState<AgencyForModal | null>(null);
  const [painPointsData, setPainPointsData] = useState<PainPointsApiResponse | null>(null);
  const [loadingPainPoints, setLoadingPainPoints] = useState(false);
  const [matchedCommand, setMatchedCommand] = useState<string | null>(null);
  const [additionalCommands, setAdditionalCommands] = useState<Array<{command: string, painPoints: PainPointsApiResponse}>>([]);

  // Premium sections that are blocked for standard tier
  const premiumSections: ReportTab[] = ['idvContracts', 'december', 'subcontracting', 'tribal', 'entryPoints', 'pricingIntel'];
  const isSectionLocked = (tabId: ReportTab) => tier === 'standard' && premiumSections.includes(tabId);

  // Helper to extract DoD command abbreviations from agency names
  // Maps to exact database keys for pain points lookup
  const extractDoDCommands = (name: string): string[] => {
    const commands: string[] = [];
    const text = name.toUpperCase();

    // Navy commands (exact database keys)
    if (text.includes('NAVFAC') || text.includes('NAVAL FACILITIES')) commands.push('NAVFAC');
    if (text.includes('NAVSEA') || text.includes('NAVAL SEA SYSTEMS')) commands.push('NAVSEA');
    if (text.includes('NAVAIR') || text.includes('NAVAL AIR SYSTEMS')) commands.push('NAVAIR');
    if (text.includes('NAVWAR') || text.includes('SPAWAR') || text.includes('INFORMATION WARFARE')) commands.push('NAVWAR');
    if (text.includes('MARINE CORPS SYSTEMS')) commands.push('Marine Corps Systems Command');

    // Army commands (exact database keys)
    if (text.includes('USACE') || text.includes('CORPS OF ENGINEERS') || text.includes('ARMY CORPS')) commands.push('USACE');
    if (text.includes('ARMY CONTRACTING COMMAND') || (text.includes('ACC') && text.includes('ARMY'))) commands.push('Army Contracting Command');
    if (text.includes('ARMY MATERIEL COMMAND') || (text.includes('AMC') && text.includes('ARMY'))) commands.push('Army Materiel Command');

    // Air Force commands (exact database keys)
    if (text.includes('AIR FORCE MATERIEL') || text.includes('AFLCMC') || text.includes('LIFE CYCLE')) commands.push('Air Force Materiel Command');
    if (text.includes('AIR FORCE SUSTAINMENT') || text.includes('AFSC')) commands.push('Air Force Sustainment Center');
    if (text.includes('SPACE SYSTEMS COMMAND') || text.includes('SSC')) commands.push('Space Systems Command');

    // Defense agencies (exact database keys)
    if (text.includes('DISA') || text.includes('DEFENSE INFORMATION SYSTEMS')) commands.push('Defense Information Systems Agency');
    if (text.includes('DLA') || text.includes('DEFENSE LOGISTICS')) commands.push('Defense Logistics Agency');
    if (text.includes('DARPA') || text.includes('ADVANCED RESEARCH PROJECTS')) commands.push('DARPA');
    if (text.includes('MDA') || text.includes('MISSILE DEFENSE')) commands.push('Missile Defense Agency');
    if (text.includes('DCMA') || text.includes('DEFENSE CONTRACT MANAGEMENT')) commands.push('Defense Contract Management Agency');
    if (text.includes('DCAA') || text.includes('DEFENSE CONTRACT AUDIT')) commands.push('Defense Contract Audit Agency');
    if (text.includes('DHA') || text.includes('DEFENSE HEALTH')) commands.push('Defense Health Agency');

    return commands;
  };

  // Get all sub-commands for a parent agency
  const getSubCommandsForParent = (parentName: string): string[] => {
    const name = parentName.toUpperCase();
    if (name.includes('NAVY')) {
      return ['NAVSEA', 'NAVFAC', 'NAVAIR', 'NAVWAR', 'Marine Corps Systems Command'];
    }
    if (name.includes('ARMY')) {
      return ['USACE', 'Army Contracting Command', 'Army Materiel Command'];
    }
    if (name.includes('AIR FORCE')) {
      return ['Air Force Materiel Command', 'Air Force Sustainment Center', 'Space Systems Command'];
    }
    if (name.includes('DEFENSE') && !name.includes('DEPARTMENT')) {
      return ['Defense Logistics Agency', 'Defense Information Systems Agency', 'DARPA', 'Missile Defense Agency', 'Defense Health Agency'];
    }
    return [];
  };

  // Modal functions
  const openAgencyModal = useCallback(async (agency: AgencyForModal) => {
    setModalAgency(agency);
    setPainPointsData(null);
    setMatchedCommand(null);
    setAdditionalCommands([]);
    setLoadingPainPoints(true);

    try {
      // Build comprehensive search strategies
      const allTexts = [agency.name, agency.contractingOffice, agency.subAgency].filter(Boolean).join(' ');
      const extractedCommands = extractDoDCommands(allTexts);

      // First, try to find pain points for ALL extracted commands
      const commandResults: Array<{command: string, painPoints: PainPointsApiResponse}> = [];

      for (const command of extractedCommands) {
        try {
          const response = await fetch(`/api/pain-points?agency=${encodeURIComponent(command)}`);
          const data = await response.json();
          if (data.success && data.painPoints && data.painPoints.length > 0) {
            commandResults.push({ command, painPoints: data });
          }
        } catch (e) {
          console.error(`Error fetching pain points for ${command}:`, e);
        }
      }

      // If we found command-specific results, use those
      if (commandResults.length > 0) {
        setPainPointsData(commandResults[0].painPoints);
        setMatchedCommand(commandResults[0].command);
        setAdditionalCommands(commandResults.slice(1));
      } else {
        // No specific commands found - check if this is a parent agency
        // If so, fetch ALL sub-commands for that service branch
        const subCommands = getSubCommandsForParent(agency.name) ||
                          getSubCommandsForParent(agency.subAgency || '') ||
                          getSubCommandsForParent(agency.parentAgency || '');

        if (subCommands.length > 0) {
          // Fetch pain points for all sub-commands
          for (const command of subCommands) {
            try {
              const response = await fetch(`/api/pain-points?agency=${encodeURIComponent(command)}`);
              const data = await response.json();
              if (data.success && data.painPoints && data.painPoints.length > 0) {
                commandResults.push({ command, painPoints: data });
              }
            } catch (e) {
              console.error(`Error fetching pain points for ${command}:`, e);
            }
          }

          if (commandResults.length > 0) {
            setPainPointsData(commandResults[0].painPoints);
            setMatchedCommand(commandResults[0].command);
            setAdditionalCommands(commandResults.slice(1));
          }
        }

        // If still nothing, try the parent agency directly
        if (commandResults.length === 0) {
          const fallbackStrategies = [
            agency.subAgency,
            agency.parentAgency,
            agency.parentAgency?.replace('Department of the ', '').replace('Department of ', ''),
          ].filter(Boolean);

          for (const searchName of fallbackStrategies) {
            if (!searchName) continue;
            const response = await fetch(`/api/pain-points?agency=${encodeURIComponent(searchName)}`);
            const data = await response.json();
            if (data.success && data.painPoints && data.painPoints.length > 0) {
              setPainPointsData(data);
              setMatchedCommand(searchName);
              break;
            }
          }
        }
      }
    } catch (error) {
      console.error('Error loading pain points:', error);
    } finally {
      setLoadingPainPoints(false);
    }
  }, []);

  const closeAgencyModal = useCallback(() => {
    setModalAgency(null);
    setPainPointsData(null);
    setMatchedCommand(null);
    setAdditionalCommands([]);
  }, []);

  // Close modal on Escape key
  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && modalAgency) {
        closeAgencyModal();
      }
    };
    document.addEventListener('keydown', handleEscape);
    return () => document.removeEventListener('keydown', handleEscape);
  }, [modalAgency, closeAgencyModal]);

  const getSamSearchUrl = (agencyName: string) => {
    const encoded = encodeURIComponent(agencyName);
    return `https://sam.gov/search/?index=opp&page=1&pageSize=25&sort=-modifiedDate&sfm%5Bstatus%5D%5Bis_active%5D=true&sfm%5BsimpleSearch%5D%5BkeywordRadio%5D=ALL&q=${encoded}`;
  };

  const tabGroups = [
    {
      label: 'Market Intelligence',
      tabs: [
        { id: 'analytics' as ReportTab, label: 'Analytics', icon: '📈' },
        { id: 'budget' as ReportTab, label: 'Budget', icon: '💰' },
        { id: 'entryPoints' as ReportTab, label: 'Entry Points', icon: '🚪' },
        { id: 'pricingIntel' as ReportTab, label: 'Pricing Intel', icon: '💵' },
      ],
    },
    {
      label: 'Contacts & Partners',
      tabs: [
        { id: 'buyers' as ReportTab, label: 'Gov Buyers', icon: '👥' },
        { id: 'osbpContacts' as ReportTab, label: 'OSBP', icon: '📞' },
        { id: 'subcontracting' as ReportTab, label: 'Subcontracting', icon: '🔗' },
        { id: 'tribal' as ReportTab, label: 'Tribal', icon: '🏛️' },
      ],
    },
    {
      label: 'Contract Research',
      tabs: [
        { id: 'idvContracts' as ReportTab, label: 'IDV Contracts', icon: '📋' },
        { id: 'december' as ReportTab, label: 'Similar Awards', icon: '📊' },
      ],
    },
  ];

  // Flat list for mobile dropdown and iteration
  const tabs = tabGroups.flatMap(g => g.tabs);

  const handleExportPDF = () => {
    // Show all reports for printing
    setShowAllForExport(true);
    // Use setTimeout to allow React to render all reports before printing
    setTimeout(() => {
      window.print();
      // Reset back to tabbed view after print dialog closes
      setTimeout(() => {
        setShowAllForExport(false);
      }, 1000);
    }, 100);
  };

  // Export all data as CSV files (zipped)
  const [exportingCSV, setExportingCSV] = useState(false);

  const handleExportCSV = async () => {
    setExportingCSV(true);
    const date = new Date().toISOString().split('T')[0];

    // Helper to escape CSV values
    const escapeCSV = (val: any) => {
      if (val === null || val === undefined) return '';
      const str = String(val);
      if (str.includes(',') || str.includes('"') || str.includes('\n')) {
        return `"${str.replace(/"/g, '""')}"`;
      }
      return str;
    };

    // Helper to create CSV content
    const createCSV = (headers: string[], rows: any[][]) => {
      const headerRow = headers.map(escapeCSV).join(',');
      const dataRows = rows.map(row => row.map(escapeCSV).join(','));
      return [headerRow, ...dataRows].join('\n');
    };

    // 1. Government Buyers CSV
    const buyersHeaders = ['Rank', 'Agency', 'Parent Agency', 'Spending', 'Contract Count', 'OSBP Contact', 'OSBP Email', 'OSBP Phone'];
    const buyersRows = reports.governmentBuyers.agencies.map((agency: any, i: number) => [
      i + 1,
      agency.contractingOffice || agency.name,
      agency.parentAgency || agency.subAgency || '',
      agency.spending ? `$${(agency.spending / 1000000).toFixed(2)}M` : '',
      agency.contractCount || '',
      agency.osbp?.name || '',
      agency.osbp?.email || '',
      agency.osbp?.phone || ''
    ]);
    const buyersCSV = createCSV(buyersHeaders, buyersRows);

    // 2. OSBP Contacts CSV
    const osbpMap = new Map();
    reports.governmentBuyers.agencies.forEach((agency: any) => {
      if (agency.osbp?.email) {
        const key = agency.osbp.email;
        if (!osbpMap.has(key)) {
          osbpMap.set(key, { ...agency.osbp, agencies: [agency.contractingOffice || agency.name] });
        } else {
          osbpMap.get(key).agencies.push(agency.contractingOffice || agency.name);
        }
      }
    });
    const osbpHeaders = ['Name', 'Email', 'Phone', 'Website', 'Agencies Covered'];
    const osbpRows = Array.from(osbpMap.values()).map((contact: any) => [
      contact.name || '',
      contact.email || '',
      contact.phone || '',
      contact.website || '',
      contact.agencies.join('; ')
    ]);
    const osbpCSV = createCSV(osbpHeaders, osbpRows);

    // 3. Agency Pain Points & Priorities CSV - Fetch for all agencies
    const painPointsRows: any[][] = [];
    const uniqueAgencies = new Set<string>();

    // Collect unique agencies/commands to fetch pain points for
    for (const agency of reports.governmentBuyers.agencies) {
      const allTexts = [agency.contractingOffice, agency.subAgency, agency.parentAgency].filter(Boolean).join(' ');
      const commands = extractDoDCommands(allTexts);
      commands.forEach(cmd => uniqueAgencies.add(cmd));

      // Also add parent agency for civilian agencies
      if (agency.parentAgency) {
        uniqueAgencies.add(agency.parentAgency);
        uniqueAgencies.add(agency.parentAgency.replace('Department of the ', '').replace('Department of ', ''));
      }
      if (agency.subAgency) {
        uniqueAgencies.add(agency.subAgency);
      }
    }

    // Fetch pain points for each unique agency/command
    const fetchedAgencies = new Set<string>();
    for (const agencyName of uniqueAgencies) {
      if (fetchedAgencies.has(agencyName)) continue;

      try {
        const response = await fetch(`/api/pain-points?agency=${encodeURIComponent(agencyName)}`);
        const data = await response.json();

        if (data.success && data.painPoints && data.painPoints.length > 0) {
          fetchedAgencies.add(agencyName);

          // Add categorized pain points
          if (data.categorized && Object.keys(data.categorized).length > 0) {
            for (const [category, points] of Object.entries(data.categorized)) {
              for (const point of (points as string[])) {
                painPointsRows.push([
                  data.agency || agencyName,
                  category,
                  point,
                  'Pain Point'
                ]);
              }
            }
          } else {
            // Add uncategorized pain points
            for (const point of data.painPoints) {
              painPointsRows.push([
                data.agency || agencyName,
                'General',
                point,
                'Pain Point'
              ]);
            }
          }

          // Add NDAA pain points if available
          if (data.ndaaPainPoints && data.ndaaPainPoints.length > 0) {
            for (const point of data.ndaaPainPoints) {
              painPointsRows.push([
                data.agency || agencyName,
                'NDAA/Legislative',
                point,
                'Legislative Mandate'
              ]);
            }
          }

          // Add spending priorities
          if (data.priorities && data.priorities.length > 0) {
            for (const priority of data.priorities) {
              const isFunded = /\$[\d.]+[BMK]/i.test(priority);
              painPointsRows.push([
                data.agency || agencyName,
                'Spending Priority',
                priority,
                isFunded ? 'Funded Priority' : 'Planned Priority'
              ]);
            }
          }
        }
      } catch (e) {
        console.error(`Error fetching pain points for ${agencyName}:`, e);
      }
    }

    const painPointsHeaders = ['Agency/Command', 'Category', 'Pain Point / Priority', 'Type'];
    const painPointsCSV = createCSV(painPointsHeaders, painPointsRows);

    // Premium-only CSVs
    let subcontractingCSV = '';
    let idvCSV = '';
    let similarAwardsCSV = '';
    let tribalCSV = '';

    if (tier === 'premium') {
      // 4. Subcontracting Opportunities CSV
      const subHeaders = ['Company Name', 'Contract Value', 'Contract Count', 'SBLO Contact', 'Phone', 'Email', 'Has Subcontract Plan', 'Supplier Portal', 'Agencies', 'NAICS Codes'];
      const allPrimes = [...(reports.tier2Subcontracting?.suggestedPrimes || []), ...(reports.primeContractor?.suggestedPrimes || [])];
      const subRows = allPrimes.map((prime: any) => [
        prime.name || '',
        prime.totalContractValue ? `$${(prime.totalContractValue / 1000000).toFixed(2)}M` : '',
        prime.contractCount || '',
        prime.sbloName || '',
        prime.phone || '',
        prime.email || '',
        prime.hasSubcontractPlan ? 'Yes' : 'No',
        prime.supplierPortal || '',
        (prime.relevantAgencies || []).join('; '),
        (prime.naicsCategories || []).join('; ')
      ]);
      subcontractingCSV = createCSV(subHeaders, subRows);

      // 5. IDV Contracts CSV
      const idvHeaders = ['Award ID', 'Prime Contractor', 'Contractor State', 'UEI', 'Contract Value', 'Agency', 'Sub-Agency', 'NAICS Code', 'NAICS Description', 'PSC Code', 'PSC Description', 'Description', 'Start Date', 'End Date', 'Place of Performance', 'USASpending URL'];
      const idvRows = (reports.idvContracts?.contracts || []).map((contract: any) => [
        contract.awardId || '',
        contract.recipientName || '',
        contract.recipientState || '',
        contract.recipientUei || '',
        contract.awardAmount ? `$${(contract.awardAmount / 1000000).toFixed(2)}M` : '',
        contract.agency || '',
        contract.subAgency || '',
        contract.naicsCode || '',
        contract.naicsDescription || '',
        contract.pscCode || '',
        contract.pscDescription || '',
        contract.description || '',
        contract.startDate || '',
        contract.endDate || '',
        contract.popState || '',
        contract.usaSpendingUrl || ''
      ]);
      idvCSV = createCSV(idvHeaders, idvRows);

      // 6. Similar Awards CSV
      const awardsHeaders = ['Agency', 'Program/Description', 'Award Value', 'Relevance Level'];
      const awardsRows = (reports.decemberSpend?.opportunities || []).map((opp: any) => [
        opp.agency || '',
        opp.program || '',
        opp.estimatedQ4Spend ? `$${(opp.estimatedQ4Spend / 1000000).toFixed(2)}M` : '',
        opp.urgencyLevel || ''
      ]);
      similarAwardsCSV = createCSV(awardsHeaders, awardsRows);

      // 7. Tribal Contracting CSV
      const tribalHeaders = ['Business Name', 'Region', 'Capabilities', 'Certifications', 'NAICS Codes', 'Contact Name', 'Contact Email', 'Contact Phone'];
      const tribalRows = (reports.tribalContracting?.suggestedTribes || []).map((tribe: any) => [
        tribe.name || '',
        tribe.region || '',
        (tribe.capabilities || []).join('; '),
        (tribe.certifications || []).join('; '),
        (tribe.naicsCategories || []).join('; '),
        tribe.contactInfo?.name || '',
        tribe.contactInfo?.email || '',
        tribe.contactInfo?.phone || ''
      ]);
      tribalCSV = createCSV(tribalHeaders, tribalRows);

    }

    // Create and download each CSV
    const downloadCSV = (content: string, filename: string) => {
      const blob = new Blob([content], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = filename;
      link.click();
      URL.revokeObjectURL(url);
    };

    // Download all CSVs with slight delays to prevent browser blocking
    downloadCSV(buyersCSV, `government-buyers-${date}.csv`);
    setTimeout(() => downloadCSV(osbpCSV, `osbp-contacts-${date}.csv`), 100);

    // Pain points CSV for all tiers (if we found any)
    if (painPointsRows.length > 0) {
      setTimeout(() => downloadCSV(painPointsCSV, `agency-pain-points-priorities-${date}.csv`), 200);
    }

    if (tier === 'premium') {
      setTimeout(() => downloadCSV(subcontractingCSV, `subcontracting-opportunities-${date}.csv`), 300);
      setTimeout(() => downloadCSV(idvCSV, `idv-contracts-${date}.csv`), 400);
      setTimeout(() => downloadCSV(similarAwardsCSV, `similar-awards-${date}.csv`), 500);
      setTimeout(() => downloadCSV(tribalCSV, `tribal-contracting-${date}.csv`), 600);

      // 8. Pricing Intel CSV
      if (reports.pricingIntel?.laborCategories?.length) {
        const pricingHeaders = ['Labor Category', 'Records', 'Min Rate', '25th Pctl', 'Median', '75th Pctl', 'Max Rate', 'Avg Rate', 'Next Year Median'];
        const pricingRows = reports.pricingIntel.laborCategories.map((cat: any) => [
          cat.category,
          cat.recordCount,
          `$${cat.min.toFixed(2)}`,
          `$${cat.percentile25.toFixed(2)}`,
          `$${cat.median.toFixed(2)}`,
          `$${cat.percentile75.toFixed(2)}`,
          `$${cat.max.toFixed(2)}`,
          `$${cat.avg.toFixed(2)}`,
          cat.nextYearMedian ? `$${cat.nextYearMedian.toFixed(2)}` : ''
        ]);
        const pricingIntelCSV = createCSV(pricingHeaders, pricingRows);
        setTimeout(() => downloadCSV(pricingIntelCSV, `pricing-intel-${reports.metadata.inputs.naicsCode || 'rates'}.csv`), 700);
      }
    }

    setExportingCSV(false);
  };

  // Export all reports as a single HTML file that can be saved/printed
  const handleExportHTML = () => {
    const date = new Date().toLocaleDateString();
    const dateISO = new Date().toISOString().split('T')[0];
    const inputs = reports.metadata.inputs;
    const userEmail = reports.metadata.userEmail || 'Authorized User';
    const companyName = inputs.companyName || 'Your Company';

    // Build HTML content for all reports with cover page and watermarks
    const htmlContent = `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Federal Market Assassin - Strategic Report - ${date} | GovCon Giants</title>
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700;800&display=swap');

    * { box-sizing: border-box; }
    body {
      font-family: 'Inter', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      line-height: 1.6;
      color: #1e293b;
      max-width: 1100px;
      margin: 0 auto;
      padding: 20px;
      position: relative;
    }

    /* Watermark */
    body::before {
      content: 'CONFIDENTIAL - ${userEmail}';
      position: fixed;
      top: 50%;
      left: 50%;
      transform: translate(-50%, -50%) rotate(-45deg);
      font-size: 60px;
      font-weight: 700;
      color: rgba(30, 64, 175, 0.04);
      white-space: nowrap;
      pointer-events: none;
      z-index: 0;
    }

    /* Cover Page */
    .cover-page {
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      justify-content: center;
      align-items: center;
      text-align: center;
      background: linear-gradient(135deg, #1e3a8a 0%, #1e40af 50%, #3b82f6 100%);
      color: white;
      margin: -20px -20px 40px -20px;
      padding: 60px 40px;
      page-break-after: always;
    }
    .cover-logo {
      font-size: 48px;
      font-weight: 800;
      margin-bottom: 20px;
    }
    .cover-logo .govcon { color: #60a5fa; }
    .cover-logo .giants { color: #fbbf24; }
    .cover-title {
      font-size: 42px;
      font-weight: 800;
      margin: 30px 0 15px;
      letter-spacing: -1px;
    }
    .cover-subtitle {
      font-size: 22px;
      opacity: 0.9;
      margin-bottom: 50px;
    }
    .cover-meta {
      background: rgba(255,255,255,0.1);
      backdrop-filter: blur(10px);
      border-radius: 16px;
      padding: 30px 50px;
      margin-top: 40px;
    }
    .cover-meta-item {
      margin: 12px 0;
      font-size: 16px;
    }
    .cover-meta-label {
      opacity: 0.7;
      font-weight: 500;
    }
    .cover-meta-value {
      font-weight: 600;
      margin-left: 8px;
    }
    .cover-badge {
      display: inline-block;
      background: #fbbf24;
      color: #1e3a8a;
      padding: 8px 24px;
      border-radius: 50px;
      font-weight: 700;
      font-size: 14px;
      text-transform: uppercase;
      letter-spacing: 1px;
      margin-top: 30px;
    }
    .tier-badge {
      display: inline-block;
      padding: 6px 20px;
      border-radius: 50px;
      font-weight: 700;
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 1.5px;
      margin-top: 15px;
    }
    .tier-badge.premium {
      background: linear-gradient(135deg, #fbbf24 0%, #f59e0b 100%);
      color: #1e3a8a;
      box-shadow: 0 2px 10px rgba(251, 191, 36, 0.3);
    }
    .tier-badge.standard {
      background: rgba(255, 255, 255, 0.15);
      color: #fff;
      border: 1px solid rgba(255, 255, 255, 0.3);
    }
    .cover-footer {
      margin-top: 60px;
      opacity: 0.7;
      font-size: 12px;
    }

    /* Page Header/Footer */
    .page-header {
      display: flex;
      justify-content: space-between;
      align-items: center;
      padding: 10px 0;
      border-bottom: 2px solid #e2e8f0;
      margin-bottom: 30px;
    }
    .page-header-brand {
      font-size: 18px;
      font-weight: 700;
    }
    .page-header-brand .govcon { color: #1d4ed8; }
    .page-header-brand .giants { color: #f59e0b; }
    .page-header-meta {
      font-size: 11px;
      color: #64748b;
      text-align: right;
    }

    /* Typography */
    h1 {
      color: #1e40af;
      font-size: 32px;
      font-weight: 800;
      border-bottom: 3px solid #3b82f6;
      padding-bottom: 12px;
      margin-bottom: 25px;
    }
    h2 {
      color: #1e3a8a;
      font-size: 26px;
      font-weight: 700;
      margin-top: 50px;
      border-bottom: 2px solid #93c5fd;
      padding-bottom: 10px;
      page-break-before: always;
    }
    h2:first-of-type { page-break-before: avoid; }
    h3 {
      color: #1e40af;
      font-size: 20px;
      font-weight: 600;
      margin-top: 25px;
      margin-bottom: 15px;
    }

    /* Section intro box */
    .section-intro {
      background: linear-gradient(135deg, #eff6ff 0%, #dbeafe 100%);
      padding: 16px 20px;
      border-radius: 10px;
      margin-bottom: 25px;
      border-left: 5px solid #3b82f6;
      font-size: 15px;
    }

    /* Stats Grid */
    .stats-grid {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 16px;
      margin: 25px 0;
    }
    .stat-card {
      background: linear-gradient(135deg, #f8fafc 0%, #f1f5f9 100%);
      border: 1px solid #e2e8f0;
      padding: 20px;
      border-radius: 12px;
      text-align: center;
    }
    .stat-value {
      font-size: 28px;
      font-weight: 800;
      color: #1e40af;
      line-height: 1.2;
    }
    .stat-label {
      font-size: 12px;
      color: #64748b;
      margin-top: 6px;
      font-weight: 500;
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }

    /* Tables */
    table {
      width: 100%;
      border-collapse: collapse;
      margin: 20px 0;
      font-size: 13px;
      border: 1px solid #e2e8f0;
      border-radius: 8px;
      overflow: hidden;
    }
    th {
      background: linear-gradient(135deg, #1e40af 0%, #1e3a8a 100%);
      color: white;
      padding: 12px 10px;
      text-align: left;
      font-weight: 600;
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }
    td {
      padding: 10px;
      border-bottom: 1px solid #e2e8f0;
    }
    tr:nth-child(even) { background: #f8fafc; }
    tr:hover { background: #eff6ff; }
    .amount { font-weight: 700; color: #059669; }

    /* Cards */
    .card {
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 12px;
      padding: 20px;
      margin: 15px 0;
      box-shadow: 0 1px 3px rgba(0,0,0,0.05);
    }
    .card-title {
      font-weight: 700;
      font-size: 18px;
      color: #1e3a8a;
      margin-bottom: 12px;
    }

    /* Badges */
    .badge {
      display: inline-block;
      padding: 4px 12px;
      border-radius: 50px;
      font-size: 11px;
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }
    .badge-blue { background: #dbeafe; color: #1e40af; }
    .badge-green { background: #dcfce7; color: #166534; }
    .badge-purple { background: #f3e8ff; color: #7c3aed; }
    .badge-amber { background: #fef3c7; color: #92400e; }

    /* Footer */
    .report-footer {
      margin-top: 60px;
      padding-top: 30px;
      border-top: 2px solid #e2e8f0;
      text-align: center;
    }
    .report-footer-brand {
      font-size: 24px;
      font-weight: 700;
      margin-bottom: 15px;
    }
    .report-footer-brand .govcon { color: #1d4ed8; }
    .report-footer-brand .giants { color: #f59e0b; }
    .report-footer-text {
      color: #64748b;
      font-size: 12px;
      line-height: 1.8;
    }
    .report-footer-confidential {
      background: #fef3c7;
      color: #92400e;
      padding: 12px 20px;
      border-radius: 8px;
      font-size: 11px;
      font-weight: 600;
      margin-top: 20px;
      display: inline-block;
    }

    /* Print styles */
    @media print {
      body::before { display: none; }
      .cover-page {
        background: #1e3a8a !important;
        -webkit-print-color-adjust: exact;
        print-color-adjust: exact;
      }
      h2 { page-break-before: always; }
      h2:first-of-type { page-break-before: avoid; }
      .no-print { display: none; }
      table { page-break-inside: avoid; }
      .card { page-break-inside: avoid; }
      @page { margin: 0.75in; }
    }
  </style>
</head>
<body>
  <!-- Cover Page -->
  <div class="cover-page">
    <div class="cover-logo">
      <span class="govcon">GovCon</span><span class="giants">Giants</span>
    </div>
    <div class="cover-badge">Strategic Intelligence Report</div>
    <h1 class="cover-title">Federal Market Assassin</h1>
    <p class="cover-subtitle">Comprehensive Market Analysis & Opportunity Report</p>
    <div class="tier-badge ${tier}">${tier === 'premium' ? '⭐ Premium Report' : 'Standard Report'}</div>

    <div class="cover-meta">
      <div class="cover-meta-item">
        <span class="cover-meta-label">Prepared For:</span>
        <span class="cover-meta-value">${companyName}</span>
      </div>
      <div class="cover-meta-item">
        <span class="cover-meta-label">Licensed To:</span>
        <span class="cover-meta-value">${userEmail}</span>
      </div>
      <div class="cover-meta-item">
        <span class="cover-meta-label">Generated:</span>
        <span class="cover-meta-value">${date}</span>
      </div>
      <div class="cover-meta-item">
        <span class="cover-meta-label">Agencies Analyzed:</span>
        <span class="cover-meta-value">${reports.metadata.selectedAgencies.length}</span>
      </div>
    </div>

    <div class="cover-footer">
      This report is confidential and intended solely for the authorized recipient.<br>
      © ${new Date().getFullYear()} GovCon Giants. All rights reserved.
    </div>
  </div>

  <!-- Page Header -->
  <div class="page-header">
    <div class="page-header-brand">
      <span class="govcon">GovCon</span><span class="giants">Giants</span>
    </div>
    <div class="page-header-meta">
      Report ID: FMA-${dateISO}<br>
      Licensed to: ${userEmail}
    </div>
  </div>

  <h1>📊 Executive Summary</h1>

  <div class="meta">
    <p><strong>Generated:</strong> ${date}</p>
    <p><strong>Search Criteria:</strong></p>
    <div>
      ${inputs.businessType ? `<span class="meta-item">📋 ${inputs.businessType}</span>` : ''}
      ${inputs.naicsCode ? `<span class="meta-item">🔢 NAICS: ${inputs.naicsCode}</span>` : ''}
      ${inputs.pscCode ? `<span class="meta-item">🏷️ PSC: ${inputs.pscCode}</span>` : ''}
      ${inputs.zipCode ? `<span class="meta-item">📍 ZIP: ${inputs.zipCode}</span>` : ''}
      ${inputs.veteranStatus && inputs.veteranStatus !== 'Not Applicable' ? `<span class="meta-item">🎖️ ${inputs.veteranStatus}</span>` : ''}
      ${inputs.companyName ? `<span class="meta-item">🏢 ${inputs.companyName}</span>` : ''}
    </div>
    <p><strong>Agencies Analyzed:</strong> ${reports.metadata.selectedAgencies.length}</p>
  </div>

  <!-- Government Buyers Report -->
  <h2>👥 Government Buyers Report</h2>
  <div class="section-intro">Top government agencies matching your criteria, ranked by spending in your NAICS code.</div>
  <table>
    <thead>
      <tr><th>Rank</th><th>Agency / Office</th><th>Parent Agency</th><th>Spending</th><th>Contracts</th></tr>
    </thead>
    <tbody>
      ${reports.governmentBuyers.agencies.slice(0, 50).map((agency: any, i: number) => `
        <tr>
          <td>${i + 1}</td>
          <td><strong>${agency.contractingOffice || agency.name}</strong></td>
          <td>${agency.parentAgency || agency.subAgency || '-'}</td>
          <td class="amount">$${(agency.spending / 1000000).toFixed(2)}M</td>
          <td>${agency.contractCount || '-'}</td>
        </tr>
      `).join('')}
    </tbody>
  </table>

  <!-- OSBP Contacts Report -->
  <h2>📞 OSBP Contacts</h2>
  <div class="section-intro">Small Business Office contacts for the agencies in your report.</div>
  ${(() => {
    const osbpMap = new Map();
    reports.governmentBuyers.agencies.forEach((agency: any) => {
      if (agency.osbp?.email) {
        const key = agency.osbp.email;
        if (!osbpMap.has(key)) {
          osbpMap.set(key, {
            ...agency.osbp,
            agencies: [agency.contractingOffice || agency.name],
            subAgency: agency.subAgency || agency.parentAgency
          });
        } else {
          osbpMap.get(key).agencies.push(agency.contractingOffice || agency.name);
        }
      }
    });
    const contacts = Array.from(osbpMap.values());
    if (contacts.length === 0) {
      return '<p style="color: #64748b; text-align: center; padding: 20px;">No OSBP contact information available for the selected agencies.</p>';
    }
    return contacts.map((contact: any) => `
      <div class="card">
        <div class="card-title">${contact.subAgency || 'Small Business Office'}</div>
        <p><strong>Director:</strong> ${contact.director || 'Contact office for details'}</p>
        <p><strong>Email:</strong> <a href="mailto:${contact.email}">${contact.email}</a></p>
        <p><strong>Phone:</strong> ${contact.phone || 'N/A'}</p>
        <p><strong>Website:</strong> ${contact.website ? `<a href="${contact.website}" target="_blank">${contact.website}</a>` : 'N/A'}</p>
        <p><strong>Covers ${contact.agencies.length} office${contact.agencies.length !== 1 ? 's' : ''}:</strong> ${contact.agencies.slice(0, 5).join(', ')}${contact.agencies.length > 5 ? ` +${contact.agencies.length - 5} more` : ''}</p>
      </div>
    `).join('');
  })()}

  <!-- Agency Pain Points & Spending Priorities Report -->
  <h2>🎯 Agency Pain Points & Spending Priorities</h2>
  <div class="section-intro">Intelligence on agency challenges and where money is actively flowing — use these in capability statements, proposals, and SBLO conversations.</div>

  ${reports.agencyPainPoints?.highOpportunityMatches?.length > 0 ? `
  <h3 style="color: #dc2626;">⚡ High-Opportunity Matches</h3>
  <p style="font-size: 14px; color: #64748b; margin-bottom: 12px;">Agencies with BOTH a documented problem AND funded spending in the same area — strongest pursuit targets.</p>
  ${reports.agencyPainPoints.highOpportunityMatches.slice(0, 10).map((match: any) => `
    <div class="card" style="border-left: 4px solid ${match.naicsRelevant ? '#dc2626' : '#f59e0b'}; margin-bottom: 12px;">
      <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 8px;">
        <div class="card-title" style="font-size: 16px;">${match.agency}</div>
        <div>
          <span class="badge" style="background: ${match.fundingStatus === 'funded' ? '#dcfce7' : '#fef3c7'}; color: ${match.fundingStatus === 'funded' ? '#166534' : '#92400e'};">${match.fundingStatus === 'funded' ? '💰 FUNDED' : '📋 PLANNED'}</span>
          ${match.naicsRelevant ? '<span class="badge" style="background: #fee2e2; color: #991b1b; margin-left: 4px;">🎯 NAICS MATCH</span>' : ''}
        </div>
      </div>
      <p style="font-size: 13px; margin-bottom: 4px;"><strong>Area:</strong> ${match.area}</p>
      <p style="font-size: 13px; color: #7c3aed; margin-bottom: 4px;"><strong>Pain Point:</strong> ${match.painPoint}</p>
      <p style="font-size: 13px; color: #059669;"><strong>Spending Priority:</strong> ${match.matchingPriority}</p>
    </div>
  `).join('')}
  ` : ''}

  ${reports.agencyPainPoints?.painPoints?.length > 0 ? `
  <h3>Agency Pain Points</h3>
  <p style="font-size: 14px; color: #64748b; margin-bottom: 12px;">Problems agencies struggle with — from GAO findings, IG reports, and oversight data.</p>
  <table>
    <thead><tr><th>Agency</th><th>Pain Point</th><th>Priority</th></tr></thead>
    <tbody>
      ${reports.agencyPainPoints.painPoints.slice(0, 15).map((pp: any) => `
        <tr>
          <td style="font-weight: 600;">${pp.agency}</td>
          <td>${pp.painPoint}</td>
          <td><span class="badge" style="background: ${pp.priority === 'high' ? '#fee2e2' : '#e0e7ff'}; color: ${pp.priority === 'high' ? '#991b1b' : '#3730a3'};">${pp.priority}</span></td>
        </tr>
      `).join('')}
    </tbody>
  </table>
  ` : ''}

  ${reports.agencyPainPoints?.spendingPriorities?.length > 0 ? `
  <h3>Spending Priorities</h3>
  <p style="font-size: 14px; color: #64748b; margin-bottom: 12px;">Where agencies are actively spending money — funded programs, budget line items, and contract priorities.</p>
  <table>
    <thead><tr><th>Agency</th><th>Spending Priority</th><th>Status</th><th>NAICS Relevance</th></tr></thead>
    <tbody>
      ${reports.agencyPainPoints.spendingPriorities.slice(0, 15).map((sp: any) => `
        <tr>
          <td style="font-weight: 600;">${sp.agency}</td>
          <td>${sp.priority}</td>
          <td><span class="badge" style="background: ${sp.fundingStatus === 'funded' ? '#dcfce7' : '#fef3c7'}; color: ${sp.fundingStatus === 'funded' ? '#166534' : '#92400e'};">${sp.fundingStatus === 'funded' ? '💰 Funded' : '📋 Planned'}</span></td>
          <td><span class="badge" style="background: ${sp.naicsRelevance === 'high' ? '#fee2e2' : sp.naicsRelevance === 'medium' ? '#fef3c7' : '#f1f5f9'}; color: ${sp.naicsRelevance === 'high' ? '#991b1b' : sp.naicsRelevance === 'medium' ? '#92400e' : '#64748b'};">${sp.naicsRelevance || 'not assessed (no NAICS)'}</span></td>
        </tr>
      `).join('')}
    </tbody>
  </table>
  ` : ''}

  ${reports.agencyPainPoints?.summary ? `
  <div class="stats-grid">
    <div class="stat-card">
      <div class="stat-value">${reports.agencyPainPoints.summary.totalPainPoints}</div>
      <div class="stat-label">Pain Points</div>
    </div>
    <div class="stat-card">
      <div class="stat-value">${reports.agencyPainPoints.summary.totalSpendingPriorities}</div>
      <div class="stat-label">Spending Priorities</div>
    </div>
    <div class="stat-card">
      <div class="stat-value">${reports.agencyPainPoints.summary.fundedPriorities}</div>
      <div class="stat-label">Funded Priorities</div>
    </div>
    <div class="stat-card">
      <div class="stat-value">${reports.agencyPainPoints.summary.highOpportunityMatches}</div>
      <div class="stat-label">High-Opportunity Matches</div>
    </div>
  </div>
  ` : ''}

  ${reports.agencyPainPoints?.recommendations?.length > 0 ? `
  <h3>Recommendations</h3>
  <ul>
    ${reports.agencyPainPoints.recommendations.map((rec: string) => `<li>${rec}</li>`).join('')}
  </ul>
  ` : ''}

  ${tier === 'premium' ? `
  <!-- Subcontracting Report -->
  <h2>🤝 Subcontracting Opportunities</h2>
  <div class="section-intro">Prime contractors and Tier 2 subcontracting opportunities.</div>

  <h3>Subcontracting Summary</h3>
  <div class="stats-grid">
    <div class="stat-card">
      <div class="stat-value">${reports.tier2Subcontracting.summary.totalPrimes}</div>
      <div class="stat-label">Tier 2 Opportunities</div>
    </div>
    <div class="stat-card">
      <div class="stat-value">${reports.primeContractor.summary.totalPrimes}</div>
      <div class="stat-label">Prime Opportunities</div>
    </div>
    <div class="stat-card">
      <div class="stat-value">${reports.primeContractor.summary.totalOtherAgencies}</div>
      <div class="stat-label">Other Agencies</div>
    </div>
  </div>

  <h3>Tier 2 Subcontracting Opportunities</h3>
  ${(reports.tier2Subcontracting.suggestedPrimes || []).map((prime: any) => `
    <div class="card" style="margin-bottom: 20px;">
      <div style="display: flex; justify-content: space-between; align-items: start; margin-bottom: 12px;">
        <div>
          <div class="card-title" style="font-size: 18px;">${prime.name || 'Unknown'}</div>
          <div style="margin-top: 8px;">
            ${prime.phone ? '<span class="badge" style="background: #fef3c7; color: #92400e; margin-right: 5px;">📱 PHONE</span>' : ''}
            ${prime.email ? '<span class="badge" style="background: #dcfce7; color: #166534; margin-right: 5px;">✉️ EMAIL</span>' : ''}
            ${prime.hasSubcontractPlan ? '<span class="badge" style="background: #fef3c7; color: #b45309; margin-right: 5px;">📋 SUBCONTRACT PLAN</span>' : ''}
            ${prime.supplierPortal ? '<span class="badge" style="background: #dbeafe; color: #1e40af;">🌐 PORTAL</span>' : ''}
          </div>
        </div>
        ${prime.totalContractValue ? `<span style="background: #1e293b; color: white; padding: 8px 16px; border-radius: 8px; font-weight: bold;">$${(prime.totalContractValue / 1000000).toFixed(2)}M</span>` : ''}
      </div>
      <div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; margin-bottom: 12px;">
        <div>
          <p style="font-size: 11px; color: #64748b; text-transform: uppercase; margin-bottom: 4px;">CONTRACTS</p>
          <p style="font-weight: 500;">${prime.contractCount ? `${prime.contractCount} contracts` : 'N/A'}</p>
        </div>
        <div>
          <p style="font-size: 11px; color: #64748b; text-transform: uppercase; margin-bottom: 4px;">SBLO CONTACT</p>
          <p style="font-weight: 500;">${prime.sbloName || 'Contact SBLO'}</p>
        </div>
        <div>
          <p style="font-size: 11px; color: #64748b; text-transform: uppercase; margin-bottom: 4px;">PHONE</p>
          <p style="font-weight: 500;">${prime.phone ? `<a href="tel:${prime.phone}" style="color: #059669;">${prime.phone}</a>` : 'N/A'}</p>
        </div>
      </div>
      ${prime.email ? `
        <div style="margin-bottom: 12px;">
          <p style="font-size: 11px; color: #64748b; text-transform: uppercase; margin-bottom: 4px;">EMAIL</p>
          <a href="mailto:${prime.email}" style="color: #2563eb;">${prime.email}</a>
        </div>
      ` : ''}
      ${prime.relevantAgencies && prime.relevantAgencies.length > 0 ? `
        <div style="margin-bottom: 12px;">
          <p style="font-size: 11px; color: #64748b; text-transform: uppercase; margin-bottom: 8px;">PRIMARY AGENCIES</p>
          <div>${prime.relevantAgencies.map((agency: string) => `<span class="badge badge-blue" style="margin-right: 5px; margin-bottom: 5px;">${agency}</span>`).join('')}</div>
        </div>
      ` : ''}
      ${prime.naicsCategories && prime.naicsCategories.length > 0 ? `
        <div>
          <p style="font-size: 11px; color: #64748b; text-transform: uppercase; margin-bottom: 8px;">NAICS CODES</p>
          <div>${prime.naicsCategories.slice(0, 6).map((naics: string) => `<span class="badge badge-purple" style="margin-right: 5px; margin-bottom: 5px;">${naics}</span>`).join('')}${prime.naicsCategories.length > 6 ? `<span class="badge" style="background: #f1f5f9; color: #64748b;">+${prime.naicsCategories.length - 6} more</span>` : ''}</div>
        </div>
      ` : ''}
    </div>
  `).join('')}

  <h3>Prime Contractor Opportunities</h3>
  ${(reports.primeContractor.suggestedPrimes || []).map((prime: any) => `
    <div class="card" style="margin-bottom: 20px;">
      <div style="display: flex; justify-content: space-between; align-items: start; margin-bottom: 12px;">
        <div>
          <div class="card-title" style="font-size: 18px;">${prime.name || 'Unknown'}</div>
          <div style="margin-top: 8px;">
            ${prime.phone ? '<span class="badge" style="background: #fef3c7; color: #92400e; margin-right: 5px;">📱 PHONE</span>' : ''}
            ${prime.email ? '<span class="badge" style="background: #dcfce7; color: #166534; margin-right: 5px;">✉️ EMAIL</span>' : ''}
            ${prime.hasSubcontractPlan ? '<span class="badge" style="background: #fef3c7; color: #b45309; margin-right: 5px;">📋 SUBCONTRACT PLAN</span>' : ''}
            ${prime.supplierPortal ? '<span class="badge" style="background: #dbeafe; color: #1e40af;">🌐 PORTAL</span>' : ''}
          </div>
        </div>
        ${prime.totalContractValue ? `<span style="background: #1e293b; color: white; padding: 8px 16px; border-radius: 8px; font-weight: bold;">$${(prime.totalContractValue / 1000000).toFixed(2)}M</span>` : ''}
      </div>
      <div style="display: grid; grid-template-columns: repeat(3, 1fr); gap: 16px; margin-bottom: 12px;">
        <div>
          <p style="font-size: 11px; color: #64748b; text-transform: uppercase; margin-bottom: 4px;">CONTRACTS</p>
          <p style="font-weight: 500;">${prime.contractCount ? `${prime.contractCount} contracts` : 'N/A'}</p>
        </div>
        <div>
          <p style="font-size: 11px; color: #64748b; text-transform: uppercase; margin-bottom: 4px;">SBLO CONTACT</p>
          <p style="font-weight: 500;">${prime.sbloName || 'Contact SBLO'}</p>
        </div>
        <div>
          <p style="font-size: 11px; color: #64748b; text-transform: uppercase; margin-bottom: 4px;">PHONE</p>
          <p style="font-weight: 500;">${prime.phone ? `<a href="tel:${prime.phone}" style="color: #059669;">${prime.phone}</a>` : 'N/A'}</p>
        </div>
      </div>
      ${prime.email ? `
        <div style="margin-bottom: 12px;">
          <p style="font-size: 11px; color: #64748b; text-transform: uppercase; margin-bottom: 4px;">EMAIL</p>
          <a href="mailto:${prime.email}" style="color: #2563eb;">${prime.email}</a>
        </div>
      ` : ''}
      ${prime.relevantAgencies && prime.relevantAgencies.length > 0 ? `
        <div style="margin-bottom: 12px;">
          <p style="font-size: 11px; color: #64748b; text-transform: uppercase; margin-bottom: 8px;">PRIMARY AGENCIES</p>
          <div>${prime.relevantAgencies.map((agency: string) => `<span class="badge badge-blue" style="margin-right: 5px; margin-bottom: 5px;">${agency}</span>`).join('')}</div>
        </div>
      ` : ''}
      ${prime.naicsCategories && prime.naicsCategories.length > 0 ? `
        <div>
          <p style="font-size: 11px; color: #64748b; text-transform: uppercase; margin-bottom: 8px;">NAICS CODES</p>
          <div>${prime.naicsCategories.slice(0, 6).map((naics: string) => `<span class="badge badge-purple" style="margin-right: 5px; margin-bottom: 5px;">${naics}</span>`).join('')}${prime.naicsCategories.length > 6 ? `<span class="badge" style="background: #f1f5f9; color: #64748b;">+${prime.naicsCategories.length - 6} more</span>` : ''}</div>
        </div>
      ` : ''}
    </div>
  `).join('')}
  ` : ''}

  ${tier === 'premium' ? `
  <!-- IDV Contracts Report -->
  <h2>📋 IDV Vehicle Contracts</h2>
  <div class="section-intro">Indefinite Delivery Vehicles (IDVs) and contract vehicles for your NAICS code.</div>
  <table>
    <thead>
      <tr><th>Contract</th><th>Agency</th><th>Value</th><th>Type</th></tr>
    </thead>
    <tbody>
      ${(reports.idvContracts?.contracts || []).slice(0, 20).map((contract: any) => `
        <tr>
          <td><strong>${contract.name || contract.title || 'Contract'}</strong></td>
          <td>${contract.agency || 'N/A'}</td>
          <td class="amount">${contract.value ? '$' + (contract.value / 1000000).toFixed(2) + 'M' : 'N/A'}</td>
          <td><span class="badge badge-green">${contract.type || contract.setAside || 'IDV'}</span></td>
        </tr>
      `).join('')}
    </tbody>
  </table>

  <!-- Similar Awards Report -->
  <h2>📊 ${inputs.naicsCode ? 'Similar Awards in Your NAICS' : 'Similar Awards'}</h2>
  <div class="section-intro">Historical contract awards matching your NAICS code - use these to identify buying offices and present your capabilities.</div>
  <div class="stats-grid">
    <div class="stat-card">
      <div class="stat-value">$${(reports.decemberSpend.summary.totalQ4Spend / 1000000).toFixed(1)}M</div>
      <div class="stat-label">Total Award Value</div>
    </div>
    <div class="stat-card">
      <div class="stat-value">${reports.decemberSpend.summary.urgentOpportunities}</div>
      <div class="stat-label">Similar Awards Found</div>
    </div>
  </div>
  <table>
    <thead>
      <tr><th>Agency</th><th>Description</th><th>Award Value</th><th>Relevance</th></tr>
    </thead>
    <tbody>
      ${reports.decemberSpend.opportunities.slice(0, 20).map((opp: any) => `
        <tr>
          <td><strong>${opp.agency}</strong></td>
          <td>${opp.program || '-'}</td>
          <td class="amount">$${(opp.estimatedQ4Spend / 1000000).toFixed(2)}M</td>
          <td><span class="badge ${opp.urgencyLevel === 'high' ? 'badge-purple' : 'badge-blue'}">${opp.urgencyLevel}</span></td>
        </tr>
      `).join('')}
    </tbody>
  </table>

  <!-- Tribal Contracting Report -->
  <h2>🏛️ Tribal Contracting Opportunities</h2>
  <div class="section-intro">8(a) and tribal contracting opportunities.</div>

  <div class="stats-grid">
    <div class="stat-card">
      <div class="stat-value">${reports.tribalContracting?.summary?.totalOpportunities || 0}</div>
      <div class="stat-label">Total Opportunities</div>
    </div>
    <div class="stat-card">
      <div class="stat-value">$${((reports.tribalContracting?.summary?.totalValue || 0) / 1000000).toFixed(1)}M</div>
      <div class="stat-label">Estimated Value</div>
    </div>
  </div>

  <h3>Suggested Tribal Businesses</h3>
  ${(reports.tribalContracting?.suggestedTribes || []).map((tribe: any) => `
    <div class="card" style="margin-bottom: 16px;">
      <div style="display: flex; justify-content: space-between; align-items: start; margin-bottom: 8px;">
        <div class="card-title" style="font-size: 16px;">${tribe.name || 'Unknown'}</div>
        <span style="color: #64748b; font-size: 14px;">${tribe.region || ''}</span>
      </div>
      ${tribe.capabilities && tribe.capabilities.length > 0 ? `
        <p style="margin: 8px 0; font-size: 14px;"><strong>Capabilities:</strong> ${tribe.capabilities.join(', ')}</p>
      ` : ''}
      ${tribe.certifications && tribe.certifications.length > 0 ? `
        <p style="margin: 8px 0; font-size: 14px; color: #166534;"><strong>Certifications:</strong> ${tribe.certifications.join(', ')}</p>
      ` : ''}
      ${tribe.naicsCategories && tribe.naicsCategories.length > 0 ? `
        <p style="margin: 8px 0; font-size: 14px;"><strong>NAICS:</strong> ${tribe.naicsCategories.join(', ')}</p>
      ` : ''}
      ${tribe.contactInfo ? `
        <p style="margin: 8px 0; font-size: 14px; color: #1d4ed8;">
          <strong>Contact:</strong> ${tribe.contactInfo.name || ''}
          ${tribe.contactInfo.email ? `- <a href="mailto:${tribe.contactInfo.email}">${tribe.contactInfo.email}</a>` : ''}
          ${tribe.contactInfo.phone ? ` | ${tribe.contactInfo.phone}` : ''}
        </p>
      ` : ''}
    </div>
  `).join('')}

  ${reports.tribalContracting?.recommendedAgencies && reports.tribalContracting.recommendedAgencies.length > 0 ? `
    <h3>Recommended Agencies for Tribal Contracting</h3>
    <div style="display: flex; flex-wrap: wrap; gap: 8px; margin-bottom: 20px;">
      ${reports.tribalContracting.recommendedAgencies.map((agency: string) => `
        <span class="badge badge-purple">${agency}</span>
      `).join('')}
    </div>
  ` : ''}

  ${reports.tribalContracting?.recommendations && reports.tribalContracting.recommendations.length > 0 ? `
    <h3>Recommendations</h3>
    <ul style="margin: 0; padding-left: 20px;">
      ${reports.tribalContracting.recommendations.map((rec: string) => `
        <li style="margin-bottom: 8px; color: #334155;">${rec}</li>
      `).join('')}
    </ul>
  ` : ''}
  ` : `
  <!-- Premium Upgrade Notice -->
  <div style="background: linear-gradient(135deg, #fef3c7 0%, #fed7aa 100%); border: 2px solid #f59e0b; border-radius: 12px; padding: 30px; text-align: center; margin-top: 40px;">
    <h2 style="color: #92400e; margin-bottom: 15px;">🔒 Unlock 4 More Premium Reports</h2>
    <p style="color: #78350f; margin-bottom: 20px;">Upgrade to Premium to access:</p>
    <ul style="list-style: none; padding: 0; color: #92400e; margin-bottom: 20px;">
      <li style="margin-bottom: 8px;">🤝 Subcontracting Opportunities</li>
      <li style="margin-bottom: 8px;">📋 IDV Vehicle Contracts</li>
      <li style="margin-bottom: 8px;">📊 Similar Awards Analysis</li>
      <li style="margin-bottom: 8px;">🏛️ Tribal Contracting</li>
    </ul>
    <p style="color: #78350f; font-weight: bold;">Visit getmindy.ai to upgrade to Premium</p>
  </div>
  `}

  <!-- Report Footer -->
  <div class="report-footer">
    <div class="report-footer-brand">
      <span class="govcon">GovCon</span><span class="giants">Giants</span>
    </div>
    <p class="report-footer-text">
      Generated by Federal Market Assassin | Report ID: FMA-${dateISO}<br>
      ${new Date().toISOString()}<br><br>
      © ${new Date().getFullYear()} GovCon Giants. All rights reserved.<br>
      <a href="https://getmindy.ai" style="color: #3b82f6;">getmindy.ai</a> |
      <a href="https://govcongiants.com" style="color: #3b82f6;">govcongiants.com</a>
    </p>
    <div class="report-footer-confidential">
      🔒 CONFIDENTIAL - Licensed to ${userEmail} - Do not redistribute
    </div>
  </div>
</body>
</html>`;

    const blob = new Blob([htmlContent], { type: 'text/html' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `federal-market-assassin-full-report-${new Date().toISOString().split('T')[0]}.html`;
    link.click();
  };

  return (
    <div className="bg-slate-800 border border-slate-700 rounded-xl">
      {/* Header */}
      <div className="p-8 border-b border-slate-700">
        <div className="flex justify-between items-start">
          <div>
            <div className="mb-2">
              <span className="text-xl font-bold text-blue-400">GovCon</span>
              <span className="text-xl font-bold text-amber-400">Giants</span>
            </div>
            <h2 className="text-3xl font-bold text-slate-100 mb-2">
              Your Comprehensive Market Reports
            </h2>
            <p className="text-slate-400">
              Generated for <strong className="text-cyan-400">{reports.metadata.selectedAgencies.length}</strong> agencies on{' '}
              {new Date(reports.metadata.generatedAt).toLocaleDateString()}
            </p>
          </div>
          <div className="flex gap-3">
            <button
              onClick={handleExportHTML}
              className="px-4 py-2 bg-purple-500/20 hover:bg-purple-500/30 text-purple-400 font-semibold rounded-lg transition-colors border border-purple-500/30"
            >
              Export All (HTML)
            </button>
            <button
              onClick={handleExportCSV}
              disabled={exportingCSV}
              className={`px-4 py-2 font-semibold rounded-lg transition-colors ${
                exportingCSV
                  ? 'bg-emerald-500/20 text-emerald-400/50 cursor-wait border border-emerald-500/20'
                  : 'bg-emerald-500/20 hover:bg-emerald-500/30 text-emerald-400 border border-emerald-500/30'
              }`}
            >
              {exportingCSV ? 'Exporting...' : 'Export CSV'}
            </button>
            <button
              onClick={handleExportPDF}
              className="px-4 py-2 bg-blue-500/20 hover:bg-blue-500/30 text-blue-400 font-semibold rounded-lg transition-colors border border-blue-500/30"
            >
              Print All (PDF)
            </button>
            <button
              onClick={onReset}
              className="px-4 py-2 bg-slate-700 hover:bg-slate-600 text-slate-300 font-semibold rounded-lg transition-colors"
            >
              New Report
            </button>
            <a
              href={`/content-generator/?agencies=${encodeURIComponent(reports.metadata.selectedAgencies.slice(0, 5).join(','))}`}
              className="px-4 py-2 bg-green-500/20 hover:bg-green-500/30 text-green-400 font-semibold rounded-lg transition-colors border border-green-500/30"
            >
              Generate LinkedIn Posts
            </a>
          </div>
        </div>
      </div>

      {/* Search Criteria */}
      <div className="px-8 py-4 bg-slate-900/50 border-b border-slate-700">
        <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">Search Criteria</p>
        <div className="flex flex-wrap gap-3">
          {reports.metadata.inputs.businessType && (
            <span className="px-3 py-1.5 bg-blue-500/20 text-blue-400 text-sm font-medium rounded-full border border-blue-500/30">
              {reports.metadata.inputs.businessType}
            </span>
          )}
          {reports.metadata.inputs.naicsCode && (
            <span className="px-3 py-1.5 bg-purple-500/20 text-purple-400 text-sm font-medium rounded-full border border-purple-500/30">
              NAICS: {reports.metadata.inputs.naicsCode}
            </span>
          )}
          {reports.metadata.inputs.zipCode && (
            <span className="px-3 py-1.5 bg-emerald-500/20 text-emerald-400 text-sm font-medium rounded-full border border-emerald-500/30">
              ZIP: {reports.metadata.inputs.zipCode}
            </span>
          )}
          {reports.metadata.inputs.veteranStatus && reports.metadata.inputs.veteranStatus !== 'Not Applicable' && (
            <span className="px-3 py-1.5 bg-amber-500/20 text-amber-400 text-sm font-medium rounded-full border border-amber-500/30">
              {reports.metadata.inputs.veteranStatus}
            </span>
          )}
          {reports.metadata.inputs.pscCode && (
            <span className="px-3 py-1.5 bg-cyan-500/20 text-cyan-400 text-sm font-medium rounded-full border border-cyan-500/30">
              PSC: {reports.metadata.inputs.pscCode}
            </span>
          )}
          {!isSectionLocked('pricingIntel') && reports.pricingIntel?.laborCategories?.length ? (
            <span className="px-3 py-1.5 bg-green-500/20 text-green-400 text-sm font-medium rounded-full border border-green-500/30">
              Pricing Intel: {reports.pricingIntel.laborCategories.length} labor categories
            </span>
          ) : null}
        </div>
      </div>

      {/* Enhanced Tabs - Mobile Responsive */}
      {!showAllForExport && (
        <>
          {/* Mobile: Dropdown selector */}
          <div className="md:hidden border-b border-slate-700/50 p-4 bg-slate-900/30 print:hidden">
            <label className="block text-xs text-slate-500 mb-2 font-medium">SELECT REPORT</label>
            <div className="relative">
              <select
                value={activeTab}
                onChange={(e) => {
                  const tabId = e.target.value as ReportTab;
                  if (isSectionLocked(tabId)) {
                    setShowUpgradeModal(true);
                  } else {
                    setActiveTab(tabId);
                  }
                }}
                className="w-full appearance-none bg-slate-800 border border-slate-600 rounded-lg px-4 py-3 pr-10 text-slate-200 font-medium focus:ring-2 focus:ring-cyan-500 focus:border-transparent"
              >
                {tabs.map((tab) => {
                  const locked = isSectionLocked(tab.id);
                  return (
                    <option key={tab.id} value={tab.id}>
                      {tab.icon} {tab.label.replace(/^[^\s]+\s/, '')} {locked ? '🔒 PRO' : ''}
                    </option>
                  );
                })}
              </select>
              <div className="absolute inset-y-0 right-0 flex items-center pr-3 pointer-events-none">
                <svg className="w-5 h-5 text-slate-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                </svg>
              </div>
            </div>
            {/* Quick nav pills */}
            <div className="flex gap-2 mt-3 overflow-x-auto pb-1 -mx-1 px-1 scrollbar-hide">
              {tabs.slice(0, 4).map((tab) => {
                const locked = isSectionLocked(tab.id);
                const isActive = activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    onClick={() => {
                      if (locked) {
                        setShowUpgradeModal(true);
                      } else {
                        setActiveTab(tab.id);
                      }
                    }}
                    className={`flex-shrink-0 px-3 py-1.5 rounded-full text-xs font-medium transition-all ${
                      isActive
                        ? 'bg-cyan-500 text-white'
                        : locked
                          ? 'bg-amber-500/20 text-amber-400 border border-amber-500/30'
                          : 'bg-slate-700 text-slate-300'
                    }`}
                  >
                    {tab.icon}
                  </button>
                );
              })}
              <span className="flex-shrink-0 px-2 py-1.5 text-slate-500 text-xs">+{tabs.length - 4} more</span>
            </div>
          </div>

          {/* Desktop: Two-row tab navigation (Standard / Premium) */}
          <div className="hidden md:block border-b border-slate-700/50 print:hidden bg-slate-900/80 px-6 py-5 space-y-3">
            {/* Row 1: Standard tabs */}
            <div className="flex items-center gap-3">
              <span className="text-[10px] font-bold text-slate-600 uppercase tracking-widest w-20 flex-shrink-0">Standard</span>
              <div className="flex gap-2 flex-wrap">
                {tabs.filter(tab => !isSectionLocked(tab.id)).map((tab) => {
                  const isActive = activeTab === tab.id;
                  return (
                    <button
                      key={tab.id}
                      onClick={() => setActiveTab(tab.id)}
                      className={`px-4 py-2.5 font-semibold text-sm flex items-center gap-2 rounded-lg transition-all duration-200 ${
                        isActive
                          ? 'bg-cyan-500/20 text-cyan-300 ring-1 ring-cyan-500/50 shadow-lg shadow-cyan-500/10'
                          : 'text-slate-300 hover:text-white hover:bg-slate-800/50'
                      }`}
                    >
                      <span className="text-base">{tab.icon}</span>
                      <span>{tab.label}</span>
                    </button>
                  );
                })}
              </div>
            </div>
            {/* Row 2: Premium tabs (only show if any are locked) */}
            {tabs.some(tab => isSectionLocked(tab.id)) && (
              <div className="flex items-center gap-3">
                <span className="text-[10px] font-bold text-amber-500/70 uppercase tracking-widest w-20 flex-shrink-0">Premium</span>
                <div className="flex gap-2 flex-wrap">
                  {tabs.filter(tab => isSectionLocked(tab.id)).map((tab) => (
                    <button
                      key={tab.id}
                      onClick={() => setShowUpgradeModal(true)}
                      className="px-4 py-2.5 text-slate-500 hover:text-slate-400 hover:bg-slate-800/50 font-semibold text-sm flex items-center gap-2 rounded-lg transition-all duration-200 border border-amber-500/20 cursor-pointer"
                    >
                      <span className="text-base">{tab.icon}</span>
                      <span>{tab.label}</span>
                      <svg className="w-3.5 h-3.5 text-amber-400/60" fill="currentColor" viewBox="0 0 20 20">
                        <path fillRule="evenodd" d="M5 9V7a5 5 0 0110 0v2a2 2 0 012 2v5a2 2 0 01-2 2H5a2 2 0 01-2-2v-5a2 2 0 012-2zm8-2v2H7V7a3 3 0 016 0z" clipRule="evenodd" />
                      </svg>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </>
      )}

      {/* Report Content - Show all when exporting, otherwise show active tab */}
      <div className="p-4 md:p-8">
        {showAllForExport ? (
          // Show reports for printing/exporting - respects tier access
          <div className="space-y-12">
            <div className="print:break-after-page">
              <h2 className="text-2xl font-bold text-slate-100 mb-6 border-b-2 border-cyan-500 pb-2">Government Buyers Report</h2>
              <GovernmentBuyersReport data={reports.governmentBuyers} onAgencyClick={openAgencyModal} />
            </div>

            <div className="print:break-after-page">
              <h2 className="text-2xl font-bold text-slate-100 mb-6 border-b-2 border-cyan-500 pb-2">OSBP Contacts</h2>
              <OSBPContactsReport data={reports.governmentBuyers} />
            </div>

            {/* Premium-only sections */}
            {!isSectionLocked('subcontracting') && (
              <div className="print:break-after-page">
                <h2 className="text-2xl font-bold text-slate-100 mb-6 border-b-2 border-cyan-500 pb-2">Subcontracting Opportunities</h2>
                <SubcontractingReport tier2Data={reports.tier2Subcontracting} primeData={reports.primeContractor} />
              </div>
            )}

            {!isSectionLocked('idvContracts') && (
              <div className="print:break-after-page">
                <h2 className="text-2xl font-bold text-slate-100 mb-6 border-b-2 border-cyan-500 pb-2">IDV Vehicle Contracts</h2>
                <IDVContractsReport data={reports.idvContracts} inputs={reports.metadata.inputs} />
              </div>
            )}

            {!isSectionLocked('december') && (
              <div className="print:break-after-page">
                <h2 className="text-2xl font-bold text-slate-100 mb-6 border-b-2 border-cyan-500 pb-2">{reports.metadata.inputs.naicsCode ? 'Similar Awards in Your NAICS' : 'Similar Awards'}</h2>
                <DecemberSpendReport data={reports.decemberSpend} inputs={reports.metadata.inputs} />
              </div>
            )}

            {!isSectionLocked('tribal') && (
              <div>
                <h2 className="text-2xl font-bold text-slate-100 mb-6 border-b-2 border-cyan-500 pb-2">Tribal Contracting</h2>
                <TribalReport data={reports.tribalContracting} />
              </div>
            )}

            {/* Show upgrade message for Standard users */}
            {tier === 'standard' && (
              <div className="print:break-after-page bg-amber-500/10 border-2 border-amber-500/50 rounded-xl p-8 text-center">
                <h2 className="text-2xl font-bold text-amber-400 mb-4">Unlock 4 More Premium Reports</h2>
                <p className="text-amber-300 mb-4">Upgrade to Premium to access:</p>
                <ul className="text-slate-300 mb-6 space-y-2">
                  <li>Subcontracting Opportunities</li>
                  <li>IDV Vehicle Contracts</li>
                  <li>Similar Awards Analysis</li>
                  <li>Tribal Contracting</li>
                </ul>
                <p className="text-amber-400 font-bold">Visit getmindy.ai to upgrade</p>
              </div>
            )}
          </div>
        ) : (
          // Normal tabbed view
          <>
            {activeTab === 'analytics' && (
              <div className="space-y-6">
                <div className="text-center mb-6">
                  <h2 className="text-2xl font-bold text-white mb-2">Market Analytics Dashboard</h2>
                  <p className="text-slate-400">Visual insights into your target agencies and spending patterns</p>
                </div>
                <AgencySpendingChart agencies={reports.governmentBuyers.agencies} />
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
                  <SpendingTrendChart
                    forecasts={reports.forecastList?.forecasts}
                    agencies={reports.governmentBuyers.agencies}
                    budgetComparison={reports.budgetCheckup?.agencyBudgets}
                  />
                  <GeographicDistributionChart agencies={reports.governmentBuyers.agencies} />
                </div>
                <SourceFooter source="USASpending.gov" period="FY2022–2025" url="https://www.usaspending.gov" />
              </div>
            )}
            {activeTab === 'buyers' && (
              <>
                <GovernmentBuyersReport data={reports.governmentBuyers} onAgencyClick={openAgencyModal} />
                <SourceFooter source="USASpending.gov" detail="Office IDs searchable on SAM.gov" period="FY2022–2025" url="https://www.usaspending.gov" />
              </>
            )}
            {activeTab === 'subcontracting' && (
              isSectionLocked('subcontracting') ? (
                <LockedSectionOverlay
                  sectionName="Subcontracting Opportunities"
                  onUpgrade={() => setShowUpgradeModal(true)}
                />
              ) : (
                <>
                  <SubcontractingReport tier2Data={reports.tier2Subcontracting} primeData={reports.primeContractor} />
                  <SourceFooter source="USASpending.gov & SAM.gov" detail="Prime contractor data from federal award records" period="FY2022–2025" url="https://www.usaspending.gov" />
                </>
              )
            )}
            {activeTab === 'idvContracts' && (
              isSectionLocked('idvContracts') ? (
                <LockedSectionOverlay
                  sectionName="IDV Contracts"
                  onUpgrade={() => setShowUpgradeModal(true)}
                />
              ) : (
                <>
                  <IDVContractsReport data={reports.idvContracts} inputs={reports.metadata.inputs} />
                  <SourceFooter source="USASpending.gov" detail="Indefinite Delivery Vehicle contract awards" period="FY2022–2025" url="https://www.usaspending.gov" />
                </>
              )
            )}
            {activeTab === 'osbpContacts' && (
              <>
                <OSBPContactsReport data={reports.governmentBuyers} />
                <SourceFooter source="SBA.gov & Agency OSBP Offices" detail="Small business office contacts from federal directories" url="https://www.sba.gov/federal-contracting" />
              </>
            )}
            {activeTab === 'december' && (
              isSectionLocked('december') ? (
                <LockedSectionOverlay
                  sectionName="Similar Awards"
                  onUpgrade={() => setShowUpgradeModal(true)}
                />
              ) : (
                <>
                  <DecemberSpendReport data={reports.decemberSpend} inputs={reports.metadata.inputs} />
                  <SourceFooter source="USASpending.gov" detail="Historical contract awards in your NAICS category" period="FY2022–2025" url="https://www.usaspending.gov" />
                </>
              )
            )}
            {activeTab === 'budget' && (
              <>
                <BudgetCheckupTab report={reports} />
                <SourceFooter source="USASpending.gov Budgetary Resources API" detail="Agency budget authority comparison" period="FY2025 vs FY2026" url="https://www.usaspending.gov" />
              </>
            )}
            {activeTab === 'entryPoints' && (
              isSectionLocked('entryPoints') ? (
                <LockedSectionOverlay
                  sectionName="Entry Points"
                  onUpgrade={() => setShowUpgradeModal(true)}
                />
              ) : (
                <>
                  <EntryPointsTab report={reports} />
                  <SourceFooter source="USASpending.gov" detail="Simplified acquisition and micro-purchase data from contract awards" period="FY2022–2025" url="https://www.usaspending.gov" />
                </>
              )
            )}
            {activeTab === 'tribal' && (
              isSectionLocked('tribal') ? (
                <LockedSectionOverlay
                  sectionName="Tribal Contracting"
                  onUpgrade={() => setShowUpgradeModal(true)}
                />
              ) : (
                <>
                  <TribalReport data={reports.tribalContracting} />
                  <SourceFooter source="SBA.gov & Tribal 8(a) Directory" detail="Tribal-owned business data from federal registries" url="https://www.sba.gov/federal-contracting" />
                </>
              )
            )}
            {activeTab === 'pricingIntel' && (
              isSectionLocked('pricingIntel') ? (
                <LockedSectionOverlay
                  sectionName="Pricing Intel"
                  onUpgrade={() => setShowUpgradeModal(true)}
                />
              ) : (
                <PricingIntelTab report={reports} />
              )
            )}
          </>
        )}
      </div>

      {/* Agency Details Modal */}
      {modalAgency && (
        <div
          className="fixed inset-0 bg-black bg-opacity-50 z-50 flex items-center justify-center p-4"
          onClick={closeAgencyModal}
        >
          <div
            className="bg-slate-800 border border-slate-700 rounded-xl shadow-2xl max-w-4xl w-full max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="sticky top-0 bg-slate-800 border-b border-slate-700 px-6 py-4 flex justify-between items-center">
              <h2 className="text-2xl font-bold text-slate-100">{modalAgency.name}</h2>
              <button
                onClick={closeAgencyModal}
                className="text-slate-400 hover:text-slate-200 text-3xl font-bold leading-none"
              >
                &times;
              </button>
            </div>

            <div className="p-6 space-y-6">
              {/* Key Statistics */}
              <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                <div className="bg-blue-500/20 border border-blue-500/30 rounded-lg p-4">
                  <div className="text-sm text-slate-400 mb-1">Spending</div>
                  <div className="text-2xl font-bold text-blue-400">{modalAgency.spending ? formatCurrency(modalAgency.spending) : 'N/A'}</div>
                </div>
                <div className="bg-slate-700/50 border border-slate-600 rounded-lg p-4">
                  <div className="text-sm text-slate-400 mb-1">Contracts</div>
                  <div className="text-2xl font-bold text-slate-200">{modalAgency.contractCount || 'N/A'}</div>
                </div>
                <div className="bg-emerald-500/20 border border-emerald-500/30 rounded-lg p-4">
                  <div className="text-sm text-slate-400 mb-1">Location</div>
                  <div className="text-lg font-bold text-emerald-400">{modalAgency.location || 'N/A'}</div>
                </div>
                <div className="bg-purple-500/20 border border-purple-500/30 rounded-lg p-4">
                  <div className="text-sm text-slate-400 mb-1">Office ID</div>
                  <div className="text-lg font-bold text-purple-400">{formatOfficeId(modalAgency.officeId, modalAgency.command)}</div>
                </div>
              </div>

              {/* Office Information */}
              <div className="bg-slate-700/50 border border-slate-600 rounded-lg p-6">
                <h3 className="text-lg font-semibold text-slate-100 mb-4">Office Information</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  <div>
                    <div className="text-sm text-slate-400">Contracting Office</div>
                    <div className="text-base font-semibold text-slate-100">{modalAgency.contractingOffice || modalAgency.name}</div>
                  </div>
                  <div>
                    <div className="text-sm text-slate-400">Sub-Agency</div>
                    <div className="text-base font-semibold text-slate-100">{modalAgency.subAgency || 'N/A'}</div>
                  </div>
                  <div>
                    <div className="text-sm text-slate-400">Parent Agency</div>
                    <div className="text-base font-semibold text-slate-100">{modalAgency.parentAgency || 'N/A'}</div>
                  </div>
                  <div>
                    <div className="text-sm text-slate-400">Location</div>
                    <div className="text-base text-slate-100">{modalAgency.location || 'Not specified'}</div>
                  </div>
                </div>
              </div>

              {/* Quick Links */}
              <div className="bg-blue-500/10 border border-blue-500/30 rounded-lg p-6">
                <h3 className="text-lg font-semibold text-slate-100 mb-4">Market Research Links</h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <a
                    href={getSamSearchUrl(modalAgency.name)}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center justify-between bg-slate-800 rounded-lg p-4 hover:bg-slate-700 transition border border-slate-600"
                  >
                    <div>
                      <div className="font-semibold text-slate-100">SAM.gov Opportunities</div>
                      <div className="text-sm text-slate-400">Search active contracts</div>
                    </div>
                    <svg className="w-5 h-5 text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                    </svg>
                  </a>
                  <a
                    href="https://www.usaspending.gov/search"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center justify-between bg-slate-800 rounded-lg p-4 hover:bg-slate-700 transition border border-slate-600"
                  >
                    <div>
                      <div className="font-semibold text-slate-100">USAspending.gov</div>
                      <div className="text-sm text-slate-400">View spending history</div>
                    </div>
                    <svg className="w-5 h-5 text-blue-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 6H6a2 2 0 00-2 2v10a2 2 0 002 2h10a2 2 0 002-2v-4M14 4h6m0 0v6m0-6L10 14" />
                    </svg>
                  </a>
                </div>
              </div>

              {/* Agency Pain Points */}
              <div className="bg-purple-500/10 border-l-4 border-purple-500 rounded-lg p-6">
                <h3 className="text-lg font-semibold text-purple-300 mb-1">Agency Pain Points</h3>
                <p className="text-xs text-purple-400 mb-3">Problems this agency struggles with — sourced from GAO findings, IG reports, and oversight data</p>
                {loadingPainPoints ? (
                  <p className="text-sm text-purple-400">Loading agency insights...</p>
                ) : painPointsData && painPointsData.painPoints && painPointsData.painPoints.length > 0 ? (
                  <div className="space-y-4">
                    {/* Show which command was matched */}
                    {matchedCommand && (
                      <div className="flex items-center gap-2 mb-2">
                        <span className="px-3 py-1 bg-purple-600 text-white text-sm font-bold rounded-full">
                          {matchedCommand}
                        </span>
                        <span className="text-xs text-purple-400">
                          {painPointsData.painPoints.length} pain points identified
                        </span>
                      </div>
                    )}
                    {/* Show categorized pain points if available */}
                    {painPointsData.categorized && Object.keys(painPointsData.categorized).length > 0 ? (
                      Object.entries(painPointsData.categorized).map(([category, points]) => (
                        points && points.length > 0 && (
                          <div key={category}>
                            <h4 className="font-semibold text-purple-300 mb-2 capitalize">{category}</h4>
                            <ul className="space-y-2 text-sm text-purple-200">
                              {points.map((painPoint, index) => (
                                <li key={index} className="flex items-start">
                                  <span className="text-purple-400 mr-2">•</span>
                                  <span className="flex-1">{painPoint}</span>
                                </li>
                              ))}
                            </ul>
                          </div>
                        )
                      ))
                    ) : (
                      /* Fallback: show raw pain points if categorized is empty */
                      <div>
                        <h4 className="font-semibold text-purple-300 mb-2">Key Pain Points</h4>
                        <ul className="space-y-2 text-sm text-purple-200">
                          {painPointsData.painPoints.map((painPoint, index) => (
                            <li key={index} className="flex items-start">
                              <span className="text-purple-400 mr-2">•</span>
                              <span className="flex-1">{painPoint}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                    {painPointsData.ndaaPainPoints && painPointsData.ndaaPainPoints.length > 0 && (
                      <div className="pt-4 border-t border-purple-500/30">
                        <h4 className="font-semibold text-purple-300 mb-2">NDAA Priorities</h4>
                        <ul className="space-y-2 text-sm text-purple-300">
                          {painPointsData.ndaaPainPoints.map((painPoint, index) => (
                            <li key={index} className="flex items-start">
                              <span className="text-purple-400 mr-2">•</span>
                              <span>{painPoint}</span>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    {/* Show additional commands if found */}
                    {additionalCommands.length > 0 && (
                      <div className="pt-4 border-t border-purple-500/30 space-y-4">
                        <h4 className="font-semibold text-purple-300">Related Commands</h4>
                        {additionalCommands.map((cmd, cmdIdx) => (
                          <div key={cmdIdx} className="bg-slate-700/50 rounded-lg p-4">
                            <div className="flex items-center gap-2 mb-2">
                              <span className="px-2 py-1 bg-indigo-500 text-white text-xs font-bold rounded">
                                {cmd.command}
                              </span>
                              <span className="text-xs text-indigo-400">
                                {cmd.painPoints.painPoints.length} pain points
                              </span>
                            </div>
                            <ul className="space-y-1 text-sm text-purple-200">
                              {cmd.painPoints.painPoints.slice(0, 3).map((pp, ppIdx) => (
                                <li key={ppIdx} className="flex items-start">
                                  <span className="text-indigo-400 mr-2">•</span>
                                  <span className="flex-1">{pp}</span>
                                </li>
                              ))}
                              {cmd.painPoints.painPoints.length > 3 && (
                                <li className="text-xs text-indigo-400 italic">
                                  +{cmd.painPoints.painPoints.length - 3} more...
                                </li>
                              )}
                            </ul>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-sm text-purple-400 italic">
                    Pain points data not available for this office yet.
                  </p>
                )}
              </div>

              {/* Spending Priorities */}
              {!loadingPainPoints && painPointsData?.priorities && painPointsData.priorities.length > 0 && (
                <div className="bg-emerald-500/10 border-l-4 border-emerald-500 rounded-lg p-6">
                  <h3 className="text-lg font-semibold text-emerald-300 mb-1">Spending Priorities</h3>
                  <p className="text-xs text-emerald-400 mb-3">Where this agency is actively spending money — funded programs, budget line items, and contract priorities</p>
                  <ul className="space-y-2 text-sm text-emerald-200">
                    {painPointsData.priorities.map((priority, index) => (
                      <li key={index} className="flex items-start">
                        <span className="text-emerald-400 mr-2 font-bold">$</span>
                        <span className="flex-1">
                          {priority}
                          {/\$[\d.]+[BMK]/i.test(priority) && (
                            <span className="ml-2 px-1.5 py-0.5 text-xs rounded bg-emerald-500/30 text-emerald-300 font-semibold">
                              FUNDED
                            </span>
                          )}
                        </span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Action Buttons */}
              <div className="flex justify-end gap-3 pt-4 border-t border-slate-700">
                <button
                  onClick={closeAgencyModal}
                  className="px-4 py-2 text-slate-400 hover:text-slate-200 font-medium transition-colors"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Upgrade Modal for Standard tier users */}
      <UpgradeModal
        isOpen={showUpgradeModal}
        onClose={() => setShowUpgradeModal(false)}
        currentTier={tier}
      />

      {/* Persistent Upgrade Banner for Standard tier users - Mobile Responsive */}
      {tier === 'standard' && !showUpgradeModal && (
        <div className="fixed bottom-0 left-0 right-0 z-40 print:hidden">
          <div className="bg-gradient-to-r from-slate-900 via-slate-800 to-slate-900 border-t border-amber-500/30 shadow-2xl">
            {/* Mobile Layout */}
            <div className="md:hidden p-3">
              <div className="flex items-center justify-between gap-3">
                <div className="flex items-center gap-2 flex-1 min-w-0">
                  <span className="text-xl flex-shrink-0">⭐</span>
                  <div className="min-w-0">
                    <p className="text-slate-200 text-sm font-semibold truncate">
                      4 reports locked
                    </p>
                    <p className="text-amber-400 text-xs font-bold">Upgrade $200</p>
                  </div>
                </div>
                <a
                  href="/pricing"
                  className="flex-shrink-0 px-4 py-2 bg-gradient-to-r from-amber-500 to-orange-500 text-black text-sm font-bold rounded-lg"
                >
                  Upgrade
                </a>
              </div>
            </div>

            {/* Desktop Layout */}
            <div className="hidden md:block">
              <div className="max-w-6xl mx-auto px-6 py-4">
                <div className="flex items-center justify-between gap-4">
                  {/* Left: Message */}
                  <div className="flex items-center gap-4">
                    <div className="flex items-center justify-center w-12 h-12 bg-amber-500/20 rounded-xl border border-amber-500/30">
                      <span className="text-2xl">⭐</span>
                    </div>
                    <div>
                      <p className="text-slate-200 font-semibold">
                        You&apos;re on <span className="text-blue-400">Standard</span> – Unlock all 8 reports + unlimited usage
                      </p>
                      <p className="text-slate-400 text-sm">
                        4 premium reports locked: IDV Contracts, Similar Awards, Subcontracting, Tribal
                      </p>
                    </div>
                  </div>

                  {/* Right: CTA */}
                  <div className="flex items-center gap-3">
                    <div className="text-right">
                      <p className="text-amber-400 font-bold text-xl">$200</p>
                      <p className="text-slate-500 text-xs">upgrade price</p>
                    </div>
                    <a
                      href="/pricing"
                      className="px-6 py-3 bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-black font-bold rounded-lg transition-all glow-amber whitespace-nowrap"
                    >
                      Upgrade to Premium
                    </a>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

// Premium Exclusive Badge Component
function PremiumExclusiveBadge() {
  return (
    <div className="inline-flex items-center gap-1.5 px-3 py-1 bg-gradient-to-r from-amber-500/20 to-orange-500/20 border border-amber-500/40 rounded-full">
      <span className="text-amber-400 text-xs font-bold tracking-wide">PREMIUM EXCLUSIVE</span>
      <span className="text-sm">👑</span>
    </div>
  );
}

// Individual Report Components (simplified versions - can be expanded)

function SubcontractingReport({ tier2Data, primeData }: { tier2Data: any; primeData: any }) {
  const tier2Pagination = usePagination(tier2Data.suggestedPrimes || [], 5);
  const primePagination = usePagination(primeData.suggestedPrimes || [], 5);
  return (
    <div className="space-y-6">
      {/* Premium badge */}
      <div className="flex items-center justify-between">
        <PremiumExclusiveBadge />
        <span className="text-slate-500 text-sm">Full access to subcontracting intelligence</span>
      </div>

      <div className="bg-gradient-to-br from-amber-500/10 via-blue-500/10 to-amber-500/10 border border-amber-500/30 rounded-xl p-6">
        <h3 className="text-xl font-bold text-amber-300 mb-4 flex items-center gap-2">
          <span>🔗</span> Executive Summary
        </h3>
        <div className="grid grid-cols-3 gap-4">
          <div>
            <p className="text-sm text-blue-400">Tier 2 Opportunities</p>
            <p className="text-2xl font-bold text-blue-300">{tier2Data.summary.totalPrimes}</p>
          </div>
          <div>
            <p className="text-sm text-blue-400">Prime Opportunities</p>
            <p className="text-2xl font-bold text-blue-300">{primeData.summary.totalPrimes}</p>
          </div>
          <div>
            <p className="text-sm text-blue-400">Other Agencies</p>
            <p className="text-2xl font-bold text-blue-300">{primeData.summary.totalOtherAgencies}</p>
          </div>
        </div>
      </div>

      {/* Tier 2 Subcontracting Opportunities */}
      <div>
        <h3 className="text-lg font-bold text-slate-100 mb-4">Tier 2 Subcontracting Opportunities</h3>
        <div className="space-y-4">
          {tier2Pagination.currentItems.map((prime: any, idx: number) => (
            <div key={`tier2-${idx}`} className="bg-slate-800 border border-slate-700 rounded-xl p-6 hover:border-slate-600 transition-all card-hover">
              {/* Header Row */}
              <div className="flex justify-between items-start mb-4">
                <div>
                  <h4 className="font-bold text-slate-100 text-xl mb-2">{prime.name}</h4>
                  {/* Contact Tags */}
                  <div className="flex flex-wrap gap-2">
                    {prime.phone && (
                      <span className="px-3 py-1 bg-amber-500/20 text-amber-400 text-xs font-bold rounded-full flex items-center gap-1 border border-amber-500/30">
                        📱 PHONE
                      </span>
                    )}
                    {prime.email && (
                      <span className="px-3 py-1 bg-emerald-500/20 text-emerald-400 text-xs font-bold rounded-full flex items-center gap-1 border border-emerald-500/30">
                        ✉️ EMAIL
                      </span>
                    )}
                    {prime.hasSubcontractPlan && (
                      <span className="px-3 py-1 bg-amber-500/10 text-amber-400 text-xs font-bold rounded-full flex items-center gap-1 border border-amber-500/30">
                        📋 SUBCONTRACT PLAN
                      </span>
                    )}
                    {prime.supplierPortal && (
                      <span className="px-3 py-1 bg-blue-500/20 text-blue-400 text-xs font-bold rounded-full flex items-center gap-1 border border-blue-500/30">
                        🌐 PORTAL
                      </span>
                    )}
                  </div>
                </div>
                {/* Contract Value Badge */}
                {prime.totalContractValue && (
                  <span className="px-4 py-2 bg-emerald-500/20 text-emerald-400 text-sm font-bold rounded-lg border border-emerald-500/30">
                    {formatCurrency(prime.totalContractValue)}
                  </span>
                )}
              </div>

              {/* Info Grid */}
              <div className="grid grid-cols-3 gap-6 mb-4">
                <div>
                  <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1">CONTRACTS</p>
                  <p className="text-slate-200 font-medium">{prime.contractCount ? `${prime.contractCount} contracts` : 'N/A'}</p>
                </div>
                <div>
                  <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1">SBLO CONTACT</p>
                  <p className="text-slate-200 font-medium">{prime.sbloName || 'Contact SBLO'}</p>
                </div>
                <div>
                  <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1">PHONE</p>
                  {prime.phone ? (
                    <a href={`tel:${prime.phone}`} className="text-emerald-400 font-medium hover:underline">
                      {prime.phone}
                    </a>
                  ) : (
                    <p className="text-slate-500">N/A</p>
                  )}
                </div>
              </div>

              {/* Email Row */}
              {prime.email && (
                <div className="mb-4">
                  <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1">EMAIL</p>
                  <a href={`mailto:${prime.email}`} className="text-blue-400 font-medium hover:underline">
                    {prime.email}
                  </a>
                </div>
              )}

              {/* Agencies */}
              {prime.relevantAgencies && prime.relevantAgencies.length > 0 && (
                <div className="mb-4">
                  <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">PRIMARY AGENCIES</p>
                  <div className="flex flex-wrap gap-2">
                    {prime.relevantAgencies.map((agency: string, aIdx: number) => (
                      <span key={aIdx} className="px-3 py-1 bg-slate-700 text-slate-300 text-sm rounded-full border border-slate-600">
                        {agency}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* NAICS Codes */}
              {prime.naicsCategories && prime.naicsCategories.length > 0 && (
                <div>
                  <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">NAICS CODES</p>
                  <div className="flex flex-wrap gap-2">
                    {prime.naicsCategories.slice(0, 6).map((naics: string, nIdx: number) => (
                      <span key={nIdx} className="px-3 py-1 bg-purple-500/20 text-purple-400 text-sm font-medium rounded-full border border-purple-500/30">
                        {naics}
                      </span>
                    ))}
                    {prime.naicsCategories.length > 6 && (
                      <span className="px-3 py-1 bg-slate-700 text-slate-400 text-sm rounded-full border border-slate-600">
                        +{prime.naicsCategories.length - 6} more
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
        <LoadMoreButton
          showingCount={tier2Pagination.showingCount}
          totalItems={tier2Pagination.totalItems}
          hasMore={tier2Pagination.hasMore}
          onLoadMore={tier2Pagination.showMore}
          onShowAll={tier2Pagination.showAll}
          label="Tier 2 contractors"
        />
      </div>

      {/* Prime Contractor Opportunities */}
      <div>
        <h3 className="text-lg font-bold text-slate-100 mb-4">Prime Contractor Opportunities</h3>
        <div className="space-y-4">
          {primePagination.currentItems.map((prime: any, idx: number) => (
            <div key={`prime-${idx}`} className="bg-slate-800 border border-slate-700 rounded-xl p-6 hover:border-slate-600 transition-all card-hover">
              {/* Header Row */}
              <div className="flex justify-between items-start mb-4">
                <div>
                  <h4 className="font-bold text-slate-100 text-xl mb-2">{prime.name}</h4>
                  {/* Contact Tags */}
                  <div className="flex flex-wrap gap-2">
                    {prime.phone && (
                      <span className="px-3 py-1 bg-amber-500/20 text-amber-400 text-xs font-bold rounded-full flex items-center gap-1 border border-amber-500/30">
                        📱 PHONE
                      </span>
                    )}
                    {prime.email && (
                      <span className="px-3 py-1 bg-emerald-500/20 text-emerald-400 text-xs font-bold rounded-full flex items-center gap-1 border border-emerald-500/30">
                        ✉️ EMAIL
                      </span>
                    )}
                    {prime.hasSubcontractPlan && (
                      <span className="px-3 py-1 bg-amber-500/10 text-amber-400 text-xs font-bold rounded-full flex items-center gap-1 border border-amber-500/30">
                        📋 SUBCONTRACT PLAN
                      </span>
                    )}
                    {prime.supplierPortal && (
                      <span className="px-3 py-1 bg-blue-500/20 text-blue-400 text-xs font-bold rounded-full flex items-center gap-1 border border-blue-500/30">
                        🌐 PORTAL
                      </span>
                    )}
                  </div>
                </div>
                {/* Contract Value Badge */}
                {prime.totalContractValue && (
                  <span className="px-4 py-2 bg-emerald-500/20 text-emerald-400 text-sm font-bold rounded-lg border border-emerald-500/30">
                    {formatCurrency(prime.totalContractValue)}
                  </span>
                )}
              </div>

              {/* Info Grid */}
              <div className="grid grid-cols-3 gap-6 mb-4">
                <div>
                  <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1">CONTRACTS</p>
                  <p className="text-slate-200 font-medium">{prime.contractCount ? `${prime.contractCount} contracts` : 'N/A'}</p>
                </div>
                <div>
                  <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1">SBLO CONTACT</p>
                  <p className="text-slate-200 font-medium">{prime.sbloName || 'Contact SBLO'}</p>
                </div>
                <div>
                  <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1">PHONE</p>
                  {prime.phone ? (
                    <a href={`tel:${prime.phone}`} className="text-emerald-400 font-medium hover:underline">
                      {prime.phone}
                    </a>
                  ) : (
                    <p className="text-slate-500">N/A</p>
                  )}
                </div>
              </div>

              {/* Email Row */}
              {prime.email && (
                <div className="mb-4">
                  <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-1">EMAIL</p>
                  <a href={`mailto:${prime.email}`} className="text-blue-400 font-medium hover:underline">
                    {prime.email}
                  </a>
                </div>
              )}

              {/* Agencies */}
              {prime.agencies && prime.agencies.length > 0 && (
                <div className="mb-4">
                  <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">PRIMARY AGENCIES</p>
                  <div className="flex flex-wrap gap-2">
                    {prime.agencies.map((agency: string, aIdx: number) => (
                      <span key={aIdx} className="px-3 py-1 bg-slate-700 text-slate-300 text-sm rounded-full border border-slate-600">
                        {agency}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {/* NAICS Codes */}
              {prime.naicsCategories && prime.naicsCategories.length > 0 && (
                <div>
                  <p className="text-xs font-semibold text-slate-500 uppercase tracking-wider mb-2">NAICS CODES</p>
                  <div className="flex flex-wrap gap-2">
                    {prime.naicsCategories.slice(0, 6).map((naics: string, nIdx: number) => (
                      <span key={nIdx} className="px-3 py-1 bg-purple-500/20 text-purple-400 text-sm font-medium rounded-full border border-purple-500/30">
                        {naics}
                      </span>
                    ))}
                    {prime.naicsCategories.length > 6 && (
                      <span className="px-3 py-1 bg-slate-700 text-slate-400 text-sm rounded-full border border-slate-600">
                        +{prime.naicsCategories.length - 6} more
                      </span>
                    )}
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
        <LoadMoreButton
          showingCount={primePagination.showingCount}
          totalItems={primePagination.totalItems}
          hasMore={primePagination.hasMore}
          onLoadMore={primePagination.showMore}
          onShowAll={primePagination.showAll}
          label="prime contractors"
        />
      </div>

      {/* Other Agencies to Consider */}
      {primeData.otherAgencies && primeData.otherAgencies.length > 0 && (
        <div>
          <h3 className="text-lg font-bold text-slate-100 mb-4">Other Agencies to Consider</h3>
          <div className="space-y-3">
            {primeData.otherAgencies.map((agency: any, idx: number) => (
              <div key={idx} className="border border-slate-700 rounded-lg p-4 hover:bg-slate-700/50">
                <p className="font-semibold text-slate-100 mb-2">{agency.name}</p>
                <p className="text-sm text-slate-300 mb-2"><strong>Reason:</strong> {agency.reason}</p>
                {agency.matchingPainPoints && agency.matchingPainPoints.length > 0 && (
                  <div className="text-sm text-blue-400 mb-2">
                    <strong>Matching Pain Points:</strong>
                    <ul className="list-disc list-inside mt-1">
                      {agency.matchingPainPoints.map((pp: string, ppIdx: number) => (
                        <li key={ppIdx}>{pp}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <p className="text-sm text-emerald-400"><strong>Relevance:</strong> {agency.relevance}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="bg-slate-700/50 border border-slate-600 rounded-lg p-6">
        <h3 className="text-lg font-bold text-slate-100 mb-3">Recommendations</h3>
        <ul className="space-y-2">
          {tier2Data.recommendations.map((rec: string, idx: number) => (
            <li key={`tier2-rec-${idx}`} className="flex items-start">
              <span className="text-blue-400 mr-2">✓</span>
              <span className="text-slate-300">{rec}</span>
            </li>
          ))}
          {primeData.recommendations.map((rec: string, idx: number) => (
            <li key={`prime-rec-${idx}`} className="flex items-start">
              <span className="text-blue-400 mr-2">✓</span>
              <span className="text-slate-300">{rec}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function GovernmentBuyersReport({ data, onAgencyClick }: { data: any; onAgencyClick: (agency: AgencyForModal) => void }) {
  const buyersPagination = usePagination(data.agencies || [], 10);

  return (
    <div className="space-y-6">
      <div className="bg-blue-500/10 border border-blue-500/30 rounded-lg p-6">
        <h3 className="text-xl font-bold text-blue-300 mb-4">Executive Summary</h3>
        <div className="grid grid-cols-3 gap-4">
          <div>
            <p className="text-sm text-blue-400">Total Agencies</p>
            <p className="text-2xl font-bold text-blue-300">{data.summary.totalAgencies}</p>
          </div>
          <div>
            <p className="text-sm text-blue-400">Total Spending</p>
            <p className="text-2xl font-bold text-blue-300">
              {formatCurrency(data.summary.totalSpending)}
            </p>
          </div>
          <div>
            <p className="text-sm text-blue-400">Total Contracts</p>
            <p className="text-2xl font-bold text-blue-300">{data.summary.totalContracts}</p>
          </div>
        </div>
      </div>

      <div>
        <h3 className="text-lg font-bold text-slate-100 mb-4">Contracting Offices</h3>
        <div className="overflow-x-auto">
          <table className="min-w-full divide-y divide-slate-700">
            <thead className="bg-slate-700/50">
              <tr>
                <th className="px-4 py-3 text-left text-xs font-semibold text-slate-400 uppercase tracking-wider">Office ID</th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-slate-400 uppercase tracking-wider">Contracting Office / Command</th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-slate-400 uppercase tracking-wider">Sub-Agency</th>
                <th className="px-4 py-3 text-left text-xs font-semibold text-slate-400 uppercase tracking-wider">Location</th>
                <th className="px-4 py-3 text-right text-xs font-semibold text-slate-400 uppercase tracking-wider">Spending</th>
                <th className="px-4 py-3 text-right text-xs font-semibold text-slate-400 uppercase tracking-wider">Contracts</th>
              </tr>
            </thead>
            <tbody className="bg-slate-800 divide-y divide-slate-700">
              {buyersPagination.currentItems.map((agency: any, idx: number) => {
                // Contracting office is the command/office that awards contracts (e.g., "Naval Sea Systems Command")
                const contractingOffice = agency.contractingOffice || agency.name;
                // Sub-agency is the intermediate level (e.g., "Department of the Navy")
                // If subAgency equals contractingOffice (no distinct command), show parentAgency instead
                const rawSubAgency = agency.subAgency;
                const subAgency = (rawSubAgency && rawSubAgency !== contractingOffice)
                  ? rawSubAgency
                  : agency.parentAgency || '—';

                // Use helper to format office ID for display
                const displayOfficeId = formatOfficeId(agency.officeId || agency.subAgencyCode, agency.command);

                return (
                  <tr key={idx} className="hover:bg-slate-700/50">
                    <td className="px-4 py-3 whitespace-nowrap">
                      <a
                        href={`https://sam.gov/search/?index=opp&page=1&pageSize=25&sort=-modifiedDate&sfm%5Bstatus%5D%5Bis_active%5D=true&q=${encodeURIComponent(contractingOffice)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs font-mono bg-blue-500/20 text-blue-400 px-2 py-1 rounded hover:bg-blue-500/30 hover:underline border border-blue-500/30"
                        title={`Search SAM.gov for opportunities from ${contractingOffice}`}
                      >
                        {displayOfficeId || 'N/A'}
                      </a>
                    </td>
                    <td className="px-4 py-3">
                      <span
                        role="button"
                        tabIndex={0}
                        onClick={() => onAgencyClick({
                          name: contractingOffice,
                          contractingOffice,
                          subAgency: agency.subAgency,
                          parentAgency: agency.parentAgency,
                          spending: agency.spending,
                          contractCount: agency.contractCount,
                          location: agency.location,
                          officeId: agency.officeId || agency.subAgencyCode,
                          command: agency.command,
                        })}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') onAgencyClick({
                            name: contractingOffice,
                            contractingOffice,
                            subAgency: agency.subAgency,
                            parentAgency: agency.parentAgency,
                            spending: agency.spending,
                            contractCount: agency.contractCount,
                            location: agency.location,
                            officeId: agency.officeId || agency.subAgencyCode,
                            command: agency.command,
                          });
                        }}
                        className="font-semibold text-cyan-400 hover:text-cyan-300 hover:underline text-sm cursor-pointer"
                      >
                        {contractingOffice}
                      </span>
                    </td>
                    <td className="px-4 py-3 min-w-[150px]">
                      <p className="text-sm text-slate-400 break-words">{subAgency}</p>
                    </td>
                    <td className="px-4 py-3">
                      <p className="text-xs text-slate-500">{agency.location}</p>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <p className="font-semibold text-emerald-400 text-sm">{formatCurrency(agency.spending)}</p>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <p className="text-sm text-slate-400">{agency.contractCount}</p>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <p className="text-xs text-slate-500 mt-2 italic">
          Click on Office ID to search for active opportunities on <a href="https://sam.gov" target="_blank" rel="noopener noreferrer" className="text-blue-400 underline">SAM.gov</a>
        </p>
        <LoadMoreButton
          showingCount={buyersPagination.showingCount}
          totalItems={buyersPagination.totalItems}
          hasMore={buyersPagination.hasMore}
          onLoadMore={buyersPagination.showMore}
          onShowAll={buyersPagination.showAll}
          label="agencies"
        />
      </div>

      <div className="bg-slate-700/50 border border-slate-600 rounded-lg p-6">
        <h3 className="text-lg font-bold text-slate-100 mb-3">Recommendations</h3>
        <ul className="space-y-2">
          {data.recommendations.map((rec: string, idx: number) => (
            <li key={idx} className="flex items-start">
              <span className="text-emerald-400 mr-2">✓</span>
              <span className="text-slate-300">{rec}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function Tier2Report({ data }: { data: any }) {
  return (
    <div className="space-y-6">
      <div className="bg-purple-500/10 border border-purple-500/30 rounded-lg p-6">
        <h3 className="text-xl font-bold text-purple-300 mb-4">Executive Summary</h3>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <p className="text-sm text-purple-400">Suggested Primes</p>
            <p className="text-2xl font-bold text-purple-300">{data.summary.totalPrimes}</p>
          </div>
          <div>
            <p className="text-sm text-purple-400">Opportunities</p>
            <p className="text-2xl font-bold text-purple-300">{data.summary.opportunityCount}</p>
          </div>
        </div>
      </div>

      <div>
        <h3 className="text-lg font-bold text-slate-100 mb-4">Suggested Prime Contractors</h3>
        <div className="space-y-3">
          {data.suggestedPrimes.map((prime: any, idx: number) => (
            <div key={idx} className="border border-slate-700 rounded-lg p-4 hover:bg-slate-700/50">
              <p className="font-semibold text-slate-100 text-lg mb-2">{prime.name}</p>
              <p className="text-sm text-slate-300 mb-3"><strong>Reason:</strong> {prime.reason}</p>
              <p className="text-sm text-slate-300 mb-2"><strong>Opportunities:</strong> {prime.opportunities.join(', ')}</p>
              <p className="text-sm text-blue-400">{prime.contactStrategy}</p>
            </div>
          ))}
        </div>
      </div>

      <div className="bg-slate-700/50 border border-slate-600 rounded-lg p-6">
        <h3 className="text-lg font-bold text-slate-100 mb-3">Recommendations</h3>
        <ul className="space-y-2">
          {data.recommendations.map((rec: string, idx: number) => (
            <li key={idx} className="flex items-start">
              <span className="text-purple-400 mr-2">✓</span>
              <span className="text-slate-300">{rec}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function ForecastReport({ data }: { data: any }) {
  return (
    <div className="space-y-6">
      <div className="bg-orange-500/10 border border-orange-500/30 rounded-lg p-6">
        <h3 className="text-xl font-bold text-orange-300 mb-4">Executive Summary</h3>
        <div className="grid grid-cols-3 gap-4">
          <div>
            <p className="text-sm text-orange-400">Total Forecasts</p>
            <p className="text-2xl font-bold text-orange-300">{data.summary.totalForecasts}</p>
          </div>
          <div>
            <p className="text-sm text-orange-400">Estimated Value</p>
            <p className="text-2xl font-bold text-orange-300">
              ${(data.summary.totalValue / 1000000).toFixed(1)}M
            </p>
          </div>
          {data.summary.forecastSources > 0 && (
            <div>
              <p className="text-sm text-orange-400">Forecast Sources</p>
              <p className="text-2xl font-bold text-orange-300">{data.summary.forecastSources}</p>
            </div>
          )}
        </div>
      </div>

      {/* Command-Specific Forecast Resources */}
      {data.forecastResources && data.forecastResources.length > 0 && (
        <div className="bg-blue-500/10 border border-blue-500/30 rounded-lg p-6">
          <h3 className="text-lg font-bold text-blue-300 mb-4">🔗 Command Forecast Websites</h3>
          <p className="text-sm text-blue-400 mb-4">
            Direct links to forecast pages for your target commands. Check these regularly for new opportunities.
          </p>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {data.forecastResources.map((resource: any, idx: number) => (
              <div key={idx} className="bg-slate-800 border border-slate-700 rounded-lg p-4">
                <p className="font-semibold text-slate-100 mb-2">{resource.command}</p>
                <div className="space-y-2">
                  <a
                    href={resource.forecastUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center text-sm text-blue-400 hover:text-blue-300 hover:underline"
                  >
                    <span className="mr-2">📋</span>
                    Official Forecast Page
                  </a>
                  <a
                    href={resource.samForecastUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center text-sm text-blue-400 hover:text-blue-300 hover:underline"
                  >
                    <span className="mr-2">🔍</span>
                    Search on SAM.gov
                  </a>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {data.forecasts.length > 0 ? (
        <div>
          <h3 className="text-lg font-bold text-slate-100 mb-4">Upcoming Forecasts</h3>
          <div className="space-y-3">
            {data.forecasts.map((forecast: any, idx: number) => (
              <div key={idx} className="border border-slate-700 rounded-lg p-4 hover:bg-slate-700/50">
                <div className="flex justify-between items-start mb-2">
                  <div>
                    <p className="font-semibold text-slate-100">{forecast.agency}</p>
                    <p className="text-sm text-slate-400">{forecast.quarter}</p>
                  </div>
                  <div className="text-right">
                    <p className="font-semibold text-emerald-400">${(forecast.estimatedValue / 1000000).toFixed(1)}M</p>
                    <p className="text-xs text-slate-500">{forecast.solicitationDate}</p>
                  </div>
                </div>
                <p className="text-sm text-slate-300">{forecast.description}</p>
                {(forecast.naicsCode || forecast.setAside) && (
                  <div className="flex gap-2 mt-2">
                    {forecast.naicsCode && (
                      <span className="px-2 py-1 bg-slate-700 text-slate-300 text-xs rounded border border-slate-600">
                        NAICS: {forecast.naicsCode}
                      </span>
                    )}
                    {forecast.setAside && (
                      <span className="px-2 py-1 bg-emerald-500/20 text-emerald-400 text-xs rounded border border-emerald-500/30">
                        {forecast.setAside}
                      </span>
                    )}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      ) : (
        <div className="text-center py-8 text-slate-400">
          <p className="mb-2">No forecasts available at this time.</p>
          <p className="text-sm">Check the command forecast websites above for the latest opportunities.</p>
        </div>
      )}

      <div className="bg-slate-700/50 border border-slate-600 rounded-lg p-6">
        <h3 className="text-lg font-bold text-slate-100 mb-3">Recommendations</h3>
        <ul className="space-y-2">
          {data.recommendations.map((rec: string, idx: number) => (
            <li key={idx} className="flex items-start">
              <span className="text-orange-400 mr-2">✓</span>
              <span className="text-slate-300">{rec}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

interface IDVContract {
  awardId: string;
  recipientName: string;
  recipientUei: string;
  awardAmount: number;
  description: string;
  startDate: string;
  endDate: string;
  agency: string;
  subAgency: string;
  naicsCode: string;
  naicsDescription: string;
  recipientState: string;
  popState: string;
  generatedId: string;
  usaSpendingUrl: string;
}

interface SBLOContact {
  sbloName: string | null;
  email: string | null;
  phone: string | null;
  supplierPortal: string | null;
}


function IDVContractsReport({ data, inputs }: { data: any; inputs: CoreInputs }) {
  const [sbloLookup, setSbloLookup] = useState<Record<string, SBLOContact>>({});

  // Load prime contractors database for SBLO lookup
  useEffect(() => {
    async function loadPrimeContractors() {
      try {
        const primeDB = await import('@/data/prime-contractors-database.json');
        const lookup: Record<string, SBLOContact> = {};

        primeDB.primes.forEach((prime: any) => {
          const normalizedName = prime.name?.toUpperCase().trim();
          if (normalizedName) {
            lookup[normalizedName] = {
              sbloName: prime.sbloName,
              email: prime.email,
              phone: prime.phone,
              supplierPortal: prime.supplierPortal
            };
          }
        });

        setSbloLookup(lookup);
      } catch (err) {
        console.error('Failed to load prime contractors database:', err);
      }
    }

    loadPrimeContractors();
  }, []);

  // Function to find SBLO contact by company name
  function findSBLOContact(recipientName: string): SBLOContact | null {
    if (!recipientName) return null;

    const normalizedSearch = recipientName.toUpperCase().trim();

    if (sbloLookup[normalizedSearch]) {
      return sbloLookup[normalizedSearch];
    }

    for (const [name, contact] of Object.entries(sbloLookup)) {
      if (name.includes(normalizedSearch) || normalizedSearch.includes(name)) {
        return contact;
      }
    }

    const searchWords = normalizedSearch.split(/\s+/).filter(w => w.length > 3);
    for (const [name, contact] of Object.entries(sbloLookup)) {
      for (const word of searchWords) {
        if (name.includes(word)) {
          return contact;
        }
      }
    }

    return null;
  }

  const idvContracts: IDVContract[] = data?.contracts || [];
  const totalValue = data?.summary?.totalValue || 0;
  const uniquePrimes = data?.summary?.uniquePrimes || 0;
  const idvPagination = usePagination(idvContracts, 10);

  return (
    <div className="space-y-6">
      {/* Premium badge */}
      <div className="flex items-center justify-between">
        <PremiumExclusiveBadge />
        <span className="text-slate-500 text-sm">Full access to IDV contract intelligence</span>
      </div>

      {/* Info Banner */}
      <div className="bg-gradient-to-br from-amber-500/10 via-emerald-500/10 to-amber-500/10 border border-amber-500/30 rounded-xl p-5">
        <h3 className="text-lg font-bold text-amber-300 mb-2 flex items-center gap-2">
          <span>📋</span> Why IDV Contracts Matter
        </h3>
        <p className="text-sm text-emerald-400">
          IDV (Indefinite Delivery Vehicle) contracts are pre-competed vehicles where prime contractors have already won.
          Instead of bidding on new opportunities, you can partner with these primes as a subcontractor.
          This is often the <strong className="text-emerald-300">fastest path to federal revenue</strong> for small businesses.
        </p>
      </div>

      {/* Stats Bar */}
      {idvContracts.length > 0 && (
        <div className="grid grid-cols-3 gap-4">
          <div className="bg-gradient-to-br from-indigo-500/20 to-purple-500/20 border border-indigo-500/30 rounded-xl p-4 text-center">
            <p className="text-2xl font-bold text-indigo-300">{idvContracts.length}</p>
            <p className="text-sm text-indigo-400">IDV Contracts</p>
          </div>
          <div className="bg-gradient-to-br from-indigo-500/20 to-purple-500/20 border border-indigo-500/30 rounded-xl p-4 text-center">
            <p className="text-2xl font-bold text-indigo-300">{formatCurrency(totalValue)}</p>
            <p className="text-sm text-indigo-400">Total Value</p>
          </div>
          <div className="bg-gradient-to-br from-indigo-500/20 to-purple-500/20 border border-indigo-500/30 rounded-xl p-4 text-center">
            <p className="text-2xl font-bold text-indigo-300">{uniquePrimes}</p>
            <p className="text-sm text-indigo-400">Prime Contractors</p>
          </div>
        </div>
      )}

      {/* IDV Contracts List */}
      {idvContracts.length > 0 && (
        <div>
          <h3 className="text-lg font-bold text-slate-100 mb-4">Active IDV Contracts</h3>
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {idvPagination.currentItems.map((contract: IDVContract, idx: number) => {
              const sbloContact = findSBLOContact(contract.recipientName);
              const hasContactInfo = sbloContact && (sbloContact.email || sbloContact.phone || sbloContact.sbloName);

              return (
                <div key={idx} className="bg-slate-800 border border-slate-700 rounded-xl p-5 hover:border-slate-600 transition-all card-hover">
                  {/* Header Row */}
                  <div className="flex justify-between items-start mb-3">
                    <div className="flex-1">
                      <p className="text-sm text-slate-400 line-clamp-2 mb-2">
                        {contract.description || 'IDV Contract'}
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {contract.naicsCode && (
                          <span className="px-2 py-1 bg-gradient-to-r from-purple-500 to-indigo-500 text-white text-xs font-semibold rounded">
                            {contract.naicsCode}
                          </span>
                        )}
                        <span className="px-2 py-1 bg-slate-700 text-slate-300 text-xs rounded border border-slate-600">
                          {contract.subAgency || contract.agency}
                        </span>
                        {hasContactInfo && (
                          <span className="px-2 py-1 bg-emerald-500/20 text-emerald-400 text-xs font-semibold rounded border border-emerald-500/30">
                            SBLO Contact Available
                          </span>
                        )}
                      </div>
                    </div>
                    <span className="px-3 py-1 bg-gradient-to-r from-purple-600 to-indigo-600 text-white text-xs font-bold rounded ml-2">
                      IDV
                    </span>
                  </div>

                  {/* Prime Contractor Box */}
                  <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-lg p-4 mb-4">
                    <p className="text-xs font-semibold text-emerald-400 uppercase tracking-wider mb-1">PRIME CONTRACTOR</p>
                    <p className="font-bold text-slate-100">{contract.recipientName}</p>
                    <p className="text-sm text-slate-400">
                      {contract.recipientState && `${contract.recipientState}`}
                      {contract.recipientUei && ` | UEI: ${contract.recipientUei}`}
                    </p>
                  </div>

                  {/* SBLO Contact Info */}
                  {hasContactInfo && (
                    <div className="bg-indigo-500/10 border border-indigo-500/30 rounded-lg p-4 mb-4">
                      <p className="text-xs font-semibold text-indigo-400 uppercase tracking-wider mb-2">SBLO CONTACT</p>
                      {sbloContact.sbloName && (
                        <p className="text-sm text-slate-100 font-medium">{sbloContact.sbloName}</p>
                      )}
                      {sbloContact.email && (
                        <p className="text-sm">
                          <a href={`mailto:${sbloContact.email}`} className="text-indigo-400 hover:underline">
                            {sbloContact.email}
                          </a>
                        </p>
                      )}
                      {sbloContact.phone && (
                        <p className="text-sm">
                          <a href={`tel:${sbloContact.phone}`} className="text-emerald-400 hover:underline">
                            {sbloContact.phone}
                          </a>
                        </p>
                      )}
                      {sbloContact.supplierPortal && (
                        <p className="text-sm mt-2">
                          <a href={sbloContact.supplierPortal} target="_blank" rel="noopener noreferrer" className="text-blue-400 hover:underline">
                            Supplier Portal →
                          </a>
                        </p>
                      )}
                    </div>
                  )}

                  {/* Info Grid */}
                  <div className="grid grid-cols-2 gap-3 mb-4 text-sm">
                    <div>
                      <p className="text-xs text-slate-500 uppercase">Contract Value</p>
                      <p className="font-bold text-indigo-400">{formatCurrency(contract.awardAmount)}</p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500 uppercase">End Date</p>
                      <p className="text-slate-200">{contract.endDate || 'N/A'}</p>
                    </div>
                  </div>

                  {/* Contract ID */}
                  <div className="mb-4">
                    <p className="text-xs text-slate-500 uppercase">Award ID</p>
                    <p className="text-sm text-slate-300 font-mono">{contract.awardId}</p>
                  </div>

                  {/* Action Link */}
                  <a
                    href={contract.usaSpendingUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-block px-4 py-2 bg-indigo-500/20 border border-indigo-500/30 text-indigo-400 text-sm font-medium rounded-lg hover:bg-indigo-500/30 transition-colors"
                  >
                    View on USAspending.gov →
                  </a>
                </div>
              );
            })}
          </div>
          <LoadMoreButton
            showingCount={idvPagination.showingCount}
            totalItems={idvPagination.totalItems}
            hasMore={idvPagination.hasMore}
            onLoadMore={idvPagination.showMore}
            onShowAll={idvPagination.showAll}
            label="contracts"
          />
        </div>
      )}

      {/* Empty State */}
      {idvContracts.length === 0 && (
        <div className="text-center py-12 text-slate-400 bg-slate-700/50 border border-slate-600 rounded-xl">
          <p className="mb-2 text-lg font-semibold text-slate-300">No IDV contracts found</p>
          <p className="text-sm">No IDV contracts found for {inputs.naicsCode ? `NAICS code ${inputs.naicsCode}` : inputs.pscCode ? `PSC code ${inputs.pscCode}` : 'your criteria'}</p>
        </div>
      )}

      {/* Recommendations */}
      <div className="bg-slate-700/50 border border-slate-600 rounded-lg p-6">
        <h3 className="text-lg font-bold text-slate-100 mb-3">IDV Subcontracting Strategy</h3>
        <ul className="space-y-2">
          {(data?.recommendations || [
            'Contact the SBLO (Small Business Liaison Officer) at each prime contractor',
            'Focus on IDVs with 1-2 years remaining - they need to meet subcontracting goals',
            'Register in prime contractor supplier portals (many have them)',
            'Prepare a strong capability statement highlighting your certifications',
            'Large primes are required to subcontract with small businesses - use this leverage',
          ]).map((rec: string, idx: number) => (
            <li key={idx} className="flex items-start">
              <span className="text-indigo-400 mr-2">✓</span>
              <span className="text-slate-300">{rec}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function OSBPContactsReport({ data }: { data: any }) {
  // Filter agencies that have OSBP contacts
  const agenciesWithOSBP = data.agencies.filter((agency: any) => agency.osbp);

  // Build unique OSBP contacts grouped by email, with list of offices they cover
  interface OSBPEntry {
    osbp: any;
    subAgency: string;
    parentAgency: string;
    website: string | null;
    forecastUrl: string | null;
    samForecastUrl: string | null;
    command: string | null;
    offices: Array<{ name: string; spending: number; contractCount: number }>;
  }

  const uniqueOSBPs = new Map<string, OSBPEntry>();

  agenciesWithOSBP.forEach((agency: any) => {
    const email = agency.osbp?.email || 'unknown';

    if (!uniqueOSBPs.has(email)) {
      // Determine the correct subAgency based on the OSBP name/email, not the agency
      // This ensures Navy OSBP is grouped under Navy, not wherever the first agency happened to be
      let osbpSubAgency = agency.subAgency || agency.parentAgency;

      // Check if OSBP email indicates the true parent agency
      const osbpEmail = agency.osbp?.email?.toLowerCase() || '';
      const osbpName = agency.osbp?.name?.toLowerCase() || '';

      if (osbpEmail.includes('navy') || osbpName.includes('navy')) {
        osbpSubAgency = 'Department of the Navy';
      } else if (osbpEmail.includes('army') || osbpName.includes('army')) {
        osbpSubAgency = 'Department of the Army';
      } else if (osbpEmail.includes('.af.') || osbpName.includes('air force')) {
        osbpSubAgency = 'Department of the Air Force';
      } else if (osbpEmail.includes('epa.gov') || osbpName.includes('epa')) {
        osbpSubAgency = 'Environmental Protection Agency';
      } else if (osbpEmail.includes('va.gov') || osbpName.includes('veterans')) {
        osbpSubAgency = 'Department of Veterans Affairs';
      } else if (osbpEmail.includes('gsa.gov') || osbpName.includes('general services')) {
        osbpSubAgency = 'General Services Administration';
      } else if (osbpEmail.includes('dhs.gov') || osbpName.includes('homeland')) {
        osbpSubAgency = 'Department of Homeland Security';
      } else if (osbpEmail.includes('doj.gov') || osbpName.includes('justice')) {
        osbpSubAgency = 'Department of Justice';
      } else if (osbpEmail.includes('commerce.gov') || osbpName.includes('commerce')) {
        osbpSubAgency = 'Department of Commerce';
      } else if (osbpEmail.includes('interior.gov') || osbpName.includes('interior')) {
        osbpSubAgency = 'Department of the Interior';
      }

      uniqueOSBPs.set(email, {
        osbp: agency.osbp,
        subAgency: osbpSubAgency,
        parentAgency: agency.parentAgency,
        website: agency.website,
        forecastUrl: agency.forecastUrl,
        samForecastUrl: agency.samForecastUrl,
        command: agency.command,
        offices: [],
      });
    }

    // Add this office to the list
    const entry = uniqueOSBPs.get(email)!;
    entry.offices.push({
      name: agency.contractingOffice || agency.name,
      spending: agency.spending || 0,
      contractCount: agency.contractCount || 0,
    });
  });

  // Convert to array and sort by total spending across offices
  const osbpList = Array.from(uniqueOSBPs.values())
    .map(entry => ({
      ...entry,
      totalSpending: entry.offices.reduce((sum, o) => sum + o.spending, 0),
      totalContracts: entry.offices.reduce((sum, o) => sum + o.contractCount, 0),
    }))
    .sort((a, b) => b.totalSpending - a.totalSpending);

  // Group by subAgency for display
  const groupedBySubAgency = osbpList.reduce((acc: Record<string, typeof osbpList>, entry) => {
    const key = entry.subAgency || entry.parentAgency || 'Other';
    if (!acc[key]) {
      acc[key] = [];
    }
    acc[key].push(entry);
    return acc;
  }, {});

  const subAgencies = Object.keys(groupedBySubAgency).sort();
  const totalContacts = osbpList.length;
  const totalOffices = osbpList.reduce((sum, e) => sum + e.offices.length, 0);

  return (
    <div className="space-y-6">
      {/* Executive Summary */}
      <div className="bg-blue-500/10 border border-blue-500/30 rounded-lg p-6">
        <h3 className="text-xl font-bold text-blue-300 mb-4">Office of Small Business Programs (OSBP) Contacts</h3>
        <p className="text-blue-400 mb-4">
          Direct contacts for small business programs at your selected agencies. These offices help small businesses
          navigate federal contracting and can provide guidance on upcoming opportunities.
        </p>
        <div className="grid grid-cols-3 gap-4">
          <div>
            <p className="text-sm text-blue-400">Unique OSBP Contacts</p>
            <p className="text-2xl font-bold text-blue-300">{totalContacts}</p>
          </div>
          <div>
            <p className="text-sm text-blue-400">Sub-Agencies / Branches</p>
            <p className="text-2xl font-bold text-blue-300">{subAgencies.length}</p>
          </div>
          <div>
            <p className="text-sm text-blue-400">Contracting Offices Covered</p>
            <p className="text-2xl font-bold text-blue-300">{totalOffices}</p>
          </div>
        </div>
      </div>

      {/* OSBP Contacts by Sub-Agency */}
      <div>
        <h3 className="text-lg font-bold text-slate-100 mb-4">OSBP Contacts by Sub-Agency</h3>

        {totalContacts === 0 ? (
          <div className="bg-slate-700/50 border border-slate-600 rounded-lg p-8 text-center">
            <p className="text-slate-400">No OSBP contact information available for the selected agencies.</p>
            <p className="text-sm text-slate-500 mt-2">
              Try searching for DoD commands or major civilian agencies to find OSBP contacts.
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            {subAgencies.map((subAgencyName, subIdx) => {
              const entries = groupedBySubAgency[subAgencyName];
              const totalAgencySpending = entries.reduce((sum, e) => sum + e.totalSpending, 0);

              return (
                <div key={subIdx} className="border border-slate-700 rounded-lg overflow-hidden">
                  {/* Sub-Agency Header */}
                  <div className="bg-slate-700/50 px-4 py-3 border-b border-slate-700">
                    <div className="flex justify-between items-center">
                      <h4 className="font-bold text-slate-100">{subAgencyName}</h4>
                      <div className="flex gap-4 text-sm text-slate-400">
                        <span>{entries.length} OSBP contact{entries.length !== 1 ? 's' : ''}</span>
                        <span>{formatCurrency(totalAgencySpending)} total spending</span>
                      </div>
                    </div>
                  </div>

                  {/* OSBP Contacts for this sub-agency */}
                  <div className="divide-y divide-slate-700">
                    {entries.map((entry, idx: number) => (
                      <div key={idx} className="p-4 hover:bg-slate-700/50">
                        <div className="flex justify-between items-start mb-3">
                          <div>
                            <p className="font-semibold text-slate-100">
                              {entry.command || entry.osbp?.name || entry.subAgency}
                            </p>
                            {entry.osbp?.name && entry.command && (
                              <p className="text-sm text-slate-400">{entry.osbp.name}</p>
                            )}
                          </div>
                          <div className="flex gap-2">
                            {entry.website && (
                              <a
                                href={entry.website}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-blue-400 hover:text-blue-300 text-sm"
                              >
                                🌐 Website
                              </a>
                            )}
                          </div>
                        </div>

                        <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-sm">
                          {entry.osbp?.director && (
                            <div className="flex items-center">
                              <span className="text-slate-500 w-20">Director:</span>
                              <span className="font-medium text-slate-200">{entry.osbp.director}</span>
                            </div>
                          )}
                          {entry.osbp?.phone && (
                            <div className="flex items-center">
                              <span className="text-slate-500 w-20">Phone:</span>
                              <a href={`tel:${entry.osbp.phone}`} className="font-medium text-blue-400 hover:text-blue-300">
                                {entry.osbp.phone}
                              </a>
                            </div>
                          )}
                          {entry.osbp?.email && (
                            <div className="flex items-center">
                              <span className="text-slate-500 w-20">Email:</span>
                              <a href={`mailto:${entry.osbp.email}`} className="font-medium text-blue-400 hover:text-blue-300">
                                {entry.osbp.email}
                              </a>
                            </div>
                          )}
                          {entry.osbp?.address && (
                            <div className="flex items-start">
                              <span className="text-slate-500 w-20">Address:</span>
                              <span className="text-slate-300">{entry.osbp.address}</span>
                            </div>
                          )}
                        </div>

                        {/* Contracting Offices Covered */}
                        {entry.offices.length > 0 && (
                          <div className="mt-3 pt-3 border-t border-slate-700">
                            <p className="text-xs text-slate-500 mb-2">
                              Covers {entry.offices.length} contracting office{entry.offices.length !== 1 ? 's' : ''}
                              ({formatCurrency(entry.totalSpending)} spending, {entry.totalContracts} contracts):
                            </p>
                            <div className="flex flex-wrap gap-1">
                              {entry.offices.slice(0, 10).map((office, oIdx) => (
                                <span
                                  key={oIdx}
                                  className="text-xs px-2 py-1 bg-slate-700 text-slate-300 rounded border border-slate-600"
                                  title={`${formatCurrency(office.spending)} - ${office.contractCount} contracts`}
                                >
                                  {office.name.length > 40 ? office.name.substring(0, 40) + '...' : office.name}
                                </span>
                              ))}
                              {entry.offices.length > 10 && (
                                <span className="text-xs px-2 py-1 bg-slate-600 text-slate-400 rounded border border-slate-500">
                                  +{entry.offices.length - 10} more
                                </span>
                              )}
                            </div>
                          </div>
                        )}

                        {/* Forecast URLs */}
                        {(entry.forecastUrl || entry.samForecastUrl) && (
                          <div className="mt-3 pt-3 border-t border-slate-700 flex gap-3">
                            {entry.forecastUrl && (
                              <a
                                href={entry.forecastUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-xs px-3 py-1 bg-emerald-500/20 text-emerald-400 rounded-full hover:bg-emerald-500/30 border border-emerald-500/30"
                              >
                                📋 Agency Forecast
                              </a>
                            )}
                            {entry.samForecastUrl && (
                              <a
                                href={entry.samForecastUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="text-xs px-3 py-1 bg-purple-500/20 text-purple-400 rounded-full hover:bg-purple-500/30 border border-purple-500/30"
                              >
                                🔍 SAM.gov Search
                              </a>
                            )}
                          </div>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Tips for Contacting OSBP */}
      <div className="bg-emerald-500/10 border border-emerald-500/30 rounded-lg p-6">
        <h3 className="text-lg font-bold text-emerald-300 mb-3">Tips for Contacting OSBP Offices</h3>
        <ul className="space-y-2">
          <li className="flex items-start">
            <span className="text-emerald-400 mr-2">✓</span>
            <span className="text-emerald-200">Introduce your company and specific capabilities relevant to the agency&apos;s mission</span>
          </li>
          <li className="flex items-start">
            <span className="text-emerald-400 mr-2">✓</span>
            <span className="text-emerald-200">Ask about upcoming vendor outreach events and industry days</span>
          </li>
          <li className="flex items-start">
            <span className="text-emerald-400 mr-2">✓</span>
            <span className="text-emerald-200">Request information about subcontracting opportunities with prime contractors</span>
          </li>
          <li className="flex items-start">
            <span className="text-emerald-400 mr-2">✓</span>
            <span className="text-emerald-200">Inquire about mentor-protégé programs and set-aside opportunities</span>
          </li>
          <li className="flex items-start">
            <span className="text-emerald-400 mr-2">✓</span>
            <span className="text-emerald-200">Ask about the agency&apos;s procurement forecast for your NAICS code</span>
          </li>
        </ul>
      </div>
    </div>
  );
}

export function shouldShowBusinessTypeSetAsideClaim(
  inputs: Pick<CoreInputs, 'businessType'>,
  setAsideCount: number,
): boolean {
  return Boolean(inputs.businessType && inputs.businessType.trim()) && setAsideCount > 0;
}

function DecemberSpendReport({ data, inputs }: { data: any; inputs: CoreInputs }) {
  // State for LIVE SAM.gov opportunities
  const [liveOpps, setLiveOpps] = useState<LiveOpportunity[]>([]);
  const [liveStats, setLiveStats] = useState<LiveOpportunitiesStats>({ total: 0, urgent: 0, dueThisWeek: 0, setAsides: 0 });
  const [loadingLive, setLoadingLive] = useState(true);
  const [liveError, setLiveError] = useState<string | null>(null);
  const livePagination = usePagination(liveOpps, 10);

  // State for Historical Context Modal
  const [selectedOpp, setSelectedOpp] = useState<LiveOpportunity | null>(null);
  const [historicalData, setHistoricalData] = useState<HistoricalContextResponse | null>(null);
  const [loadingHistorical, setLoadingHistorical] = useState(false);

  // Dynamic month/quarter labels
  const now = new Date();
  const currentMonth = now.toLocaleString('default', { month: 'long' });
  const fiscalQuarter = now.getMonth() >= 9 ? 'Q1' : now.getMonth() >= 6 ? 'Q4' : now.getMonth() >= 3 ? 'Q3' : 'Q2';
  const spendLabel = `${fiscalQuarter} Spend`;

  // Fetch LIVE opportunities from SAM.gov on mount
  useEffect(() => {
    async function loadLiveOpportunities() {
      setLoadingLive(true);
      setLiveError(null);
      const result = await fetchLiveOpportunities(inputs);
      if (result.success) {
        setLiveOpps(result.opportunities);
        setLiveStats(result.stats);
      } else {
        setLiveError(result.error || 'Failed to load opportunities');
        setLiveOpps([]);
      }
      setLoadingLive(false);
    }
    loadLiveOpportunities();
  }, [inputs]);

  // Handler to open historical context modal
  const handleViewHistory = async (opp: LiveOpportunity) => {
    setSelectedOpp(opp);
    setLoadingHistorical(true);
    setHistoricalData(null);

    const result = await fetchHistoricalContext(opp);
    setHistoricalData(result);
    setLoadingHistorical(false);
  };

  // Close modal
  const closeHistoricalModal = () => {
    setSelectedOpp(null);
    setHistoricalData(null);
  };

  return (
    <div className="space-y-6">
      {/* Premium badge */}
      <div className="flex items-center justify-between">
        <PremiumExclusiveBadge />
        <span className="text-slate-500 text-sm">Full access to similar awards intelligence</span>
      </div>

      {/* Executive Summary */}
      <div className="bg-gradient-to-br from-amber-500/10 via-orange-500/10 to-amber-500/10 border border-amber-500/30 rounded-xl p-6">
        <h3 className="text-xl font-bold text-amber-300 mb-4 flex items-center gap-2">
          <span>📊</span> Executive Summary
        </h3>
        <div className="grid grid-cols-4 gap-4">
          <div className="bg-slate-800/50 rounded-lg p-3">
            <p className="text-sm text-amber-400">Active Opportunities</p>
            <p className="text-2xl font-bold text-amber-300">{liveStats.total}</p>
          </div>
          <div className="bg-slate-800/50 rounded-lg p-3">
            <p className="text-sm text-red-400">Urgent (3 days)</p>
            <p className="text-2xl font-bold text-red-400">{liveStats.urgent}</p>
          </div>
          <div className="bg-slate-800/50 rounded-lg p-3">
            <p className="text-sm text-amber-400">Due This Week</p>
            <p className="text-2xl font-bold text-amber-300">{liveStats.dueThisWeek}</p>
          </div>
          <div className="bg-slate-800/50 rounded-lg p-3">
            <p className="text-sm text-emerald-400">Set-Asides</p>
            <p className="text-2xl font-bold text-emerald-300">{liveStats.setAsides}</p>
          </div>
        </div>
      </div>

      {/* Live Opportunities from SAM.gov */}
      <div className="bg-emerald-500/10 border-2 border-emerald-500/50 rounded-xl p-6">
        <div className="flex items-center justify-between mb-4">
          <h3 className="text-xl font-bold text-emerald-300">🎯 {currentMonth} Active Opportunities</h3>
          <div className="flex items-center gap-2">
            <span className="px-2 py-1 bg-blue-600 text-white text-xs font-bold rounded">
              LIVE FROM SAM.GOV
            </span>
            <span className="px-3 py-1 bg-emerald-500 text-white text-sm font-bold rounded-full">
              {liveOpps.length} ACTIVE
            </span>
          </div>
        </div>
        <p className="text-sm text-emerald-400 mb-4">
          Live solicitations matching your {inputs.naicsCode ? `NAICS code (${inputs.naicsCode})` : inputs.pscCode ? `PSC code (${inputs.pscCode})` : 'search criteria'}{inputs.businessType ? ` with ${inputs.businessType} set-asides` : ''}
        </p>

        {loadingLive ? (
          <div className="flex items-center justify-center py-8">
            <svg className="animate-spin h-8 w-8 text-emerald-400" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
              <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
              <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
            </svg>
            <span className="ml-3 text-emerald-400 font-semibold">Fetching live opportunities from SAM.gov...</span>
          </div>
        ) : liveError ? (
          <div className="text-center py-8 text-red-400">
            <p className="font-semibold">Failed to load opportunities</p>
            <p className="text-sm mt-2 text-slate-400">{liveError}</p>
          </div>
        ) : liveOpps.length > 0 ? (
          <div className="space-y-3">
            {livePagination.currentItems.map((opp: LiveOpportunity, idx: number) => {
              const urgencyBadge = getLiveUrgencyBadge(opp);
              const deadlineText = formatDeadline(opp.responseDeadline, opp.daysUntilDeadline);

              return (
                <div
                  key={opp.id || idx}
                  className="bg-slate-800 border border-emerald-500/30 rounded-lg p-4 hover:border-emerald-500/50 transition-all card-hover"
                >
                  <div className="flex justify-between items-start mb-3">
                    <div className="flex-1">
                      <div className="flex items-center gap-2 mb-1 flex-wrap">
                        <span className={`px-3 py-1 text-xs font-bold rounded ${urgencyBadge.bgClass} ${urgencyBadge.textClass}`}>
                          {urgencyBadge.text}
                        </span>
                        {opp.daysUntilDeadline !== null && opp.daysUntilDeadline >= 0 && (
                          <span className={`text-xs ${opp.daysUntilDeadline <= 3 ? 'text-red-400 font-bold' : 'text-slate-400'}`}>
                            {opp.daysUntilDeadline === 0 ? 'Due today!' : opp.daysUntilDeadline === 1 ? 'Due tomorrow!' : `${opp.daysUntilDeadline} days left`}
                          </span>
                        )}
                        {opp.setAside && (
                          <span className="px-2 py-1 bg-purple-500/20 text-purple-400 text-xs font-bold rounded border border-purple-500/30">
                            {opp.setAside}
                          </span>
                        )}
                        <span className="px-2 py-1 bg-slate-700 text-slate-300 text-xs rounded">
                          {opp.noticeType || 'Solicitation'}
                        </span>
                      </div>
                      <h4 className="font-bold text-slate-100 text-base mb-1">{opp.title}</h4>
                      <p className="text-sm text-slate-400 mb-2">
                        <strong className="text-slate-300">Agency:</strong> {opp.agency}
                        {opp.office && <> | <strong className="text-slate-300">Office:</strong> {opp.office}</>}
                        {opp.naics && <> | <strong className="text-slate-300">NAICS:</strong> {opp.naics}</>}
                      </p>
                    </div>
                  </div>

                  <div className="space-y-2">
                    <p className="text-sm text-slate-300">
                      <strong className={opp.daysUntilDeadline !== null && opp.daysUntilDeadline <= 7 ? 'text-red-400' : 'text-amber-400'}>Response Deadline:</strong>{' '}
                      <span className={opp.daysUntilDeadline !== null && opp.daysUntilDeadline <= 3 ? 'text-red-400 font-bold' : ''}>{deadlineText}</span>
                    </p>
                    {opp.postedDate && (
                      <p className="text-sm text-slate-400">
                        <strong>Posted:</strong> {new Date(opp.postedDate).toLocaleDateString()}
                      </p>
                    )}
                    {opp.setAsideDescription && (
                      <p className="text-sm text-emerald-400">
                        <strong>Set-Aside:</strong> {opp.setAsideDescription}
                      </p>
                    )}
                    {opp.description && (
                      <p className="text-sm text-slate-300 line-clamp-2">
                        <strong>Description:</strong> {opp.description.slice(0, 200)}{opp.description.length > 200 ? '...' : ''}
                      </p>
                    )}
                    <div className="flex items-center gap-3 pt-2 flex-wrap">
                      <a
                        href={opp.uiLink}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-sm text-blue-400 hover:text-blue-300 font-semibold"
                      >
                        📄 View on SAM.gov →
                      </a>
                      <button
                        onClick={() => handleViewHistory(opp)}
                        className="inline-flex items-center gap-1 text-sm text-purple-400 hover:text-purple-300 font-semibold bg-purple-500/10 px-2 py-1 rounded border border-purple-500/30 hover:bg-purple-500/20 transition-colors"
                      >
                        📊 View History & Incumbents
                      </button>
                      {opp.daysUntilDeadline !== null && opp.daysUntilDeadline <= 7 && (
                        <span className="text-xs text-red-400 font-semibold animate-pulse">
                          ⚠️ Respond soon!
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
            <LoadMoreButton
              showingCount={livePagination.showingCount}
              totalItems={livePagination.totalItems}
              hasMore={livePagination.hasMore}
              onLoadMore={livePagination.showMore}
              onShowAll={livePagination.showAll}
              label="opportunities"
            />
          </div>
        ) : (
          <div className="text-center py-8 text-slate-400">
            <p>No active opportunities found for your criteria.</p>
            <p className="text-sm mt-2">Try a broader NAICS code or remove set-aside filters.</p>
          </div>
        )}
      </div>

      {/* Similar Awards */}
      <div>
        <h3 className="text-lg font-bold text-slate-100 mb-4">📊 {inputs.naicsCode ? 'Similar Awards in Your NAICS' : 'Similar Awards'}</h3>
        <div className="space-y-3">
          {data.opportunities.map((opp: any, idx: number) => (
            <div key={idx} className="border border-slate-700 rounded-lg p-4 hover:bg-slate-700/50">
              <div className="flex justify-between items-start mb-2">
                <div>
                  <p className="font-semibold text-slate-100">{opp.agency}</p>
                  {opp.program && <p className="text-sm text-slate-400">{opp.program}</p>}
                </div>
                <div className="text-right">
                  <p className="font-semibold text-emerald-400">
                    {formatCurrency(opp.estimatedQ4Spend)}
                  </p>
                  <span className={`px-2 py-1 text-xs font-semibold rounded ${
                    opp.urgencyLevel === 'high'
                      ? 'bg-red-500/20 text-red-400 border border-red-500/30'
                      : opp.urgencyLevel === 'medium'
                      ? 'bg-amber-500/20 text-amber-400 border border-amber-500/30'
                      : 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                  }`}>
                    {opp.urgencyLevel.toUpperCase()}
                  </span>
                </div>
              </div>
              <p className="text-sm text-blue-400 mb-2"><strong>Quick Win Strategy:</strong> {opp.quickWinStrategy}</p>
              {opp.primeContractor && (
                <p className="text-sm text-slate-300 mb-1"><strong>Prime:</strong> {opp.primeContractor}</p>
              )}
              {opp.hotNaics && (
                <p className="text-sm text-slate-300 mb-1"><strong>Hot NAICS:</strong> {opp.hotNaics}</p>
              )}
              {opp.sbloContact && (
                <p className="text-sm text-emerald-400">
                  <strong>Office of Small Business Contact:</strong> {opp.sbloContact.name} - {opp.sbloContact.email}
                </p>
              )}
              <a
                href={`https://sam.gov/search/?index=opp&page=1&sort=-modifiedDate&sfm%5Bstatus%5D%5Bis_active%5D=true&keywords=${encodeURIComponent(opp.agency || '')}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-block mt-2 text-sm text-blue-400 hover:text-blue-300 font-semibold"
              >
                🔍 Search SAM.gov for {opp.agency} opportunities →
              </a>
            </div>
          ))}
        </div>
      </div>

      {/* Recommendations */}
      <div className="bg-slate-700/50 border border-slate-600 rounded-lg p-6">
        <h3 className="text-lg font-bold text-slate-100 mb-3">Recommendations</h3>
        <ul className="space-y-2">
          {liveStats.urgent > 0 && (
            <li className="flex items-start">
              <span className="text-red-400 mr-2">⚠️</span>
              <span className="text-slate-300">
                <strong className="text-red-400">URGENT:</strong> {liveStats.urgent} opportunities closing within 3 days - respond immediately!
              </span>
            </li>
          )}
          {liveStats.dueThisWeek > 0 && (
            <li className="flex items-start">
              <span className="text-amber-400 mr-2">⏰</span>
              <span className="text-slate-300">
                <strong className="text-amber-400">THIS WEEK:</strong> {liveStats.dueThisWeek} opportunities due within 7 days - prioritize capability statements
              </span>
            </li>
          )}
          {shouldShowBusinessTypeSetAsideClaim(inputs, liveStats.setAsides) && (
            <li className="flex items-start">
              <span className="text-emerald-400 mr-2">✓</span>
              <span className="text-slate-300">
                <strong className="text-emerald-400">SET-ASIDES:</strong> {liveStats.setAsides} live opportunities include a set-aside designation — review eligibility on SAM.gov
              </span>
            </li>
          )}
          {liveOpps.length > 0 && (
            <li className="flex items-start">
              <span className="text-blue-400 mr-2">📋</span>
              <span className="text-slate-300">
                Review each opportunity on SAM.gov for complete solicitation documents and requirements
              </span>
            </li>
          )}
          {data.recommendations.map((rec: string, idx: number) => (
            <li key={idx} className="flex items-start">
              <span className="text-amber-400 mr-2">✓</span>
              <span className="text-slate-300">{rec}</span>
            </li>
          ))}
        </ul>
      </div>

      {/* Historical Context Modal */}
      {selectedOpp && (
        <div className="fixed inset-0 bg-black/70 flex items-center justify-center z-50 p-4" onClick={closeHistoricalModal}>
          <div
            className="bg-slate-900 border border-purple-500/50 rounded-xl max-w-4xl w-full max-h-[90vh] overflow-y-auto"
            onClick={e => e.stopPropagation()}
          >
            {/* Modal Header */}
            <div className="sticky top-0 bg-slate-900 border-b border-slate-700 p-4 flex justify-between items-start">
              <div>
                <div className="flex items-center gap-2 mb-2">
                  <span className="px-2 py-1 bg-purple-600 text-white text-xs font-bold rounded">
                    HISTORICAL INTEL
                  </span>
                  <span className="px-2 py-1 bg-blue-600 text-white text-xs font-bold rounded">
                    NAICS {selectedOpp.naics}
                  </span>
                </div>
                <h3 className="text-lg font-bold text-white">{selectedOpp.title}</h3>
                <p className="text-sm text-slate-400">{selectedOpp.agency}</p>
              </div>
              <button
                onClick={closeHistoricalModal}
                className="text-slate-400 hover:text-white p-1"
              >
                <svg className="w-6 h-6" fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>

            {/* Modal Content */}
            <div className="p-6 space-y-6">
              {loadingHistorical ? (
                <div className="flex items-center justify-center py-12">
                  <svg className="animate-spin h-8 w-8 text-purple-400" xmlns="http://www.w3.org/2000/svg" fill="none" viewBox="0 0 24 24">
                    <circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4"></circle>
                    <path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z"></path>
                  </svg>
                  <span className="ml-3 text-purple-400 font-semibold">Analyzing historical contract data...</span>
                </div>
              ) : historicalData?.success ? (
                <>
                  {/* Summary Stats */}
                  <div className="grid grid-cols-4 gap-4">
                    <div className="bg-slate-800 rounded-lg p-4 border border-purple-500/30">
                      <p className="text-sm text-purple-400">Past Awards</p>
                      <p className="text-2xl font-bold text-white">{historicalData.historicalContext.totalPastAwards}</p>
                    </div>
                    <div className="bg-slate-800 rounded-lg p-4 border border-emerald-500/30">
                      <p className="text-sm text-emerald-400">Total Value</p>
                      <p className="text-2xl font-bold text-emerald-300">{formatHistoricalCurrency(historicalData.historicalContext.totalHistoricalValue)}</p>
                    </div>
                    <div className="bg-slate-800 rounded-lg p-4 border border-amber-500/30">
                      <p className="text-sm text-amber-400">Avg. Contract</p>
                      <p className="text-2xl font-bold text-amber-300">{formatHistoricalCurrency(historicalData.historicalContext.priceRange.average)}</p>
                    </div>
                    <div className="bg-slate-800 rounded-lg p-4 border border-blue-500/30">
                      <p className="text-sm text-blue-400">Price Range</p>
                      <p className="text-lg font-bold text-blue-300">
                        {formatHistoricalCurrency(historicalData.historicalContext.priceRange.min)} - {formatHistoricalCurrency(historicalData.historicalContext.priceRange.max)}
                      </p>
                    </div>
                  </div>

                  {/* Incumbents Section */}
                  {historicalData.historicalContext.incumbents.length > 0 && (
                    <div>
                      <h4 className="text-lg font-bold text-purple-300 mb-3 flex items-center gap-2">
                        <span>🏆</span> Top Incumbents
                      </h4>
                      <div className="space-y-2">
                        {historicalData.historicalContext.incumbents.slice(0, 5).map((inc, idx) => (
                          <div key={idx} className="bg-slate-800 rounded-lg p-3 flex justify-between items-center border border-slate-700">
                            <div className="flex items-center gap-3">
                              <span className="text-slate-500 font-mono">#{idx + 1}</span>
                              <div>
                                <p className="font-semibold text-white">{inc.name}</p>
                                <p className="text-xs text-slate-400">
                                  {inc.totalAwards} awards | Last: {new Date(inc.lastAwardDate).toLocaleDateString()}
                                </p>
                              </div>
                              {inc.isCurrentIncumbent && (
                                <span className="px-2 py-0.5 bg-emerald-500/20 text-emerald-400 text-xs font-bold rounded border border-emerald-500/30">
                                  CURRENT
                                </span>
                              )}
                            </div>
                            <div className="text-right">
                              <p className="font-bold text-emerald-400">{formatHistoricalCurrency(inc.totalValue)}</p>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Recent Awards */}
                  {historicalData.historicalContext.recentAwards.length > 0 && (
                    <div>
                      <h4 className="text-lg font-bold text-blue-300 mb-3 flex items-center gap-2">
                        <span>📋</span> Recent Similar Awards
                      </h4>
                      <div className="space-y-2 max-h-64 overflow-y-auto">
                        {historicalData.historicalContext.recentAwards.slice(0, 5).map((award, idx) => (
                          <div key={idx} className="bg-slate-800 rounded-lg p-3 border border-slate-700">
                            <div className="flex justify-between items-start mb-2">
                              <div className="flex-1 pr-4">
                                <p className="font-semibold text-white text-sm line-clamp-1">
                                  {award.description || `Contract ${award.piid || award.awardId}`}
                                </p>
                                <p className="text-xs text-slate-400">
                                  {award.awardingAgency} | {new Date(award.awardDate).toLocaleDateString()}
                                </p>
                              </div>
                              <p className="font-bold text-emerald-400 whitespace-nowrap">{formatHistoricalCurrency(award.obligatedAmount)}</p>
                            </div>
                            <div className="flex items-center gap-2 text-xs">
                              <span className="text-slate-300">
                                <strong>Winner:</strong> {award.recipient}
                              </span>
                              {award.setAside && (
                                <span className="px-1.5 py-0.5 bg-purple-500/20 text-purple-400 rounded">
                                  {award.setAside}
                                </span>
                              )}
                              {award.contractLink && (
                                <a
                                  href={award.contractLink}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-blue-400 hover:text-blue-300"
                                >
                                  View →
                                </a>
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Strategic Insights */}
                  <div className="bg-purple-500/10 border border-purple-500/30 rounded-lg p-4">
                    <h4 className="text-lg font-bold text-purple-300 mb-2">💡 Strategic Insights</h4>
                    <ul className="space-y-2 text-sm text-slate-300">
                      {historicalData.historicalContext.incumbents.length > 0 && historicalData.historicalContext.incumbents[0].isCurrentIncumbent && (
                        <li className="flex items-start gap-2">
                          <span className="text-red-400">⚠️</span>
                          <span>
                            <strong className="text-red-400">Incumbent Alert:</strong> {historicalData.historicalContext.incumbents[0].name} holds the current contract with {formatHistoricalCurrency(historicalData.historicalContext.incumbents[0].totalValue)} in awards. Consider teaming or differentiation strategy.
                          </span>
                        </li>
                      )}
                      <li className="flex items-start gap-2">
                        <span className="text-emerald-400">💰</span>
                        <span>
                          <strong className="text-emerald-400">Pricing Intel:</strong> Historical awards range from {formatHistoricalCurrency(historicalData.historicalContext.priceRange.min)} to {formatHistoricalCurrency(historicalData.historicalContext.priceRange.max)}. Price your bid competitively within this range.
                        </span>
                      </li>
                      {historicalData.historicalContext.totalPastAwards > 5 && (
                        <li className="flex items-start gap-2">
                          <span className="text-blue-400">📈</span>
                          <span>
                            <strong className="text-blue-400">Market Activity:</strong> This NAICS has {historicalData.historicalContext.totalPastAwards} historical awards, indicating active procurement.
                          </span>
                        </li>
                      )}
                    </ul>
                  </div>

                  {/* Source Footer */}
                  <p className="text-xs text-slate-500 text-center">
                    Data from USASpending.gov | Fetched {new Date(historicalData.metadata.fetchedAt).toLocaleString()}
                  </p>
                </>
              ) : (
                <div className="text-center py-8 text-slate-400">
                  <p className="font-semibold text-red-400">Unable to load historical data</p>
                  <p className="text-sm mt-2">{historicalData?.error || 'Unknown error'}</p>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function SourceFooter({ source, detail, period, url }: { source: string; detail?: string; period?: string; url?: string }) {
  return (
    <div className="mt-6 pt-4 border-t border-slate-700/50 flex items-center gap-2 text-xs text-slate-500">
      <svg className="w-3.5 h-3.5 flex-shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
      <span>
        Source: {url ? <a href={url} target="_blank" rel="noopener noreferrer" className="text-blue-400/70 hover:text-blue-400 underline underline-offset-2">{source}</a> : <span className="text-slate-400">{source}</span>}
        {detail && <span className="ml-1">— {detail}</span>}
        {period && <span className="ml-1 text-slate-600">({period})</span>}
      </span>
    </div>
  );
}

function TribalReport({ data }: { data: any }) {
  return (
    <div className="space-y-6">
      {/* Premium badge */}
      <div className="flex items-center justify-between">
        <PremiumExclusiveBadge />
        <span className="text-slate-500 text-sm">Full access to tribal contracting intelligence</span>
      </div>

      <div className="bg-gradient-to-br from-amber-500/10 via-indigo-500/10 to-amber-500/10 border border-amber-500/30 rounded-xl p-6">
        <h3 className="text-xl font-bold text-amber-300 mb-4 flex items-center gap-2">
          <span>🏛️</span> Executive Summary
        </h3>
        <div className="grid grid-cols-2 gap-4">
          <div className="bg-slate-800/50 rounded-lg p-3">
            <p className="text-sm text-indigo-400">Total Opportunities</p>
            <p className="text-2xl font-bold text-indigo-300">{data.summary.totalOpportunities}</p>
          </div>
          <div className="bg-slate-800/50 rounded-lg p-3">
            <p className="text-sm text-indigo-400">Estimated Value</p>
            <p className="text-2xl font-bold text-indigo-300">
              ${(data.summary.totalValue / 1000000).toFixed(1)}M
            </p>
          </div>
        </div>
      </div>

      <div>
        <h3 className="text-lg font-bold text-slate-100 mb-4">Suggested Tribal Businesses</h3>
        <div className="space-y-3">
          {data.suggestedTribes.map((tribe: any, idx: number) => (
            <div key={idx} className="border border-slate-700 rounded-lg p-4 hover:bg-slate-700/50">
              <div className="flex justify-between items-start mb-2">
                <p className="font-semibold text-slate-100 text-lg">{tribe.name}</p>
                <p className="text-sm text-slate-400">{tribe.region}</p>
              </div>
              {tribe.capabilities && tribe.capabilities.length > 0 && (
                <p className="text-sm text-slate-300 mb-2">
                  <strong>Capabilities:</strong> {tribe.capabilities.join(', ')}
                </p>
              )}
              {tribe.certifications && tribe.certifications.length > 0 && (
                <p className="text-sm text-emerald-400 mb-2">
                  <strong>Certifications:</strong> {tribe.certifications.join(', ')}
                </p>
              )}
              {tribe.naicsCategories && tribe.naicsCategories.length > 0 && (
                <p className="text-sm text-slate-300 mb-2">
                  <strong>NAICS:</strong> {tribe.naicsCategories.join(', ')}
                </p>
              )}
              {tribe.contactInfo && (
                <p className="text-sm text-blue-400">
                  <strong>Contact:</strong> {tribe.contactInfo.name} - {tribe.contactInfo.email}
                </p>
              )}
            </div>
          ))}
        </div>
      </div>

      {data.recommendedAgencies && data.recommendedAgencies.length > 0 && (
        <div>
          <h3 className="text-lg font-bold text-slate-100 mb-4">Recommended Agencies</h3>
          <div className="flex flex-wrap gap-2">
            {data.recommendedAgencies.map((agency: string, idx: number) => (
              <span key={idx} className="px-3 py-1 bg-indigo-500/20 text-indigo-400 rounded-full text-sm border border-indigo-500/30">
                {agency}
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="bg-slate-700/50 border border-slate-600 rounded-lg p-6">
        <h3 className="text-lg font-bold text-slate-100 mb-3">Recommendations</h3>
        <ul className="space-y-2">
          {data.recommendations.map((rec: string, idx: number) => (
            <li key={idx} className="flex items-start">
              <span className="text-indigo-400 mr-2">✓</span>
              <span className="text-slate-300">{rec}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

function PrimesReport({ data }: { data: any }) {
  return (
    <div className="space-y-6">
      <div className="bg-cyan-500/10 border border-cyan-500/30 rounded-lg p-6">
        <h3 className="text-xl font-bold text-cyan-300 mb-4">Executive Summary</h3>
        <div className="grid grid-cols-2 gap-4">
          <div>
            <p className="text-sm text-cyan-400">Suggested Primes</p>
            <p className="text-2xl font-bold text-cyan-300">{data.summary.totalPrimes}</p>
          </div>
          <div>
            <p className="text-sm text-cyan-400">Other Agencies</p>
            <p className="text-2xl font-bold text-cyan-300">{data.summary.totalOtherAgencies}</p>
          </div>
        </div>
      </div>

      <div>
        <h3 className="text-lg font-bold text-slate-100 mb-4">Prime Contractors in Your Industry</h3>
        <div className="space-y-3">
          {data.suggestedPrimes.map((prime: any, idx: number) => (
            <div key={idx} className="border border-slate-700 rounded-lg p-4 hover:bg-slate-700/50">
              <div className="flex justify-between items-start mb-2">
                <p className="font-semibold text-slate-100 text-lg">{prime.name}</p>
                <span className={`px-2 py-1 text-xs font-semibold rounded ${
                  prime.smallBusinessLevel === 'high'
                    ? 'bg-emerald-500/20 text-emerald-400 border border-emerald-500/30'
                    : prime.smallBusinessLevel === 'medium'
                    ? 'bg-amber-500/20 text-amber-400 border border-amber-500/30'
                    : 'bg-slate-700 text-slate-400 border border-slate-600'
                }`}>
                  {prime.smallBusinessLevel?.toUpperCase() || 'N/A'}
                </span>
              </div>
              <p className="text-sm text-slate-300 mb-2"><strong>Reason:</strong> {prime.reason}</p>
              {prime.subcontractingOpportunities && prime.subcontractingOpportunities.length > 0 && (
                <p className="text-sm text-blue-400 mb-2">
                  <strong>Opportunities:</strong> {prime.subcontractingOpportunities.join(', ')}
                </p>
              )}
              {prime.contractTypes && prime.contractTypes.length > 0 && (
                <p className="text-sm text-slate-300">
                  <strong>Contract Types:</strong> {prime.contractTypes.join(', ')}
                </p>
              )}
            </div>
          ))}
        </div>
      </div>

      {data.otherAgencies && data.otherAgencies.length > 0 && (
        <div>
          <h3 className="text-lg font-bold text-slate-100 mb-4">Other Agencies to Consider</h3>
          <div className="space-y-3">
            {data.otherAgencies.map((agency: any, idx: number) => (
              <div key={idx} className="border border-slate-700 rounded-lg p-4 hover:bg-slate-700/50">
                <p className="font-semibold text-slate-100 mb-2">{agency.name}</p>
                <p className="text-sm text-slate-300 mb-2"><strong>Reason:</strong> {agency.reason}</p>
                {agency.matchingPainPoints && agency.matchingPainPoints.length > 0 && (
                  <div className="text-sm text-blue-400 mb-2">
                    <strong>Matching Pain Points:</strong>
                    <ul className="list-disc list-inside mt-1">
                      {agency.matchingPainPoints.map((pp: string, ppIdx: number) => (
                        <li key={ppIdx}>{pp}</li>
                      ))}
                    </ul>
                  </div>
                )}
                <p className="text-sm text-emerald-400"><strong>Relevance:</strong> {agency.relevance}</p>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="bg-slate-700/50 border border-slate-600 rounded-lg p-6">
        <h3 className="text-lg font-bold text-slate-100 mb-3">Recommendations</h3>
        <ul className="space-y-2">
          {data.recommendations.map((rec: string, idx: number) => (
            <li key={idx} className="flex items-start">
              <span className="text-cyan-400 mr-2">✓</span>
              <span className="text-slate-300">{rec}</span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}

// Budget Checkup Tab Component
function BudgetCheckupTab({ report }: { report: ComprehensiveReport }) {
  const budgetCheckup = report.budgetCheckup;

  if (!budgetCheckup || budgetCheckup.agencyBudgets.length === 0) {
    return (
      <div className="bg-slate-800/50 rounded-xl p-8 text-center">
        <div className="text-4xl mb-4">💰</div>
        <h3 className="text-xl font-bold text-white mb-2">Budget Data Not Available</h3>
        <p className="text-slate-400 max-w-md mx-auto">
          FY2025 vs FY2026 budget comparison data has not been loaded yet.
          Budget data is populated by an admin process.
        </p>
      </div>
    );
  }

  const fmtCurrency = (value: number): string => {
    const abs = Math.abs(value);
    const sign = value < 0 ? '-' : '';
    const compact = (divisor: number, suffix: string) => `${sign}$${(abs / divisor).toFixed(1).replace(/\.0$/, '')}${suffix}`;
    if (abs >= 1_000_000_000_000) return compact(1_000_000_000_000, 'T');
    if (abs >= 1_000_000_000) return compact(1_000_000_000, 'B');
    if (abs >= 1_000_000) return `${sign}$${(abs / 1_000_000).toFixed(0)}M`;
    if (abs >= 1_000) return `${sign}$${(abs / 1_000).toFixed(0)}K`;
    return `${sign}$${abs.toFixed(0)}`;
  };

  const trendBadge = (trend: string) => {
    const config: Record<string, { bg: string; text: string; label: string }> = {
      surging: { bg: 'bg-green-500/20', text: 'text-green-400', label: 'Surging ▲▲' },
      growing: { bg: 'bg-green-500/10', text: 'text-green-300', label: 'Growing ▲' },
      stable: { bg: 'bg-amber-500/10', text: 'text-amber-400', label: 'Stable ─' },
      declining: { bg: 'bg-orange-500/10', text: 'text-orange-400', label: 'Declining ▼' },
      cut: { bg: 'bg-red-500/20', text: 'text-red-400', label: 'Cut ▼▼' },
    };
    const c = config[trend] || config.stable;
    return (
      <span className={`${c.bg} ${c.text} px-2 py-0.5 rounded-full text-xs font-medium`}>
        {c.label}
      </span>
    );
  };

  const overallPct = ((budgetCheckup.summary.overallChange - 1) * 100).toFixed(1);
  const overallPositive = Number(overallPct) >= 0;

  return (
    <div className="space-y-6">
      {/* Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="bg-slate-800 rounded-xl p-4 border border-slate-700">
          <p className="text-slate-400 text-xs uppercase tracking-wider mb-1">FY2025 Total</p>
          <p className="text-white text-xl font-bold">{fmtCurrency(budgetCheckup.summary.totalFY2025)}</p>
        </div>
        <div className="bg-slate-800 rounded-xl p-4 border border-slate-700">
          <p className="text-slate-400 text-xs uppercase tracking-wider mb-1">FY2026 Total</p>
          <p className="text-white text-xl font-bold">{fmtCurrency(budgetCheckup.summary.totalFY2026)}</p>
        </div>
        <div className="bg-slate-800 rounded-xl p-4 border border-slate-700">
          <p className="text-slate-400 text-xs uppercase tracking-wider mb-1">Overall Change</p>
          <p className={`text-xl font-bold ${overallPositive ? 'text-green-400' : 'text-red-400'}`}>
            {overallPositive ? '+' : ''}{overallPct}%
          </p>
        </div>
        <div className="bg-slate-800 rounded-xl p-4 border border-slate-700">
          <p className="text-slate-400 text-xs uppercase tracking-wider mb-1">Agencies</p>
          <p className="text-white text-xl font-bold">
            <span className="text-green-400">{budgetCheckup.summary.agenciesGrowing}</span>
            {' / '}
            <span className="text-red-400">{budgetCheckup.summary.agenciesDeclining}</span>
            <span className="text-slate-400 text-sm ml-1">up/down</span>
          </p>
        </div>
      </div>

      {/* Budget Comparison Chart */}
      <BudgetComparisonChart budgetData={budgetCheckup.agencyBudgets} maxAgencies={12} />

      {/* Winners and Losers */}
      <div className="grid md:grid-cols-2 gap-6">
        {/* Winners */}
        <div className="bg-slate-800 rounded-xl border border-slate-700 overflow-hidden">
          <div className="bg-green-900/30 px-4 py-3 border-b border-green-800/30">
            <h4 className="text-green-400 font-bold flex items-center gap-2">
              <span>▲</span> Budget Winners
            </h4>
          </div>
          <div className="divide-y divide-slate-700/50">
            {budgetCheckup.winners.slice(0, 8).map((agency, i) => {
              const pct = ((agency.change.percent - 1) * 100).toFixed(1);
              return (
                <div key={i} className="px-4 py-3 flex items-center justify-between">
                  <div className="min-w-0">
                    <p className="text-white text-sm font-medium truncate">{agency.agency}</p>
                    <p className="text-slate-400 text-xs">
                      {fmtCurrency(agency.fy2025.budgetAuthority)} → {fmtCurrency(agency.fy2026.budgetAuthority)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    <span className="text-green-400 text-sm font-medium">+{pct}%</span>
                    {trendBadge(agency.change.trend)}
                  </div>
                </div>
              );
            })}
            {budgetCheckup.winners.length === 0 && (
              <p className="px-4 py-3 text-slate-400 text-sm">No agencies with budget increases</p>
            )}
          </div>
        </div>

        {/* Losers */}
        <div className="bg-slate-800 rounded-xl border border-slate-700 overflow-hidden">
          <div className="bg-red-900/30 px-4 py-3 border-b border-red-800/30">
            <h4 className="text-red-400 font-bold flex items-center gap-2">
              <span>▼</span> Budget Losers
            </h4>
          </div>
          <div className="divide-y divide-slate-700/50">
            {budgetCheckup.losers.slice(0, 8).map((agency, i) => {
              const pct = ((1 - agency.change.percent) * 100).toFixed(1);
              return (
                <div key={i} className="px-4 py-3 flex items-center justify-between">
                  <div className="min-w-0">
                    <p className="text-white text-sm font-medium truncate">{agency.agency}</p>
                    <p className="text-slate-400 text-xs">
                      {fmtCurrency(agency.fy2025.budgetAuthority)} → {fmtCurrency(agency.fy2026.budgetAuthority)}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 flex-shrink-0">
                    <span className="text-red-400 text-sm font-medium">-{pct}%</span>
                    {trendBadge(agency.change.trend)}
                  </div>
                </div>
              );
            })}
            {budgetCheckup.losers.length === 0 && (
              <p className="px-4 py-3 text-slate-400 text-sm">No agencies with budget decreases</p>
            )}
          </div>
        </div>
      </div>

      {/* Your Agencies Section */}
      {budgetCheckup.agencyBudgets.length > 0 && (
        <div className="bg-slate-800 rounded-xl border border-slate-700 overflow-hidden">
          <div className="bg-blue-900/30 px-4 py-3 border-b border-blue-800/30">
            <h4 className="text-blue-400 font-bold">Your Selected Agencies — Budget Status</h4>
          </div>
          <div className="divide-y divide-slate-700/50">
            {budgetCheckup.agencyBudgets.map((agency, i) => {
              const pctChange = ((agency.change.percent - 1) * 100).toFixed(1);
              const isPositive = Number(pctChange) >= 0;
              return (
                <div key={i} className="px-4 py-4">
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-3">
                      <p className="text-white font-medium">{agency.agency}</p>
                      {trendBadge(agency.change.trend)}
                    </div>
                    <span className={`text-lg font-bold ${isPositive ? 'text-green-400' : 'text-red-400'}`}>
                      {isPositive ? '+' : ''}{pctChange}%
                    </span>
                  </div>
                  <div className="grid grid-cols-3 gap-4 text-sm">
                    <div>
                      <span className="text-slate-400">FY2025:</span>{' '}
                      <span className="text-slate-300">{fmtCurrency(agency.fy2025.budgetAuthority)}</span>
                    </div>
                    <div>
                      <span className="text-slate-400">FY2026:</span>{' '}
                      <span className="text-slate-300">{fmtCurrency(agency.fy2026.budgetAuthority)}</span>
                    </div>
                    <div>
                      <span className="text-slate-400">Change:</span>{' '}
                      <span className={isPositive ? 'text-green-400' : 'text-red-400'}>
                        {isPositive ? '+' : ''}{fmtCurrency(agency.change.amount)}
                      </span>
                    </div>
                  </div>
                  <p className="text-slate-400 text-xs mt-2">
                    {agency.change.trend === 'surging' || agency.change.trend === 'growing'
                      ? 'Growing budget — prioritize outreach and new solicitation tracking'
                      : agency.change.trend === 'stable'
                      ? 'Stable budget — active procurement cycle expected'
                      : 'Declining budget — focus on recompetes and cost-savings positioning'}
                  </p>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Recommendations */}
      {budgetCheckup.recommendations.length > 0 && (
        <div className="bg-slate-800 rounded-xl p-4 border border-slate-700">
          <h4 className="text-white font-bold mb-3">Recommendations</h4>
          <ul className="space-y-2">
            {budgetCheckup.recommendations.map((rec, i) => (
              <li key={i} className="text-slate-300 text-sm flex items-start gap-2">
                <span className="text-blue-400 mt-0.5">•</span>
                {rec}
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* OMB Source Disclaimer */}
      <div className="bg-slate-800/40 rounded-lg px-4 py-3 border border-slate-700/50">
        <p className="text-slate-500 text-xs leading-relaxed">
          Source:{' '}
          <a
            href="https://www.whitehouse.gov/wp-content/uploads/2025/05/Fiscal-Year-2026-Discretionary-Budget-Request.pdf"
            target="_blank"
            rel="noopener noreferrer"
            className="text-slate-400 underline hover:text-slate-300"
          >
            OMB FY2026 Discretionary Budget Request, Table 2 (May 2025)
          </a>
          . FY2025 = Enacted appropriation. FY2026 = President&apos;s discretionary request. Figures reflect discretionary budget authority only and do not include mandatory spending.
        </p>
      </div>
    </div>
  );
}

// Entry Points (Simplified Acquisition Analysis) Tab
function EntryPointsTab({ report }: { report: ComprehensiveReport }) {
  const sat = report.simplifiedAcquisition;
  const [sortCol, setSortCol] = useState<'score' | 'satPercent' | 'satContracts' | 'avgAward' | 'micro' | 'agency'>('score');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');

  if (!sat || sat.agencies.length === 0) {
    return (
      <div className="bg-slate-800/50 rounded-xl p-8 text-center">
        <p className="text-slate-400 text-lg">No simplified acquisition data available for selected agencies.</p>
        <p className="text-slate-500 text-sm mt-2">SAT metrics are computed from individual award amounts in your search results.</p>
      </div>
    );
  }

  const { summary, recommendations } = sat;

  const handleSort = (col: typeof sortCol) => {
    if (sortCol === col) {
      setSortDir(sortDir === 'desc' ? 'asc' : 'desc');
    } else {
      setSortCol(col);
      setSortDir(col === 'agency' ? 'asc' : 'desc');
    }
  };

  const sortedAgencies = [...sat.agencies].sort((a, b) => {
    let cmp = 0;
    if (sortCol === 'score') cmp = a.satFriendlinessScore - b.satFriendlinessScore;
    else if (sortCol === 'satPercent') cmp = a.satPercent - b.satPercent;
    else if (sortCol === 'satContracts') cmp = a.satContractCount - b.satContractCount;
    else if (sortCol === 'avgAward') cmp = a.avgSATAwardSize - b.avgSATAwardSize;
    else if (sortCol === 'micro') cmp = a.microContractCount - b.microContractCount;
    else if (sortCol === 'agency') cmp = a.agency.localeCompare(b.agency);
    return sortDir === 'asc' ? cmp : -cmp;
  });

  const SortHeader = ({ col, label, align = 'right' }: { col: typeof sortCol; label: string; align?: 'left' | 'right' | 'center' }) => (
    <th
      onClick={() => handleSort(col)}
      className={`px-4 py-3 text-${align} text-xs font-semibold uppercase tracking-wider cursor-pointer hover:bg-slate-800/50 transition-colors ${
        sortCol === col ? 'text-cyan-400' : 'text-slate-400'
      }`}
    >
      <div className={`inline-flex items-center gap-1 ${align === 'right' ? 'flex-row-reverse' : ''}`}>
        {label}
        {sortCol === col && <span>{sortDir === 'desc' ? '↓' : '↑'}</span>}
      </div>
    </th>
  );

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="bg-gradient-to-r from-amber-500/10 to-orange-500/10 border border-amber-500/20 rounded-xl p-6">
        <h3 className="text-xl font-bold text-amber-400 mb-2">Simplified Acquisition Entry Points</h3>
        <p className="text-slate-400 text-sm">
          Contracts under $350K use simplified acquisition procedures — faster timelines, less paperwork, and easier for small businesses to win.
          Micro-purchases under $15K use government purchase cards with minimal competition.
        </p>
      </div>

      {/* Summary Cards */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <div className="bg-slate-800/50 rounded-xl p-4 border border-slate-700/50">
          <div className="text-xs text-slate-500 uppercase tracking-wider mb-1">SAT Contracts</div>
          <div className="text-2xl font-bold text-amber-400">{summary.totalSATContracts.toLocaleString()}</div>
          <div className="text-xs text-slate-500 mt-1">${(summary.totalSATSpending / 1e6).toFixed(2)}M total</div>
        </div>
        <div className="bg-slate-800/50 rounded-xl p-4 border border-slate-700/50">
          <div className="text-xs text-slate-500 uppercase tracking-wider mb-1">Micro-Purchases</div>
          <div className="text-2xl font-bold text-green-400">{summary.totalMicroContracts.toLocaleString()}</div>
          <div className="text-xs text-slate-500 mt-1">${(summary.totalMicroSpending / 1e6).toFixed(2)}M total</div>
        </div>
        <div className="bg-slate-800/50 rounded-xl p-4 border border-slate-700/50">
          <div className="text-xs text-slate-500 uppercase tracking-wider mb-1">Avg SAT %</div>
          <div className="text-2xl font-bold text-cyan-400">{summary.avgSATPercent}%</div>
          <div className="text-xs text-slate-500 mt-1">across {summary.totalAgenciesAnalyzed} agencies</div>
        </div>
        <div className="bg-slate-800/50 rounded-xl p-4 border border-slate-700/50">
          <div className="text-xs text-slate-500 uppercase tracking-wider mb-1">SAT-Friendly</div>
          <div className="text-2xl font-bold text-emerald-400">{summary.satFriendlyAgencies}</div>
          <div className="text-xs text-slate-500 mt-1">agencies with &gt;50% SAT</div>
        </div>
      </div>

      {/* Ranked Agency Table */}
      <div className="bg-slate-800/50 rounded-xl border border-slate-700/50 overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-700/50">
          <h4 className="text-lg font-semibold text-slate-200">Agency Rankings by Entry Accessibility</h4>
          <p className="text-xs text-slate-500 mt-1">Click any column header to sort</p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full">
            <thead className="bg-slate-900/50">
              <tr>
                <SortHeader col="agency" label="Agency" align="left" />
                <SortHeader col="satPercent" label="SAT %" />
                <SortHeader col="satContracts" label="SAT Contracts" />
                <SortHeader col="avgAward" label="Avg Award" />
                <SortHeader col="micro" label="Micro" />
                <SortHeader col="score" label="Score" align="center" />
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-700/30">
              {sortedAgencies.map((a, i) => (
                <tr key={i} className="hover:bg-slate-700/20 transition">
                  <td className="px-4 py-3">
                    <div className="text-sm font-medium text-slate-200">{a.agency}</div>
                    {a.parentAgency && a.parentAgency !== a.agency && (
                      <div className="text-xs text-slate-500">{a.parentAgency}</div>
                    )}
                    {a.isEstimated && (
                      <span className="text-[10px] text-slate-600 italic">estimated</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <span className={`text-sm font-bold ${
                      a.satPercent > 50 ? 'text-emerald-400' :
                      a.satPercent > 25 ? 'text-amber-400' : 'text-slate-500'
                    }`}>
                      {a.satPercent}%
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right text-sm text-slate-300">
                    {a.satContractCount.toLocaleString()}
                    <span className="text-slate-500 text-xs ml-1">/ {a.totalContractCount.toLocaleString()}</span>
                  </td>
                  <td className="px-4 py-3 text-right text-sm text-slate-300">
                    ${a.avgSATAwardSize > 1000 ? `${(a.avgSATAwardSize / 1000).toFixed(0)}K` : a.avgSATAwardSize.toLocaleString()}
                  </td>
                  <td className="px-4 py-3 text-right text-sm text-slate-300">
                    {a.microContractCount > 0 ? (
                      <span className="text-green-400">{a.microContractCount}</span>
                    ) : (
                      <span className="text-slate-600">—</span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-center">
                    <span className={`inline-flex items-center px-2.5 py-1 rounded-full text-xs font-bold ${
                      a.accessibilityLevel === 'high' ? 'bg-emerald-500/20 text-emerald-400' :
                      a.accessibilityLevel === 'moderate' ? 'bg-amber-500/20 text-amber-400' :
                      'bg-slate-600/20 text-slate-500'
                    }`}>
                      {a.satFriendlinessScore}
                      <span className="ml-1 text-[10px] font-normal">
                        {a.accessibilityLevel === 'high' ? 'High' :
                         a.accessibilityLevel === 'moderate' ? 'Mod' : 'Low'}
                      </span>
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Recommendations */}
      {recommendations.length > 0 && (
        <div className="bg-slate-800/50 rounded-xl p-6 border border-slate-700/50">
          <h4 className="text-lg font-semibold text-slate-200 mb-3">Entry Strategy Recommendations</h4>
          <ul className="space-y-3">
            {recommendations.map((rec, i) => (
              <li key={i} className="flex items-start gap-3">
                <span className="text-amber-400 mt-0.5 text-lg leading-none">→</span>
                <span className="text-sm text-slate-300">{rec}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {/* Legend */}
      <div className="bg-slate-900/30 rounded-lg p-4 border border-slate-700/30">
        <div className="flex flex-wrap gap-4 text-xs text-slate-500">
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-emerald-400"></span>
            High (&gt;50% SAT) — Highly Accessible
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-amber-400"></span>
            Moderate (25-50% SAT)
          </div>
          <div className="flex items-center gap-1.5">
            <span className="w-2 h-2 rounded-full bg-slate-500"></span>
            Low (&lt;25% SAT)
          </div>
          <div className="ml-auto">
            SAT = Simplified Acquisition Threshold ($350K) | Micro = Government Purchase Card ($15K)
          </div>
        </div>
      </div>
    </div>
  );
}

// Locked Section Overlay Component for Premium-only sections
function LockedSectionOverlay({ sectionName, onUpgrade }: { sectionName: string; onUpgrade: () => void }) {
  // Get section-specific details
  const sectionDetails: Record<string, { icon: string; benefit: string; dataPreview: string }> = {
    'Subcontracting Opportunities': {
      icon: '🔗',
      benefit: 'Find prime contractors actively seeking small business partners',
      dataPreview: 'Prime contractors with SBLO contacts'
    },
    'IDV Contracts': {
      icon: '📋',
      benefit: 'Discover BPAs, IDIQs, and GWACs you can compete on',
      dataPreview: 'Contract vehicles in your NAICS'
    },
    'Similar Awards': {
      icon: '📊',
      benefit: 'See past contracts in your NAICS to identify patterns',
      dataPreview: 'Historical awards in your NAICS'
    },
    'Tribal Contracting': {
      icon: '🏛️',
      benefit: 'Find tribal partnerships and 8(a) teaming opportunities',
      dataPreview: 'Tribal businesses in your region'
    }
  };

  const details = sectionDetails[sectionName] || {
    icon: '🔒',
    benefit: 'Get deeper insights into your target market',
    dataPreview: 'Premium intelligence data'
  };

  return (
    <div className="relative min-h-[500px] bg-slate-900 rounded-2xl overflow-hidden border border-slate-700/50">
      {/* Blurred background preview with more realistic data shapes */}
      <div className="absolute inset-0 bg-gradient-to-br from-slate-800 via-slate-900 to-slate-800">
        <div className="p-8 blur-[6px] opacity-40">
          {/* Fake header */}
          <div className="flex items-center gap-3 mb-6">
            <div className="h-10 w-10 bg-slate-600 rounded-lg"></div>
            <div className="h-6 w-48 bg-slate-600 rounded"></div>
          </div>
          {/* Fake stats row */}
          <div className="grid grid-cols-3 gap-4 mb-6">
            {[1, 2, 3].map((i) => (
              <div key={i} className="h-24 bg-slate-700/50 rounded-xl"></div>
            ))}
          </div>
          {/* Fake table rows */}
          <div className="space-y-3">
            {[1, 2, 3, 4, 5, 6].map((i) => (
              <div key={i} className="h-16 bg-slate-700/30 rounded-lg flex items-center gap-4 px-4">
                <div className="h-8 w-8 bg-slate-600 rounded"></div>
                <div className="flex-1 h-4 bg-slate-600 rounded"></div>
                <div className="w-24 h-6 bg-slate-600 rounded"></div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Gradient overlay */}
      <div className="absolute inset-0 bg-gradient-to-t from-slate-900 via-slate-900/90 to-slate-900/70" />

      {/* Lock content */}
      <div className="absolute inset-0 flex items-center justify-center">
        <div className="text-center p-8 max-w-lg">
          {/* Premium badge */}
          <div className="inline-flex items-center gap-2 px-4 py-1.5 bg-amber-500/20 border border-amber-500/40 rounded-full mb-6">
            <span className="text-amber-400 text-sm font-bold">PREMIUM EXCLUSIVE</span>
            <span className="text-lg">👑</span>
          </div>

          {/* Icon */}
          <div className="w-20 h-20 bg-gradient-to-br from-amber-500/30 to-orange-500/20 rounded-2xl flex items-center justify-center mx-auto mb-6 border border-amber-500/30 glow-amber">
            <span className="text-4xl">{details.icon}</span>
          </div>

          {/* Title */}
          <h3 className="text-2xl font-bold text-white mb-2">
            Upgrade to Unlock {sectionName}
          </h3>

          {/* Benefit */}
          <p className="text-slate-300 mb-4">
            {details.benefit}
          </p>

          {/* Data preview teaser */}
          <div className="inline-flex items-center gap-2 px-4 py-2 bg-slate-800/80 border border-slate-700 rounded-lg mb-6">
            <svg className="w-5 h-5 text-cyan-400" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
            </svg>
            <span className="text-slate-300 text-sm">{details.dataPreview}</span>
          </div>

          {/* CTA */}
          <button
            onClick={onUpgrade}
            className="w-full max-w-xs mx-auto px-8 py-4 bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-black font-bold rounded-xl transition-all transform hover:scale-[1.02] glow-amber text-lg"
          >
            Unlock Premium - $497 Lifetime
          </button>

          {/* Feature list */}
          <div className="mt-6 flex flex-wrap justify-center gap-2">
            {['IDV Contracts', 'Similar Awards', 'Subcontracting', 'Tribal'].map((feature) => (
              <span
                key={feature}
                className={`px-3 py-1 rounded-full text-xs font-medium ${
                  feature === sectionName.split(' ')[0]
                    ? 'bg-amber-500/30 text-amber-300 border border-amber-500/50'
                    : 'bg-slate-800 text-slate-400 border border-slate-700'
                }`}
              >
                {feature === sectionName.split(' ')[0] ? '→ ' : ''}{feature}
              </span>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}

// Upgrade Modal Component
function UpgradeModal({ isOpen, onClose, currentTier }: { isOpen: boolean; onClose: () => void; currentTier: MarketAssassinTier }) {
  if (!isOpen) return null;

  const premiumFeatures = [
    { name: 'IDV Contracts', description: 'BPAs, IDIQs, GWACs and contract vehicles you can compete on', icon: '📋' },
    { name: 'Similar Awards', description: 'Past contracts in your NAICS code to identify opportunities', icon: '📊' },
    { name: 'Subcontracting Opportunities', description: 'Prime contractors actively seeking small business partners', icon: '🔗' },
    { name: 'Tribal Contracting', description: 'Tribal partnerships and 8(a) teaming opportunities', icon: '🏛️' },
  ];

  return (
    <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div
        className="bg-slate-900 border border-slate-700/50 rounded-2xl shadow-2xl max-w-lg w-full overflow-hidden animate-[fadeIn_0.2s_ease-out]"
        onClick={(e) => e.stopPropagation()}
        style={{ animation: 'fadeIn 0.2s ease-out, slideUp 0.3s ease-out' }}
      >
        {/* Header with animated gradient */}
        <div className="relative bg-gradient-to-r from-amber-600 via-orange-500 to-amber-600 px-6 py-8 text-center overflow-hidden">
          <div className="absolute inset-0 animate-shimmer" />
          <div className="relative">
            <div className="w-16 h-16 bg-white/20 backdrop-blur-sm rounded-2xl flex items-center justify-center mx-auto mb-4 glow-amber">
              <span className="text-3xl">👑</span>
            </div>
            <h2 className="text-2xl font-bold text-white mb-2">Unlock Premium Intelligence</h2>
            <p className="text-amber-100/90">Get the complete Federal Market Assassin experience</p>
          </div>
        </div>

        {/* Content */}
        <div className="p-6">
          {/* Current plan indicator */}
          <div className="flex items-center justify-center gap-2 mb-6">
            <span className="text-slate-400 text-sm">You have:</span>
            <span className="px-3 py-1 bg-blue-500/20 text-blue-400 text-sm font-semibold rounded-full border border-blue-500/30">
              4 Standard Reports
            </span>
          </div>

          <div className="mb-6">
            <h3 className="font-semibold text-slate-100 mb-4 text-center">Upgrade to get 4 more powerful reports:</h3>
            <ul className="space-y-3">
              {premiumFeatures.map((feature, idx) => (
                <li key={idx} className="flex items-start gap-3 p-3 rounded-lg bg-slate-800/50 border border-slate-700/50 hover:border-amber-500/30 transition-colors">
                  <span className="text-2xl flex-shrink-0">{feature.icon}</span>
                  <div>
                    <span className="font-medium text-slate-100">{feature.name}</span>
                    <p className="text-sm text-slate-400">{feature.description}</p>
                  </div>
                </li>
              ))}
            </ul>
          </div>

          {/* Pricing */}
          <div className="bg-gradient-to-r from-emerald-500/10 via-emerald-500/5 to-emerald-500/10 border border-emerald-500/30 rounded-xl p-4 mb-6">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-xs text-emerald-400 font-semibold uppercase tracking-wider">Premium Upgrade</p>
                <p className="text-3xl font-bold text-slate-100">$200</p>
                <p className="text-xs text-slate-400">One-time payment</p>
              </div>
              <div className="text-right">
                <div className="flex items-center gap-1 text-emerald-400">
                  <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 20 20">
                    <path fillRule="evenodd" d="M10 18a8 8 0 100-16 8 8 0 000 16zm3.707-9.293a1 1 0 00-1.414-1.414L9 10.586 7.707 9.293a1 1 0 00-1.414 1.414l2 2a1 1 0 001.414 0l4-4z" clipRule="evenodd" />
                  </svg>
                  <span className="text-sm font-semibold">Unlimited Usage</span>
                </div>
                <p className="text-xs text-slate-500 mt-1">vs $297/mo standard</p>
              </div>
            </div>
          </div>

          {/* CTA Buttons */}
          <div className="space-y-3">
            <a
              href="/pricing"
              className="block w-full px-6 py-4 bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-400 hover:to-orange-400 text-black font-bold rounded-xl transition-all text-center text-lg glow-amber hover:scale-[1.02]"
            >
              See Mindy Plans →
            </a>
            <button
              onClick={onClose}
              className="block w-full px-6 py-3 text-slate-400 hover:text-slate-200 font-medium transition text-center rounded-lg hover:bg-slate-800/50"
            >
              Continue with Standard
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
