// The PRs place: open pull requests grouped under Ready to merge, Blocked, and
// Drafts, using the Inbox's own table and section classes (threads/pages.css).
import { useMemo, useState, type KeyboardEvent } from 'react';
import type { PrGroup, PrRow, PullRequestsView } from '../../../shared/pull-requests.mts';
import { updatedWords } from '../threads/page-rules';
import '../threads/pages.css';
import './pulls.css';
import { actionOf, isMergeHeld, pullRowKey, sectionsOf, statusWords, troubleWords, type MergeHold } from './pull-rules';
import type { WorkItem } from '../types';

export interface PullsListProps {
  view: PullRequestsView | null;
  now: number;
  items: readonly WorkItem[];
  onOpenThread: (item: WorkItem) => void;
  onOpenLink: (url: string) => void;
  onMerge: (row: PrRow) => void;
  onSendBack: (row: PrRow) => void;
  onCheckAgain: () => void;
  held: MergeHold;
  sending?: ReadonlySet<string>;
}

const EMPTY_SENDING: ReadonlySet<string> = new Set();

const onEnter = (run: () => void) => (e: KeyboardEvent) => {
  if (e.target !== e.currentTarget) return;
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    run();
  }
};

// Faithful copy of Pages.tsx's SectionHead: Pages.tsx hardcodes timeHeading(tab)
// ('Sent' / 'Back' / 'Done') in the trailing cell, whereas this table carries
// 'Opened' in its own column head above the sections.
function PullSectionHead({ label, count, folded, onFold }: { label: string; count: number; folded: boolean; onFold: () => void }) {
  return <div className={`row th-head th-section${folded ? ' folded' : ''}`}>
    <span className="mark" aria-hidden="true" />
    <div className="row-main th-grid">
      <div><button type="button" className="th-fold" aria-expanded={!folded} onClick={onFold}>
        <svg className="th-fold-mark" width="9" height="9" viewBox="0 0 10 10" aria-hidden="true"><path d="M2 3.5 5 6.5 8 3.5" fill="none" stroke="currentColor" strokeWidth="1.4" /></svg>
        {label}{count > 0 && <b>{count}</b>}
      </button></div>
      <div className="th-col-state" /><div className="th-col-proj" /><div className="th-col-prio" /><div className="num" /><div className="pr-col-act" />
    </div>
  </div>;
}

function PullLine({ row, now, linked, held, merging, onOpenThread, onOpenLink, onMerge, onSendBack }: {
  row: PrRow;
  now: number;
  linked: WorkItem | null;
  held: boolean;
  merging: boolean;
  onOpenThread: (item: WorkItem) => void;
  onOpenLink: (url: string) => void;
  onMerge: (row: PrRow) => void;
  onSendBack: (row: PrRow) => void;
}) {
  const openRow = () => {
    if (linked) onOpenThread(linked);
    else onOpenLink(row.url);
  };
  const openedAt = Date.parse(row.createdAt);
  const heldMerge = !merging && held;
  const sentBack = !merging && !heldMerge && row.busy === 'sent-back';
  const action = actionOf(row);
  const button = merging
    ? <button
      type="button"
      className="th-row-act pr-act-merge"
      disabled
      onClick={(e) => { e.stopPropagation(); }}
    >
      Merging…
    </button>
    : heldMerge
      ? <button
        type="button"
        className="th-row-act pr-act-merge"
        disabled
        onClick={(e) => { e.stopPropagation(); }}
      >
        Merge
      </button>
      : sentBack
        ? <button
          type="button"
          className="th-row-act"
          disabled
          onClick={(e) => { e.stopPropagation(); }}
        >
          Sent back
        </button>
        : action === 'merge'
          ? <button
            type="button"
            className="th-row-act pr-act-merge"
            onClick={(e) => { e.stopPropagation(); onMerge(row); }}
          >
            Merge
          </button>
          : action === 'send-back'
            ? <button
              type="button"
              className="th-row-act"
              title="Send back to its thread"
              aria-label="Send back to its thread"
              onClick={(e) => { e.stopPropagation(); onSendBack(row); }}
            >
              Send back
            </button>
            : null;
  return <div
    className="row"
    role="button"
    tabIndex={0}
    data-pr={pullRowKey(row)}
    onClick={openRow}
    onKeyDown={onEnter(openRow)}
  >
    <span className="mark" aria-hidden="true" />
    <div className="row-main th-grid">
      <div className="th-cell-title subject with-aside">
        <span className="th-title-text">{row.title}</span>
        <span className="th-aside-box">
          <a
            className="th-aside pr-num"
            href={row.url}
            target="_blank"
            rel="noreferrer"
            onClick={(e) => { e.preventDefault(); e.stopPropagation(); onOpenLink(row.url); }}
          >
            #{row.number}
          </a>
        </span>
      </div>
      <div className="th-cell-state">{statusWords(row)}</div>
      <div className="th-cell-proj th-col-proj">{row.repo}</div>
      <div className="th-cell-prio th-col-prio pr-thread">
        {row.thread ? (
          linked ? (
            <button
              type="button"
              className="pr-thread-btn"
              onClick={(e) => { e.stopPropagation(); onOpenThread(linked); }}
            >
              {row.thread.title}
            </button>
          ) : (
            <span className="pr-thread-text">{row.thread.title}</span>
          )
        ) : null}
      </div>
      <div className="th-cell-when num">
        <span className="th-when">{Number.isFinite(openedAt) ? updatedWords(openedAt, now) : ''}</span>
      </div>
      <div className={`pr-cell-act${merging || sentBack ? ' pr-busy' : ''}`}>
        {button}
      </div>
    </div>
  </div>;
}

export function PullsList({ view, now, items, onOpenThread, onOpenLink, onMerge, onSendBack, onCheckAgain, held, sending = EMPTY_SENDING }: PullsListProps) {
  const [folded, setFolded] = useState<Record<PrGroup, boolean>>({
    ready: false,
    blocked: false,
    draft: true,
  });
  const toggleFold = (group: PrGroup) => {
    setFolded((was) => ({ ...was, [group]: !was[group] }));
  };

  const itemsByKey = useMemo(() => {
    const map = new Map<string, WorkItem>();
    for (const item of items) map.set(`${item.product}:${item.id}`, item);
    return map;
  }, [items]);

  const asking = Boolean(view?.asking);
  const bar = <div className="th-bar">
    <div className="tm-tabs" />
    <button
      type="button"
      className="th-scope pr-check-again"
      disabled={asking}
      onClick={onCheckAgain}
    >
      {asking ? 'Checking…' : 'Check again'}
    </button>
  </div>;

  const head = <div className="row th-head">
    <span className="mark" aria-hidden="true" />
    <div className="row-main th-grid">
      <div>Pull request</div>
      <div className="th-col-state">Status</div>
      <div className="th-col-proj">Repository</div>
      <div className="th-col-prio">Thread</div>
      <div className="num">Opened</div>
      <div className="pr-col-act" />
    </div>
  </div>;

  if (view === null) {
    return <>
      {bar}
      <div className="th-empty"><span>Loading pull requests…</span></div>
    </>;
  }

  const trouble = troubleWords(view.trouble);
  if (trouble && (view.trouble === 'no-gh' || view.trouble === 'signed-out')) {
    return <>
      {bar}
      <div className="th-empty pr-empty">
        <span>{trouble.words}</span>
        {trouble.action && <button type="button" className="th-new" onClick={() => onOpenLink(trouble.action!.link)}>{trouble.action.label}</button>}
      </div>
    </>;
  }

  const sections = sectionsOf(view.rows);
  if (sections.length === 0) {
    return <>
      {bar}
      {trouble && view.trouble === 'offline' && <div className="pr-offline">{trouble.words}</div>}
      <div className="th-empty"><span>No open pull requests.</span></div>
    </>;
  }

  return <>
    {bar}
    <div className="list th-table pr-table">
      {trouble && view.trouble === 'offline' && <div className="pr-offline">{trouble.words}</div>}
      {head}
      {sections.map((section) => {
        const isFolded = folded[section.group];
        return <div key={section.group}>
          <PullSectionHead
            label={section.label}
            count={section.rows.length}
            folded={isFolded}
            onFold={() => toggleFold(section.group)}
          />
          {!isFolded && section.rows.map((row) => {
            const key = pullRowKey(row);
            const linked = row.thread ? itemsByKey.get(`${row.thread.product}:${row.thread.id}`) ?? null : null;
            const isHeld = isMergeHeld(held, key);
            const merging = row.busy === 'merging' || sending.has(key);
            return <PullLine
              key={key}
              row={row}
              now={now}
              linked={linked}
              held={isHeld}
              merging={merging}
              onOpenThread={onOpenThread}
              onOpenLink={onOpenLink}
              onMerge={onMerge}
              onSendBack={onSendBack}
            />;
          })}
        </div>;
      })}
    </div>
  </>;
}
