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
const acmeGit: RunGit = async (args) => (
  args.includes('get-url') ? { code: 0, out: 'https://github.com/acme/shop.git\n' } : { code: 128, out: '' }
);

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

    const watcher = new PullRequests({ store: emptyStore(), userDir, repoFolderOf: () => '/repos/shop', gh, git: acmeGit, now: () => clock });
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

  it('ends cleanly with previous rows when refresh or changed throws, and backs off unreadable PRs with one warning', async () => {
    let clock = T0;
    let shouldThrow = false;
    let readable = false;
    const warnings: string[] = [];
    let viewCalls = 0;

    const store: PrStore = {
      listProducts: () => [{ slug: 'shop', repoPath: null }],
      listItems: () => {
        if (shouldThrow) throw new Error('disk exploded');
        return [
          { product: 'shop', id: 'w-unreadable', title: 'See https://github.com/acme/secret/pull/99', status: 'open', createdAt: T0 },
        ];
      },
      productDir: () => productDir,
    };

    const gh: RunGh = async (args) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
      }
      if (args[0] === 'auth' && args[1] === 'token') return { code: 0, out: 'tok-octo\n' };
      if (args[0] === 'search') {
        return { code: 0, out: JSON.stringify([{ number: 5, url: 'https://github.com/acme/shop/pull/5', repository: { nameWithOwner: 'acme/shop' } }]) };
      }
      if (args[0] === 'pr' && args[1] === 'view') {
        if (args[2] === '99') {
          viewCalls += 1;
          if (!readable) return { code: 1, out: 'HTTP 404: Not Found' };
          return {
            code: 0,
            out: JSON.stringify({
              number: 99, url: 'https://github.com/acme/secret/pull/99', title: 'Now readable',
              state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
              statusCheckRollup: [], reviewDecision: 'APPROVED',
              baseRefName: 'main', headRefName: 'feat/99', headRefOid: 'oid-99',
              createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z',
            }),
          };
        }
        return {
          code: 0,
          out: JSON.stringify({
            number: 5, url: 'https://github.com/acme/shop/pull/5', title: 'Good PR',
            state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
            statusCheckRollup: [], reviewDecision: 'APPROVED',
            baseRefName: 'main', headRefName: 'feat/5', headRefOid: 'oid-5',
            createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z',
          }),
        };
      }
      return { code: 1, out: '' };
    };

    const watcher = new PullRequests({
      store,
      userDir,
      repoFolderOf: () => '/repos/shop',
      gh,
      git: acmeGit,
      now: () => clock,
      log: { warn: (msg: string) => warnings.push(msg) },
      changed: () => { throw new Error('window closed'); },
    });

    // First refresh succeeds despite throwing changed(), and warns once for unreadable #99.
    const v1 = await watcher.refresh();
    expect(v1.asking).toBe(false);
    expect(v1.rows.map((r) => r.number)).toEqual([5]);
    expect(viewCalls).toBe(1);
    expect(warnings.filter((w) => w.includes('acme/secret#99'))).toHaveLength(1);

    // 5 minutes later (within 10 min backoff): #99 is not asked again by a normal refresh.
    clock += 5 * 60_000;
    await watcher.refresh();
    expect(viewCalls).toBe(1);

    // At 10 minutes: retried once, still fails -> backs off to 20 min, still only 1 warning.
    clock += 5 * 60_000;
    await watcher.refresh();
    expect(viewCalls).toBe(2);
    expect(warnings.filter((w) => w.includes('acme/secret#99'))).toHaveLength(1);

    // 5 minutes later (inside 20 min backoff): normal refresh skips #99,
    // but a forced refresh from the window clears the back-off and retries immediately.
    clock += 5 * 60_000;
    await watcher.refresh();
    expect(viewCalls).toBe(2);

    readable = true;
    const vForced = await watcher.refresh({ force: true });
    expect(viewCalls).toBe(3);
    expect(vForced.rows.map((r) => r.number).sort((a, b) => a - b)).toEqual([5, 99]);

    // A throw inside runRefresh still ends with asking: false and keeps previous rows.
    shouldThrow = true;
    clock += 60_000;
    const vThrown = await watcher.refresh();
    expect(vThrown.asking).toBe(false);
    expect(vThrown.rows.map((r) => r.number).sort((a, b) => a - b)).toEqual([5, 99]);
  });

  it('keeps rows without backing off when a network blip hits TLS/i/o timeout or gh timed out', async () => {
    let clock = T0;
    let blip: string | null = null;
    const gh: RunGh = async (args) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
      }
      if (args[0] === 'auth' && args[1] === 'token') return { code: 0, out: 'tok-octo\n' };
      if (blip) return { code: 1, out: blip };
      if (args[0] === 'search') {
        return {
          code: 0,
          out: JSON.stringify([{ number: 12, url: 'https://github.com/acme/shop/pull/12', repository: { nameWithOwner: 'acme/shop' } }]),
        };
      }
      if (args[0] === 'pr' && args[1] === 'view') {
        return {
          code: 0,
          out: JSON.stringify({
            number: 12, url: 'https://github.com/acme/shop/pull/12', title: 'Keep me',
            state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
            statusCheckRollup: [], reviewDecision: 'APPROVED',
            baseRefName: 'main', headRefName: 'feat/keep', headRefOid: 'oid-12',
            createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:00:00Z',
          }),
        };
      }
      return { code: 1, out: '' };
    };

    const watcher = new PullRequests({ store: emptyStore(), userDir, repoFolderOf: () => '/repos/shop', gh, git: acmeGit, now: () => clock });
    expect((await watcher.refresh()).rows.map((r) => r.number)).toEqual([12]);

    for (const msg of ['net/http: TLS handshake timeout', 'read tcp: i/o timeout', 'gh timed out']) {
      blip = msg;
      clock += 60_000;
      const v = await watcher.refresh();
      expect(v.trouble).toBe('offline');
      expect(v.rows.map((r) => r.number)).toEqual([12]);
    }

    // Immediate next normal refresh after the blip clears reads the PR right away (no 10 min backoff).
    blip = null;
    clock += 60_000;
    const recovered = await watcher.refresh();
    expect(recovered.trouble).toBeUndefined();
    expect(recovered.rows.map((r) => r.number)).toEqual([12]);
  });
});
