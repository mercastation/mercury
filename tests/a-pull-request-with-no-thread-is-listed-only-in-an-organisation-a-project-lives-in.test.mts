// A PULL REQUEST WITH NO THREAD IS LISTED ONLY IN AN ORGANISATION A PROJECT LIVES IN.
//
// Open pull requests discovered only through `searchMine` are kept only when
// their repository's owner matches one of the configured projects (or an
// immediate git sub-folder of a workspace project). Foreign unlinked PRs are
// dropped before `gh pr view`; tied and thread-mentioned PRs are always read.
// Project owners are remembered for 15 minutes and re-read on a forced refresh.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PullRequests, type PrStore } from '../main/pull-requests.mts';
import { appendPrLink } from '../main/pull-requests-disk.mts';
import type { RunGh, RunGit } from '../main/pull-requests-gh.mts';

const T0 = 1_795_000_000_000;

let tmp: string;
let productDir: string;
let userDir: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prs-owners-'));
  productDir = path.join(tmp, 'shop');
  userDir = path.join(tmp, 'user');
  fs.mkdirSync(productDir, { recursive: true });
  fs.mkdirSync(userDir, { recursive: true });
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function openPrJson(repo: string, number: number, title: string): string {
  return JSON.stringify({
    number,
    url: `https://github.com/${repo}/pull/${number}`,
    title,
    state: 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    statusCheckRollup: [],
    reviewDecision: 'APPROVED',
    baseRefName: 'main',
    headRefName: `feat/${number}`,
    headRefOid: `oid-${number}`,
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-01T10:00:00Z',
  });
}

describe('filtering unlinked searchMine pull requests by project owners', () => {
  it('reads and lists only PRs in a project owner, spending no pr view on foreign owners', async () => {
    const store: PrStore = {
      listProducts: () => [{ slug: 'shop', repoPath: '/repos/shop' }],
      listItems: () => [],
      productDir: () => productDir,
    };

    const viewed: string[] = [];
    const gh: RunGh = async (args) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
      }
      if (args[0] === 'auth' && args[1] === 'token') return { code: 0, out: 'tok-octo\n' };
      if (args[0] === 'search') {
        return {
          code: 0,
          out: JSON.stringify([
            { number: 10, url: 'https://github.com/Acme/shop/pull/10', repository: { nameWithOwner: 'Acme/shop' } },
            { number: 20, url: 'https://github.com/foreign-co/noise/pull/20', repository: { nameWithOwner: 'foreign-co/noise' } },
          ]),
        };
      }
      if (args[0] === 'pr' && args[1] === 'view') {
        const repo = args[4];
        const num = Number(args[2]);
        viewed.push(`${repo}#${num}`);
        return { code: 0, out: openPrJson(repo, num, `PR ${num}`) };
      }
      return { code: 1, out: '' };
    };
    const git: RunGit = async (args) => (
      args.includes('get-url') && args[1] === '/repos/shop'
        ? { code: 0, out: 'git@github.com:acme/shop.git\n' }
        : { code: 128, out: '' }
    );

    const watcher = new PullRequests({
      store,
      userDir,
      repoFolderOf: (slug) => (slug === 'shop' ? '/repos/shop' : null),
      gh,
      git,
      now: () => T0,
    });

    const view = await watcher.refresh();
    expect(view.rows.map((r) => `${r.repo}#${r.number}`)).toEqual(['Acme/shop#10']);
    expect(viewed).toEqual(['Acme/shop#10']);
  });

  it('drops all searchMine-only PRs when no project has a repository', async () => {
    const store: PrStore = {
      listProducts: () => [{ slug: 'shop', repoPath: null }],
      listItems: () => [],
      productDir: () => productDir,
    };

    const viewed: string[] = [];
    const gh: RunGh = async (args) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
      }
      if (args[0] === 'auth' && args[1] === 'token') return { code: 0, out: 'tok-octo\n' };
      if (args[0] === 'search') {
        return {
          code: 0,
          out: JSON.stringify([
            { number: 10, url: 'https://github.com/acme/shop/pull/10', repository: { nameWithOwner: 'acme/shop' } },
          ]),
        };
      }
      if (args[0] === 'pr' && args[1] === 'view') {
        viewed.push(`${args[4]}#${args[2]}`);
        return { code: 0, out: openPrJson(args[4], Number(args[2]), 'Should not be read') };
      }
      return { code: 1, out: '' };
    };
    const git: RunGit = async () => ({ code: 128, out: '' });

    const watcher = new PullRequests({ store, userDir, repoFolderOf: () => null, gh, git, now: () => T0 });
    const view = await watcher.refresh();
    expect(view.rows).toEqual([]);
    expect(viewed).toEqual([]);
  });

  it('reads owners from immediate git sub-folders when a project folder holds multiple repositories', async () => {
    const workspace = path.join(tmp, 'workspace');
    const subNorth = path.join(workspace, 'service-a');
    const subSouth = path.join(workspace, 'service-b');
    const subDot = path.join(workspace, '.hidden-repo');
    const subPlain = path.join(workspace, 'notes');
    fs.mkdirSync(path.join(subNorth, '.git'), { recursive: true });
    fs.mkdirSync(path.join(subSouth, '.git'), { recursive: true });
    fs.mkdirSync(path.join(subDot, '.git'), { recursive: true });
    fs.mkdirSync(subPlain, { recursive: true });

    const store: PrStore = {
      listProducts: () => [{ slug: 'workspace', repoPath: workspace }],
      listItems: () => [],
      productDir: () => productDir,
    };

    const viewed: string[] = [];
    const gh: RunGh = async (args) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
      }
      if (args[0] === 'auth' && args[1] === 'token') return { code: 0, out: 'tok-octo\n' };
      if (args[0] === 'search') {
        return {
          code: 0,
          out: JSON.stringify([
            { number: 1, url: 'https://github.com/north-lab/api/pull/1', repository: { nameWithOwner: 'north-lab/api' } },
            { number: 2, url: 'https://github.com/south-guild/web/pull/2', repository: { nameWithOwner: 'south-guild/web' } },
            { number: 3, url: 'https://github.com/dot-org/hidden/pull/3', repository: { nameWithOwner: 'dot-org/hidden' } },
            { number: 4, url: 'https://github.com/foreign-co/noise/pull/4', repository: { nameWithOwner: 'foreign-co/noise' } },
          ]),
        };
      }
      if (args[0] === 'pr' && args[1] === 'view') {
        const repo = args[4];
        const num = Number(args[2]);
        viewed.push(`${repo}#${num}`);
        return { code: 0, out: openPrJson(repo, num, `PR ${num}`) };
      }
      return { code: 1, out: '' };
    };

    const gitOrigins: Record<string, string> = {
      [subNorth]: 'https://github.com/North-Lab/service-a.git',
      [subSouth]: 'git@github.com:south-guild/service-b.git',
      [subDot]: 'https://github.com/dot-org/hidden.git',
    };
    const gitAsked: string[] = [];
    const git: RunGit = async (args) => {
      if (args.includes('get-url')) {
        const folder = args[1];
        gitAsked.push(folder);
        const url = gitOrigins[folder];
        return url ? { code: 0, out: `${url}\n` } : { code: 128, out: 'fatal: not a git repository' };
      }
      return { code: 128, out: '' };
    };

    const watcher = new PullRequests({
      store,
      userDir,
      repoFolderOf: (slug) => (slug === 'workspace' ? workspace : null),
      gh,
      git,
      now: () => T0,
    });

    const view = await watcher.refresh();
    expect(view.rows.map((r) => r.repo).sort()).toEqual(['north-lab/api', 'south-guild/web']);
    expect(viewed.sort()).toEqual(['north-lab/api#1', 'south-guild/web#2']);
    expect(gitAsked).not.toContain(subDot);
    expect(gitAsked).not.toContain(subPlain);
  });

  it('always lists a tied or mentioned PR in a foreign owner', async () => {
    appendPrLink(productDir, {
      repo: 'foreign-co/sdk',
      number: 41,
      url: 'https://github.com/foreign-co/sdk/pull/41',
      product: 'shop',
      thread: 'w-tied',
      source: 'agent',
      at: T0 - 5_000,
    });

    const store: PrStore = {
      listProducts: () => [{ slug: 'shop', repoPath: '/repos/shop' }],
      listItems: () => [
        { product: 'shop', id: 'w-tied', title: 'Tied thread', status: 'open', createdAt: T0 - 10_000 },
        {
          product: 'shop',
          id: 'w-mentioned',
          title: 'Check https://github.com/other-org/docs/pull/42',
          status: 'open',
          createdAt: T0 - 9_000,
        },
      ],
      productDir: () => productDir,
    };

    const viewed: string[] = [];
    const gh: RunGh = async (args) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
      }
      if (args[0] === 'auth' && args[1] === 'token') return { code: 0, out: 'tok-octo\n' };
      if (args[0] === 'search') {
        return {
          code: 0,
          out: JSON.stringify([
            { number: 43, url: 'https://github.com/foreign-co/unrelated/pull/43', repository: { nameWithOwner: 'foreign-co/unrelated' } },
          ]),
        };
      }
      if (args[0] === 'pr' && args[1] === 'view') {
        const repo = args[4];
        const num = Number(args[2]);
        viewed.push(`${repo}#${num}`);
        return { code: 0, out: openPrJson(repo, num, `PR ${num}`) };
      }
      return { code: 1, out: '' };
    };
    const git: RunGit = async (args) => (
      args.includes('get-url') ? { code: 0, out: 'https://github.com/acme/shop.git\n' } : { code: 128, out: '' }
    );

    const watcher = new PullRequests({
      store,
      userDir,
      repoFolderOf: () => '/repos/shop',
      gh,
      git,
      now: () => T0,
    });

    const view = await watcher.refresh();
    expect(view.rows.map((r) => `${r.repo}#${r.number}`).sort()).toEqual([
      'foreign-co/sdk#41',
      'other-org/docs#42',
    ]);
    expect(viewed.sort()).toEqual(['foreign-co/sdk#41', 'other-org/docs#42']);
  });

  it('caches project owners for 15 minutes across normal refreshes and re-reads on a forced refresh', async () => {
    let clock = T0;
    let originCalls = 0;

    const store: PrStore = {
      listProducts: () => [{ slug: 'shop', repoPath: '/repos/shop' }],
      listItems: () => [],
      productDir: () => productDir,
    };

    const gh: RunGh = async (args) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
      }
      if (args[0] === 'auth' && args[1] === 'token') return { code: 0, out: 'tok-octo\n' };
      if (args[0] === 'search') return { code: 0, out: '[]' };
      return { code: 1, out: '' };
    };
    const git: RunGit = async (args) => {
      if (args.includes('get-url')) {
        originCalls += 1;
        return { code: 0, out: 'https://github.com/acme/shop.git\n' };
      }
      return { code: 128, out: '' };
    };

    const watcher = new PullRequests({
      store,
      userDir,
      repoFolderOf: () => '/repos/shop',
      gh,
      git,
      now: () => clock,
    });

    await watcher.refresh();
    expect(originCalls).toBe(1);

    // Second normal refresh past 30 s freshness, still inside 15 min: owners are reused.
    clock += 5 * 60_000;
    await watcher.refresh();
    expect(originCalls).toBe(1);

    // Forced refresh from the window reads project owners again immediately.
    clock += 60_000;
    await watcher.refresh({ force: true });
    expect(originCalls).toBe(2);

    // After 15 minutes from the last read, a normal refresh reads project owners again.
    clock += 15 * 60_000;
    await watcher.refresh();
    expect(originCalls).toBe(3);
  });
});
