// A PULL REQUEST IS READY, BLOCKED OR A DRAFT.
//
// The PRs place sorts every open pull request into one of three groups from
// what GitHub reports right now: ready to merge, blocked with ordered reasons,
// or a draft. Only reasons a thread can actually repair (conflicts, failing
// checks, behind base) enable sending the PR back to its thread.
import { describe, it, expect } from 'vitest';
import { sortOf, threadCanFix, whyWords, type PrGroup, type PrLive, type PrWhy } from '../shared/pull-requests.mts';

function livePr(patch: Partial<PrLive> = {}): PrLive {
  return {
    repo: 'acme/app',
    number: 42,
    url: 'https://github.com/acme/app/pull/42',
    title: 'Fix checkout rounding',
    state: 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    checks: { failed: [], pending: 0, passed: 3 },
    reviewDecision: 'APPROVED',
    base: 'main',
    head: 'fix/rounding',
    headOid: 'abc1234',
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-01T10:05:00Z',
    ...patch,
  };
}

describe('sorting an open pull request into ready, blocked or draft', () => {
  const cases: Array<{ name: string; patch: Partial<PrLive>; expected: { group: PrGroup; why: PrWhy[] } }> = [
    {
      name: 'a clean pull request is ready',
      patch: {},
      expected: { group: 'ready', why: [] },
    },
    {
      name: 'a pull request with HAS_HOOKS is ready',
      patch: { mergeStateStatus: 'HAS_HOOKS' },
      expected: { group: 'ready', why: [] },
    },
    {
      name: 'MERGEABLE with UNKNOWN mergeStateStatus waits as pending',
      patch: { mergeable: 'MERGEABLE', mergeStateStatus: 'UNKNOWN' },
      expected: { group: 'blocked', why: ['pending'] },
    },
    {
      name: 'MERGEABLE with UNSTABLE and no failing checks waits as pending',
      patch: { mergeable: 'MERGEABLE', mergeStateStatus: 'UNSTABLE', checks: { failed: [], pending: 0, passed: 0 } },
      expected: { group: 'blocked', why: ['pending'] },
    },
    {
      name: 'a conflicting pull request is blocked by conflict',
      patch: { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' },
      expected: { group: 'blocked', why: ['conflict'] },
    },
    {
      name: 'a DIRTY merge state alone counts as a conflict',
      patch: { mergeable: 'UNKNOWN', mergeStateStatus: 'DIRTY' },
      expected: { group: 'blocked', why: ['conflict'] },
    },
    {
      name: 'a failing check blocks the pull request',
      patch: { mergeStateStatus: 'UNSTABLE', checks: { failed: ['unit-tests'], pending: 0, passed: 2 } },
      expected: { group: 'blocked', why: ['checks'] },
    },
    {
      name: 'a branch behind its base is blocked',
      patch: { mergeStateStatus: 'BEHIND' },
      expected: { group: 'blocked', why: ['behind'] },
    },
    {
      name: 'a required review blocks the pull request',
      patch: { mergeStateStatus: 'BLOCKED', reviewDecision: 'REVIEW_REQUIRED' },
      expected: { group: 'blocked', why: ['review'] },
    },
    {
      name: 'requested changes block the pull request without adding branch rules',
      patch: { mergeStateStatus: 'BLOCKED', reviewDecision: 'CHANGES_REQUESTED' },
      expected: { group: 'blocked', why: ['review'] },
    },
    {
      name: 'BLOCKED with no other explanation points to branch rules',
      patch: { mergeStateStatus: 'BLOCKED', reviewDecision: '' },
      expected: { group: 'blocked', why: ['rules'] },
    },
    {
      name: 'UNKNOWN mergeability with no other reason waits as pending',
      patch: { mergeable: 'UNKNOWN', mergeStateStatus: 'UNKNOWN' },
      expected: { group: 'blocked', why: ['pending'] },
    },
    {
      name: 'UNKNOWN mergeability alongside a failing check does not add pending',
      patch: { mergeable: 'UNKNOWN', mergeStateStatus: 'UNSTABLE', checks: { failed: ['lint'], pending: 0, passed: 1 } },
      expected: { group: 'blocked', why: ['checks'] },
    },
    {
      name: 'pending checks keep the pull request blocked as pending',
      patch: { checks: { failed: [], pending: 2, passed: 1 } },
      expected: { group: 'blocked', why: ['pending'] },
    },
    {
      name: 'a draft stays a draft with no reasons even when it has conflicts and failing checks',
      patch: {
        isDraft: true,
        mergeable: 'CONFLICTING',
        mergeStateStatus: 'DIRTY',
        checks: { failed: ['build'], pending: 1, passed: 0 },
        reviewDecision: 'CHANGES_REQUESTED',
      },
      expected: { group: 'draft', why: [] },
    },
    {
      name: 'two reasons stay in canonical order: conflict before checks',
      patch: {
        mergeable: 'CONFLICTING',
        mergeStateStatus: 'DIRTY',
        checks: { failed: ['build'], pending: 0, passed: 0 },
      },
      expected: { group: 'blocked', why: ['conflict', 'checks'] },
    },
    {
      name: 'several reasons stay in canonical order: conflict, checks, behind, review, pending',
      patch: {
        mergeable: 'CONFLICTING',
        mergeStateStatus: 'BEHIND',
        checks: { failed: ['test'], pending: 1, passed: 0 },
        reviewDecision: 'REVIEW_REQUIRED',
      },
      expected: { group: 'blocked', why: ['conflict', 'checks', 'behind', 'review', 'pending'] },
    },
  ];

  for (const c of cases) {
    it(c.name, () => {
      expect(sortOf(livePr(c.patch))).toEqual(c.expected);
    });
  }
});

describe('which blocked reasons a thread can repair', () => {
  it('returns true for conflict, checks and behind', () => {
    expect(threadCanFix(['conflict'])).toBe(true);
    expect(threadCanFix(['checks'])).toBe(true);
    expect(threadCanFix(['behind'])).toBe(true);
    expect(threadCanFix(['review', 'checks'])).toBe(true);
  });

  it('returns false when only waiting on review, branch rules or running checks', () => {
    expect(threadCanFix([])).toBe(false);
    expect(threadCanFix(['review'])).toBe(false);
    expect(threadCanFix(['rules'])).toBe(false);
    expect(threadCanFix(['pending'])).toBe(false);
    expect(threadCanFix(['review', 'pending'])).toBe(false);
  });
});

describe('plain words for each reason', () => {
  it('names the base branch for conflicts and being behind', () => {
    expect(whyWords('conflict', 'main', [])).toBe('Conflicts with main');
    expect(whyWords('behind', 'release', [])).toBe('Behind release');
  });

  it('names the single failing check or speaks generally when several fail', () => {
    expect(whyWords('checks', 'main', ['typecheck'])).toBe('typecheck is failing');
    expect(whyWords('checks', 'main', ['typecheck', 'lint'])).toBe('Checks failing');
    expect(whyWords('checks', 'main', [])).toBe('Checks failing');
  });

  it('describes review, rules and pending checks plainly', () => {
    expect(whyWords('review', 'main', [])).toBe('Waiting on review');
    expect(whyWords('rules', 'main', [])).toBe('Blocked by branch rules');
    expect(whyWords('pending', 'main', [])).toBe('Checks running');
  });
});
