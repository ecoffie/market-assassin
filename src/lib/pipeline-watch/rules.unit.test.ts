import { describe, expect, it } from 'vitest';
import {
  CODEX_BOT, THRESHOLDS, approves, asksForChanges, codexAnswered, evaluate, isHandoff, formatNudge, formatSummary, handoffTime, inPipeline, isReviewAtHead, laneOf, latestCodexState,
  marker, nudgeKey, safeTitle, recentlyNudged, recordNudge, reviewerFor, shouldNudge, type Finding, type WatchComment, type WatchPr,
} from './rules';

const NOW = new Date('2026-12-03T20:00:00Z');
const HEAD = '9ab9c08c6bfced50497de704e524de62d18efebb';
const iso = (hoursAgo: number) => new Date(NOW.getTime() - hoursAgo * 3_600_000).toISOString();
let id = 1;
const c = (hoursAgo: number, body: string): WatchComment => ({ id: id++, createdAt: iso(hoursAgo), body });

function pr(over: Partial<WatchPr> = {}): WatchPr {
  return { number: 100, title: 'Report links expire', draft: false, headSha: HEAD, labels: ['lane:data'], updatedAt: iso(1), comments: [], ...over };
}
const handoff = (h: number) => c(h, `Max — ready for review.\n- Head: \`${HEAD}\``);
const review = (h: number, text = 'PASS') => c(h, `## Independent review (Grok datacore)\nHead \`${HEAD.slice(0, 8)}\`. ${text}`);

describe('helpers', () => {
  it('reads the lane label and the expected reviewer', () => {
    expect(laneOf(['x', 'lane:mrr-ask'])).toBe('lane:mrr-ask');
    expect(laneOf(['x'])).toBeNull();
    expect(reviewerFor('lane:data')).toBe('Reviewer B');
    expect(reviewerFor('lane:app-design')).toBe('Reviewer A');
    expect(reviewerFor('lane:mrr-ask')).toBe('Grok MRR');
    expect(reviewerFor(null)).toBe('Max');
  });
  it('recognises a handoff only when it opens addressed to Max', () => {
    expect(handoffTime(pr({ comments: [c(5, 'Max — ready'), c(2, 'Max - ready again')] }))).toBe(iso(2));
    expect(handoffTime(pr({ comments: [c(5, 'I told Max — ready')] }))).toBeNull();
  });
  it('recognises a review only at the CURRENT head', () => {
    expect(isReviewAtHead(review(1), HEAD)).toBe(true);
    expect(isReviewAtHead(c(1, `## Independent review\nHead \`deadbeef\``), HEAD)).toBe(false);
    expect(isReviewAtHead(c(1, `looks fine ${HEAD.slice(0, 8)}`), HEAD)).toBe(false);
  });
  it('detects a request for changes', () => {
    expect(asksForChanges(c(1, '**Verdict:** NEEDS CHANGES'))).toBe(true);
    expect(asksForChanges(c(1, '## Max: re-review NEEDS CHANGES at abcd1234'))).toBe(true);
    expect(asksForChanges(c(1, '**Verdict:** BLOCKED'))).toBe(true);
    expect(asksForChanges(c(1, 'PASS'))).toBe(false);
    expect(asksForChanges(c(1, '### Not blocked by CI'))).toBe(false);
    expect(asksForChanges(c(1, '**Verdict:** not blocked, no changes requested'))).toBe(false);
    expect(asksForChanges(c(1, '**Verdict:** BLOCKED'))).toBe(true);
  });
});

describe('inPipeline (the old backlog stays out)', () => {
  it('excludes drafts, no-watch, stale and unlabelled PRs with no handoff', () => {
    expect(inPipeline(pr({ draft: true }), NOW)).toBe(false);
    expect(inPipeline(pr({ labels: ['lane:data', 'no-watch'] }), NOW)).toBe(false);
    expect(inPipeline(pr({ updatedAt: iso(24 * 8) }), NOW)).toBe(false);
    expect(inPipeline(pr({ labels: [] }), NOW)).toBe(false);
  });
  it('includes a lane-labelled PR, or an unlabelled one that has a handoff', () => {
    expect(inPipeline(pr(), NOW)).toBe(true);
    expect(inPipeline(pr({ labels: [], comments: [handoff(2)] }), NOW)).toBe(true);
  });
});

describe('evaluate', () => {
  it('flags a lane PR with no review at its head after 1 hour, and names the lane reviewer', () => {
    const f = evaluate(pr({ comments: [handoff(5)] }), NOW);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ rule: 'ready-unreviewed', who: 'Reviewer B', lane: 'lane:data' });
  });
  it('stays quiet inside 1 hour and once the head has a review', () => {
    expect(evaluate(pr({ comments: [handoff(0.5)] }), NOW)).toEqual([]);
    expect(evaluate(pr({ comments: [handoff(9), review(2)] }), NOW)).toEqual([]);
  });
  it('a review of an OLDER head does not count: a new push restarts the wait from the new handoff', () => {
    const oldReview = c(20, '## Independent review\nHead `deadbeef` PASS');
    expect(evaluate(pr({ comments: [oldReview, handoff(5)] }), NOW)[0]?.rule).toBe('ready-unreviewed');
    expect(evaluate(pr({ comments: [oldReview, handoff(0.5)] }), NOW)).toEqual([]);
  });
  it('flags a ready PR with no lane label after 1 hour, addressed to Max', () => {
    const f = evaluate(pr({ labels: [], comments: [handoff(2)] }), NOW);
    expect(f).toHaveLength(1);
    expect(f[0]).toMatchObject({ rule: 'no-lane-label', who: 'Max' });
    expect(evaluate(pr({ labels: [], comments: [handoff(0.5)] }), NOW)).toEqual([]);
  });
  it('flags a review that asked for changes 1 hour ago with no later handoff', () => {
    const asked = review(30, '\n**Verdict:** NEEDS CHANGES');
    const f = evaluate(pr({ comments: [handoff(40), asked] }), NOW);
    expect(f.map((x) => x.rule)).toEqual(['required-change-open']);
    expect(f[0].who).toBe('Max (wake the builder)');
  });
  it('a new handoff after the review answers the request for changes', () => {
    const asked = review(30, '\n**Verdict:** NEEDS CHANGES');
    expect(evaluate(pr({ comments: [handoff(40), asked, handoff(10)] }), NOW).map((x) => x.rule)).not.toContain('required-change-open');
  });
  it('requested changes under 1 hour old are not flagged', () => {
    expect(evaluate(pr({ comments: [handoff(30), review(0.5, '\n**Verdict:** NEEDS CHANGES')] }), NOW)).toEqual([]);
  });
  it('flags nothing for a draft or a no-watch PR even when stale', () => {
    expect(evaluate(pr({ draft: true, comments: [handoff(50)] }), NOW)).toEqual([]);
    expect(evaluate(pr({ labels: ['lane:data', 'no-watch'], comments: [handoff(50)] }), NOW)).toEqual([]);
  });
});

describe('nudge pacing', () => {
  const f: Finding = { rule: 'ready-unreviewed', pr: 100, title: 't', head: HEAD.slice(0, 8), ageHours: 5, lane: 'lane:data', who: 'Reviewer B', detail: 'd' };
  it('nudges first, then waits 6 hours, then stops after 3', () => {
    let s = {};
    expect(shouldNudge(f, s, NOW)).toBe(true);
    s = recordNudge(f, s, NOW);
    expect(shouldNudge(f, s, new Date(NOW.getTime() + 3 * 3_600_000))).toBe(false);
    expect(shouldNudge(f, s, new Date(NOW.getTime() + 7 * 3_600_000))).toBe(true);
    s = recordNudge(f, s, new Date(NOW.getTime() + 7 * 3_600_000));
    s = recordNudge(f, s, new Date(NOW.getTime() + 14 * 3_600_000));
    expect(shouldNudge(f, s, new Date(NOW.getTime() + 100 * 3_600_000))).toBe(false);
  });
  it('a new head is a new key, so it can nudge again', () => {
    const s = recordNudge(f, {}, NOW);
    expect(nudgeKey({ ...f, head: 'newhead1' })).not.toBe(nudgeKey(f));
    expect(shouldNudge({ ...f, head: 'newhead1' }, s, NOW)).toBe(true);
  });
  it('a lost state file cannot cause a repeat inside the window (marker in the PR comments)', () => {
    const posted = c(2, `Max — pipeline watch\n${marker(f)}`);
    expect(recentlyNudged(pr({ comments: [posted] }), f, NOW)).toBe(true);
    expect(recentlyNudged(pr({ comments: [c(8, marker(f))] }), f, NOW)).toBe(false);
  });
});

describe('formatting', () => {
  const f: Finding = { rule: 'no-lane-label', pr: 7, title: 'a | b', head: 'abcd1234', ageHours: 3.5, lane: null, who: 'Max', detail: 'no label' };
  it('opens addressed to Max, carries the marker, and never contains the Codex trigger text', () => {
    const n = formatNudge([f]);
    expect(n.startsWith('Max — pipeline watch on #7')).toBe(true);
    expect(n).toContain(marker(f));
    expect(n.toLowerCase()).not.toContain('@codex');
    expect(formatSummary([f], NOW, [12]).toLowerCase()).not.toContain('@codex');
  });
  it('an owed review is addressed to the lane Grok in the accepted assignment form, with the marker', () => {
    const g: Finding = { rule: 'ready-unreviewed', pr: 9, title: 't', head: 'abcd1234', ageHours: 2.4, lane: 'lane:data', who: 'Grok datacore', detail: 'd' };
    const n = formatNudge([g]);
    expect(n.startsWith('Assignment for Grok datacore — ')).toBe(true);
    expect(formatNudge([{ ...g, who: 'Reviewer A' }]).startsWith('Assignment for Reviewer A — ')).toBe(true);
    expect(n).toContain('abcd1234');
    expect(n).toContain(marker(g));
    expect(n.toLowerCase()).not.toContain('@codex');
    expect(formatNudge([{ ...g, who: 'Max' }]).startsWith('Max — ')).toBe(true);
  });
  it('the summary says nothing is stale when it is true, and lists age and owner when not', () => {
    expect(formatSummary([], NOW, [])).toContain('Nothing stale');
    const s = formatSummary([f], NOW, [12]);
    expect(s).toContain('| #7 | no-lane-label | Max | 3h |');
    expect(s).toContain('#12');
    expect(s).not.toContain('a | b');
  });
});

describe('thresholds', () => {
  it('match the numbers Eric and Max were told', () => {
    expect(THRESHOLDS.unreviewedHours).toBe(1);
    expect(THRESHOLDS.requiredChangeHours).toBe(1);
    expect(THRESHOLDS.approvedHours).toBe(2);
    expect(THRESHOLDS.nudgeEveryHours).toBe(6);
  });
});

describe('codex-unresolved', () => {
  const state = (sha: string, unresolved: string, status = 'completed') =>
    `<!-- codex-pull-request-review-summary -->\n<!-- codex-review-state:v1 &#123;"code_review":{"commit_sha":"${sha}","has_any_findings":true,"has_unresolved_findings":${unresolved},"status":"${status}"},"security_review":{"commit_sha":null,"has_any_findings":null,"has_unresolved_findings":null,"status":null}&#125; -->\nCodex Review Summary`;
  const codex = (hoursAgo: number, body: string): WatchComment => ({ ...c(hoursAgo, body), author: CODEX_BOT });
  const withCodex = (extra: WatchComment[], over: Partial<WatchPr> = {}) => pr({ comments: [handoff(30), review(10), ...extra], ...over });

  it('reads the machine-readable state, both with the escaped and the plain brace', () => {
    const p = withCodex([codex(6, state(HEAD, 'true'))]);
    expect(latestCodexState(p)).toMatchObject({ commitSha: HEAD, hasUnresolved: true, status: 'completed' });
    const plain = withCodex([codex(6, state(HEAD, 'false').replace('&#123;', '{'))]);
    expect(latestCodexState(plain)?.hasUnresolved).toBe(false);
    expect(latestCodexState(pr())).toBeNull();
  });
  it('flags unresolved findings on the CURRENT head after 4 hours, addressed to the builder', () => {
    const f = evaluate(withCodex([codex(6, state(HEAD, 'true'))]), NOW).filter((x) => x.rule === 'codex-unresolved');
    expect(f).toHaveLength(1);
    expect(f[0].who).toBe('the builder');
  });
  it('stays quiet when findings are resolved, the review is for an older head, still running, or under 4 hours', () => {
    const rules = (p: WatchPr) => evaluate(p, NOW).map((x) => x.rule);
    expect(rules(withCodex([codex(6, state(HEAD, 'false'))]))).not.toContain('codex-unresolved');
    expect(rules(withCodex([codex(6, state('deadbeefdeadbeef', 'true'))]))).not.toContain('codex-unresolved');
    expect(rules(withCodex([codex(6, state(HEAD, 'true', 'running'))]))).not.toContain('codex-unresolved');
    expect(rules(withCodex([codex(3, state(HEAD, 'true'))]))).not.toContain('codex-unresolved');
    expect(rules(withCodex([codex(6, state(HEAD, 'null'))]))).not.toContain('codex-unresolved');
  });
  it('a newer handoff that mentions Codex answers it; one that does not mention Codex does not', () => {
    const answered = withCodex([codex(6, state(HEAD, 'true')), c(2, 'Max — pushed a fix; closes the Codex P2 on the HIGH-B row.')]);
    expect(evaluate(answered, NOW).map((x) => x.rule)).not.toContain('codex-unresolved');
    const silent = withCodex([codex(6, state(HEAD, 'true')), c(2, 'Max — ready again.')]);
    expect(evaluate(silent, NOW).map((x) => x.rule)).toContain('codex-unresolved');
    expect(codexAnswered(silent, iso(6))).toBe(false);
  });
  it('only the Codex bot counts: a look-alike comment by another author is ignored', () => {
    const fake: WatchComment = { ...c(6, state(HEAD, 'true')), author: 'ecoffie' };
    expect(latestCodexState(withCodex([fake]))).toBeNull();
  });
  it('uses the in-place edit time, so a re-reviewed summary restarts the wait', () => {
    const edited: WatchComment = { ...codex(20, state(HEAD, 'true')), updatedAt: iso(1) };
    expect(evaluate(withCodex([edited]), NOW).map((x) => x.rule)).not.toContain('codex-unresolved');
  });
});

describe('false positives found in review of #2929', () => {
  it('the watcher\'s own nudge is never a handoff, so it cannot answer a request for changes or reset a clock', () => {
    const nudge = c(1, 'Max — pipeline watch on #100 (t):\n\n- **required-change-open**: x\n<!-- pipeline-watch:required-change-open:100:9ab9c08c -->');
    expect(isHandoff(nudge)).toBe(false);
    const p = pr({ comments: [handoff(40), review(30, '\n**Verdict:** NEEDS CHANGES'), nudge] });
    expect(evaluate(p, NOW).map((x) => x.rule)).toContain('required-change-open');
    expect(handoffTime(pr({ comments: [handoff(9), nudge] }))).toBe(iso(9));
  });
  it('an assignment or handoff that quotes the review heading and the SHA is not a review', () => {
    const assignment = c(5, `Assignment for Grok MRR — review at head \`${HEAD}\`: post \`## Independent review (Grok MRR)\` naming that head.`);
    expect(isReviewAtHead(assignment, HEAD)).toBe(false);
    expect(evaluate(pr({ comments: [handoff(9), assignment] }), NOW).map((x) => x.rule)).toContain('ready-unreviewed');
  });
  it('real review headings count: Independent review, and Max\'s "## Max:" form', () => {
    expect(isReviewAtHead(c(1, `## Independent review (Grok datacore)\nHead \`${HEAD}\``), HEAD)).toBe(true);
    expect(isReviewAtHead(c(1, `## Max: HIGH-A review PASS WITH NITS at ${HEAD}`), HEAD)).toBe(true);
  });
  it('an approving review that says "no required changes" does not open required-change-open', () => {
    const approve = c(30, `## Independent review (Grok MRR)\nHead \`${HEAD}\`\n**Verdict: APPROVE**\n### Required changes\nNone. No required changes. The template asks for numbered required changes.`);
    expect(asksForChanges(approve)).toBe(false);
    expect(evaluate(pr({ comments: [handoff(40), approve] }), NOW).map((x) => x.rule)).not.toContain('required-change-open');
  });
  it('with two Codex summaries the newest by edit time wins, not the newest by creation', () => {
    const state2 = (u: string) => `<!-- codex-review-state:v1 &#123;"code_review":{"commit_sha":"${HEAD}","has_any_findings":true,"has_unresolved_findings":${u},"status":"completed"},"security_review":{"commit_sha":null,"has_any_findings":null,"has_unresolved_findings":null,"status":null}&#125; -->`;
    const oldButEdited: WatchComment = { ...c(11, state2('false')), author: CODEX_BOT, updatedAt: iso(1) };
    const newerUnedited: WatchComment = { ...c(6, state2('true')), author: CODEX_BOT };
    const p = pr({ comments: [handoff(30), review(10), oldButEdited, newerUnedited] });
    expect(latestCodexState(p)?.hasUnresolved).toBe(false);
    expect(evaluate(p, NOW).map((x) => x.rule)).not.toContain('codex-unresolved');
  });
});

describe('workflow continuity: every review leads to an action', () => {
  const ok = (h: number, who = 'Reviewer B') => c(h, `## Independent review (${who})\nHead \`${HEAD.slice(0, 8)}\`.\n**Verdict:** APPROVED`);
  const ask = (h: number, who = 'Reviewer A') => c(h, `## Independent review (${who})\nHead \`${HEAD.slice(0, 8)}\`.\n**Verdict:** CHANGES REQUESTED`);
  it('recognises approving verdicts and not "PASS WITH REQUIRED CHANGE" or a request for changes', () => {
    expect(approves(c(1, '**Verdict:** PASS WITH NITS'))).toBe(true);
    expect(approves(c(1, '**Verdict:** APPROVED'))).toBe(true);
    expect(approves(c(1, '**Verdict:** No blocking findings'))).toBe(true);
    expect(approves(c(1, '**Verdict:** PASS WITH REQUIRED CHANGE'))).toBe(false);
    expect(approves(c(1, '**Verdict:** CHANGES REQUESTED'))).toBe(false);
    expect(approves(c(1, 'looks fine'))).toBe(false);
  });
  it('PASS with nothing after it for 2 hours: advance toward release (addressed to Max)', () => {
    const f = evaluate(pr({ comments: [handoff(9), ok(3)] }), NOW);
    expect(f.map((x) => x.rule)).toEqual(['approved-not-advanced']);
    expect(f[0].who).toBe('Max');
    expect(f[0].detail).toContain('HIGH');
  });
  it('stays quiet under 2 hours, or once anything else was posted after the approval', () => {
    expect(evaluate(pr({ comments: [handoff(9), ok(1)] }), NOW)).toEqual([]);
    expect(evaluate(pr({ comments: [handoff(9), ok(5), c(2, 'Release Bay — READY TO RELEASE')] }), NOW)).toEqual([]);
  });
  it("the watcher's own nudge does not count as the PR moving", () => {
    const nudge = c(1, 'Max — pipeline watch on #100\n<!-- pipeline-watch:approved-not-advanced:100:9ab9c08c -->');
    expect(evaluate(pr({ comments: [handoff(9), ok(5), nudge] }), NOW).map((x) => x.rule)).toContain('approved-not-advanced');
  });
  it('one reviewer approving does not hide another reviewer who asked for changes', () => {
    const f = evaluate(pr({ comments: [handoff(9), ask(4), ok(3)] }), NOW).map((x) => x.rule);
    expect(f).toContain('required-change-open');
    expect(f).not.toContain('approved-not-advanced');
  });
  it('corrections completed (a newer handoff) clear the request for changes', () => {
    expect(evaluate(pr({ comments: [handoff(9), ask(4), handoff(2)] }), NOW).map((x) => x.rule)).not.toContain('required-change-open');
  });
  it('an approval at an OLDER head does not count at the new head', () => {
    const old = c(5, '## Independent review (Reviewer B)\nHead `deadbeef`.\n**Verdict:** APPROVED');
    expect(evaluate(pr({ comments: [old, handoff(3)] }), NOW).map((x) => x.rule)).not.toContain('approved-not-advanced');
  });
});

describe('Grok MRR review of #2938', () => {
  it('an untrusted PR title can never carry the Codex trigger (or any mention) into a nudge or the summary', () => {
    const f: Finding = { rule: 'ready-unreviewed', pr: 9, title: '@codex review please @ecoffie', head: 'abcd1234', ageHours: 2, lane: 'lane:data', who: 'Reviewer B', detail: 'd' };
    expect(safeTitle(f.title)).toBe('codex review please ecoffie');
    expect(formatNudge([f])).not.toContain('@');
    expect(formatSummary([f], NOW, []).toLowerCase()).not.toContain('@');
    const m: Finding = { ...f, who: 'Max', rule: 'no-lane-label' };
    expect(formatNudge([m])).not.toContain('@');
  });
  it('only an explicit verdict asks for changes: headings that merely mention the word do not', () => {
    expect(asksForChanges(c(1, '## Merge blocked until the base lands'))).toBe(false);
    expect(asksForChanges(c(1, '## Blocked: none'))).toBe(false);
    expect(asksForChanges(c(1, "Nothing is blocked\n**Verdict:** APPROVED"))).toBe(false);
    expect(asksForChanges(c(1, '### Verdict: BLOCKED'))).toBe(true);
    expect(asksForChanges(c(1, '**Verdict:** CHANGES REQUESTED'))).toBe(true);
    expect(asksForChanges(c(1, '## Max: re-review NEEDS CHANGES at abcd1234'))).toBe(true);
  });
  it('a bot comment (Vercel, Codex) after an approval does not count as the PR moving', () => {
    const ok2 = c(5, `## Independent review (Reviewer B)\nHead \`${HEAD.slice(0, 8)}\`.\n**Verdict:** APPROVED`);
    const bot: WatchComment = { id: id++, createdAt: iso(1), body: 'Deploy preview ready', author: 'vercel[bot]' };
    expect(evaluate(pr({ comments: [handoff(9), ok2, bot] }), NOW).map((r) => r.rule)).toContain('approved-not-advanced');
    expect(evaluate(pr({ comments: [handoff(9), ok2, c(1, 'Release Bay — READY TO RELEASE')] }), NOW)).toEqual([]);
  });
});
