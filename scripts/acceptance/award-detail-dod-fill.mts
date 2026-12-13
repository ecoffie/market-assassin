/**
 * Live acceptance for the DoD announcement beside an award (read-only: USAspending + the dod_contract_* tables).
 *   npx tsx --env-file=.env.local scripts/acceptance/award-detail-dod-fill.mts
 *
 * Controls (Eric, 2026-12-13 list item 1b): W912DW26FA094, W912DR26DA026, FA852426D0014 are on USAspending. Each must
 * carry dod_announcement with the announcement description and work location labelled, and every official value must
 * equal the plain USAspending record. Defects: W912CH26DA086 is dated by its first post (2026-09-28); SPE60326C5016 lists
 * two different announced awards and picks none; W912PM26CA021's work location has no completion clause.
 */
import { getAwardDetail } from '../../src/mcp/tools/award-detail';
import { fetchAwardDetailChecked, resolvePiidToIdChecked } from '../../src/lib/usaspending/award-detail';
import { lookupAnnouncedByContractNumber, defaultDodAwardsSource } from '../../src/lib/dod-contracts/lookup';

const checks: Array<[string, boolean, string?]> = [];
const check = (name: string, ok: boolean, detail?: string) => checks.push([name, ok, detail]);

for (const piid of ['W912DW26FA094', 'W912DR26DA026', 'FA852426D0014']) {
  const r = await getAwardDetail({ piid });
  const id = await resolvePiidToIdChecked(piid);
  const plain = id.state === 'found' ? await fetchAwardDetailChecked(id.value) : null;
  check(`${piid}: official record unchanged`, !!r.award && plain?.state === 'found' && JSON.stringify(r.award) === JSON.stringify(plain.value));
  const b = r.dod_announcement;
  check(`${piid}: announcement found`, b?.check === 'found' && !!b.matched, b?.check);
  const desc = b?.fields.find((f) => f.field === 'description');
  const loc = b?.fields.find((f) => f.field === 'work_location');
  check(`${piid}: description labelled`, !!desc && /^from DoD announcement, \d{4}-\d{2}-\d{2}$/.test(desc.source), desc ? `${desc.official ?? '(empty)'} | ${desc.announced}` : 'none');
  // A location is expected only when the announcement states one; "determined with each order" is a labelled statement.
  const stmt = b?.fields.find((f) => f.field === 'work_location_statement');
  const states = !!b?.matched?.work_locations;
  check(`${piid}: work location labelled (or the announcement's stated reason)`, states ? !!loc && /^from DoD announcement/.test(loc.source) : !loc, loc ? `${loc.official ?? '(empty → filled)'} | ${loc.announced}` : stmt ? `statement: ${stmt.announced}` : 'announcement states no location');
  check(`${piid}: no amount in fields`, !JSON.stringify(b?.fields ?? []).match(/\$\s?\d/));
}

const src = defaultDodAwardsSource();
const repost = await lookupAnnouncedByContractNumber(src, 'W912CH26DA086');
const first = repost.state === 'found' ? repost.awards.find((a) => a.action === 'award')?.announcement_date : null;
check('W912CH26DA086: first-post date', first === '2026-09-28', String(first));

const shared = await getAwardDetail({ piid: 'SPE60326C5016' });
const sharedCount = shared.dod_announcement?.shared?.length ?? shared.announced_awards_sharing_number?.length ?? 0;
check('SPE60326C5016: both announced awards listed, none picked', sharedCount >= 2 && !shared.announced_award && !shared.dod_announcement?.matched, `shared=${sharedCount}`);

const wil = await lookupAnnouncedByContractNumber(src, 'W912PM26CA021');
const where = wil.state === 'found' ? wil.awards.map((a) => a.work_locations).filter(Boolean) : [];
check('W912PM26CA021: work location without completion clause', where.length > 0 && where.every((w) => !/completion/i.test(String(w))), where.join(' | '));

// Offers: W912DW26FA094 record says 1 offer; the announcement says seven bids. Shown beside, disagreement said plainly.
const stantec = await getAwardDetail({ piid: 'W912DW26FA094' });
const off = stantec.dod_announcement?.fields.find((f) => f.field === 'offers');
check('W912DW26FA094: offers beside the record, disagreement stated', !!off && off.official === '1 offer' && !!off.conflict && /official record: 1 offer; DoD announcement: 7 bids/.test(off.note ?? ''), off?.note ?? off?.announced ?? 'none');

// (d) corrections: the corrected Shift5 number finds the $99M award with the correction; Vitol carries its correction.
const s5 = await getAwardDetail({ piid: 'W9128Z27DA001' });
const s5a = s5.announced_award ?? s5.dod_announcement?.matched ?? null;
check('W9128Z27DA001: Shift5 $99M award under the corrected number, correction noted', !!s5a && /shift5/i.test(s5a.contractors.map((c) => c.name).join(' ')) && (s5a.announced_amount_usd ?? 0) >= 99e6 && !!s5a.corrections?.length, s5a ? `${s5a.contract_number} corrections=${s5a.corrections?.length ?? 0}` : 'none');
const vit = await getAwardDetail({ piid: 'SPE60227D0456' });
const vita = vit.announced_award ?? vit.dod_announcement?.matched ?? null;
check('SPE60227D0456: Vitol award carries its correction', !!vita?.corrections?.length, `corrections=${vita?.corrections?.length ?? 0}`);

// (e) FA880627CB003: found, and what the stored row holds (diagnostic, read-only).
const pa = await getAwardDetail({ piid: 'FA880627CB003' });
const paa = pa.announced_award ?? pa.dod_announcement?.matched ?? null;
check('FA880627CB003: Parsons award found', !!paa && /parsons/i.test(paa.contractors.map((c) => c.name).join(' ')), paa?.contract_number ?? 'none');
if (src?.byText) {
  for (const r of await src.byText(['FA8806-27-C-B003'], 5)) {
    console.log(`  stored row ${r.id}: parse_status=${r.parse_status} contract_numbers=${JSON.stringify(r.contract_numbers)} primary=${r.primary_contract_number} date=${String(r.announcement_date).slice(0, 10)}`);
  }
}

for (const [n, ok, d] of checks) console.log(`${ok ? '✓' : '✗'} ${n}${d ? ` — ${d}` : ''}`);
process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
