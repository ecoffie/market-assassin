import type { Metadata } from 'next';
import { Container, Section, Eyebrow, Heading, Standfirst } from '@/components/public-site/ui';
import { LAZY_CONTRACTORS_BLUEPRINT as EVENT, lazyBlueprintClaimState } from '@/lib/events/lazy-contractors-blueprint';
import ClaimForm from './ClaimForm';

export const dynamic = 'force-dynamic';

export const metadata: Metadata = {
  title: `Claim your ${EVENT.claimCredits.toLocaleString('en-US')} free Mindy credits — ${EVENT.title} | Mindy`,
  description: `Claim ${EVENT.claimCredits.toLocaleString('en-US')} free Mindy credits during ${EVENT.title}.`,
  robots: { index: false, follow: false },
};

export default function ClaimPage() {
  const state = lazyBlueprintClaimState();
  return (
    <main>
      <Section>
        <Container width="prose">
          <Eyebrow accent>{EVENT.title} · Open through Monday</Eyebrow>
          <Heading as="h1" variant="display">Claim your {EVENT.claimCredits.toLocaleString('en-US')} free Mindy credits</Heading>
          <Standfirst style={{ marginTop: 18 }}>
            Thanks for joining Mindy Day. Sign in to your Mindy account and we&apos;ll add{' '}
            {EVENT.claimCredits.toLocaleString('en-US')} credits to your account right away.
          </Standfirst>
          <div style={{ marginTop: 28 }}>
            <ClaimForm initialState={state} credits={EVENT.claimCredits} />
          </div>
        </Container>
      </Section>
    </main>
  );
}
