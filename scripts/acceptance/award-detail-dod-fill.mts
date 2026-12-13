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
  check(`${piid}: work location labelled`, !!loc && /^from DoD announcement/.test(loc.source), loc ? `${loc.official ?? '(empty → filled)'} | ${loc.announced}` : 'none');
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

for (const [n, ok, d] of checks) console.log(`${ok ? '✓' : '✗'} ${n}${d ? ` — ${d}` : ''}`);
process.exit(checks.every(([, ok]) => ok) ? 0 : 1);
