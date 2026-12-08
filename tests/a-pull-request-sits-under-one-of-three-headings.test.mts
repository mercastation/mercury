// A PULL REQUEST SITS UNDER ONE OF THREE HEADINGS.
//
// Pure rules for the PRs place (renderer/src/pulls/pull-rules.ts) and its
// fixture dataset (renderer/src/pulls/fixture-pulls.ts): grouping into
// Ready to merge / Blocked / Drafts, plain status wording, single row action,
// gh setup/trouble wording, and the 3-second merge hold state machine.
import { describe, it, expect } from 'vitest';
import type { PrRow } from '../shared/pull-requests.mts';
import {
  EMPTY_MERGE_HOLD,
  MERGE_HOLD_MS,
  actionOf,
  cancelMergeHold,
  isMergeHeld,
  pullRowKey,
  sectionsOf,
  startMergeHold,
  statusWords,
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

describe('sectionsOf', () => {
  it('groups rows in Ready to merge, Blocked, Drafts order and omits empty groups', () => {
    const draft = makeRow({ number: 1, group: 'draft', canMerge: false });
    const blocked = makeRow({ number: 2, group: 'blocked', why: ['conflict'], canMerge: false, canSendBack: true });
    const readyA = makeRow({ number: 3, group: 'ready' });
    const readyB = makeRow({ number: 4, group: 'ready' });

    const sections = sectionsOf([draft, blocked, readyA, readyB]);
    expect(sections.map((s) => ({ group: s.group, label: s.label, numbers: s.rows.map((r) => r.number) }))).toEqual([
      { group: 'ready', label: 'Ready to merge', numbers: [3, 4] },
      { group: 'blocked', label: 'Blocked', numbers: [2] },
      { group: 'draft', label: 'Drafts', numbers: [1] },
    ]);
  });

  it('drops sections that have no rows', () => {
    const onlyDraft = makeRow({ number: 7, group: 'draft', canMerge: false });
    expect(sectionsOf([onlyDraft])).toEqual([
      { group: 'draft', label: 'Drafts', rows: [onlyDraft] },
    ]);
    expect(sectionsOf([])).toEqual([]);
  });
});

describe('statusWords', () => {
  it('leaves the Status cell empty for ready and draft rows', () => {
    expect(statusWords(makeRow({ group: 'ready' }))).toBe('');
    expect(statusWords(makeRow({ group: 'draft', canMerge: false }))).toBe('');
  });

  it('delegates blocked rows to shared whyWords for the primary reason', () => {
    expect(statusWords(makeRow({ group: 'blocked', why: ['conflict', 'checks'], base: 'develop', canMerge: false }))).toBe('Conflicts with develop');
    expect(statusWords(makeRow({ group: 'blocked', why: ['checks'], failing: ['typecheck'], canMerge: false }))).toBe('typecheck failing');
    expect(statusWords(makeRow({ group: 'blocked', why: ['checks'], failing: ['lint', 'unit'], canMerge: false }))).toBe('Checks failing');
    expect(statusWords(makeRow({ group: 'blocked', why: ['behind'], base: 'main', canMerge: false }))).toBe('Behind main');
    expect(statusWords(makeRow({ group: 'blocked', why: ['review'], canMerge: false }))).toBe('Waiting on review');
    expect(statusWords(makeRow({ group: 'blocked', why: ['rules'], canMerge: false }))).toBe('Blocked by branch rules');
    expect(statusWords(makeRow({ group: 'blocked', why: ['pending'], canMerge: false }))).toBe('Checks running');
    expect(statusWords(makeRow({ group: 'blocked', why: [], canMerge: false }))).toBe('Blocked');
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
  it('returns the exact explanation and action for each gh trouble state', () => {
    expect(troubleWords('no-gh')).toEqual({
      words: "Mercury reads pull requests through GitHub's gh tool, which isn't installed.",
      action: { label: 'Install gh', link: 'https://cli.github.com' },
    });
    expect(troubleWords('signed-out')).toEqual({
      words: 'gh is signed out. Run gh auth login in a terminal, then come back.',
    });
    expect(troubleWords('offline')).toEqual({
      words: 'Offline. Showing the last reading.',
    });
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
    const sections = sectionsOf(fixturePulls);
    expect(sections.map((s) => [s.group, s.rows.length])).toEqual([
      ['ready', 2],
      ['blocked', 3],
      ['draft', 2],
    ]);

    const blocked = sections[1].rows;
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
