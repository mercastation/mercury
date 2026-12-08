// Pure rules for the PRs place: grouping, status wording, row action,
// setup/trouble wording, and the 3-second merge hold state machine.
import { prKey, whyWords, type PrGroup, type PrRow, type PullRequestsView } from '../../../shared/pull-requests.mts';

export interface PrSection {
  group: PrGroup;
  label: string;
  rows: PrRow[];
}

const SECTION_ORDER: readonly { group: PrGroup; label: string }[] = [
  { group: 'ready', label: 'Ready to merge' },
  { group: 'blocked', label: 'Blocked' },
  { group: 'draft', label: 'Drafts' },
];

/** Groups pull request rows into Ready to merge, Blocked, and Drafts, omitting empty sections. */
export function sectionsOf(rows: readonly PrRow[]): PrSection[] {
  const sections: PrSection[] = [];
  for (const { group, label } of SECTION_ORDER) {
    const groupRows = rows.filter((row) => row.group === group);
    if (groupRows.length > 0) sections.push({ group, label, rows: groupRows });
  }
  return sections;
}

/** Plain status text for a PR row's Status cell: empty under Ready to merge and Drafts, reason under Blocked. */
export function statusWords(row: PrRow): string {
  if (row.group !== 'blocked') return '';
  const primary = row.why[0];
  return primary ? whyWords(primary, row.base, row.failing) : 'Blocked';
}

export type PrRowAction = 'merge' | 'send-back' | null;

/** The single right-side action button for a row, or null when none applies. */
export function actionOf(row: PrRow): PrRowAction {
  if (row.canMerge) return 'merge';
  if (row.canSendBack) return 'send-back';
  return null;
}

export interface TroubleMessage {
  words: string;
  action?: { label: string; link: string };
}

/** Explains why GitHub pull requests could not be read, or null when healthy. */
export function troubleWords(trouble: PullRequestsView['trouble']): TroubleMessage | null {
  switch (trouble) {
    case 'no-gh':
      return {
        words: "Mercury reads pull requests through GitHub's gh tool, which isn't installed.",
        action: { label: 'Install gh', link: 'https://cli.github.com' },
      };
    case 'signed-out':
      return {
        words: 'gh is signed out. Run gh auth login in a terminal, then come back.',
      };
    case 'offline':
      return {
        words: 'Offline. Showing the last reading.',
      };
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
