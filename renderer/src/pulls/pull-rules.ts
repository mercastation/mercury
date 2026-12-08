// Pure rules for the PRs place: tabs, status mark and wording, repo name,
// row action, setup/trouble wording, and the 3-second merge hold state machine.
import { prKey, whyWords, type PrRow, type PullRequestsView } from '../../../shared/pull-requests.mts';

export type PullTab = 'ready' | 'blocked' | 'draft';

export const PULL_TABS: readonly { id: PullTab; label: string }[] = [
  { id: 'ready', label: 'Ready' },
  { id: 'blocked', label: 'Blocked' },
  { id: 'draft', label: 'Drafts' },
];

/** Rows belonging to one tab, keeping their incoming order. */
export function tabRows(rows: readonly PrRow[], tab: PullTab): PrRow[] {
  return rows.filter((row) => row.group === tab);
}

/** Row count for each tab. */
export function tabCounts(rows: readonly PrRow[]): Record<PullTab, number> {
  const counts: Record<PullTab, number> = { ready: 0, blocked: 0, draft: 0 };
  for (const row of rows) counts[row.group] += 1;
  return counts;
}

/** First tab in display order that has a row, or ready when none do. */
export function openingTab(rows: readonly PrRow[]): PullTab {
  const counts = tabCounts(rows);
  for (const { id } of PULL_TABS) {
    if (counts[id] > 0) return id;
  }
  return 'ready';
}

/** Plain empty-state line for a tab (no trailing full stop). */
export function emptyWords(tab: PullTab): string {
  switch (tab) {
    case 'ready': return 'Nothing ready to merge';
    case 'blocked': return 'Nothing blocked';
    case 'draft': return 'No drafts';
  }
}

export type PullStatusMark = 'need' | 'held' | 'queued' | 'running' | 'scheduled';

export interface PullStatus {
  mark: PullStatusMark;
  word: string;
  why: string | null;
}

/** Status mark, short word, and hover-card reason for a PR row. */
export function statusOf(row: PrRow): PullStatus {
  if (row.busy === 'merging') return { mark: 'running', word: 'Merging', why: null };
  if (row.busy === 'sent-back') return { mark: 'running', word: 'Sent back', why: null };
  if (row.group === 'ready') return { mark: 'need', word: 'Ready', why: null };
  if (row.group === 'draft') return { mark: 'scheduled', word: 'Draft', why: null };
  const why = row.why.length > 0
    ? row.why.map((reason) => whyWords(reason, row.base, row.failing)).join(', ')
    : null;
  switch (row.why[0]) {
    case 'conflict': return { mark: 'held', word: 'Conflict', why };
    case 'checks': return { mark: 'held', word: 'Checks failing', why };
    case 'behind': return { mark: 'held', word: 'Behind', why };
    case 'review': return { mark: 'queued', word: 'Needs review', why };
    case 'rules': return { mark: 'queued', word: 'Blocked', why };
    case 'pending': return { mark: 'running', word: 'Checks running', why };
    default: return { mark: 'queued', word: 'Blocked', why };
  }
}

/** Short repository name after the slash, or the input as-is when there is no slash. */
export function repoName(repo: string): string {
  const slash = repo.indexOf('/');
  return slash === -1 ? repo : repo.slice(slash + 1);
}

export type PrRowAction = 'merge' | 'send-back' | null;

/** The single right-side action button for a row, or null when none applies. */
export function actionOf(row: PrRow): PrRowAction {
  if (row.canMerge) return 'merge';
  if (row.canSendBack) return 'send-back';
  return null;
}

/** Explains why GitHub pull requests could not be read, or null when healthy or offline. */
export function troubleWords(trouble: PullRequestsView['trouble']): string | null {
  switch (trouble) {
    case 'no-gh':
      return "Install GitHub's gh tool to see pull requests";
    case 'signed-out':
      return 'Sign in to gh to see pull requests';
    case 'offline':
      return null;
    default:
      return null;
  }
}

/** How long a merge waits before the page actually calls GitHub, so Z can cancel it. */
export const MERGE_HOLD_MS = 3000;

/** Ordered list of row keys currently waiting out the merge hold (oldest first). */
export type MergeHold = readonly string[];

export const EMPTY_MERGE_HOLD: MergeHold = [];

/** Stable row key matching shared/pull-requests.mts (`owner/name#123`, lowercased repo). */
export function pullRowKey(row: Pick<PrRow, 'repo' | 'number'>): string {
  return prKey(row.repo, row.number);
}

/** Put a row key into the merge hold; no-op when already held. */
export function startMergeHold(hold: MergeHold, key: string): MergeHold {
  if (hold.includes(key)) return hold;
  return [...hold, key];
}

/** Remove a key from the merge hold (or the most recently held key when omitted). */
export function cancelMergeHold(hold: MergeHold, key?: string): MergeHold {
  if (hold.length === 0) return hold;
  if (key === undefined) return hold.slice(0, -1);
  if (!hold.includes(key)) return hold;
  return hold.filter((k) => k !== key);
}

/** True while a row key is waiting inside its merge hold window. */
export function isMergeHeld(hold: MergeHold, key: string): boolean {
  return hold.includes(key);
}
