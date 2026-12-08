// Screenshots, layout measurements, and interaction checks for the PRs place
// beside Inbox and Demands, against the built fixture renderer (`?fixtures=1`).
//
//   CHROME=<binary> node scripts/shot-pulls.mjs <outDir>
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openInbox } from './lib/inbox-harness.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = process.argv[2] ?? path.join(root, 'shots', 'pulls');
fs.mkdirSync(outDir, { recursive: true });

const box = await openInbox({ dist: 'renderer/dist', width: 1440, height: 900, snapshot: {} });
const { origin, call, evaluate, goto, wait, capture } = box;

async function mouseMove(x, y) {
  await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
}
async function mouseClick(x, y) {
  await call('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y, button: 'none' });
  await call('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await call('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}
async function pressKey(key, code, modifiers = 0) {
  await call('Input.dispatchKeyEvent', { type: 'keyDown', key, code, modifiers, text: modifiers ? undefined : (key.length === 1 ? key : undefined) });
  await call('Input.dispatchKeyEvent', { type: 'keyUp', key, code, modifiers });
}

async function openFixture(query = '') {
  const url = `${origin}/?fixtures=1${query}`;
  await goto(url);
  await evaluate(`localStorage.setItem('zero.theme', 'dark')`);
  await goto(url);
  await evaluate(`(async () => { await document.fonts.ready; await new Promise((r) => setTimeout(r, 350)); })()`);
  await wait(500);
}

async function restPointer() {
  await mouseMove(700, 10);
  await wait(450);
}

async function clickSelector(sel) {
  const pt = await evaluate(`(() => {
    const el = document.querySelector(${JSON.stringify(sel)});
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  if (!pt) throw new Error(`Missing element: ${sel}`);
  await mouseClick(pt.x, pt.y);
  await wait(350);
}

const measureRowJs = (rowSel, titleSel) => `(() => {
  const row = document.querySelector(${JSON.stringify(rowSel)});
  if (!row) return null;
  const r = row.getBoundingClientRect();
  const title = row.querySelector(${JSON.stringify(titleSel)}) || row.querySelector('.th-cell-title');
  const tr = title.getBoundingClientRect();
  const cs = getComputedStyle(title);
  return {
    rowHeight: Math.round(r.height * 100) / 100,
    titleX: Math.round(tr.left * 100) / 100,
    fontSize: cs.fontSize,
    fontWeight: cs.fontWeight,
    color: cs.color,
  };
})()`;

const measureHeadJs = (sel) => `(() => {
  const el = document.querySelector(${JSON.stringify(sel)});
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  return {
    y: Math.round(r.top * 100) / 100,
    height: Math.round(r.height * 100) / 100,
    fontSize: cs.fontSize,
    fontFamily: cs.fontFamily.split(',')[0].trim(),
    letterSpacing: cs.letterSpacing,
    color: cs.color,
  };
})()`;

const measureRowStateJs = (rowSel, titleSel) => `(() => {
  const row = document.querySelector(${JSON.stringify(rowSel)});
  if (!row) return null;
  const subject = row.querySelector('.subject') || row.querySelector('.th-cell-title');
  const title = row.querySelector(${JSON.stringify(titleSel)}) || subject;
  const rcs = getComputedStyle(row);
  const scs = getComputedStyle(subject);
  const tcs = getComputedStyle(title);
  return {
    background: rcs.backgroundColor,
    cursor: rcs.cursor,
    subjectTextDecoration: scs.textDecoration,
    titleTextDecoration: tcs.textDecoration,
  };
})()`;

async function measureRowHover(rowSel, titleSel) {
  await restPointer();
  const rest = await evaluate(measureRowStateJs(rowSel, titleSel));
  const pt = await evaluate(`(() => {
    const row = document.querySelector(${JSON.stringify(rowSel)});
    if (!row) return null;
    const r = row.getBoundingClientRect();
    return { x: r.left + 200, y: r.top + r.height / 2 };
  })()`);
  await mouseMove(pt.x, pt.y);
  await wait(150);
  const hover = await evaluate(measureRowStateJs(rowSel, titleSel));
  await restPointer();
  return { rest, hover };
}

const measureBtnJs = (sel) => `(() => {
  const el = document.querySelector(${JSON.stringify(sel)});
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  return {
    height: Math.round(r.height * 100) / 100,
    fontSize: cs.fontSize,
    padding: cs.padding,
    radius: cs.borderRadius,
    background: cs.backgroundColor,
    color: cs.color,
    border: cs.borderColor,
  };
})()`;

try {
  // 1. Inbox
  await openFixture();
  await clickSelector('[data-tab="inbox"]');
  await restPointer();
  await capture(path.join(outDir, 'inbox.png'));

  const inboxRow = await evaluate(measureRowJs('.th-table .row:not(.th-head)', '.th-title-text, .th-cell-title'));
  const inboxSection = await evaluate(measureHeadJs('.th-table .row.th-section'));
  const inboxHead = await evaluate(measureHeadJs('.th-table .row.th-head:not(.th-section)'));
  const inboxHover = await measureRowHover('.th-table .row:not(.th-head):not(.selected)', '.th-title-text, .subject');

  // Check if the fixture Inbox has a hover action button (.th-row-act) on any row
  const inboxActRow = await evaluate(`(() => {
    const act = document.querySelector('.th-table .row .th-row-act');
    if (!act) return null;
    const row = act.closest('.row');
    const r = row.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  let inboxBtn = null;
  if (inboxActRow) {
    await mouseMove(inboxActRow.x, inboxActRow.y);
    await wait(150);
    inboxBtn = await evaluate(measureBtnJs('.th-table .row .th-row-act'));
    await restPointer();
  }

  // 2. Demands
  await clickSelector('[data-tab="demands"]');
  await restPointer();
  await capture(path.join(outDir, 'demands.png'));

  const demandsRow = await evaluate(measureRowJs('.th-table .row:not(.th-head)', '.dm-name'));
  const demandsHead = await evaluate(measureHeadJs('.th-table .row.th-head'));
  const demandsHover = await measureRowHover('.th-table .row:not(.th-head)', '.dm-name');

  // 3. PRs (Drafts folded)
  await clickSelector('[data-tab="pulls"]');
  await restPointer();
  await capture(path.join(outDir, 'prs.png'));

  const prsRow = await evaluate(measureRowJs('.th-table .row[data-pr]', '.th-title-text'));
  const prsHead = await evaluate(measureHeadJs('.th-table .row.th-head:not(.th-section)'));
  const prsSection = await evaluate(measureHeadJs('.th-table .row.th-section'));
  const prsHover = await measureRowHover('.th-table .row[data-pr]', '.th-title-text');

  // Measure head cells vs first row cells for column alignment, plus row heights and at-rest button visibility
  const prsColumns = await evaluate(`(() => {
    const headCells = [...document.querySelectorAll('.th-table.pr-table .row.th-head:not(.th-section) .th-grid > div')];
    const rowCells = [...document.querySelectorAll('.th-table.pr-table .row[data-pr="acme/kestrel#418"] .th-grid > div')];
    const rectOf = (el) => {
      const r = el.getBoundingClientRect();
      return { x: Math.round(r.left * 100) / 100, width: Math.round(r.width * 100) / 100, text: (el.textContent || '').trim() };
    };
    const rowHeights = [...document.querySelectorAll('.th-table.pr-table .row[data-pr]')].map((row) => ({
      pr: row.getAttribute('data-pr'),
      height: Math.round(row.getBoundingClientRect().height * 100) / 100,
    }));
    const atRestButtons = [...document.querySelectorAll('.th-table.pr-table .row[data-pr]')].map((row) => {
      const btn = row.querySelector('.th-row-act');
      const when = row.querySelector('.th-when');
      return {
        pr: row.getAttribute('data-pr'),
        button: btn ? { text: btn.textContent.trim(), opacity: getComputedStyle(btn).opacity, height: Math.round(btn.getBoundingClientRect().height * 100) / 100 } : null,
        whenVisibility: when ? getComputedStyle(when).visibility : null,
      };
    });
    const threads = [...document.querySelectorAll('.th-table.pr-table .pr-thread-btn, .th-table.pr-table .pr-thread-text')].map((el) => ({
      text: el.textContent.trim(),
      clientWidth: Math.round(el.clientWidth * 100) / 100,
      scrollWidth: Math.round(el.scrollWidth * 100) / 100,
      truncated: el.scrollWidth > el.clientWidth,
    }));
    return {
      head: headCells.map(rectOf),
      row: rowCells.map(rectOf),
      rowHeights,
      atRestButtons,
      threads,
    };
  })()`);

  // 4. PRs with Drafts open
  const draftsFoldPt = await evaluate(`(() => {
    const btn = [...document.querySelectorAll('.th-fold')].find((b) => b.textContent.includes('Drafts'));
    if (!btn) return null;
    const r = btn.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  await mouseClick(draftsFoldPt.x, draftsFoldPt.y);
  await restPointer();
  await capture(path.join(outDir, 'prs-drafts-open.png'));
  // Fold Drafts back so prs-hover-merge matches the default screen
  await mouseClick(draftsFoldPt.x, draftsFoldPt.y);
  await wait(150);

  // 5. Hover first Ready row (Merge button) + measure Merge and Send back buttons
  const readyRowPt = await evaluate(`(() => {
    const row = document.querySelector('.row[data-pr="acme/kestrel#418"]');
    const r = row.getBoundingClientRect();
    return { x: r.left + 200, y: r.top + r.height / 2 };
  })()`);
  await mouseMove(readyRowPt.x, readyRowPt.y);
  await wait(200);
  await capture(path.join(outDir, 'prs-hover-merge.png'));
  const mergeBtn = await evaluate(measureBtnJs('.row[data-pr="acme/kestrel#418"] .th-row-act'));

  const sendBackRowPt = await evaluate(`(() => {
    const row = document.querySelector('.row[data-pr="acme/onboard#104"]');
    const r = row.getBoundingClientRect();
    return { x: r.left + 200, y: r.top + r.height / 2 };
  })()`);
  await mouseMove(sendBackRowPt.x, sendBackRowPt.y);
  await wait(150);
  const sendBackBtn = await evaluate(measureBtnJs('.row[data-pr="acme/onboard#104"] .th-row-act'));

  // 6. Click Merge on first Ready row -> capture prs-merging.png -> cancel with Z
  await mouseMove(readyRowPt.x, readyRowPt.y);
  await wait(100);
  const mergeBtnPt = await evaluate(`(() => {
    const btn = document.querySelector('.row[data-pr="acme/kestrel#418"] .th-row-act');
    const r = btn.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  await mouseClick(mergeBtnPt.x, mergeBtnPt.y);
  await wait(200);
  await capture(path.join(outDir, 'prs-merging.png'));
  // Cancel merge with Z so row stays for interaction checks
  await pressKey('z', 'KeyZ');
  await wait(200);

  // 7. Interaction checks (Step 5)
  // 7a. Pressing #<number> does NOT open the thread (and calls window.open)
  await evaluate(`(() => { window.__OPENED_URLS__ = []; window.open = (u) => { window.__OPENED_URLS__.push(u); return null; }; })()`);
  const numLinkPt = await evaluate(`(() => {
    const a = document.querySelector('.row[data-pr="acme/kestrel#418"] a.pr-num');
    const r = a.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  await mouseClick(numLinkPt.x, numLinkPt.y);
  await wait(250);
  const afterHashClick = await evaluate(`({
    focusedOpen: !!document.querySelector('.focus-pane'),
    title: document.querySelector('.workspace-title')?.textContent ?? null,
    openedUrls: window.__OPENED_URLS__,
  })`);

  // 7b. Pressing a row with a thread opens that thread and Back returns to PRs
  await mouseClick(readyRowPt.x, readyRowPt.y);
  await wait(350);
  const threadOpened = await evaluate(`({
    focusedOpen: !!document.querySelector('.focus-pane'),
    headingText: document.querySelector('.workspace-task-header')?.textContent?.trim() ?? '',
  })`);
  // Click Back button (or press Escape) to return to PRs
  const backClicked = await evaluate(`(() => {
    const btn = document.querySelector('.th-back, .workspace-back');
    if (btn) { btn.click(); return btn.className; }
    return null;
  })()`);
  if (!backClicked) await pressKey('Escape', 'Escape');
  await wait(300);
  const afterBack = await evaluate(`({
    backButton: ${JSON.stringify(backClicked)},
    focusedOpen: !!document.querySelector('.focus-pane'),
    title: document.querySelector('.workspace-title')?.textContent ?? null,
    hasPrsRow: !!document.querySelector('.row[data-pr="acme/kestrel#418"]'),
  })`);

  // 7c. G then R from Inbox opens PRs
  await clickSelector('[data-tab="inbox"]');
  await wait(250);
  await evaluate('document.activeElement && document.activeElement.blur()');
  await pressKey('g', 'KeyG');
  await wait(80);
  await pressKey('r', 'KeyR');
  await wait(350);
  const afterGR = await evaluate(`({
    title: document.querySelector('.workspace-title')?.textContent ?? null,
    hasPrsRow: !!document.querySelector('.row[data-pr="acme/kestrel#418"]'),
  })`);

  // 7d. ⌘K typing "prs" shows "Go to PRs"
  await pressKey('k', 'KeyK', 4); // Meta=4 in CDP Input.dispatchKeyEvent
  await wait(250);
  await evaluate(`(() => {
    const input = document.querySelector('.palette-input');
    if (!input) return;
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set;
    setter.call(input, 'prs');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await wait(250);
  const paletteResult = await evaluate(`({
    open: !!document.querySelector('.palette-backdrop'),
    labels: [...document.querySelectorAll('.palette-label')].map((e) => e.textContent),
  })`);

  // 8. Empty state (?fixtures=1&pulls=empty)
  await openFixture('&pulls=empty');
  await clickSelector('[data-tab="pulls"]');
  await restPointer();
  await capture(path.join(outDir, 'prs-empty.png'));

  // 9. Missing gh state (?fixtures=1&pulls=nogh)
  await openFixture('&pulls=nogh');
  await clickSelector('[data-tab="pulls"]');
  await restPointer();
  await capture(path.join(outDir, 'prs-no-gh.png'));

  const report = {
    measurements: {
      rows: { inbox: inboxRow, demands: demandsRow, prs: prsRow },
      columnHeads: { inbox: inboxHead, demands: demandsHead, prs: prsHead },
      columnHeadY: { inbox: inboxHead?.y ?? null, demands: demandsHead?.y ?? null, prs: prsHead?.y ?? null },
      hover: { demands: demandsHover, inbox: inboxHover, prs: prsHover },
      sectionHeads: { inbox: inboxSection, prs: prsSection },
      buttons: { inboxRowAct: inboxBtn, merge: mergeBtn, sendBack: sendBackBtn },
      prsColumns,
    },
    interactions: {
      hashClickStaysOnPrs: afterHashClick,
      rowClickOpensThread: threadOpened,
      backReturnsToPrs: afterBack,
      gThenROpensPrs: afterGR,
      cmdKShowsGoToPrs: paletteResult,
    },
    pngs: ['inbox.png', 'demands.png', 'prs.png', 'prs-drafts-open.png', 'prs-hover-merge.png', 'prs-merging.png', 'prs-empty.png', 'prs-no-gh.png'],
  };

  console.log(JSON.stringify(report, null, 2));
} finally {
  box.close();
}
