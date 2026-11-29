/**
 * Record a reviewer's verdict for the release train (RELEASE CONTROLLER ONLY). Writes approvals/<pr>.json on the
 * release-approvals branch (never main), creating the branch from main if it does not exist.
 *
 *   npx tsx scripts/release/record-approval.ts <PR> <HEAD_SHA> <LOW|MEDIUM|HIGH> --verdict APPROVED \
 *     --reviewer <reviewer session id> --author <author session id>
 *
 * Every session acts on GitHub as one account, so this record cannot prove independence by itself: the controller
 * writes it from a reviewer's verdict message, and the train (run by the controller) checks verdict, head and
 * reviewer != author. Refuses reviewer == author and a head that is not the PR's current head.
 */
import { execFileSync } from 'node:child_process';
import { REPO, gh } from './lib/production';

const BRANCH = 'release-approvals';

function ghWrite(args: string[]): string {
  return execFileSync('gh', ['api', ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
}

async function main(): Promise<number> {
  const argv = process.argv.slice(2);
  const opt = (k: string) => (argv.includes(k) ? argv[argv.indexOf(k) + 1] : undefined);
  const [prS, sha, tier] = argv.filter((a, i) => !a.startsWith('--') && !argv[i - 1]?.startsWith('--'));
  const verdict = opt('--verdict'), reviewer = opt('--reviewer'), author = opt('--author');
  if (!prS || !/^\d+$/.test(prS) || !sha || !/^[0-9a-f]{7,40}$/i.test(sha) || !tier || !['LOW', 'MEDIUM', 'HIGH'].includes(tier) || !verdict || !reviewer || !author) {
    console.error('usage: record-approval.ts <PR> <HEAD_SHA> <LOW|MEDIUM|HIGH> --verdict APPROVED|CHANGES_REQUESTED --reviewer <session> --author <session>');
    return 2;
  }
  if (reviewer === author) { console.error('✗ reviewer and author are the same session: not an independent verdict'); return 2; }
  const pr = Number(prS);
  const head = (await gh<{ head: { sha: string } }>(`repos/${REPO}/pulls/${pr}`)).head.sha;
  if (!head.startsWith(sha.toLowerCase())) { console.error(`✗ #${pr} head is ${head.slice(0, 9)}, not ${sha.slice(0, 9)}: the verdict is for an old head`); return 2; }

  // the branch: create it from main once
  try { await gh(`repos/${REPO}/git/ref/heads/${BRANCH}`); } catch {
    const mainSha = (await gh<{ object: { sha: string } }>(`repos/${REPO}/git/ref/heads/main`)).object.sha;
    ghWrite([`repos/${REPO}/git/refs`, '-X', 'POST', '-f', `ref=refs/heads/${BRANCH}`, '-f', `sha=${mainSha}`]);
  }
  const path = `approvals/${pr}.json`;
  let prevSha: string | undefined;
  try { prevSha = (await gh<{ sha: string }>(`repos/${REPO}/contents/${path}?ref=${BRANCH}`)).sha; } catch { prevSha = undefined; }
  const record = { pr, head_sha: head, verdict, tier, reviewer_session: reviewer, author_session: author, recorded_at: new Date().toISOString() };
  const args = [`repos/${REPO}/contents/${path}`, '-X', 'PUT', '-f', `message=approval: #${pr} ${verdict} ${tier} at ${head.slice(0, 9)}`, '-f', `branch=${BRANCH}`,
    '-f', `content=${Buffer.from(JSON.stringify(record, null, 2) + '\n').toString('base64')}`, ...(prevSha ? ['-f', `sha=${prevSha}`] : [])];
  ghWrite(args);
  console.log(`✓ recorded #${pr} ${verdict} ${tier} at ${head.slice(0, 9)} (reviewer ${reviewer.slice(0, 16)}…, author ${author.slice(0, 16)}…) on ${BRANCH}`);
  return 0;
}

main().then((c) => process.exit(c), (e) => { console.error(`✗ ${(e as Error).message.split('\n')[0]}`); process.exit(2); });
