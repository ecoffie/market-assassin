import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Container } from '@/components/public-site/ui';
import OutcomeStory from '@/components/public-site/OutcomeStory';
import { publishedOutcome, publishedOutcomes } from '@/lib/public-site/worked-outcomes';

/**
 * /customers/outcomes/<slug>: one customer's worked outcome. Only stories with the customer's written
 * permission recorded are published (src/lib/public-site/worked-outcomes.ts); every other slug is 404.
 * The registry ships empty, so this route serves nothing until Eric adds a permitted story.
 */
export const dynamicParams = false;

export function generateStaticParams() {
  return publishedOutcomes().map((o) => ({ slug: o.slug }));
}

export async function generateMetadata({ params }: { params: Promise<{ slug: string }> }): Promise<Metadata> {
  const { slug } = await params;
  const o = publishedOutcome(slug);
  if (!o) return { robots: { index: false, follow: false } };
  return { title: `${o.headline} | Mindy`, alternates: { canonical: `/customers/outcomes/${o.slug}` } };
}

export default async function OutcomePage({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const o = publishedOutcome(slug);
  if (!o) notFound();
  return (
    <Container width="prose">
      <OutcomeStory outcome={o} />
    </Container>
  );
}
