// WHAT THE AGENT SAID ABOUT A PULL REQUEST OUTRANKS THE FOLDER AND A MENTION.
//
// A PR can be linked to a thread by the agent itself, by the branch checked out
// in the thread's folder, or by a bare URL mentioned in a title or body. Folding
// those lines enforces the trust order (agent > folder > mention), preserves
// terminal merged/closed records, and normalizes GitHub PR URLs and merge methods.
import { describe, it, expect } from 'vitest';
import {
  allPrUrls,
  foldLinks,
  mergeMethodFor,
  parsePrUrl,
  prKey,
  type PrLink,
  type PrSource,
} from '../shared/pull-requests.mts';

const T0 = 1_795_000_000_000;
const MIN = 60_000;

function link(patch: Partial<PrLink> = {}): PrLink {
  const repo = patch.repo ?? 'acme/app';
  const number = patch.number ?? 12;
  return {
    repo,
    number,
    url: patch.url ?? `https://github.com/${repo}/pull/${number}`,
    product: 'app',
    thread: 'w-1',
    source: 'agent' as PrSource,
    at: T0,
    ...patch,
  };
}

describe('folding pull-request link lines by source trust', () => {
  it('never lets a weaker source replace a stronger one on another thread', () => {
    const folded = foldLinks([
      link({ thread: 'w-agent', source: 'agent', at: T0 }),
      link({ thread: 'w-folder', source: 'folder', at: T0 + MIN }),
      link({ thread: 'w-mention', source: 'mention', at: T0 + 2 * MIN }),
    ]);
    expect(folded.get(prKey('acme/app', 12))?.thread).toBe('w-agent');
    expect(folded.get(prKey('acme/app', 12))?.source).toBe('agent');

    const folderHeld = foldLinks([
      link({ thread: 'w-folder', source: 'folder', at: T0 }),
      link({ thread: 'w-mention', source: 'mention', at: T0 + MIN }),
    ]);
    expect(folderHeld.get(prKey('acme/app', 12))?.thread).toBe('w-folder');
  });

  it('lets an equally or more trusted source replace the thread', () => {
    const equal = foldLinks([
      link({ thread: 'w-old', source: 'folder', at: T0 }),
      link({ thread: 'w-new', source: 'folder', at: T0 + MIN }),
    ]);
    expect(equal.get(prKey('acme/app', 12))?.thread).toBe('w-new');

    const stronger = foldLinks([
      link({ thread: 'w-old', source: 'mention', at: T0 }),
      link({ thread: 'w-new', source: 'agent', at: T0 + MIN }),
    ]);
    expect(stronger.get(prKey('acme/app', 12))?.thread).toBe('w-new');
    expect(stronger.get(prKey('acme/app', 12))?.source).toBe('agent');
  });

  it('merges lines for the same product and thread while keeping the stronger source', () => {
    const folded = foldLinks([
      link({ thread: 'w-1', source: 'agent', head: 'feat/one', at: T0 }),
      link({ thread: 'w-1', source: 'mention', at: T0 + MIN }),
      link({ thread: 'w-1', source: 'folder', head: 'feat/renamed', at: T0 + 2 * MIN }),
    ]);
    expect(folded.get(prKey('acme/app', 12))).toMatchObject({
      product: 'app',
      thread: 'w-1',
      source: 'agent',
      head: 'feat/renamed',
      at: T0 + 2 * MIN,
    });
  });

  it('treats the same thread id in another product as a different thread', () => {
    const folded = foldLinks([
      link({ product: 'alpha', thread: 'w-1', source: 'agent', at: T0 }),
      link({ product: 'beta', thread: 'w-1', source: 'mention', at: T0 + MIN }),
    ]);
    expect(folded.get(prKey('acme/app', 12))?.product).toBe('alpha');
  });

  it('keeps mergedAt final, lets a later line after closedAt reopen, and sorts lines stably by at', () => {
    const merged = foldLinks([
      link({ thread: 'w-1', source: 'folder', at: T0 }),
      link({ thread: 'w-1', source: 'folder', at: T0 + MIN, mergedAt: T0 + MIN }),
      link({ thread: 'w-2', source: 'agent', at: T0 + 2 * MIN }),
    ]);
    expect(merged.get(prKey('acme/app', 12))).toMatchObject({
      thread: 'w-1',
      mergedAt: T0 + MIN,
    });

    // After closedAt, a later line with greater at and no closedAt ties the PR again.
    const reopened = foldLinks([
      link({ thread: 'w-1', source: 'mention', at: T0, closedAt: T0 }),
      link({ thread: 'w-2', source: 'agent', at: T0 + MIN }),
    ]);
    expect(reopened.get(prKey('acme/app', 12))).toMatchObject({
      thread: 'w-2',
      source: 'agent',
      at: T0 + MIN,
    });
    expect(reopened.get(prKey('acme/app', 12))?.closedAt).toBeUndefined();

    // A line at the same timestamp as closedAt does not reopen it.
    const stillClosed = foldLinks([
      link({ thread: 'w-1', source: 'folder', at: T0, closedAt: T0 }),
      link({ thread: 'w-2', source: 'agent', at: T0 }),
    ]);
    expect(stillClosed.get(prKey('acme/app', 12))).toMatchObject({
      thread: 'w-1',
      closedAt: T0,
    });

    // Lines from multiple products arrive out of chronological order; stable sort by `at` decides winner.
    const crossProduct = foldLinks([
      link({ product: 'beta', thread: 'w-newer', source: 'folder', at: T0 + 2 * MIN }),
      link({ product: 'alpha', thread: 'w-older', source: 'folder', at: T0 }),
    ]);
    expect(crossProduct.get(prKey('acme/app', 12))).toMatchObject({
      product: 'beta',
      thread: 'w-newer',
    });
  });

  it('folds repo names case-insensitively under one key', () => {
    const folded = foldLinks([
      link({ repo: 'Acme/App', thread: 'w-1', source: 'mention', at: T0 }),
      link({ repo: 'acme/app', thread: 'w-2', source: 'agent', at: T0 + MIN }),
    ]);
    expect(folded.size).toBe(1);
    expect(folded.get('acme/app#12')?.thread).toBe('w-2');
  });
});

describe('parsing GitHub pull-request URLs', () => {
  it('extracts and canonicalizes a pull-request URL with suffixes or punctuation', () => {
    expect(parsePrUrl('Opened https://github.com/acme/app/pull/42/files?w=1#diff-123.')).toEqual({
      repo: 'acme/app',
      number: 42,
      url: 'https://github.com/acme/app/pull/42',
    });
    expect(parsePrUrl('See (https://github.com/org-1/my.repo_2/pull/9#issuecomment-55).')).toEqual({
      repo: 'org-1/my.repo_2',
      number: 9,
      url: 'https://github.com/org-1/my.repo_2/pull/9',
    });
  });

  it('ignores issues, other hosts and non-pull URLs', () => {
    expect(parsePrUrl('https://github.com/acme/app/issues/42')).toBeNull();
    expect(parsePrUrl('https://gitlab.com/acme/app/pull/42')).toBeNull();
    expect(parsePrUrl('https://github.com.evil.com/acme/app/pull/42')).toBeNull();
    expect(parsePrUrl('http://github.com/acme/app/pull/42')).toBeNull();
    expect(parsePrUrl('https://github.com/acme/app/pull/0')).toBeNull();
    expect(parsePrUrl('no pull request here')).toBeNull();
  });

  it('lists every distinct pull-request URL in order and dedupes by key', () => {
    const text = [
      'First https://github.com/Acme/App/pull/7/files',
      'Issue https://github.com/Acme/App/issues/8',
      'Again https://github.com/acme/app/pull/7#issuecomment-1',
      'Second https://github.com/acme/web/pull/19?x=1',
    ].join('\n');
    expect(allPrUrls(text)).toEqual([
      { repo: 'Acme/App', number: 7, url: 'https://github.com/Acme/App/pull/7' },
      { repo: 'acme/web', number: 19, url: 'https://github.com/acme/web/pull/19' },
    ]);
  });
});

describe('choosing a merge method for a repository', () => {
  it('uses the preferred method when the repo allows it', () => {
    expect(mergeMethodFor({ squash: true, merge: true, rebase: true, preferred: 'REBASE' })).toBe('rebase');
    expect(mergeMethodFor({ squash: true, merge: true, rebase: false, preferred: 'MERGE' })).toBe('merge');
    expect(mergeMethodFor({ squash: true, merge: false, rebase: false, preferred: 'SQUASH' })).toBe('squash');
  });

  it('falls back to squash, then merge, then rebase when preferred is missing or disallowed', () => {
    expect(mergeMethodFor({ squash: true, merge: true, rebase: false, preferred: 'REBASE' })).toBe('squash');
    expect(mergeMethodFor({ squash: false, merge: true, rebase: true })).toBe('merge');
    expect(mergeMethodFor({ squash: false, merge: false, rebase: true })).toBe('rebase');
    expect(mergeMethodFor({ squash: false, merge: false, rebase: false, preferred: 'SQUASH' })).toBeNull();
  });
});
