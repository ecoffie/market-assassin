import PublicShell from '@/components/public-site/PublicShell';
import { Container } from '@/components/public-site/ui';
import OutcomeStory from '@/components/public-site/OutcomeStory';
import { PLACEHOLDER_OUTCOME } from '@/lib/public-site/worked-outcomes-placeholder';

/**
 * The worked-outcome template with its one placeholder story. Design fixture only: noindex, and 404
 * in production (see ../layout.tsx). Real stories publish under /customers/outcomes/<slug> once Eric
 * has the customer's written permission.
 */
export default function WorkedOutcomeFixture() {
  return (
    <PublicShell>
      <Container width="prose">
        <OutcomeStory outcome={PLACEHOLDER_OUTCOME} />
      </Container>
    </PublicShell>
  );
}
