import type { Metadata } from 'next';
import Link from 'next/link';
import { TOUR_CHAPTERS } from '@/lib/public-site/live-tour/config';

/**
 * /live-demo/play?ch=ai|proposal — the step player for the tour chapters that need sign-in to use
 * for real. It plays the existing product recording on a square stage (#tourStage / #tourVideo);
 * the tour runtime pauses it on each step's frame and places the hotspot. Without the tour it is a
 * plain looping clip with a way into the tour.
 */
export const metadata: Metadata = {
  title: 'Mindy tour',
  robots: { index: false, follow: true },
};

const CLIP_CHAPTERS = TOUR_CHAPTERS.filter((c) => c.clip);

export default async function PlayPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const sp = await searchParams;
  const id = typeof sp.ch === 'string' ? sp.ch : '';
  const chapter = CLIP_CHAPTERS.find((c) => c.id === id) ?? CLIP_CHAPTERS[0];
  const poster = chapter.clip!.replace(/\.mp4$/, '.jpg');
  return (
    <main className="bg-(--mp-paper) px-4 py-8 text-(--mp-ink) sm:py-10">
      <div className="mx-auto w-full max-w-3xl">
        <p className="text-sm font-semibold uppercase tracking-wide text-(--mp-navy)">Mindy tour · product recording</p>
        <h1 className="mt-2 text-2xl font-bold tracking-tight sm:text-3xl font-(family-name:--mp-font-serif)">{chapter.title}</h1>
        <div
          id="tourStage"
          className="relative mx-auto mt-6 aspect-square w-full max-w-[600px] overflow-hidden rounded-2xl border border-(--mp-line) bg-(--mp-surface)"
        >
          <video
            id="tourVideo"
            src={chapter.clip}
            poster={poster}
            muted
            loop
            playsInline
            autoPlay
            preload="auto"
            aria-label={`${chapter.title}: a recording of the Mindy product`}
            className="block h-full w-full object-contain"
          />
        </div>
        <p className="mt-6 text-center text-sm text-(--mp-muted)">
          <Link href="/live-demo" className="text-(--mp-navy) underline underline-offset-2">
            Take the full tour
          </Link>
        </p>
      </div>
    </main>
  );
}
