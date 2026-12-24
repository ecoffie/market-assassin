/**
 * Contract Intelligence API - Expiring Contracts
 *
 * GET /api/contract-intel/expiring?naics=541512&months=12&competition=low
 *
 * Returns contracts expiring within the specified timeframe
 */

import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminPassword } from '@/lib/admin-auth';
import { checkAdminRateLimit, getClientIP, rateLimitResponse } from '@/lib/rate-limit';
import {
  getExpiringContracts,
  getLowCompetitionContracts,
  ContractAward
} from '@/lib/sam';

export async function GET(request: NextRequest) {
  const { searchParams } = new URL(request.url);

  // Admin only, checked first: a lookup here spends the shared SAM.gov key.
  const rl = await checkAdminRateLimit(getClientIP(request));
  if (!rl.allowed) return rateLimitResponse(rl);
  if (!verifyAdminPassword(request.headers.get('x-admin-password') || searchParams.get('password'))) {
    return NextResponse.json({ success: false, error: 'Unauthorized' }, { status: 401 });
  }

  const naics = searchParams.get('naics');
  const months = parseInt(searchParams.get('months') || '12');
  const competition = searchParams.get('competition'); // 'low', 'sole_source', 'all'
  const state = searchParams.get('state');
  const limit = parseInt(searchParams.get('limit') || '50');

  if (!naics) {
    return NextResponse.json({
      success: false,
      error: 'naics parameter is required'
    }, { status: 400 });
  }

  try {
    let contracts: ContractAward[];

    if (competition === 'low') {
      contracts = await getLowCompetitionContracts(naics, months);
    } else {
      contracts = await getExpiringContracts(naics, months);
    }

    // Filter by competition level if specified
    if (competition === 'sole_source') {
      contracts = contracts.filter(c => c.competitionLevel === 'sole_source');
    }

    // Filter by state if specified
    if (state) {
      contracts = contracts.filter(c =>
        c.placeOfPerformanceState?.toUpperCase() === state.toUpperCase()
      );
    }

    // Apply limit
    contracts = contracts.slice(0, limit);

    // Calculate summary stats
    const totalValue = contracts.reduce((sum, c) => sum + c.currentTotalValueOfAward, 0);
    // Average over contracts that REPORT an offer count; null when none do (unknown, never 0).
    const reported = contracts.map((c) => c.numberOfOffersReceived).filter((n): n is number => n !== null);
    const avgBids = reported.length > 0 ? reported.reduce((sum, n) => sum + n, 0) / reported.length : null;
    const soleSourceCount = contracts.filter(c => c.competitionLevel === 'sole_source').length;
    const lowCompCount = contracts.filter(c => c.competitionLevel === 'low').length;
    const urgentCount = contracts.filter(c => c.daysUntilExpiration && c.daysUntilExpiration <= 90).length;

    return NextResponse.json({
      success: true,
      params: { naics, months, competition, state, limit },
      summary: {
        totalContracts: contracts.length,
        totalValue,
        avgBidsPerContract: avgBids === null ? null : Math.round(avgBids * 10) / 10,
        contractsReportingBids: reported.length,
        soleSourceContracts: soleSourceCount,
        lowCompetitionContracts: lowCompCount,
        urgentContracts: urgentCount
      },
      contracts: contracts.map(c => ({
        piid: c.piid,
        title: c.contractDescription,
        incumbent: {
          name: c.recipientName,
          uei: c.recipientUei
        },
        agency: c.awardingAgencyName,
        subAgency: c.awardingSubAgencyName,
        naics: c.naicsCode,
        value: c.currentTotalValueOfAward,
        potentialValue: c.potentialTotalValueOfAward,
        expirationDate: c.periodOfPerformanceCurrentEndDate,
        daysUntilExpiration: c.daysUntilExpiration,
        bidsReceived: c.numberOfOffersReceived,
        competitionLevel: c.competitionLevel,
        competitionType: c.extentCompetedDescription,
        location: {
          city: c.placeOfPerformanceCity,
          state: c.placeOfPerformanceState,
          zip: c.placeOfPerformanceZip
        }
      }))
    });

  } catch (error) {
    console.error('[Contract Intel Expiring Error]', error);
    return NextResponse.json({
      success: false,
      error: error instanceof Error ? error.message : 'Failed to fetch expiring contracts'
    }, { status: 500 });
  }
}
