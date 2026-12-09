/**
 * A SYNTHETIC email body shaped like the first real delivery, "Contracts for Dec. 7, 2026": 15 award paragraphs under
 * ARMY / NAVY / AIR FORCE / DEFENSE LOGISTICS AGENCY headings, wrapped in the sender's chrome (masthead, "View Online ...
 * FOR RELEASE AT 5 PM ET", three navigation lines, an unsubscribe/contact line, a leaked <style> block, and the
 * Granicus "This email was sent to ..." footer). The real email is not in the repo; every name, number and address here
 * is invented. How the real email wrote its headings is not known, so `headings` renders them several ways.
 */

export type HeadingStyle = 'plain' | 'zero-width' | 'mixed-case' | 'decorated' | 'run-in';

const SECTIONS: { heading: string; mixed: string; awards: string[] }[] = [
  { heading: 'ARMY', mixed: 'Army', awards: [] },
  { heading: 'NAVY', mixed: 'Navy', awards: [] },
  { heading: 'AIR FORCE', mixed: 'Air Force', awards: [] },
  { heading: 'DEFENSE LOGISTICS AGENCY', mixed: 'Defense Logistics Agency', awards: [] },
];

const FIRMS = ['Alder', 'Birch', 'Cedar', 'Dogwood', 'Elm', 'Fir', 'Ginkgo', 'Hazel', 'Ironwood', 'Juniper', 'Kauri', 'Larch', 'Maple', 'Nutmeg', 'Oak'];
const COUNTS = [5, 4, 3, 3];

const award = (n: number, activity: string, piid: string) =>
  `${FIRMS[n]} Systems LLC, Springfield, Virginia, was awarded a $${8 + n},250,000 firm-fixed-price contract for support services. Work will be performed in Springfield, Virginia, with an estimated completion date of Dec. 7, 2027. Fiscal 2027 operation and maintenance funds in the amount of $1,000,000 were obligated at the time of the award. ${activity}, is the contracting activity (${piid}).`;

const ACTIVITY = ['U.S. Army Contracting Command, Redstone Arsenal, Alabama', 'Naval Sea Systems Command, Washington, D.C.', 'Air Force Life Cycle Management Center, Wright-Patterson Air Force Base, Ohio', 'Defense Logistics Agency Troop Support, Philadelphia, Pennsylvania'];
const PIID_PREFIX = ['W31P4Q-27-C-', 'N00024-27-C-', 'FA8615-27-C-', 'SPE3S1-27-D-'];

let n = 0;
for (const [i, s] of SECTIONS.entries()) {
  for (let k = 0; k < COUNTS[i]; k++, n++) s.awards.push(award(n, ACTIVITY[i], `${PIID_PREFIX[i]}${String(1000 + n)}`));
}

export const AWARD_COUNT = 15;
export const HEADINGS = SECTIONS.map((s) => s.heading);
export const EXPECTED_COMPONENTS = SECTIONS.flatMap((s) => s.awards.map(() => s.heading));

const MASTHEAD = ['[Department of War] Daily contract announcements', 'Contracts for Dec. 7, 2026', 'Contracts valued at $7.5 million or more are announced each business day at 5 p.m. Eastern.'];
const VIEW_ONLINE = 'View Online | FOR RELEASE AT 5 PM ET | Contracts for Dec. 7, 2026 | Release No. CR-000-26';
const NAV = [
  'Defense News: https://www.example.invalid/News/ | Contracts: https://www.example.invalid/News/Contracts/ | Releases: https://www.example.invalid/News/Releases/',
  'Subscribe to updates: https://www.example.invalid/subscribe | Manage preferences: https://www.example.invalid/preferences',
  'Follow on social media: https://www.example.invalid/social | Photos: https://www.example.invalid/photos | Video: https://www.example.invalid/video',
];
const UNSUBSCRIBE = 'Update your subscriptions, modify your password or email address, or stop subscriptions at any time on your Subscriber Preferences Page. You will need to use your email address to log in. If you have questions or problems with the subscription service, please contact support.';
const CSS = [
  'body{margin:0;padding:0;background-color:#ffffff}',
  'table{border-collapse:collapse;mso-table-lspace:0pt}',
  '@media only screen and (max-width:480px){ .wrap{width:100% !important} .hide{display:none !important} }',
  'a:hover{color:#336699;text-decoration:underline}',
];
const FOOTER = 'This email was sent to subscriber@example.invalid using GovDelivery Communications Cloud on behalf of: Department of War, 1000 Example Avenue, Washington, DC 20000';

function headingLine(h: { heading: string; mixed: string }, style: HeadingStyle): string {
  switch (style) {
    case 'zero-width': return `${h.heading}\u200b`;
    case 'mixed-case': return h.mixed;
    case 'decorated': return `**${h.heading}**`;
    default: return h.heading;
  }
}

/** The email text, with the style block as the tag form a text part leaks (`withStyleTags`) or as bare CSS rules. */
export function dec7ShapedEmail(style: HeadingStyle = 'plain', opts: { withStyleTags?: boolean; chrome?: boolean } = {}): string {
  const chrome = opts.chrome ?? true;
  const css = opts.withStyleTags ? `<style type="text/css">\n${CSS.join('\n')}\n</style>` : CSS.join('\n');
  const body: string[] = [];
  for (const s of SECTIONS) {
    if (style === 'run-in') {
      body.push(`${s.heading} ${s.awards[0]}`, '', ...s.awards.slice(1).flatMap((a) => [a, '']));
    } else {
      body.push(headingLine(s, style), '', ...s.awards.flatMap((a) => [a, '']));
    }
  }
  if (!chrome) return [MASTHEAD[1], '', ...body].join('\n');
  return [MASTHEAD.join('\n'), '', VIEW_ONLINE, '', ...body, ...NAV.flatMap((l) => [l, '']), UNSUBSCRIBE, '', css, '', FOOTER, ''].join('\n');
}
