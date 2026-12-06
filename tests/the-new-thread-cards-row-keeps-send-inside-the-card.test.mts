// The new-thread card's bottom row ran off its right edge: Send and its caret
// sat outside the card, over the inbox behind it. Seen on a team, in a project
// with a branch and Demands, once the Fusion chip joined the row. Measured from
// that screenshot (125% zoom, in CSS pixels): project 125, branch 74, demand
// 128, level 127, Fusion 82, Private 88, clip 28, Send 115, so the row needed
// about 134px more than the 680px card. Only Home's box fitted its row; the
// card let it run on. The card now folds chips to their icon, least needed
// first, so every control stays and Send stays inside.
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { build } from 'esbuild';
import { createRequire } from 'node:module';
import { existsSync, readFileSync } from 'node:fs';
import { FOLD_ORDER, foldRank, fitRow, DROP_ORDER } from '../renderer/src/threads/fit-row';
import { hiddenBrowser, KEEPS_OFF_THE_KEYCHAIN } from '../shared/hidden-browser.mts';

const read = (p: string) => readFileSync(new URL(p, import.meta.url), 'utf8');
const card = read('../renderer/src/threads/ThreadComposer.tsx');
const fusionChip = read('../renderer/src/components/FusionChip.tsx');
const composerCss = read('../renderer/src/threads/thread-composer.css');

type Part = { name: string; width: number; folded?: number; drop?: number };

// A row laid out without wrapping: a folded chip keeps its 28px button, a folded key hint is gone.
function row(parts: Part[], room: number) {
  const items = parts.map((p) => {
    const attrs = new Map<string, string>(p.drop ? [['data-drop', String(p.drop)]] : []);
    return {
      name: p.name,
      getAttribute: (n: string) => attrs.get(n) ?? null,
      setAttribute: (n: string, v: string) => { attrs.set(n, v); },
      removeAttribute: (n: string) => { attrs.delete(n); },
      folded: () => attrs.has('data-dropped'),
      width: () => (attrs.has('data-dropped') ? p.folded ?? 0 : p.width),
      droppable: () => attrs.has('data-drop'),
    };
  });
  const used = () => items.reduce((s, i) => s + i.width(), 0) + (items.length - 1) * 6;
  return {
    clientWidth: room,
    get scrollWidth() { return Math.max(room, used()); },
    querySelectorAll: () => items.filter((i) => i.droppable()),
    folded: () => items.filter((i) => i.folded()).map((i) => i.name),
    used,
  };
}

const ON_HER_SCREEN: Part[] = [
  { name: 'project', width: 125 },
  { name: 'branch', width: 74, folded: 28, drop: foldRank('branch') },
  { name: 'demand', width: 128, folded: 28, drop: foldRank('demand') },
  { name: 'priority', width: 127, folded: 28, drop: foldRank('priority') },
  { name: 'fusion', width: 82, folded: 28, drop: foldRank('fusion') },
  { name: 'sees', width: 88, folded: 28, drop: foldRank('sees') },
  { name: 'attach', width: 28 },
  { name: 'send-keys', width: 34, folded: 0, drop: foldRank('send-keys') },
  { name: 'send', width: 81 },
];
// 680px card, 18px and 14px of padding in its row.
const ROOM = 680 - 32;

describe('the new-thread card folds its row to fit', () => {
  it('folds the level first, as Home\'s box hides it first', () => {
    expect(FOLD_ORDER[0]).toBe(DROP_ORDER[0]);
  });

  it('folds nothing when the row fits', () => {
    const r = row(ON_HER_SCREEN, 2000);
    expect(fitRow(r)).toBe(0);
  });

  it('folds only as much as it must, least needed first', () => {
    const r = row(ON_HER_SCREEN, ROOM);
    fitRow(r);
    const folded = r.folded().sort((a, b) => foldRank(a as never) - foldRank(b as never));
    expect(folded).toEqual(FOLD_ORDER.slice(0, folded.length));
    expect(folded.length).toBeLessThan(FOLD_ORDER.length);
    expect(r.used()).toBeLessThanOrEqual(ROOM);
  });

  it('never folds the project or Send', () => {
    expect(FOLD_ORDER).not.toContain('project');
    expect(FOLD_ORDER).not.toContain('send');
  });
});

describe('the card wires the fold', () => {
  it('fits its row in the pop-up card, not only on Home', () => {
    expect(card).toMatch(/useFitRow\(fitBar, true\)/);
  });

  it('gives each foldable chip its rank when it is not Home\'s box', () => {
    expect(card).toContain("data-drop={inline ? dropRank('priority') : foldRank('priority')}");
    expect(card).toContain("data-drop={inline ? undefined : foldRank('demand')}");
    expect(card).toContain("data-drop={inline ? undefined : foldRank('sees')}");
    expect(card).toContain("data-drop={inline ? undefined : foldRank('branch')}");
    expect(card).toContain("drop={inline ? undefined : foldRank('fusion')}");
    expect(card).not.toContain("<kbd data-drop={inline ? dropRank('send-keys') : undefined}>");
    expect(fusionChip).toMatch(/data-drop=\{drop\}/);
  });
});

const require = createRequire(import.meta.url);
let chromium;
try { ({ chromium } = require('playwright')); } catch { /* skipped below */ }
// Playwright's own browser where it is installed, else the app's hidden one.
const executablePath = chromium && (existsSync(chromium.executablePath()) ? chromium.executablePath() : hiddenBrowser());
const browserAvailable = !!executablePath;
const css = read('../renderer/src/styles.css') + composerCss;
const geist = readFileSync(new URL('../renderer/src/assets/fonts/Geist-Variable.woff2', import.meta.url));

let browser;
let bundle: string;
beforeAll(async () => {
  if (!browserAvailable) return;
  bundle = (await build({
    stdin: { contents: `
      import React from 'react';
      import { flushSync } from 'react-dom';
      import { createRoot } from 'react-dom/client';
      import { useRef } from 'react';
      import { foldRank, useFitRow } from './renderer/src/threads/fit-row';
      import { FusionChip } from './renderer/src/components/FusionChip';
      const chip = (rank, text, nameClass = 'tc-chip-text') => (
        <span className="tc-anchor" data-drop={rank}>
          <button type="button" className="tc-chip"><svg width="13" height="13" /><span className={nameClass}>{text}</span></button>
        </span>
      );
      function Card({ fusionOn }) {
        const bar = useRef(null);
        useFitRow(bar, true);
        return <div className="tc-card"><div className="tc-bar tc-fit" ref={bar}>
          {chip(undefined, 'Mercastation', 'tc-chip-name')}
          {chip(foldRank('branch'), 'main', 'tc-chip-name')}
          <span className="tc-anchor tc-demand" data-drop={foldRank('demand')}><button type="button" className="tc-chip"><svg width="13" height="13" /><span className="tc-chip-name">Agent decides</span></button></span>
          {chip(foldRank('priority'), 'Agent decides')}
          <FusionChip active={fusionOn} onToggle={() => {}} labelClassName="tc-chip-text" drop={foldRank('fusion')} />
          {chip(foldRank('sees'), 'Private')}
          <button type="button" className="tc-icon"><svg width="15" height="15" /></button>
          <span className="tc-send"><button type="button" className="tc-send-main">Send <kbd data-drop={foldRank('send-keys')}>⌘↵</kbd></button><button type="button" className="tc-send-caret"><svg width="10" height="10" /></button></span>
        </div></div>;
      }
      window.draw = (o) => flushSync(() => createRoot(document.getElementById('root')).render(<div className="modal-backdrop tc-veil"><Card {...o} /></div>));`,
    resolveDir: process.cwd(), loader: 'tsx' },
    bundle: true, write: false, format: 'iife', jsx: 'automatic', logLevel: 'error',
  })).outputFiles[0].text;
  browser = await chromium.launch({ headless: true, executablePath, args: KEEPS_OFF_THE_KEYCHAIN });
}, 60_000);
afterAll(async () => { await browser?.close(); });

async function measure(o: { fusionOn: boolean }) {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(5_000);
  await page.route('http://card.test/assets/fonts/**', (r) => r.fulfill({ contentType: 'font/woff2', body: geist }));
  await page.route('http://card.test/', (r) => r.fulfill({ contentType: 'text/html',
    body: `<html data-theme="dark"><style>${css}</style><body><div id="root"></div></body></html>` }));
  await page.goto('http://card.test/');
  await page.evaluate(() => document.fonts.load('13px Geist'));
  await page.addScriptTag({ content: bundle });
  await page.evaluate((x) => (window as unknown as { draw: (v: unknown) => void }).draw(x), o);
  await page.waitForTimeout(100);
  const m = await page.evaluate(() => {
    const cardEl = document.querySelector('.tc-card')!;
    const c = cardEl.getBoundingClientRect();
    const send = document.querySelector('.tc-send')!.getBoundingClientRect();
    const chips = [...document.querySelectorAll('.tc-bar .tc-chip')].map((b) => {
      const r = b.getBoundingClientRect();
      const words = b.querySelector('.tc-chip-text, .tc-chip-name')!.getBoundingClientRect();
      return { width: Math.round(r.width), words: Math.round(words.width), top: Math.round(r.top) };
    });
    return { cardWidth: Math.round(c.width), sendInside: send.right <= c.right && send.left >= c.left, chips };
  });
  await page.close();
  return m;
}

describe.skipIf(!browserAvailable)('the card on her screen, drawn with the app\'s own styles', () => {
  for (const fusionOn of [false, true]) {
    it(`keeps Send inside the card with Fusion ${fusionOn ? 'on' : 'off'}`, async () => {
      const m = await measure({ fusionOn });
      expect(m.cardWidth).toBe(680);
      expect(m.sendInside).toBe(true);
    });

    it(`keeps every chip as a button on the one line, with Fusion ${fusionOn ? 'on' : 'off'}`, async () => {
      const m = await measure({ fusionOn });
      expect(m.chips).toHaveLength(6);
      for (const ch of m.chips) expect(ch.width).toBeGreaterThanOrEqual(28);
      expect(new Set(m.chips.map((ch) => ch.top)).size).toBe(1);
      // The project keeps its name; at least one chip had to fold to its icon.
      expect(m.chips[0].words).toBeGreaterThan(40);
      expect(m.chips.some((ch) => ch.words <= 1)).toBe(true);
    });
  }
});
