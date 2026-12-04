/**
 * The Mindy live tour (2026-11-30): the GovDash/Navattic workflow (welcome picker with areas + work
 * email → a checklist sidebar → chapters of intro, hotspot steps and wrap-up), but the "Find" and
 * "Competition" chapters run on Mindy's REAL public pages instead of a recording.
 *
 * Chapters and their pages:
 *   find      → /opportunity-map with the visitor's search (live, public)
 *   compete   → /recompetes/<slug> then /contractors/<slug> (live, public; a fixed good example)
 *   ai        → /live-demo/play?ch=ai      (step player over public/demo/mindy-in-your-ai.mp4)
 *   proposal  → /live-demo/play?ch=proposal (step player over public/demo/mindy-opportunity-detail.mp4)
 * The AI and proposal chapters need sign-in to use for real; the tour never signs in, so they play
 * the existing product recordings with hotspots on what each frame actually shows.
 */
export type TourArea = 'find' | 'compete' | 'ai' | 'proposal';
export type TourPage = 'map' | 'recompete' | 'contractor' | 'play';

export interface TourStep {
  kind: 'intro' | 'step' | 'wrap';
  title: string;
  body: string;
  /** The page this step shows on. Intro and wrap-up cards show on the chapter's first/last page. */
  page: TourPage;
  /** A DOM target to ring: an element id, or a heading/term whose text starts with this. */
  targetId?: string;
  targetText?: string;
  /** Step-player frame: seconds into the clip, and the hotspot as % of the square stage. */
  clipAt?: number;
  hotspot?: [number, number];
}

export interface TourChapter {
  id: TourArea;
  title: string;
  /** Label on the welcome checklist. */
  label: string;
  clip?: string;
  steps: TourStep[];
}

/** The live example for the competition chapter: both pages verified to render on 2026-11-30. */
export const COMPETE_EXAMPLE = {
  recompete: '/recompetes/leidos-digital-solutions-inc-executive-office-of-the-president--CONT_AWD_11316023F0051OAS_1100_47QTCA20D00E6_4732',
  contractor: '/contractors/leidos-digital-solutions-inc',
} as const;

export const BOOK_DEMO_URL = 'https://calendly.com/admin-getmindy/30min';
export const SIGNUP_URL = '/signup';

export const TOUR_CHAPTERS: TourChapter[] = [
  {
    id: 'find',
    title: 'Find opportunities',
    label: 'Find opportunities (live map)',
    steps: [
      { kind: 'intro', page: 'map', title: 'Find opportunities', body: 'This is the live map with your search. Every pin is real federal data from SAM.gov, USASpending and agency forecasts.' },
      { kind: 'step', page: 'map', targetId: 'hznBtn', title: 'Open now', body: 'Pins marked Open now are contracts you can bid on today. Click any pin to read the notice.' },
      { kind: 'step', page: 'map', targetId: 'hznBtn', title: 'Coming back', body: 'Switch this menu to Coming back to see contracts ending soon that will be re-bid, with who holds them now.' },
      { kind: 'step', page: 'map', targetId: 'hznBtn', title: 'Coming soon', body: 'Coming soon shows agency forecasts: buys planned 6 to 18 months before the solicitation posts.' },
      { kind: 'step', page: 'map', targetId: 'saveSearchBtn', title: 'Save it and get alerts', body: 'Save this search and Mindy emails you new matches every morning.' },
      { kind: 'wrap', page: 'map', title: 'You found your market', body: 'Open now, coming back and coming soon, all from one search.' },
    ],
  },
  {
    id: 'compete',
    title: 'Know your competition',
    label: 'Know your competition (live pages)',
    steps: [
      { kind: 'intro', page: 'recompete', title: 'Know your competition', body: 'This is a real contract that is ending. Mindy shows who holds it, what it is worth and when it comes back.' },
      { kind: 'step', page: 'recompete', targetText: 'Incumbent', title: 'Who holds it now', body: 'The incumbent: the company you would be competing against for the re-bid.' },
      { kind: 'step', page: 'recompete', targetText: 'Current end date', title: 'When it ends', body: 'The current end date. Recompetes usually post months before this.' },
      { kind: 'step', page: 'recompete', targetText: 'Likely rebid window', title: 'When to get ready', body: 'Mindy estimates the rebid window so you can start capture early.' },
      { kind: 'step', page: 'contractor', targetText: 'Recent Federal Awards', title: 'What they have won', body: 'The incumbent’s profile: every recent federal award, from USASpending.' },
      { kind: 'step', page: 'contractor', targetText: 'Contracts expiring soon', title: 'What they could lose next', body: 'Their contracts ending soon: openings for you to bid or team.' },
      { kind: 'wrap', page: 'contractor', title: 'You know who you are up against', body: 'The incumbent, their history and what comes up next.' },
    ],
  },
  {
    id: 'ai',
    title: 'Ask Mindy in your AI',
    label: 'Ask Mindy in your AI',
    clip: '/demo/mindy-in-your-ai.mp4',
    steps: [
      { kind: 'intro', page: 'play', title: 'Ask Mindy in your AI', body: 'Mindy works inside Claude, ChatGPT and Cursor. This is a recording of the real product.' },
      { kind: 'step', page: 'play', clipAt: 1, hotspot: [82, 28], title: 'Ask in plain English', body: 'Type a question like “Find roofing work at the VA in Texas.”' },
      { kind: 'step', page: 'play', clipAt: 1, hotspot: [74, 40], title: 'Answers from real data', body: 'Mindy answers with what is open now and what is coming back, from the official federal record.' },
      { kind: 'step', page: 'play', clipAt: 4, hotspot: [48, 71], title: 'Connect in a minute', body: 'Add one link to your AI and sign in. No API key to copy.' },
      { kind: 'step', page: 'play', clipAt: 7, hotspot: [20, 68], title: 'What you can ask', body: 'Find opportunities, understand a buyer, price your bid and more.' },
      { kind: 'wrap', page: 'play', title: 'Mindy, inside your AI', body: 'Ask in plain English and get answers from real federal data.' },
    ],
  },
  {
    id: 'proposal',
    title: 'Win the proposal',
    label: 'Win the proposal',
    clip: '/demo/mindy-opportunity-detail.mp4',
    steps: [
      { kind: 'intro', page: 'play', title: 'Win the proposal', body: 'From one notice to a bid decision and a draft. This is a recording of the real product.' },
      { kind: 'step', page: 'play', clipAt: 5, hotspot: [13, 76], title: 'Read the whole solicitation', body: 'The scope of work and every attachment, in one view.' },
      { kind: 'step', page: 'play', clipAt: 5, hotspot: [84, 16], title: 'Bid or no-bid', body: 'Run a bid / no-bid check before you spend a week writing.' },
      { kind: 'step', page: 'play', clipAt: 13, hotspot: [15, 37], title: 'Price it right', body: 'See what vendors charge for this work, from GSA rates.' },
      { kind: 'step', page: 'play', clipAt: 17, hotspot: [51, 93], title: 'Generate the proposal', body: 'Mindy drafts the proposal from the solicitation’s own requirements.' },
      { kind: 'wrap', page: 'play', title: 'Ready to bid', body: 'Read it, decide, price it and draft it, in one place.' },
    ],
  },
];

export const TOUR_AREAS: TourArea[] = TOUR_CHAPTERS.map((c) => c.id);

export function chapterFor(id: TourArea): TourChapter {
  const c = TOUR_CHAPTERS.find((x) => x.id === id);
  if (!c) throw new Error(`unknown tour chapter ${id}`);
  return c;
}

/** Steps a chapter counts on the checklist (intro and wrap-up cards included, like Navattic). */
export function chapterStepCount(id: TourArea): number {
  return chapterFor(id).steps.length;
}

/** Areas from a request or a form, deduplicated, in tour order. */
export function normalizeAreas(input: unknown): TourArea[] {
  const raw = Array.isArray(input) ? input : [];
  return TOUR_AREAS.filter((a) => raw.includes(a));
}

/** GHL tags for a tour start: one for the tour, one per chosen area. No event-workflow tags. */
export function liveDemoTags(areas: unknown): string[] {
  return ['live-demo-tour', ...normalizeAreas(areas).map((a) => `live-demo-${a}`)];
}

export interface TourState {
  v: 1;
  areas: TourArea[];
  q: string;
  st: string;
  ci: number;
  si: number;
  done: TourArea[];
  closed: boolean;
}

/** The state the welcome step writes to sessionStorage before the first chapter opens. */
export function initialTourState(areas: TourArea[], q: string, st: string): TourState {
  return { v: 1, areas: normalizeAreas(areas), q: q.trim(), st: st.trim(), ci: 0, si: 0, done: [], closed: false };
}

/** Where the tour opens: the first chosen chapter's first page (same URLs the runtime builds). */
export function tourStartUrl(s: TourState): string {
  const first = chapterFor(s.areas[0]);
  const page = first.steps[0].page;
  if (page === 'map') {
    return `/opportunity-map?q=${encodeURIComponent(s.q)}${s.st ? `&state=${encodeURIComponent(s.st)}` : ''}&horizon=open,recompete,forecast&tour=1`;
  }
  if (page === 'recompete') return `${COMPETE_EXAMPLE.recompete}?tour=1`;
  if (page === 'contractor') return `${COMPETE_EXAMPLE.contractor}?tour=1`;
  return `/live-demo/play?ch=${first.id}&tour=1`;
}
