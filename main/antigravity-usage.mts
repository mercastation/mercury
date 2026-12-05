// Reads Antigravity quota by running `agy usage --json` in an empty temp folder.

import { spawn } from 'node:child_process';
import type { ChildProcessByStdio } from 'node:child_process';
import path from 'node:path';
import type { Readable } from 'node:stream';
import { ANTIGRAVITY_USAGE_UNREADABLE, antigravityLimits } from '../shared/antigravity-usage.mts';
import { usageCwd } from './claude-usage.mts';
import type { PlanFetchResult } from './plan-usage.mts';

const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_BUFFER = 4 * 1024 * 1024;

export interface AntigravityUsageRunOptions {
  cwd: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs: number;
}

export type AntigravityUsageRunner = (
  bin: string,
  args: string[],
  opts: AntigravityUsageRunOptions,
) => Promise<string>;

export interface ReadAntigravityUsageOptions {
  run?: AntigravityUsageRunner;
  cwd?: string;
  env?: NodeJS.ProcessEnv;
  timeoutMs?: number;
}

function runAgyCommand(bin: string, args: string[], opts: AntigravityUsageRunOptions): Promise<string> {
  return new Promise((resolve, reject) => {
    let child: ChildProcessByStdio<null, Readable, null> | undefined;
    let timer: NodeJS.Timeout | undefined;
    let killTimer: NodeJS.Timeout | undefined;
    let finished = false;
    let stdout = '';
    let bytes = 0;

    const finish = (err: Error | null) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      if (child?.exitCode == null && child?.pid) {
        try { child.kill('SIGTERM'); } catch { /* already gone */ }
        killTimer = setTimeout(() => { try { child?.kill('SIGKILL'); } catch { /* already gone */ } }, 1000);
        killTimer.unref();
      }
      if (err) reject(err);
      else resolve(stdout);
    };

    try {
      child = spawn(bin, args, {
        cwd: opts.cwd,
        env: opts.env,
        stdio: ['ignore', 'pipe', 'ignore'],
        windowsHide: true,
      });
      child.once('error', (error) => finish(error));
      child.stdout.on('data', (chunk: Buffer) => {
        bytes += chunk.length;
        if (bytes > MAX_BUFFER) {
          finish(Error('Antigravity sent too much usage output.'));
          return;
        }
        stdout += chunk.toString('utf8');
      });
      child.once('close', (code) => {
        clearTimeout(killTimer);
        if (code === 0) finish(null);
        else finish(Error(`Antigravity usage exited with code ${code ?? 'unknown'}.`));
      });
      timer = setTimeout(() => finish(Error('Antigravity did not report usage in time.')), opts.timeoutMs);
    } catch (error) {
      finish(error as Error);
    }
  });
}

function safeCwd(cwd: string | undefined): string {
  if (!cwd) return usageCwd();
  const resolved = path.resolve(cwd);
  // Never run a CLI against the filesystem root (see usageCwd in main/claude-usage.mts).
  return resolved === path.parse(resolved).root ? usageCwd() : cwd;
}

export async function readAntigravityUsage(
  bin: string | null | undefined,
  { run = runAgyCommand, cwd, env, timeoutMs = DEFAULT_TIMEOUT_MS }: ReadAntigravityUsageOptions = {},
): Promise<PlanFetchResult> {
  if (!bin) return { ok: false, error: ANTIGRAVITY_USAGE_UNREADABLE };
  try {
    const stdout = await run(bin, ['usage', '--json'], { cwd: safeCwd(cwd), env, timeoutMs });
    const limits = antigravityLimits(stdout);
    if (!limits.length) return { ok: false, error: ANTIGRAVITY_USAGE_UNREADABLE };
    return { ok: true, limits };
  } catch {
    return { ok: false, error: ANTIGRAVITY_USAGE_UNREADABLE };
  }
}
