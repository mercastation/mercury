// ANTIGRAVITY'S USAGE IS READ FROM `agy usage --json`.
//
// Antigravity had no usage reader in Mercury (`zero:account-usage` returned an
// empty list). Measured on agy 1.5.25: `agy usage --json` prints both model
// pools without writing a conversation file, taking ~2.8s. These tests cover
// the pure payload parser and the CLI runner's args and working directory.

import { describe, expect, it } from 'vitest';
import path from 'node:path';
import { ANTIGRAVITY_USAGE_UNREADABLE, antigravityLimits } from '../shared/antigravity-usage.mts';
import { headlineLimit, limitRows, sessionLimit } from '../shared/usage.mts';
import { readAntigravityUsage } from '../main/antigravity-usage.mts';

// Sample shape from `agy usage --json` (agy 1.5.25).
const SAMPLE = {
  conversation_id: '',
  status: 'SUCCESS',
  response: 'Usage summary',
  num_turns: 0,
  command: {
    name: 'usage',
    data: {
      description: 'Model usage limits',
      groups: [
        {
          name: 'Gemini Models',
          description: 'Models within this group: Gemini 4 Neon',
          buckets: [
            {
              id: 'gemini-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: 0.7304966449737549,
              reset_time: '2026-12-11T20:27:47Z',
            },
            {
              id: 'gemini-5h',
              name: 'Five Hour Limit Remaining',
              window: '5h',
              remaining_fraction: 0.432995080947876,
              reset_time: '2026-12-05T23:07:48Z',
            },
          ],
        },
        {
          name: 'Claude and GPT models',
          description: 'Models within this group: Claude Opus 5.5',
          buckets: [
            {
              id: '3p-weekly',
              name: 'Weekly Limit Remaining',
              window: 'weekly',
              remaining_fraction: 1,
              reset_time: '1970-01-01T00:00:00Z',
            },
            {
              id: '3p-5h',
              name: 'Five Hour Limit Remaining',
              window: '5h',
              remaining_fraction: 1,
              reset_time: '1970-01-01T00:00:00Z',
            },
          ],
        },
      ],
    },
  },
};

describe('parsing `agy usage --json`', () => {
  it('maps both model pools with five-hour windows before weekly ones', () => {
    const limits = antigravityLimits(JSON.stringify(SAMPLE));
    expect(limits).toEqual([
      {
        span: 'session',
        qualifier: null,
        name: 'This session, Gemini',
        percent: 57,
        resetsText: null,
        resetsOn: null,
        resetsAt: Date.parse('2026-12-05T23:07:48Z'),
        zone: null,
      },
      {
        span: 'week',
        qualifier: null,
        name: 'This week, Gemini',
        percent: 27,
        resetsText: null,
        resetsOn: null,
        resetsAt: Date.parse('2026-12-11T20:27:47Z'),
        zone: null,
      },
      {
        span: 'session',
        qualifier: 'Claude',
        name: 'This session, Claude and GPT',
        percent: 0,
        resetsText: null,
        resetsOn: null,
        resetsAt: null,
        zone: null,
      },
      {
        span: 'week',
        qualifier: 'Claude',
        name: 'This week, Claude and GPT',
        percent: 0,
        resetsText: null,
        resetsOn: null,
        resetsAt: null,
        zone: null,
      },
    ]);

    expect(sessionLimit(limits)?.name).toBe('This session, Gemini');
    expect(headlineLimit(limits)?.percent).toBe(57);

    const now = Date.parse('2026-12-05T21:00:00Z');
    const rows = limitRows(limits, now);
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
    expect(rows[2]).toMatchObject({ name: 'This session, Claude and GPT', used: 0, when: null });
  });

  it('treats a 1970 epoch reset as no reset and 0% used', () => {
    const limits = antigravityLimits(SAMPLE);
    const otherSession = limits.find((l) => l.name === 'This session, Claude and GPT');
    expect(otherSession).toMatchObject({ percent: 0, resetsAt: null });
  });

  it('skips unknown window strings while keeping known buckets', () => {
    const payload = {
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                { window: 'daily', remaining_fraction: 0.5, reset_time: '2026-12-06T00:00:00Z' },
                { window: '5h', remaining_fraction: 0.25, reset_time: '2026-12-05T23:00:00Z' },
              ],
            },
          ],
        },
      },
    };
    expect(antigravityLimits(payload).map((l) => [l.span, l.name, l.percent])).toEqual([
      ['session', 'This session, Gemini', 75],
    ]);
  });

  it('draws 0.004 remaining as 99% used and reserves 100% for truly spent', () => {
    const payload = {
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [
            {
              name: 'Gemini Models',
              buckets: [
                { window: '5h', remaining_fraction: 0.004, reset_time: '2026-12-05T23:00:00Z' },
                { window: 'weekly', remaining_fraction: 0, reset_time: '2026-12-11T20:00:00Z' },
              ],
            },
          ],
        },
      },
    };
    expect(antigravityLimits(payload).map((l) => l.percent)).toEqual([99, 100]);
  });

  it('returns nothing for non-JSON or a status other than SUCCESS', () => {
    expect(antigravityLimits('not json at all')).toEqual([]);
    expect(antigravityLimits('')).toEqual([]);
    expect(antigravityLimits(null)).toEqual([]);
    expect(antigravityLimits({ ...SAMPLE, status: 'ERROR' })).toEqual([]);
    expect(antigravityLimits({ ...SAMPLE, status: 'FAILED' })).toEqual([]);
    expect(antigravityLimits({ status: 'SUCCESS', command: { name: 'usage', data: {} } })).toEqual([]);
  });
});

describe('running `agy usage --json`', () => {
  it('passes exactly `usage --json` and never runs at the filesystem root', async () => {
    const calls: { bin: string; args: string[]; cwd: string; env?: NodeJS.ProcessEnv; timeoutMs: number }[] = [];
    const run = async (bin: string, args: string[], opts: { cwd: string; env?: NodeJS.ProcessEnv; timeoutMs: number }) => {
      calls.push({ bin, args, ...opts });
      return JSON.stringify(SAMPLE);
    };

    const env = { PATH: '/usr/bin', HOME: '/Users/example' };
    const result = await readAntigravityUsage('/usr/local/bin/agy', { run, env });
    expect(result.ok).toBe(true);
    expect(result.limits).toHaveLength(4);
    expect(calls).toHaveLength(1);
    expect(calls[0].bin).toBe('/usr/local/bin/agy');
    expect(calls[0].args).toEqual(['usage', '--json']);
    expect(calls[0].env).toBe(env);
    expect(calls[0].timeoutMs).toBe(20_000);
    expect(path.resolve(calls[0].cwd)).not.toBe(path.parse(path.resolve(calls[0].cwd)).root);

    // Even if a caller passes '/', the reader refuses the root directory.
    const rootCall = await readAntigravityUsage('/usr/local/bin/agy', { run, cwd: '/' });
    expect(rootCall.ok).toBe(true);
    expect(path.resolve(calls[1].cwd)).not.toBe(path.parse(path.resolve(calls[1].cwd)).root);
  });

  it('reports unreadable when the binary is missing, exits non-zero, or returns garbage', async () => {
    expect(await readAntigravityUsage(null)).toEqual({ ok: false, error: ANTIGRAVITY_USAGE_UNREADABLE });
    expect(await readAntigravityUsage('/bin/agy', {
      run: async () => { throw Error('exit 1'); },
    })).toEqual({ ok: false, error: ANTIGRAVITY_USAGE_UNREADABLE });
    expect(await readAntigravityUsage('/bin/agy', {
      run: async () => 'not-json',
    })).toEqual({ ok: false, error: ANTIGRAVITY_USAGE_UNREADABLE });
  });
});
