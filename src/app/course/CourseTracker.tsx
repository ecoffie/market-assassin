'use client';

import { useEffect } from 'react';
import { trackCourseView, trackCourseCtaClick } from '@/lib/ga4';

/**
 * Fires GA4 events for the course page: `course_view` on mount (so the funnel —
 * visits → roadmap CTA → next lesson — is visible in GA4), and `course_cta_click`
 * when a `[data-course-track]` element is clicked. Rendered inside CoursePlayer,
 * so it only fires when COURSE_LIVE is true and the lessons (not the "Coming
 * soon" placeholder) are shown.
 *
 * The click listener is document-level (same pattern as HomeTrialClicks) because
 * the CTAs are in static server-rendered HTML.
 */
export default function CourseTracker({ slug, stage }: { slug: string; stage?: number }) {
  useEffect(() => {
    trackCourseView(slug, stage);
  }, [slug, stage]);

  useEffect(() => {
    const onClick = (e: MouseEvent) => {
      const el = (e.target as HTMLElement | null)?.closest?.('[data-course-track]') as HTMLElement | null;
      if (el) {
        const label = el.getAttribute('data-course-track');
        if (label === 'roadmap' || label === 'next_lesson' || label === 'rail_nav') {
          trackCourseCtaClick(label);
        }
      }
    };
    document.addEventListener('click', onClick);
    return () => document.removeEventListener('click', onClick);
  }, []);

  return null;
}