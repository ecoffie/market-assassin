/**
 * Done-for-you #4 — Buyer target list. One find_opportunities call picks the buyers that appear most across the
 * returned open notices, expiring contracts and forecasts; then get_agency_spending_detail and
 * search_federal_contacts run for the top 3 in parallel. Missing data reads "Not available", never 0.
 */
import type { DocSection, DocSource } from '@/lib/documents/model';
import { arr, baseModel, fmtUsd, NOT_AVAILABLE, num, obj, plain, str, toolSource, type DfyResult, type ToolCaller } from './common';

export interface BuyersInput { sells: string }

interface BuyerTally { name: string; open: number; back: number; soon: number; backValue: number; backValued: number }

/** Tool percentages are already percent points (12.5 = 12.5%). */
const pct = (v: unknown): string => (num(v) !== null ? `${num(v)}%` : NOT_AVAILABLE);

const normBuyer = (s: string) => s.toUpperCase().replace(/[^A-Z0-9 ]+/g, ' ').replace(/\b(DEPT|DEPARTMENT|OF|THE)\b/g, ' ').replace(/\s+/g, ' ').trim();

/** Rank buyers by how many returned rows name them (open + coming back + coming soon). */
export function tallyBuyers(horizons: Record<string, unknown>): BuyerTally[] {
  const byKey = new Map<string, BuyerTally>();
  const add = (key: 'open' | 'back' | 'soon', it: Record<string, unknown>) => {
    // Expiring contracts carry the department in awarding_agency; `buyer` is the sub-agency.
    const name = str(key === 'back' ? it.awarding_agency ?? it.buyer : it.buyer);
    if (!name) return;
    const k = normBuyer(name);
    const t = byKey.get(k) ?? { name, open: 0, back: 0, soon: 0, backValue: 0, backValued: 0 };
    t[key] += 1;
    if (key === 'back') {
      const v = num(it.total_obligation);
      if (v !== null && v > 0) { t.backValue += v; t.backValued += 1; }
    }
    byKey.set(k, t);
  };
  arr(obj(horizons.open_now).items).forEach((it) => add('open', it));
  arr(obj(horizons.coming_back).items).forEach((it) => add('back', it));
  arr(obj(horizons.coming_soon).items).forEach((it) => add('soon', it));
  return [...byKey.values()].sort((a, b) => (b.open + b.back + b.soon) - (a.open + a.back + a.soon) || b.backValue - a.backValue);
}

export async function assembleBuyerList(input: BuyersInput, call: ToolCaller): Promise<DfyResult> {
  const sells = input.sells.trim();
  const warnings: string[] = [];
  const sources: DocSource[] = [toolSource('find', 'find_opportunities', `search for “${sells}”`)];
  const model = baseModel(`Buyer target list: ${sells}`.slice(0, 200), 'Federal buyers to approach, with spending and contacts where available', sources);

  const find = await call('find_opportunities', { query: sells, limit_per_horizon: 25 });
  if (!find.ok) {
    warnings.push(`find_opportunities failed: ${find.error}`);
    model.sections.push({ id: 'unavail', heading: 'Buyers', blocks: [{ type: 'callout', id: 'unavail-c', tone: 'warning', claim: 'fact', cites: ['find'], text: `${NOT_AVAILABLE}: the opportunity search did not finish, so buyers could not be ranked. This does not mean no agency buys this.` }] });
    return { model, warnings };
  }
  const horizons = obj(find.result.horizons);
  const tally = tallyBuyers(horizons);
  if (!tally.length) {
    warnings.push('find_opportunities returned no rows with a buyer.');
    model.sections.push({ id: 'none', heading: 'Buyers', blocks: [{ type: 'callout', id: 'none-c', tone: 'note', claim: 'fact', cites: ['find'], text: 'Mindy found no open notices, expiring contracts or forecasts for these words, so it could not rank buyers. Try other words for what you sell.' }] });
    return { model, warnings };
  }

  const shown = tally.slice(0, 8);
  const rowCounts = ['open_now', 'coming_back', 'coming_soon'].map((k) => arr(obj(horizons[k]).items).length);
  model.sections.push({
    id: 'rank', heading: 'Who buys this', blocks: [
      { type: 'paragraph', id: 'rank-p', claim: 'fact', cites: ['find'], text: `Ranked by how often each buyer appears in what Mindy returned for “${plain(sells)}”: ${rowCounts[0]} open notices, ${rowCounts[1]} contracts ending soon and ${rowCounts[2]} forecasts. These are the rows Mindy returned, not every purchase in the market.` },
      {
        type: 'table', id: 'rank-t', claim: 'fact', cites: ['find'],
        columns: [{ key: 'buyer', label: 'Buyer' }, { key: 'open', label: 'Open notices', align: 'right', format: 'int' }, { key: 'back', label: 'Ending contracts', align: 'right', format: 'int' }, { key: 'soon', label: 'Forecasts', align: 'right', format: 'int' }, { key: 'value', label: 'Obligated on ending contracts', align: 'right' }],
        rows: shown.map((t) => ({ buyer: plain(t.name), open: t.open, back: t.back, soon: t.soon, value: t.backValued ? fmtUsd(t.backValue) : null })),
      },
    ],
  });

  const top = tally.slice(0, 3);
  const details = await Promise.all(top.map(async (t) => {
    const [spend, contacts] = await Promise.all([
      call('get_agency_spending_detail', { agency: t.name }),
      call('search_federal_contacts', { agency: t.name, limit: 5 }),
    ]);
    return { t, spend, contacts };
  }));

  details.forEach(({ t, spend, contacts }, i) => {
    const sp = `sp${i}`, ct = `ct${i}`;
    sources.push(toolSource(sp, 'get_agency_spending_detail', plain(t.name)));
    sources.push(toolSource(ct, 'search_federal_contacts', plain(t.name)));
    const sec: DocSection = { id: `top${i}`, heading: `${i + 1}. ${plain(t.name)}`, level: 2, blocks: [] };
    if (spend.ok) {
      const r = spend.result;
      const fy = num(r.fiscal_year);
      const subs = arr(r.sub_agencies).slice(0, 3);
      sec.blocks.push({
        type: 'bullets', id: `top${i}-sp`, items: [
          { claim: 'fact', cites: [sp], text: `Total contract spending${fy ? ` in fiscal year ${fy}` : ''} (all work, not only yours): ${fmtUsd(r.total_obligated ?? obj(r.spending).total) ?? NOT_AVAILABLE}` },
          { claim: 'fact', cites: [sp], text: `Dollars set aside for small businesses: ${pct(r.set_aside_share)}` },
          { claim: 'fact', cites: [sp], text: `Dollars won by small businesses: ${pct(r.recipient_small_business_share)}` },
          { claim: 'fact', cites: [sp], text: `Largest buying units: ${subs.length ? subs.map((s) => `${plain(str(s.name) ?? '?')} (${fmtUsd(s.amount) ?? NOT_AVAILABLE})`).join('; ') : NOT_AVAILABLE}` },
        ],
      });
    } else {
      warnings.push(`Spending for ${t.name} failed: ${spend.error}`);
      sec.blocks.push({ type: 'paragraph', id: `top${i}-sp`, claim: 'fact', cites: [sp], text: `Spending: ${NOT_AVAILABLE} (the spending lookup did not finish).` });
    }
    const people = contacts.ok ? arr(contacts.result.contacts) : [];
    if (people.length) {
      sec.blocks.push({
        type: 'table', id: `top${i}-ct`, claim: 'fact', cites: [ct], caption: 'Contacts on record',
        columns: [{ key: 'name', label: 'Name' }, { key: 'role', label: 'Role' }, { key: 'office', label: 'Office' }, { key: 'email', label: 'Email' }],
        rows: people.map((p) => ({ name: str(p.contact_fullname), role: str(p.role_category_label) ?? str(p.contact_title), office: str(p.derived_office) ?? str(p.sub_agency), email: str(p.contact_email) })),
      });
    } else {
      if (!contacts.ok) warnings.push(`Contacts for ${t.name} failed: ${contacts.error}`);
      sec.blocks.push({ type: 'paragraph', id: `top${i}-ct`, claim: 'fact', cites: [ct], text: contacts.ok ? 'Contacts: Mindy has no contacts on record for this buyer.' : `Contacts: ${NOT_AVAILABLE} (the contact lookup did not finish).` });
    }
    model.sections.push(sec);
  });
  return { model, warnings };
}
