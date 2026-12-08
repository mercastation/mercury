// The PRs watcher: reads open pull requests from GitHub, ties them to threads
// by folder or mention when no link exists yet, and keeps the latest view ready
// for the window. Actions (merge, send back, run-ended hook) build on this class.
import fs from 'node:fs';
import path from 'node:path';
import {
  TRUST,
  allPrUrls,
  foldLinks,
  mergeMethodFor,
  prKey,
  sortOf,
  threadCanFix,
  whyWords,
  type PrActionResult,
  type PrGroup,
  type PrLink,
  type PrLive,
  type PrRow,
  type PullRequestsView,
} from '../shared/pull-requests.mts';
import { appendPrLink, readPrLinks } from './pull-requests-disk.mts';
import {
  branchOf,
  foldersOf,
  ghLogins,
  ghToken,
  looksOffline,
  mergeFacts,
  mergePr,
  originRepoOf,
  prOfBranch,
  runGhAs,
  runGit,
  searchMine,
  viewPr,
  type RunGh,
  type RunGit,
} from './pull-requests-gh.mts';
import { safeTaskName } from './task-folders.mts';

const ACCOUNTS_FILE = 'pull-requests.json';
const FRESH_MS = 30_000;
const START_DELAY_MS = 20_000;
const UNKNOWN_RETRY_MS = 3_000;
const SENT_BACK_COOLDOWN_MS = 10 * 60_000;
const UNREADABLE_MIN_MS = 10 * 60_000;
const UNREADABLE_MAX_MS = 6 * 60 * 60_000;
const POLL_PENDING_MS = 60_000;
const POLL_ACTIVE_MS = 5 * 60_000;
const POLL_IDLE_MS = 30 * 60_000;
const OWNERS_CACHE_MS = 15 * 60_000;
const MAX_SUB_FOLDERS = 40;
const CONCURRENCY = 4;
const VALID_REPO = /^[\w.-]+\/[\w.-]+$/;

const GROUP_RANK: Record<PrGroup, number> = { ready: 0, blocked: 1, draft: 2 };

export interface PrProduct {
  slug: string;
  repoPath?: string | null;
}

export interface PrItem {
  product: string;
  id: string;
  title?: string;
  label?: string;
  body?: string;
  status?: string;
  labels?: readonly string[];
  createdAt?: number;
  baseBranch?: string | null;
}

/** The narrow slice of main/store.mts Store that PullRequests reads and updates. */
export interface PrStore {
  listProducts(): ReadonlyArray<PrProduct>;
  listItems(now?: number): ReadonlyArray<PrItem>;
  productDir(slug: string): string;
  readItem?(slug: string, id: string, now?: number): PrItem | null;
  shipped?(slug: string, id: string, result: { sha: string | null; labels: string[] }): unknown;
  answerItem?(slug: string, id: string, input: { answer?: string; status?: 'open'; typed?: string }): unknown;
}

export interface PullRequestsOptions {
  store: PrStore;
  userDir: string;
  repoFolderOf: (slug: string) => string | null;
  gh?: RunGh;
  git?: RunGit;
  now?: () => number;
  wait?: (ms: number) => Promise<void>;
  log?: Pick<Console, 'warn'>;
  changed?: (view: PullRequestsView) => void;
  /** Pokes the supervisor after sendBack posts a reply so the next turn starts promptly. */
  wake?: () => void;
}

interface AccountsState {
  accounts: Record<string, string>;
}

interface FolderMatch {
  product: string;
  thread: string;
  repo: string; // lowercased owner/name
  branch: string;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => {
  const t = setTimeout(resolve, ms);
  t.unref?.();
});

function ownerOf(repo: string): string {
  return (repo.split('/')[0] ?? '').toLowerCase();
}

function hasGitEntry(dir: string): boolean {
  try {
    return fs.existsSync(path.join(dir, '.git'));
  } catch {
    return false;
  }
}

function immediateGitSubfolders(folder: string, limit: number): string[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
  const subRepos: string[] = [];
  let inspected = 0;
  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const sub = path.join(folder, entry.name);
    let isDir = entry.isDirectory();
    if (!isDir && entry.isSymbolicLink()) {
      try {
        isDir = fs.statSync(sub).isDirectory();
      } catch {
        isDir = false;
      }
    }
    if (!isDir) continue;
    inspected += 1;
    if (inspected > limit) break;
    if (hasGitEntry(sub)) subRepos.push(sub);
  }
  return subRepos;
}

function taskFolderName(id: string): string | null {
  try {
    return safeTaskName(id);
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseDateMs(iso: string): number {
  const t = Date.parse(iso);
  return Number.isFinite(t) ? t : 0;
}

/** Open threads always beat done threads for a mention tie; within each, newest wins. */
function betterMention(candidate: PrItem, held: PrItem): boolean {
  const candOpen = candidate.status !== 'done';
  const heldOpen = held.status !== 'done';
  if (candOpen !== heldOpen) return candOpen;
  return (candidate.createdAt ?? 0) > (held.createdAt ?? 0);
}

const PT_DIACRITICS = /[ãõçáéíóúâêô]/i;
const PT_WORDS = new Set(['não', 'que', 'para', 'uma', 'com', 'dos', 'das', 'está', 'fazer', 'como']);

/** Picks English or Portuguese from the thread's own words so the agent answers in the person's language. */
export function languageOf(text: string): 'en' | 'pt' {
  if (!text) return 'en';
  if (PT_DIACRITICS.test(text)) return 'pt';
  let hits = 0;
  for (const word of text.toLowerCase().match(/[\p{L}]+/gu) ?? []) {
    if (PT_WORDS.has(word)) {
      hits += 1;
      if (hits >= 2) return 'pt';
    }
  }
  return 'en';
}

/** Composes the reply posted on a thread when sending a blocked PR back to be fixed. */
export function sendBackWords(row: PrRow, head: string, lang: 'en' | 'pt' = 'en'): string {
  const reasons: string[] = [];
  if (lang === 'pt') {
    for (const w of row.why) {
      if (w === 'conflict') {
        reasons.push(`tem conflito com ${row.base}`);
      } else if (w === 'checks') {
        reasons.push(row.failing.length > 0 ? `estas checagens estão falhando: ${row.failing.join(', ')}` : 'as checagens estão falhando');
      } else if (w === 'behind') {
        reasons.push(`o ramo está atrás de ${row.base}`);
      }
    }
    const line1 = `A PR #${row.number} (${row.url}) ainda não pode ser mesclada: ${reasons.join('; ')}.`;
    const line2 = head
      ? `Corrija no ramo dela (${head}), envie e avise quando estiver pronta para o merge.`
      : 'Corrija no ramo dela, envie e avise quando estiver pronta para o merge.';
    return `${line1}\n${line2}`;
  }
  for (const w of row.why) {
    if (w === 'conflict') {
      reasons.push(`it conflicts with ${row.base}`);
    } else if (w === 'checks') {
      reasons.push(row.failing.length > 0 ? `these checks are failing: ${row.failing.join(', ')}` : 'its checks are failing');
    } else if (w === 'behind') {
      reasons.push(`its branch is behind ${row.base}`);
    }
  }
  const line1 = `Pull request #${row.number} (${row.url}) cannot be merged yet: ${reasons.join('; ')}.`;
  const line2 = head
    ? `Fix it on its branch (${head}), push, and say when it is ready to merge.`
    : 'Fix it on its branch, push, and say when it is ready to merge.';
  return `${line1}\n${line2}`;
}

async function mapLimit<T, R>(items: readonly T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < items.length) {
      const idx = next++;
      results[idx] = await fn(items[idx]);
    }
  }
  const count = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: count }, () => worker()));
  return results;
}

export class PullRequests {
  protected readonly store: PrStore;
  protected readonly userDir: string;
  protected readonly repoFolderOf: (slug: string) => string | null;
  protected readonly gh: RunGh;
  protected readonly git: RunGit;
  protected readonly now: () => number;
  protected readonly wait: (ms: number) => Promise<void>;
  protected readonly log: Pick<Console, 'warn'>;
  protected readonly changed?: (view: PullRequestsView) => void;
  protected readonly wake?: () => void;

  private currentView: PullRequestsView = { rows: [], at: 0, asking: false };
  private inflight: Promise<PullRequestsView> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private started = false;
  private stopped = false;

  private links = new Map<string, PrLink>();
  private live = new Map<string, PrLive>();
  // Mention-only PRs already observed as MERGED or CLOSED; skipped on later refreshes.
  private endedMentions = new Set<string>();
  // Keys currently inside merge() to refuse duplicate concurrent merges.
  private merging = new Set<string>();
  // Keys actively showing `busy: 'merging'` in the view.
  private busyMerging = new Set<string>();
  // Keys currently inside sendBack() to refuse concurrent double-sends.
  private sendingBack = new Set<string>();
  // Keys recently sent back at a given headOid; refused again for 10 min on the same head.
  private sentBack = new Map<string, { headOid: string; at: number }>();
  // Per-key backoff for PRs that could not be read, plus one-time warning flag.
  private unreadable = new Map<string, { nextTryAt: number; delayMs: number; warned: boolean }>();
  // Login -> token kept in memory only and cleared at the start of every refresh.
  private tokens = new Map<string, string | null>();
  // Owner -> login that can push (in memory only, separate from persisted read accounts).
  private mergeAccounts = new Map<string, string>();
  // Lower-cased GitHub owners of configured projects, remembered for 15 minutes.
  private cachedOwners: { owners: Set<string>; at: number } | null = null;
  private knownLogins: string[] = [];
  private activeLogin: string | undefined;
  private accounts: Record<string, string>;

  constructor(opts: PullRequestsOptions) {
    this.store = opts.store;
    this.userDir = opts.userDir;
    this.repoFolderOf = opts.repoFolderOf;
    this.gh = opts.gh ?? runGhAs;
    this.git = opts.git ?? runGit;
    this.now = opts.now ?? Date.now;
    this.wait = opts.wait ?? sleep;
    this.log = opts.log ?? console;
    this.changed = opts.changed;
    this.wake = opts.wake;
    this.accounts = this.readAccounts();
  }

  /** The last answer immediately, without asking GitHub. */
  view(): PullRequestsView {
    const v = this.currentView;
    return {
      rows: v.rows,
      at: v.at,
      asking: v.asking,
      ...(v.trouble ? { trouble: v.trouble } : {}),
    };
  }

  /** Called when the window opens the PRs place; refreshes when the answer is older than 30 s. */
  opened(): Promise<PullRequestsView> {
    return this.refresh();
  }

  start(): void {
    this.stopped = false;
    this.started = true;
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.stopped) return;
      void this.refresh().catch((err: unknown) => {
        this.log.warn(`pull-requests: refresh failed: ${err instanceof Error ? err.message : String(err)}`);
      });
    }, START_DELAY_MS);
    this.timer.unref?.();
  }

  stop(): void {
    this.stopped = true;
    this.started = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  refresh(opts?: { force?: boolean }): Promise<PullRequestsView> {
    if (this.inflight) return this.inflight;
    if (!opts?.force && this.currentView.at > 0 && this.now() - this.currentView.at < FRESH_MS) {
      return Promise.resolve(this.view());
    }
    if (opts?.force) {
      this.unreadable.clear();
      this.cachedOwners = null;
    }

    this.currentView = { ...this.currentView, asking: true };
    this.emit();

    const flight = this.runRefresh().finally(() => {
      if (this.inflight === flight) this.inflight = null;
    });
    this.inflight = flight;
    return flight;
  }

  /** Lower-cased GitHub owners of configured projects (or their immediate sub-repositories); never throws. */
  async projectOwners(): Promise<Set<string>> {
    const now = this.now();
    if (this.cachedOwners && now - this.cachedOwners.at < OWNERS_CACHE_MS) {
      return new Set(this.cachedOwners.owners);
    }
    const owners = new Set<string>();
    const seenFolders = new Set<string>();
    try {
      let products: ReadonlyArray<PrProduct>;
      try {
        products = this.store.listProducts();
      } catch {
        products = [];
      }
      for (const product of products) {
        let folder: string | null;
        try {
          folder = this.repoFolderOf(product.slug);
        } catch {
          continue;
        }
        if (!folder || seenFolders.has(folder)) continue;
        seenFolders.add(folder);
        try {
          const direct = await originRepoOf(this.git, folder);
          if (direct) {
            const owner = ownerOf(direct);
            if (owner) owners.add(owner);
            continue;
          }
          if (hasGitEntry(folder)) continue;
          const subRepos = immediateGitSubfolders(folder, MAX_SUB_FOLDERS);
          const found = await mapLimit(subRepos, CONCURRENCY, async (sub) => {
            try {
              return await originRepoOf(this.git, sub);
            } catch {
              return null;
            }
          });
          for (const repo of found) {
            if (!repo) continue;
            const owner = ownerOf(repo);
            if (owner) owners.add(owner);
          }
        } catch {
          // A failing folder is skipped.
        }
      }
    } catch {
      // Never throws.
    }
    this.cachedOwners = { owners, at: this.now() };
    return new Set(owners);
  }

  /** Ties the PR of a thread's pushed branch right after a run finishes; never throws. */
  async runEnded(item: { id: string; baseBranch?: string | null }, slug: string, folder: string | null): Promise<void> {
    if (!folder) return;
    const expectedFolder = taskFolderName(item.id);
    if (!expectedFolder || path.basename(folder) !== expectedFolder) return;
    try {
      const info = await branchOf(this.git, folder);
      if (!info) return;
      if (item.baseBranch && info.branch === item.baseBranch) return;

      const auth = await this.authFor(info.repo);
      if (!auth) return;
      const found = await prOfBranch(this.gh, auth.token, info.repo, info.branch);
      if (!found) return;

      const dir = this.store.productDir(slug);
      const key = prKey(info.repo, found.number);
      const existing = foldLinks(readPrLinks(dir)).get(key);
      const alreadyExact =
        existing !== undefined
        && existing.mergedAt === undefined
        && existing.closedAt === undefined
        && existing.product === slug
        && existing.thread === item.id
        && existing.head === info.branch
        && TRUST[existing.source] >= TRUST.folder;
      if (!alreadyExact) {
        appendPrLink(dir, {
          repo: info.repo,
          number: found.number,
          url: found.url,
          product: slug,
          thread: item.id,
          head: info.branch,
          source: 'folder',
          at: this.now(),
        });
      }
      await this.refresh({ force: true });
    } catch (err) {
      this.log.warn(`pull-requests: runEnded failed for ${slug}/${item.id}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  /** Re-checks readiness, merges at the observed head commit, and ships/closes the linked thread. */
  async merge(key: { repo: string; number: number; headOid: string }): Promise<PrActionResult> {
    if (!VALID_REPO.test(key.repo) || !Number.isInteger(key.number) || key.number <= 0) {
      return { ok: false, said: 'Not a pull request.' };
    }
    if (typeof key.headOid !== 'string' || !key.headOid.trim()) {
      return { ok: false, said: 'It changed since you looked. Check it again.' };
    }
    const k = prKey(key.repo, key.number);
    if (this.merging.has(k)) {
      return { ok: false, said: 'Already merging.' };
    }
    this.merging.add(k);
    try {
      if (!(await this.ensureLogins())) {
        return { ok: false, said: `This account cannot merge in ${key.repo}.` };
      }

      const read = await this.readLiveForAction(key.repo, key.number);
      if (!read) {
        return { ok: false, said: 'Could not read this pull request from GitHub.' };
      }
      let live = read.live;
      if (live.state === 'OPEN' && live.mergeable === 'UNKNOWN') {
        await this.wait(UNKNOWN_RETRY_MS);
        const again = await viewPr(this.gh, read.token, key.repo, key.number);
        if (again) live = again;
      }
      if (live.state !== 'OPEN') {
        return { ok: false, said: 'It is already merged or closed.' };
      }
      if (!live.headOid) {
        return { ok: false, said: 'GitHub did not say which commit this is. Try again.' };
      }
      if (key.headOid !== live.headOid) {
        return { ok: false, said: 'It changed since you looked. Check it again.' };
      }
      const { group, why } = sortOf(live);
      if (group === 'draft') {
        return { ok: false, said: 'It is still a draft.' };
      }
      if (group !== 'ready') {
        const firstReason = why.length > 0 ? whyWords(why[0], live.base, live.checks.failed) : 'Blocked';
        return { ok: false, said: `Not ready to merge: ${firstReason}.` };
      }

      const push = await this.findPushAccount(key.repo);
      if (!push) {
        return { ok: false, said: `This account cannot merge in ${key.repo}.` };
      }
      const method = mergeMethodFor(push.facts);
      if (!method) {
        return { ok: false, said: 'This repository allows no merge method.' };
      }

      this.setBusy(k, true);
      const res = await mergePr(this.gh, push.token, key.repo, key.number, method, live.headOid);
      if (!res.ok) {
        this.setBusy(k, false);
        await this.refresh({ force: true });
        return res;
      }

      const after = await viewPr(this.gh, push.token, key.repo, key.number);
      this.setBusy(k, false);
      if (after && after.state === 'MERGED') {
        const link = this.linkOf(key.repo, key.number) ?? this.findLinkOnDisk(key.repo, key.number);
        if (link && link.mergedAt === undefined) {
          await this.sawMerged(link, after);
        }
        await this.refresh({ force: true });
        return { ok: true };
      }
      if (after && after.state === 'OPEN') {
        await this.refresh({ force: true });
        return { ok: true, said: 'Queued to merge.' };
      }
      await this.refresh({ force: true });
      return { ok: true };
    } finally {
      this.setBusy(k, false);
      this.merging.delete(k);
    }
  }

  /** Replies on the PR's thread with what blocks the merge and wakes the supervisor to start a turn. */
  async sendBack(key: { repo: string; number: number }): Promise<PrActionResult> {
    if (!VALID_REPO.test(key.repo) || !Number.isInteger(key.number) || key.number <= 0) {
      return { ok: false, said: 'Not a pull request.' };
    }
    const k = prKey(key.repo, key.number);
    if (this.sendingBack.has(k)) {
      return { ok: false, said: 'Already sending.' };
    }
    const row = this.currentView.rows.find((r) => prKey(r.repo, r.number) === k);
    if (!row || !row.thread) {
      return { ok: false, said: 'There is no thread to send this to.' };
    }
    if (!threadCanFix(row.why)) {
      return { ok: false, said: 'Nothing here a thread can fix.' };
    }
    const existing = this.findThread(row.thread.product, row.thread.id);
    if (!existing) {
      return { ok: false, said: 'There is no thread to send this to.' };
    }
    if (!this.store.answerItem) {
      return { ok: false, said: 'This thread cannot take a reply.' };
    }

    this.sendingBack.add(k);
    try {
      if (!(await this.ensureLogins())) {
        return { ok: false, said: 'Could not read this pull request from GitHub.' };
      }
      const read = await this.readLiveForAction(key.repo, key.number);
      if (!read) {
        return { ok: false, said: 'Could not read this pull request from GitHub.' };
      }
      const freshLive = read.live;
      if (freshLive.state !== 'OPEN') {
        return { ok: false, said: 'Nothing here a thread can fix.' };
      }
      const { group, why } = sortOf(freshLive);
      if (group !== 'blocked' || !threadCanFix(why)) {
        return { ok: false, said: 'Nothing here a thread can fix.' };
      }
      if (this.isSentBack(k, freshLive.headOid)) {
        return { ok: false, said: 'Already sent back. The thread is working on it.' };
      }

      const freshRow: PrRow = {
        ...row,
        base: freshLive.base,
        headOid: freshLive.headOid,
        group,
        why,
        failing: [...freshLive.checks.failed],
      };
      const head = freshLive.head || this.linkOf(key.repo, key.number)?.head || '';
      const lang = languageOf([existing.title, existing.body].filter(Boolean).join('\n'));
      const words = sendBackWords(freshRow, head, lang);
      try {
        // Mirror main/ipc.mts zero:answer: answerItem with status 'open' reopens even a done thread, then wake starts the turn.
        await this.store.answerItem(row.thread.product, row.thread.id, { answer: words, typed: words, status: 'open' });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        return { ok: false, said: msg || 'Could not post the reply.' };
      }
      this.sentBack.set(k, { headOid: freshLive.headOid, at: this.now() });
      this.live.set(k, freshLive);
      this.markSentBack(k);
      this.wake?.();
      return { ok: true };
    } finally {
      this.sendingBack.delete(k);
    }
  }

  protected linkOf(repo: string, number: number): PrLink | undefined {
    return this.links.get(prKey(repo, number));
  }

  protected liveOf(repo: string, number: number): PrLive | undefined {
    return this.live.get(prKey(repo, number));
  }

  protected async tokenFor(repo: string): Promise<string | null> {
    const auth = await this.authFor(repo);
    return auth?.token ?? null;
  }

  private async ensureLogins(): Promise<boolean> {
    if (this.knownLogins.length > 0) return true;
    const auth = await ghLogins(this.gh);
    if (auth.trouble) return false;
    this.knownLogins = auth.logins;
    this.activeLogin = auth.active;
    return this.knownLogins.length > 0;
  }

  private async authFor(repo: string): Promise<{ token?: string } | null> {
    if (!(await this.ensureLogins())) return null;
    const owner = ownerOf(repo);
    const order = this.candidateLogins(owner);
    if (order.length === 0) return null;

    const remembered = this.accounts[owner];
    if (remembered && order[0] === remembered) {
      const token = await this.getToken(remembered, this.gh);
      if (token) return { token };
    }
    if (order.length === 1) {
      const token = await this.getToken(order[0], this.gh);
      return token ? { token } : { token: undefined };
    }

    let gotAnyToken = false;
    for (const login of order) {
      const token = await this.getToken(login, this.gh);
      if (!token) continue;
      gotAnyToken = true;
      const facts = await mergeFacts(this.gh, token, repo);
      if (facts) {
        this.rememberAccount(owner, login);
        return { token };
      }
    }
    if (!gotAnyToken) return { token: undefined };
    return null;
  }

  private mergeCandidateLogins(owner: string): string[] {
    const order: string[] = [];
    const add = (login: string | undefined) => {
      if (!login || !this.knownLogins.includes(login) || order.includes(login)) return;
      order.push(login);
    };
    add(this.mergeAccounts.get(owner.toLowerCase()));
    for (const login of this.candidateLogins(owner)) add(login);
    return order;
  }

  private async readLiveForAction(repo: string, number: number): Promise<{ live: PrLive; token?: string } | null> {
    const owner = ownerOf(repo);
    const order = this.candidateLogins(owner);
    let gotAnyToken = false;
    for (const login of order) {
      const token = await this.getToken(login, this.gh);
      if (!token) continue;
      gotAnyToken = true;
      const live = await viewPr(this.gh, token, repo, number);
      if (live) return { live, token };
    }
    if (!gotAnyToken && this.knownLogins.length > 0) {
      const live = await viewPr(this.gh, undefined, repo, number);
      if (live) return { live, token: undefined };
    }
    return null;
  }

  private async findPushAccount(
    repo: string,
  ): Promise<{ token?: string; facts: Awaited<ReturnType<typeof mergeFacts>> & { canPush: true } } | null> {
    const owner = ownerOf(repo);
    const order = this.mergeCandidateLogins(owner);
    let gotAnyToken = false;
    for (const login of order) {
      const token = await this.getToken(login, this.gh);
      if (!token) continue;
      gotAnyToken = true;
      const facts = await mergeFacts(this.gh, token, repo);
      if (facts && facts.canPush) {
        this.mergeAccounts.set(owner, login);
        return { token, facts: facts as NonNullable<typeof facts> & { canPush: true } };
      }
    }
    if (!gotAnyToken && this.knownLogins.length > 0) {
      const facts = await mergeFacts(this.gh, undefined, repo);
      if (facts && facts.canPush) {
        return { token: undefined, facts: facts as NonNullable<typeof facts> & { canPush: true } };
      }
    }
    return null;
  }

  private isSentBack(key: string, headOid: string): boolean {
    const rec = this.sentBack.get(key);
    if (!rec) return false;
    if (this.now() - rec.at >= SENT_BACK_COOLDOWN_MS) {
      this.sentBack.delete(key);
      return false;
    }
    return rec.headOid === headOid;
  }

  private markSentBack(key: string): void {
    let touched = false;
    const rows = this.currentView.rows.map((r) => {
      if (prKey(r.repo, r.number) !== key) return r;
      if (r.busy === 'merging' || r.busy === 'sent-back') return r;
      touched = true;
      return { ...r, busy: 'sent-back' as const };
    });
    if (touched) {
      this.currentView = { ...this.currentView, rows };
      this.emit();
    }
  }

  protected async sawMerged(link: PrLink, live: PrLive): Promise<void> {
    const key = prKey(link.repo, link.number);
    if (link.mergedAt !== undefined || this.links.get(key)?.mergedAt !== undefined) return;
    // Append mergedAt FIRST so a second refresh or concurrent check can never ship the thread twice.
    const mergedAt = (live.mergedAt ? parseDateMs(live.mergedAt) : 0) || this.now();
    const closed: PrLink = { ...link, at: this.now(), mergedAt };
    appendPrLink(this.store.productDir(link.product), closed);
    this.links.set(key, closed);

    // A mention tie only proves the thread named the PR, not that the thread's own work is done.
    if (link.source !== 'agent' && link.source !== 'folder') return;
    const item = this.findThread(link.product, link.thread);
    if (!item) return;
    const labels = Array.isArray(item.labels) ? item.labels.filter((l) => l !== 'ship') : [];
    // Same call shape as main/ship-queue.mts on a successful ship.
    this.store.shipped?.(link.product, link.thread, { sha: live.mergeCommit ?? null, labels });
  }

  private setBusy(key: string, busy: boolean): void {
    const had = this.busyMerging.has(key);
    if (busy === had) return;
    if (busy) this.busyMerging.add(key);
    else this.busyMerging.delete(key);

    let touched = false;
    const rows = this.currentView.rows.map((r) => {
      if (prKey(r.repo, r.number) !== key) return r;
      touched = true;
      if (busy) return { ...r, busy: 'merging' as const };
      const { busy: _cleared, ...rest } = r;
      return rest;
    });
    if (touched) {
      this.currentView = { ...this.currentView, rows };
      this.emit();
    }
  }

  private findThread(product: string, id: string): PrItem | null {
    if (this.store.readItem) {
      try {
        return this.store.readItem(product, id, this.now());
      } catch {
        return null;
      }
    }
    return this.store.listItems(this.now()).find((i) => i.product === product && i.id === id) ?? null;
  }

  private findLinkOnDisk(repo: string, number: number): PrLink | undefined {
    const key = prKey(repo, number);
    const lines: PrLink[] = [];
    for (const product of this.store.listProducts()) {
      try {
        lines.push(...readPrLinks(this.store.productDir(product.slug)));
      } catch { /* skip unreadable product */ }
    }
    lines.sort((a, b) => a.at - b.at);
    return foldLinks(lines).get(key);
  }

  private emit(): void {
    try {
      this.changed?.(this.view());
    } catch (err) {
      this.log.warn(`pull-requests: changed callback failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private accountsPath(): string {
    return path.join(this.userDir, ACCOUNTS_FILE);
  }

  private readAccounts(): Record<string, string> {
    try {
      const raw: unknown = JSON.parse(fs.readFileSync(this.accountsPath(), 'utf8'));
      if (!isRecord(raw) || !isRecord(raw.accounts)) return {};
      const out: Record<string, string> = {};
      for (const [owner, login] of Object.entries(raw.accounts)) {
        if (typeof login === 'string' && login) out[owner.toLowerCase()] = login;
      }
      return out;
    } catch {
      return {};
    }
  }

  private rememberAccount(owner: string, login: string): void {
    const key = owner.toLowerCase();
    if (!key || !login || this.accounts[key] === login) return;
    this.accounts[key] = login;
    const state: AccountsState = { accounts: { ...this.accounts } };
    try {
      fs.mkdirSync(this.userDir, { recursive: true });
      const file = this.accountsPath();
      const tmp = `${file}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, `${JSON.stringify(state, null, 2)}\n`, 'utf8');
      fs.renameSync(tmp, file);
    } catch (err) {
      this.log.warn(`pull-requests: could not save account choice: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  private candidateLogins(owner: string, foundBy?: string): string[] {
    const order: string[] = [];
    const add = (login: string | undefined) => {
      if (!login || !this.knownLogins.includes(login) || order.includes(login)) return;
      order.push(login);
    };
    add(this.accounts[owner.toLowerCase()]);
    add(foundBy);
    add(this.knownLogins.find((l) => l.toLowerCase() === owner.toLowerCase()));
    add(this.activeLogin);
    for (const login of this.knownLogins) add(login);
    return order;
  }

  private async getToken(login: string, gh: RunGh): Promise<string | null> {
    if (this.tokens.has(login)) return this.tokens.get(login) ?? null;
    const token = await ghToken(gh, login);
    this.tokens.set(login, token);
    return token;
  }

  private scheduleNext(): void {
    if (!this.started || this.stopped) return;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    const hasPending = this.currentView.rows.some((r) => r.why.includes('pending'));
    const delay = hasPending
      ? POLL_PENDING_MS
      : this.currentView.rows.length > 0
        ? POLL_ACTIVE_MS
        : POLL_IDLE_MS;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (this.stopped) return;
      void this.refresh().catch((err: unknown) => {
        this.log.warn(`pull-requests: refresh failed: ${err instanceof Error ? err.message : String(err)}`);
      });
    }, delay);
    this.timer.unref?.();
  }

  private finish(view: PullRequestsView): PullRequestsView {
    this.currentView = view;
    this.emit();
    this.scheduleNext();
    return this.view();
  }

  private async runRefresh(): Promise<PullRequestsView> {
    try {
      this.tokens.clear();
      let sawOffline = false;
      let anyNetworkSuccess = false;
      const trackedGh: RunGh = async (args, opts) => {
        const res = await this.gh(args, opts);
        if (res.code === 0) {
          if (args[0] !== 'auth') anyNetworkSuccess = true;
        } else if (looksOffline(res)) {
          sawOffline = true;
        }
        return res;
      };

      const auth = await ghLogins(trackedGh);
      if (auth.trouble === 'no-gh') {
        return this.finish({ rows: [], at: this.now(), asking: false, trouble: 'no-gh' });
      }
      if (auth.trouble === 'signed-out') {
        if (sawOffline) {
          return this.finish({ rows: this.currentView.rows, at: this.now(), asking: false, trouble: 'offline' });
        }
        return this.finish({ rows: [], at: this.now(), asking: false, trouble: 'signed-out' });
      }
      this.knownLogins = auth.logins;
      this.activeLogin = auth.active;

      const products = this.store.listProducts();
      const items = this.store.listItems(this.now());
      const itemsByKey = new Map<string, PrItem>();
      const itemsByProduct = new Map<string, PrItem[]>();
      for (const item of items) {
        itemsByKey.set(`${item.product}/${item.id}`, item);
        const list = itemsByProduct.get(item.product);
        if (list) list.push(item);
        else itemsByProduct.set(item.product, [item]);
      }

      // Fold every product's link log sorted stably by `at`; keep terminal entries.
      const allLines: PrLink[] = [];
      for (const product of products) {
        try {
          allLines.push(...readPrLinks(this.store.productDir(product.slug)));
        } catch (err) {
          this.log.warn(`pull-requests: could not read links for ${product.slug}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      allLines.sort((a, b) => a.at - b.at);
      const foldedLinks = foldLinks(allLines);
      this.links = foldedLinks;

      // Pre-scan title, label and body (never notes/results) for PR URLs.
      const mentions = new Map<string, { item: PrItem; repo: string; number: number; url: string }>();
      for (const item of items) {
        const text = [item.title, item.label, item.body]
          .filter((s): s is string => typeof s === 'string' && s.length > 0)
          .join('\n');
        if (!text) continue;
        for (const parsed of allPrUrls(text)) {
          const key = prKey(parsed.repo, parsed.number);
          const held = mentions.get(key);
          if (!held || betterMention(item, held.item)) {
            mentions.set(key, { item, ...parsed });
          }
        }
      }

      // Collect every PR to ask GitHub about: open links, mentioned URLs, and (filtered) open PRs per login.
      const targets = new Map<string, { repo: string; number: number; foundBy?: string }>();
      for (const [key, link] of foldedLinks) {
        if (link.mergedAt !== undefined || link.closedAt !== undefined) continue;
        targets.set(key, { repo: link.repo, number: link.number });
      }
      for (const [key, mention] of mentions) {
        if (this.endedMentions.has(key)) continue;
        const existingLink = foldedLinks.get(key);
        if (existingLink && (existingLink.mergedAt !== undefined || existingLink.closedAt !== undefined)) continue;
        if (!targets.has(key)) {
          targets.set(key, { repo: mention.repo, number: mention.number });
        }
      }

      const owners = await this.projectOwners();
      const recordSearchHit = (hit: { repo: string; number: number }, login?: string) => {
        const key = prKey(hit.repo, hit.number);
        const existing = targets.get(key);
        if (existing) {
          if (login && !existing.foundBy) existing.foundBy = login;
          return;
        }
        const diskLink = foldedLinks.get(key);
        const isMergedLink = diskLink?.mergedAt !== undefined;
        const hasTieOrMention = !isMergedLink && (diskLink !== undefined || mentions.has(key));
        if (!hasTieOrMention && !owners.has(ownerOf(hit.repo))) return;
        targets.set(
          key,
          login
            ? { repo: hit.repo, number: hit.number, foundBy: login }
            : { repo: hit.repo, number: hit.number },
        );
      };

      let gotAnyToken = false;
      for (const login of this.knownLogins) {
        const token = await this.getToken(login, trackedGh);
        if (!token) continue;
        gotAnyToken = true;
        const mine = await searchMine(trackedGh, token);
        for (const hit of mine) {
          recordSearchHit(hit, login);
        }
      }
      if (!gotAnyToken && this.knownLogins.length > 0) {
        // Older gh without `auth token --user`: run without a token (the active account).
        const mine = await searchMine(trackedGh, undefined);
        for (const hit of mine) {
          recordSearchHit(hit);
        }
      }

      const targetList = [...targets.values()];
      const fetchedList = await mapLimit(targetList, CONCURRENCY, (target) =>
        this.readOnePr(target.repo, target.number, target.foundBy, trackedGh),
      );

      if (sawOffline && !anyNetworkSuccess) {
        return this.finish({ rows: this.currentView.rows, at: this.now(), asking: false, trouble: 'offline' });
      }

      const fetched = new Map<string, PrLive>();
      for (const live of fetchedList) {
        if (live) fetched.set(prKey(live.repo, live.number), live);
      }
      this.live = fetched;

      // Record terminal state changes for linked PRs, reopen closed PRs that are open again,
      // and remember ended mention-only PRs so they are not re-read.
      for (const [key, live] of fetched) {
        const link = this.links.get(key);
        if (!link) {
          if (live.state === 'OPEN') this.endedMentions.delete(key);
          else this.endedMentions.add(key);
          continue;
        }
        if (link.mergedAt !== undefined) continue;
        if (link.closedAt !== undefined) {
          if (live.state === 'OPEN') {
            const reopened: PrLink = {
              repo: live.repo,
              number: live.number,
              url: live.url,
              product: link.product,
              thread: link.thread,
              ...(live.head || link.head ? { head: live.head || link.head } : {}),
              source: link.source,
              at: Math.max(this.now(), link.at + 1),
            };
            appendPrLink(this.store.productDir(link.product), reopened);
            this.links.set(key, reopened);
          } else if (live.state === 'MERGED') {
            await this.sawMerged(link, live);
          }
          continue;
        }
        if (live.state === 'MERGED') {
          await this.sawMerged(link, live);
        } else if (live.state === 'CLOSED') {
          const closedAt = (live.closedAt ? parseDateMs(live.closedAt) : 0) || this.now();
          const closedLink: PrLink = { ...link, at: this.now(), closedAt };
          appendPrLink(this.store.productDir(link.product), closedLink);
          this.links.set(key, closedLink);
        }
      }

      const openLive = [...fetched.values()].filter((p) => p.state === 'OPEN');

      // Tie open PRs that have no folder/agent link yet: folder first (never cross-repository), then mention.
      const needsFolderTie = openLive.some((p) => {
        if (p.isCrossRepository) return false;
        const existing = this.links.get(prKey(p.repo, p.number));
        return !existing || (existing.mergedAt === undefined && existing.closedAt === undefined && TRUST.folder > TRUST[existing.source]);
      });

      if (needsFolderTie) {
        const folderMatches = await this.scanProductFolders(products, itemsByProduct);
        for (const live of openLive) {
          if (live.isCrossRepository) continue;
          const key = prKey(live.repo, live.number);
          const existing = this.links.get(key);
          if (existing && (existing.mergedAt !== undefined || existing.closedAt !== undefined || TRUST.folder <= TRUST[existing.source])) {
            continue;
          }
          const liveRepo = live.repo.toLowerCase();
          const hit = folderMatches.find((m) => m.repo === liveRepo && m.branch === live.head);
          if (!hit) continue;
          const newLink: PrLink = {
            repo: live.repo,
            number: live.number,
            url: live.url,
            product: hit.product,
            thread: hit.thread,
            head: live.head,
            source: 'folder',
            at: this.now(),
          };
          appendPrLink(this.store.productDir(hit.product), newLink);
          this.links.set(key, newLink);
        }
      }

      for (const live of openLive) {
        const key = prKey(live.repo, live.number);
        if (this.links.has(key)) continue;
        const mention = mentions.get(key);
        if (!mention) continue;
        const newLink: PrLink = {
          repo: live.repo,
          number: live.number,
          url: live.url,
          product: mention.item.product,
          thread: mention.item.id,
          ...(live.head ? { head: live.head } : {}),
          source: 'mention',
          at: this.now(),
        };
        appendPrLink(this.store.productDir(mention.item.product), newLink);
        this.links.set(key, newLink);
      }

      const rows: PrRow[] = [];
      for (const live of openLive) {
        const key = prKey(live.repo, live.number);
        const { group, why } = sortOf(live);
        const link = this.links.get(key);
        let thread: PrRow['thread'];
        if (link && link.mergedAt === undefined && link.closedAt === undefined) {
          const item = itemsByKey.get(`${link.product}/${link.thread}`);
          if (item) {
            thread = {
              product: link.product,
              id: item.id,
              title: item.label && item.label.trim() ? item.label : (item.title ?? ''),
              status: item.status ?? '',
              source: link.source,
            };
          }
        }
        const busy: PrRow['busy'] = this.busyMerging.has(key)
          ? 'merging'
          : this.isSentBack(key, live.headOid)
            ? 'sent-back'
            : undefined;
        rows.push({
          repo: live.repo,
          number: live.number,
          url: live.url,
          title: live.title,
          createdAt: live.createdAt,
          base: live.base,
          headOid: live.headOid,
          group,
          why,
          failing: [...live.checks.failed],
          canMerge: group === 'ready',
          canSendBack: Boolean(thread) && threadCanFix(why),
          ...(thread ? { thread } : {}),
          ...(busy ? { busy } : {}),
        });
      }

      rows.sort((a, b) => {
        const groupDiff = GROUP_RANK[a.group] - GROUP_RANK[b.group];
        if (groupDiff !== 0) return groupDiff;
        const timeDiff = parseDateMs(b.createdAt) - parseDateMs(a.createdAt);
        if (timeDiff !== 0) return timeDiff;
        return b.number - a.number;
      });

      return this.finish({ rows, at: this.now(), asking: false });
    } catch (err) {
      this.log.warn(`pull-requests: refresh failed: ${err instanceof Error ? err.message : String(err)}`);
      return this.finish({ rows: this.currentView.rows, at: this.now(), asking: false });
    }
  }

  private noteUnreadable(key: string, repo: string, number: number, detail?: string): void {
    const prev = this.unreadable.get(key);
    const delayMs = prev ? Math.min(prev.delayMs * 2, UNREADABLE_MAX_MS) : UNREADABLE_MIN_MS;
    if (!prev?.warned) {
      this.log.warn(detail ? `pull-requests: failed reading ${repo}#${number}: ${detail}` : `pull-requests: could not read ${repo}#${number}`);
    }
    this.unreadable.set(key, { nextTryAt: this.now() + delayMs, delayMs, warned: true });
  }

  private async readOnePr(
    repo: string,
    number: number,
    foundBy: string | undefined,
    trackedGh: RunGh,
  ): Promise<PrLive | null> {
    const key = prKey(repo, number);
    const backoff = this.unreadable.get(key);
    if (backoff && this.now() < backoff.nextTryAt) return null;

    const owner = ownerOf(repo);
    const order = this.candidateLogins(owner, foundBy);
    let hitOffline = false;
    const probeGh: RunGh = async (args, opts) => {
      const res = await trackedGh(args, opts);
      if (res.code !== 0 && looksOffline(res)) hitOffline = true;
      return res;
    };

    try {
      let triedAnyToken = false;
      for (const login of order) {
        const token = await this.getToken(login, probeGh);
        if (!token) continue;
        triedAnyToken = true;
        const first = await viewPr(probeGh, token, repo, number);
        if (first) {
          this.unreadable.delete(key);
          this.rememberAccount(owner, login);
          if (first.state === 'OPEN' && first.mergeable === 'UNKNOWN') {
            await this.wait(UNKNOWN_RETRY_MS);
            const again = await viewPr(probeGh, token, repo, number);
            return again ?? first;
          }
          return first;
        }
        if (hitOffline) return null;
      }
      if (!triedAnyToken && this.knownLogins.length > 0 && !hitOffline) {
        const first = await viewPr(probeGh, undefined, repo, number);
        if (first) {
          this.unreadable.delete(key);
          if (first.state === 'OPEN' && first.mergeable === 'UNKNOWN') {
            await this.wait(UNKNOWN_RETRY_MS);
            const again = await viewPr(probeGh, undefined, repo, number);
            return again ?? first;
          }
          return first;
        }
      }
      if (!hitOffline) {
        this.noteUnreadable(key, repo, number);
      }
      return null;
    } catch (err) {
      this.noteUnreadable(key, repo, number, err instanceof Error ? err.message : String(err));
      return null;
    }
  }

  private async scanProductFolders(
    products: ReadonlyArray<PrProduct>,
    itemsByProduct: Map<string, PrItem[]>,
  ): Promise<FolderMatch[]> {
    const matches: FolderMatch[] = [];
    for (const product of products) {
      const repoFolder = this.repoFolderOf(product.slug);
      if (!repoFolder) continue;
      const productItems = itemsByProduct.get(product.slug);
      if (!productItems || productItems.length === 0) continue;

      const [worktrees, repo] = await Promise.all([
        foldersOf(this.git, repoFolder),
        originRepoOf(this.git, repoFolder),
      ]);
      if (!repo || worktrees.length === 0) continue;

      const itemByFolder = new Map<string, PrItem>();
      for (const item of productItems) {
        const folderName = taskFolderName(item.id);
        if (folderName) itemByFolder.set(folderName, item);
      }

      const repoLower = repo.toLowerCase();
      for (const wt of worktrees) {
        const item = itemByFolder.get(path.basename(wt.folder));
        if (!item) continue;
        matches.push({ product: product.slug, thread: item.id, repo: repoLower, branch: wt.branch });
      }
    }
    return matches;
  }
}
