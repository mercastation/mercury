// A PLAN USAGE READER READS ONLY WHEN ASKED, BACKS OFF ON A MISS, AND KEEPS OLD `at`.
//
// Antigravity (`agy usage --json`, ~2.8s) and Devin (network POST) share the
// same cache policy as ClaudeUsage without multi-profile switching. Snapshots
// must never block on a refresh, `peek` must never trigger a read, concurrent
// reads join one in-flight call, failures back off for 30 minutes, and a failed
// refresh never overwrites the previous reading's timestamp.

import { describe, expect, it, vi } from 'vitest';
import type { UsageLimit } from '../shared/usage.mts';
import { PlanUsage, STALE_MS } from '../main/plan-usage.mts';
import type { PlanFetchResult } from '../main/plan-usage.mts';

const SAMPLE_LIMITS: UsageLimit[] = [
  {
    span: 'session',
    qualifier: null,
    name: 'This session, Gemini',
    percent: 40,
    resetsText: null,
    resetsOn: null,
    resetsAt: 1_800_000_000_000,
    zone: null,
  },
];

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

describe('PlanUsage cache policy', () => {
  it('never starts a read on peek', () => {
    const fetch = vi.fn(async (): Promise<PlanFetchResult> => ({ ok: true, limits: SAMPLE_LIMITS }));
    const reader = new PlanUsage({ fetch });
    expect(reader.peek()).toBeNull();
    expect(reader.peek()).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('starts exactly one read when stale, joins concurrent refreshNow, and calls onChange on success', async () => {
    let clock = 1_000_000;
    const onChange = vi.fn();
    const pending = deferred<PlanFetchResult>();
    const fetch = vi.fn(() => pending.promise);

    const reader = new PlanUsage({ fetch, onChange, now: () => clock });

    // First read returns null immediately and starts one background fetch.
    expect(reader.read()).toBeNull();
    expect(reader.read()).toBeNull();
    expect(fetch).toHaveBeenCalledTimes(1);

    // refreshNow joins the in-flight read rather than starting a second one.
    const joined = reader.refreshNow();
    expect(fetch).toHaveBeenCalledTimes(1);

    clock += 2_000;
    pending.resolve({ ok: true, limits: SAMPLE_LIMITS, plan: 'Pro', account: 'Test Person' });
    const result = await joined;

    expect(result.ok).toBe(true);
    expect(result.reading).toEqual({
      limits: SAMPLE_LIMITS,
      at: 1_002_000,
      plan: 'Pro',
      account: 'Test Person',
    });
    expect(onChange).toHaveBeenCalledTimes(1);

    // Within STALE_MS, read() serves the cache and starts no new fetch.
    clock += STALE_MS - 1;
    expect(reader.read()?.at).toBe(1_002_000);
    expect(fetch).toHaveBeenCalledTimes(1);

    // Once stale, read() starts a new fetch while returning the cached reading immediately.
    const second = deferred<PlanFetchResult>();
    fetch.mockImplementationOnce(() => second.promise);
    clock += 1;
    expect(reader.read()?.at).toBe(1_002_000);
    expect(fetch).toHaveBeenCalledTimes(2);
    second.resolve({ ok: true, limits: SAMPLE_LIMITS });
    await second.promise;
    await Promise.resolve();
    expect(onChange).toHaveBeenCalledTimes(2);
  });

  it('backs off for 30 minutes after a miss and keeps the old `at` on failure', async () => {
    let clock = 1_000_000;
    const onChange = vi.fn();
    const fetch = vi.fn<() => Promise<PlanFetchResult>>()
      .mockResolvedValueOnce({ ok: true, limits: SAMPLE_LIMITS })
      .mockResolvedValueOnce({ ok: false, error: 'server down' })
      .mockResolvedValueOnce({ ok: true, limits: SAMPLE_LIMITS });

    const reader = new PlanUsage({ fetch, onChange, now: () => clock });

    const first = await reader.refreshNow();
    expect(first.ok).toBe(true);
    expect(reader.peek()?.at).toBe(1_000_000);
    expect(onChange).toHaveBeenCalledTimes(1);

    // Advance past STALE_MS so the next read triggers a refresh that fails.
    clock += STALE_MS + 1000;
    const failed = await reader.refreshNow();
    expect(failed).toEqual({ ok: false, error: 'server down' });
    expect(reader.peek()?.at).toBe(1_000_000);
    expect(onChange).toHaveBeenCalledTimes(1);

    // Inside the 30-minute backoff, read() does not fetch again.
    clock += 29 * 60_000;
    expect(reader.read()?.at).toBe(1_000_000);
    expect(fetch).toHaveBeenCalledTimes(2);

    // Past 30 minutes, read() tries again.
    clock += 2 * 60_000;
    reader.read();
    expect(fetch).toHaveBeenCalledTimes(3);
  });

  it('drops cached state on forget and ignores an older in-flight read', async () => {
    let clock = 1_000_000;
    const onChange = vi.fn();
    const first = deferred<PlanFetchResult>();
    const fetch = vi.fn(() => first.promise);

    const reader = new PlanUsage({ fetch, onChange, now: () => clock });
    const req = reader.refreshNow();
    reader.forget();

    first.resolve({ ok: true, limits: SAMPLE_LIMITS });
    const res = await req;
    expect(res.ok).toBe(false);
    expect(reader.peek()).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it('drops the cached reading and notifies onChange when a refresh reports signedOut', async () => {
    let clock = 1_000_000;
    const onChange = vi.fn();
    const fetch = vi.fn<() => Promise<PlanFetchResult>>()
      .mockResolvedValueOnce({ ok: true, limits: SAMPLE_LIMITS })
      .mockResolvedValueOnce({ ok: false, error: 'signed out', signedOut: true })
      .mockResolvedValueOnce({ ok: false, error: 'signed out', signedOut: true });

    const reader = new PlanUsage({ fetch, onChange, now: () => clock });
    await reader.refreshNow();
    expect(reader.peek()?.limits).toEqual(SAMPLE_LIMITS);
    expect(onChange).toHaveBeenCalledTimes(1);

    clock += STALE_MS + 1000;
    const signedOut = await reader.refreshNow();
    expect(signedOut).toEqual({ ok: false, error: 'signed out', signedOut: true });
    expect(reader.peek()).toBeNull();
    expect(onChange).toHaveBeenCalledTimes(2);

    // Repeating signedOut when already empty does not trigger a redundant onChange.
    await reader.refreshNow();
    expect(onChange).toHaveBeenCalledTimes(2);
  });
});
