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

// Remove stale v1 PRs pictures before writing v2 ones; keep all other files.
const OLD_PRS_PNGS = [
  'prs.png',
  'prs-drafts-open.png',
  'prs-hover-merge.png',
  'prs-merging.png',
  'prs-empty.png',
  'prs-no-gh.png',
];
for (const name of OLD_PRS_PNGS) {
  const full = path.join(outDir, name);
  if (fs.existsSync(full)) fs.unlinkSync(full);
}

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
  await call('Input.dispatchKeyEvent', {
    type: 'keyDown',
    key,
    code,
    modifiers,
    text: modifiers ? undefined : (key.length === 1 ? key : undefined),
  });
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

async function clickPullTab(label) {
  const pt = await evaluate(`(() => {
    const btn = [...document.querySelectorAll('.th-bar .tm-tab')].find((b) => (b.firstChild?.textContent || b.textContent || '').trim().startsWith(${JSON.stringify(label)}));
    if (!btn) return null;
    const r = btn.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  if (!pt) throw new Error(`Missing tab: ${label}`);
  await mouseClick(pt.x, pt.y);
  await wait(250);
}

const measurePlaceJs = `(() => {
  const r2 = (n) => Math.round(n * 100) / 100;
  const fontOf = (cs) => cs.fontSize + '/' + cs.lineHeight + ' ' + cs.fontFamily.split(',')[0].trim();
  const rectSize = (el) => {
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { w: r2(r.width), h: r2(r.height), x: r2(r.left), y: r2(r.top), right: r2(r.right) };
  };

  // Band & tabs
  const bar = document.querySelector('.th-bar');
  const barRect = bar ? bar.getBoundingClientRect() : null;
  const tab = document.querySelector('.th-bar .tm-tab');
  const activeTab = document.querySelector('.th-bar .tm-tab.on');
  const tabCs = tab ? getComputedStyle(tab) : null;
  const activeTabCs = activeTab ? getComputedStyle(activeTab) : null;

  // Column head row
  const head = document.querySelector('.th-table .row.th-head:not(.th-section)');
  const headRect = head ? head.getBoundingClientRect() : null;
  const headCells = head ? [...head.querySelectorAll('.th-grid > div')].map((el) => {
    const r = el.getBoundingClientRect();
    return { label: (el.textContent || '').trim(), x: r2(r.left), right: r2(r.right), w: r2(r.width) };
  }) : [];

  // Rows
  const allRows = [...document.querySelectorAll('.th-table .row:not(.th-head)')];
  const twoLineRow = allRows.find((r) => r.querySelector('.th-line')) || null;
  const singleLineRow = allRows.find((r) => !r.querySelector('.th-line')) || null;
  const sampleRow = twoLineRow || singleLineRow || null;

  // Title text X using Range on first non-empty text node after .th-slot
  function titleTextX(row) {
    if (!row) return null;
    const cell = row.querySelector('.th-cell-title');
    if (!cell) return null;
    const titleSpan = cell.querySelector('.th-title-text, .dm-name');
    const root = titleSpan || cell;
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    let node;
    while ((node = walker.nextNode())) {
      if (node.parentElement && node.parentElement.closest('.th-slot, .dm-dot')) continue;
      if (node.nodeValue && node.nodeValue.trim()) {
        const range = document.createRange();
        range.selectNodeContents(node);
        const r = range.getBoundingClientRect();
        if (r.width > 0) return r2(r.left);
      }
    }
    return r2(cell.getBoundingClientRect().left + parseFloat(getComputedStyle(cell).paddingLeft));
  }

  // Slot + mark inside slot (prefer a row whose slot is non-empty)
  const slotRow = allRows.find((r) => {
    const s = r.querySelector('.th-slot');
    return s && s.children.length > 0;
  }) || sampleRow;
  const slotEl = slotRow ? slotRow.querySelector('.th-slot') : null;
  const slotMark = slotEl ? slotEl.firstElementChild : null;

  // Status cell (prefer one with .th-st)
  const stRow = allRows.find((r) => r.querySelector('.th-cell-state .th-st')) || sampleRow;
  const stCell = stRow ? stRow.querySelector('.th-cell-state') : null;
  const stMark = stCell ? stCell.querySelector('.th-st') : null;
  const stCs = stCell ? getComputedStyle(stCell) : null;

  // Aside (.th-aside, preferring .th-demand on Inbox)
  const asideEl = document.querySelector('.th-table .row:not(.th-head) .th-aside.th-demand')
    || document.querySelector('.th-table .row:not(.th-head) .th-aside');
  const asideCs = asideEl ? getComputedStyle(asideEl) : null;

  // Project / Repository cell
  const projRow = allRows.find((r) => {
    const p = r.querySelector('.th-cell-proj');
    return p && p.textContent.trim();
  }) || sampleRow;
  const projCell = projRow ? projRow.querySelector('.th-cell-proj') : null;
  const projCs = projCell ? getComputedStyle(projCell) : null;

  // Fourth cell (.th-cell-prio, prefer non-urgent so colour is the stock one)
  const prioRow = allRows.find((r) => {
    const p = r.querySelector('.th-cell-prio');
    return p && p.textContent.trim() && !p.classList.contains('urgent');
  }) || allRows.find((r) => r.querySelector('.th-cell-prio')?.textContent?.trim()) || sampleRow;
  const prioCell = prioRow ? prioRow.querySelector('.th-cell-prio') : null;
  const prioCs = prioCell ? getComputedStyle(prioCell) : null;

  // Time cell (.th-cell-when .th-when)
  const whenRow = allRows.find((r) => r.querySelector('.th-cell-when .th-when')?.textContent?.trim()) || sampleRow;
  const whenEl = whenRow ? whenRow.querySelector('.th-cell-when .th-when') : null;
  const whenCs = whenEl ? getComputedStyle(whenEl) : null;
  const whenRect = whenEl ? whenEl.getBoundingClientRect() : null;

  return {
    band: {
      y: barRect ? r2(barRect.top) : null,
      height: barRect ? r2(barRect.height) : null,
      tabFont: tabCs ? fontOf(tabCs) : null,
      tabLetterSpacing: tabCs ? tabCs.letterSpacing : null,
      tabHeight: tab ? r2(tab.getBoundingClientRect().height) : null,
      activeUnderlineColor: activeTabCs ? activeTabCs.borderBottomColor : null,
    },
    head: {
      y: headRect ? r2(headRect.top) : null,
      height: headRect ? r2(headRect.height) : null,
      columns: headCells,
    },
    rows: {
      twoLineHeight: twoLineRow ? r2(twoLineRow.getBoundingClientRect().height) : null,
      singleLineHeight: singleLineRow ? r2(singleLineRow.getBoundingClientRect().height) : null,
      titleTextX: titleTextX(slotRow),
      slot: rectSize(slotEl),
      slotMark: slotMark ? { tag: slotMark.className, ...rectSize(slotMark) } : null,
      aside: asideCs ? { font: fontOf(asideCs), color: asideCs.color, text: asideEl.textContent.trim() } : null,
    },
    status: {
      mark: rectSize(stMark),
      font: stCs ? fontOf(stCs) : null,
      color: stCs ? stCs.color : null,
      word: stCell ? stCell.textContent.trim() : null,
    },
    proj: {
      font: projCs ? fontOf(projCs) : null,
      color: projCs ? projCs.color : null,
      text: projCell ? projCell.textContent.trim() : null,
    },
    prio: {
      font: prioCs ? fontOf(prioCs) : null,
      color: prioCs ? prioCs.color : null,
      text: prioCell ? prioCell.textContent.trim() : null,
    },
    time: {
      font: whenCs ? fontOf(whenCs) : null,
      color: whenCs ? whenCs.color : null,
      right: whenRect ? r2(whenRect.right) : null,
      text: whenEl ? whenEl.textContent.trim() : null,
    },
  };
})()`;

const measureActionBtnJs = (sel) => `(() => {
  const r2 = (n) => Math.round(n * 100) / 100;
  const el = document.querySelector(${JSON.stringify(sel)});
  if (!el) return null;
  const r = el.getBoundingClientRect();
  const cs = getComputedStyle(el);
  const when = el.closest('.th-cell-when')?.querySelector('.th-when');
  return {
    text: el.textContent.trim(),
    opacity: cs.opacity,
    height: r2(r.height),
    fontSize: cs.fontSize,
    padding: cs.padding,
    border: cs.borderTopWidth + ' ' + cs.borderTopStyle + ' ' + cs.borderTopColor,
    radius: cs.borderRadius,
    color: cs.color,
    right: r2(r.right),
    whenVisibility: when ? getComputedStyle(when).visibility : null,
  };
})()`;

try {
  // 1. Inbox
  await openFixture();
  await clickSelector('[data-tab="inbox"]');
  await restPointer();
  await capture(path.join(outDir, 'inbox.png'));

  const inbox = await evaluate(measurePlaceJs);
  // Check if any Inbox fixture row (Needs you or In progress) has a single-line row or .th-row-act
  let inboxSingleLineExtra = inbox.rows.singleLineHeight;
  let inboxAct = null;
  const findInboxAct = async () => {
    const pt = await evaluate(`(() => {
      const act = document.querySelector('.th-table .row .th-row-act');
      if (!act) return null;
      const row = act.closest('.row');
      const r = row.getBoundingClientRect();
      return { x: r.left + 200, y: r.top + r.height / 2 };
    })()`);
    if (!pt) return null;
    await mouseMove(pt.x, pt.y);
    await wait(150);
    const m = await evaluate(measureActionBtnJs('.th-table .row .th-row-act'));
    await restPointer();
    return m;
  };
  inboxAct = await findInboxAct();
  if (!inboxAct || inboxSingleLineExtra === null) {
    // Also peek at In progress and Done tabs in Inbox for single-line height / .th-row-act
    for (const tabLabel of ['In progress', 'Done']) {
      const clicked = await evaluate(`(() => {
        const btn = [...document.querySelectorAll('.th-bar .tm-tab')].find((b) => b.textContent.trim().startsWith(${JSON.stringify(tabLabel)}));
        if (!btn) return false;
        btn.click();
        return true;
      })()`);
      if (clicked) {
        await wait(250);
        if (inboxSingleLineExtra === null) {
          inboxSingleLineExtra = await evaluate(`(() => {
            const r = [...document.querySelectorAll('.th-table .row:not(.th-head)')].find((row) => !row.querySelector('.th-line'));
            return r ? Math.round(r.getBoundingClientRect().height * 100) / 100 : null;
          })()`);
        }
        if (!inboxAct) inboxAct = await findInboxAct();
      }
    }
    inbox.rows.singleLineHeight = inboxSingleLineExtra;
  }

  // 2. Demands
  await clickSelector('[data-tab="demands"]');
  await restPointer();
  await capture(path.join(outDir, 'demands.png'));
  const demands = await evaluate(measurePlaceJs);

  // 3. PRs (opens on Ready tab)
  await clickSelector('[data-tab="pulls"]');
  await restPointer();
  await capture(path.join(outDir, 'prs-v2.png'));
  const prs = await evaluate(measurePlaceJs);
  const longRepoCheck = await evaluate(`(() => {
    const r2 = (n) => Math.round(n * 100) / 100;
    const row = document.querySelector('.row[data-pr="acme/control-plane-gitops#109"]');
    if (!row) return null;
    const cell = row.querySelector('.th-cell-proj');
    const name = cell?.querySelector('.th-proj-name');
    const num = cell?.querySelector('a.pr-num');
    const nameCs = name ? getComputedStyle(name) : null;
    const numCs = num ? getComputedStyle(num) : null;
    return {
      cellText: cell?.textContent?.trim() ?? null,
      cellWidth: cell ? r2(cell.getBoundingClientRect().width) : null,
      nameText: name?.textContent?.trim() ?? null,
      nameTitle: name?.getAttribute('title') ?? null,
      nameClientWidth: name ? name.clientWidth : null,
      nameScrollWidth: name ? name.scrollWidth : null,
      nameEllipsized: name ? name.scrollWidth > name.clientWidth && nameCs?.textOverflow === 'ellipsis' : false,
      numText: num?.textContent?.trim() ?? null,
      numTitle: num?.getAttribute('title') ?? null,
      numClientWidth: num ? num.clientWidth : null,
      numScrollWidth: num ? num.scrollWidth : null,
      numWhole: num ? num.scrollWidth <= num.clientWidth : false,
      numColor: numCs?.color ?? null,
    };
  })()`);

  // 4. PRs Blocked tab & Drafts tab
  await clickPullTab('Blocked');
  await restPointer();
  const blockedCheck = await evaluate(`({
    activeTab: document.querySelector('.th-bar .tm-tab.on')?.textContent?.trim() ?? null,
    prs: [...document.querySelectorAll('.row[data-pr]')].map((r) => r.getAttribute('data-pr')),
  })`);
  await capture(path.join(outDir, 'prs-v2-blocked.png'));

  await clickPullTab('Drafts');
  await restPointer();
  const draftsCheck = await evaluate(`({
    activeTab: document.querySelector('.th-bar .tm-tab.on')?.textContent?.trim() ?? null,
    prs: [...document.querySelectorAll('.row[data-pr]')].map((r) => r.getAttribute('data-pr')),
  })`);
  await capture(path.join(outDir, 'prs-v2-drafts.png'));

  // Back to Ready tab
  await clickPullTab('Ready');
  await restPointer();
  const readyCheck = await evaluate(`({
    activeTab: document.querySelector('.th-bar .tm-tab.on')?.textContent?.trim() ?? null,
    prs: [...document.querySelectorAll('.row[data-pr]')].map((r) => r.getAttribute('data-pr')),
  })`);

  // 5. Hover first Ready row so Merge appears in the time's place
  const readyRowPt = await evaluate(`(() => {
    const row = document.querySelector('.row[data-pr="acme/kestrel#418"]');
    const r = row.getBoundingClientRect();
    return { x: r.left + 200, y: r.top + r.height / 2 };
  })()`);
  await mouseMove(readyRowPt.x, readyRowPt.y);
  await evaluate(`new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))`);
  await wait(100);
  const prsAct = await evaluate(measureActionBtnJs('.row[data-pr="acme/kestrel#418"] .th-row-act'));
  if (!prsAct || prsAct.opacity !== '1') {
    throw new Error(`Expected Merge hover button opacity 1, got ${JSON.stringify(prsAct)}`);
  }
  await capture(path.join(outDir, 'prs-v2-hover.png'));

  // 6. Click Merge on first Ready row -> capture prs-v2-merging.png (Merging status + Z Undo toast)
  const mergeBtnPt = await evaluate(`(() => {
    const btn = document.querySelector('.row[data-pr="acme/kestrel#418"] .th-row-act');
    const r = btn.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  })()`);
  await mouseClick(mergeBtnPt.x, mergeBtnPt.y);
  await wait(200);
  const duringMergeHold = await evaluate(`({
    statusText: document.querySelector('.row[data-pr="acme/kestrel#418"] .th-cell-state')?.textContent?.trim() ?? null,
    hasActBtn: !!document.querySelector('.row[data-pr="acme/kestrel#418"] .th-row-act'),
    toastText: document.querySelector('.toast')?.textContent?.trim() ?? null,
  })`);
  await capture(path.join(outDir, 'prs-v2-merging.png'));

  // Step 4 check: press Z within 3 seconds -> cancels merge; wait past 3s to prove nothing was sent
  await pressKey('z', 'KeyZ');
  await wait(250);
  const rightAfterZ = await evaluate(`({
    statusText: document.querySelector('.row[data-pr="acme/kestrel#418"] .th-cell-state')?.textContent?.trim() ?? null,
    toastText: document.querySelector('.toast')?.textContent?.trim() ?? null,
    rowStillThere: !!document.querySelector('.row[data-pr="acme/kestrel#418"]'),
  })`);
  await wait(3100);
  const afterHoldWindow = await evaluate(`({
    rowStillThere: !!document.querySelector('.row[data-pr="acme/kestrel#418"]'),
    statusText: document.querySelector('.row[data-pr="acme/kestrel#418"] .th-cell-state')?.textContent?.trim() ?? null,
  })`);

  // Step 4 check: pressing #N in the repository cell does NOT open the thread (opens link via window.open)
  await evaluate(`(() => { window.__OPENED_URLS__ = []; window.open = (u) => { window.__OPENED_URLS__.push(u); return null; }; })()`);
  const numLinkPt = await evaluate(`(() => {
    const a = document.querySelector('.row[data-pr="acme/kestrel#418"] .th-cell-proj a.pr-num');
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

  // Step 4 check: on Blocked tab, pressing a row with a thread opens that thread and Back returns to PRs on Blocked
  await clickPullTab('Blocked');
  const blockedRowPt = await evaluate(`(() => {
    const row = document.querySelector('.row[data-pr="acme/onboard#104"]');
    const r = row.getBoundingClientRect();
    return { x: r.left + 200, y: r.top + r.height / 2 };
  })()`);
  await mouseClick(blockedRowPt.x, blockedRowPt.y);
  await wait(350);
  const threadOpened = await evaluate(`({
    focusedOpen: !!document.querySelector('.focus-pane'),
    headingText: document.querySelector('.workspace-task-header')?.textContent?.trim() ?? '',
  })`);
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
    activeTab: document.querySelector('.th-bar .tm-tab.on')?.textContent?.trim() ?? null,
    hasBlockedRow: !!document.querySelector('.row[data-pr="acme/onboard#104"]'),
  })`);

  // Step 4 check: G then R from Inbox opens PRs
  await clickSelector('[data-tab="inbox"]');
  await wait(250);
  await evaluate('document.activeElement && document.activeElement.blur()');
  await pressKey('g', 'KeyG');
  await wait(80);
  await pressKey('r', 'KeyR');
  await wait(350);
  const afterGR = await evaluate(`({
    title: document.querySelector('.workspace-title')?.textContent ?? null,
    activeTab: document.querySelector('.th-bar .tm-tab.on')?.textContent?.trim() ?? null,
    hasPrsRow: !!document.querySelector('.row[data-pr]'),
  })`);

  // 7. Day-one fixture (?fixtures=1&pulls=dayone -> must open on Blocked)
  await openFixture('&pulls=dayone');
  await clickSelector('[data-tab="pulls"]');
  await restPointer();
  const dayOneCheck = await evaluate(`({
    activeTab: document.querySelector('.th-bar .tm-tab.on')?.textContent?.trim() ?? null,
    prs: [...document.querySelectorAll('.row[data-pr]')].map((r) => r.getAttribute('data-pr')),
  })`);
  await capture(path.join(outDir, 'prs-v2-dayone.png'));

  // 8. Empty fixture (?fixtures=1&pulls=empty)
  await openFixture('&pulls=empty');
  await clickSelector('[data-tab="pulls"]');
  await restPointer();
  await capture(path.join(outDir, 'prs-v2-empty.png'));

  // 9. No-gh fixture (?fixtures=1&pulls=nogh)
  await openFixture('&pulls=nogh');
  await clickSelector('[data-tab="pulls"]');
  await restPointer();
  await capture(path.join(outDir, 'prs-v2-no-gh.png'));

  const pngs = [
    'inbox.png',
    'demands.png',
    'prs-v2.png',
    'prs-v2-blocked.png',
    'prs-v2-drafts.png',
    'prs-v2-hover.png',
    'prs-v2-merging.png',
    'prs-v2-dayone.png',
    'prs-v2-empty.png',
    'prs-v2-no-gh.png',
  ];

  const report = {
    measurements: {
      inbox,
      demands,
      prs,
      longRepo: longRepoCheck,
      hoverAction: { inbox: inboxAct, prs: prsAct },
    },
    interactions: {
      tabs: { ready: readyCheck, blocked: blockedCheck, drafts: draftsCheck },
      dayOneOpensOnBlocked: dayOneCheck,
      mergeHoldAndUndo: { duringMergeHold, rightAfterZ, afterHoldWindow },
      hashClickStaysOnPrs: afterHashClick,
      rowClickOpensThread: threadOpened,
      backReturnsToSameTab: afterBack,
      gThenROpensPrs: afterGR,
    },
    pngs,
  };

  console.log(JSON.stringify(report, null, 2));
} finally {
  box.close();
}
