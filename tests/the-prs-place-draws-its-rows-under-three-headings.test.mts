// THE PRS PLACE DRAWS ITS ROWS UNDER THREE HEADINGS.
//
// Renders PullsList over the fixture pull requests and verifies its section
// headings, initial Drafts fold, linked vs unlinked thread cells, loading /
// empty / no-gh / offline states, and that App.tsx clears pullsPage wherever
// it clears demandsPage.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PullRequestsView } from '../shared/pull-requests.mts';
import { PullsList } from '../renderer/src/pulls/PullsPlace.tsx';
import { EMPTY_MERGE_HOLD, statusWords } from '../renderer/src/pulls/pull-rules.ts';
import { fixturePulls, fixturePullsNow } from '../renderer/src/pulls/fixture-pulls.ts';
import { fixtureSnapshot } from '../renderer/src/fixtures.ts';

globalThis.React = React;

function renderPulls(view: PullRequestsView | null) {
  return renderToStaticMarkup(
    React.createElement(PullsList, {
      view,
      now: fixturePullsNow,
      items: fixtureSnapshot.items,
      onOpenThread() {},
      onOpenLink() {},
      onMerge() {},
      onSendBack() {},
      onCheckAgain() {},
      held: EMPTY_MERGE_HOLD,
    }),
  );
}

describe('PullsList over the fixture rows', () => {
  const html = renderPulls({ rows: fixturePulls, at: fixturePullsNow, asking: false });

  it('draws the column head and three section headings with counts', () => {
    expect(html).toContain('Pull request');
    expect(html).toContain('Status');
    expect(html).toContain('Repository');
    expect(html).toContain('Thread');
    expect(html).toContain('Opened');
    expect(html).toMatch(/Ready to merge<b>2<\/b>/);
    expect(html).toMatch(/Blocked<b>3<\/b>/);
    expect(html).toMatch(/Drafts<b>2<\/b>/);
  });

  it('starts with Drafts folded so draft rows are absent while ready and blocked rows draw', () => {
    expect(html).toMatch(/th-section folded[\s\S]*?aria-expanded="false"[\s\S]*?Drafts<b>2<\/b>/);
    // Draft rows are not rendered while folded.
    expect(html).not.toContain('Instrument signup funnel events');
    expect(html).not.toContain('Add deload week summary to program builder');
    // Ready and blocked rows are rendered.
    expect(html).toContain('Move annual pricing toggle above the fold');
    expect(html).toContain('Tighten invite token expiry to 24 hours');
    expect(html).toContain('Wait for reply on a new project first row');
    expect(html).toContain('Stop Safari card zoom flicker on hover');
    expect(html).toContain('Switch billing webhook to signed timestamps');
  });

  it('shows the thread name button for linked rows and an empty thread cell for rows without one', () => {
    // Linked row: acme/kestrel#418 -> w-a1.
    expect(html).toContain('<button type="button" class="pr-thread-btn">Pricing page: annual toggle default on or off?</button>');
    // Row without a thread: acme/onboard#109 has an empty thread cell.
    const noThreadRow = html.match(/data-pr="acme\/onboard#109"[\s\S]*?<div class="th-cell-when num">/);
    expect(noThreadRow).not.toBeNull();
    expect(noThreadRow![0]).toContain('<div class="th-cell-prio th-col-prio pr-thread"></div>');
  });

  it('draws the th-bar band with Check again, and switches to disabled Checking… while asking', () => {
    expect(html).toContain('<div class="th-bar"><div class="tm-tabs"></div><button type="button" class="th-scope pr-check-again">Check again</button></div>');
    expect(html).not.toMatch(/class="[^"]*\btm-tab\b/);
    const askingHtml = renderPulls({ rows: fixturePulls, at: fixturePullsNow, asking: true });
    expect(askingHtml).toContain('<button type="button" class="th-scope pr-check-again" disabled="">Checking…</button>');
  });

  it('leaves the Status cell empty for ready and draft rows, and explains blocked rows', () => {
    const readyRow = html.match(/data-pr="acme\/kestrel#418"[\s\S]*?<div class="th-cell-proj th-col-proj">/);
    expect(readyRow).not.toBeNull();
    expect(readyRow![0]).toContain('<div class="th-cell-state"></div>');
    expect(readyRow![0]).not.toContain('>Ready<');

    const conflictRow = html.match(/data-pr="acme\/onboard#104"[\s\S]*?<div class="th-cell-proj th-col-proj">/);
    expect(conflictRow).not.toBeNull();
    expect(conflictRow![0]).toContain('<div class="th-cell-state">Conflicts with develop</div>');

    const failingRow = html.match(/data-pr="acme\/kestrel#412"[\s\S]*?<div class="th-cell-proj th-col-proj">/);
    expect(failingRow).not.toBeNull();
    expect(failingRow![0]).toContain('<div class="th-cell-state">unit-tests failing</div>');

    const draftRows = fixturePulls.filter((r) => r.group === 'draft');
    expect(draftRows.length).toBeGreaterThan(0);
    for (const draft of draftRows) {
      expect(statusWords(draft)).toBe('');
    }
  });

  it('renders plain text (not a button) when a row thread is not in items', () => {
    const archivedHtml = renderToStaticMarkup(
      React.createElement(PullsList, {
        view: { rows: [fixturePulls[0]], at: fixturePullsNow, asking: false },
        now: fixturePullsNow,
        items: [],
        onOpenThread() {},
        onOpenLink() {},
        onMerge() {},
        onSendBack() {},
        onCheckAgain() {},
        held: EMPTY_MERGE_HOLD,
      }),
    );
    expect(archivedHtml).toContain('<span class="pr-thread-text">Pricing page: annual toggle default on or off?</span>');
    expect(archivedHtml).not.toContain('pr-thread-btn');
  });
});

describe('PullsList states', () => {
  it('shows the band and loading message without a column head when view is null', () => {
    const html = renderPulls(null);
    expect(html).toContain('class="th-bar"');
    expect(html).toContain('Check again');
    expect(html).toContain('Loading pull requests…');
    expect(html).not.toContain('th-head');
    expect(html).not.toContain('<div>Pull request</div>');
  });

  it('shows the band and empty message without a column head when there are no open pull requests', () => {
    const html = renderPulls({ rows: [], at: fixturePullsNow, asking: false });
    expect(html).toContain('class="th-bar"');
    expect(html).toContain('No open pull requests.');
    expect(html).not.toContain('th-head');
    expect(html).not.toContain('<div>Pull request</div>');
  });

  it('shows the band and gh-missing explanation without a column head, with one Install gh button', () => {
    const html = renderPulls({ rows: [], at: 1, asking: false, trouble: 'no-gh' });
    expect(html).toContain('class="th-bar"');
    expect(html).toContain('Pull requests are read through GitHub&#x27;s gh tool, which isn&#x27;t installed.');
    expect(html).toContain('<button type="button" class="th-new">Install gh</button>');
    expect(html).not.toContain('th-head');
    expect(html).not.toContain('<div>Pull request</div>');
  });

  it('shows the band and signed-out explanation without a column head', () => {
    const html = renderPulls({ rows: [], at: 1, asking: false, trouble: 'signed-out' });
    expect(html).toContain('class="th-bar"');
    expect(html).toContain('gh is signed out. Run gh auth login in a terminal, then come back.');
    expect(html).not.toContain('th-head');
    expect(html).not.toContain('<div>Pull request</div>');
  });

  it('keeps rows visible and draws one quiet offline line above them when offline', () => {
    const html = renderPulls({ rows: fixturePulls, at: fixturePullsNow, asking: false, trouble: 'offline' });
    const offlineAt = html.indexOf('Offline. Showing the last reading.');
    const firstRowAt = html.indexOf('Move annual pricing toggle above the fold');
    expect(offlineAt).toBeGreaterThan(-1);
    expect(firstRowAt).toBeGreaterThan(offlineAt);
  });
});

describe('App.tsx PRs page clearing', () => {
  const appSource = readFileSync(new URL('../renderer/src/App.tsx', import.meta.url), 'utf8');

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
        expect(windowText, `line ${line}: ${text}`).toContain('setPullsPage(true)');
      } else {
        expect(windowText, `line ${line}: ${text}`).toContain('setPullsPage(false)');
      }
    }
    expect(appSource).toMatch(/const openDemands[\s\S]{0,400}setPullsPage\(false\)/);
    expect(appSource).toMatch(/const openPulls[\s\S]{0,400}setDemandsPage\(null\)/);
  });
});
