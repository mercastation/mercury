// A PULL REQUEST WITHOUT A THREAD OFFERS NO SEND BACK.
//
// Renders PullsList and verifies the single right-side button per row:
// - ready row -> Merge
// - blocked with a thread and a fixable reason (conflict/checks) -> Send back
//   with title and aria-label "Send back to its thread"
// - blocked waiting on review -> NO button
// - blocked without a thread -> NO Send back button
// - held row (during 3s Undo hold) -> disabled button reading "Merge"
// - sending or busy-merging row -> disabled button reading "Merging…"
// - busy sent-back row -> disabled button reading "Sent back"
// - buttons sit at rest in their own trailing .pr-cell-act column after Opened
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PrRow } from '../shared/pull-requests.mts';
import { PullsList } from '../renderer/src/pulls/PullsPlace.tsx';
import { EMPTY_MERGE_HOLD, pullRowKey, startMergeHold, type MergeHold } from '../renderer/src/pulls/pull-rules.ts';
import { fixturePulls, fixturePullsNow } from '../renderer/src/pulls/fixture-pulls.ts';
import { fixtureSnapshot } from '../renderer/src/fixtures.ts';

globalThis.React = React;

function renderRows(rows: PrRow[], held: MergeHold = EMPTY_MERGE_HOLD, sending?: ReadonlySet<string>) {
  return renderToStaticMarkup(
    React.createElement(PullsList, {
      view: { rows, at: fixturePullsNow, asking: false },
      now: fixturePullsNow,
      items: fixtureSnapshot.items,
      onOpenThread() {},
      onOpenLink() {},
      onMerge() {},
      onSendBack() {},
      onCheckAgain() {},
      held,
      sending,
    }),
  );
}

function rowChunk(html: string, key: string): string {
  const start = html.indexOf(`data-pr="${key}"`);
  expect(start, `row ${key} not found`).toBeGreaterThan(-1);
  const next = html.indexOf('data-pr="', start + 1);
  return next === -1 ? html.slice(start) : html.slice(start, next);
}

describe('row action buttons in PullsList', () => {
  const html = renderRows(fixturePulls);

  it('draws Merge on ready rows (with or without a thread)', () => {
    const readyWithThread = rowChunk(html, 'acme/kestrel#418');
    expect(readyWithThread).toContain('class="th-row-act pr-act-merge">Merge</button>');
    expect(readyWithThread).not.toContain('Send back');

    const readyNoThread = rowChunk(html, 'acme/onboard#109');
    expect(readyNoThread).toContain('class="th-row-act pr-act-merge">Merge</button>');
  });

  it('draws Send back with title and aria-label on blocked rows with a thread and conflict or failing check', () => {
    const conflict = rowChunk(html, 'acme/onboard#104');
    expect(conflict).toContain('title="Send back to its thread"');
    expect(conflict).toContain('aria-label="Send back to its thread"');
    expect(conflict).toContain('>Send back</button>');

    const failing = rowChunk(html, 'acme/kestrel#412');
    expect(failing).toContain('>Send back</button>');
  });

  it('draws no button on a row waiting on review or a blocked row without a thread', () => {
    const review = rowChunk(html, 'acme/thicket#73');
    expect(review).not.toContain('th-row-act');
    expect(review).not.toContain('Send back');
    expect(review).not.toContain('Merge');

    // A blocked-by-conflict row with NO thread (canSendBack: false) offers no Send back.
    const conflictNoThread: PrRow = {
      repo: 'acme/shop',
      number: 55,
      url: 'https://github.com/acme/shop/pull/55',
      title: 'Fix cart totals on tax change',
      createdAt: new Date(fixturePullsNow - 3_600_000).toISOString(),
      base: 'main',
      headOid: 'oid-55',
      group: 'blocked',
      why: ['conflict'],
      failing: [],
      canMerge: false,
      canSendBack: false,
    };
    const conflictHtml = renderRows([conflictNoThread]);
    expect(conflictHtml).not.toContain('th-row-act');
    expect(conflictHtml).not.toContain('Send back');
  });

  it('keeps the button in its own trailing column visible at rest without hiding Opened', () => {
    const readyRow = rowChunk(html, 'acme/kestrel#418');
    expect(readyRow).toContain('<div class="th-cell-when num"><span class="th-when">');
    expect(readyRow).not.toContain('has-act');
    expect(readyRow).toContain('<div class="pr-cell-act"><button type="button" class="th-row-act pr-act-merge">Merge</button></div>');

    const reviewRow = rowChunk(html, 'acme/thicket#73');
    expect(reviewRow).toContain('<div class="pr-cell-act"></div>');

    const pullsCss = readFileSync(new URL('../renderer/src/pulls/pulls.css', import.meta.url), 'utf8');
    expect(pullsCss).toMatch(/\.pr-cell-act\s+\.th-row-act\s*\{[^}]*opacity:\s*1[^}]*pointer-events:\s*auto/);
  });

  it('keeps the button reading disabled Merge during the 3s hold, and Merging… only while sending or busy merging', () => {
    const readyKey = pullRowKey(fixturePulls[0]);
    const heldHtml = renderRows(fixturePulls, startMergeHold(EMPTY_MERGE_HOLD, readyKey));
    const heldRow = rowChunk(heldHtml, readyKey);
    expect(heldRow).toMatch(/<button[^>]*class="th-row-act pr-act-merge"[^>]*disabled=""[^>]*>Merge<\/button>/);
    expect(heldRow).not.toContain('Merging…');

    const sendingHtml = renderRows(fixturePulls, EMPTY_MERGE_HOLD, new Set([readyKey]));
    const sendingRow = rowChunk(sendingHtml, readyKey);
    expect(sendingRow).toContain('pr-busy');
    expect(sendingRow).toMatch(/<button[^>]*class="th-row-act pr-act-merge"[^>]*disabled=""[^>]*>Merging…<\/button>/);

    const busyRow: PrRow = { ...fixturePulls[1], busy: 'merging' };
    const busyHtml = renderRows([busyRow]);
    expect(busyHtml).toContain('pr-busy');
    expect(busyHtml).toMatch(/disabled=""[^>]*>Merging…<\/button>/);
  });

  it('draws a disabled Sent back button for a busy sent-back row', () => {
    const sentBackRow: PrRow = { ...fixturePulls[2], busy: 'sent-back', canSendBack: false };
    const sentBackHtml = renderRows([sentBackRow]);
    const chunk = rowChunk(sentBackHtml, pullRowKey(sentBackRow));
    expect(chunk).toContain('pr-busy');
    expect(chunk).toMatch(/<button[^>]*class="th-row-act"[^>]*disabled=""[^>]*>Sent back<\/button>/);
    expect(chunk).not.toContain('>Send back<');
  });
});
