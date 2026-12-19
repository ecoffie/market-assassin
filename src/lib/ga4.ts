/**
 * GA4 custom events.
 *
 * The GA4 base tag (G-…) loads in src/app/layout.tsx alongside Google Ads — one
 * gtag.js serves both. This module fires GA4 *events* so the funnel is visible in
 * GA4 alone, without depending on the Google Ads conversion label (which is still
 * unset; see NEXT_PUBLIC_GADS_LEAD_LABEL).
 *
 * Why this exists: GA4 answers "how many people came and from where". It does NOT
 * know whether they signed up unless we tell it. Firing sign_up here closes the
 * loop — visits → signups — using only what is already wired.
 *
 * `sign_up` is a GA4 RECOMMENDED event name, so it lands in the standard reports
 * (Engagement → Events, and it can be marked a key event) rather than needing a
 * custom definition.
 */

type Gtag = (command: string, action: string, params?: Record<string, unknown>) => void;

function getGtag(): Gtag | undefined {
  if (typeof window === 'undefined') return undefined;
  return (window as unknown as { gtag?: Gtag }).gtag;
}

/**
 * Fire a GA4 event. No-ops safely when gtag is absent (SSR, or NEXT_PUBLIC_GA_ID
 * unset in a preview build) so callers never have to guard.
 */
export function trackGA4Event(name: string, params: Record<string, unknown> = {}): void {
  const gtag = getGtag();
  if (!gtag) return;
  gtag('event', name, params);
}

/**
 * Signup completed — the user submitted a valid email and the API accepted it.
 * `method` distinguishes the entry path so the funnel can be split by source.
 *
 * ONLY wired to the EMAIL path today. The Google/Microsoft buttons redirect away
 * to the provider, so there is no success moment in this component — firing on
 * click would count every abandoned OAuth attempt as a signup. Their true
 * completion point is the /app/onboarding redirect, but EXISTING users land there
 * too, so it needs a first-time check before it can fire. Deliberately left out
 * rather than shipping an inflated number.
 */
export function trackSignUp(method: 'email' | 'google' | 'microsoft' = 'email'): void {
  trackGA4Event('sign_up', { method });
}

/**
 * A "Start 14-day trial" button was clicked (it leaves for Stripe checkout). `plan`/`billing` say
 * which link; `placement` is where on the page. /api/admin/conversions counts the people who fire it
 * on /pricing as the pricing → trial-click rate.
 */
export function trackTrialClick(plan: 'pro' | 'team', billing: 'monthly' | 'annual', placement: 'card' | 'table' | 'hero' | string): void {
  trackGA4Event('trial_click', { plan, billing, placement });
}

/**
 * A course page was viewed (GA4 `course_view`). `slug` is the lesson slug;
 * `stage` is the stage number (0–6) when the lesson is a stage lesson, undefined
 * for the intro and context lessons. Fires on every /course and /course/<lesson>
 * page load so the funnel (visits → roadmap CTA → next lesson) is visible in GA4.
 */
export function trackCourseView(slug: string, stage?: number): void {
  trackGA4Event('course_view', { slug, ...(stage !== undefined ? { stage } : {}) });
}

/**
 * A call-to-action inside the course was clicked (GA4 `course_cta_click`). `label`
 * names which CTA so the funnel can be split:
 *   'roadmap'      — "Get my personalized GovCon roadmap" button
 *   'next_lesson' — "Next: <label> →" link
 *   'rail_nav'    — a lesson link in the left rail
 */
export function trackCourseCtaClick(label: 'roadmap' | 'next_lesson' | 'rail_nav'): void {
  trackGA4Event('course_cta_click', { label });
}
