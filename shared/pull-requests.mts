// PULL REQUESTS: pure types and rules shared by the main process and the window.
//
// Each project keeps its thread-to-PR links in an append-only log beside its
// demands (pull-requests.jsonl), folded in file order so a thread can carry
// more than one PR without touching the work-item schema. Live GitHub state
// stays in memory only.
//
// Pure (no Node imports), for the main process and the renderer alike.

export type PrSource = 'agent' | 'folder' | 'mention';

export interface PrLink {            // one line of pull-requests.jsonl
  repo: string;                      // 'owner/name'
  number: number;
  url: string;                       // https://github.com/owner/name/pull/N
  product: string;                   // project slug
  thread: string;                    // thread (work item) id
  head?: string;                     // head branch when known
  source: PrSource;
  at: number;                        // ms
  mergedAt?: number;
  closedAt?: number;                 // closed without merging
}

export type PrGroup = 'ready' | 'blocked' | 'draft';
export type PrWhy = 'conflict' | 'checks' | 'behind' | 'review' | 'rules' | 'pending';

export interface PrLive {            // what GitHub says now; kept in memory only
  repo: string; number: number; url: string; title: string;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  isDraft: boolean;
  isCrossRepository?: boolean;
  mergeable: 'MERGEABLE' | 'CONFLICTING' | 'UNKNOWN';
  mergeStateStatus: string;          // GitHub's word: CLEAN, DIRTY, BEHIND, BLOCKED, UNSTABLE, HAS_HOOKS, DRAFT, UNKNOWN
  checks: { failed: string[]; pending: number; passed: number };
  reviewDecision: '' | 'APPROVED' | 'CHANGES_REQUESTED' | 'REVIEW_REQUIRED';
  base: string; head: string; headOid: string;
  createdAt: string; updatedAt: string;
  mergedAt?: string; closedAt?: string; mergeCommit?: string;
}

export interface PrRow {             // what the window draws
  repo: string; number: number; url: string; title: string; createdAt: string; base: string;
  headOid: string;
  group: PrGroup; why: PrWhy[]; failing: string[];
  canMerge: boolean; canSendBack: boolean;
  thread?: { product: string; id: string; title: string; status: string; source: PrSource };
  busy?: 'merging' | 'sent-back';
}

export interface PullRequestsView { rows: PrRow[]; at: number; asking: boolean; trouble?: 'no-gh' | 'signed-out' | 'offline' }
export interface PrActionResult { ok: boolean; said?: string }
export interface MergeFacts { squash: boolean; merge: boolean; rebase: boolean; preferred?: 'SQUASH' | 'MERGE' | 'REBASE' }

/** Higher wins when two sources disagree about which thread owns a PR. */
export const TRUST: Record<PrSource, number> = {
  mention: 1,
  folder: 2,
  agent: 3,
};

export interface ParsedPrUrl {
  repo: string;
  number: number;
  url: string;
}

// Only github.com pull requests; stop cleanly before suffixes like /files,
// ?w=1, #issuecomment-1, or trailing punctuation such as "." and ")".
const PR_URL_PATTERN = /(?<![A-Za-z0-9_])https:\/\/github\.com\/([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)\/pull\/(\d+)(?![0-9A-Za-z_-])/g;

function toParsedPr(owner: string, name: string, numStr: string): ParsedPrUrl | null {
  if (owner === '.' || owner === '..' || name === '.' || name === '..') return null;
  const number = Number(numStr);
  if (!Number.isSafeInteger(number) || number <= 0) return null;
  const repo = `${owner}/${name}`;
  return { repo, number, url: `https://github.com/${repo}/pull/${number}` };
}

export function prKey(repo: string, number: number): string {
  return `${repo.toLowerCase()}#${number}`;
}

export function parsePrUrl(text: string): ParsedPrUrl | null {
  if (!text) return null;
  const re = new RegExp(PR_URL_PATTERN.source, 'g');
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const parsed = toParsedPr(match[1], match[2], match[3]);
    if (parsed) return parsed;
  }
  return null;
}

export function allPrUrls(text: string): ParsedPrUrl[] {
  if (!text) return [];
  const re = new RegExp(PR_URL_PATTERN.source, 'g');
  const seen = new Set<string>();
  const out: ParsedPrUrl[] = [];
  let match: RegExpExecArray | null;
  while ((match = re.exec(text)) !== null) {
    const parsed = toParsedPr(match[1], match[2], match[3]);
    if (!parsed) continue;
    const key = prKey(parsed.repo, parsed.number);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(parsed);
  }
  return out;
}

/**
 * Folds pull-requests.jsonl lines sorted stably by `at` into the current link per PR.
 * Only `mergedAt` is final; after `closedAt`, a later line with a greater `at` and no
 * `closedAt` ties a reopened PR again.
 */
export function foldLinks(lines: PrLink[]): Map<string, PrLink> {
  const ordered = [...lines].sort((a, b) => a.at - b.at);
  const folded = new Map<string, PrLink>();
  for (const line of ordered) {
    const key = prKey(line.repo, line.number);
    const prev = folded.get(key);
    if (!prev) {
      folded.set(key, { ...line });
      continue;
    }
    if (prev.mergedAt !== undefined) continue;
    if (prev.closedAt !== undefined) {
      if (line.closedAt === undefined && line.mergedAt === undefined && line.at > prev.at) {
        folded.set(key, { ...line });
      }
      continue;
    }

    if (prev.product === line.product && prev.thread === line.thread) {
      // Same thread: newer fields win, while keeping whichever source is stronger.
      const source = TRUST[line.source] >= TRUST[prev.source] ? line.source : prev.source;
      const merged: PrLink = {
        ...prev,
        repo: line.repo,
        number: line.number,
        url: line.url,
        product: line.product,
        thread: line.thread,
        source,
        at: line.at,
      };
      if (line.head !== undefined) merged.head = line.head;
      if (line.mergedAt !== undefined) merged.mergedAt = line.mergedAt;
      if (line.closedAt !== undefined) merged.closedAt = line.closedAt;
      folded.set(key, merged);
      continue;
    }

    // Different thread: a weaker source can never steal a PR from a stronger one.
    if (TRUST[line.source] >= TRUST[prev.source]) {
      folded.set(key, { ...line });
    }
  }
  return folded;
}

/** Places a live PR into ready, blocked or draft, with its reasons in display order. */
export function sortOf(live: PrLive): { group: PrGroup; why: PrWhy[] } {
  if (live.isDraft) return { group: 'draft', why: [] };
  const why: PrWhy[] = [];
  if (live.mergeable === 'CONFLICTING' || live.mergeStateStatus === 'DIRTY') {
    why.push('conflict');
  }
  if (live.checks.failed.length > 0) {
    why.push('checks');
  }
  if (live.mergeStateStatus === 'BEHIND') {
    why.push('behind');
  }
  if (live.reviewDecision === 'CHANGES_REQUESTED' || live.reviewDecision === 'REVIEW_REQUIRED') {
    why.push('review');
  }
  // GitHub reports BLOCKED for reviews too, so branch rules only show when nothing else explains it.
  if (live.mergeStateStatus === 'BLOCKED' && why.length === 0) {
    why.push('rules');
  }
  if (
    live.checks.pending > 0
    || (why.length === 0 && (live.mergeable === 'UNKNOWN' || (live.mergeStateStatus !== 'CLEAN' && live.mergeStateStatus !== 'HAS_HOOKS')))
  ) {
    why.push('pending');
  }
  return { group: why.length > 0 ? 'blocked' : 'ready', why };
}

/** True when a thread can actually fix what blocks the PR; waiting on people or CI is not its to fix. */
export function threadCanFix(why: PrWhy[]): boolean {
  return why.some((w) => w === 'conflict' || w === 'checks' || w === 'behind');
}

export function whyWords(why: PrWhy, base: string, failing: string[]): string {
  switch (why) {
    case 'conflict': return `Conflicts with ${base}`;
    case 'checks': return failing.length === 1 && failing[0] ? `${failing[0]} is failing` : 'Checks failing';
    case 'behind': return `Behind ${base}`;
    case 'review': return 'Waiting on review';
    case 'rules': return 'Blocked by branch rules';
    case 'pending': return 'Checks running';
  }
}

export function mergeMethodFor(f: MergeFacts): 'squash' | 'merge' | 'rebase' | null {
  if (f.preferred === 'SQUASH' && f.squash) return 'squash';
  if (f.preferred === 'MERGE' && f.merge) return 'merge';
  if (f.preferred === 'REBASE' && f.rebase) return 'rebase';
  if (f.squash) return 'squash';
  if (f.merge) return 'merge';
  if (f.rebase) return 'rebase';
  return null;
}
