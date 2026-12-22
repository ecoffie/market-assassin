import { TEAM_SEAT_CREDITS_PER_USER } from '@/lib/billing/team-seat-plans';
/**
 * The FAQ shown on the unified pricing surface (/pricing and /mcp/pricing).
 * /pricing mirrors it into FAQPage JSON-LD, so the visible copy and the schema stay one list.
 * Credit numbers are passed in from the server constants — never retype them here.
 */
export function pricingFaqs(c: { signupCredits: number; proCredits: number; teamCredits: number }): { q: string; a: string }[] {
  const n = (x: number) => x.toLocaleString('en-US');
  return [
    {
      q: 'Is there a free trial of Pro?',
      a: "Yes. Pro and Team both start with a 14-day free trial. Pick a plan, add a card, and you're not charged until the trial ends. Cancel anytime before then and you pay nothing.",
    },
    {
      q: 'Can I switch plans later?',
      a: 'Yes, anytime. Upgrade, downgrade, or move to Teams when your second BD person joins. Changes take effect immediately and we pro-rate the difference.',
    },
    {
      q: 'Can I use Mindy inside Claude, Cursor, or my own AI agent?',
      a: `Yes. Every app plan includes credits for Mindy's MCP server: Pro includes ${n(c.proCredits)} every month, and Teams includes ${n(c.teamCredits)} a month on the billing account. Need more? Credit-only plans start at $99 for 500 credits/mo and work on the same account.`,
    },
    {
      q: 'How do credits work?',
      a: "Each tool call costs a set number of credits. You're charged when Mindy does the research — even a search that honestly finds nothing. You're not charged for refused requests, failures on our side, or calls stopped before they run.",
    },
    {
      q: 'Entry, Mid or Growth — which do I need?',
      a: 'Every plan has the same tools; they differ only in monthly credits. Entry suits occasional use, Mid is the daily driver, Growth covers several markets at once. Need more than that? Email us for an Enterprise pool. Use the plan finder above to size it.',
    },
    {
      q: 'What happens when I run out of credits?',
      a: 'The next call is declined with a top-up message before it runs — you never go negative. Add a $119 top-up (1,000 credits, never expires), upgrade, or wait for renewal.',
    },
    {
      q: 'Do you offer an annual discount?',
      a: 'Yes — two months free on every paid plan. Pro is $1,490/yr instead of $1,788. MCP annual plans also include bonus credits upfront.',
    },
    {
      q: 'What is your refund policy?',
      a: "Payments are final and we don't refund partial months. You can cancel anytime in Settings and keep Pro until the end of the period you paid for. If a technical problem stops you from using what you bought, email admin@getmindy.ai within 7 days of purchase. Try the Free plan first to see if Mindy fits.",
    },
    {
      q: 'What happens to my data if I cancel?',
      a: 'Your account, saved opportunities, NAICS profile and pursuits stay intact for 90 days. After that we anonymize per our privacy policy. Request an export or deletion anytime.',
    },
    {
      q: 'How do you compare to GovWin or Bloomberg Government?',
      a: "Same public federal data — SAM.gov, Grants.gov, USASpending, agency forecasts — in a personalized daily briefing. We skip the enterprise sales motion, which is why it's $149/mo instead of $15,000+/yr.",
    },
  ];
}

/**
 * Scope answer for prospects who work state and local (prospect demo 2026-12-02: the site never said).
 * Every source named here is a federal source Mindy reads (docs/DATA-SOURCES-REGISTRY.md). Mindy has no
 * state, county or city bid source, so the answer says so plainly. Update this if one is ever added.
 */
export const COVERAGE_FAQ: { q: string; a: string } = {
  q: 'Does Mindy cover state and local contracts?',
  a: "Not today. Mindy covers federal work: open notices on SAM.gov, agency forecasts, federal contracts that are ending and may be bid again (from USASpending award data), and federal grants on Grants.gov. Bids posted by states, counties and cities are not included.",
};

/** The /mcp/pricing FAQ — credit plans only (no app trial or app prices). */
export function mcpPricingFaqs(c: { signupCredits: number; proCredits: number }): { q: string; a: string }[] {
  const n = (x: number) => x.toLocaleString('en-US');
  return [
    {
      q: 'Can I try it before I pay?',
      a: `Yes. You get ${n(c.signupCredits)} free credits the first time you connect Mindy to your AI. No card needed.`,
    },
    {
      q: 'Which AI tools does it work with?',
      a: "Claude, ChatGPT, Cursor and any agent that supports MCP. You connect by signing in through your browser — no API key to copy.",
    },
    COVERAGE_FAQ,
    {
      q: 'How do credits work?',
      a: "Each tool call costs a set number of credits. You're charged when Mindy does the research — even a search that honestly finds nothing. You're not charged for refused requests, failures on our side, or calls stopped before they run.",
    },
    {
      q: 'Entry, Mid or Growth — which do I need?',
      a: 'Every plan has the same tools; they differ only in monthly credits. Entry suits occasional use, Mid is the daily driver, Growth covers several markets at once. Need more than that? Email us for an Enterprise pool. Use the plan finder above to size it.',
    },
    {
      q: 'What happens when I run out of credits?',
      a: 'The next call is declined with a top-up message before it runs — you never go negative. Add a $119 top-up (1,000 credits, never expires), upgrade, or wait for renewal.',
    },
    {
      q: 'Do you offer an annual discount?',
      a: 'Yes — two months free on every credit plan, and the year of credits is added upfront.',
    },
    {
      q: 'I already pay for Mindy Pro or Team. Do I need this?',
      a: `Probably not. Pro includes ${n(c.proCredits)} credits a month. Team includes ${n(TEAM_SEAT_CREDITS_PER_USER)} a month per user, shared by the team: ${n(2 * TEAM_SEAT_CREDITS_PER_USER)} for 2 users up to ${n(5 * TEAM_SEAT_CREDITS_PER_USER)} for 5. A credit plan only makes sense if you use more than that, or don't want the app.`,
    },
    {
      q: 'What is your refund policy?',
      a: "Payments are final and we don't refund partial months. You can cancel anytime and keep your plan until the end of the period you paid for. If a technical problem stops you from using what you bought, email admin@getmindy.ai within 7 days of purchase.",
    },
  ];
}

/** The /pricing FAQ (Pro / Team / Enterprise, 14-day trial). /pricing mirrors it into FAQPage JSON-LD. */
export function appPricingFaqs(c: { proCredits: number; teamCredits: number }): { q: string; a: string }[] {
  const n = (x: number) => x.toLocaleString('en-US');
  return [
    {
      q: 'How does the 14-day free trial work?',
      a: "Pick Pro, or Team on monthly billing, and add a card. You get full access for 14 days and pay nothing. Mindy emails you 3 days before the trial ends. Cancel before then and you're never charged. Yearly Team plans start right away, with no trial.",
    },
    {
      q: 'Can I switch plans later?',
      a: 'Yes, anytime. Move from Pro to Team when a second person on your team needs Mindy, and add seats (up to 5) as the team grows. Changes take effect immediately and we pro-rate the difference.',
    },
    {
      q: 'What are credits?',
      a: `Credits pay for Mindy's research tools when you use them inside Claude, ChatGPT or Cursor. The Mindy app itself is included in your plan. Pro includes ${n(c.proCredits)} a month. Team includes ${n(TEAM_SEAT_CREDITS_PER_USER)} a month per user, shared by the team: ${n(2 * TEAM_SEAT_CREDITS_PER_USER)} for 2 users up to ${n(5 * TEAM_SEAT_CREDITS_PER_USER)} for 5. Need more? Add a top-up or a credit plan anytime.`,
    },
    {
      q: 'How much do I save with annual billing?',
      a: 'Pro is $1,490 a year instead of $1,788 (17% off). Team is discounted when billed yearly too: choose Annual on the Team card to see the yearly price for your team size.',
    },
    {
      q: 'What is your refund policy?',
      a: "You're not charged during the 14-day trial. After that, payments are final and we don't refund partial months. Cancel anytime in Settings and keep access until the end of the period you paid for.",
    },
    {
      q: 'How do you compare to GovWin or Bloomberg Government?',
      a: "Same public federal data — SAM.gov, USASpending, agency forecasts — matched to your business every day. We skip the enterprise sales process, which is why Pro is $149/mo instead of $15,000+/yr.",
    },
    COVERAGE_FAQ,
  ];
}
