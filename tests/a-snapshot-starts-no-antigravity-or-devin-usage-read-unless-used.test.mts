// A SNAPSHOT STARTS NO ANTIGRAVITY OR DEVIN USAGE READ UNLESS USED.
//
// Antigravity (`agy usage --json`, ~2.8s) and Devin (`GetUserStatus`) must not
// run on every snapshot when the corner is Claude Code and model roles are off.
// When either engine is in use (corner or enabled role), the snapshot reads it
// in the background and lists it in `usageByEngine` with Devin last. Settings
// reaches both through `zero:account-usage` and `zero:refresh-usage`.

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { registerIpc } from '../main/ipc.mts';
import { PlanUsage, STALE_MS, readPlanAccountUsage } from '../main/plan-usage.mts';
import type { PlanFetchResult } from '../main/plan-usage.mts';
import { broadcastingWindow, collectingIpcMain, nodeHost } from '../main/serve.mts';
import { Store } from '../main/store.mts';
import { Supervisor } from '../main/supervisor.mts';
import { harnessDefinition } from '../shared/harness-definitions.mts';
import { defaultModelRoles, roleEnginesInUse } from '../shared/model-roles.mts';
import { DEVIN_SIGNED_OUT } from '../shared/devin-usage.mts';
import type { UsageLimit } from '../shared/usage.mts';

const AGY_LIMITS: UsageLimit[] = [
  {
    span: 'session',
    qualifier: null,
    name: 'This session, Gemini',
    percent: 57,
    resetsText: null,
    resetsOn: null,
    resetsAt: 1_900_000_000_000,
    zone: null,
  },
];

const DEVIN_LIMITS: UsageLimit[] = [
  {
    span: 'window' as UsageLimit['span'],
    qualifier: null,
    name: 'Today',
    percent: 2,
    resetsText: null,
    resetsOn: null,
    resetsAt: 1_900_000_000_000,
    zone: null,
  },
];

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-usage-ipc-')); });
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('roleEnginesInUse', () => {
  it('returns empty when roles are off or unset, and enabled engines when on', () => {
    expect([...roleEnginesInUse(undefined)]).toEqual([]);
    expect([...roleEnginesInUse(defaultModelRoles())]).toEqual([]);

    const on = defaultModelRoles();
    on.enabled = true;
    expect([...roleEnginesInUse(on)].sort()).toEqual(['antigravity', 'claude', 'devin']);

    on.roles.implementer.enabled = false;
    expect([...roleEnginesInUse(on)].sort()).toEqual(['claude', 'devin']);
  });
});

describe('readPlanAccountUsage', () => {
  it('uses fresh cache under STALE_MS and refreshes when stale or forced', async () => {
    let clock = 1_000_000;
    const fetch = vi.fn(async (): Promise<PlanFetchResult> => ({
      ok: true,
      limits: DEVIN_LIMITS,
      plan: 'Pro',
      account: 'Test Person',
    }));
    const reader = new PlanUsage({ fetch, now: () => clock });

    const first = await readPlanAccountUsage(reader, { now: () => clock });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(first).toEqual([{
      profile: 'default',
      limits: DEVIN_LIMITS,
      at: 1_000_000,
      plan: 'Pro',
      account: 'Test Person',
    }]);

    clock += STALE_MS - 1;
    const cached = await readPlanAccountUsage(reader, { now: () => clock });
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(cached).toEqual(first);

    const forced = await readPlanAccountUsage(reader, { refresh: true, now: () => clock });
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(forced[0].at).toBe(clock);
  });

  it('keeps prior reading alongside error on failure, and returns empty only with neither', async () => {
    const reader = new PlanUsage({
      fetch: async () => ({ ok: false, error: DEVIN_SIGNED_OUT, signedOut: true }),
    });
    expect(await readPlanAccountUsage(reader)).toEqual([{
      profile: 'default',
      error: DEVIN_SIGNED_OUT,
      signedOut: true,
    }]);

    const empty = await readPlanAccountUsage({
      peek: () => null,
      refreshNow: async () => ({ ok: false }),
    });
    expect(empty).toEqual([]);
  });
});

describe('main/ipc.mts wiring for Antigravity and Devin usage', () => {
  function boot({
    workspace = 'claude',
    choices = [{ id: 'claude', label: 'Claude Code' }],
    modelRoles = undefined as unknown,
    antigravitySignedIn = undefined as boolean | undefined,
    agyFetch = vi.fn(async (): Promise<PlanFetchResult> => ({ ok: true, limits: AGY_LIMITS })),
    devinFetch = vi.fn(async (): Promise<PlanFetchResult> => ({ ok: true, limits: DEVIN_LIMITS, plan: 'Pro', account: 'Test Person' })),
  } = {}) {
    vi.spyOn(fs, 'watch').mockReturnValue({ close() {} } as unknown as fs.FSWatcher);
    const store = new Store({ storeRoot: dir });
    store.listItems = vi.fn(() => []);
    store.listProducts = vi.fn(() => []);
    const supervisor = new Supervisor({ storeRoot: dir, maxConcurrentSessions: 1 }, store, dir);
    supervisor.wake = vi.fn();
    supervisor.engineFacts = vi.fn(() => ({ workspace, choices, byItem: {} })) as unknown as Supervisor['engineFacts'];
    supervisor.codexUsage = vi.fn(() => null);
    supervisor.refreshCodexUsage = vi.fn(() => null);
    supervisor.askCodexUsage = vi.fn(async () => null);

    const agyUsage = new PlanUsage({ fetch: agyFetch });
    const devinUsage = new PlanUsage({ fetch: devinFetch });
    const ipcMain = collectingIpcMain();
    const win = broadcastingWindow();
    const config = {
      storeRoot: dir,
      accountRoot: dir,
      home: dir,
      modelRoles,
      antigravitySignedIn,
    };
    registerIpc({
      store,
      supervisor,
      config,
      window: win,
      host: { ...nodeHost(), ipcMain },
      agyUsage,
      devinUsage,
    });
    const event = { sender: win.webContents, senderFrame: null };
    return {
      agyFetch,
      devinFetch,
      agyUsage,
      devinUsage,
      supervisor,
      snapshot: () => ipcMain.handlers.get('zero:snapshot')!(event, {}),
      accountUsage: (p: { engine?: string; refresh?: boolean }) => ipcMain.handlers.get('zero:account-usage')!(event, p),
      refreshUsage: (p: { engine?: string; ask?: boolean }) => ipcMain.handlers.get('zero:refresh-usage')!(event, p),
    };
  }

  it('starts neither agy nor Devin reads when the corner is Claude and roles are off', () => {
    const app = boot();
    const snap = app.snapshot() as { usageByEngine: Array<{ engine: string }> };
    expect(app.agyFetch).not.toHaveBeenCalled();
    expect(app.devinFetch).not.toHaveBeenCalled();
    expect(snap.usageByEngine.map((u) => u.engine)).not.toContain('antigravity');
    expect(snap.usageByEngine.map((u) => u.engine)).not.toContain('devin');
  });

  it('reads role-only Antigravity and Devin when roles are on, with Devin last in usageByEngine', async () => {
    const roles = defaultModelRoles();
    roles.enabled = true;
    const app = boot({ modelRoles: roles });

    app.snapshot();
    expect(app.agyFetch).toHaveBeenCalledTimes(1);
    expect(app.devinFetch).toHaveBeenCalledTimes(1);

    await Promise.resolve();
    await Promise.resolve();
    const snap = app.snapshot() as { usageByEngine: Array<Record<string, unknown>> };
    expect(snap.usageByEngine.map((u) => u.engine)).toEqual(['antigravity', 'devin']);
    // Snapshot entries carry only engine, limits, at (no Devin plan/account metadata).
    expect(Object.keys(snap.usageByEngine[1]).sort()).toEqual(['at', 'engine', 'limits']);
  });

  it('reads Antigravity on the corner only when not signed out', () => {
    const signedOut = boot({
      workspace: 'antigravity',
      choices: [{ id: 'claude', label: 'Claude Code' }, { id: 'antigravity', label: 'Antigravity' }],
      antigravitySignedIn: false,
    });
    signedOut.snapshot();
    expect(signedOut.agyFetch).not.toHaveBeenCalled();

    const signedIn = boot({
      workspace: 'antigravity',
      choices: [{ id: 'claude', label: 'Claude Code' }, { id: 'antigravity', label: 'Antigravity' }],
      antigravitySignedIn: true,
    });
    signedIn.snapshot();
    expect(signedIn.agyFetch).toHaveBeenCalledTimes(1);
    expect(signedIn.devinFetch).not.toHaveBeenCalled();
  });

  it('serves zero:account-usage and zero:refresh-usage for Antigravity and Devin', async () => {
    const app = boot();
    const agyRes = await app.accountUsage({ engine: 'antigravity' }) as { readings: Array<Record<string, unknown>> };
    expect(agyRes.readings).toHaveLength(1);
    expect(agyRes.readings[0]).toMatchObject({ profile: 'default', limits: AGY_LIMITS });

    const devinRes = await app.accountUsage({ engine: 'devin' }) as { readings: Array<Record<string, unknown>> };
    expect(devinRes.readings).toHaveLength(1);
    expect(devinRes.readings[0]).toMatchObject({
      profile: 'default',
      limits: DEVIN_LIMITS,
      plan: 'Pro',
      account: 'Test Person',
    });

    const refreshed = await app.refreshUsage({ engine: 'devin' }) as { ok: boolean; reading?: { engine: string; plan?: string } };
    expect(refreshed.ok).toBe(true);
    expect(refreshed.reading?.engine).toBe('devin');
    expect(refreshed.reading?.plan).toBe('Pro');
    expect(app.supervisor.refreshCodexUsage).not.toHaveBeenCalled();
  });

  it('declares planLimits: true on the Antigravity harness definition', () => {
    expect(harnessDefinition('antigravity')?.capabilities.planLimits).toBe(true);
  });

  it('forgets the Antigravity reading only on sign-out or when both prev and next emails are non-null and differ', () => {
    const ipc = fs.readFileSync(new URL('../main/ipc.mts', import.meta.url), 'utf8');
    const body = ipc.slice(ipc.indexOf('const readAntigravity = async'), ipc.indexOf('if (config.antigravityBin) void readAntigravity();'));
    expect(body).toContain('if (!signedIn || (prevEmail !== null && nextEmail !== null && prevEmail !== nextEmail)) agyUsage.forget();');
  });
});
