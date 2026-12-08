// MY OPEN PULL REQUESTS WITH NO THREAD ARE LISTED TOO.
//
// Even when a pull request was opened outside any thread, the PRs place still
// finds it via `searchMine`, sorts it into ready / blocked / draft (newest
// first within each group), retries once after 3 s when GitHub answers UNKNOWN
// for mergeability, and stops showing linked PRs once they merge or close.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PullRequests, type PrStore } from '../main/pull-requests.mts';
import { appendPrLink, readPrLinks } from '../main/pull-requests-disk.mts';
import type { RunGh, RunGit } from '../main/pull-requests-gh.mts';
import { foldLinks, prKey } from '../shared/pull-requests.mts';

const T0 = 1_795_000_000_000;

let tmp: string;
let productDir: string;
let userDir: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prs-mine-'));
  productDir = path.join(tmp, 'shop');
  userDir = path.join(tmp, 'user');
  fs.mkdirSync(productDir, { recursive: true });
  fs.mkdirSync(userDir, { recursive: true });
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function rawPr(overrides: Record<string, unknown>) {
  return {
    number: 1,
    url: 'https://github.com/acme/shop/pull/1',
    title: 'Add the cart',
    state: 'OPEN',
    isDraft: false,
    mergeable: 'MERGEABLE',
    mergeStateStatus: 'CLEAN',
    statusCheckRollup: [],
    reviewDecision: 'APPROVED',
    baseRefName: 'main',
    headRefName: 'feat/cart',
    headRefOid: 'aaa111',
    createdAt: '2026-12-01T10:00:00Z',
    updatedAt: '2026-12-01T10:00:00Z',
    ...overrides,
  };
}

describe('listing open pull requests authored by the user with no thread', () => {
  it('lists unlinked PRs sorted ready, blocked, draft and newest first inside each group', async () => {
    const store: PrStore = {
      listProducts: () => [{ slug: 'shop', repoPath: null }],
      listItems: () => [],
      productDir: () => productDir,
    };

    const prs: Record<string, Record<string, unknown>> = {
      '10': rawPr({ number: 10, url: 'https://github.com/acme/shop/pull/10', title: 'Draft work', isDraft: true, createdAt: '2026-12-04T10:00:00Z' }),
      '11': rawPr({ number: 11, url: 'https://github.com/acme/shop/pull/11', title: 'Blocked PR', mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY', createdAt: '2026-12-03T10:00:00Z' }),
      '12': rawPr({ number: 12, url: 'https://github.com/acme/shop/pull/12', title: 'Older ready', createdAt: '2026-12-01T10:00:00Z' }),
      '13': rawPr({ number: 13, url: 'https://github.com/acme/shop/pull/13', title: 'Newer ready', createdAt: '2026-12-02T10:00:00Z' }),
    };

    const gh: RunGh = async (args) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
      }
      if (args[0] === 'auth' && args[1] === 'token') return { code: 0, out: 'tok-octo\n' };
      if (args[0] === 'search') {
        return {
          code: 0,
          out: JSON.stringify(Object.values(prs).map((p) => ({
            number: p.number,
            url: p.url,
            repository: { nameWithOwner: 'acme/shop' },
          }))),
        };
      }
      if (args[0] === 'pr' && args[1] === 'view') {
        return { code: 0, out: JSON.stringify(prs[args[2]]) };
      }
      return { code: 1, out: '' };
    };
    const git: RunGit = async (args) => (
      args.includes('get-url') ? { code: 0, out: 'https://github.com/acme/shop.git\n' } : { code: 128, out: '' }
    );

    const watcher = new PullRequests({ store, userDir, repoFolderOf: () => '/repos/shop', gh, git, now: () => T0 });
    expect(watcher.view()).toEqual({ rows: [], at: 0, asking: false });

    const view = await watcher.refresh();
    expect(view.asking).toBe(false);
    expect(view.trouble).toBeUndefined();
    expect(view.rows.map((r) => [r.number, r.group, r.canMerge, r.canSendBack, r.thread])).toEqual([
      [13, 'ready', true, false, undefined],
      [12, 'ready', true, false, undefined],
      [11, 'blocked', false, false, undefined],
      [10, 'draft', false, false, undefined],
    ]);
  });

  it('waits 3 s and reads once more when mergeable is UNKNOWN, and records merged/closed links without listing them', async () => {
    appendPrLink(productDir, {
      repo: 'acme/shop', number: 20, url: 'https://github.com/acme/shop/pull/20',
      product: 'shop', thread: 'w-merged', source: 'agent', at: T0 - 10_000,
    });
    appendPrLink(productDir, {
      repo: 'acme/shop', number: 21, url: 'https://github.com/acme/shop/pull/21',
      product: 'shop', thread: 'w-closed', source: 'agent', at: T0 - 10_000,
    });

    const store: PrStore = {
      listProducts: () => [{ slug: 'shop', repoPath: null }],
      listItems: () => [],
      productDir: () => productDir,
    };

    const waited: number[] = [];
    let viewsOf22 = 0;
    const gh: RunGh = async (args) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
      }
      if (args[0] === 'auth' && args[1] === 'token') return { code: 0, out: 'tok-octo\n' };
      if (args[0] === 'search') {
        return {
          code: 0,
          out: JSON.stringify([{ number: 22, url: 'https://github.com/acme/shop/pull/22', repository: { nameWithOwner: 'acme/shop' } }]),
        };
      }
      if (args[0] === 'pr' && args[1] === 'view') {
        if (args[2] === '20') {
          return { code: 0, out: JSON.stringify(rawPr({ number: 20, url: 'https://github.com/acme/shop/pull/20', state: 'MERGED', mergedAt: '2026-12-01T12:00:00Z' })) };
        }
        if (args[2] === '21') {
          return { code: 0, out: JSON.stringify(rawPr({ number: 21, url: 'https://github.com/acme/shop/pull/21', state: 'CLOSED', closedAt: '2026-12-01T12:05:00Z' })) };
        }
        if (args[2] === '22') {
          viewsOf22 += 1;
          return {
            code: 0,
            out: JSON.stringify(rawPr({
              number: 22,
              url: 'https://github.com/acme/shop/pull/22',
              mergeable: viewsOf22 === 1 ? 'UNKNOWN' : 'MERGEABLE',
              mergeStateStatus: viewsOf22 === 1 ? 'UNKNOWN' : 'CLEAN',
            })),
          };
        }
      }
      return { code: 1, out: '' };
    };
    const git: RunGit = async (args) => (
      args.includes('get-url') ? { code: 0, out: 'https://github.com/acme/shop.git\n' } : { code: 128, out: '' }
    );

    const watcher = new PullRequests({
      store, userDir, repoFolderOf: () => '/repos/shop', gh, git, now: () => T0,
      wait: async (ms) => { waited.push(ms); },
    });

    const view = await watcher.refresh();
    expect(waited).toEqual([3000]);
    expect(viewsOf22).toBe(2);
    expect(view.rows).toHaveLength(1);
    expect(view.rows[0]).toMatchObject({ number: 22, group: 'ready', canMerge: true });

    const folded = foldLinks(readPrLinks(productDir));
    expect(folded.get(prKey('acme/shop', 20))?.mergedAt).toBe(Date.parse('2026-12-01T12:00:00Z'));
    expect(folded.get(prKey('acme/shop', 21))?.closedAt).toBe(Date.parse('2026-12-01T12:05:00Z'));
  });

  it('re-ties a closed-then-reopened pull request back to its thread on the next refresh', async () => {
    appendPrLink(productDir, {
      repo: 'acme/shop', number: 30, url: 'https://github.com/acme/shop/pull/30',
      product: 'shop', thread: 'w-reopen', source: 'agent', at: T0 - 10_000,
    });
    const store: PrStore = {
      listProducts: () => [{ slug: 'shop', repoPath: null }],
      listItems: () => [{ product: 'shop', id: 'w-reopen', title: 'Reopened feature', status: 'open', createdAt: T0 - 20_000 }],
      productDir: () => productDir,
    };

    let state: 'CLOSED' | 'OPEN' = 'CLOSED';
    let clock = T0;
    const gh: RunGh = async (args) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
      }
      if (args[0] === 'auth' && args[1] === 'token') return { code: 0, out: 'tok-octo\n' };
      if (args[0] === 'search') {
        return {
          code: 0,
          out: state === 'OPEN'
            ? JSON.stringify([{ number: 30, url: 'https://github.com/acme/shop/pull/30', repository: { nameWithOwner: 'acme/shop' } }])
            : '[]',
        };
      }
      if (args[0] === 'pr' && args[1] === 'view') {
        return {
          code: 0,
          out: JSON.stringify(rawPr({
            number: 30,
            url: 'https://github.com/acme/shop/pull/30',
            state,
            ...(state === 'CLOSED' ? { closedAt: '2026-12-01T12:05:00Z' } : { mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY' }),
          })),
        };
      }
      return { code: 1, out: '' };
    };
    const git: RunGit = async () => ({ code: 128, out: '' });

    const watcher = new PullRequests({ store, userDir, repoFolderOf: () => null, gh, git, now: () => clock });
    const v1 = await watcher.refresh();
    expect(v1.rows).toEqual([]);

    state = 'OPEN';
    clock += 60_000;
    const v2 = await watcher.refresh({ force: true });
    expect(v2.rows).toHaveLength(1);
    expect(v2.rows[0]).toMatchObject({
      number: 30,
      canSendBack: true,
      thread: { product: 'shop', id: 'w-reopen', source: 'agent' },
    });
  });
});
