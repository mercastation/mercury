// A THREAD THAT NAMES A PULL REQUEST IN ITS TITLE IS TIED TO IT.
//
// Mention matching inspects only title, label and body — never notes, results,
// answers, problem or progress — so an agent quoting someone else's PR cannot
// steal it. When multiple threads mention the same PR, the newest wins, and a
// folder tie always outranks a mention tie.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PullRequests, type PrItem, type PrStore } from '../main/pull-requests.mts';
import { readPrLinks } from '../main/pull-requests-disk.mts';
import type { RunGh, RunGit } from '../main/pull-requests-gh.mts';

const T0 = 1_795_000_000_000;
const MIN = 60_000;

let tmp: string;
let productDir: string;
let userDir: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prs-mention-'));
  productDir = path.join(tmp, 'shop');
  userDir = path.join(tmp, 'user');
  fs.mkdirSync(productDir, { recursive: true });
  fs.mkdirSync(userDir, { recursive: true });
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function makeGh(prs: Array<{ number: number; title: string; head: string }>): RunGh {
  return async (args) => {
    if (args[0] === 'auth' && args[1] === 'status') {
      return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
    }
    if (args[0] === 'auth' && args[1] === 'token') return { code: 0, out: 'tok-octo\n' };
    if (args[0] === 'search') {
      return {
        code: 0,
        out: JSON.stringify(prs.map((p) => ({
          number: p.number,
          url: `https://github.com/acme/shop/pull/${p.number}`,
          repository: { nameWithOwner: 'acme/shop' },
        }))),
      };
    }
    if (args[0] === 'pr' && args[1] === 'view') {
      const hit = prs.find((p) => String(p.number) === args[2]);
      if (!hit) return { code: 1, out: 'not found' };
      return {
        code: 0,
        out: JSON.stringify({
          number: hit.number,
          url: `https://github.com/acme/shop/pull/${hit.number}`,
          title: hit.title,
          state: 'OPEN',
          isDraft: false,
          mergeable: 'MERGEABLE',
          mergeStateStatus: 'CLEAN',
          statusCheckRollup: [],
          reviewDecision: 'APPROVED',
          baseRefName: 'main',
          headRefName: hit.head,
          headRefOid: `oid-${hit.number}`,
          createdAt: '2026-12-01T10:00:00Z',
          updatedAt: '2026-12-01T10:05:00Z',
        }),
      };
    }
    return { code: 1, out: '' };
  };
}

describe('tying pull requests mentioned in thread titles or bodies', () => {
  it('ties title and body mentions, ignores notes/results, picks the newest thread, and lets folder outrank mention', async () => {
    // Extra fields (note, result, answer, problem, progress) mimic real StoreItem rows and must be ignored.
    const items: Array<PrItem & Record<string, unknown>> = [
      {
        product: 'shop',
        id: 'w-old',
        title: 'Check https://github.com/acme/shop/pull/31',
        status: 'done',
        createdAt: T0 - 10 * MIN,
      },
      {
        product: 'shop',
        id: 'w-new',
        title: 'Follow up on cart',
        body: 'Working on https://github.com/acme/shop/pull/31/files today.',
        status: 'open',
        createdAt: T0 - 2 * MIN,
      },
      {
        product: 'shop',
        id: 'w-noisy',
        title: 'Unrelated thread',
        body: 'No link here.',
        note: 'Saw https://github.com/acme/shop/pull/32',
        result: 'Compared with https://github.com/acme/shop/pull/32',
        answer: 'Look at https://github.com/acme/shop/pull/32',
        problem: 'Context https://github.com/acme/shop/pull/32',
        progress: 'Done https://github.com/acme/shop/pull/32',
        status: 'open',
        createdAt: T0 - MIN,
      },
      {
        product: 'shop',
        id: 'w-mentioned-33',
        title: 'Review https://github.com/acme/shop/pull/33',
        status: 'open',
        createdAt: T0 - MIN,
      },
      {
        product: 'shop',
        id: 'w-folder-33',
        title: 'Build shipping calculator',
        status: 'open',
        createdAt: T0 - 20 * MIN,
      },
    ];

    const store: PrStore = {
      listProducts: () => [{ slug: 'shop', repoPath: '/repos/shop' }],
      listItems: () => items,
      productDir: () => productDir,
    };

    const gh = makeGh([
      { number: 31, title: 'Cart update', head: 'feat/cart-31' },
      { number: 32, title: 'Quoted only in notes', head: 'feat/notes-32' },
      { number: 33, title: 'Shipping calculator', head: 'feat/shipping-33' },
    ]);

    const git: RunGit = async (args) => {
      if (args.includes('worktree')) {
        return {
          code: 0,
          out: [
            'worktree /repos/shop/.claude/worktrees/w-folder-33',
            'HEAD 1111111111111111111111111111111111111111',
            'branch refs/heads/feat/shipping-33',
            '',
          ].join('\n'),
        };
      }
      if (args.includes('get-url')) return { code: 0, out: 'https://github.com/acme/shop.git\n' };
      return { code: 1, out: '' };
    };

    const watcher = new PullRequests({
      store,
      userDir,
      repoFolderOf: (slug) => (slug === 'shop' ? '/repos/shop' : null),
      gh,
      git,
      now: () => T0,
    });

    const view = await watcher.refresh();
    const row31 = view.rows.find((r) => r.number === 31);
    const row32 = view.rows.find((r) => r.number === 32);
    const row33 = view.rows.find((r) => r.number === 33);

    expect(row31?.thread).toEqual({
      product: 'shop',
      id: 'w-new',
      title: 'Follow up on cart',
      status: 'open',
      source: 'mention',
    });
    expect(row32?.thread).toBeUndefined();
    expect(row33?.thread).toEqual({
      product: 'shop',
      id: 'w-folder-33',
      title: 'Build shipping calculator',
      status: 'open',
      source: 'folder',
    });

    const onDisk = readPrLinks(productDir);
    expect(onDisk.map((l) => [l.number, l.thread, l.source])).toEqual([
      [33, 'w-folder-33', 'folder'],
      [31, 'w-new', 'mention'],
    ]);
  });

  it('prefers an open thread over a newer done thread for a mention, and reads a merged mention-only PR only once', async () => {
    const items: PrItem[] = [
      {
        product: 'shop',
        id: 'w-open-older',
        title: 'Still working on https://github.com/acme/shop/pull/60',
        status: 'open',
        createdAt: T0 - 30 * MIN,
      },
      {
        product: 'shop',
        id: 'w-done-newer',
        title: 'Closed note about https://github.com/acme/shop/pull/60',
        status: 'done',
        createdAt: T0 - MIN,
      },
      {
        product: 'shop',
        id: 'w-old-merged',
        title: 'Historical reference https://github.com/acme/shop/pull/61',
        status: 'open',
        createdAt: T0 - MIN,
      },
    ];

    const store: PrStore = {
      listProducts: () => [{ slug: 'shop', repoPath: null }],
      listItems: () => items,
      productDir: () => productDir,
    };

    const viewCalls: string[] = [];
    const gh: RunGh = async (args) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
      }
      if (args[0] === 'auth' && args[1] === 'token') return { code: 0, out: 'tok-octo\n' };
      if (args[0] === 'search') return { code: 0, out: '[]' };
      if (args[0] === 'pr' && args[1] === 'view') {
        viewCalls.push(args[2]);
        const num = Number(args[2]);
        return {
          code: 0,
          out: JSON.stringify({
            number: num,
            url: `https://github.com/acme/shop/pull/${num}`,
            title: num === 60 ? 'Open PR' : 'Already merged PR',
            state: num === 60 ? 'OPEN' : 'MERGED',
            isDraft: false,
            mergeable: 'MERGEABLE',
            mergeStateStatus: 'CLEAN',
            statusCheckRollup: [],
            reviewDecision: 'APPROVED',
            baseRefName: 'main',
            headRefName: `feat/${num}`,
            headRefOid: `oid-${num}`,
            createdAt: '2026-12-01T10:00:00Z',
            updatedAt: '2026-12-01T10:05:00Z',
            ...(num === 61 ? { mergedAt: '2026-11-30T10:00:00Z' } : {}),
          }),
        };
      }
      return { code: 1, out: '' };
    };
    const git: RunGit = async () => ({ code: 128, out: '' });

    const watcher = new PullRequests({ store, userDir, repoFolderOf: () => null, gh, git, now: () => T0 });
    const first = await watcher.refresh();
    expect(first.rows).toHaveLength(1);
    expect(first.rows[0].thread?.id).toBe('w-open-older');
    expect(viewCalls.filter((n) => n === '61')).toHaveLength(1);

    // Second forced refresh skips the already-merged mention-only PR #61.
    await watcher.refresh({ force: true });
    expect(viewCalls.filter((n) => n === '61')).toHaveLength(1);
  });
});
