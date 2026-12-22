'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import { getMIApiHeaders } from '@/components/app/authHeaders';

interface ProfileStatsBarProps {
  email: string;
  onTabChange?: (tab: string) => void;
  refreshKey?: number;
  // When provided, headline + weekly stat call this instead of routing to
  // /briefings/dashboard. Used in app to switch panels in-app instead
  // of navigating off the /app surface.
  onOpenOpportunities?: () => void;
}

interface ProfileStats {
  totalActiveMatching: number;
  matchesToday: number;
  matchesThisWeek: number;
  weeklyChange: number;
  trend: 'up' | 'down' | 'neutral';
  forecastsMatching: number;
  briefingsThisWeek: number;
}

interface ProfileStatsResponse {
  success: boolean;
  degraded?: boolean;
  hasProfile: boolean;
  message: string;
  stats: ProfileStats | null;
  profileSummary?: {
    naicsCount: number;
    keywordsCount: number;
  };
}

export default function ProfileStatsBar({ email, onTabChange, refreshKey = 0, onOpenOpportunities }: ProfileStatsBarProps) {
  const [stats, setStats] = useState<ProfileStatsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  // Why there are no numbers to show: never rendered as 0.
  const [problem, setProblem] = useState<'sign_in' | 'unavailable' | null>(null);

  useEffect(() => {
    async function fetchStats() {
      try {
        const res = await fetch(
          `/api/briefings/profile-stats?email=${encodeURIComponent(email)}`,
          { headers: getMIApiHeaders(email) },
        );
        if (res.status === 401) { setStats(null); setProblem('sign_in'); return; }
        const data: ProfileStatsResponse | null = await res.json().catch(() => null);
        // A failed or partial count is not a number: degraded means at least one count fell back to 0.
        if (!res.ok || !data || (!data.success) || data.degraded) { setStats(null); setProblem('unavailable'); return; }
        setProblem(null);
        setStats(data);
      } catch {
        console.error('Failed to fetch profile stats');
        setStats(null);
        setProblem('unavailable');
      } finally {
        setLoading(false);
      }
    }

    if (email) {
      fetchStats();
    }
  }, [email, refreshKey]);

  if (loading) {
    return (
      <div className="bg-gradient-to-r from-purple-900/30 to-purple-800/20 border-b border-purple-500/20">
        <div className="max-w-7xl mx-auto px-4 py-3">
          <div className="animate-pulse flex items-center gap-4">
            <div className="h-4 w-48 bg-purple-700/30 rounded"></div>
            <div className="h-4 w-24 bg-purple-700/30 rounded"></div>
          </div>
        </div>
      </div>
    );
  }

  if (problem) {
    return (
      <div className="bg-gradient-to-r from-purple-900/30 to-purple-800/20 border-b border-purple-500/20" data-testid="profile-stats-problem">
        <div className="max-w-7xl mx-auto px-4 py-3 text-sm text-purple-200">
          {problem === 'sign_in'
            ? 'Sign in to see how many opportunities match your profile.'
            : 'Profile match stats are unavailable right now.'}
        </div>
      </div>
    );
  }

  if (!stats || !stats.success || !stats.hasProfile || !stats.stats) {
    return null; // Don't show if no profile
  }

  const { stats: profileStats } = stats;

  const getTrendIcon = () => {
    if (profileStats.trend === 'up') {
      return (
        <span className="inline-flex items-center text-green-400 text-xs font-medium">
          <svg className="w-3 h-3 mr-0.5" fill="currentColor" viewBox="0 0 20 20">
            <path fillRule="evenodd" d="M5.293 9.707a1 1 0 010-1.414l4-4a1 1 0 011.414 0l4 4a1 1 0 01-1.414 1.414L11 7.414V15a1 1 0 11-2 0V7.414L6.707 9.707a1 1 0 01-1.414 0z" clipRule="evenodd" />
          </svg>
          {profileStats.weeklyChange}%
        </span>
      );
    }
    if (profileStats.trend === 'down') {
      return (
        <span className="inline-flex items-center text-red-400 text-xs font-medium">
          <svg className="w-3 h-3 mr-0.5" fill="currentColor" viewBox="0 0 20 20">
            <path fillRule="evenodd" d="M14.707 10.293a1 1 0 010 1.414l-4 4a1 1 0 01-1.414 0l-4-4a1 1 0 111.414-1.414L9 12.586V5a1 1 0 012 0v7.586l2.293-2.293a1 1 0 011.414 0z" clipRule="evenodd" />
          </svg>
          {Math.abs(profileStats.weeklyChange)}%
        </span>
      );
    }
    return null;
  };

  return (
    <div className="bg-gradient-to-r from-purple-900/30 via-purple-800/20 to-purple-900/30 border-b border-purple-500/20">
      <div className="px-3 md:px-4 py-3">
        <div className="flex flex-wrap items-center gap-x-4 md:gap-x-6 gap-y-2">
          {/* Main headline stat - clickable to dashboard with profile filter */}
          {onOpenOpportunities ? (
            <button
              type="button"
              onClick={onOpenOpportunities}
              className="flex items-center gap-2 hover:bg-purple-500/10 rounded-lg px-2 py-1 -mx-2 transition-colors group text-left"
            >
              <span className="text-lg">🎯</span>
              <span className="text-white font-semibold group-hover:text-purple-300">
                {profileStats.totalActiveMatching.toLocaleString()}
              </span>
              <span className="text-gray-300 text-sm group-hover:text-purple-200">opportunities match your profile</span>
              {getTrendIcon()}
              <span className="text-gray-500 group-hover:text-purple-400 text-xs">→</span>
            </button>
          ) : (
            <Link
              href={`/briefings/dashboard?email=${encodeURIComponent(email)}`}
              className="flex items-center gap-2 hover:bg-purple-500/10 rounded-lg px-2 py-1 -mx-2 transition-colors group"
            >
              <span className="text-lg">🎯</span>
              <span className="text-white font-semibold group-hover:text-purple-300">
                {profileStats.totalActiveMatching.toLocaleString()}
              </span>
              <span className="text-gray-300 text-sm group-hover:text-purple-200">opportunities match your profile</span>
              {getTrendIcon()}
              <span className="text-gray-500 group-hover:text-purple-400 text-xs">→</span>
            </Link>
          )}

          {/* Divider */}
          <div className="hidden sm:block w-px h-4 bg-gray-700"></div>

          {/* Secondary stats */}
          <div className="flex flex-wrap items-center gap-4 text-sm">
            {profileStats.matchesToday > 0 && (
              <div className="flex items-center gap-1.5">
                <span className="w-2 h-2 rounded-full bg-green-500 animate-pulse"></span>
                <span className="text-green-400 font-medium">{profileStats.matchesToday} new today</span>
              </div>
            )}

            {onOpenOpportunities ? (
              <button
                type="button"
                onClick={onOpenOpportunities}
                className="flex items-center gap-1.5 text-gray-400 hover:text-purple-300 transition-colors"
              >
                <span>📅</span>
                <span>{profileStats.matchesThisWeek} this week</span>
              </button>
            ) : (
              <Link
                href={`/briefings/dashboard?email=${encodeURIComponent(email)}`}
                className="flex items-center gap-1.5 text-gray-400 hover:text-purple-300 transition-colors"
              >
                <span>📅</span>
                <span>{profileStats.matchesThisWeek} this week</span>
              </Link>
            )}

            {profileStats.forecastsMatching > 0 && (
              <button
                onClick={() => onTabChange?.('forecasts')}
                className="flex items-center gap-1.5 text-amber-400 hover:text-amber-300 transition-colors cursor-pointer"
              >
                <span>🔮</span>
                <span>{profileStats.forecastsMatching} forecasts</span>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
