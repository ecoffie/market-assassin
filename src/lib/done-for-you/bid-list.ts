/**
 * Done-for-you #1 — Weekly bid list. One find_opportunities call → the top 5 open notices to chase, plus a short
 * "coming back" list of expiring contracts when the tool returns one. Every line comes from the returned fields.
 */
import type { DocSection, DocSource } from '@/lib/documents/model';
import { CURRENT_END_LABEL, CURRENT_END_NOTE } from '@/lib/recompete/current-end-label';
import { arr, baseModel, fmtDate, fmtUsd, NOT_AVAILABLE, obj, plain, str, toolSource, type DfyResult, type ToolCaller } from './common';

export interface BidListInput { sells: string; state?: string | null; setAside?: string | null }

const HORIZON_STATUS_TEXT: Record<string, string> = {
  empty: 'Mindy found no open notices that match these words in its copy of SAM.gov. That is not proof the market is empty: try other words for what you sell.',
  unavailable: 'The open-opportunity search was not available for this request.',
};

/** "Why this fits", from returned fields only: the tool's match reason, then the deadline and set-aside. */
export function whyThisFits(it: Record<string, unknown>): string {
  const parts: string[] = [];
  const why = str(it.why_this_matched);
  if (why) parts.push(plain(why).replace(/\.$/, '') + '.');
  const due = fmtDate(it.response_deadline);
  const sa = str(it.set_aside);
  if (due && sa) parts.push(`Responses are due ${due}, and the notice lists the set-aside as ${plain(sa)}.`);
  else if (due) parts.push(`Responses are due ${due}.`);
  else if (sa) parts.push(`The notice lists the set-aside as ${plain(sa)}.`);
  return parts.join(' ') || 'Mindy matched this notice to your search words.';
}

export async function assembleBidList(input: BidListInput, call: ToolCaller): Promise<DfyResult> {
  const sells = input.sells.trim();
  const warnings: string[] = [];
  const args: Record<string, unknown> = {
    query: sells,
    horizons: { open_now: true, coming_back: true, coming_soon: false },
    limit_per_horizon: 10,
    ...(input.state?.trim() ? { location: input.state.trim() } : {}),
    ...(input.setAside?.trim() ? { set_aside: input.setAside.trim() } : {}),
  };
  const run = await call('find_opportunities', args);
  const scope = [input.state?.trim(), input.setAside?.trim()].filter(Boolean).join(' · ');
  const sources: DocSource[] = [toolSource('find', 'find_opportunities', `search for “${sells}”${scope ? ` (${scope})` : ''}`)];
  const model = baseModel(`Weekly bid list: ${sells}`.slice(0, 200), scope ? `Filters: ${scope}` : 'Open federal opportunities to chase this week', sources);

  if (!run.ok) {
    warnings.push(`find_opportunities failed: ${run.error}`);
    model.sections.push({
      id: 'unavail', heading: 'Open opportunities', blocks: [
        { type: 'callout', id: 'unavail-c', tone: 'warning', claim: 'fact', cites: ['find'], text: `${NOT_AVAILABLE}: the opportunity search did not finish, so this list could not be built. Nothing here means there are no opportunities.` },
      ],
    });
    return { model, warnings };
  }

  const horizons = obj(run.result.horizons);
  const open = obj(horizons.open_now);
  const openStatus = str(open.status) ?? 'unavailable';
  // Notices whose words match the work come first; the tool's own order is kept inside each group.
  const openItems = arr(open.items)
    .map((it, i) => ({ it, i, direct: it.evidence_class === 'DIRECT_MATCH' ? 0 : 1 }))
    .sort((a, b) => a.direct - b.direct || a.i - b.i)
    .map((x) => x.it)
    .slice(0, 5);

  const openSec: DocSection = { id: 'open', heading: 'Top open opportunities', blocks: [] };
  model.sections.push(openSec);
  if (!openItems.length) {
    const text = HORIZON_STATUS_TEXT[openStatus] ?? HORIZON_STATUS_TEXT.unavailable;
    openSec.blocks.push({ type: 'callout', id: 'open-none', tone: 'note', claim: 'fact', cites: ['find'], text });
    if (openStatus !== 'empty') warnings.push(`Open now status: ${openStatus}`);
  } else {
    const matched = typeof open.matched_count === 'number' ? open.matched_count : null;
    openSec.blocks.push({
      type: 'paragraph', id: 'open-intro', claim: 'fact', cites: ['find'],
      text: matched !== null
        ? `Mindy matched ${matched} open notices to “${plain(sells)}”. These ${openItems.length} come first in its ranking.`
        : `These ${openItems.length} open notices come first in Mindy's ranking for “${plain(sells)}”.`,
    });
    openItems.forEach((it, i) => {
      const sid = `n${i + 1}`;
      const url = str(it.sam_url);
      const noticeId = str(it.notice_id);
      sources.push({ id: sid, label: `SAM.gov notice ${str(it.solicitation_number) ?? noticeId ?? ''}`.trim(), kind: 'sam_notice', ...(url && /^https?:\/\//.test(url) ? { url } : {}), ...(noticeId ? { recordId: noticeId } : {}) });
      const cites = ['find', sid];
      openSec.blocks.push({ type: 'paragraph', id: `o${i}-t`, claim: 'fact', cites, text: `**${i + 1}. ${plain(str(it.title) ?? 'Untitled notice')}**` });
      openSec.blocks.push({
        type: 'bullets', id: `o${i}-b`, items: [
          { claim: 'fact', cites, text: `Buyer: ${plain([str(it.buyer), str(it.sub_agency)].filter(Boolean).filter((v, k, a) => a.indexOf(v) === k).join(' / ') || NOT_AVAILABLE)}` },
          { claim: 'fact', cites, text: `Due: ${fmtDate(it.response_deadline) ?? NOT_AVAILABLE}` },
          { claim: 'fact', cites, text: `Set-aside: ${plain(str(it.set_aside) ?? 'None listed on the notice')}` },
          { claim: 'fact', cites, text: `Why this fits: ${whyThisFits(it)}` },
          { claim: 'fact', cites, text: `SAM link: ${url ?? NOT_AVAILABLE}` },
        ],
      });
    });
    if (openItems.length < 5) warnings.push(`Only ${openItems.length} open notice(s) returned.`);
  }

  // Coming back: contracts whose current period ends soon and may be competed again. Shown only when the tool returned rows.
  const back = obj(horizons.coming_back);
  const backItems = arr(back.items).slice(0, 5);
  if (backItems.length) {
    const rows = backItems.map((it, i) => {
      const url = str(it.source_url);
      sources.push({ id: `c${i + 1}`, label: `USASpending award ${str(it.piid) ?? str(it.contract_id) ?? ''}`.trim(), kind: 'usaspending', ...(url && /^https?:\/\//.test(url) ? { url } : {}) });
      const currentRaw = str(it.current_end);
      const currentLabel = fmtDate(currentRaw);
      const potentialRaw = str(obj(it.competition).potential_end) ?? str(it.potential_end) ?? str(it.period_of_performance_potential_end);
      const potentialLabel = fmtDate(potentialRaw);
      const currentMs = currentRaw ? Date.parse(currentRaw) : NaN;
      const potentialMs = potentialRaw ? Date.parse(potentialRaw) : NaN;
      const hasLaterOptions = Boolean(potentialLabel) && Number.isFinite(potentialMs) && (!Number.isFinite(currentMs) || potentialMs > currentMs);
      const ends = currentLabel
        ? (hasLaterOptions ? `${currentLabel} (options run to ${potentialLabel})` : currentLabel)
        : (hasLaterOptions ? `options run to ${potentialLabel}` : null);
      return {
        work: plain(str(it.title) ?? NOT_AVAILABLE),
        buyer: str(it.buyer) ? plain(str(it.buyer)!) : null,
        holder: str(it.incumbent_name) ? plain(str(it.incumbent_name)!) : null,
        ends,
        value: str(it.value_label) ?? fmtUsd(it.total_obligation),
      };
    });
    model.sections.push({
      id: 'back', heading: 'Coming back: contracts with current period ending soon', blocks: [
        { type: 'paragraph', id: 'back-intro', claim: 'fact', cites: ['find'], text: `These contracts have a current period ending soon and may be competed again. ${CURRENT_END_NOTE} The current holder and period dates come from the award record; a new solicitation is not guaranteed.` },
        {
          type: 'table', id: 'back-t', claim: 'fact', cites: ['find', ...rows.map((_, i) => `c${i + 1}`)],
          columns: [{ key: 'work', label: 'Work' }, { key: 'buyer', label: 'Buyer' }, { key: 'holder', label: 'Current holder' }, { key: 'ends', label: CURRENT_END_LABEL }, { key: 'value', label: 'Value', align: 'right' }],
          rows,
        },
      ],
    });
  } else if (str(back.status) === 'unavailable') {
    warnings.push('Coming back (recompetes) was unavailable.');
  }

  model.sections.push({
    id: 'about', heading: 'How to use this list', role: 'about', blocks: [
      { type: 'paragraph', id: 'about-p', claim: 'context', text: 'Open each SAM link, read the full notice and its attachments, and confirm you can meet the requirements before you start writing. Mindy ranks notices by how well their words match what you sell; it does not check whether your firm qualifies.' },
    ],
  });
  return { model, warnings };
}
