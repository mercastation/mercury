// PRS IS A PLACE IN THE SIDEBAR, DIRECTLY AFTER DEMANDS.
//
// Verifies the sidebar entry's source order (Inbox, Demands, PRs), its
// data-tab and glyph wiring, and that lighting PRs unlights Inbox so only one
// sidebar place is lit at a time.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { WorkspaceNavigation } from '../renderer/src/components/WorkspaceNavigation.tsx';
globalThis.React = React;

const navSource = readFileSync(new URL('../renderer/src/components/WorkspaceNavigation.tsx', import.meta.url), 'utf8');

describe('the PRs entry in WorkspaceNavigation source', () => {
  it('sits directly after Demands in the order Inbox, Demands, PRs', () => {
    const inboxIndex = navSource.indexOf('data-tab="inbox"');
    const demandsIndex = navSource.indexOf('data-tab="demands"');
    const pullsIndex = navSource.indexOf('data-tab="pulls"');
    expect(inboxIndex).toBeGreaterThan(-1);
    expect(demandsIndex).toBeGreaterThan(inboxIndex);
    expect(pullsIndex).toBeGreaterThan(demandsIndex);
    // No other data-tab sits between Demands and PRs.
    const between = navSource.slice(demandsIndex + 'data-tab="demands"'.length, pullsIndex);
    expect(between).not.toContain('data-tab=');
  });

  it('uses the pulls glyph, acts on the press, and carries no count', () => {
    const match = navSource.match(/<button data-tab="pulls"[\s\S]*?<\/button>/);
    expect(match).not.toBeNull();
    const markup = match![0];
    expect(markup).toContain('aria-label="PRs"');
    expect(markup).toContain('<SidebarGlyph name="pulls" />');
    expect(markup).toContain('<span>PRs</span>');
    expect(markup).toContain('{...actsOnPress(onPulls)}');
    expect(markup).not.toContain('workspace-running');
    expect(markup).not.toContain('has-count');
  });

  it('excludes pullsPage in the inboxLit rule', () => {
    expect(navSource).toMatch(/const inboxLit = [^\n]*&& !pullsPage/);
  });
});

describe('lighting in the rendered sidebar', () => {
  const renderNav = (over: Record<string, unknown> = {}) =>
    renderToStaticMarkup(
      React.createElement(WorkspaceNavigation, {
        view: 'inbox',
        collapsed: false,
        onView() {},
        onSearch() {},
        onCompose() {},
        onDemands() {},
        onPulls() {},
        ...over,
      } as never),
    );

  const litLabels = (html: string) =>
    [...html.matchAll(/aria-label="([^"]+)"[^>]*aria-current="page"/g)].map((m) => m[1]);

  it('lights only PRs when pullsPage is true, and unlights Inbox', () => {
    const html = renderNav({ pullsPage: true });
    expect(litLabels(html)).toEqual(['PRs']);
    expect(html).toMatch(/data-tab="pulls"[^>]*class="workspace-tab active"/);
    expect(html).not.toMatch(/data-tab="inbox"[^>]*active/);
  });

  it('shows PRs with no count and lights only Inbox on the Inbox', () => {
    const html = renderNav({ pullsPage: false, inboxCount: 3 });
    expect(litLabels(html)).toEqual(['Inbox']);
    const pullsButton = html.match(/<button data-tab="pulls"[\s\S]*?<\/button>/);
    expect(pullsButton).not.toBeNull();
    expect(pullsButton![0]).not.toContain('<small');
  });
});
