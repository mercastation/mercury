// THE PRS PLACE GROUPS BY TABS LIKE THE INBOX.
//
// Renders PullsList over the fixture pull requests and verifies the tab band,
// active-tab filtering, stock five-track table, Inbox row anatomy (face slot,
// title + #N aside, thread name on th-line, status mark + word + why card,
// repository swatch + short name, base branch in Into, hover action inside
// has-act), empty/loading/trouble states under the persistent head row, source
// hygiene, and App.tsx clearing of pullsPage.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PullRequestsView } from '../shared/pull-requests.mts';
import { PullsList } from '../renderer/src/pulls/PullsPlace.tsx';
import { EMPTY_MERGE_HOLD, openingTab, pullRowKey, startMergeHold, type MergeHold, type PullTab } from '../renderer/src/pulls/pull-rules.ts';
import { fixturePulls, fixturePullsDayOne, fixturePullsNow } from '../renderer/src/pulls/fixture-pulls.ts';
import { fixtureSnapshot } from '../renderer/src/fixtures.ts';

globalThis.React = React;

function renderPulls(
  view: PullRequestsView | null,
  tab: PullTab = 'ready',
  opts: { items?: typeof fixtureSnapshot.items; held?: MergeHold; sending?: ReadonlySet<string> } = {},
) {
  return renderToStaticMarkup(
    React.createElement(PullsList, {
      view,
      now: fixturePullsNow,
      items: opts.items ?? fixtureSnapshot.items,
      tab,
      onTab() {},
      onOpenThread() {},
      onOpenLink() {},
      onMerge() {},
      onSendBack() {},
      held: opts.held ?? EMPTY_MERGE_HOLD,
      sending: opts.sending,
    }),
  );
}

function rowChunk(html: string, key: string): string {
  const start = html.indexOf(`data-pr="${key}"`);
  expect(start, `row ${key} not found`).toBeGreaterThan(-1);
  const next = html.indexOf('data-pr="', start + 1);
  return next === -1 ? html.slice(start) : html.slice(start, next);
}

describe('PullsList tabs and active-tab filtering', () => {
  const view: PullRequestsView = { rows: fixturePulls, at: fixturePullsNow, asking: false };

  it('draws three tm-tabs with counts (none for an empty group) and marks the active tab on', () => {
    const html = renderPulls(view, 'ready');
    expect(html).toContain('<div class="th-bar"><div class="tm-tabs">');
    expect(html).toContain('<button type="button" class="tm-tab on">Ready<b>2</b></button>');
    expect(html).toContain('<button type="button" class="tm-tab">Blocked<b>3</b></button>');
    expect(html).toContain('<button type="button" class="tm-tab">Drafts<b>2</b></button>');

    const dayOneHtml = renderPulls({ rows: fixturePullsDayOne, at: fixturePullsNow, asking: false }, openingTab(fixturePullsDayOne));
    expect(dayOneHtml).toContain('<button type="button" class="tm-tab">Ready</button>');
    expect(dayOneHtml).toContain('<button type="button" class="tm-tab on">Blocked<b>1</b></button>');
    expect(dayOneHtml).toContain('<button type="button" class="tm-tab">Drafts<b>2</b></button>');
  });

  it('draws only the active tab rows under the five stock column headings', () => {
    const readyHtml = renderPulls(view, 'ready');
    expect(readyHtml).toContain('<div>Pull request</div><div class="th-col-state">Status</div><div class="th-col-proj">Repository</div><div class="th-col-prio">Into</div><div class="num">Opened</div>');
    expect(readyHtml).toContain('Move annual pricing toggle above the fold');
    expect(readyHtml).toContain('Tighten invite token expiry to 24 hours');
    expect(readyHtml).not.toContain('Keep the first row when a project is made');
    expect(readyHtml).not.toContain('Instrument signup funnel events');

    const blockedHtml = renderPulls(view, 'blocked');
    expect(blockedHtml).toContain('Keep the first row when a project is made');
    expect(blockedHtml).toContain('Stop Safari card zoom flicker on hover');
    expect(blockedHtml).toContain('Switch billing webhook to signed timestamps');
    expect(blockedHtml).not.toContain('Move annual pricing toggle above the fold');
    expect(blockedHtml).not.toContain('Instrument signup funnel events');

    const draftHtml = renderPulls(view, 'draft');
    expect(draftHtml).toContain('Instrument signup funnel events');
    expect(draftHtml).toContain('Add deload week summary to program builder');
    expect(draftHtml).not.toContain('Move annual pricing toggle above the fold');
    expect(draftHtml).not.toContain('Keep the first row when a project is made');
  });
});

describe('PullsList Inbox row anatomy', () => {
  const view: PullRequestsView = { rows: fixturePulls, at: fixturePullsNow, asking: false };

  it('draws slot mark, title, thread aside, status mark, repo name + #N link, base branch, and hover action for a linked row', () => {
    const html = renderPulls(view, 'ready');
    const row = rowChunk(html, 'acme/kestrel#418');
    expect(row).toContain('class="row-main th-grid"');
    expect(row).not.toContain('has-line');
    expect(row).not.toContain('th-line');
    expect(row).toMatch(/<span class="th-slot"><span class="harness-mark [^"]+"/);
    expect(row).toContain('<div class="th-cell-title subject with-aside">');
    expect(row).toContain('<span class="th-title-text">Move annual pricing toggle above the fold</span>');
    expect(row).toContain('<span class="th-aside-box"><span class="th-aside">Pricing page: annual toggle default on or off?</span></span>');
    expect(row).not.toContain('pr-thread-btn');
    expect(row).toContain('<div class="th-cell-state th-col-state"><span class="th-st s-need" aria-hidden="true"></span>Ready</div>');
    expect(row).toContain('<div class="th-cell-proj th-col-proj"><span class="th-proj-name" title="acme/kestrel">kestrel</span><a class="th-proj-more pr-num" href="https://github.com/acme/kestrel/pull/418" target="_blank" rel="noreferrer" title="Open on GitHub">#418</a></div>');
    expect(row).not.toContain('dm-sw');
    expect(row).toContain('<div class="th-cell-prio th-col-prio">main</div>');
    expect(row).toContain('<div class="th-cell-when num has-act"><span class="th-when">');
    expect(row).toContain('<button type="button" class="th-row-act">Merge</button></div>');
  });

  it('draws an empty slot and no aside for a row with no thread', () => {
    const html = renderPulls(view, 'ready');
    const row = rowChunk(html, 'acme/control-plane-gitops#109');
    expect(row).toContain('class="row-main th-grid"');
    expect(row).not.toContain('has-line');
    expect(row).not.toContain('th-line');
    expect(row).not.toContain('with-aside');
    expect(row).not.toContain('th-aside');
    expect(row).toContain('<span class="th-slot"></span>');
    expect(row).toContain('<div class="th-cell-proj th-col-proj"><span class="th-proj-name" title="acme/control-plane-gitops">control-plane-gitops</span><a class="th-proj-more pr-num" href="https://github.com/acme/control-plane-gitops/pull/109" target="_blank" rel="noreferrer" title="Open on GitHub">#109</a></div>');
    expect(row).not.toContain('dm-sw');
  });

  it('draws an empty slot while keeping the thread name in th-aside when a row thread is not in items', () => {
    const html = renderPulls({ rows: [fixturePulls[0]], at: fixturePullsNow, asking: false }, 'ready', { items: [] });
    const row = rowChunk(html, 'acme/kestrel#418');
    expect(row).toContain('<span class="th-slot"></span>');
    expect(row).toContain('<span class="th-aside-box"><span class="th-aside">Pricing page: annual toggle default on or off?</span></span>');
  });

  it('draws status mark, word, why card, and base branch on blocked and draft rows', () => {
    const blockedHtml = renderPulls(view, 'blocked');
    const conflict = rowChunk(blockedHtml, 'acme/onboard#104');
    expect(conflict).toContain('<div class="th-cell-state th-col-state has-card"><span class="th-st s-held" aria-hidden="true"></span>Conflict');
    expect(conflict).toContain('<span class="th-why-card" role="tooltip"><b>Conflict</b><span>Conflicts with develop</span></span>');
    expect(conflict).toContain('<div class="th-cell-prio th-col-prio">develop</div>');
    expect(conflict).toContain('class="th-cell-when num has-act"');
    expect(conflict).toContain('class="th-row-act" title="Send back to its thread" aria-label="Send back to its thread">Send back</button>');

    const failing = rowChunk(blockedHtml, 'acme/kestrel#412');
    expect(failing).toContain('<span class="th-st s-held" aria-hidden="true"></span>Checks failing');
    expect(failing).toContain('<span>unit-tests failing</span>');

    const review = rowChunk(blockedHtml, 'acme/thicket#73');
    expect(review).toContain('<span class="th-st s-queued" aria-hidden="true"></span>Needs review');
    expect(review).toContain('<span>Waiting on review</span>');
    expect(review).not.toContain('has-act');
    expect(review).not.toContain('th-row-act');

    const draftHtml = renderPulls(view, 'draft');
    const draft = rowChunk(draftHtml, 'acme/onboard#98');
    expect(draft).toContain('<div class="th-cell-state th-col-state"><span class="th-st s-scheduled" aria-hidden="true"></span>Draft</div>');
    expect(draft).not.toContain('th-why-card');
    expect(draft).not.toContain('has-act');
  });

  it('omits the hover action on held, sending, and busy rows', () => {
    const key = pullRowKey(fixturePulls[0]);
    const heldRow = rowChunk(renderPulls(view, 'ready', { held: startMergeHold(EMPTY_MERGE_HOLD, key) }), key);
    expect(heldRow).not.toContain('has-act');
    expect(heldRow).not.toContain('th-row-act');

    const sendingRow = rowChunk(renderPulls(view, 'ready', { sending: new Set([key]) }), key);
    expect(sendingRow).not.toContain('has-act');
    expect(sendingRow).not.toContain('th-row-act');
    expect(sendingRow).toContain('<span class="th-st s-running" aria-hidden="true"></span>Merging');

    const busyRow = { ...fixturePulls[2], busy: 'sent-back' as const };
    const sentBackChunk = rowChunk(renderPulls({ rows: [busyRow], at: fixturePullsNow, asking: false }, 'blocked'), pullRowKey(busyRow));
    expect(sentBackChunk).not.toContain('has-act');
    expect(sentBackChunk).not.toContain('th-row-act');
    expect(sentBackChunk).toContain('<span class="th-st s-running" aria-hidden="true"></span>Sent back');
  });
});

describe('PullsList empty, loading, and trouble states', () => {
  it('keeps the head row above empty-tab wording', () => {
    const html = renderPulls({ rows: [], at: fixturePullsNow, asking: false }, 'ready');
    const headAt = html.indexOf('class="row th-head"');
    const emptyAt = html.indexOf('<div class="th-empty"><span>Nothing ready to merge</span></div>');
    expect(headAt).toBeGreaterThan(-1);
    expect(emptyAt).toBeGreaterThan(headAt);

    expect(renderPulls({ rows: [], at: fixturePullsNow, asking: false }, 'blocked')).toContain('<span>Nothing blocked</span>');
    expect(renderPulls({ rows: [], at: fixturePullsNow, asking: false }, 'draft')).toContain('<span>No drafts</span>');
  });

  it('keeps the head row above loading and trouble words with no button or offline note', () => {
    const loading = renderPulls(null, 'ready');
    expect(loading.indexOf('class="row th-head"')).toBeGreaterThan(-1);
    expect(loading).toContain('<div class="th-empty"><span>Reading pull requests</span></div>');

    const noGh = renderPulls({ rows: [], at: 1, asking: false, trouble: 'no-gh' }, 'ready');
    expect(noGh.indexOf('class="row th-head"')).toBeGreaterThan(-1);
    expect(noGh).toContain('<div class="th-empty"><span>Install GitHub&#x27;s gh tool to see pull requests</span></div>');
    expect(noGh).not.toContain('Install gh');

    const signedOut = renderPulls({ rows: [], at: 1, asking: false, trouble: 'signed-out' }, 'ready');
    expect(signedOut).toContain('<div class="th-empty"><span>Sign in to gh to see pull requests</span></div>');

    const offline = renderPulls({ rows: fixturePulls, at: fixturePullsNow, asking: false, trouble: 'offline' }, 'ready');
    expect(offline).toContain('Move annual pricing toggle above the fold');
    expect(offline).not.toContain('Offline');
  });
});

describe('PRs source hygiene and App.tsx clearing', () => {
  const pullsPlaceSource = readFileSync(new URL('../renderer/src/pulls/PullsPlace.tsx', import.meta.url), 'utf8');
  const pullsCssSource = readFileSync(new URL('../renderer/src/pulls/pulls.css', import.meta.url), 'utf8');
  const appSource = readFileSync(new URL('../renderer/src/App.tsx', import.meta.url), 'utf8');

  it('has no Check again, th-section, pr-table, th-line, has-line, or dm-sw in PullsPlace.tsx or pulls.css', () => {
    for (const forbidden of ['Check again', 'th-section', 'pr-table', 'th-line', 'has-line', 'dm-sw']) {
      expect(pullsPlaceSource, `PullsPlace.tsx should not contain ${forbidden}`).not.toContain(forbidden);
      expect(pullsCssSource, `pulls.css should not contain ${forbidden}`).not.toContain(forbidden);
    }
  });

  it('clears pullsPage everywhere it clears demandsPage, and clears demandsPage in openPulls', () => {
    const lines = appSource.split('\n');
    const demandsClearLines = lines
      .map((text, index) => ({ line: index + 1, text }))
      .filter(({ text }) => text.includes('setDemandsPage(null)'));
    // Expected clearing sites: rooms/teammates effect, openFiles, openPulls, openChatsPlace, openView.
    expect(demandsClearLines.length).toBeGreaterThanOrEqual(5);
    for (const { line, text } of demandsClearLines) {
      const windowText = lines.slice(Math.max(0, line - 3), Math.min(lines.length, line + 3)).join('\n');
      if (windowText.includes('const openPulls')) {
        expect(windowText, `line ${line}: ${text}`).toContain('setPullsPage(');
        expect(windowText, `line ${line}: ${text}`).not.toContain('setPullsPage(null)');
      } else {
        expect(windowText, `line ${line}: ${text}`).toContain('setPullsPage(null)');
      }
    }
    expect(appSource).toMatch(/const openDemands[\s\S]{0,400}setPullsPage\(null\)/);
    expect(appSource).toMatch(/const openPulls[\s\S]{0,400}setDemandsPage\(null\)/);
  });
});
