// A RUN THAT ENDS ON A PUSHED BRANCH TIES ITS PULL REQUEST.
//
// Right after a thread's run finishes, runEnded checks the thread's folder:
// if it sits on a pushed branch distinct from the thread's base branch and
// GitHub has an open PR for it, it writes a `folder` link (without duplicating
// an existing identical tie) and refreshes the PRs view. Unpushed branches and
// the base branch ask GitHub nothing.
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
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prs-run-ended-'));
  productDir = path.join(tmp, 'shop');
  userDir = path.join(tmp, 'user');
  fs.mkdirSync(productDir, { recursive: true });
  fs.mkdirSync(userDir, { recursive: true });
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('tying a pull request when a thread run ends', () => {
  it('writes one folder link for a pushed branch, refreshes, and writes no duplicate on a second runEnded', async () => {
    const store: PrStore = {
      listProducts: () => [{ slug: 'shop', repoPath: '/repos/shop' }],
      listItems: () => [{ product: 'shop', id: 'w-cart', title: 'Add the cart', status: 'open', baseBranch: 'main' }],
      productDir: () => productDir,
    };

    const gh: RunGh = async (args) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
      }
      if (args[0] === 'auth' && args[1] === 'token') return { code: 0, out: 'tok-octo\n' };
      if (args[0] === 'search') return { code: 0, out: '[]' };
      if (args[0] === 'pr' && args[1] === 'list') {
        return {
          code: 0,
          out: JSON.stringify([
            { number: 52, url: 'https://github.com/acme/shop/pull/52', headRefName: 'feat/cart', headRepositoryOwner: { login: 'acme' } },
          ]),
        };
      }
      if (args[0] === 'pr' && args[1] === 'view') {
        return {
          code: 0,
          out: JSON.stringify({
            number: 52, url: 'https://github.com/acme/shop/pull/52', title: 'Add the cart',
            state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
            statusCheckRollup: [], reviewDecision: 'APPROVED',
            baseRefName: 'main', headRefName: 'feat/cart', headRefOid: 'oid-52',
            createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:05:00Z',
          }),
        };
      }
      return { code: 1, out: '' };
    };

    const git: RunGit = async (args) => {
      if (args.includes('--show-current')) return { code: 0, out: 'feat/cart\n' };
      if (args.includes('@{u}')) return { code: 0, out: 'origin/feat/cart\n' };
      if (args.includes('get-url')) return { code: 0, out: 'git@github.com:acme/shop.git\n' };
      return { code: 1, out: '' };
    };

    const watcher = new PullRequests({ store, userDir, repoFolderOf: () => null, gh, git, now: () => T0 });
    await watcher.runEnded({ id: 'w-cart', baseBranch: 'main' }, 'shop', '/repos/shop/.claude/worktrees/w-cart');

    expect(readPrLinks(productDir)).toEqual([
      {
        repo: 'acme/shop',
        number: 52,
        url: 'https://github.com/acme/shop/pull/52',
        product: 'shop',
        thread: 'w-cart',
        head: 'feat/cart',
        source: 'folder',
        at: T0,
      },
    ]);
    expect(watcher.view().rows).toHaveLength(1);
    expect(watcher.view().rows[0]).toMatchObject({ number: 52, thread: { id: 'w-cart', source: 'folder' } });

    // A second runEnded with the same branch writes no duplicate line on disk.
    await watcher.runEnded({ id: 'w-cart', baseBranch: 'main' }, 'shop', '/repos/shop/.claude/worktrees/w-cart');
    expect(readPrLinks(productDir)).toHaveLength(1);
  });

  it('asks gh nothing when the branch has no upstream or equals the thread baseBranch', async () => {
    const store: PrStore = {
      listProducts: () => [{ slug: 'shop', repoPath: '/repos/shop' }],
      listItems: () => [],
      productDir: () => productDir,
    };

    let ghCalls = 0;
    const gh: RunGh = async () => {
      ghCalls += 1;
      return { code: 0, out: '' };
    };

    const unpushedGit: RunGit = async (args) => {
      if (args.includes('--show-current')) return { code: 0, out: 'feat/local-only\n' };
      if (args.includes('@{u}')) return { code: 128, out: 'fatal: no upstream configured' };
      return { code: 1, out: '' };
    };
    const w1 = new PullRequests({ store, userDir, repoFolderOf: () => null, gh, git: unpushedGit, now: () => T0 });
    await w1.runEnded({ id: 'w-1', baseBranch: 'main' }, 'shop', '/repos/shop/.claude/worktrees/w-1');

    const baseBranchGit: RunGit = async (args) => {
      if (args.includes('--show-current')) return { code: 0, out: 'main\n' };
      if (args.includes('@{u}')) return { code: 0, out: 'origin/main\n' };
      if (args.includes('get-url')) return { code: 0, out: 'git@github.com:acme/shop.git\n' };
      return { code: 1, out: '' };
    };
    const w2 = new PullRequests({ store, userDir, repoFolderOf: () => null, gh, git: baseBranchGit, now: () => T0 });
    await w2.runEnded({ id: 'w-2', baseBranch: 'main' }, 'shop', '/repos/shop/.claude/worktrees/w-2');

    expect(ghCalls).toBe(0);
    expect(readPrLinks(productDir)).toEqual([]);
  });

  it('ties nothing when the run folder is the main checkout or null (cloud run)', async () => {
    const store: PrStore = {
      listProducts: () => [{ slug: 'shop', repoPath: '/repos/shop' }],
      listItems: () => [],
      productDir: () => productDir,
    };

    let gitCalls = 0;
    let ghCalls = 0;
    const git: RunGit = async () => { gitCalls += 1; return { code: 0, out: 'feat/unrelated\n' }; };
    const gh: RunGh = async () => { ghCalls += 1; return { code: 0, out: '' }; };

    const watcher = new PullRequests({ store, userDir, repoFolderOf: () => null, gh, git, now: () => T0 });
    await watcher.runEnded({ id: 'w-chat', baseBranch: null }, 'shop', '/repos/shop');
    await watcher.runEnded({ id: 'w-chat', baseBranch: null }, 'shop', '/repos/shop/.claude/worktrees/w-other');
    await watcher.runEnded({ id: 'w-cloud', baseBranch: null }, 'shop', null);

    expect(gitCalls).toBe(0);
    expect(ghCalls).toBe(0);
    expect(readPrLinks(productDir)).toEqual([]);

    const supSrc = fs.readFileSync(new URL('../main/supervisor.mts', import.meta.url), 'utf8');
    expect(supSrc).toMatch(/pullRequests\?\.runEnded\(item,\s*product\.slug,\s*session\.cloud\s*\?\s*null\s*:/);
  });
});
