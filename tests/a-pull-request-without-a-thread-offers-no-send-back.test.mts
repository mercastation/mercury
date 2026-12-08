// A PULL REQUEST WITHOUT A THREAD OFFERS NO SEND BACK.
//
// Renders PullsList and verifies the single hover action button per row:
// - ready row -> Merge inside .th-cell-when.num.has-act
// - blocked with a thread and a fixable reason (conflict/checks) -> Send back
//   with title and aria-label "Send back to its thread"
// - blocked waiting on review -> NO button and no has-act
// - blocked without a thread -> NO Send back button and no has-act
// - held (during 3s Undo hold), sending, or busy (merging / sent-back) -> NO button
import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PrRow } from '../shared/pull-requests.mts';
import { PullsList } from '../renderer/src/pulls/PullsPlace.tsx';
import { EMPTY_MERGE_HOLD, pullRowKey, startMergeHold, type MergeHold, type PullTab } from '../renderer/src/pulls/pull-rules.ts';
import { fixturePulls, fixturePullsNow } from '../renderer/src/pulls/fixture-pulls.ts';
import { fixtureSnapshot } from '../renderer/src/fixtures.ts';

globalThis.React = React;

function renderRows(rows: PrRow[], tab: PullTab, held: MergeHold = EMPTY_MERGE_HOLD, sending?: ReadonlySet<string>) {
  return renderToStaticMarkup(
    React.createElement(PullsList, {
      view: { rows, at: fixturePullsNow, asking: false },
      now: fixturePullsNow,
      items: fixtureSnapshot.items,
      tab,
      onTab() {},
      onOpenThread() {},
      onOpenLink() {},
      onMerge() {},
      onSendBack() {},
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

describe('row hover action buttons in PullsList', () => {
  const readyHtml = renderRows(fixturePulls, 'ready');
  const blockedHtml = renderRows(fixturePulls, 'blocked');
  const draftHtml = renderRows(fixturePulls, 'draft');

  it('draws stock Merge hover action on ready rows (with or without a thread)', () => {
    const readyWithThread = rowChunk(readyHtml, 'acme/kestrel#418');
    expect(readyWithThread).toContain('<div class="th-cell-when num has-act"><span class="th-when">');
    expect(readyWithThread).toContain('<button type="button" class="th-row-act">Merge</button></div>');
    expect(readyWithThread).not.toContain('Send back');

    const readyNoThread = rowChunk(readyHtml, 'acme/control-plane-gitops#109');
    expect(readyNoThread).toContain('<div class="th-cell-when num has-act"><span class="th-when">');
    expect(readyNoThread).toContain('<button type="button" class="th-row-act">Merge</button></div>');
  });

  it('draws Send back with title and aria-label on blocked rows with a thread and conflict or failing check', () => {
    const conflict = rowChunk(blockedHtml, 'acme/onboard#104');
    expect(conflict).toContain('class="th-cell-when num has-act"');
    expect(conflict).toContain('title="Send back to its thread"');
    expect(conflict).toContain('aria-label="Send back to its thread"');
    expect(conflict).toContain('>Send back</button>');

    const failing = rowChunk(blockedHtml, 'acme/kestrel#412');
    expect(failing).toContain('class="th-cell-when num has-act"');
    expect(failing).toContain('>Send back</button>');
  });

  it('draws no button and no has-act on a row waiting on review, a blocked row without a thread, or a draft', () => {
    const review = rowChunk(blockedHtml, 'acme/thicket#73');
    expect(review).not.toContain('has-act');
    expect(review).not.toContain('th-row-act');
    expect(review).not.toContain('Send back');
    expect(review).not.toContain('Merge');

    const draft = rowChunk(draftHtml, 'acme/onboard#98');
    expect(draft).not.toContain('has-act');
    expect(draft).not.toContain('th-row-act');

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
    const conflictHtml = renderRows([conflictNoThread], 'blocked');
    expect(conflictHtml).not.toContain('has-act');
    expect(conflictHtml).not.toContain('th-row-act');
    expect(conflictHtml).not.toContain('Send back');
  });

  it('omits the button during the 3s hold, while sending, or while busy merging', () => {
    const readyKey = pullRowKey(fixturePulls[0]);
    const heldRow = rowChunk(renderRows(fixturePulls, 'ready', startMergeHold(EMPTY_MERGE_HOLD, readyKey)), readyKey);
    expect(heldRow).not.toContain('has-act');
    expect(heldRow).not.toContain('th-row-act');
    expect(heldRow).toContain('<span class="th-st s-running" aria-hidden="true"></span>Merging');

    const sendingRow = rowChunk(renderRows(fixturePulls, 'ready', EMPTY_MERGE_HOLD, new Set([readyKey])), readyKey);
    expect(sendingRow).not.toContain('has-act');
    expect(sendingRow).not.toContain('th-row-act');
    expect(sendingRow).toContain('<span class="th-st s-running" aria-hidden="true"></span>Merging');

    const busyRow: PrRow = { ...fixturePulls[1], busy: 'merging' };
    const busyHtml = renderRows([busyRow], 'ready');
    expect(busyHtml).not.toContain('has-act');
    expect(busyHtml).not.toContain('th-row-act');
    expect(busyHtml).toContain('<span class="th-st s-running" aria-hidden="true"></span>Merging');
  });

  it('omits the button and marks status Sent back on a busy sent-back row', () => {
    const sentBackRow: PrRow = { ...fixturePulls[2], busy: 'sent-back', canSendBack: false };
    const chunk = rowChunk(renderRows([sentBackRow], 'blocked'), pullRowKey(sentBackRow));
    expect(chunk).not.toContain('has-act');
    expect(chunk).not.toContain('th-row-act');
    expect(chunk).toContain('<span class="th-st s-running" aria-hidden="true"></span>Sent back');
  });
});
