// Devin quota and account metadata from GetUserStatus, plus credentials.toml parsing.

import type { UsageLimit } from './usage.mts';

type Rec = Record<string, unknown>;

export const DEVIN_DEFAULT_SERVER = 'https://server.codeium.com';

export const DEVIN_USAGE_UNREADABLE =
  "Devin didn't report usage for this account. Check that your Devin plan is active.";

export const DEVIN_SIGNED_OUT = "Devin isn't signed in on this computer.";

export interface DevinAccount {
  plan: string | null;
  account: string | null;
}

export interface DevinCredentials {
  apiKey: string | null;
  server: string;
}

const plain = (value: unknown): value is Rec =>
  !!value && typeof value === 'object' && !Array.isArray(value);

// Matches shared/codex-usage.mts: anything short of 100% draws at most 99, so
// 100 always means the window is spent.
function drawnPercent(percent: number): number {
  const inRange = Math.max(0, Math.min(100, percent));
  if (inRange >= 100) return 100;
  return Math.min(99, Math.round(inRange));
}

function parseRoot(payload: unknown): Rec | null {
  let root: unknown = payload;
  if (typeof root === 'string') {
    try { root = JSON.parse(root); } catch { return null; }
  }
  return plain(root) ? root : null;
}

function planStatusOf(payload: unknown): Rec | null {
  const root = parseRoot(payload);
  const userStatus = root?.userStatus;
  if (!plain(userStatus)) return null;
  return plain(userStatus.planStatus) ? userStatus.planStatus : null;
}

function unixResetMs(value: unknown): number | null {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const seconds = Number(value);
  return Number.isFinite(seconds) && seconds > 0 ? seconds * 1000 : null;
}

export function devinLimits(payload: unknown): UsageLimit[] {
  const planStatus = planStatusOf(payload);
  if (!planStatus) return [];
  const planInfo = plain(planStatus.planInfo) ? planStatus.planInfo : null;

  const out: UsageLimit[] = [];

  if (planInfo?.hideDailyQuota !== true) {
    const dailyReset = unixResetMs(planStatus.dailyQuotaResetAtUnix);
    const rawDaily = planStatus.dailyQuotaRemainingPercent;
    // Connect JSON omits zero proto fields, so a reset timestamp with no remaining field means 0 remaining.
    const dailyRemaining = typeof rawDaily === 'number' && Number.isFinite(rawDaily)
      ? rawDaily
      : (rawDaily === undefined && dailyReset !== null ? 0 : null);
    if (dailyRemaining !== null) {
      out.push({
        // Cast matches shared/codex-usage.mts so meterPair renders it under its own label.
        span: 'window' as UsageLimit['span'],
        qualifier: null,
        name: 'Today',
        percent: drawnPercent(100 - dailyRemaining),
        resetsText: null,
        resetsOn: null,
        resetsAt: dailyReset,
        zone: null,
      });
    }
  }

  const weeklyReset = unixResetMs(planStatus.weeklyQuotaResetAtUnix);
  const rawWeekly = planStatus.weeklyQuotaRemainingPercent;
  const weeklyRemaining = typeof rawWeekly === 'number' && Number.isFinite(rawWeekly)
    ? rawWeekly
    : (rawWeekly === undefined && weeklyReset !== null ? 0 : null);
  if (weeklyRemaining !== null) {
    out.push({
      span: 'week',
      qualifier: null,
      name: 'This week',
      percent: drawnPercent(100 - weeklyRemaining),
      resetsText: null,
      resetsOn: null,
      resetsAt: weeklyReset,
      zone: null,
    });
  }

  return out;
}

export function devinAccount(payload: unknown): DevinAccount {
  const planStatus = planStatusOf(payload);
  const planInfo = planStatus && plain(planStatus.planInfo) ? planStatus.planInfo : null;
  const devinInfo = planInfo && plain(planInfo.devinInfo) ? planInfo.devinInfo : null;
  const plan = typeof planInfo?.planName === 'string' && planInfo.planName.trim()
    ? planInfo.planName.trim()
    : null;
  const account = typeof devinInfo?.accountDisplayName === 'string' && devinInfo.accountDisplayName.trim()
    ? devinInfo.accountDisplayName.trim()
    : null;
  return { plan, account };
}

const API_KEY_LINE = /^\s*windsurf_api_key\s*=\s*(?:"([^"\r\n]*)"|'([^'\r\n]*)')\s*(?:#[^\r\n]*)?\r?$/m;
const SERVER_LINE = /^\s*api_server_url\s*=\s*(?:"([^"\r\n]*)"|'([^'\r\n]*)')\s*(?:#[^\r\n]*)?\r?$/m;

function safeHttpsServer(raw: string | undefined): string {
  const trimmed = raw?.trim() ?? '';
  if (!trimmed) return DEVIN_DEFAULT_SERVER;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password) return DEVIN_DEFAULT_SERVER;
    return `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
  } catch {
    return DEVIN_DEFAULT_SERVER;
  }
}

export function devinCredentials(tomlText: string): DevinCredentials {
  const text = typeof tomlText === 'string' ? tomlText : '';
  const keyMatch = API_KEY_LINE.exec(text);
  const rawKey = (keyMatch?.[1] ?? keyMatch?.[2] ?? '').trim();
  const serverMatch = SERVER_LINE.exec(text);
  const rawServer = serverMatch?.[1] ?? serverMatch?.[2];
  return {
    apiKey: rawKey || null,
    server: safeHttpsServer(rawServer),
  };
}
