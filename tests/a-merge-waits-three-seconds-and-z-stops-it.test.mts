// A MERGE WAITS THREE SECONDS AND Z STOPS IT.
//
// A merge on GitHub cannot be undone once sent, so pressing Merge holds the
// row for MERGE_HOLD_MS (3000 ms) and only calls api.mergePullRequest after
// that timer finishes; Z (or clicking Undo on the toast) cancels the timer
// and clears the hold before any bridge call is made.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  EMPTY_MERGE_HOLD,
  MERGE_HOLD_MS,
  cancelMergeHold,
  isMergeHeld,
  pullRowKey,
  startMergeHold,
  type MergeHold,
} from '../renderer/src/pulls/pull-rules.ts';

describe('the 3-second merge hold', () => {
  beforeEach(() => { vi.useFakeTimers(); });
  afterEach(() => { vi.useRealTimers(); });

  it('waits 3000 ms before calling the bridge and cancels cleanly before expiry', () => {
    const bridge = vi.fn();
    let held: MergeHold = EMPTY_MERGE_HOLD;
    const key = pullRowKey({ repo: 'acme/shop', number: 42 });

    // Start the hold.
    held = startMergeHold(held, key);
    expect(isMergeHeld(held, key)).toBe(true);
    const timer = setTimeout(() => {
      bridge(key);
      held = cancelMergeHold(held, key);
    }, MERGE_HOLD_MS);

    // 2999 ms later: still held, no bridge call yet.
    vi.advanceTimersByTime(MERGE_HOLD_MS - 1);
    expect(bridge).not.toHaveBeenCalled();
    expect(isMergeHeld(held, key)).toBe(true);

    // Cancel via Z before the window closes.
    clearTimeout(timer);
    held = cancelMergeHold(held);
    expect(isMergeHeld(held, key)).toBe(false);

    // Even after waiting past 3 seconds, the bridge is never called.
    vi.advanceTimersByTime(MERGE_HOLD_MS * 2);
    expect(bridge).not.toHaveBeenCalled();
  });

  it('calls the bridge once the full 3000 ms elapses without cancellation', () => {
    const bridge = vi.fn();
    let held: MergeHold = EMPTY_MERGE_HOLD;
    const key = pullRowKey({ repo: 'acme/shop', number: 99 });

    held = startMergeHold(held, key);
    setTimeout(() => {
      bridge(key);
      held = cancelMergeHold(held, key);
    }, MERGE_HOLD_MS);

    vi.advanceTimersByTime(MERGE_HOLD_MS - 1);
    expect(bridge).not.toHaveBeenCalled();

    vi.advanceTimersByTime(1);
    expect(bridge).toHaveBeenCalledTimes(1);
    expect(bridge).toHaveBeenCalledWith('acme/shop#99');
    expect(isMergeHeld(held, key)).toBe(false);
  });
});

describe('App.tsx merge hold wiring', () => {
  const appSource = readFileSync(new URL('../renderer/src/App.tsx', import.meta.url), 'utf8');

  it('calls api.mergePullRequest only inside the MERGE_HOLD_MS timer callback', () => {
    const mergeCalls = [...appSource.matchAll(/api\.mergePullRequest\(/g)];
    expect(mergeCalls).toHaveLength(1);
    const blockStart = appSource.indexOf('const mergePull = useCallback');
    const blockEnd = appSource.indexOf('const sendPullBack = useCallback');
    expect(blockStart).toBeGreaterThan(-1);
    expect(blockEnd).toBeGreaterThan(blockStart);
    const block = appSource.slice(blockStart, blockEnd);

    expect(block).toContain('startMergeHold');
    expect(block).toContain('SAYS_UNDO');
    const timerIdx = block.indexOf('setTimeout(() => {');
    const callIdx = block.indexOf('api.mergePullRequest(');
    expect(timerIdx).toBeGreaterThan(-1);
    expect(callIdx).toBeGreaterThan(timerIdx);
    expect(block).toContain('api.mergePullRequest({ repo: row.repo, number: row.number, headOid: row.headOid })');
    expect(block).toContain('}, MERGE_HOLD_MS);');
  });

  it('cancels a held merge at the top of undo() so Z and the toast Undo both stop it', () => {
    const undoStart = appSource.indexOf('const undo = useCallback(async () => {');
    const pendingIdx = appSource.indexOf('const pending = pendingRef.current;', undoStart);
    const topOfUndo = appSource.slice(undoStart, pendingIdx);
    expect(topOfUndo).toContain('if (cancelMerge()) return');
  });
});
