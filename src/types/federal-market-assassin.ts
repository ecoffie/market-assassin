// Federal Market Assassin - Core Types

export type BusinessType =
  | 'Women Owned'
  | 'HUBZone'
  | '8(a) Certified'
  | 'Small Business'
  | 'Native American/Tribal';

export type VeteranStatus =
  | 'Veteran Owned'
  | 'Service Disabled Veteran'
  | 'Not Applicable';

export type GoodsOrServices =
  | 'Goods'
  | 'Services'
  | 'Both';

// Core 5 Inputs
export interface CoreInputs {
  businessType?: BusinessType;
  naicsCode: string;
  zipCode?: string;
  veteranStatus?: VeteranStatus;
  goodsOrServices?: GoodsOrServices;
  pscCode?: string;  // Product/Service Code (4-character) for precise filtering
  companyName?: string;
  excludeDOD?: boolean;  // Exclude Department of Defense agencies (civilian agencies only)
  /** USAspending exact-phrase terms — unioned with primary award sample (#59). */
  searchKeywords?: string[];
  /** Keyword/PSC-first discovery filter — when set, NAICS is not used for sampling. */
  marketFilter?: {
    keywords?: string[];
    psc_codes?: string[];
    mode: 'keyword' | 'keyword_psc' | 'psc' | 'naics';
    rankingLabel: string;
  };
}

// Agency Data from USAspending.gov
export interface Agency {
  id: string;
  name: string;
  contractingOffice: string;    // Specific office that awards contracts
  subAgency: string;            // Intermediate agency (e.g., "Department of the Army")
  parentAgency: string;         // Top-level agency (e.g., "Department of Defense")
  setAsideSpending: number;
  contractCount: number;
  location: string;
  officeId?: string;
  subAgencyCode?: string;
  command?: string;             // Specific DoD command (e.g., "NAVFAC", "NAVSEA") for pain points matching
  hasSpecificOffice?: boolean;  // True if we have distinct contracting office data
  isEstimated?: boolean;        // True if spending was distributed by formula (not from FPDS/USASpending)
  satSpending?: number;         // Spending on awards <= current Simplified Acquisition Threshold
  satContractCount?: number;    // Count of awards <= current Simplified Acquisition Threshold
  microSpending?: number;       // Spending on awards <= current micro-purchase threshold
  microContractCount?: number;  // Count of awards <= current micro-purchase threshold
  priorityScore?: number;       // Mindy small-business agency priority score
  priorityBreakdown?: {         // Signals used to rank agency fit for small businesses
    satScore: number;
    microScore: number;
    volumeScore: number;
    spendScore: number;
    budgetScore: number;
    budgetTrend?: string;
    budgetChangePercent?: number;
  };
  website?: string | null;      // Command/agency website URL
  forecastUrl?: string | null;  // Forecast opportunities URL
  samForecastUrl?: string;      // SAM.gov forecast search URL
  osbp?: {                      // Office of Small Business Programs contact info
    name: string;
    director: string;
    phone: string;
    email: string;
    address: string;
  } | null;
}

// Pain Point
export interface PainPoint {
  agency: string;
  painPoint: string;
  category: string;
  priority: 'high' | 'medium' | 'low';
}

// Prime Contractor (enhanced with bootcamp database)
export interface PrimeContractor {
  name: string;
  sbloName?: string | null;
  title?: string | null;
  email?: string | null;
  phone?: string | null;
  address?: string | null;
  naicsCategories: string[];
  agencies: string[];
  contractCount?: number | null;
  totalContractValue?: number | null;
  hasSubcontractPlan?: boolean | null;
  hasContactInfo?: string | null;
  supplierPortal?: string | null;
  vendorPortalType?: string | null;
  vendorPortalNotes?: string | null;
  source?: string | null;
  // Legacy/derived fields
  specialties?: string[];
  smallBusinessLevel?: 'high' | 'medium' | 'low';
  contractTypes?: string[];
  tier2Opportunities?: string[];
  description?: string;
  opportunities?: string;
  contactStrategy?: string;
  relevantAgencies?: string[];
  industries?: string[];
}

// Tier 2 Contractor
export interface Tier2Contractor {
  name: string;
  sbloName?: string | null;
  email?: string | null;
  phone?: string | null;
  contactQuality?: string | null;
  naicsCategories: string[];
  source?: string | null;
  tierClassification: string;
  specialties?: string[];
  worksWithPrimes?: string[];
  agencies?: string[];
  certifications?: string[];
}

// Tribe (enhanced with bootcamp database)
export interface Tribe {
  name: string;
  region: string;
  capabilities: string[];
  capabilitiesNarrative?: string | null;
  capabilitiesStatementLink?: string | null;
  activeSbaCertifications?: string[];
  contactPersonsName?: string | null;
  contactPersonsEmail?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  state?: string | null;
  zipcode?: string | null;
  primaryNaicsCode?: string | null;
  naicsCategories?: string[];
  allNaicsCodes?: string[];
}

// Office of Small Business Programs (OSBP) Contact Info - for government agencies
export interface OSBPContact {
  name: string;
  director: string;
  phone: string;
  email: string;
  address: string;
}

// Report Types
export interface GovernmentBuyersReport {
  agencies: Array<{
    contractingOffice: string;      // Specific office name
    subAgency: string;              // Intermediate agency (e.g., "Department of the Army")
    parentAgency: string;           // Top-level agency (e.g., "Department of Defense")
    spending: number;
    contractCount: number;
    officeId: string;
    subAgencyCode?: string;
    contactStrategy: string;
    location: string;
    // Enhanced command info for DoD agencies
    command?: string | null;                          // Detected command (e.g., "NAVFAC", "NAVSEA")
    website?: string | null;                          // Command website URL
    forecastUrl?: string | null;                      // Command-specific forecast page
    samForecastUrl?: string | null;                   // SAM.gov forecast search URL
    osbp?: OSBPContact | null;                        // Office of Small Business Programs contact
  }>;
  summary: {
    totalAgencies: number;
    totalSpending: number;
    totalContracts: number;
    commandEnhancedAgencies?: number;  // Count of agencies with command-level data
    isEstimated?: boolean;             // True when built from target agencies rather than live award rows
  };
  recommendations: string[];
}

export interface Tier2SubcontractingReport {
  suggestedPrimes: Array<{
    name: string;
    reason: string;
    opportunities: string[];
    relevantAgencies: string[];
    contactStrategy: string;
  }>;
  summary: {
    totalPrimes: number;
    opportunityCount: number;
  };
  recommendations: string[];
}

// Forecast Resource (command-specific forecast URL)
export interface ForecastResource {
  command: string;
  forecastUrl: string;
  samForecastUrl: string;
}

export interface ForecastListReport {
  forecasts: Array<{
    agency: string;
    quarter: string;
    estimatedValue: number;
    solicitationDate: string;
    description: string;
    naicsCode?: string;
    contractType?: string;
    setAside?: string;
  }>;
  // Command-specific forecast resources
  forecastResources?: ForecastResource[];
  summary: {
    totalForecasts: number;
    totalValue: number;
    forecastSources?: number;  // Number of command-specific forecast sources
  };
  recommendations: string[];
}

export interface AgencyNeedsReport {
  needs: Array<{
    agency: string;
    requirement: string;
    capabilityMatch: string;
    positioning: string;
  }>;
  summary: {
    totalNeeds: number;
    matchRate: number;
  };
  recommendations: string[];
}

export interface AgencyPainPointsReport {
  painPoints: Array<{
    agency: string;
    painPoint: string;
    opportunityMatch: string;
    solutionPositioning: string;
    priority: string;
  }>;
  spendingPriorities: Array<{
    agency: string;
    priority: string;
    fundingStatus: 'funded' | 'planned';
    actionItem: string;
    naicsRelevance?: 'high' | 'medium' | 'low' | 'not assessed (no NAICS)';
  }>;
  highOpportunityMatches: Array<{
    agency: string;
    painPoint: string;
    matchingPriority: string;
    area: string;
    fundingStatus: 'funded' | 'planned';
    naicsRelevant: boolean | null;
  }>;
  summary: {
    totalPainPoints: number;
    totalSpendingPriorities: number;
    highPriority: number;
    fundedPriorities: number;
    highOpportunityMatches: number;
    naicsRelevantPriorities: number | null;
  };
  recommendations: string[];
}

export interface DecemberSpendReport {
  opportunities: Array<{
    agency: string;
    estimatedQ4Spend: number;
    urgencyLevel: 'high' | 'medium' | 'low';
    quickWinStrategy: string;
  }>;
  summary: {
    totalQ4Spend: number;
    urgentOpportunities: number;
  };
  recommendations: string[];
}

export interface TribalContractingReport {
  opportunities: Array<{
    agency: string;
    tribalProgram: string;
    estimatedValue: number;
  }>;
  suggestedTribes: Tribe[];
  recommendedAgencies: string[];
  summary: {
    totalOpportunities: number;
    totalValue: number;
  };
  recommendations: string[];
}

export interface PrimeContractorReport {
  suggestedPrimes: Array<{
    name: string;
    reason: string;
    subcontractingOpportunities: string[];
    contractTypes: string[];
    smallBusinessLevel: string;
  }>;
  otherAgencies: Array<{
    name: string;
    reason: string;
    matchingPainPoints: string[];
    relevance: string;
  }>;
  summary: {
    totalPrimes: number;
    totalOtherAgencies: number;
  };
  recommendations: string[];
}

// IDV Contract (from USAspending.gov)
export interface IDVContract {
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

// IDV Contracts Report
export interface IDVContractsReport {
  contracts: IDVContract[];
  summary: {
    totalContracts: number;
    totalValue: number;
    uniquePrimes: number;
  };
  recommendations: string[];
}

// Budget Authority Data (FY2025 vs FY2026)
export interface AgencyBudgetData {
  agency: string;
  toptierCode: string;
  fy2025: { budgetAuthority: number; obligated: number; outlays: number };
  fy2026: { budgetAuthority: number; obligated: number; outlays: number };
  change: {
    amount: number;       // raw dollar change
    percent: number;      // e.g., 1.05 = 5% increase
    trend: 'surging' | 'growing' | 'stable' | 'declining' | 'cut';
  };
}

export interface BudgetCheckupReport {
  agencyBudgets: AgencyBudgetData[];
  winners: AgencyBudgetData[];      // top agencies by % increase
  losers: AgencyBudgetData[];       // agencies with biggest % decrease
  summary: {
    totalFY2025: number;
    totalFY2026: number;
    overallChange: number;          // percent as decimal (1.05 = 5% increase)
    agenciesGrowing: number;
    agenciesDeclining: number;
    biggestWinner: string;
    biggestLoser: string;
  };
  recommendations: string[];
}

// Simplified Acquisition Analysis (Entry Points)
export interface SimplifiedAcquisitionAgency {
  agency: string;
  parentAgency: string;
  satSpending: number;
  satContractCount: number;
  microSpending: number;
  microContractCount: number;
  totalSpending: number;
  totalContractCount: number;
  satPercent: number;           // % of contracts that are SAT (by count)
  satSpendPercent: number;      // % of spending that is SAT
  microPercent: number;         // % of contracts that are micro-purchases
  avgSATAwardSize: number;      // Average award size for SAT contracts
  satFriendlinessScore: number; // 0-100 composite score
  accessibilityLevel: 'high' | 'moderate' | 'low';
  isEstimated?: boolean;
}

export interface SimplifiedAcquisitionReport {
  agencies: SimplifiedAcquisitionAgency[];
  summary: {
    totalSATSpending: number;
    totalSATContracts: number;
    totalMicroSpending: number;
    totalMicroContracts: number;
    avgSATPercent: number;
    topSATAgency: string;
    satFriendlyAgencies: number;   // agencies with >50% SAT
    totalAgenciesAnalyzed: number;
  };
  recommendations: string[];
}

// Pricing Intel (GSA CALC+ labor rates)
export interface PricingIntelReport {
  laborCategories: Array<{
    category: string;
    recordCount: number;
    median: number;
    percentile25: number;
    percentile75: number;
    min: number;
    max: number;
    avg: number;
    nextYearMedian: number | null;
  }>;
  businessSizeComparison: {
    smallBusiness: { median: number; count: number; avg: number };
    largeBusiness: { median: number; count: number; avg: number };
    gapPercent: number;
  };
  rateDistribution: Array<{ range: string; count: number }>;
  priceToWinGuidance: {
    aggressiveRate: number;
    competitiveRate: number;
    premiumRate: number;
  };
  topVendors: Array<{
    name: string;
    avgRate: number;
    recordCount: number;
    businessSize: string;
  }>;
  naicsCode: string;
  naicsDescription: string;
  searchTermsUsed: string[];
  totalRecordsAnalyzed: number;
  queryDate: string;
}

// All Reports Combined
export interface ComprehensiveReport {
  governmentBuyers: GovernmentBuyersReport;
  tier2Subcontracting: Tier2SubcontractingReport;
  forecastList: ForecastListReport;
  agencyNeeds: AgencyNeedsReport;
  agencyPainPoints: AgencyPainPointsReport;
  decemberSpend: DecemberSpendReport;
  tribalContracting: TribalContractingReport;
  primeContractor: PrimeContractorReport;
  idvContracts?: IDVContractsReport;  // IDV Indefinite Delivery contracts for subcontracting
  budgetCheckup?: BudgetCheckupReport;  // FY2025 vs FY2026 budget comparison
  simplifiedAcquisition?: SimplifiedAcquisitionReport;  // SAT & micro-purchase entry point analysis
  pricingIntel?: PricingIntelReport;  // GSA CALC+ labor rate analysis
  metadata: {
    generatedAt: string;
    inputs: CoreInputs;
    selectedAgencies: string[];
    totalAgencies: number;
    userEmail?: string;
  };
}

// Smart Suggestions
export interface SmartSuggestions {
  primes: PrimeContractor[];
  tribes: Tribe[];
  otherAgencies: Agency[];
  reasons: {
    primes: string[];
    tribes: string[];
    agencies: string[];
  };
}

// Alternative Search Option
export interface AlternativeSearchOption {
  label: string;
  description: string;
  filters: Partial<{
    naicsCode?: string | null;
    zipCode?: string | null;
    businessType?: string | null;
    veteranStatus?: string | null;
  }>;
  estimatedResults?: number;
}

// API Response Types
export interface USASpendingResponse {
  agencies: Agency[];
  totalCount: number;
  totalSpending: number;
  naicsCorrectionMessage?: string | null;
  alternativeSearches?: AlternativeSearchOption[];
  /** True only when all returned agency spending figures came from a set-aside-filtered query. */
  setAsideFilterApplied?: boolean;
}

export interface GenerateReportsRequest {
  inputs: CoreInputs;
  selectedAgencies: string[];
  selectedAgencyData?: Agency[];
}

export interface GenerateReportsResponse {
  success: boolean;
  report?: ComprehensiveReport;
  error?: string;
}
