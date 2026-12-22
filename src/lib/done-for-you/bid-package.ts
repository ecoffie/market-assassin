/**
 * Done-for-you #2 — Bid / no-bid package. lookup_solicitation → notice id → get_solicitation_incumbent +
 * extract_compliance_matrix (in parallel), plus evaluate_bid_decision's framework shown as questions to answer.
 * No score is computed or invented: the customer answers the gates and rates the factors.
 */
import type { DocSection, DocSource } from '@/lib/documents/model';
import { arr, baseModel, fmtDeadline, fmtUsd, NOT_AVAILABLE, num, obj, plain, str, toolSource, type DfyResult, type ToolCaller } from './common';

export interface BidPackageInput { solicitation: string }

const MAX_REQUIREMENTS = 40;

function unavailableSection(id: string, heading: string, cite: string, what: string): DocSection {
  return { id, heading, blocks: [{ type: 'callout', id: `${id}-u`, tone: 'warning', claim: 'fact', cites: [cite], text: `${NOT_AVAILABLE}: ${what}` }] };
}

/**
 * What a not-biddable lookup item means, in the customer's words. An unconfirmed notice (unknown status: its text could
 * not be read) may still be open, so it is never called closed or "not open for bids"; a withdrawn or vehicle-restricted
 * one says why; only a notice that has ended is "not open for bids".
 */
export function statusCaveat(item: Record<string, unknown>): string {
  if (item.not_biddable !== true) return '';
  const status = str(item.status);
  const text = obj(item.notice_text);
  if (status === 'unknown') return ' (not confirmed: the notice text could not be read, so Mindy cannot say whether it is still open; verify on SAM.gov before bidding)';
  if (text.withdrawn === true) return " (the notice's own latest text says it no longer stands: not open for bids)";
  if (text.restricted === true && status === 'open') return ' (open to existing vehicle holders or one source only: not open for a new bidder)';
  return ' (not open for bids)';
}

export async function assembleBidPackage(input: BidPackageInput, call: ToolCaller): Promise<DfyResult> {
  const q = input.solicitation.trim();
  const warnings: string[] = [];
  const sources: DocSource[] = [toolSource('lookup', 'lookup_solicitation', `“${q}”`)];
  const model = baseModel(`Bid / no-bid package: ${q}`.slice(0, 200), 'Summary, incumbent, requirements and the go/no-go questions', sources);

  const look = await call('lookup_solicitation', { query: q });
  const item = look.ok ? arr(look.result.items)[0] : undefined;
  if (!look.ok || !item || !str(item.notice_id)) {
    warnings.push(look.ok ? 'lookup_solicitation returned no matching notice.' : `lookup_solicitation failed: ${look.error}`);
    model.sections.push(unavailableSection('summary', 'Solicitation', 'lookup', look.ok
      ? 'Mindy could not find this solicitation in its notice records. Check the number, or paste the 32-character notice id from the SAM.gov link.'
      : 'the solicitation lookup did not finish, so the package could not be built.'));
    return { model, warnings };
  }
  const noticeId = str(item.notice_id)!;
  const confirmed = item.kind === 'RESOLVED_SOLICITATION';
  if (!confirmed) warnings.push('lookup_solicitation returned a closest match, not an exact identifier match. Confirm it is the right notice.');

  const [inc, matrix, framework] = await Promise.all([
    call('get_solicitation_incumbent', { notice_id: noticeId }),
    call('extract_compliance_matrix', { notice_id: noticeId }),
    call('evaluate_bid_decision', {}),
  ]);
  sources.push(toolSource('inc', 'get_solicitation_incumbent', `notice ${noticeId}`));
  sources.push(toolSource('matrix', 'extract_compliance_matrix', `notice ${noticeId}`));
  sources.push(toolSource('gng', 'evaluate_bid_decision', 'GovCon Giants bid / no-bid framework'));

  // ---- Summary: what, who, due, set-aside, value if known.
  const notice = inc.ok ? obj(inc.result.notice) : {};
  const samUrl = str(notice.ui_link) ?? `https://sam.gov/opp/${noticeId}/view`;
  sources.push({ id: 'sam', label: `SAM.gov notice ${noticeId}`, kind: 'sam_notice', url: samUrl, recordId: noticeId });
  const ids = (Array.isArray(item.identifiers) ? item.identifiers : []).filter((x): x is string => typeof x === 'string');
  const sc = ['lookup', 'sam'];
  const title = plain(str(item.title) ?? str(notice.title) ?? NOT_AVAILABLE);
  model.title = `Bid / no-bid package: ${title}`.slice(0, 200);
  const deadlineConflict = item.deadline_conflict === true;
  const conflictReasons = (Array.isArray(item.deadline_conflict_reasons) ? item.deadline_conflict_reasons : [])
    .filter((r): r is string => typeof r === 'string' && r.trim().length > 0)
    .map((r) => plain(r.replace(/_/g, ' ')));
  const rawLots = Array.isArray(item.lot_deadlines) ? item.lot_deadlines : [];
  const lotLabels = rawLots
    .map((entry) => {
      if (typeof entry === 'string' && entry.trim()) return plain(entry);
      const e = obj(entry);
      const name = str(e.lot) ?? str(e.label) ?? str(e.title) ?? str(e.solicitation_number) ?? str(e.notice_id);
      const d = fmtDeadline(e.date ?? e.deadline ?? e.response_deadline) ?? str(e.date ?? e.deadline ?? e.response_deadline);
      if (name && d) return `${plain(name)}: ${plain(d)}`;
      if (d) return plain(d);
      return name ? plain(name) : null;
    })
    .filter((v): v is string => !!v);
  const dueDateText = fmtDeadline(item.response_deadline) ?? fmtDeadline(notice.response_deadline) ?? NOT_AVAILABLE;

  const summaryItems = [
    { claim: 'fact' as const, cites: sc, text: `What: ${title}` },
    { claim: 'fact' as const, cites: sc, text: `Solicitation: ${ids.join(', ') || str(notice.solicitation_number) || NOT_AVAILABLE} (notice id ${noticeId})` },
    { claim: 'fact' as const, cites: sc, text: `Buyer: ${plain(str(item.buyer) ?? str(notice.agency) ?? NOT_AVAILABLE)}` },
    { claim: 'fact' as const, cites: sc, text: `Responses due: ${dueDateText}${deadlineConflict ? ' (conflicting deadlines reported — verify every amendment/lot before bidding)' : ''}` },
    { claim: 'fact' as const, cites: inc.ok ? [...sc, 'inc'] : sc, text: `Set-aside: ${plain(str(notice.set_aside) ?? (inc.ok ? 'None listed on the notice' : NOT_AVAILABLE))}` },
    { claim: 'fact' as const, cites: sc, text: `Status: ${plain(str(item.status) ?? NOT_AVAILABLE)}${statusCaveat(item)}${str(item.latest_amendment) ? `, latest amendment ${str(item.latest_amendment)}` : ''}` },
    { claim: 'fact' as const, cites: sc, text: `Industry code (NAICS): ${str(item.naics) ?? NOT_AVAILABLE}` },
    { claim: 'fact' as const, cites: sc, text: `Estimated value: ${NOT_AVAILABLE} in Mindy's notice record. Check the notice and its attachments.` },
    { claim: 'fact' as const, cites: sc, text: `SAM link: ${samUrl}` },
  ];
  const contact = obj(item.contact);
  if (str(contact.name) || str(contact.email)) summaryItems.push({ claim: 'fact', cites: sc, text: `Contracting contact: ${[str(contact.name), str(contact.email), str(contact.phone)].filter(Boolean).join(', ')}` });
  const summary: DocSection = { id: 'summary', heading: 'Summary', blocks: [{ type: 'bullets', id: 'summary-b', items: summaryItems }] };
  if (deadlineConflict) {
    const reasonText = conflictReasons.length ? ` Reasons: ${conflictReasons.join('; ')}.` : '';
    const lotText = lotLabels.length ? ` Per-lot deadlines: ${lotLabels.join('; ')}.` : '';
    warnings.push(`Deadline conflict flagged by lookup_solicitation${reasonText}${lotText}`);
    summary.blocks.unshift({
      type: 'callout',
      id: 'summary-deadline-conflict',
      tone: 'warning',
      claim: 'fact',
      cites: ['lookup'],
      text: `Deadline conflict: SAM records report more than one response date for this solicitation.${reasonText}${lotText} Confirm the authoritative due date on SAM.gov and in the latest amendment before submitting.`,
    });
  }
  if (!confirmed) summary.blocks.unshift({ type: 'callout', id: 'summary-match', tone: 'warning', claim: 'fact', cites: ['lookup'], text: 'This is the closest match Mindy found, not an exact match on the number you entered. Confirm it is the right notice before you rely on it.' });
  model.sections.push(summary);

  // ---- Incumbent: named only when the lookup identified one; otherwise its own absence note.
  if (!inc.ok) {
    warnings.push(`get_solicitation_incumbent failed: ${inc.error}`);
    model.sections.push(unavailableSection('incumbent', 'Incumbent', 'inc', 'the incumbent lookup did not finish. This does not mean there is no incumbent.'));
  } else {
    const meta = obj(inc.result._meta);
    const hit = obj(inc.result.incumbent);
    const finding = str(meta.incumbent_finding);
    const blocks: DocSection['blocks'] = [];
    if (finding === 'identified' && str(hit.recipientName)) {
      const ceiling = hit.ceilingSource === 'not_reported' ? null : fmtUsd(hit.ceiling);
      blocks.push({
        type: 'bullets', id: 'inc-b', items: [
          { claim: 'fact', cites: ['inc'], text: `Likely incumbent: ${plain(str(hit.recipientName)!)}${str(hit.recipientUei) ? ` (UEI ${str(hit.recipientUei)})` : ''}` },
          { claim: 'fact', cites: ['inc'], text: `Prior award: ${str(hit.awardId) ?? NOT_AVAILABLE}` },
          { claim: 'fact', cites: ['inc'], text: `Obligated to date: ${fmtUsd(num(hit.obligated)) ?? NOT_AVAILABLE}` },
          { claim: 'fact', cites: ['inc'], text: `Ceiling (all options): ${ceiling ?? NOT_AVAILABLE}` },
          { claim: 'fact', cites: ['inc'], text: `Match confidence: ${str(hit.matchConfidence) ?? NOT_AVAILABLE}` },
        ],
      });
    } else {
      blocks.push({ type: 'paragraph', id: 'inc-none', claim: 'fact', cites: ['inc'], text: plain(str(meta.absence_note) ?? 'Mindy could not identify an incumbent for this notice. That does not mean there is none: the work may be new, or the earlier contract may be recorded under another number.') });
      warnings.push(`Incumbent not identified (${finding ?? 'unknown'}).`);
    }
    model.sections.push({ id: 'incumbent', heading: 'Incumbent', blocks });
  }

  // ---- Requirements checklist: verified rows only (quotes found in the source). Paraphrases are labeled.
  if (!matrix.ok) {
    warnings.push(`extract_compliance_matrix failed: ${matrix.error}`);
    model.sections.push(unavailableSection('reqs', 'Requirements checklist', 'matrix', 'the requirements could not be read from the solicitation documents. This does not mean there are none.'));
  } else {
    const verified = arr(matrix.result.requirements);
    const interp = arr(matrix.result.interpretations);
    const meta = obj(matrix.result._meta);
    const rows = [...verified.map((r) => ({ r, note: '' })), ...interp.map((r) => ({ r, note: ' (Mindy paraphrase)' }))].slice(0, MAX_REQUIREMENTS);
    const blocks: DocSection['blocks'] = [];
    if (rows.length) {
      blocks.push({
        type: 'bullets', id: 'reqs-b', style: 'checklist',
        items: rows.map(({ r, note }) => ({ claim: 'fact' as const, cites: ['matrix'], text: `${plain(str(r.requirement) ?? NOT_AVAILABLE)}${note}${str(r.section) ? ` [${plain(str(r.section)!)}]` : ''}` })),
      });
      if (verified.length + interp.length > rows.length) blocks.push({ type: 'paragraph', id: 'reqs-more', claim: 'fact', cites: ['matrix'], text: `Showing ${rows.length} of ${verified.length + interp.length} requirements Mindy extracted.` });
    } else {
      blocks.push({ type: 'paragraph', id: 'reqs-none', claim: 'fact', cites: ['matrix'], text: `${NOT_AVAILABLE}: Mindy could not extract verified requirements from the stored documents for this notice. Read the solicitation directly.` });
      warnings.push('Compliance matrix returned no rows.');
    }
    const completeness = str(meta.extraction_completeness);
    if (completeness && completeness !== 'source_text') {
      blocks.push({ type: 'callout', id: 'reqs-partial', tone: 'note', claim: 'fact', cites: ['matrix'], text: `This list may be incomplete (extraction status: ${completeness}). Check every attachment before you submit.` });
    }
    model.sections.push({ id: 'reqs', heading: 'Requirements checklist', blocks });
  }

  // ---- Go / no-go: the framework as questions. No score is computed here.
  if (!framework.ok) {
    warnings.push(`evaluate_bid_decision failed: ${framework.error}`);
    model.sections.push(unavailableSection('gng', 'Go / no-go checklist', 'gng', 'the bid / no-bid framework did not load.'));
  } else {
    const fw = obj(framework.result.framework);
    const gates = arr(fw.gates);
    const factors = arr(fw.factors);
    const th = obj(fw.thresholds);
    model.sections.push({
      id: 'gng', heading: 'Go / no-go checklist', blocks: [
        { type: 'paragraph', id: 'gng-intro', claim: 'recommendation', cites: ['gng'], text: 'Answer every gate question first. A “no” on any gate means do not bid, whatever the rest looks like. Then rate each factor from 0 to 10 using the guide under it.' },
        { type: 'paragraph', id: 'gng-gates-h', claim: 'fact', cites: ['gng'], text: '**Gates (yes or no)**' },
        { type: 'bullets', id: 'gng-gates', style: 'checklist', items: gates.map((g) => ({ claim: 'recommendation' as const, cites: ['gng'], text: `${plain(str(g.question) ?? '')}${str(g.help) ? ` _${plain(str(g.help)!)}_` : ''}` })) },
        { type: 'paragraph', id: 'gng-f-h', claim: 'fact', cites: ['gng'], text: '**Factors (rate each from 0 to 10)**' },
        {
          type: 'table', id: 'gng-f', claim: 'recommendation', cites: ['gng'],
          columns: [{ key: 'factor', label: 'Factor' }, { key: 'good', label: 'Rate high when' }, { key: 'mid', label: 'Rate middle when' }, { key: 'bad', label: 'Rate low when' }, { key: 'rating', label: 'Your rating' }],
          rows: factors.map((f) => ({ factor: plain(str(f.label) ?? ''), good: plain(str(f.positive) ?? ''), mid: plain(str(f.neutral) ?? ''), bad: plain(str(f.negative) ?? ''), rating: '____' })),
        },
        { type: 'paragraph', id: 'gng-th', claim: 'fact', cites: ['gng'], text: `How the framework reads the total: pursue at ${str(th.pursue) ?? NOT_AVAILABLE}; watch at ${str(th.watch) ?? NOT_AVAILABLE}; skip at ${str(th.skip) ?? NOT_AVAILABLE}; no bid when ${str(th.no_bid) ?? NOT_AVAILABLE}.` },
      ],
    });
  }
  return { model, warnings };
}
