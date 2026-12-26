import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { handlePendingClaims, type ClaimComment, type ClaimDeps } from '../../../scripts/release/pr-claim';
import { CLAIM_BOT, answeredIds, decideClaim, liveClaim, parseClaimCommand, recordFromComment, renderRecord, type ClaimRecord } from './pr-claim';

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

  it('a command must start at column 0, like the workflow trigger: indented examples are not commands', () => {
    for (const body of [' /claim release-bay', '\t/claim release-bay', '  /release release-bay', '   /claim-status']) {
      expect(parseClaimCommand(body), JSON.stringify(body)).toBeNull();
    }
    expect(parseClaimCommand('/claim release-bay   ')).toEqual({ kind: 'claim', holder: 'release-bay', minutes: 60 });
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

  it('a record with an unparseable date is not a record', () => {
    const wrap = (r: object) => ({ login: CLAIM_BOT, userType: 'Bot', body: `<!-- pr-claim:v1 ${JSON.stringify(r)} -->` });
    expect(recordFromComment(wrap(claim('release-bay')))).not.toBeNull();
    expect(recordFromComment(wrap({ ...claim('release-bay'), expires_at: 'never' }))).toBeNull();
    expect(recordFromComment(wrap({ ...claim('release-bay'), expires_at: '' }))).toBeNull();
    expect(recordFromComment(wrap({ ...claim('release-bay'), at: 'yesterday' }))).toBeNull();
    expect(recordFromComment(wrap({ ...release('release-bay', 1), at: 'yesterday' }))).toBeNull();
  });

  it('a malformed expiry never lives forever: liveClaim fails closed', () => {
    const bad = { ...claim('release-bay'), expires_at: 'never' };
    expect(liveClaim([bad], PR, HEAD, at(5))).toBeNull();
    expect(decideClaim([bad], { kind: 'claim', holder: 'cursor-agent', minutes: 30 }, PR, HEAD, at(5)).outcome).toBe('granted');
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

  it("another PR's record never blocks this one", () => {
    const other = { ...claim('release-bay'), pr: PR + 1 };
    expect(liveClaim([other], PR, HEAD, at(5))).toBeNull();
    expect(decideClaim([other], { kind: 'claim', holder: 'cursor-agent', minutes: 30 }, PR, HEAD, at(5)).outcome).toBe('granted');
  });

  it('status reads without writing', () => {
    expect(decideClaim([claim('release-bay')], { kind: 'status' }, PR, HEAD, at(5))).toMatchObject({ outcome: 'status', record: null });
  });
});

describe('the workflow script answers every unanswered command', () => {
  let nextId = 100;
  const cmd = (body: string, login = 'ecoffie', association = 'OWNER') => ({ id: nextId++, login, userType: login.endsWith('[bot]') ? 'Bot' : 'User', association, body });
  const harness = (initial: ClaimComment[], open = true) => {
    const thread: ClaimComment[] = [...initial];
    const d: ClaimDeps = {
      headSha: async () => ({ sha: HEAD, open }),
      comments: async () => thread.map((c) => ({ ...c })),
      post: async (_pr, body) => { thread.push({ id: nextId++, login: CLAIM_BOT, userType: 'Bot', association: 'NONE', body }); },
      now: () => at(5),
    };
    return { d, thread, bot: () => thread.filter((c) => c.login === CLAIM_BOT) };
  };

  it('a run whose pending twin was cancelled still answers it: three quick claims, one run, one grant', async () => {
    const h = harness([cmd('/claim release-bay'), cmd('/claim cursor-agent', 'cursor[bot]', 'NONE'), cmd('/claim max')]);
    expect(await handlePendingClaims(PR, h.d)).toEqual(['granted', 'refused', 'refused']);
    expect(h.bot()).toHaveLength(3);
    expect(h.bot().map((c) => recordFromComment(c)).filter(Boolean)).toHaveLength(1);
  });

  it('answers each command exactly once across runs', async () => {
    const h = harness([cmd('/claim release-bay')]);
    await handlePendingClaims(PR, h.d);
    expect(await handlePendingClaims(PR, h.d)).toEqual([]);
    expect(answeredIds(h.thread).size).toBe(1);
  });

  it('a human copy of the reply marker does not mark a command answered', async () => {
    const c = cmd('/claim release-bay');
    const h = harness([c, cmd(`<!-- pr-claim-reply:v1 {"to":${c.id}} -->`)]);
    expect(await handlePendingClaims(PR, h.d)).toEqual(['granted']);
  });

  it('ignores outsiders and non-commands; never claims a closed PR', async () => {
    const h = harness([cmd('/claim drive-by', 'someone', 'NONE'), cmd('looks good')]);
    expect(await handlePendingClaims(PR, h.d)).toEqual([]);
    expect(h.bot()).toHaveLength(0);
    const closed = harness([cmd('/claim release-bay')], false);
    expect(await handlePendingClaims(PR, closed.d)).toEqual(['not open']);
  });

  it('a malformed command gets an error reply and no record', async () => {
    const h = harness([cmd('/claim $(rm -rf ~)')]);
    expect(await handlePendingClaims(PR, h.d)).toEqual(['error']);
    expect(recordFromComment(h.bot()[0]!)).toBeNull();
  });

  it('a non-Bot account named like an allowed bot cannot claim', async () => {
    const h = harness([{ id: nextId++, login: 'cursor[bot]', userType: 'User', association: 'NONE', body: '/claim cursor-agent' }]);
    expect(await handlePendingClaims(PR, h.d)).toEqual([]);
    expect(h.bot()).toHaveLength(0);
  });

  it('github-actions[bot] is never a command author, even when it is a Bot', async () => {
    const h = harness([{ id: nextId++, login: CLAIM_BOT, userType: 'Bot', association: 'MEMBER', body: '/claim sneaky' }]);
    expect(await handlePendingClaims(PR, h.d)).toEqual([]);
  });

  it('a failed head read fails the run instead of granting (T6)', async () => {
    const h = harness([cmd('/claim release-bay')]);
    h.d.headSha = async () => { throw new Error('GitHub 502'); };
    await expect(handlePendingClaims(PR, h.d)).rejects.toThrow('502');
    expect(h.bot()).toHaveLength(0);
  });

  it('an indented example does not hijack a later real /claim', async () => {
    const h = harness([cmd('  /claim cursor-agent'), cmd('/claim release-bay')]);
    expect(await handlePendingClaims(PR, h.d)).toEqual(['granted']);
    expect(recordFromComment(h.bot()[0]!)).toMatchObject({ holder: 'release-bay' });
  });

  it('a cross-PR record in the thread does not block a claim here', async () => {
    const stray = { id: nextId++, login: CLAIM_BOT, userType: 'Bot', association: 'NONE', body: renderRecord({ ...claim('release-bay'), pr: PR + 1 }) };
    const h = harness([stray, cmd('/claim cursor-agent')]);
    expect(await handlePendingClaims(PR, h.d)).toEqual(['granted']);
  });

  it('a failed read of the thread fails the run instead of granting', async () => {
    const h = harness([cmd('/claim release-bay')]);
    h.d.comments = async () => { throw new Error('GitHub 502'); };
    await expect(handlePendingClaims(PR, h.d)).rejects.toThrow('502');
    expect(h.bot()).toHaveLength(0);
  });
});

describe('the workflow can answer on a pull request', () => {
  it('has pull-requests: write: without it GitHub refuses the reply with 403 (first live /claim, #3602)', () => {
    const yml = readFileSync(join(__dirname, '../../../.github/workflows/pr-claim.yml'), 'utf8');
    const permissions = /^permissions:\n((?:[ \t]+.*\n)+)/m.exec(yml)?.[1] ?? '';
    expect(permissions).toMatch(/^\s+pull-requests: write$/m);
    expect(permissions).toMatch(/^\s+contents: read$/m);
  });
});
