// A PULL REQUEST SITS UNDER ONE OF THREE TABS.
//
// Pure rules for the PRs place (renderer/src/pulls/pull-rules.ts) and its
// fixture dataset (renderer/src/pulls/fixture-pulls.ts): Ready / Blocked /
// Drafts tabs, status mark and wording, short repo name, single row action,
// gh setup/trouble wording, and the 3-second merge hold state machine.
import { describe, it, expect } from 'vitest';
import type { PrRow } from '../shared/pull-requests.mts';
import {
  EMPTY_MERGE_HOLD,
  MERGE_HOLD_MS,
  PULL_TABS,
  actionOf,
  cancelMergeHold,
  emptyWords,
  isMergeHeld,
  openingTab,
  pullRowKey,
  repoName,
  startMergeHold,
  statusOf,
  tabCounts,
  tabRows,
  troubleWords,
} from '../renderer/src/pulls/pull-rules.ts';
import { fixturePulls, fixturePullsNow } from '../renderer/src/pulls/fixture-pulls.ts';
import { fixtureSnapshot } from '../renderer/src/fixtures.ts';

function makeRow(over: Partial<PrRow> = {}): PrRow {
  return {
    repo: 'acme/shop',
    number: 42,
    url: 'https://github.com/acme/shop/pull/42',
    title: 'Add the cart',
    createdAt: '2026-10-10T12:00:00.000Z',
    base: 'main',
    headOid: 'oid-42',
    group: 'ready',
    why: [],
    failing: [],
    canMerge: true,
    canSendBack: false,
    ...over,
  };
}

describe('tabs', () => {
  it('lists Ready, Blocked, and Drafts in order', () => {
    expect(PULL_TABS).toEqual([
      { id: 'ready', label: 'Ready' },
      { id: 'blocked', label: 'Blocked' },
      { id: 'draft', label: 'Drafts' },
    ]);
  });

  it('filters rows for one tab while keeping order and counts every tab', () => {
    const draft = makeRow({ number: 1, group: 'draft', canMerge: false });
    const blocked = makeRow({ number: 2, group: 'blocked', why: ['conflict'], canMerge: false, canSendBack: true });
    const readyA = makeRow({ number: 3, group: 'ready' });
    const readyB = makeRow({ number: 4, group: 'ready' });
    const all = [draft, blocked, readyA, readyB];

    expect(tabRows(all, 'ready').map((r) => r.number)).toEqual([3, 4]);
    expect(tabRows(all, 'blocked').map((r) => r.number)).toEqual([2]);
    expect(tabRows(all, 'draft').map((r) => r.number)).toEqual([1]);
    expect(tabRows([draft], 'ready')).toEqual([]);

    expect(tabCounts(all)).toEqual({ ready: 2, blocked: 1, draft: 1 });
    expect(tabCounts([])).toEqual({ ready: 0, blocked: 0, draft: 0 });
  });

  it('picks the opening tab: ready first, then blocked, then draft, else ready', () => {
    const ready = makeRow({ number: 1, group: 'ready' });
    const blocked = makeRow({ number: 2, group: 'blocked', why: ['conflict'], canMerge: false });
    const draft = makeRow({ number: 3, group: 'draft', canMerge: false });

    expect(openingTab([draft, blocked, ready])).toBe('ready');
    expect(openingTab([draft, blocked])).toBe('blocked');
    expect(openingTab([draft])).toBe('draft');
    expect(openingTab([])).toBe('ready');
  });

  it('returns plain empty-state wording with no trailing full stop', () => {
    expect(emptyWords('ready')).toBe('Nothing ready to merge');
    expect(emptyWords('blocked')).toBe('Nothing blocked');
    expect(emptyWords('draft')).toBe('No drafts');
  });
});

describe('statusOf', () => {
  it('marks busy states as running with no hover reason', () => {
    expect(statusOf(makeRow({ group: 'ready', busy: 'merging' }))).toEqual({
      mark: 'running',
      word: 'Merging',
      why: null,
    });
    expect(statusOf(makeRow({
      group: 'blocked',
      why: ['conflict'],
      base: 'develop',
      canMerge: false,
      busy: 'sent-back',
    }))).toEqual({
      mark: 'running',
      word: 'Sent back',
      why: null,
    });
  });

  it('marks ready and draft rows with no hover reason', () => {
    expect(statusOf(makeRow({ group: 'ready' }))).toEqual({
      mark: 'need',
      word: 'Ready',
      why: null,
    });
    expect(statusOf(makeRow({ group: 'draft', canMerge: false }))).toEqual({
      mark: 'scheduled',
      word: 'Draft',
      why: null,
    });
  });

  it('maps every blocked reason to its mark, short word, and hover text', () => {
    expect(statusOf(makeRow({ group: 'blocked', why: ['conflict'], base: 'develop', canMerge: false }))).toEqual({
      mark: 'held',
      word: 'Conflict',
      why: 'Conflicts with develop',
    });
    expect(statusOf(makeRow({ group: 'blocked', why: ['checks'], failing: ['typecheck'], canMerge: false }))).toEqual({
      mark: 'held',
      word: 'Checks failing',
      why: 'typecheck failing',
    });
    expect(statusOf(makeRow({ group: 'blocked', why: ['checks'], failing: ['lint', 'unit'], canMerge: false }))).toEqual({
      mark: 'held',
      word: 'Checks failing',
      why: 'Checks failing',
    });
    expect(statusOf(makeRow({ group: 'blocked', why: ['behind'], base: 'main', canMerge: false }))).toEqual({
      mark: 'held',
      word: 'Behind',
      why: 'Behind main',
    });
    expect(statusOf(makeRow({ group: 'blocked', why: ['review'], canMerge: false }))).toEqual({
      mark: 'queued',
      word: 'Needs review',
      why: 'Waiting on review',
    });
    expect(statusOf(makeRow({ group: 'blocked', why: ['rules'], canMerge: false }))).toEqual({
      mark: 'queued',
      word: 'Blocked',
      why: 'Blocked by branch rules',
    });
    expect(statusOf(makeRow({ group: 'blocked', why: ['pending'], canMerge: false }))).toEqual({
      mark: 'running',
      word: 'Checks running',
      why: 'Checks running',
    });
    expect(statusOf(makeRow({ group: 'blocked', why: [], canMerge: false }))).toEqual({
      mark: 'queued',
      word: 'Blocked',
      why: null,
    });
  });

  it('picks mark and word from the first reason and joins every reason in why', () => {
    expect(statusOf(makeRow({
      group: 'blocked',
      why: ['conflict', 'checks'],
      base: 'develop',
      failing: ['unit-tests'],
      canMerge: false,
    }))).toEqual({
      mark: 'held',
      word: 'Conflict',
      why: 'Conflicts with develop, unit-tests failing',
    });

    expect(statusOf(makeRow({
      group: 'blocked',
      why: ['behind', 'review', 'pending'],
      base: 'main',
      canMerge: false,
    }))).toEqual({
      mark: 'held',
      word: 'Behind',
      why: 'Behind main, Waiting on review, Checks running',
    });
  });
});

describe('repoName', () => {
  it('returns the part after the slash and keeps slashless names as they are', () => {
    expect(repoName('acme/shop')).toBe('shop');
    expect(repoName('shop')).toBe('shop');
    expect(repoName('')).toBe('');
  });
});

describe('actionOf', () => {
  it('returns merge, send-back, or null from the row flags', () => {
    expect(actionOf(makeRow({ canMerge: true, canSendBack: false }))).toBe('merge');
    expect(actionOf(makeRow({ group: 'blocked', canMerge: false, canSendBack: true }))).toBe('send-back');
    expect(actionOf(makeRow({ group: 'blocked', why: ['review'], canMerge: false, canSendBack: false }))).toBeNull();
    expect(actionOf(makeRow({ group: 'draft', canMerge: false, canSendBack: false }))).toBeNull();
  });
});

describe('troubleWords', () => {
  it('returns plain words for missing or signed-out gh, and null for offline or healthy', () => {
    expect(troubleWords('no-gh')).toBe("Install GitHub's gh tool to see pull requests");
    expect(troubleWords('signed-out')).toBe('Sign in to gh to see pull requests');
    expect(troubleWords('offline')).toBeNull();
    expect(troubleWords(undefined)).toBeNull();
  });
});

describe('the merge hold state machine', () => {
  it('waits three seconds and tracks held keys without mutating prior states', () => {
    expect(MERGE_HOLD_MS).toBe(3000);
    const k1 = pullRowKey({ repo: 'Acme/Shop', number: 12 });
    const k2 = pullRowKey({ repo: 'acme/shop', number: 19 });
    expect(k1).toBe('acme/shop#12');

    const s0 = EMPTY_MERGE_HOLD;
    expect(isMergeHeld(s0, k1)).toBe(false);

    const s1 = startMergeHold(s0, k1);
    expect(isMergeHeld(s0, k1)).toBe(false);
    expect(isMergeHeld(s1, k1)).toBe(true);
    expect(isMergeHeld(s1, k2)).toBe(false);

    // Starting the same hold twice is a no-op.
    expect(startMergeHold(s1, k1)).toBe(s1);

    const s2 = startMergeHold(s1, k2);
    expect(isMergeHeld(s2, k1)).toBe(true);
    expect(isMergeHeld(s2, k2)).toBe(true);

    // Cancelling with no key cancels the most recent hold.
    const s3 = cancelMergeHold(s2);
    expect(isMergeHeld(s3, k1)).toBe(true);
    expect(isMergeHeld(s3, k2)).toBe(false);

    // Cancelling a specific key removes only that key.
    const s4 = cancelMergeHold(s2, k1);
    expect(isMergeHeld(s4, k1)).toBe(false);
    expect(isMergeHeld(s4, k2)).toBe(true);

    // Cancelling an unheld key leaves the state untouched.
    expect(cancelMergeHold(s4, k1)).toBe(s4);
    expect(cancelMergeHold(s0)).toBe(s0);
  });
});

describe('fixturePulls', () => {
  it('covers every state, links five rows to real fixture inbox items, and spreads ages from 2h to 3w', () => {
    expect(tabCounts(fixturePulls)).toEqual({ ready: 2, blocked: 3, draft: 2 });

    const blocked = tabRows(fixturePulls, 'blocked');
    expect(blocked.map((r) => r.why[0])).toEqual(['conflict', 'checks', 'review']);
    expect(blocked[1].failing).toHaveLength(1);

    const withoutThread = fixturePulls.filter((r) => !r.thread);
    expect(withoutThread).toHaveLength(2);

    const inboxKeys = new Set(fixtureSnapshot.items.map((item) => `${item.product}:${item.id}`));
    for (const row of fixturePulls) {
      if (row.thread) {
        expect(inboxKeys.has(`${row.thread.product}:${row.thread.id}`), `${row.thread.product}:${row.thread.id}`).toBe(true);
      }
    }

    const agesMs = fixturePulls.map((r) => fixturePullsNow - Date.parse(r.createdAt));
    expect(Math.min(...agesMs)).toBe(2 * 3_600_000);
    expect(Math.max(...agesMs)).toBe(21 * 86_400_000);
  });
});
