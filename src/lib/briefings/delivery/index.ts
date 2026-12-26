/**
 * Briefing Delivery System
 *
 * Unified exports for briefing generation and delivery.
 */

// Re-export types
export * from './types';

// Re-export modules - Original (data-driven)
export { generateBriefing, formatItem, formatAmount, truncate } from './generator';
export { generateEmailTemplate } from './email-template';
export {
  sendBriefingEmail,
  deliverBriefing,
} from './sender';

// The AI-written daily briefing was retired 2026-12-22: nothing emailed it (send-briefings-fast has built the daily
// email from SAM records since 2026-04-17). See docs/repair-ledger/2026-12-22-retire-ai-daily-briefing.md.

// Weekly Deep Dive: Full analysis per opportunity
export { generateWeeklyBriefing } from './weekly-briefing-generator';
export type {
  WeeklyBriefing,
  WeeklyOpportunityAnalysis,
  WeeklyTeamingPlay,
  WeeklyMarketSignal,
  WeeklyCalendarItem,
} from './weekly-briefing-generator';

// Pursuit Brief generator removed 2026-09-28 (product retired, no replacement).
