// EACH REPOSITORY IS ASKED WITH THE ACCOUNT THAT REACHES IT.
//
// When a Mac is signed into more than one github.com account, PullRequests
// tries them in priority order (remembered -> search finder -> owner match ->
// active -> rest), persists only the winning login per owner to
// pull-requests.json, and never writes any token to disk.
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
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prs-accounts-'));
  productDir = path.join(tmp, 'shop');
  userDir = path.join(tmp, 'user');
  fs.mkdirSync(productDir, { recursive: true });
  fs.mkdirSync(userDir, { recursive: true });
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

function openPrJson(repo: string, number: number, title: string) {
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

describe('choosing and remembering the github.com account per owner', () => {
  it('tries owner match, active login and fallback in order, remembers winners, and writes no tokens to disk', async () => {
    // Link two PRs whose owners are not found by searchMine so we observe the full fallback chain.
    appendPrLink(productDir, {
      repo: 'octo-corp/api', number: 1, url: 'https://github.com/octo-corp/api/pull/1',
      product: 'shop', thread: 'w-1', source: 'agent', at: T0,
    });
    appendPrLink(productDir, {
      repo: 'partner-org/sdk', number: 2, url: 'https://github.com/partner-org/sdk/pull/2',
      product: 'shop', thread: 'w-2', source: 'agent', at: T0,
    });

    const store: PrStore = {
      listProducts: () => [{ slug: 'shop', repoPath: null }],
      listItems: () => [],
      productDir: () => productDir,
    };

    const TOKENS: Record<string, string> = {
      'personal': 'gho_SECRET_PERSONAL_TOKEN',
      'octo-corp': 'gho_SECRET_CORP_TOKEN',
      'partner-bot': 'gho_SECRET_PARTNER_TOKEN',
    };
    const loginOfToken = (tok?: string) => Object.entries(TOKENS).find(([, v]) => v === tok)?.[0];

    const attempts: Record<string, string[]> = {};
    const gh: RunGh = async (args, opts) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return {
          code: 0,
          out: JSON.stringify({
            hosts: {
              'github.com': [
                { state: 'success', active: true, login: 'personal' },
                { state: 'success', active: false, login: 'octo-corp' },
                { state: 'success', active: false, login: 'partner-bot' },
              ],
            },
          }),
        };
      }
      if (args[0] === 'auth' && args[1] === 'token') {
        const user = args[args.indexOf('--user') + 1];
        return { code: 0, out: `${TOKENS[user]}\n` };
      }
      if (args[0] === 'search') {
        if (loginOfToken(opts?.token) === 'partner-bot') {
          return {
            code: 0,
            out: JSON.stringify([{ number: 3, url: 'https://github.com/guild/web/pull/3', repository: { nameWithOwner: 'guild/web' } }]),
          };
        }
        return { code: 0, out: '[]' };
      }
      if (args[0] === 'pr' && args[1] === 'view') {
        const repo = args[4];
        const num = Number(args[2]);
        const login = loginOfToken(opts?.token) ?? 'unknown';
        (attempts[repo] ??= []).push(login);
        if (repo === 'octo-corp/api' && login === 'octo-corp') {
          return { code: 0, out: openPrJson(repo, num, 'Corp API') };
        }
        if (repo === 'partner-org/sdk' && login === 'partner-bot') {
          return { code: 0, out: openPrJson(repo, num, 'Partner SDK') };
        }
        if (repo === 'guild/web' && login === 'partner-bot') {
          return { code: 0, out: openPrJson(repo, num, 'Guild Web') };
        }
        return { code: 1, out: 'HTTP 404: Not Found' };
      }
      return { code: 1, out: '' };
    };
    const git: RunGit = async (args) => (
      args.includes('get-url') ? { code: 0, out: 'https://github.com/guild/web.git\n' } : { code: 128, out: '' }
    );

    const first = new PullRequests({ store, userDir, repoFolderOf: () => '/repos/web', gh, git, now: () => T0 });
    const view1 = await first.refresh();
    expect(view1.rows).toHaveLength(3);

    // Owner match tried first for octo-corp; search finder tried first for guild; active -> rest for partner-org.
    expect(attempts['octo-corp/api']).toEqual(['octo-corp']);
    expect(attempts['guild/web']).toEqual(['partner-bot']);
    expect(attempts['partner-org/sdk']).toEqual(['personal', 'octo-corp', 'partner-bot']);

    const savedPath = path.join(userDir, 'pull-requests.json');
    const savedRaw = fs.readFileSync(savedPath, 'utf8');
    for (const secret of Object.values(TOKENS)) {
      expect(savedRaw).not.toContain(secret);
    }
    expect(JSON.parse(savedRaw)).toEqual({
      accounts: {
        'octo-corp': 'octo-corp',
        'partner-org': 'partner-bot',
        'guild': 'partner-bot',
      },
    });

    // A fresh instance reads pull-requests.json and goes straight to partner-bot on the first try.
    attempts['partner-org/sdk'] = [];
    const second = new PullRequests({ store, userDir, repoFolderOf: () => '/repos/web', gh, git, now: () => T0 + 60_000 });
    await second.refresh();
    expect(attempts['partner-org/sdk']).toEqual(['partner-bot']);
  });

  it('merges using an account with push permission without overwriting the persisted read account', async () => {
    appendPrLink(productDir, {
      repo: 'acme/shop', number: 7, url: 'https://github.com/acme/shop/pull/7',
      product: 'shop', thread: 'w-7', source: 'agent', at: T0,
    });
    const store: PrStore = {
      listProducts: () => [{ slug: 'shop', repoPath: null }],
      listItems: () => [],
      productDir: () => productDir,
    };

    const TOKENS: Record<string, string> = { personal: 'tok-personal', 'acme-bot': 'tok-bot' };
    const mergedWith: Array<string | undefined> = [];
    let merged = false;
    const gh: RunGh = async (args, opts) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return {
          code: 0,
          out: JSON.stringify({
            hosts: {
              'github.com': [
                { state: 'success', active: true, login: 'personal' },
                { state: 'success', active: false, login: 'acme-bot' },
              ],
            },
          }),
        };
      }
      if (args[0] === 'auth' && args[1] === 'token') {
        const user = args[args.indexOf('--user') + 1];
        return { code: 0, out: `${TOKENS[user]}\n` };
      }
      if (args[0] === 'search') return { code: 0, out: '[]' };
      if (args[0] === 'pr' && args[1] === 'view') {
        // Both accounts can view this public repo; personal is tried first and remembered for reading.
        return {
          code: 0,
          out: merged
            ? JSON.stringify({ ...JSON.parse(openPrJson('acme/shop', 7, 'Public PR')), state: 'MERGED' })
            : openPrJson('acme/shop', 7, 'Public PR'),
        };
      }
      if (args[0] === 'repo' && args[1] === 'view') {
        const perm = opts?.token === 'tok-bot' ? 'WRITE' : 'READ';
        return {
          code: 0,
          out: JSON.stringify({
            squashMergeAllowed: true, mergeCommitAllowed: false, rebaseMergeAllowed: false,
            viewerPermission: perm,
          }),
        };
      }
      if (args[0] === 'pr' && args[1] === 'merge') {
        mergedWith.push(opts?.token);
        merged = true;
        return { code: 0, out: '' };
      }
      return { code: 1, out: '' };
    };
    const git: RunGit = async () => ({ code: 128, out: '' });

    const watcher = new PullRequests({ store, userDir, repoFolderOf: () => null, gh, git, now: () => T0 });
    await watcher.refresh();
    expect(JSON.parse(fs.readFileSync(path.join(userDir, 'pull-requests.json'), 'utf8'))).toEqual({
      accounts: { acme: 'personal' },
    });

    const res = await watcher.merge({ repo: 'acme/shop', number: 7, headOid: 'oid-7' });
    expect(res).toEqual({ ok: true });
    expect(mergedWith).toEqual(['tok-bot']);
    // Reading account on disk stays personal; merge account is kept separate in memory.
    expect(JSON.parse(fs.readFileSync(path.join(userDir, 'pull-requests.json'), 'utf8'))).toEqual({
      accounts: { acme: 'personal' },
    });
  });

  it('clears cached tokens on every refresh and falls back to tokenless gh when auth token --user is unavailable', async () => {
    const store: PrStore = {
      listProducts: () => [{ slug: 'shop', repoPath: null }],
      listItems: () => [],
      productDir: () => productDir,
    };

    let currentToken = 'tok-v1';
    const seenTokens: Array<string | undefined> = [];
    const ghFresh: RunGh = async (args, opts) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
      }
      if (args[0] === 'auth' && args[1] === 'token') return { code: 0, out: `${currentToken}\n` };
      if (args[0] === 'search') {
        seenTokens.push(opts?.token);
        return { code: 0, out: '[]' };
      }
      return { code: 1, out: '' };
    };
    const git: RunGit = async () => ({ code: 128, out: '' });

    const wFresh = new PullRequests({ store, userDir, repoFolderOf: () => null, gh: ghFresh, git, now: () => T0 });
    await wFresh.refresh({ force: true });
    currentToken = 'tok-v2';
    await wFresh.refresh({ force: true });
    expect(seenTokens).toEqual(['tok-v1', 'tok-v2']);

    // Older gh where `auth token --user` fails: falls back to running search/view without a token.
    const oldTokens: Array<string | undefined> = [];
    const ghOld: RunGh = async (args, opts) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
      }
      if (args[0] === 'auth' && args[1] === 'token') return { code: 1, out: 'unknown flag: --user' };
      if (args[0] === 'search') {
        oldTokens.push(opts?.token);
        return { code: 0, out: JSON.stringify([{ number: 8, url: 'https://github.com/acme/shop/pull/8', repository: { nameWithOwner: 'acme/shop' } }]) };
      }
      if (args[0] === 'pr' && args[1] === 'view') {
        oldTokens.push(opts?.token);
        return { code: 0, out: openPrJson('acme/shop', 8, 'Old gh PR') };
      }
      return { code: 1, out: '' };
    };

    const acmeGit: RunGit = async (args) => (
      args.includes('get-url') ? { code: 0, out: 'https://github.com/acme/shop.git\n' } : { code: 128, out: '' }
    );
    const wOld = new PullRequests({ store, userDir, repoFolderOf: () => '/repos/shop', gh: ghOld, git: acmeGit, now: () => T0 });
    const oldView = await wOld.refresh({ force: true });
    expect(oldView.rows).toHaveLength(1);
    expect(oldView.rows[0].number).toBe(8);
    expect(oldTokens).toEqual([undefined, undefined]);
  });
});
