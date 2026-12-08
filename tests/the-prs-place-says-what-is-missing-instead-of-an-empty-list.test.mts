// THE PRS PLACE SAYS WHAT IS MISSING INSTEAD OF AN EMPTY LIST.
//
// When `gh` is missing, signed out, or offline, the view reports the exact
// trouble (and offline preserves the previously fetched rows). Within 30 s a
// second unforced refresh reuses the cached view without calling `gh`, and two
// overlapping refreshes share one in-flight read.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PullRequests, type PrStore } from '../main/pull-requests.mts';
import type { RunGh, RunGit } from '../main/pull-requests-gh.mts';
import type { PullRequestsView } from '../shared/pull-requests.mts';

const T0 = 1_795_000_000_000;

let tmp: string;
let productDir: string;
let userDir: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prs-trouble-'));
  productDir = path.join(tmp, 'shop');
  userDir = path.join(tmp, 'user');
  fs.mkdirSync(productDir, { recursive: true });
  fs.mkdirSync(userDir, { recursive: true });
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const emptyStore = (): PrStore => ({
  listProducts: () => [{ slug: 'shop', repoPath: null }],
  listItems: () => [],
  productDir: () => productDir,
});
const noGit: RunGit = async () => ({ code: 128, out: '' });

describe('trouble states, 30 s freshness and single-flight refresh', () => {
  it('reports no-gh when gh is missing and signed-out when no account is logged in', async () => {
    const noGh: RunGh = async () => ({ code: 127, out: '' });
    const w1 = new PullRequests({ store: emptyStore(), userDir, repoFolderOf: () => null, gh: noGh, git: noGit, now: () => T0 });
    expect(await w1.refresh()).toMatchObject({ rows: [], asking: false, trouble: 'no-gh' });

    const signedOut: RunGh = async () => ({ code: 0, out: JSON.stringify({ hosts: {} }) });
    const w2 = new PullRequests({ store: emptyStore(), userDir, repoFolderOf: () => null, gh: signedOut, git: noGit, now: () => T0 });
    expect(await w2.refresh()).toMatchObject({ rows: [], asking: false, trouble: 'signed-out' });
  });

  it('keeps the previous rows and reports offline when GitHub becomes unreachable', async () => {
    let clock = T0;
    let offline = false;
    const gh: RunGh = async (args) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
      }
      if (args[0] === 'auth' && args[1] === 'token') return { code: 0, out: 'tok-octo\n' };
      if (offline) return { code: 1, out: 'Post "https://api.github.com/graphql": dial tcp: lookup api.github.com: no such host' };
      if (args[0] === 'search') {
        return {
          code: 0,
          out: JSON.stringify([{ number: 9, url: 'https://github.com/acme/shop/pull/9', repository: { nameWithOwner: 'acme/shop' } }]),
        };
      }
      if (args[0] === 'pr' && args[1] === 'view') {
        return {
          code: 0,
          out: JSON.stringify({
            number: 9, url: 'https://github.com/acme/shop/pull/9', title: 'Add the cart',
            state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
            statusCheckRollup: [], reviewDecision: 'APPROVED',
            baseRefName: 'main', headRefName: 'feat/cart', headRefOid: 'aaa9',
            createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z',
          }),
        };
      }
      return { code: 1, out: '' };
    };

    const watcher = new PullRequests({ store: emptyStore(), userDir, repoFolderOf: () => null, gh, git: noGit, now: () => clock });
    const online = await watcher.refresh();
    expect(online.rows).toHaveLength(1);
    expect(online.trouble).toBeUndefined();

    offline = true;
    clock += 60_000;
    const afterOffline = await watcher.refresh();
    expect(afterOffline.trouble).toBe('offline');
    expect(afterOffline.rows).toHaveLength(1);
    expect(afterOffline.rows[0].number).toBe(9);
  });

  it('skips asking inside 30 s and shares one in-flight refresh between overlapping callers', async () => {
    let clock = T0;
    let statusCalls = 0;
    let releaseSearch!: () => void;
    const searchGate = new Promise<void>((resolve) => { releaseSearch = resolve; });

    const emitted: PullRequestsView[] = [];
    const gh: RunGh = async (args) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        statusCalls += 1;
        return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
      }
      if (args[0] === 'auth' && args[1] === 'token') return { code: 0, out: 'tok-octo\n' };
      if (args[0] === 'search') {
        await searchGate;
        return { code: 0, out: '[]' };
      }
      return { code: 1, out: '' };
    };

    const watcher = new PullRequests({
      store: emptyStore(), userDir, repoFolderOf: () => null, gh, git: noGit, now: () => clock,
      changed: (v) => emitted.push(v),
    });

    const p1 = watcher.refresh();
    const p2 = watcher.refresh();
    expect(p1).toBe(p2);
    expect(emitted[0]?.asking).toBe(true);

    releaseSearch();
    const [v1, v2] = await Promise.all([p1, p2]);
    expect(v1).toEqual(v2);
    expect(statusCalls).toBe(1);
    expect(emitted[emitted.length - 1]?.asking).toBe(false);

    // Inside 30 s, opened() and refresh() do not ask gh again.
    clock += 10_000;
    await watcher.opened();
    await watcher.refresh();
    expect(statusCalls).toBe(1);

    // Past 30 s, opened() asks again.
    clock += 25_000;
    await watcher.opened();
    expect(statusCalls).toBe(2);
  });
});
