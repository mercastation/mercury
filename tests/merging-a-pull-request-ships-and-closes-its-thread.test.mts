// MERGING A PULL REQUEST SHIPS AND CLOSES ITS THREAD.
//
// Merging re-checks GitHub right before calling `gh pr merge --<method>
// --match-head-commit <oid>`, refuses drafts/blocked PRs/read-only accounts/
// concurrent merges, surfaces gh's own refusal words without shipping, handles
// merge queues, and ships + closes agent/folder-tied threads exactly once
// (both after an in-app merge and when merged on github.com) while leaving
// mention-only threads untouched.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PullRequests, type PrItem, type PrStore } from '../main/pull-requests.mts';
import { appendPrLink, readPrLinks } from '../main/pull-requests-disk.mts';
import type { RunGh, RunGit } from '../main/pull-requests-gh.mts';
import type { PullRequestsView } from '../shared/pull-requests.mts';

const T0 = 1_795_000_000_000;

let tmp: string;
let productDir: string;
let userDir: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prs-merge-'));
  productDir = path.join(tmp, 'shop');
  userDir = path.join(tmp, 'user');
  fs.mkdirSync(productDir, { recursive: true });
  fs.mkdirSync(userDir, { recursive: true });
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const noGit: RunGit = async () => ({ code: 128, out: '' });

function rawPr(overrides: Record<string, unknown> = {}) {
  return {
    number: 15,
    url: 'https://github.com/acme/shop/pull/15',
    title: 'Add the cart',
    state: 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    statusCheckRollup: [],
    reviewDecision: 'APPROVED',
    baseRefName: 'main',
    headRefName: 'feat/cart',
    headRefOid: 'head-oid-15',
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-01T10:05:00Z',
    ...overrides,
  };
}

function fakeStore(items: PrItem[]) {
  const shippedCalls: Array<{ slug: string; id: string; sha: string | null; labels: string[] }> = [];
  const store: PrStore = {
    listProducts: () => [{ slug: 'shop', repoPath: null }],
    listItems: () => items,
    productDir: () => productDir,
    readItem: (slug, id) => items.find((i) => i.product === slug && i.id === id) ?? null,
    shipped: (slug, id, { sha, labels }) => {
      shippedCalls.push({ slug, id, sha, labels });
    },
  };
  return { store, shippedCalls };
}

describe('merging a pull request from the PRs place', () => {
  it('merges with the chosen method and head oid, marks busy, and ships its agent-linked thread', async () => {
    appendPrLink(productDir, {
      repo: 'acme/shop', number: 15, url: 'https://github.com/acme/shop/pull/15',
      product: 'shop', thread: 'w-cart', source: 'agent', at: T0 - 5_000,
    });
    const { store, shippedCalls } = fakeStore([
      { product: 'shop', id: 'w-cart', title: 'Add the cart', status: 'blocked', labels: ['ship', 'keep-me'], createdAt: T0 - 10_000 },
    ]);

    let merged = false;
    const mergeCalls: string[][] = [];
    const emitted: PullRequestsView[] = [];
    const gh: RunGh = async (args) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
      }
      if (args[0] === 'auth' && args[1] === 'token') return { code: 0, out: 'tok-octo\n' };
      if (args[0] === 'search') return { code: 0, out: '[]' };
      if (args[0] === 'repo' && args[1] === 'view') {
        return {
          code: 0,
          out: JSON.stringify({
            squashMergeAllowed: true, mergeCommitAllowed: true, rebaseMergeAllowed: true,
            viewerDefaultMergeMethod: 'SQUASH', viewerPermission: 'WRITE',
          }),
        };
      }
      if (args[0] === 'pr' && args[1] === 'view') {
        return {
          code: 0,
          out: JSON.stringify(
            merged
              ? rawPr({ state: 'MERGED', mergedAt: '2026-12-01T11:00:00Z', mergeCommit: { oid: 'merge-sha-15' } })
              : rawPr(),
          ),
        };
      }
      if (args[0] === 'pr' && args[1] === 'merge') {
        mergeCalls.push(args);
        merged = true;
        return { code: 0, out: '' };
      }
      return { code: 1, out: '' };
    };

    const watcher = new PullRequests({
      store, userDir, repoFolderOf: () => null, gh, git: noGit, now: () => T0,
      changed: (v) => emitted.push(v),
    });
    await watcher.refresh();

    const result = await watcher.merge({ repo: 'acme/shop', number: 15 });
    expect(result).toEqual({ ok: true });
    expect(mergeCalls).toEqual([
      ['pr', 'merge', '15', '--repo', 'acme/shop', '--squash', '--match-head-commit', 'head-oid-15'],
    ]);
    expect(emitted.some((v) => v.rows.some((r) => r.number === 15 && r.busy === 'merging'))).toBe(true);
    expect(shippedCalls).toEqual([
      { slug: 'shop', id: 'w-cart', sha: 'merge-sha-15', labels: ['keep-me'] },
    ]);
    expect(watcher.view().rows).toEqual([]);
  });

  it('returns gh refusal words without shipping when gh pr merge fails', async () => {
    appendPrLink(productDir, {
      repo: 'acme/shop', number: 15, url: 'https://github.com/acme/shop/pull/15',
      product: 'shop', thread: 'w-cart', source: 'folder', at: T0 - 5_000,
    });
    const { store, shippedCalls } = fakeStore([
      { product: 'shop', id: 'w-cart', title: 'Add the cart', status: 'open', labels: ['ship'] },
    ]);

    const gh: RunGh = async (args) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
      }
      if (args[0] === 'auth' && args[1] === 'token') return { code: 0, out: 'tok-octo\n' };
      if (args[0] === 'search') return { code: 0, out: '[]' };
      if (args[0] === 'repo' && args[1] === 'view') {
        return { code: 0, out: JSON.stringify({ squashMergeAllowed: true, mergeCommitAllowed: false, rebaseMergeAllowed: false, viewerPermission: 'ADMIN' }) };
      }
      if (args[0] === 'pr' && args[1] === 'view') return { code: 0, out: JSON.stringify(rawPr()) };
      if (args[0] === 'pr' && args[1] === 'merge') return { code: 1, out: 'Head branch was modified. Review and try the merge again.' };
      return { code: 1, out: '' };
    };

    const watcher = new PullRequests({ store, userDir, repoFolderOf: () => null, gh, git: noGit, now: () => T0 });
    await watcher.refresh();

    const result = await watcher.merge({ repo: 'acme/shop', number: 15 });
    expect(result).toEqual({ ok: false, said: 'Head branch was modified. Review and try the merge again.' });
    expect(shippedCalls).toEqual([]);
    expect(watcher.view().rows[0]?.busy).toBeUndefined();
  });

  it('refuses drafts, blocked PRs, already-merged PRs and read-only accounts without calling gh pr merge', async () => {
    const { store } = fakeStore([]);
    let currentPr = rawPr({ isDraft: true });
    let permission = 'WRITE';
    let mergeCalls = 0;

    const gh: RunGh = async (args) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
      }
      if (args[0] === 'auth' && args[1] === 'token') return { code: 0, out: 'tok-octo\n' };
      if (args[0] === 'repo' && args[1] === 'view') {
        return { code: 0, out: JSON.stringify({ squashMergeAllowed: true, mergeCommitAllowed: false, rebaseMergeAllowed: false, viewerPermission: permission }) };
      }
      if (args[0] === 'pr' && args[1] === 'view') return { code: 0, out: JSON.stringify(currentPr) };
      if (args[0] === 'pr' && args[1] === 'merge') {
        mergeCalls += 1;
        return { code: 0, out: '' };
      }
      return { code: 1, out: '' };
    };

    const watcher = new PullRequests({ store, userDir, repoFolderOf: () => null, gh, git: noGit, now: () => T0 });

    expect(await watcher.merge({ repo: 'acme/shop', number: 15 })).toEqual({ ok: false, said: 'It is still a draft.' });

    currentPr = rawPr({ mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' });
    expect(await watcher.merge({ repo: 'acme/shop', number: 15 })).toEqual({
      ok: false,
      said: 'Not ready to merge: Conflicts with main.',
    });

    currentPr = rawPr({ state: 'MERGED' });
    expect(await watcher.merge({ repo: 'acme/shop', number: 15 })).toEqual({
      ok: false,
      said: 'It is already merged or closed.',
    });

    currentPr = rawPr();
    permission = 'READ';
    expect(await watcher.merge({ repo: 'acme/shop', number: 15 })).toEqual({
      ok: false,
      said: 'This account cannot merge in acme/shop.',
    });

    expect(mergeCalls).toBe(0);
  });

  it('ships an agent/folder thread once when merged on github.com and leaves a mention tie untouched', async () => {
    appendPrLink(productDir, {
      repo: 'acme/shop', number: 40, url: 'https://github.com/acme/shop/pull/40',
      product: 'shop', thread: 'w-folder', source: 'folder', at: T0 - 5_000,
    });
    appendPrLink(productDir, {
      repo: 'acme/shop', number: 41, url: 'https://github.com/acme/shop/pull/41',
      product: 'shop', thread: 'w-mention', source: 'mention', at: T0 - 5_000,
    });
    const { store, shippedCalls } = fakeStore([
      { product: 'shop', id: 'w-folder', title: 'Folder thread', status: 'open', labels: ['ship'] },
      { product: 'shop', id: 'w-mention', title: 'Mention thread', status: 'open', labels: [] },
    ]);

    const gh: RunGh = async (args) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
      }
      if (args[0] === 'auth' && args[1] === 'token') return { code: 0, out: 'tok-octo\n' };
      if (args[0] === 'search') return { code: 0, out: '[]' };
      if (args[0] === 'pr' && args[1] === 'view') {
        const num = Number(args[2]);
        return {
          code: 0,
          out: JSON.stringify(rawPr({
            number: num,
            url: `https://github.com/acme/shop/pull/${num}`,
            state: 'MERGED',
            mergedAt: '2026-12-01T12:00:00Z',
            mergeCommit: { oid: `sha-${num}` },
          })),
        };
      }
      return { code: 1, out: '' };
    };

    const watcher = new PullRequests({ store, userDir, repoFolderOf: () => null, gh, git: noGit, now: () => T0 });
    await watcher.refresh();
    await watcher.refresh({ force: true });

    expect(shippedCalls).toEqual([{ slug: 'shop', id: 'w-folder', sha: 'sha-40', labels: [] }]);
    expect(readPrLinks(productDir).filter((l) => l.number === 40 && l.mergedAt)).toHaveLength(1);
    expect(readPrLinks(productDir).filter((l) => l.number === 41 && l.mergedAt)).toHaveLength(1);
  });

  it('refuses a second concurrent merge of the same PR and reports queued when a merge queue keeps it open', async () => {
    const { store, shippedCalls } = fakeStore([]);
    let releaseMerge!: () => void;
    const mergeGate = new Promise<void>((resolve) => { releaseMerge = resolve; });

    const gh: RunGh = async (args) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
      }
      if (args[0] === 'auth' && args[1] === 'token') return { code: 0, out: 'tok-octo\n' };
      if (args[0] === 'search') return { code: 0, out: '[]' };
      if (args[0] === 'repo' && args[1] === 'view') {
        return { code: 0, out: JSON.stringify({ squashMergeAllowed: true, mergeCommitAllowed: false, rebaseMergeAllowed: false, viewerPermission: 'MAINTAIN' }) };
      }
      if (args[0] === 'pr' && args[1] === 'view') return { code: 0, out: JSON.stringify(rawPr()) };
      if (args[0] === 'pr' && args[1] === 'merge') {
        await mergeGate;
        return { code: 0, out: '' };
      }
      return { code: 1, out: '' };
    };

    const watcher = new PullRequests({ store, userDir, repoFolderOf: () => null, gh, git: noGit, now: () => T0 });
    const first = watcher.merge({ repo: 'acme/shop', number: 15 });
    const second = await watcher.merge({ repo: 'acme/shop', number: 15 });
    expect(second).toEqual({ ok: false, said: 'Already merging.' });

    releaseMerge();
    expect(await first).toEqual({ ok: true, said: 'Queued to merge.' });
    expect(shippedCalls).toEqual([]);
  });
});
