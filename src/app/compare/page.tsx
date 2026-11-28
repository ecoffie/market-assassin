/**
 * /compare — hub for all "<competitor> alternative" pages (Phase 3 SEO).
 * Links the data-driven comparisons + the bespoke GovWin / SAM.gov pages.
 */
import { PRICE_LABEL } from '@/lib/mcp/packages';
import type { Metadata } from 'next';
import Link from 'next/link';
import { COMPETITORS } from '@/data/competitors';

export const metadata: Metadata = {
  title: 'Compare Mindy to GovWin, HigherGov, GovTribe & more — Federal Market Intelligence',
  description:
    `How Mindy stacks up against GovWin, HigherGov, GovTribe, Bloomberg Government, and SAM.gov for federal market intelligence. ${PRICE_LABEL.proMonthly} Pro with a 14-day free trial, no sales call.`,
  alternates: { canonical: 'https://getmindy.ai/compare' },
  keywords: ['federal market intelligence comparison', 'govcon software comparison', 'mindy vs', 'best federal contracting software', 'govwin alternative', 'highergov alternative'],
};

const BESPOKE = [
  { slug: 'govwin', name: 'GovWin (Deltek)' },
  { slug: 'sam-gov', name: 'SAM.gov' },
];

export default function CompareHub() {
  const all = [
    ...BESPOKE,
    ...COMPETITORS.map((c) => ({ slug: c.slug, name: c.name })),
  ];
  return (
    <main className="bg-(--mp-paper) text-(--mp-ink)">
      <div className="max-w-3xl mx-auto px-4 py-16">
        <h1 className="text-3xl md:text-4xl font-bold font-(family-name:--mp-font-serif)">How Mindy compares</h1>
        <p className="text-(--mp-body) mt-4 text-lg">
          Honest comparisons of Mindy vs. the other federal market-intelligence tools — including the
          tradeoffs. {PRICE_LABEL.proMonthly} Pro with a 14-day free trial, no enterprise sales call.
        </p>
        <div className="mt-8 grid sm:grid-cols-2 gap-3">
          {all.map((x) => (
            <Link
              key={x.slug}
              href={`/compare/${x.slug}`}
              className="block border border-(--mp-line) rounded-lg p-5 hover:border-(--mp-navy) hover:bg-(--mp-surface) transition-colors"
            >
              <div className="font-semibold text-(--mp-ink)">Mindy vs {x.name}</div>
              <div className="text-sm text-(--mp-navy) mt-1">See the comparison →</div>
            </Link>
          ))}
        </div>
        <div className="mt-10 text-center">
          <Link href="/pricing" className="inline-block bg-(--mp-navy) hover:bg-(--mp-navy-hover) text-white font-semibold rounded-lg px-7 py-3">Start 14-day free trial →</Link>
        </div>
      </div>
    </main>
  );
}
