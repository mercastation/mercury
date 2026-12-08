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
    const git: RunGit = async () => ({ code: 128, out: '' });

    const first = new PullRequests({ store, userDir, repoFolderOf: () => null, gh, git, now: () => T0 });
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
    const second = new PullRequests({ store, userDir, repoFolderOf: () => null, gh, git, now: () => T0 + 60_000 });
    await second.refresh();
    expect(attempts['partner-org/sdk']).toEqual(['partner-bot']);
  });
});
