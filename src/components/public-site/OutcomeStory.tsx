import { Chip, Eyebrow, Heading, Panel, Section, SectionHeader, Standfirst, TextLink } from '@/components/public-site/ui';
import { OUTCOME_STAGE_LABEL, displayName, type WorkedOutcome } from '@/lib/public-site/worked-outcomes';

/**
 * A worked outcome, in four parts: Before / Found / Did / Where it stands. Presentation only; what may
 * be shown (and whether the company is named) is decided in src/lib/public-site/worked-outcomes.ts.
 */
export default function OutcomeStory({ outcome }: { outcome: WorkedOutcome }) {
  const stage = outcome.whereItStands.stage;
  return (
    <article>
      <Section>
        <Eyebrow accent>Worked outcome</Eyebrow>
        <Heading as="h1" variant="display">{outcome.headline}</Heading>
        <Standfirst>{displayName(outcome)}</Standfirst>
      </Section>

      <Section>
        <SectionHeader title="Before" />
        <p className="mp-prose" style={{ margin: '12px 0 0' }}>{outcome.before}</p>
      </Section>

      <Section>
        <SectionHeader title="What Mindy found" />
        <List items={outcome.found} />
      </Section>

      <Section>
        <SectionHeader title="What they did" />
        <List items={outcome.did} />
      </Section>

      <Section>
        <Panel>
          <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: '6px 12px' }}>
            <Heading as="h2" variant="subtitle" style={{ margin: 0 }}>Where it stands</Heading>
            <Chip tone={stage === 'won' ? 'ok' : 'neutral'}>{OUTCOME_STAGE_LABEL[stage]}</Chip>
          </div>
          <p className="mp-prose" style={{ margin: '10px 0 0' }}>{outcome.whereItStands.detail}</p>
        </Panel>
      </Section>

      {outcome.sources.length > 0 && (
        <Section>
          <SectionHeader title="Sources" />
          <ul className="mp-prose" style={{ margin: '12px 0 0', paddingLeft: '1.3em', listStyle: 'disc' }}>
            {outcome.sources.map((s) => (
              <li key={s.label} style={{ margin: '0 0 .4em' }}>
                {s.url ? <TextLink href={s.url}>{s.label}</TextLink> : s.label}
              </li>
            ))}
          </ul>
        </Section>
      )}
    </article>
  );
}

function List({ items }: { items: string[] }) {
  return (
    <ul className="mp-prose" style={{ margin: '12px 0 0', paddingLeft: '1.3em', listStyle: 'disc' }}>
      {items.map((t) => (
        <li key={t} style={{ margin: '0 0 .5em' }}>{t}</li>
      ))}
    </ul>
  );
}
