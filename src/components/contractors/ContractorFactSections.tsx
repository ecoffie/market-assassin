/**
 * The dated fact sections of a listed contractor profile (src/lib/seo/contractor-facts.ts). Server component.
 * Every section states the date its data runs to. A value the source does not hold reads "Not stated".
 */
import Link from 'next/link';
import { addMonths, changePct, RECOMPETE_MONTHS, type ContractorFacts } from '@/lib/seo/contractor-facts';
import { formatMoneyCompact as fmtMoney } from '@/lib/format-money';
import type { RecompeteLink } from '@/lib/seo/recompetes';
import type { UpcomingWork } from '@/lib/seo/contractor-upcoming';

const NOT_STATED = 'Not stated';

export function factDate(iso: string): string {
  const d = new Date(`${iso.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime())
    ? NOT_STATED
    : d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

function Section({ title, asOf, children }: { title: string; asOf: string; children: React.ReactNode }) {
  return (
    <section className="mx-auto max-w-6xl px-6 pb-10">
      <h2 className="text-2xl font-bold mb-1 font-(family-name:--mp-font-serif)">{title}</h2>
      <p className="text-sm text-(--mp-muted) mb-4">{asOf}</p>
      {children}
    </section>
  );
}

function Fact({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div className="rounded-lg border border-(--mp-line) bg-(--mp-surface) p-5">
      <p className="text-xs uppercase tracking-wider text-(--mp-muted)">{label}</p>
      <p className="mt-1 text-xl font-semibold text-(--mp-ink)">{value}</p>
      {note && <p className="mt-1 text-sm text-(--mp-muted)">{note}</p>}
    </div>
  );
}

export function changeText(f: ContractorFacts): string {
  if (f.latest12.contracts === 0) return NOT_STATED;
  const c = changePct(f);
  if (c === null) return 'No positive obligations in the prior 12 months to compare with';
  if (Math.abs(c) < 0.5) return 'About the same';
  return `${c > 0 ? 'Up' : 'Down'} ${Math.abs(c) >= 1000 ? 'more than 1,000' : Math.abs(c).toFixed(0)}%`;
}

function sizeText(s: ContractorFacts['size']): { value: string; note?: string } {
  if (!s) return { value: NOT_STATED };
  const primary = s.primaryNaics ? ` for its primary NAICS, ${s.primaryNaics}` : '';
  const value = s.primarySmall === true ? 'Small business' : s.primarySmall === false ? 'Other than small' : NOT_STATED;
  const answered = s.smallCount + s.notSmallCount;
  const base = s.primarySmall === null ? `SAM.gov gives no single size answer${primary}.` : `SAM.gov size${primary}.`;
  return { value, note: answered > 0 ? `${base} Small under ${s.smallCount} of the ${answered} NAICS codes with a yes or no answer.` : base };
}

export function RecordSections({ facts }: { facts: ContractorFacts }) {
  const { latest12: l, prior12: p, largestCustomer, ranks, certifications: c } = facts;
  const window = `${factDate(l.start)} to ${factDate(l.end)}`;
  const size = sizeText(facts.size);
  return (
    <>
      <Section
        title="Latest 12 months"
        asOf={`${window}. Source: Mindy's USAspending copy through ${factDate(facts.awardsThrough)}, which can miss recently published actions. Defense contract actions are published about 90 days late, so the period ends with the last month Defense has fully reported.`}
      >
        {l.contracts === 0 ? (
          <p className="text-(--mp-body)">USAspending shows no award actions for this company in this period.</p>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <Fact label="Net obligations" value={fmtMoney(l.obligated)} note={`On ${l.contracts.toLocaleString()} contract${l.contracts === 1 ? '' : 's'} with an award action`} />
            <Fact label="Change from the prior 12 months" value={changeText(facts)} note={p.contracts > 0 ? `${fmtMoney(p.obligated)} from ${factDate(p.start)} to ${factDate(p.end)}` : undefined} />
            <Fact
              label="Largest customer"
              value={largestCustomer?.agency ?? NOT_STATED}
              note={largestCustomer ? `${fmtMoney(largestCustomer.obligated)} in net obligations` : undefined}
            />
          </div>
        )}
      </Section>

      <Section
        title="Business size and certifications"
        asOf={[
          facts.size && `Size from the SAM.gov extract of ${factDate(facts.size.asOf)} for ${facts.size.legalName} (UEI ${facts.size.uei}).`,
          c && `Certifications checked ${factDate(c.checkedAt)} (UEI ${c.uei}).`,
        ].filter(Boolean).join(' ') || `As of ${factDate(facts.builtOn)}.`}
      >
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Fact label="Business size" value={size.value} note={size.note} />
          <Fact
            label="SBA certifications in SAM.gov"
            value={c ? (c.held.length ? c.held.join(', ') : 'None listed') : NOT_STATED}
            note="8(a), HUBZone, SDVOSB and WOSB"
          />
        </div>
      </Section>

      {ranks.length > 0 && (
        <Section title="Rank in its largest markets" asOf={`Ranked by net obligations from ${window}, among companies with positive net obligations. Source: Mindy's USAspending copy through ${factDate(facts.awardsThrough)}.`}>
          <div className="overflow-x-auto rounded-lg border border-(--mp-line) bg-(--mp-surface)">
            <table className="w-full text-sm">
              <thead className="bg-(--mp-wash) text-xs uppercase tracking-wider text-(--mp-muted)">
                <tr>
                  <th className="text-left px-4 py-3">Agency</th>
                  <th className="text-left px-4 py-3">NAICS</th>
                  <th className="text-right px-4 py-3">Net obligations</th>
                  <th className="text-right px-4 py-3">Rank</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-(--mp-line)">
                {ranks.map((r) => (
                  <tr key={`${r.agency}|${r.naics}`}>
                    <td className="px-4 py-3 text-(--mp-body)">{r.agency}</td>
                    <td className="px-4 py-3 text-(--mp-body)">
                      <Link href={`/naics/${r.naics}`} className="font-(family-name:--mp-font-mono) text-(--mp-navy) hover:underline">{r.naics}</Link>
                      {r.naicsDescription && <span className="block text-xs text-(--mp-muted)">{r.naicsDescription}</span>}
                    </td>
                    <td className="px-4 py-3 text-right font-(family-name:--mp-font-mono) text-(--mp-navy)">{fmtMoney(r.obligated)}</td>
                    <td className="px-4 py-3 text-right text-(--mp-ink) whitespace-nowrap">{r.rank.toLocaleString()} of {r.of.toLocaleString()}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Section>
      )}
    </>
  );
}

const LIST = 'divide-y divide-(--mp-line) rounded-lg border border-(--mp-line) bg-(--mp-surface)';

export function EndingContracts({ name, rows, asOf }: { name: string; rows: RecompeteLink[]; asOf: string }) {
  return (
    <Section title={`Contracts ending in the next ${RECOMPETE_MONTHS} months`} asOf={`As of ${factDate(asOf)}, through ${factDate(addMonths(asOf, RECOMPETE_MONTHS))}. Current period of performance, before any unexercised option. Source: USAspending.`}>
      {rows.length === 0 ? (
        <p className="text-(--mp-body)">Mindy&apos;s contract records show none for {name} in this period.</p>
      ) : (
        <ul className={LIST}>
          {rows.map((r) => (
            <li key={r.contract_id} className="flex items-baseline justify-between gap-4 px-4 py-2.5">
              <Link href={r.href} className="text-sm text-(--mp-navy) hover:underline">
                {r.agency || 'Agency not stated'}
                {r.piid && <span className="ml-2 font-(family-name:--mp-font-mono) text-xs text-(--mp-muted)">{r.piid}</span>}
              </Link>
              <span className="shrink-0 text-right text-xs text-(--mp-muted)">
                ends {r.end ? factDate(r.end) : 'date not stated'}
                {r.value != null && <span className="block font-(family-name:--mp-font-mono)">{fmtMoney(r.value)}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
      <p className="mt-3 text-sm">
        <Link href="/recompetes" className="text-(--mp-navy) hover:underline">All contracts expiring soon →</Link>
      </p>
    </Section>
  );
}

export function UpcomingSections({ work, asOf, hasMarkets }: { work: UpcomingWork; asOf: string; hasMarkets: boolean }) {
  if (!hasMarkets) return null;
  return (
    <Section title="Upcoming work in the same agencies and NAICS" asOf={`As of ${factDate(asOf)}. Same buying agency and NAICS code as the markets ranked above. Sources: agency procurement forecasts and SAM.gov.`}>
      <div className="grid grid-cols-1 gap-6 md:grid-cols-2">
        <div>
          <h3 className="mb-2 text-lg font-semibold">Forecasts</h3>
          {work.forecasts.length === 0 ? (
            <p className="text-sm text-(--mp-body)">No upcoming forecast in Mindy&apos;s copy of the agency forecasts.</p>
          ) : (
            <ul className={LIST}>
              {work.forecasts.map((f) => (
                <li key={f.href} className="px-4 py-2.5">
                  <Link href={f.href} className="text-sm text-(--mp-navy) hover:underline">{f.title}</Link>
                  <p className="text-xs text-(--mp-muted)">
                    {[f.agency, `NAICS ${f.naics}`, f.period, f.value, f.syncedOn && `read ${factDate(f.syncedOn)}`].filter(Boolean).join(' · ')}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
        <div>
          <h3 className="mb-2 text-lg font-semibold">Open notices</h3>
          {work.notices.length === 0 ? (
            <p className="text-sm text-(--mp-body)">No open notice due more than a week from now.</p>
          ) : (
            <ul className={LIST}>
              {work.notices.map((n) => (
                <li key={n.href} className="px-4 py-2.5">
                  <Link href={n.href} className="text-sm text-(--mp-navy) hover:underline">{n.title}</Link>
                  <p className="text-xs text-(--mp-muted)">
                    {[n.agency, `NAICS ${n.naics}`, n.type, `responses due ${factDate(n.deadline)}`].filter(Boolean).join(' · ')}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </div>
      </div>
    </Section>
  );
}
