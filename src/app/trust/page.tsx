import type { Metadata } from 'next';
import PublicShell from '@/components/public-site/PublicShell';
import { ButtonLink, Chip, Container, Eyebrow, Heading, Panel, Section, Standfirst, TextLink } from '@/components/public-site/ui';
import { TRUST_CONTACT_EMAIL, TRUST_PROMISES } from '@/lib/public-site/trust-content';

export const metadata: Metadata = {
  title: 'Your data is yours — Mindy',
  description:
    'How Mindy protects the information in your vault: workspace isolation, database-level access control, no model training on your data, and one-click export or delete.',
  alternates: { canonical: '/trust' },
  robots: { index: true, follow: true },
};

/**
 * Data Trust page. Public and indexable at /trust (it used to live at /app/trust, which robots.txt
 * blocks under /app/). Customer-facing, plain-language. Every claim maps to a shipped, verified
 * control; the copy lives in src/lib/public-site/trust-content.ts and is unchanged from the old page.
 * The old /app/trust URL and /security redirect here (src/lib/seo/trust-alias-redirects.ts).
 */
export default function TrustPage() {
  return (
    <PublicShell>
      <Container width="prose">
        <Section>
          <Eyebrow accent>Data trust</Eyebrow>
          <Heading as="h1" variant="display">Your data is yours.</Heading>
          <Standfirst>
            You put your most sensitive information into Mindy — your company details, real contract history, team,
            and documents. Here’s exactly how we protect it, and what you can do with it. Every promise below is
            something we’ve built and can point to, not a slogan.
          </Standfirst>
        </Section>

        <Section>
          <div style={{ display: 'grid', gap: 16 }}>
            {TRUST_PROMISES.map((p) => (
              <Panel key={p.claim}>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: '6px 12px' }}>
                  <Heading as="h2" variant="subtitle" style={{ margin: 0 }}>{p.claim}</Heading>
                  <Chip tone="ok">{p.how}</Chip>
                </div>
                <p className="mp-prose" style={{ margin: '10px 0 0' }}>{p.detail}</p>
              </Panel>
            ))}
          </div>
        </Section>

        <Section>
          <Panel>
            <Heading as="h2" variant="subtitle" style={{ margin: 0 }}>What not to upload</Heading>
            <p className="mp-prose" style={{ margin: '10px 0 0' }}>
              Do not upload classified information or Controlled Unclassified Information (CUI). Mindy is not
              authorized to process these materials.
            </p>
          </Panel>
        </Section>

        <Section>
          <Panel>
            <Heading as="h2" variant="subtitle" style={{ margin: 0 }}>What we’re still building</Heading>
            <div className="mp-prose" style={{ marginTop: 10 }}>
              <p>
                We’re honest about the roadmap. For teams and agencies that need it, we’re adding organization-level
                workspaces and, where a contract requires it, deployment inside your own government-authorized cloud
                environment. Ask us — we’ll tell you exactly where a capability stands today.
              </p>
              <p style={{ marginBottom: 0 }}>
                Need these commitments in writing — a signed DPA, SSO, audit logs, or an isolated workspace holding
                your own past performance and pipeline? <TextLink href="/trust/enterprise">See the Enterprise program</TextLink>.
              </p>
            </div>
          </Panel>
        </Section>

        <Section>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
            <ButtonLink href="/app?panel=vault">Go to your vault</ButtonLink>
            <ButtonLink href="/privacy" variant="secondary">Read the full privacy policy</ButtonLink>
          </div>
          <p className="mp-meta" style={{ display: 'block', margin: '28px 0 0' }}>
            Questions about how your data is handled? Email{' '}
            <TextLink href={`mailto:${TRUST_CONTACT_EMAIL}`}>{TRUST_CONTACT_EMAIL}</TextLink>.
          </p>
        </Section>
      </Container>
    </PublicShell>
  );
}
