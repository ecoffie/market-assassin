import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';
import nextConfig from '../../../next.config';
import { COURSE_LESSONS, lessonBySlug } from '@/lib/course/govcon-roadmap';

type Redirect = { source: string; destination: string; permanent?: boolean; has?: unknown };

describe('/free-course convenience redirect (was a blank 404)', () => {
  it('redirects /free-course to /course on getmindy.ai', async () => {
    const list = (await nextConfig.redirects!()) as Redirect[];
    const hit = list.find((r) => r.source === '/free-course');
    expect(hit).toBeDefined();
    expect(hit!.destination).toBe('/course');
    expect(hit!.permanent).toBe(false);
  });
});

describe('course GA4 tracking functions', () => {
  let calls: Array<{ command: string; action: string; params: Record<string, unknown> }>;

  beforeEach(() => {
    calls = [];
    vi.stubGlobal('window', {
      gtag: (command: string, action: string, params?: Record<string, unknown>) => {
        calls.push({ command, action, params: params ?? {} });
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('trackCourseView fires course_view with slug and stage', async () => {
    const { trackCourseView } = await import('@/lib/ga4');
    trackCourseView('get-ready', 0);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual({ command: 'event', action: 'course_view', params: { slug: 'get-ready', stage: 0 } });
  });

  it('trackCourseView omits stage when undefined (intro / context / bonus lessons)', async () => {
    const { trackCourseView } = await import('@/lib/ga4');
    trackCourseView('start-here');
    expect(calls[0].params).toEqual({ slug: 'start-here' });
  });

  it('trackCourseCtaClick fires course_cta_click with the label', async () => {
    const { trackCourseCtaClick } = await import('@/lib/ga4');
    trackCourseCtaClick('roadmap');
    expect(calls[0]).toEqual({ command: 'event', action: 'course_cta_click', params: { label: 'roadmap' } });
  });

  it('no-ops safely when gtag is absent (SSR / preview build)', async () => {
    vi.unstubAllGlobals();
    const { trackCourseView, trackCourseCtaClick } = await import('@/lib/ga4');
    expect(() => trackCourseView('start-here')).not.toThrow();
    expect(() => trackCourseCtaClick('roadmap')).not.toThrow();
  });
});

describe('CoursePlayer renders data-course-track attributes for GA4', () => {
  it('the roadmap CTA, next-lesson link and every rail link carry data-course-track', async () => {
    const { default: CoursePlayer } = await import('./CoursePlayer');
    const lesson = lessonBySlug('get-ready')!;
    const html = renderToStaticMarkup(
      <CoursePlayer lesson={lesson} title="Stage 0: Get Ready">
        <p>body</p>
      </CoursePlayer>
    );
    // The main CTA
    expect(html).toContain('data-course-track="roadmap"');
    // The next-lesson link (get-ready has a next lesson)
    expect(html).toContain('data-course-track="next_lesson"');
    // Every rail link carries the attribute (one per lesson in COURSE_LESSONS)
    const railHits = html.match(/data-course-track="rail_nav"/g);
    expect(railHits?.length).toBe(COURSE_LESSONS.length);
  });
});