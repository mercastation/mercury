// Antigravity quota from `agy usage --json`.

import type { UsageLimit } from './usage.mts';

type Rec = Record<string, unknown>;

export const ANTIGRAVITY_USAGE_UNREADABLE =
  "Antigravity didn't report usage for this account. Check that agy is signed in.";

const plain = (value: unknown): value is Rec =>
  !!value && typeof value === 'object' && !Array.isArray(value);

// Matches shared/codex-usage.mts: anything short of 100% draws at most 99, so
// 100 always means the window is spent.
function drawnPercent(percent: number): number {
  const inRange = Math.max(0, Math.min(100, percent));
  if (inRange >= 100) return 100;
  return Math.min(99, Math.round(inRange));
}

function poolWord(groupName: unknown): string {
  if (typeof groupName !== 'string') return '';
  return groupName.trim().replace(/\s+models$/i, '').trim();
}

function parseResetMs(value: unknown): number | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

const SPAN_ORDER: Record<UsageLimit['span'], number> = { session: 0, week: 1 };

export function antigravityLimits(payload: unknown): UsageLimit[] {
  let root: unknown = payload;
  if (typeof root === 'string') {
    try { root = JSON.parse(root); } catch { return []; }
  }
  if (!plain(root) || root.status !== 'SUCCESS') return [];
  const command = root.command;
  if (!plain(command)) return [];
  if (command.name !== undefined && command.name !== 'usage') return [];
  const data = command.data;
  if (!plain(data) || !Array.isArray(data.groups)) return [];

  const out: UsageLimit[] = [];
  let groupIndex = 0;

  for (const group of data.groups) {
    if (!plain(group) || !Array.isArray(group.buckets)) continue;
    const pool = poolWord(group.name);
    // A later pool is named by its first word ("Claude and GPT" is "Claude"),
    // as Claude Code's tile says Fable: the tile's word column is 56px.
    const qualifier = groupIndex === 0 ? null : (pool.split(/\s+/)[0] || `Other ${groupIndex}`);
    const limits: UsageLimit[] = [];

    for (const bucket of group.buckets) {
      if (!plain(bucket)) continue;
      let span: UsageLimit['span'];
      let prefix: string;
      if (bucket.window === '5h') {
        span = 'session';
        prefix = 'This session';
      } else if (bucket.window === 'weekly') {
        span = 'week';
        prefix = 'This week';
      } else {
        continue;
      }

      const remaining = bucket.remaining_fraction;
      if (typeof remaining !== 'number' || !Number.isFinite(remaining)) continue;

      limits.push({
        span,
        qualifier,
        name: pool ? `${prefix}, ${pool}` : prefix,
        percent: drawnPercent((1 - remaining) * 100),
        resetsText: null,
        resetsOn: null,
        resetsAt: parseResetMs(bucket.reset_time),
        zone: null,
      });
    }

    if (!limits.length) continue;
    // Five-hour window first, matching shared/usage.mts panel order.
    limits.sort((a, b) => SPAN_ORDER[a.span] - SPAN_ORDER[b.span]);
    out.push(...limits);
    groupIndex += 1;
  }

  return out;
}
