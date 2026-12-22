import { describe, expect, it } from 'vitest';
import { handleClaimComment, type ClaimDeps } from '../../../scripts/release/pr-claim';
import { CLAIM_BOT, decideClaim, liveClaim, parseClaimCommand, recordFromComment, renderRecord, type ClaimRecord } from './pr-claim';

const PR = 3589;
const HEAD = 'a'.repeat(40);
const NEW_HEAD = 'b'.repeat(40);
const T0 = new Date('2025-06-21T10:00:00Z');
const at = (min: number) => new Date(T0.getTime() + min * 60_000);
const claim = (holder: string, min = 0, head = HEAD, minutes = 60): ClaimRecord => ({ kind: 'claim', pr: PR, head_sha: head, holder, at: at(min).toISOString(), expires_at: at(min + minutes).toISOString() });
const release = (holder: string, min: number, head = HEAD): ClaimRecord => ({ kind: 'release', pr: PR, head_sha: head, holder, at: at(min).toISOString(), expires_at: null });

describe('parsing a claim comment (untrusted input)', () => {
  it('reads the three commands from the first line only', () => {
    expect(parseClaimCommand('/claim release-bay')).toEqual({ kind: 'claim', holder: 'release-bay', minutes: 60 });
    expect(parseClaimCommand('/claim cursor:fix-3589 30\n\nworking on the P2')).toEqual({ kind: 'claim', holder: 'cursor:fix-3589', minutes: 30 });
    expect(parseClaimCommand('/release release-bay')).toEqual({ kind: 'release', holder: 'release-bay' });
    expect(parseClaimCommand('/claim-status')).toEqual({ kind: 'status' });
    expect(parseClaimCommand('Thanks.\n/claim release-bay')).toBeNull();
    expect(parseClaimCommand('see `/claim` below')).toBeNull();
  });

  it('clamps minutes and refuses malformed holders and extra arguments', () => {
    expect(parseClaimCommand('/claim x1 1')).toMatchObject({ minutes: 5 });
    expect(parseClaimCommand('/claim x1 9999')).toMatchObject({ minutes: 240 });
    for (const bad of ['/claim', '/claim $(rm -rf ~)', '/claim a', '/claim ok 1.5', '/release a b', '/claim-status x', '/claim ok 30 extra']) {
      expect(parseClaimCommand(bad), bad).toHaveProperty('error');
    }
  });
});

describe('records', () => {
  it('only github-actions[bot] can write a record; a human copy of the marker is ignored', () => {
    const body = `PR claim: Granted.\n\n${renderRecord(claim('release-bay'))}`;
    expect(recordFromComment({ login: CLAIM_BOT, userType: 'Bot', body })).toEqual(claim('release-bay'));
    expect(recordFromComment({ login: 'ecoffie', userType: 'User', body })).toBeNull();
    expect(recordFromComment({ login: 'cursor[bot]', userType: 'Bot', body })).toBeNull();
    expect(recordFromComment({ login: CLAIM_BOT, userType: 'Bot', body: '<!-- pr-claim:v1 {broken -->' })).toBeNull();
  });
});

describe('deciding a claim', () => {
  it('grants an unclaimed head and refuses a second builder while the claim is live', () => {
    const first = decideClaim([], { kind: 'claim', holder: 'release-bay', minutes: 60 }, PR, HEAD, T0);
    expect(first.outcome).toBe('granted');
    const second = decideClaim([first.record!], { kind: 'claim', holder: 'cursor-agent', minutes: 60 }, PR, HEAD, at(10));
    expect(second.outcome).toBe('refused');
    expect(second.message).toMatch(/release-bay.*Do not dispatch a second builder/);
  });

  it('the holder renews; an expired claim frees the head', () => {
    expect(decideClaim([claim('release-bay')], { kind: 'claim', holder: 'release-bay', minutes: 30 }, PR, HEAD, at(20)).outcome).toBe('renewed');
    expect(decideClaim([claim('release-bay')], { kind: 'claim', holder: 'cursor-agent', minutes: 30 }, PR, HEAD, at(60)).outcome).toBe('granted');
    expect(liveClaim([claim('release-bay')], PR, HEAD, at(59))).not.toBeNull();
    expect(liveClaim([claim('release-bay')], PR, HEAD, at(60))).toBeNull();
  });

  it('a claim is tied to its head: a new push frees the PR', () => {
    expect(decideClaim([claim('release-bay')], { kind: 'claim', holder: 'cursor-agent', minutes: 30 }, PR, NEW_HEAD, at(5)).outcome).toBe('granted');
  });

  it('only the holder releases; a release frees the head; nothing to release is a no-op', () => {
    const records = [claim('release-bay')];
    expect(decideClaim(records, { kind: 'release', holder: 'cursor-agent' }, PR, HEAD, at(5)).outcome).toBe('refused');
    const rel = decideClaim(records, { kind: 'release', holder: 'release-bay' }, PR, HEAD, at(5));
    expect(rel.outcome).toBe('released');
    expect(decideClaim([...records, rel.record!], { kind: 'claim', holder: 'cursor-agent', minutes: 30 }, PR, HEAD, at(6)).outcome).toBe('granted');
    expect(decideClaim([], { kind: 'release', holder: 'release-bay' }, PR, HEAD, at(5)).outcome).toBe('noop');
  });

  it("a release by someone who no longer holds it never frees the newer holder's claim", () => {
    const records = [claim('release-bay', 0, HEAD, 10), claim('cursor-agent', 15), release('release-bay', 16)];
    expect(liveClaim(records, PR, HEAD, at(20))?.holder).toBe('cursor-agent');
  });

  it('status reads without writing', () => {
    expect(decideClaim([claim('release-bay')], { kind: 'status' }, PR, HEAD, at(5))).toMatchObject({ outcome: 'status', record: null });
  });
});

describe('the workflow script', () => {
  const deps = (comments: Array<{ login: string; userType: string | null; body: string }>, open = true) => {
    const posted: string[] = [];
    const d: ClaimDeps = {
      headSha: async () => ({ sha: HEAD, open }),
      comments: async () => comments,
      post: async (_pr, b) => { posted.push(b); },
      now: () => at(5),
    };
    return { d, posted };
  };
  const bot = (r: ClaimRecord) => ({ login: CLAIM_BOT, userType: 'Bot', body: `PR claim: x\n\n${renderRecord(r)}` });

  it('posts one record per grant, read back as a record', async () => {
    const { d, posted } = deps([]);
    expect(await handleClaimComment(PR, '/claim release-bay', 'OWNER', 'ecoffie', d)).toBe('granted');
    expect(posted).toHaveLength(1);
    expect(recordFromComment({ login: CLAIM_BOT, userType: 'Bot', body: posted[0]! })).toMatchObject({ kind: 'claim', holder: 'release-bay', head_sha: HEAD });
  });

  it('refuses a second builder from the records on the PR', async () => {
    const { d, posted } = deps([bot(claim('release-bay'))]);
    expect(await handleClaimComment(PR, '/claim cursor-agent', 'NONE', 'cursor[bot]', d)).toBe('refused');
    expect(posted[0]).not.toContain('pr-claim:v1');
  });

  it('ignores outsiders and non-commands; never claims a closed PR', async () => {
    const outsider = deps([]);
    expect(await handleClaimComment(PR, '/claim drive-by', 'NONE', 'someone', outsider.d)).toMatch(/^ignored/);
    expect(outsider.posted).toHaveLength(0);
    expect(await handleClaimComment(PR, 'looks good', 'OWNER', 'ecoffie', outsider.d)).toBe('not a claim command');
    const closed = deps([], false);
    expect(await handleClaimComment(PR, '/claim release-bay', 'OWNER', 'ecoffie', closed.d)).toBe('not open');
  });

  it('a failed read of the records fails the run instead of granting', async () => {
    const { d, posted } = deps([]);
    d.comments = async () => { throw new Error('GitHub 502'); };
    await expect(handleClaimComment(PR, '/claim release-bay', 'OWNER', 'ecoffie', d)).rejects.toThrow('502');
    expect(posted).toHaveLength(0);
  });
});
