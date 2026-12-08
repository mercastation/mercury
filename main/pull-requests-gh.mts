// Everything that talks to `gh` or `git` for the PRs place.
//
// Every function takes its runner (`gh` or `git`) as its first parameter so
// tests inject a fake and no real subprocess runs. Tokens go only in the
// child's environment as GH_TOKEN — never in argv, never logged, never on disk.
import { execFile } from 'node:child_process';
import type { GhResult } from './main-went-red.mts';
import type { MergeFacts, PrActionResult, PrLive } from '../shared/pull-requests.mts';

export type RunGh = (args: string[], opts?: { token?: string; timeoutMs?: number }) => Promise<GhResult>;
export type RunGit = (args: string[], opts?: { timeoutMs?: number }) => Promise<GhResult>;

const DEFAULT_TIMEOUT_MS = 30_000;
const MAX_BYTES = 16 * 1024 * 1024;
const SAID_MAX = 300;

const PR_VIEW_FIELDS = [
  'number', 'url', 'title', 'state', 'isDraft', 'isCrossRepository', 'mergeable', 'mergeStateStatus',
  'statusCheckRollup', 'reviewDecision', 'baseRefName', 'headRefName', 'headRefOid',
  'createdAt', 'updatedAt', 'mergedAt', 'closedAt', 'mergeCommit',
].join(',');

const REPO_VIEW_FIELDS = [
  'squashMergeAllowed', 'mergeCommitAllowed', 'rebaseMergeAllowed',
  'viewerDefaultMergeMethod', 'viewerPermission',
].join(',');

const FAILED_CONCLUSIONS = new Set([
  'FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED', 'STARTUP_FAILURE',
]);

const PUSH_PERMISSIONS = new Set(['WRITE', 'MAINTAIN', 'ADMIN']);

const OFFLINE_PATTERN = /error connecting|dial tcp|no such host|could not resolve host|context deadline exceeded|Client\.Timeout|TLS handshake timeout|i\/o timeout|gh timed out|ETIMEDOUT|ENOTFOUND|ECONNRESET|network is unreachable/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isMissingBinary(code: number | string | null | undefined): boolean {
  return code === 127 || code === 'ENOENT';
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function execTool(
  bin: 'gh' | 'git',
  args: string[],
  opts?: { token?: string; timeoutMs?: number },
): Promise<GhResult> {
  const timeout = opts?.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const env = opts?.token ? { ...process.env, GH_TOKEN: opts.token } : process.env;
  return new Promise<GhResult>((resolve) => {
    execFile(bin, args, { env, encoding: 'utf8', timeout, maxBuffer: MAX_BYTES, windowsHide: true }, (error, stdout, stderr) => {
      if (error) {
        if (isMissingBinary(error.code)) {
          resolve({ code: 127, out: '' });
          return;
        }
        const combined = `${stdout ?? ''}${stderr ?? ''}`;
        if (error.killed && error.code !== 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
          const phrase = `${bin} timed out`;
          resolve({ code: error.code ?? 1, out: combined.trim() ? `${combined.trim()}\n${phrase}` : phrase });
          return;
        }
        resolve({ code: error.code ?? 1, out: combined.trim() ? combined : String(error.message ?? '') });
        return;
      }
      resolve({ code: 0, out: String(stdout ?? '') });
    });
  });
}

/** Runs `gh`; when a token is passed it enters only the child env as GH_TOKEN. */
export const runGhAs: RunGh = (args, opts) => execTool('gh', args, opts);

/** Runs `git`; resolves `{ code: 127, out: '' }` if git is missing rather than throwing. */
export const runGit: RunGit = (args, opts) => execTool('git', args, opts);

/** Lists signed-in github.com logins, trying `--json hosts` first and falling back to text. */
export async function ghLogins(
  gh: RunGh,
): Promise<{ trouble?: 'no-gh' | 'signed-out'; logins: string[]; active?: string }> {
  const res = await gh(['auth', 'status', '--json', 'hosts']);
  if (isMissingBinary(res.code)) return { trouble: 'no-gh', logins: [] };

  if (res.code === 0) {
    const parsed = parseJson(res.out);
    if (isRecord(parsed) && isRecord(parsed.hosts)) {
      const entries = parsed.hosts['github.com'];
      const logins: string[] = [];
      let active: string | undefined;
      if (Array.isArray(entries)) {
        for (const entry of entries) {
          if (!isRecord(entry)) continue;
          if (typeof entry.login !== 'string' || !entry.login) continue;
          // `--json` exits 0 even for accounts with auth errors, so skip non-success entries.
          if (typeof entry.state === 'string' && entry.state !== 'success') continue;
          if (!logins.includes(entry.login)) logins.push(entry.login);
          if (entry.active === true) active = entry.login;
        }
      }
      if (logins.length === 0) return { trouble: 'signed-out', logins: [] };
      return active ? { logins, active } : { logins };
    }
  }

  // Older `gh` releases have no `--json` on `auth status`: fall back to parsing text output.
  const plain = await gh(['auth', 'status']);
  if (isMissingBinary(plain.code)) return { trouble: 'no-gh', logins: [] };

  const logins: string[] = [];
  let active: string | undefined;
  let current: string | null = null;
  for (const line of plain.out.split(/\r?\n/)) {
    const ghMatch = /Logged in to github\.com (?:account|as) ([^\s(]+)/i.exec(line);
    if (ghMatch) {
      const login = ghMatch[1];
      if (!logins.includes(login)) logins.push(login);
      current = login;
      continue;
    }
    if (/Logged in to /i.test(line)) {
      current = null;
      continue;
    }
    if (current && /Active account:\s*true/i.test(line)) {
      active = current;
    }
  }

  if (logins.length === 0) return { trouble: 'signed-out', logins: [] };
  return active ? { logins, active } : { logins };
}

/** Reads the token for one github.com login; never logs it. */
export async function ghToken(gh: RunGh, login: string): Promise<string | null> {
  const res = await gh(['auth', 'token', '--hostname', 'github.com', '--user', login]);
  if (res.code !== 0) return null;
  const token = res.out.trim();
  return token || null;
}

/** Open pull requests authored by the token's account (or active account if token is undefined) across GitHub. */
export async function searchMine(
  gh: RunGh,
  token: string | undefined,
): Promise<{ repo: string; number: number; url: string }[]> {
  const res = await gh(
    ['search', 'prs', '--author=@me', '--state=open', '--limit', '50', '--json', 'number,url,repository'],
    token ? { token } : undefined,
  );
  if (res.code !== 0) return [];
  const parsed = parseJson(res.out);
  if (!Array.isArray(parsed)) return [];
  const out: { repo: string; number: number; url: string }[] = [];
  for (const item of parsed) {
    if (!isRecord(item)) continue;
    const { number, url, repository } = item;
    if (typeof number !== 'number' || !Number.isInteger(number) || number <= 0) continue;
    if (typeof url !== 'string' || !url) continue;
    if (!isRecord(repository) || typeof repository.nameWithOwner !== 'string' || !repository.nameWithOwner) continue;
    out.push({ repo: repository.nameWithOwner, number, url });
  }
  return out;
}

/** Normalizes raw `gh pr view --json` output into `PrLive`, or null if core fields are missing. */
export function liveFrom(raw: unknown, repo: string): PrLive | null {
  if (!repo || !isRecord(raw)) return null;
  const { number, url, title, state } = raw;
  if (typeof number !== 'number' || !Number.isInteger(number) || number <= 0) return null;
  if (typeof url !== 'string' || !url) return null;
  if (typeof title !== 'string') return null;
  if (state !== 'OPEN' && state !== 'MERGED' && state !== 'CLOSED') return null;

  const mergeable: PrLive['mergeable'] =
    raw.mergeable === 'MERGEABLE' || raw.mergeable === 'CONFLICTING' || raw.mergeable === 'UNKNOWN'
      ? raw.mergeable
      : 'UNKNOWN';

  const reviewDecision: PrLive['reviewDecision'] =
    raw.reviewDecision === 'APPROVED'
    || raw.reviewDecision === 'CHANGES_REQUESTED'
    || raw.reviewDecision === 'REVIEW_REQUIRED'
      ? raw.reviewDecision
      : '';

  const failed: string[] = [];
  let pending = 0;
  let passed = 0;

  if (Array.isArray(raw.statusCheckRollup)) {
    for (const entry of raw.statusCheckRollup) {
      if (!isRecord(entry)) continue;
      if (typeof entry.status === 'string' || 'conclusion' in entry) {
        const name = typeof entry.name === 'string' && entry.name ? entry.name : 'check';
        const status = typeof entry.status === 'string' ? entry.status.toUpperCase() : '';
        const conclusion = typeof entry.conclusion === 'string' ? entry.conclusion.toUpperCase() : '';
        if (FAILED_CONCLUSIONS.has(conclusion)) {
          failed.push(name);
        } else if (status !== 'COMPLETED') {
          pending += 1;
        } else {
          passed += 1;
        }
      } else if (typeof entry.context === 'string' || typeof entry.state === 'string') {
        const name = typeof entry.context === 'string' && entry.context ? entry.context : 'check';
        const ctxState = typeof entry.state === 'string' ? entry.state.toUpperCase() : '';
        if (ctxState === 'FAILURE' || ctxState === 'ERROR') {
          failed.push(name);
        } else if (ctxState === 'PENDING' || ctxState === 'EXPECTED') {
          pending += 1;
        } else {
          passed += 1;
        }
      }
    }
  }

  const live: PrLive = {
    repo,
    number,
    url,
    title,
    state,
    isDraft: raw.isDraft === true,
    mergeable,
    mergeStateStatus: typeof raw.mergeStateStatus === 'string' ? raw.mergeStateStatus : 'UNKNOWN',
    checks: { failed, pending, passed },
    reviewDecision,
    base: typeof raw.baseRefName === 'string' ? raw.baseRefName : '',
    head: typeof raw.headRefName === 'string' ? raw.headRefName : '',
    headOid: typeof raw.headRefOid === 'string' ? raw.headRefOid : '',
    createdAt: typeof raw.createdAt === 'string' ? raw.createdAt : '',
    updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : '',
  };

  if (typeof raw.isCrossRepository === 'boolean') live.isCrossRepository = raw.isCrossRepository;
  if (typeof raw.mergedAt === 'string' && raw.mergedAt) live.mergedAt = raw.mergedAt;
  if (typeof raw.closedAt === 'string' && raw.closedAt) live.closedAt = raw.closedAt;
  if (isRecord(raw.mergeCommit) && typeof raw.mergeCommit.oid === 'string' && raw.mergeCommit.oid) {
    live.mergeCommit = raw.mergeCommit.oid;
  }
  return live;
}

export async function viewPr(
  gh: RunGh,
  token: string | undefined,
  repo: string,
  number: number,
): Promise<PrLive | null> {
  const res = await gh(['pr', 'view', String(number), '--repo', repo, '--json', PR_VIEW_FIELDS], token ? { token } : undefined);
  if (res.code !== 0) return null;
  return liveFrom(parseJson(res.out), repo);
}

/** Finds the open PR for a branch on the repo itself, ignoring forks that reuse the branch name. */
export async function prOfBranch(
  gh: RunGh,
  token: string | undefined,
  repo: string,
  branch: string,
): Promise<{ number: number; url: string } | null> {
  const owner = repo.split('/')[0]?.toLowerCase();
  if (!owner) return null;
  const res = await gh(
    ['pr', 'list', '--repo', repo, '--head', branch, '--state', 'open', '--limit', '5', '--json', 'number,url,headRefName,headRepositoryOwner'],
    token ? { token } : undefined,
  );
  if (res.code !== 0) return null;
  const parsed = parseJson(res.out);
  if (!Array.isArray(parsed)) return null;
  for (const item of parsed) {
    if (!isRecord(item)) continue;
    const { number, url, headRepositoryOwner } = item;
    if (typeof number !== 'number' || !Number.isInteger(number) || number <= 0) continue;
    if (typeof url !== 'string' || !url) continue;
    if (!isRecord(headRepositoryOwner) || typeof headRepositoryOwner.login !== 'string') continue;
    if (headRepositoryOwner.login.toLowerCase() !== owner) continue;
    return { number, url };
  }
  return null;
}

export async function mergeFacts(
  gh: RunGh,
  token: string | undefined,
  repo: string,
): Promise<(MergeFacts & { canPush: boolean }) | null> {
  const res = await gh(['repo', 'view', repo, '--json', REPO_VIEW_FIELDS], token ? { token } : undefined);
  if (res.code !== 0) return null;
  const parsed = parseJson(res.out);
  if (!isRecord(parsed)) return null;

  const preferred =
    parsed.viewerDefaultMergeMethod === 'SQUASH'
    || parsed.viewerDefaultMergeMethod === 'MERGE'
    || parsed.viewerDefaultMergeMethod === 'REBASE'
      ? parsed.viewerDefaultMergeMethod
      : undefined;

  const permission = typeof parsed.viewerPermission === 'string' ? parsed.viewerPermission.toUpperCase() : '';
  const facts: MergeFacts & { canPush: boolean } = {
    squash: parsed.squashMergeAllowed === true,
    merge: parsed.mergeCommitAllowed === true,
    rebase: parsed.rebaseMergeAllowed === true,
    canPush: PUSH_PERMISSIONS.has(permission),
  };
  if (preferred) facts.preferred = preferred;
  return facts;
}

/** Merges a PR at the exact head commit seen by the user; never bypasses rules or auto-merges. */
export async function mergePr(
  gh: RunGh,
  token: string | undefined,
  repo: string,
  number: number,
  method: 'squash' | 'merge' | 'rebase',
  headOid: string,
): Promise<PrActionResult> {
  const oid = headOid.trim();
  if (!oid) {
    return { ok: false, said: 'GitHub did not say which commit this is. Try again.' };
  }
  const res = await gh(
    ['pr', 'merge', String(number), '--repo', repo, `--${method}`, '--match-head-commit', oid],
    token ? { token } : undefined,
  );
  if (res.code === 0) return { ok: true };
  const said = res.out.trim().slice(0, SAID_MAX);
  return said ? { ok: false, said } : { ok: false };
}

/** Extracts `owner/name` from HTTPS, SSH, or SSH-alias git remote URLs. */
export function repoOfRemote(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed || /\s/.test(trimmed) || trimmed.includes('\\')) return null;

  let rawPath: string | null = null;
  if (trimmed.includes('://')) {
    const schemeMatch = /^(?:https?|ssh|git):\/\/[^/]+\/(.+)$/i.exec(trimmed);
    if (!schemeMatch) return null;
    rawPath = schemeMatch[1];
  } else {
    const scpMatch = /^(?:[A-Za-z0-9._-]+@)?[A-Za-z0-9._-]+:(.+)$/.exec(trimmed);
    if (!scpMatch) return null;
    rawPath = scpMatch[1];
  }

  const cleaned = rawPath.replace(/\/+$/, '').replace(/\.git$/i, '');
  const parts = cleaned.split('/').filter(Boolean);
  if (parts.length < 2) return null;
  const owner = parts[parts.length - 2];
  const name = parts[parts.length - 1];
  if (owner === '.' || owner === '..' || name === '.' || name === '..') return null;
  if (!/^[A-Za-z0-9_.-]+$/.test(owner) || !/^[A-Za-z0-9_.-]+$/.test(name)) return null;
  return `${owner}/${name}`;
}

/** Reads the `owner/name` of a folder's `origin` remote, or null if unavailable or not a GitHub-style URL. */
export async function originRepoOf(git: RunGit, folder: string): Promise<string | null> {
  const res = await git(['-C', folder, 'remote', 'get-url', 'origin']);
  if (res.code !== 0) return null;
  return repoOfRemote(res.out.trim());
}

/** Lists every worktree of a repository that has a named branch checked out. */
export async function foldersOf(
  git: RunGit,
  repoPath: string,
): Promise<{ folder: string; branch: string }[]> {
  const res = await git(['-C', repoPath, 'worktree', 'list', '--porcelain']);
  if (res.code !== 0) return [];

  const out: { folder: string; branch: string }[] = [];
  let folder: string | null = null;
  let branch: string | null = null;
  const flush = () => {
    if (folder && branch) out.push({ folder, branch });
    folder = null;
    branch = null;
  };

  for (const line of res.out.split(/\r?\n/)) {
    if (!line) {
      flush();
    } else if (line.startsWith('worktree ')) {
      flush();
      folder = line.slice('worktree '.length);
    } else if (line.startsWith('branch refs/heads/')) {
      branch = line.slice('branch refs/heads/'.length);
    } else if (line === 'detached') {
      branch = null;
    }
  }
  flush();
  return out;
}

/** Current branch, its upstream remote, and that remote's `owner/name` — or null if unpushed. */
export async function branchOf(
  git: RunGit,
  folder: string,
): Promise<{ branch: string; remote: string; repo: string } | null> {
  const cur = await git(['-C', folder, 'branch', '--show-current']);
  if (cur.code !== 0) return null;
  const branch = cur.out.trim();
  if (!branch) return null;

  const up = await git(['-C', folder, 'rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
  if (up.code !== 0) return null;
  const upstream = up.out.trim();
  const slash = upstream.indexOf('/');
  if (slash <= 0) return null;
  const remote = upstream.slice(0, slash);

  const remoteUrl = await git(['-C', folder, 'remote', 'get-url', remote]);
  if (remoteUrl.code !== 0) return null;
  const repo = repoOfRemote(remoteUrl.out.trim());
  if (!repo) return null;

  return { branch, remote, repo };
}

/** True when a failed `gh` call looks like a network or connection outage. */
export function looksOffline(result: GhResult): boolean {
  if (result.code === 0) return false;
  return OFFLINE_PATTERN.test(result.out);
}
