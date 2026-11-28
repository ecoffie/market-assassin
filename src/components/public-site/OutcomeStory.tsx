import { Chip, Eyebrow, Heading, Section, SectionHeader, Standfirst, TextLink } from '@/components/public-site/ui';
import { OUTCOME_STAGE_LABEL, displayName, type WorkedOutcome } from '@/lib/public-site/worked-outcomes';

/**
 * A worked outcome as four short paragraphs, in Eric's order: Before → Found → Did → Where it stands.
 * What Mindy found and what the person did are separate paragraphs. Presentation only: whether a story
 * may run (and whether the company is named) is decided in src/lib/public-site/worked-outcomes.ts.
 * One short page per outcome; no logos.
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

      <Part title="Before" text={outcome.beliefBefore} />
      <Part title="What Mindy found" text={outcome.specificFinding} />
      <Part title="What they did" text={outcome.whatTheyDid} />
      <Section>
        <div className="mp-section-h">
          <h2 className="mp-label">Where it stands</h2>
          <Chip tone={stage === 'won' ? 'ok' : 'neutral'}>{OUTCOME_STAGE_LABEL[stage]}</Chip>
        </div>
        <p className="mp-prose" style={{ margin: '12px 0 0' }}>{outcome.whereItStands.detail}</p>
      </Section>

      {outcome.sources.length > 0 && (
        <Section>
          <SectionHeader title="Sources" />
          <ul className="mp-meta" style={{ display: 'block', margin: '12px 0 0', paddingLeft: '1.3em', listStyle: 'disc' }}>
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

function Part({ title, text }: { title: string; text: string }) {
  return (
    <Section>
      <SectionHeader title={title} />
      <p className="mp-prose" style={{ margin: '12px 0 0' }}>{text}</p>
    </Section>
  );
}
