// Cached single-account plan usage reader (Antigravity, Devin).
// Mirrors ClaudeUsage's staleness, backoff, and joined-refresh rules without profiles.

import type { UsageLimit } from '../shared/usage.mts';
import { STALE_MS } from './claude-usage.mts';

export { STALE_MS };

const AFTER_A_MISS_MS = 30 * 60_000;

export interface PlanFetchResult {
  ok: boolean;
  limits?: UsageLimit[];
  error?: string;
  plan?: string | null;
  account?: string | null;
  signedOut?: boolean;
}

export interface PlanReading {
  limits: UsageLimit[];
  at: number;
  plan?: string | null;
  account?: string | null;
}

export interface PlanUsageResult {
  ok: boolean;
  error?: string;
  signedOut?: boolean;
  reading?: PlanReading | null;
}

export interface PlanAccountReading {
  profile: 'default';
  limits?: UsageLimit[];
  at?: number;
  error?: string | null;
  plan?: string | null;
  account?: string | null;
  signedOut?: boolean;
}

/** One Settings reading for a single-account engine: cached under `staleMs`, else refreshed. */
export async function readPlanAccountUsage(
  reader: Pick<PlanUsage, 'peek' | 'refreshNow'>,
  { refresh = false, now = () => Date.now(), staleMs = STALE_MS }: { refresh?: boolean; now?: () => number; staleMs?: number } = {},
): Promise<PlanAccountReading[]> {
  const last = reader.peek();
  const fresh = !refresh && !!last && now() - last.at < staleMs;
  const result: PlanUsageResult = fresh ? { ok: true, reading: last } : await reader.refreshNow();
  if (result.ok && result.reading) {
    return [{ profile: 'default', ...result.reading }];
  }
  const kept = reader.peek();
  if (!kept && !result.error && !result.signedOut) return [];
  return [{
    ...(kept ?? {}),
    profile: 'default',
    error: result.error ?? null,
    ...(result.signedOut ? { signedOut: true } : {}),
  }];
}

export interface PlanUsageOptions {
  fetch: () => Promise<PlanFetchResult>;
  onChange?: () => void;
  now?: () => number;
  unreadable?: string;
  staleMs?: number;
  missMs?: number;
}

export class PlanUsage {
  declare _fetch: () => Promise<PlanFetchResult>;
  declare _onChange: () => void;
  declare _now: () => number;
  declare _unreadable: string;
  declare _staleMs: number;
  declare _missMs: number;
  declare _last: PlanReading | null;
  declare _pending: Promise<PlanUsageResult> | null;
  declare _generation: number;
  declare _missedUntil: number;

  constructor({
    fetch,
    onChange = () => {},
    now = () => Date.now(),
    unreadable = 'Usage could not be read for this account.',
    staleMs = STALE_MS,
    missMs = AFTER_A_MISS_MS,
  }: PlanUsageOptions) {
    this._fetch = fetch;
    this._onChange = onChange;
    this._now = now;
    this._unreadable = unreadable;
    this._staleMs = staleMs;
    this._missMs = missMs;
    this._last = null;
    this._pending = null;
    this._generation = 0;
    this._missedUntil = 0;
  }

  /** Last cached reading; starts a background refresh if stale and not backed off. */
  read(): PlanReading | null {
    this._maybeRefresh();
    return this.peek();
  }

  /** Last cached reading without starting a refresh. */
  peek(): PlanReading | null {
    if (!this._last) return null;
    return {
      limits: this._last.limits,
      at: this._last.at,
      ...(this._last.plan !== undefined ? { plan: this._last.plan } : {}),
      ...(this._last.account !== undefined ? { account: this._last.account } : {}),
    };
  }

  /** Drop the cached reading and invalidate any in-flight refresh. */
  forget(): void {
    this._generation += 1;
    this._last = null;
    this._missedUntil = 0;
    this._pending = null;
  }

  /** Force a fresh read now, joining any read already in flight. */
  refreshNow(): Promise<PlanUsageResult> {
    this._missedUntil = 0;
    return this._pending ?? this._refresh();
  }

  _maybeRefresh(): void {
    const now = this._now();
    if (this._pending || now < this._missedUntil) return;
    if (this._last && now - this._last.at < this._staleMs) return;
    void this._refresh();
  }

  _refresh(): Promise<PlanUsageResult> {
    const generation = this._generation;
    const pending = (async (): Promise<PlanUsageResult> => {
      let res: PlanFetchResult;
      try {
        res = await this._fetch();
      } catch {
        res = { ok: false, error: this._unreadable };
      }
      if (generation !== this._generation) {
        return { ok: false, error: this._unreadable };
      }
      this._pending = null;
      const limits = res.ok && Array.isArray(res.limits) ? res.limits : [];
      if (!limits.length) {
        this._missedUntil = this._now() + this._missMs;
        if (res.signedOut) {
          const had = this._last !== null;
          this._last = null;
          if (had) this._onChange();
        }
        return {
          ok: false,
          error: res.error || this._unreadable,
          ...(res.signedOut ? { signedOut: true } : {}),
        };
      }
      this._last = {
        limits,
        at: this._now(),
        ...(res.plan !== undefined ? { plan: res.plan } : {}),
        ...(res.account !== undefined ? { account: res.account } : {}),
      };
      this._missedUntil = 0;
      this._onChange();
      return { ok: true, reading: this.peek() };
    })();
    this._pending = pending;
    return pending;
  }
}
