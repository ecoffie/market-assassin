import type { Metadata } from 'next';
import PublicShell from '@/components/public-site/PublicShell';
import { Breadcrumbs, ButtonLink, Chip, Container, Eyebrow, Heading, Panel, Section, SectionHeader, Standfirst, TextLink } from '@/components/public-site/ui';
import {
  DESIGN_PARTNER_POINTS,
  ENTERPRISE_CAPABILITIES,
  ENTERPRISE_HOW,
  TRUST_CONTACT_EMAIL,
  type CapabilityStatus,
} from '@/lib/public-site/trust-content';

export const metadata: Metadata = {
  title: 'Mindy Enterprise — your data, your edge',
  description:
    'Enterprise adds a signed DPA, contractual zero-retention, SSO and audit logs, and an isolated workspace where your own past performance, teaming roster, and pipeline ground Mindy’s analysis.',
  alternates: { canonical: '/trust/enterprise' },
  robots: { index: true, follow: true },
};

/**
 * Enterprise program page, the paid tier on top of /trust. A reader sees the free, already-true baseline
 * FIRST, then the paid tier; never the reverse (docs/PRD-data-trust-layer.md). Capabilities are marked
 * `live` or `building` and render different chips; never relabel a `building` item as live.
 */
function StatusChip({ status }: { status: CapabilityStatus }) {
  return status === 'live' ? <Chip tone="ok">Available now</Chip> : <Chip tone="warn">In build — design partners</Chip>;
}

function Points({ items }: { items: { bold: string; rest: string }[] }) {
  return (
    <ul className="mp-prose" style={{ margin: '12px 0 0', paddingLeft: '1.3em', listStyle: 'disc' }}>
      {items.map((p) => (
        <li key={p.bold} style={{ margin: '0 0 .4em' }}>
          <strong>{p.bold}</strong> {p.rest}
        </li>
      ))}
    </ul>
  );
}

export default function EnterprisePage() {
  return (
    <PublicShell>
      <Container width="prose">
        <Section>
          <Breadcrumbs items={[{ label: 'Data trust', href: '/trust' }, { label: 'Enterprise' }]} />
          <div style={{ marginTop: 18 }}><Eyebrow accent>Enterprise program</Eyebrow></div>
          <Heading as="h1" variant="display">Your data, your edge.</Heading>
          <Standfirst>
            For teams that want Mindy’s federal-contracting intelligence grounded in their <strong>own private assets</strong> — with
            the security controls and contractual terms an enterprise requires.
          </Standfirst>
        </Section>

        <Section>
          <Panel>
            <Heading as="h2" variant="subtitle" style={{ margin: 0 }}>The baseline — already true, and it stays standard</Heading>
            <div className="mp-prose" style={{ marginTop: 12 }}>
              <p>
                <strong>When you use Mindy over MCP, connected to your own AI client, the analysis stays on your side.</strong>{' '}
                The reasoning happens in your client and your model. What Mindy receives are discrete lookups — a NAICS
                code, an agency, a UEI — not your conclusions. A handful of tools accept a short plain-language topic;
                those words transit the request, and nothing more. The comparison you’re actually drawing is assembled
                on your side, and we never see it.
              </p>
              <p>
                What we keep is the tool name, the credits it cost, and whether it succeeded —{' '}
                <strong>never the arguments you passed. There is no column for them.</strong> Those records are keyed to
                your account alone: never pooled across customers, never used to train anything shared.
              </p>
              <p className="mp-meta" style={{ display: 'block', marginBottom: 0 }}>
                Using the Mindy web app instead is a different boundary — there, chat runs on our servers under the
                protections described on <TextLink href="/trust">the data-trust page</TextLink>. Both are private to
                you; only MCP keeps the analysis itself entirely on your side.
              </p>
            </div>
          </Panel>
          <p className="mp-standfirst" style={{ textAlign: 'center', maxWidth: 'none' }}>
            Enterprise doesn’t unlock privacy — it <strong>formalizes</strong> it, and builds capability on top.
          </p>
        </Section>

        <Section>
          <SectionHeader title="What Enterprise adds" />
          <div style={{ display: 'grid', gap: 16, marginTop: 16 }}>
            {ENTERPRISE_CAPABILITIES.map((c) => (
              <Panel key={c.n}>
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: '6px 12px' }}>
                  <Heading as="h3" variant="subtitle" style={{ margin: 0 }}>
                    <span className="mp-num" style={{ marginRight: 8 }}>{c.n}</span>
                    {c.title}
                  </Heading>
                  <StatusChip status={c.status} />
                </div>
                {c.lede && <p className="mp-prose" style={{ margin: '10px 0 0' }}>{c.lede}</p>}
                <Points items={c.points} />
                {c.kicker && <p className="mp-meta" style={{ display: 'block', margin: '12px 0 0' }}>{c.kicker}</p>}
              </Panel>
            ))}
          </div>
        </Section>

        <Section>
          <SectionHeader title="How it works" />
          <dl style={{ display: 'grid', gap: 14, margin: '16px 0 0' }}>
            {ENTERPRISE_HOW.map((h) => (
              <div key={h.term}>
                <dt className="mp-label">{h.term}</dt>
                <dd className="mp-prose" style={{ margin: '4px 0 0' }}>{h.detail}</dd>
              </div>
            ))}
          </dl>
        </Section>

        <Section>
          <Panel>
            <Heading as="h2" variant="subtitle" style={{ margin: 0 }}>Design-Partner Program</Heading>
            <p className="mp-prose" style={{ margin: '10px 0 0' }}>
              Mindy Enterprise is launching with a small number of design partners who help shape it. As an early
              partner you get:
            </p>
            <Points items={DESIGN_PARTNER_POINTS.map(([bold, rest]) => ({ bold, rest }))} />
            <p className="mp-meta" style={{ display: 'block', margin: '12px 0 0' }}>
              Ideal for firms putting live pursuit strategy through Mindy who need their own data in the loop and their
              controls in writing.
            </p>
          </Panel>
        </Section>

        <Section>
          <Panel>
            <Heading as="h2" variant="subtitle" style={{ margin: 0 }}>Next step</Heading>
            <p className="mp-prose" style={{ margin: '10px 0 16px' }}>
              A 20-minute scoping call to walk the data boundary, confirm which controls matter most to your team, and
              shape the design-partner terms.
            </p>
            <ButtonLink href={`mailto:${TRUST_CONTACT_EMAIL}?subject=Mindy%20Enterprise%20%E2%80%94%20scoping%20call`}>
              Request a scoping call
            </ButtonLink>
          </Panel>
          <p className="mp-meta" style={{ display: 'block', margin: '28px 0 0' }}>
            Questions about how your data is handled today? Read <TextLink href="/trust">our data-trust promises</TextLink> or
            email <TextLink href={`mailto:${TRUST_CONTACT_EMAIL}`}>{TRUST_CONTACT_EMAIL}</TextLink>.
          </p>
        </Section>
      </Container>
    </PublicShell>
  );
}
