// Reads Devin quota from its GetUserStatus endpoint using credentials.toml.
// The API key stays in a local variable and is never stored, logged, or returned.

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  DEVIN_SIGNED_OUT,
  DEVIN_USAGE_UNREADABLE,
  devinAccount,
  devinCredentials,
  devinLimits,
} from '../shared/devin-usage.mts';
import { usageCwd } from './claude-usage.mts';
import type { PlanFetchResult } from './plan-usage.mts';

const DEFAULT_TIMEOUT_MS = 10_000;
const VERSION_TIMEOUT_MS = 5_000;
const STATUS_PATH = '/exa.seat_management_pb.SeatManagementService/GetUserStatus';

export type DevinVersionRunner = (
  bin: string,
  args: string[],
  opts: { cwd: string; timeoutMs: number },
) => Promise<string>;

export type DevinFetch = (
  url: string,
  init: RequestInit,
) => Promise<Pick<Response, 'ok' | 'status' | 'json'>>;

export interface ReadDevinUsageOptions {
  home?: string;
  env?: NodeJS.ProcessEnv;
  bin?: string | null;
  fetchImpl?: DevinFetch;
  readFile?: (file: string) => string | Promise<string>;
  run?: DevinVersionRunner;
  timeoutMs?: number;
}

// Keyed per runner so tests injecting a fake `run` never share cache state with each other.
const versionCache = new WeakMap<DevinVersionRunner, Map<string, string>>();

export function parseDevinVersion(output: string): string | null {
  const second = String(output ?? '').trim().split(/\s+/)[1];
  return second && /^[0-9][0-9A-Za-z._-]*$/.test(second) ? second : null;
}

export function devinCredentialsPath({
  home = os.homedir(),
  env = process.env,
}: { home?: string; env?: NodeJS.ProcessEnv } = {}): string {
  // Respect XDG_DATA_HOME unless the caller pointed at an explicit alternate home without env.
  const useXdg = env !== process.env || home === os.homedir();
  const xdg = useXdg && typeof env.XDG_DATA_HOME === 'string' ? env.XDG_DATA_HOME.trim() : '';
  const base = xdg || path.join(home, '.local', 'share');
  return path.join(base, 'devin', 'credentials.toml');
}

function runDevinVersion(bin: string, args: string[], opts: { cwd: string; timeoutMs: number }): Promise<string> {
  return new Promise((resolve, reject) => {
    let stdout = '';
    let finished = false;
    let timer: NodeJS.Timeout | undefined;
    let child: ReturnType<typeof spawn> | undefined;

    const finish = (err: Error | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (child?.exitCode == null && child?.pid) {
        try { child.kill('SIGTERM'); } catch { /* already gone */ }
      }
      if (err) reject(err);
      else resolve(stdout);
    };

    try {
      child = spawn(bin, args, { cwd: opts.cwd, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
      child.once('error', (err) => finish(err));
      child.stdout?.on('data', (chunk: Buffer) => {
        stdout = (stdout + chunk.toString('utf8')).slice(0, 4096);
      });
      child.once('close', (code) => finish(code === 0 ? null : Error(`devin --version exited ${code ?? 'unknown'}`)));
      timer = setTimeout(() => finish(Error('devin --version timed out')), opts.timeoutMs);
    } catch (err) {
      finish(err as Error);
    }
  });
}

async function readVersion(bin: string | null | undefined, run: DevinVersionRunner, timeoutMs: number): Promise<string> {
  if (!bin) return '';
  let byBin = versionCache.get(run);
  if (!byBin) {
    byBin = new Map();
    versionCache.set(run, byBin);
  }
  const cached = byBin.get(bin);
  if (cached) return cached;
  try {
    const out = await run(bin, ['--version'], { cwd: usageCwd(), timeoutMs: Math.min(timeoutMs, VERSION_TIMEOUT_MS) });
    const parsed = parseDevinVersion(out);
    if (parsed) {
      byBin.set(bin, parsed);
      return parsed;
    }
  } catch {
    // Version is advisory metadata; fall back to empty string rather than failing the quota check.
  }
  return '';
}

export async function readDevinUsage({
  home = os.homedir(),
  env = process.env,
  bin = null,
  fetchImpl = fetch,
  readFile = (file: string) => fs.promises.readFile(file, 'utf8'),
  run = runDevinVersion,
  timeoutMs = DEFAULT_TIMEOUT_MS,
}: ReadDevinUsageOptions = {}): Promise<PlanFetchResult> {
  let tomlText: string;
  try {
    tomlText = await readFile(devinCredentialsPath({ home, env }));
  } catch {
    return { ok: false, error: DEVIN_SIGNED_OUT, signedOut: true };
  }

  const { apiKey, server } = devinCredentials(tomlText);
  if (!apiKey) return { ok: false, error: DEVIN_SIGNED_OUT, signedOut: true };

  const version = await readVersion(bin, run, timeoutMs);
  const url = `${server}${STATUS_PATH}`;
  const body = JSON.stringify({
    metadata: {
      apiKey,
      ideName: 'devin',
      ideVersion: version,
      extensionName: 'devin',
      extensionVersion: version,
      locale: 'en',
    },
  });

  try {
    const response = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json', 'Connect-Protocol-Version': '1' }, body, redirect: 'error', signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) {
      if (response.status === 401) return { ok: false, error: DEVIN_SIGNED_OUT, signedOut: true };
      return { ok: false, error: DEVIN_USAGE_UNREADABLE };
    }
    const payload: unknown = await response.json();
    const limits = devinLimits(payload);
    if (!limits.length) return { ok: false, error: DEVIN_USAGE_UNREADABLE };
    const { plan, account } = devinAccount(payload);
    return { ok: true, limits, plan, account };
  } catch {
    return { ok: false, error: DEVIN_USAGE_UNREADABLE };
  }
}
