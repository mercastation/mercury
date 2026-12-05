// DEVIN HAS A SETTINGS PAGE WHEN ITS CLI IS INSTALLED, AND STAYS HIDDEN OTHERWISE.
//
// Devin is a role engine rather than a workspace harness, so its quota lives
// on a small Agents page gated on `roleEnginesAvailable.devin`, reusing the
// same PlaceTiles/MiniMeters card as Claude Code and Codex with no dead
// sign-in button.

import { describe, expect, it } from 'vitest';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { PlaceTiles, devinTile, newerPlanReading } from '../renderer/src/components/Settings.tsx';
import { UsageOverview } from '../renderer/src/components/UsageOverview.tsx';
import { SETTINGS_PAGES, pagesOn, searchSettings } from '../renderer/src/settings-search.ts';
import { devinLimits } from '../shared/devin-usage.mts';
import { antigravityLimits } from '../shared/antigravity-usage.mts';
import { DEVIN_SIGNED_OUT } from '../shared/devin-usage.mts';

globalThis.React = React;

const NOW = Date.parse('2026-12-05T18:00:00Z');
const DEVIN_LIMITS = devinLimits({
  userStatus: {
    planStatus: {
      planInfo: { planName: 'Pro', devinInfo: { accountDisplayName: 'Test Person' } },
      dailyQuotaRemainingPercent: 98,
      weeklyQuotaRemainingPercent: 99,
      dailyQuotaResetAtUnix: '1796544000',
      weeklyQuotaResetAtUnix: '1796544000',
    },
  },
});

describe('Devin page visibility and search', () => {
  it('lives in the Agents group and is hidden unless Devin is available', () => {
    expect(SETTINGS_PAGES.find((p) => p.id === 'devin')).toEqual({ id: 'devin', label: 'Devin', group: 'Agents' });

    const withoutDevin = pagesOn({ team: false, cloud: false, rooms: false }).map((p) => p.id);
    expect(withoutDevin).not.toContain('devin');
    expect(searchSettings('devin usage', { pages: withoutDevin })).toEqual([]);

    const withDevin = pagesOn({ team: false, cloud: false, rooms: false, devin: true }).map((p) => p.id);
    expect(withDevin).toContain('devin');
    expect(searchSettings('devin', { pages: withDevin }).some((h) => h.page === 'devin')).toBe(true);
  });
});

describe('devinTile', () => {
  it('shows plan name, account name, and Week + Today meters with no sign-in button', () => {
    const tile = devinTile({
      profile: 'default',
      plan: 'Pro',
      account: 'Test Person',
      limits: DEVIN_LIMITS,
      at: NOW - 60_000,
    });
    expect(tile).toMatchObject({
      name: 'Test Person',
      plan: 'Pro',
      inUse: true,
      meters: true,
      checkedAt: NOW - 60_000,
    });
    expect(tile.use).toBeUndefined();
    expect(tile.signIn).toBeUndefined();

    const html = renderToStaticMarkup(createElement(PlaceTiles, { accounts: [tile], now: NOW }));
    expect(html).toContain('Test Person');
    expect(html).toContain('Pro');
    expect(html).toContain('Week');
    expect(html).toContain('Today');
    expect(html).toContain('1%');
    expect(html).toContain('2%');
  });

  it('shows Not signed in without meters or a dead Sign in button when signed out', () => {
    const tile = devinTile({ profile: 'default', error: DEVIN_SIGNED_OUT, signedOut: true });
    expect(tile).toMatchObject({ name: 'Devin', about: ['Not signed in'], inUse: false, meters: false });
    expect(tile.use).toBeUndefined();
    expect(tile.signIn).toBeUndefined();

    const html = renderToStaticMarkup(createElement(PlaceTiles, { accounts: [tile], now: NOW }));
    expect(html).toContain('Not signed in');
    expect(html).not.toContain('Sign in');
  });

  it('says Reading its usage while refreshing before a reading lands', () => {
    const tile = devinTile(null, { refreshing: true });
    expect(tile).toMatchObject({ name: 'Devin', meters: true, none: 'Reading its usage…' });
  });

  it('prefers the newer reading between page state and snapshot by `at`, keeping signedOut and plan/account', () => {
    const page = { profile: 'default', plan: 'Pro', account: 'Test Person', limits: DEVIN_LIMITS, at: NOW - 120_000 };
    const olderSnap = { engine: 'devin', limits: [], at: NOW - 300_000 };
    expect(newerPlanReading(page, olderSnap)).toBe(page);

    const newerLimits = [{ ...DEVIN_LIMITS[0], percent: 50 }];
    const newerSnap = { engine: 'devin', limits: newerLimits, at: NOW };
    expect(newerPlanReading(page, newerSnap)).toEqual({
      profile: 'default',
      plan: 'Pro',
      account: 'Test Person',
      limits: newerLimits,
      at: NOW,
      error: null,
    });

    const signedOut = { profile: 'default', error: DEVIN_SIGNED_OUT, signedOut: true };
    expect(newerPlanReading(signedOut, newerSnap)).toBe(signedOut);
  });
});

describe('UsageOverview labels', () => {
  it('names Antigravity and Devin rather than falling back to Claude Code', () => {
    const agyLimits = antigravityLimits({
      status: 'SUCCESS',
      command: {
        name: 'usage',
        data: {
          groups: [{ name: 'Gemini Models', buckets: [{ window: '5h', remaining_fraction: 0.5, reset_time: '2026-12-05T23:00:00Z' }] }],
        },
      },
    });
    const html = renderToStaticMarkup(createElement(UsageOverview, {
      now: NOW,
      readings: [
        { engine: 'antigravity', at: NOW, limits: agyLimits },
        { engine: 'devin', at: NOW, limits: DEVIN_LIMITS },
      ],
    }));
    expect(html).toContain('<h3>Antigravity</h3>');
    expect(html).toContain('<h3>Devin</h3>');
    expect(html).not.toContain('Claude Code');
  });
});
