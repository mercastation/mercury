// DEVIN'S QUOTA IS READ FROM ITS SERVER USING CREDENTIALS.TOML.
//
// Devin had no usage reader in Mercury. Its CLI stores a session key and API
// server in `${XDG_DATA_HOME ?? ~/.local/share}/devin/credentials.toml` and
// queries GetUserStatus over Connect JSON. These tests verify the parser,
// credentials validation, request shape, version caching, failure handling,
// and that the session key never leaks into return values or logs.

import { describe, expect, it, vi } from 'vitest';
import {
  DEVIN_DEFAULT_SERVER,
  DEVIN_SIGNED_OUT,
  DEVIN_USAGE_UNREADABLE,
  devinAccount,
  devinCredentials,
  devinLimits,
} from '../shared/devin-usage.mts';
import { limitRows } from '../shared/usage.mts';
import { parseDevinVersion, readDevinUsage } from '../main/devin-usage.mts';

const FAKE_KEY = 'devin-session-token$fake-test-only-not-a-real-key';

const SAMPLE_RESPONSE = {
  userStatus: {
    planStatus: {
      planInfo: {
        planName: 'Pro',
        teamsTier: 'TEAMS_TIER_DEVIN_PRO',
        devinInfo: {
          accountDisplayName: 'Test Person',
        },
      },
      planStart: '2026-11-25T03:17:32Z',
      planEnd: '2026-12-25T03:17:32Z',
      dailyQuotaRemainingPercent: 98,
      weeklyQuotaRemainingPercent: 99,
      overageBalanceMicros: '-324472',
      dailyQuotaResetAtUnix: '1796544000',
      weeklyQuotaResetAtUnix: '1796544000',
    },
  },
};

const SAMPLE_TOML = `
windsurf_api_key = "${FAKE_KEY}"
api_server_url = "https://server.codeium.com"
`;

describe('parsing Devin GetUserStatus responses', () => {
  it('turns remaining percentages into used percentages and parses string unix resets', () => {
    const limits = devinLimits(SAMPLE_RESPONSE);
    expect(limits).toEqual([
      {
        span: 'window',
        qualifier: null,
        name: 'Today',
        percent: 2,
        resetsText: null,
        resetsOn: null,
        resetsAt: 1796544000 * 1000,
        zone: null,
      },
      {
        span: 'week',
        qualifier: null,
        name: 'This week',
        percent: 1,
        resetsText: null,
        resetsOn: null,
        resetsAt: 1796544000 * 1000,
        zone: null,
      },
    ]);

    expect(devinAccount(SAMPLE_RESPONSE)).toEqual({ plan: 'Pro', account: 'Test Person' });

    const rows = limitRows(limits, 1796500000 * 1000);
    expect(new Set(rows.map((r) => r.key)).size).toBe(rows.length);
  });

  it('omits the daily row when planInfo.hideDailyQuota is true', () => {
    const payload = {
      userStatus: {
        planStatus: {
          ...SAMPLE_RESPONSE.userStatus.planStatus,
          planInfo: {
            ...SAMPLE_RESPONSE.userStatus.planStatus.planInfo,
            hideDailyQuota: true,
          },
        },
      },
    };
    expect(devinLimits(payload).map((l) => [l.span, l.name, l.percent])).toEqual([
      ['week', 'This week', 1],
    ]);
  });

  it('draws 0.4 remaining as 99% used and 0 remaining as 100%', () => {
    const payload = {
      userStatus: {
        planStatus: {
          dailyQuotaRemainingPercent: 0.4,
          weeklyQuotaRemainingPercent: 0,
          dailyQuotaResetAtUnix: '0',
          weeklyQuotaResetAtUnix: 1796544000,
        },
      },
    };
    expect(devinLimits(payload)).toMatchObject([
      { name: 'Today', percent: 99, resetsAt: null },
      { name: 'This week', percent: 100, resetsAt: 1796544000 * 1000 },
    ]);
  });

  it('returns nothing when planStatus is missing or payload is unreadable', () => {
    expect(devinLimits({})).toEqual([]);
    expect(devinLimits({ userStatus: {} })).toEqual([]);
    expect(devinLimits(null)).toEqual([]);
    expect(devinLimits('not json')).toEqual([]);
    expect(devinAccount({ userStatus: {} })).toEqual({ plan: null, account: null });
  });

  it('treats omitted remaining percent with a reset timestamp as 100% used (proto3 zero omission)', () => {
    const spent = {
      userStatus: {
        planStatus: {
          dailyQuotaResetAtUnix: '1796544000',
          weeklyQuotaResetAtUnix: '1797148800',
        },
      },
    };
    expect(devinLimits(spent)).toMatchObject([
      { span: 'window', name: 'Today', percent: 100, resetsAt: 1796544000 * 1000 },
      { span: 'week', name: 'This week', percent: 100, resetsAt: 1797148800 * 1000 },
    ]);

    // Still omitted when hideDailyQuota is true or when neither remaining nor reset is present.
    expect(devinLimits({
      userStatus: {
        planStatus: {
          planInfo: { hideDailyQuota: true },
          dailyQuotaResetAtUnix: '1796544000',
          weeklyQuotaResetAtUnix: '0',
        },
      },
    })).toEqual([]);
  });
});

describe('parsing credentials.toml', () => {
  it('reads key and https server, ignoring comments', () => {
    const toml = `
# windsurf_api_key = "ignored"
windsurf_api_key = "${FAKE_KEY}" # active token
api_server_url = "https://custom.codeium.com/"
`;
    expect(devinCredentials(toml)).toEqual({
      apiKey: FAKE_KEY,
      server: 'https://custom.codeium.com',
    });
  });

  it('refuses an http: server and falls back to the default https host', () => {
    const toml = `
windsurf_api_key = "${FAKE_KEY}"
api_server_url = "http://insecure.example.com"
`;
    expect(devinCredentials(toml)).toEqual({
      apiKey: FAKE_KEY,
      server: DEVIN_DEFAULT_SERVER,
    });
  });

  it('returns null apiKey when missing or blank', () => {
    expect(devinCredentials('api_server_url = "https://server.codeium.com"')).toEqual({
      apiKey: null,
      server: DEVIN_DEFAULT_SERVER,
    });
    expect(devinCredentials('windsurf_api_key = ""')).toEqual({
      apiKey: null,
      server: DEVIN_DEFAULT_SERVER,
    });
  });
});

describe('reading Devin quota from its server', () => {
  it('makes no network call when credentials.toml is missing or has no key', async () => {
    const fetched = vi.fn();
    const missing = await readDevinUsage({
      home: '/nonexistent-home',
      readFile: async () => { throw Error('ENOENT'); },
      fetchImpl: fetched,
    });
    expect(missing).toEqual({ ok: false, error: DEVIN_SIGNED_OUT, signedOut: true });
    expect(fetched).not.toHaveBeenCalled();

    const noKey = await readDevinUsage({
      home: '/fake-home',
      readFile: async () => 'api_server_url = "https://server.codeium.com"\n',
      fetchImpl: fetched,
    });
    expect(noKey).toEqual({ ok: false, error: DEVIN_SIGNED_OUT, signedOut: true });
    expect(fetched).not.toHaveBeenCalled();
  });

  it('posts Connect JSON with cached CLI version, redirect error, and an AbortSignal', async () => {
    const requests: { url: string; init: RequestInit }[] = [];
    const run = vi.fn(async () => 'devin 3000.14.30821 (a09cd7f323ee)\n');
    const fetchImpl = async (url: string, init: RequestInit) => {
      requests.push({ url, init });
      return { ok: true, status: 200, json: async () => SAMPLE_RESPONSE };
    };

    expect(parseDevinVersion('devin 3000.14.30821 (a09cd7f323ee)\n')).toBe('3000.14.30821');

    const readFiles: string[] = [];
    const readFile = async (file: string) => { readFiles.push(file); return SAMPLE_TOML; };

    const first = await readDevinUsage({
      home: '/fake-home',
      env: { XDG_DATA_HOME: '/custom/data' },
      bin: '/opt/homebrew/bin/devin',
      readFile,
      run,
      fetchImpl,
    });
    const second = await readDevinUsage({
      home: '/fake-home',
      env: { XDG_DATA_HOME: '/custom/data' },
      bin: '/opt/homebrew/bin/devin',
      readFile,
      run,
      fetchImpl,
    });

    expect(readFiles[0]).toBe('/custom/data/devin/credentials.toml');
    expect(run).toHaveBeenCalledTimes(1);
    expect(run).toHaveBeenCalledWith('/opt/homebrew/bin/devin', ['--version'], expect.objectContaining({ timeoutMs: expect.any(Number) }));

    expect(first.ok).toBe(true);
    expect(second.ok).toBe(true);
    expect(first.plan).toBe('Pro');
    expect(first.account).toBe('Test Person');
    expect(first.limits?.map((l) => [l.name, l.percent])).toEqual([['Today', 2], ['This week', 1]]);

    expect(requests[0].url).toBe('https://server.codeium.com/exa.seat_management_pb.SeatManagementService/GetUserStatus');
    expect(requests[0].init.method).toBe('POST');
    expect(requests[0].init.redirect).toBe('error');
    expect(requests[0].init.signal).toBeInstanceOf(AbortSignal);
    expect(requests[0].init.headers).toEqual({
      'Content-Type': 'application/json',
      'Connect-Protocol-Version': '1',
    });
    expect(JSON.parse(String(requests[0].init.body))).toEqual({
      metadata: {
        apiKey: FAKE_KEY,
        ideName: 'devin',
        ideVersion: '3000.14.30821',
        extensionName: 'devin',
        extensionVersion: '3000.14.30821',
        locale: 'en',
      },
    });
  });

  it('returns an error on 401 or timeout and never puts the key in any return value or log', async () => {
    const logs: string[] = [];
    const spies = [
      vi.spyOn(console, 'log').mockImplementation((...a) => { logs.push(a.join(' ')); }),
      vi.spyOn(console, 'warn').mockImplementation((...a) => { logs.push(a.join(' ')); }),
      vi.spyOn(console, 'error').mockImplementation((...a) => { logs.push(a.join(' ')); }),
    ];
    try {
      const okRes = await readDevinUsage({
        home: '/fake-home',
        readFile: async () => SAMPLE_TOML,
        fetchImpl: async () => ({ ok: true, status: 200, json: async () => SAMPLE_RESPONSE }),
      });
      const unauth = await readDevinUsage({
        home: '/fake-home',
        readFile: async () => SAMPLE_TOML,
        fetchImpl: async () => ({ ok: false, status: 401, json: async () => ({ message: FAKE_KEY }) }),
      });
      const timedOut = await readDevinUsage({
        home: '/fake-home',
        readFile: async () => SAMPLE_TOML,
        fetchImpl: async () => { throw Error(`TimeoutError while sending ${FAKE_KEY}`); },
      });

      expect(unauth).toEqual({ ok: false, error: DEVIN_SIGNED_OUT, signedOut: true });
      expect(timedOut).toEqual({ ok: false, error: DEVIN_USAGE_UNREADABLE });

      const combined = JSON.stringify([okRes, unauth, timedOut]) + logs.join('\n');
      expect(combined).not.toContain(FAKE_KEY);
    } finally {
      for (const s of spies) s.mockRestore();
    }
  });
});
