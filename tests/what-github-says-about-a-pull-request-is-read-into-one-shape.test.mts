// WHAT GITHUB SAYS ABOUT A PULL REQUEST IS READ INTO ONE SHAPE.
//
// Everything that talks to `gh` or `git` lives in main/pull-requests-gh.mts
// behind injectable runners, so every command shape, JSON parser, remote-URL
// parser and safety rule (no --admin, tokens only in opts/env) is checked here
// without ever spawning a real process.
import { describe, it, expect } from 'vitest';
import {
  branchOf,
  foldersOf,
  ghLogins,
  ghToken,
  liveFrom,
  looksOffline,
  mergeFacts,
  mergePr,
  prOfBranch,
  repoOfRemote,
  searchMine,
  viewPr,
  type RunGh,
  type RunGit,
} from '../main/pull-requests-gh.mts';

describe('normalizing raw gh pr view JSON with liveFrom', () => {
  it('combines check runs and status contexts, extracts mergeCommit oid and keeps core fields', () => {
    const raw = {
      number: 17,
      url: 'https://github.com/acme/shop/pull/17',
      title: 'Add the cart',
      state: 'OPEN',
      isDraft: false,
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'UNSTABLE',
      reviewDecision: '',
      baseRefName: 'main',
      headRefName: 'feat/cart',
      headRefOid: 'deadbeef1234',
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T10:30:00Z',
      mergedAt: null,
      closedAt: null,
      mergeCommit: { oid: 'cafe9999' },
      statusCheckRollup: [
        { name: 'unit-tests', status: 'COMPLETED', conclusion: 'FAILURE' },
        { name: 'build', status: 'COMPLETED', conclusion: 'TIMED_OUT' },
        { name: 'deploy-preview', status: 'IN_PROGRESS', conclusion: null },
        { name: 'lint', status: 'COMPLETED', conclusion: 'SUCCESS' },
        { name: 'skipped-job', status: 'COMPLETED', conclusion: 'SKIPPED' },
        { context: 'ci/coverage', state: 'ERROR' },
        { context: 'ci/security', state: 'PENDING' },
        { context: 'ci/expected', state: 'EXPECTED' },
        { context: 'ci/license', state: 'SUCCESS' },
      ],
    };

    expect(liveFrom(raw, 'acme/shop')).toEqual({
      repo: 'acme/shop',
      number: 17,
      url: 'https://github.com/acme/shop/pull/17',
      title: 'Add the cart',
      state: 'OPEN',
      isDraft: false,
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'UNSTABLE',
      checks: {
        failed: ['unit-tests', 'build', 'ci/coverage'],
        pending: 3,
        passed: 3,
      },
      reviewDecision: '',
      base: 'main',
      head: 'feat/cart',
      headOid: 'deadbeef1234',
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T10:30:00Z',
      mergeCommit: 'cafe9999',
    });
  });

  it('recognizes every failing check conclusion and omits empty optional timestamps', () => {
    const raw = {
      number: 18,
      url: 'https://github.com/acme/shop/pull/18',
      title: 'Tighten checks',
      state: 'MERGED',
      isDraft: false,
      mergeable: 'MERGEABLE',
      mergeStateStatus: 'CLEAN',
      reviewDecision: 'APPROVED',
      baseRefName: 'main',
      headRefName: 'fix/checks',
      headRefOid: '1111aaaa',
      createdAt: '2026-12-01T10:00:00Z',
      updatedAt: '2026-12-01T10:10:00Z',
      mergedAt: '2026-12-01T10:10:00Z',
      statusCheckRollup: [
        { name: 'c1', status: 'COMPLETED', conclusion: 'CANCELLED' },
        { name: 'c2', status: 'COMPLETED', conclusion: 'ACTION_REQUIRED' },
        { name: 'c3', status: 'COMPLETED', conclusion: 'STARTUP_FAILURE' },
        { context: 'legacy/fail', state: 'FAILURE' },
      ],
    };
    const live = liveFrom(raw, 'acme/shop');
    expect(live?.checks).toEqual({ failed: ['c1', 'c2', 'c3', 'legacy/fail'], pending: 0, passed: 0 });
    expect(live?.mergedAt).toBe('2026-12-01T10:10:00Z');
    expect(live?.closedAt).toBeUndefined();
    expect(live?.mergeCommit).toBeUndefined();
  });

  it('returns null when required fields are missing or malformed', () => {
    expect(liveFrom(null, 'acme/shop')).toBeNull();
    expect(liveFrom('not-an-object', 'acme/shop')).toBeNull();
    expect(liveFrom({ number: 1, title: 'No url', state: 'OPEN' }, 'acme/shop')).toBeNull();
    expect(liveFrom({ number: 0, url: 'https://github.com/acme/shop/pull/0', title: 'Bad num', state: 'OPEN' }, 'acme/shop')).toBeNull();
    expect(liveFrom({ number: 1, url: 'https://github.com/acme/shop/pull/1', title: 'Bad state', state: 'DRAFT' }, 'acme/shop')).toBeNull();
    expect(liveFrom({ number: 1, url: 'https://github.com/acme/shop/pull/1', title: 'No repo', state: 'OPEN' }, '')).toBeNull();
  });
});

describe('extracting owner/name from git remote URLs', () => {
  it('handles GitHub SSH, HTTPS, ssh:// and SSH host aliases', () => {
    expect(repoOfRemote('git@github.com:acme/shop.git')).toBe('acme/shop');
    expect(repoOfRemote('https://github.com/acme/shop.git')).toBe('acme/shop');
    expect(repoOfRemote('https://github.com/acme/shop')).toBe('acme/shop');
    expect(repoOfRemote('https://github.com/acme/shop/')).toBe('acme/shop');
    expect(repoOfRemote('ssh://git@github.com/acme/shop.git')).toBe('acme/shop');
    expect(repoOfRemote('git@work:acme/shop.git')).toBe('acme/shop');
    expect(repoOfRemote('git@work-alias:acme/shop')).toBe('acme/shop');
  });

  it('returns null for local paths, incomplete URLs and garbage', () => {
    expect(repoOfRemote('')).toBeNull();
    expect(repoOfRemote('not a remote')).toBeNull();
    expect(repoOfRemote('/Users/octo/acme/shop')).toBeNull();
    expect(repoOfRemote('file:///tmp/acme/shop.git')).toBeNull();
    expect(repoOfRemote('https://github.com/acme')).toBeNull();
    expect(repoOfRemote('git@github.com:')).toBeNull();
    expect(repoOfRemote('git@github.com:only-one')).toBeNull();
  });
});

describe('recognizing offline errors from gh output', () => {
  it('flags connection and DNS errors on non-zero exits only and ignores bare timeout words', () => {
    expect(looksOffline({ code: 1, out: 'error connecting to api.github.com' })).toBe(true);
    expect(looksOffline({ code: 1, out: 'Post "https://api.github.com/graphql": dial tcp: lookup api.github.com: no such host' })).toBe(true);
    expect(looksOffline({ code: 1, out: 'Could not resolve host: github.com' })).toBe(true);
    expect(looksOffline({ code: 1, out: 'context deadline exceeded (Client.Timeout exceeded)' })).toBe(true);
    expect(looksOffline({ code: 1, out: 'net/http: TLS handshake timeout' })).toBe(true);
    expect(looksOffline({ code: 1, out: 'read tcp 10.0.0.2:54321->140.82.112.6:443: i/o timeout' })).toBe(true);
    expect(looksOffline({ code: 1, out: 'gh timed out' })).toBe(true);
    expect(looksOffline({ code: 1, out: 'connect ETIMEDOUT 140.82.112.6:443' })).toBe(true);
    expect(looksOffline({ code: 1, out: 'getaddrinfo ENOTFOUND api.github.com' })).toBe(true);
    expect(looksOffline({ code: 1, out: 'read ECONNRESET' })).toBe(true);
    expect(looksOffline({ code: 1, out: 'dial tcp: network is unreachable' })).toBe(true);
    expect(looksOffline({ code: 1, out: 'HTTP 422: check timeout parameter' })).toBe(false);
    expect(looksOffline({ code: 1, out: 'HTTP 404: Not Found' })).toBe(false);
    expect(looksOffline({ code: 0, out: '{"title":"Fix dial tcp timeout"}' })).toBe(false);
  });
});

describe('reading signed-in github.com accounts with ghLogins', () => {
  it('reads accounts and the active login from `--json hosts`', async () => {
    const gh: RunGh = async (args) => {
      expect(args).toEqual(['auth', 'status', '--json', 'hosts']);
      return {
        code: 0,
        out: JSON.stringify({
          hosts: {
            'github.com': [
              { state: 'success', active: false, host: 'github.com', login: 'octo' },
              { state: 'success', active: true, host: 'github.com', login: 'acme-bot' },
              { state: 'error', active: false, host: 'github.com', login: 'expired-user' },
            ],
            'git.example.com': [
              { state: 'success', active: true, host: 'git.example.com', login: 'enterprise-only' },
            ],
          },
        }),
      };
    };
    expect(await ghLogins(gh)).toEqual({ logins: ['octo', 'acme-bot'], active: 'acme-bot' });
  });

  it('falls back to parsing text output when `--json` is unsupported', async () => {
    const calls: string[][] = [];
    const gh: RunGh = async (args) => {
      calls.push(args);
      if (args.includes('--json')) return { code: 1, out: 'unknown flag: --json' };
      return {
        code: 0,
        out: [
          'github.com',
          '  ✓ Logged in to github.com account octo (keyring)',
          '  - Active account: true',
          '  ✓ Logged in to github.com account octo-work (keyring)',
          '  - Active account: false',
          'git.example.com',
          '  ✓ Logged in to git.example.com account other (keyring)',
          '  - Active account: true',
        ].join('\n'),
      };
    };
    expect(await ghLogins(gh)).toEqual({ logins: ['octo', 'octo-work'], active: 'octo' });
    expect(calls).toEqual([['auth', 'status', '--json', 'hosts'], ['auth', 'status']]);
  });

  it('reports no-gh on exit code 127 and signed-out when no github.com logins exist', async () => {
    const missing: RunGh = async () => ({ code: 127, out: '' });
    expect(await ghLogins(missing)).toEqual({ trouble: 'no-gh', logins: [] });

    const noneJson: RunGh = async () => ({ code: 0, out: JSON.stringify({ hosts: {} }) });
    expect(await ghLogins(noneJson)).toEqual({ trouble: 'signed-out', logins: [] });

    const noneText: RunGh = async (args) => (
      args.includes('--json')
        ? { code: 1, out: 'unknown flag: --json' }
        : { code: 1, out: 'You are not logged into any GitHub hosts.' }
    );
    expect(await ghLogins(noneText)).toEqual({ trouble: 'signed-out', logins: [] });
  });
});

describe('querying PRs and merge actions through a fake gh runner', () => {
  it('ignores a fork PR that shares the same branch name in prOfBranch', async () => {
    const seen: Array<{ args: string[]; token?: string }> = [];
    const gh: RunGh = async (args, opts) => {
      seen.push({ args, token: opts?.token });
      return {
        code: 0,
        out: JSON.stringify([
          { number: 99, url: 'https://github.com/acme/shop/pull/99', headRefName: 'feat/cart', headRepositoryOwner: { login: 'stranger' } },
          { number: 17, url: 'https://github.com/acme/shop/pull/17', headRefName: 'feat/cart', headRepositoryOwner: { login: 'Acme' } },
        ]),
      };
    };

    expect(await prOfBranch(gh, 'tok-secret-1', 'acme/shop', 'feat/cart')).toEqual({
      number: 17,
      url: 'https://github.com/acme/shop/pull/17',
    });
    expect(seen).toHaveLength(1);
    expect(seen[0].token).toBe('tok-secret-1');
    expect(seen[0].args.join(' ')).not.toContain('tok-secret-1');

    const forkOnly: RunGh = async () => ({
      code: 0,
      out: JSON.stringify([
        { number: 99, url: 'https://github.com/acme/shop/pull/99', headRefName: 'feat/cart', headRepositoryOwner: { login: 'stranger' } },
      ]),
    });
    expect(await prOfBranch(forkOnly, 'tok-secret-1', 'acme/shop', 'feat/cart')).toBeNull();
  });

  it('sends the exact safe flags on mergePr, never --admin/--auto/--delete-branch, and returns gh words on refusal', async () => {
    const calls: Array<{ args: string[]; token?: string }> = [];
    const okGh: RunGh = async (args, opts) => {
      calls.push({ args, token: opts?.token });
      return { code: 0, out: '' };
    };

    expect(await mergePr(okGh, 'tok-merge-9', 'acme/shop', 17, 'squash', 'abc1234')).toEqual({ ok: true });
    expect(calls[0]).toEqual({
      args: ['pr', 'merge', '17', '--repo', 'acme/shop', '--squash', '--match-head-commit', 'abc1234'],
      token: 'tok-merge-9',
    });
    expect(calls[0].args).not.toContain('--admin');
    expect(calls[0].args).not.toContain('--auto');
    expect(calls[0].args).not.toContain('--delete-branch');
    expect(calls[0].args.join(' ')).not.toContain('tok-merge-9');

    const refusedGh: RunGh = async () => ({
      code: 1,
      out: '  Pull request acme/shop#17 is not mergeable: the head commit changed  \n',
    });
    expect(await mergePr(refusedGh, 'tok-merge-9', 'acme/shop', 17, 'rebase', 'abc1234')).toEqual({
      ok: false,
      said: 'Pull request acme/shop#17 is not mergeable: the head commit changed',
    });

    let emptyCalled = false;
    const guardGh: RunGh = async () => { emptyCalled = true; return { code: 0, out: '' }; };
    expect(await mergePr(guardGh, 'tok-merge-9', 'acme/shop', 17, 'squash', '')).toEqual({
      ok: false,
      said: 'GitHub did not say which commit this is. Try again.',
    });
    expect(await mergePr(guardGh, 'tok-merge-9', 'acme/shop', 17, 'squash', '   ')).toEqual({
      ok: false,
      said: 'GitHub did not say which commit this is. Try again.',
    });
    expect(emptyCalled).toBe(false);
  });

  it('passes tokens only in opts (never in args) for searchMine, viewPr, mergeFacts and reads ghToken', async () => {
    const seen: Array<{ args: string[]; token?: string }> = [];
    const gh: RunGh = async (args, opts) => {
      seen.push({ args, token: opts?.token });
      if (args[0] === 'auth') return { code: 0, out: 'gho_example_token\n' };
      if (args[0] === 'search') {
        return {
          code: 0,
          out: JSON.stringify([
            { number: 3, url: 'https://github.com/acme/shop/pull/3', repository: { nameWithOwner: 'acme/shop' } },
          ]),
        };
      }
      if (args[0] === 'pr') {
        return {
          code: 0,
          out: JSON.stringify({
            number: 3, url: 'https://github.com/acme/shop/pull/3', title: 'Add the cart',
            state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'CLEAN',
            statusCheckRollup: [], reviewDecision: 'APPROVED',
            baseRefName: 'main', headRefName: 'feat/cart', headRefOid: 'aa11',
            createdAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z',
          }),
        };
      }
      if (args[0] === 'repo') {
        return {
          code: 0,
          out: JSON.stringify({
            squashMergeAllowed: true, mergeCommitAllowed: false, rebaseMergeAllowed: true,
            viewerDefaultMergeMethod: 'SQUASH', viewerPermission: 'MAINTAIN',
          }),
        };
      }
      return { code: 1, out: '' };
    };

    expect(await ghToken(gh, 'octo')).toBe('gho_example_token');
    expect(await searchMine(gh, 'tok-only-in-opts')).toEqual([
      { repo: 'acme/shop', number: 3, url: 'https://github.com/acme/shop/pull/3' },
    ]);
    expect((await viewPr(gh, 'tok-only-in-opts', 'acme/shop', 3))?.title).toBe('Add the cart');
    const viewCall = seen.find((c) => c.args[0] === 'pr' && c.args[1] === 'view');
    expect(viewCall?.args).toContain('number,url,title,state,isDraft,isCrossRepository,mergeable,mergeStateStatus,statusCheckRollup,reviewDecision,baseRefName,headRefName,headRefOid,createdAt,updatedAt,mergedAt,closedAt,mergeCommit');
    expect(liveFrom({
      number: 4, url: 'https://github.com/acme/shop/pull/4', title: 'Fork PR', state: 'OPEN', isCrossRepository: true,
    }, 'acme/shop')?.isCrossRepository).toBe(true);
    expect(await mergeFacts(gh, 'tok-only-in-opts', 'acme/shop')).toEqual({
      squash: true, merge: false, rebase: true, preferred: 'SQUASH', canPush: true,
    });

    for (const call of seen.slice(1)) {
      expect(call.token).toBe('tok-only-in-opts');
      expect(call.args.join(' ')).not.toContain('tok-only-in-opts');
    }
  });
});

describe('inspecting local worktrees and branches through a fake git runner', () => {
  it('parses worktree porcelain output and skips detached worktrees', async () => {
    const git: RunGit = async (args) => {
      expect(args).toEqual(['-C', '/tmp/shop', 'worktree', 'list', '--porcelain']);
      return {
        code: 0,
        out: [
          'worktree /tmp/shop',
          'HEAD 1111111111111111111111111111111111111111',
          'branch refs/heads/main',
          '',
          'worktree /tmp/shop-detached',
          'HEAD 2222222222222222222222222222222222222222',
          'detached',
          '',
          'worktree /tmp/shop-cart',
          'HEAD 3333333333333333333333333333333333333333',
          'branch refs/heads/feat/cart',
          '',
        ].join('\n'),
      };
    };

    expect(await foldersOf(git, '/tmp/shop')).toEqual([
      { folder: '/tmp/shop', branch: 'main' },
      { folder: '/tmp/shop-cart', branch: 'feat/cart' },
    ]);

    const notARepo: RunGit = async () => ({ code: 128, out: 'fatal: not a git repository' });
    expect(await foldersOf(notARepo, '/tmp/plain')).toEqual([]);
  });

  it('returns the branch, upstream remote and repo, or null when nothing was pushed', async () => {
    const pushed: RunGit = async (args) => {
      if (args.includes('--show-current')) return { code: 0, out: 'feat/cart\n' };
      if (args.includes('@{u}')) return { code: 0, out: 'origin/feat/cart\n' };
      if (args.includes('get-url')) {
        expect(args[args.length - 1]).toBe('origin');
        return { code: 0, out: 'git@work:acme/shop.git\n' };
      }
      return { code: 1, out: '' };
    };
    expect(await branchOf(pushed, '/tmp/shop-cart')).toEqual({
      branch: 'feat/cart',
      remote: 'origin',
      repo: 'acme/shop',
    });

    const unpushed: RunGit = async (args) => {
      if (args.includes('--show-current')) return { code: 0, out: 'feat/local-only\n' };
      if (args.includes('@{u}')) return { code: 128, out: 'fatal: no upstream configured for branch' };
      throw new Error('should not ask for remote get-url without an upstream');
    };
    expect(await branchOf(unpushed, '/tmp/shop-local')).toBeNull();
  });
});
