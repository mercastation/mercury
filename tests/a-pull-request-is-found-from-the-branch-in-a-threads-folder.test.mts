// A PULL REQUEST IS FOUND FROM THE BRANCH IN A THREAD'S FOLDER.
//
// When an open pull request has no recorded link yet, checking each project's
// worktrees ties a thread whose task folder is on that PR's head branch (even
// after the branch was renamed) in the same repository — and never ties a
// matching branch name from a different repository.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PullRequests, type PrStore } from '../main/pull-requests.mts';
import { readPrLinks } from '../main/pull-requests-disk.mts';
import type { RunGh, RunGit } from '../main/pull-requests-gh.mts';

const T0 = 1_795_000_000_000;

let tmp: string;
let productDir: string;
let userDir: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prs-folder-'));
  productDir = path.join(tmp, 'shop');
  userDir = path.join(tmp, 'user');
  fs.mkdirSync(productDir, { recursive: true });
  fs.mkdirSync(userDir, { recursive: true });
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('tying an unlinked pull request from a thread worktree folder', () => {
  it('ties a renamed branch in the same repo with source folder and ignores the same branch in another repo', async () => {
    const store: PrStore = {
      listProducts: () => [
        { slug: 'shop', repoPath: '/repos/shop' },
        { slug: 'billing', repoPath: '/repos/billing' },
      ],
      listItems: () => [
        {
          product: 'shop',
          id: 'w-cart-1',
          title: 'Raw title',
          label: 'Add the cart',
          status: 'open',
          createdAt: T0 - 5_000,
        },
      ],
      productDir: () => productDir,
    };

    const gh: RunGh = async (args) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
      }
      if (args[0] === 'auth' && args[1] === 'token') return { code: 0, out: 'tok-octo\n' };
      if (args[0] === 'search') {
        return {
          code: 0,
          out: JSON.stringify([
            { number: 7, url: 'https://github.com/Acme/Shop/pull/7', repository: { nameWithOwner: 'Acme/Shop' } },
            { number: 8, url: 'https://github.com/other/billing/pull/8', repository: { nameWithOwner: 'other/billing' } },
          ]),
        };
      }
      if (args[0] === 'pr' && args[1] === 'view') {
        const num = Number(args[2]);
        const repo = args[4];
        return {
          code: 0,
          out: JSON.stringify({
            number: num,
            url: `https://github.com/${repo}/pull/${num}`,
            title: num === 7 ? 'Cart checkout flow' : 'Other repo branch collision',
            state: 'OPEN',
            isDraft: false,
            mergeable: 'MERGEABLE',
            mergeStateStatus: num === 7 ? 'BEHIND' : 'CLEAN',
            statusCheckRollup: [],
            reviewDecision: 'APPROVED',
            baseRefName: 'main',
            headRefName: 'feat/cart-renamed',
            headRefOid: `oid-${num}`,
            createdAt: '2026-12-01T10:00:00Z',
            updatedAt: '2026-12-01T10:05:00Z',
          }),
        };
      }
      return { code: 1, out: '' };
    };

    const git: RunGit = async (args) => {
      if (args.includes('worktree')) {
        return {
          code: 0,
          out: [
            'worktree /repos/shop',
            'HEAD 1111111111111111111111111111111111111111',
            'branch refs/heads/main',
            '',
            'worktree /repos/shop/.claude/worktrees/w-cart-1',
            'HEAD 2222222222222222222222222222222222222222',
            'branch refs/heads/feat/cart-renamed',
            '',
          ].join('\n'),
        };
      }
      if (args.includes('get-url')) {
        if (args[1] === '/repos/billing') return { code: 0, out: 'git@work:other/billing.git\n' };
        return { code: 0, out: 'git@work:acme/shop.git\n' };
      }
      return { code: 1, out: '' };
    };

    const watcher = new PullRequests({
      store,
      userDir,
      repoFolderOf: (slug) => (slug === 'shop' ? '/repos/shop' : slug === 'billing' ? '/repos/billing' : null),
      gh,
      git,
      now: () => T0,
    });

    const view = await watcher.refresh();
    const shopRow = view.rows.find((r) => r.number === 7);
    const otherRow = view.rows.find((r) => r.number === 8);

    expect(shopRow).toMatchObject({
      repo: 'Acme/Shop',
      number: 7,
      group: 'blocked',
      why: ['behind'],
      canSendBack: true,
      thread: { product: 'shop', id: 'w-cart-1', title: 'Add the cart', status: 'open', source: 'folder' },
    });
    expect(otherRow?.thread).toBeUndefined();
    expect(otherRow?.canSendBack).toBe(false);

    const written = readPrLinks(productDir);
    expect(written).toHaveLength(1);
    expect(written[0]).toMatchObject({
      repo: 'Acme/Shop',
      number: 7,
      product: 'shop',
      thread: 'w-cart-1',
      head: 'feat/cart-renamed',
      source: 'folder',
    });
  });

  it('never ties a cross-repository (fork) PR by folder branch match', async () => {
    const store: PrStore = {
      listProducts: () => [
        { slug: 'shop', repoPath: '/repos/shop' },
        { slug: 'billing', repoPath: '/repos/billing' },
      ],
      listItems: () => [{ product: 'shop', id: 'w-cart-1', title: 'Add the cart', status: 'open', createdAt: T0 }],
      productDir: () => productDir,
    };
    const gh: RunGh = async (args) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
      }
      if (args[0] === 'auth' && args[1] === 'token') return { code: 0, out: 'tok-octo\n' };
      if (args[0] === 'search') {
        return { code: 0, out: JSON.stringify([{ number: 99, url: 'https://github.com/acme/shop/pull/99', repository: { nameWithOwner: 'acme/shop' } }]) };
      }
      if (args[0] === 'pr' && args[1] === 'view') {
        return {
          code: 0,
          out: JSON.stringify({
            number: 99, url: 'https://github.com/acme/shop/pull/99', title: 'Fork PR with colliding branch',
            state: 'OPEN', isDraft: false, isCrossRepository: true, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
            statusCheckRollup: [], reviewDecision: 'APPROVED',
            baseRefName: 'main', headRefName: 'feat/cart-renamed', headRefOid: 'oid-99',
            createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:05:00Z',
          }),
        };
      }
      return { code: 1, out: '' };
    };
    const git: RunGit = async (args) => {
      if (args.includes('worktree')) {
        return {
          code: 0,
          out: 'worktree /repos/shop/.claude/worktrees/w-cart-1\nHEAD 2222\nbranch refs/heads/feat/cart-renamed\n\n',
        };
      }
      if (args.includes('get-url')) return { code: 0, out: 'git@github.com:acme/shop.git\n' };
      return { code: 1, out: '' };
    };

    const watcher = new PullRequests({
      store, userDir, repoFolderOf: () => '/repos/shop', gh, git, now: () => T0,
    });
    const view = await watcher.refresh();
    expect(view.rows).toHaveLength(1);
    expect(view.rows[0].thread).toBeUndefined();
    expect(readPrLinks(productDir)).toEqual([]);
  });
});
