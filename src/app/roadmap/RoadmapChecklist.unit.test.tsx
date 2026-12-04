import { describe, expect, it, vi, afterEach } from 'vitest';
import { renderToStaticMarkup } from 'react-dom/server';

const flag = vi.hoisted(() => ({ live: false }));
vi.mock('@/lib/course/course-live', () => ({
  get COURSE_LIVE() { return flag.live; },
}));

async function renderRoadmap(live: boolean) {
  flag.live = live;
  vi.resetModules();
  const { default: RoadmapChecklist } = await import('./RoadmapChecklist');
  return renderToStaticMarkup(<RoadmapChecklist />);
}

afterEach(() => { flag.live = false; });

describe('/roadmap course links follow the shared COURSE_LIVE flag', () => {
  it('while the course is not live, no link points at the "Coming soon" /course placeholder', async () => {
    const html = await renderRoadmap(false);
    expect(html).not.toMatch(/href="\/course/);
    // hero + one per phase (5) + closing section
    expect(html.match(/\(coming soon\)/g)?.length).toBe(7);
    for (const n of [1, 2, 3, 4, 5]) expect(html).toContain(`Learn Phase ${n} in the free course (coming soon)`);
    expect(html).not.toContain('It takes one minute to start');
  });

  it('once the course is live, every course call to action links to /course/roadmap', async () => {
    const html = await renderRoadmap(true);
    expect(html.match(/href="\/course\/roadmap"/g)?.length).toBe(7);
    expect(html).not.toContain('(coming soon)');
    expect(html).toContain('Learn Phase 2 in the free course →');
  });
});

describe('/roadmap fits a 390px phone (no sideways scroll)', () => {
  // On getmindy.ai at 390px the body grid track took min-content from the non-wrapping
  // "(coming soon)" call to action plus .rd-learn padding: 376.6px inside a 342px box,
  // so checkboxes and the "0/6" counts ran past the right edge (scrollWidth 401).
  function css(html: string): string {
    return html.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? '';
  }

  it('the body grid track can shrink below its content width', async () => {
    const style = css(await renderRoadmap(false));
    const rule = style.match(/\.rd-body \.rd-in\{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toContain('display:grid');
    expect(rule).toContain('grid-template-columns:minmax(0,1fr)');
  });

  it('the per-phase course call to action may wrap on phones, live or not', async () => {
    for (const live of [false, true]) {
      const html = await renderRoadmap(live);
      expect(html).toContain('class="rd-learn"');
      const phone = css(html).match(/@media \(max-width:480px\)\{([^}]*\})\}/)?.[1] ?? '';
      expect(phone).toMatch(/\.rd-learn a,\.rd-learn \.rd-soon\{white-space:normal\}/);
    }
  });
});

describe('/course layout reads the same flag', () => {
  it('shows the placeholder while the course is not live', async () => {
    flag.live = false;
    vi.resetModules();
    const { default: CourseLayout } = await import('@/app/course/layout');
    const html = renderToStaticMarkup(<CourseLayout><p>LESSON</p></CourseLayout>);
    expect(html).toContain('Coming soon.');
    expect(html).not.toContain('LESSON');
  });

  it('shows the lessons once the course is live', async () => {
    flag.live = true;
    vi.resetModules();
    const { default: CourseLayout } = await import('@/app/course/layout');
    const html = renderToStaticMarkup(<CourseLayout><p>LESSON</p></CourseLayout>);
    expect(html).toContain('LESSON');
    expect(html).not.toContain('Coming soon.');
  });
});
