// The PRs place: open pull requests under Ready, Blocked, and Drafts tabs,
// drawn with the Inbox's own table, row anatomy, status marks, and hover action
// (threads/pages.css) plus the Demands project swatch (demands/demands.css).
import { useContext, useMemo, type KeyboardEvent } from 'react';
import type { PrRow, PullRequestsView } from '../../../shared/pull-requests.mts';
import { HarnessMark } from '../components/EngineLogos';
import { FleetContext, harnessOn } from '../fleet';
import { projectSwatch } from '../threads/composer-rules';
import { updatedWords } from '../threads/page-rules';
import '../threads/pages.css';
import '../demands/demands.css';
import './pulls.css';
import {
  PULL_TABS,
  actionOf,
  emptyWords,
  isMergeHeld,
  pullRowKey,
  repoName,
  statusOf,
  tabCounts,
  tabRows,
  troubleWords,
  type MergeHold,
  type PullTab,
} from './pull-rules';
import type { WorkItem } from '../types';

export interface PullsListProps {
  view: PullRequestsView | null;
  now: number;
  items: readonly WorkItem[];
  tab: PullTab;
  onTab: (tab: PullTab) => void;
  onOpenThread: (item: WorkItem) => void;
  onOpenLink: (url: string) => void;
  onMerge: (row: PrRow) => void;
  onSendBack: (row: PrRow) => void;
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

function PullLine({ row, now, linked, held, sending, onOpenThread, onOpenLink, onMerge, onSendBack }: {
  row: PrRow;
  now: number;
  linked: WorkItem | null;
  held: boolean;
  sending: boolean;
  onOpenThread: (item: WorkItem) => void;
  onOpenLink: (url: string) => void;
  onMerge: (row: PrRow) => void;
  onSendBack: (row: PrRow) => void;
}) {
  const fleet = useContext(FleetContext);
  const openRow = () => {
    if (linked) onOpenThread(linked);
    else onOpenLink(row.url);
  };
  const openedAt = Date.parse(row.createdAt);
  const effectiveRow = (held || sending) && row.busy !== 'merging' ? { ...row, busy: 'merging' as const } : row;
  const status = statusOf(effectiveRow);
  const inactive = held || sending || Boolean(row.busy);
  const action = inactive ? null : actionOf(row);
  const button = action === 'merge'
    ? (
      <button
        type="button"
        className="th-row-act"
        onClick={(e) => { e.stopPropagation(); onMerge(row); }}
      >
        Merge
      </button>
    )
    : action === 'send-back'
      ? (
        <button
          type="button"
          className="th-row-act"
          title="Send back to its thread"
          aria-label="Send back to its thread"
          onClick={(e) => { e.stopPropagation(); onSendBack(row); }}
        >
          Send back
        </button>
      )
      : null;

  return <div
    className="row hovers"
    role="button"
    tabIndex={0}
    data-pr={pullRowKey(row)}
    onClick={openRow}
    onKeyDown={onEnter(openRow)}
  >
    <span className="mark" aria-hidden="true" />
    <div className={`row-main th-grid${row.thread ? ' has-line' : ''}`}>
      <div className="th-cell-title subject with-aside">
        <span className="th-slot">{linked ? <HarnessMark engine={harnessOn(linked, fleet)} /> : null}</span>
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
      <div className={`th-cell-state th-col-state${status.why ? ' has-card' : ''}`}>
        <span className={`th-st s-${status.mark}`} aria-hidden="true" />
        {status.word}
        {status.why && (
          <span className="th-why-card" role="tooltip">
            <b>{status.word}</b>
            <span>{status.why}</span>
          </span>
        )}
      </div>
      {row.thread && <div className="th-line">{row.thread.title}</div>}
      <div className="th-cell-proj th-col-proj" title={row.repo}>
        {row.thread?.product && (
          <i className="dm-sw" style={{ background: projectSwatch(row.thread.product) }} aria-hidden="true" />
        )}
        {repoName(row.repo)}
      </div>
      <div className="th-cell-prio th-col-prio">{row.base}</div>
      <div className={`th-cell-when num${button ? ' has-act' : ''}`}>
        <span className="th-when">{Number.isFinite(openedAt) ? updatedWords(openedAt, now) : ''}</span>
        {button}
      </div>
    </div>
  </div>;
}

export function PullsList({
  view,
  now,
  items,
  tab,
  onTab,
  onOpenThread,
  onOpenLink,
  onMerge,
  onSendBack,
  held,
  sending = EMPTY_SENDING,
}: PullsListProps) {
  const itemsByKey = useMemo(() => {
    const map = new Map<string, WorkItem>();
    for (const item of items) map.set(`${item.product}:${item.id}`, item);
    return map;
  }, [items]);

  const trouble = view ? troubleWords(view.trouble) : null;
  const visibleSource = view && !trouble ? view.rows : [];
  const counts = tabCounts(visibleSource);
  const rows = view && !trouble ? tabRows(view.rows, tab) : [];

  return <>
    <div className="th-bar">
      <div className="tm-tabs">
        {PULL_TABS.map(({ id, label }) => (
          <button
            type="button"
            key={id}
            className={`tm-tab${id === tab ? ' on' : ''}`}
            onClick={() => onTab(id)}
          >
            {label}
            {counts[id] > 0 && <b>{counts[id]}</b>}
          </button>
        ))}
      </div>
    </div>
    <div className="list th-table">
      <div className="row th-head">
        <span className="mark" aria-hidden="true" />
        <div className="row-main th-grid">
          <div>Pull request</div>
          <div className="th-col-state">Status</div>
          <div className="th-col-proj">Repository</div>
          <div className="th-col-prio">Into</div>
          <div className="num">Opened</div>
        </div>
      </div>
      {view === null ? (
        <div className="th-empty"><span>Reading pull requests</span></div>
      ) : trouble ? (
        <div className="th-empty"><span>{trouble}</span></div>
      ) : rows.length === 0 ? (
        <div className="th-empty"><span>{emptyWords(tab)}</span></div>
      ) : (
        rows.map((row) => {
          const key = pullRowKey(row);
          const linked = row.thread ? itemsByKey.get(`${row.thread.product}:${row.thread.id}`) ?? null : null;
          return <PullLine
            key={key}
            row={row}
            now={now}
            linked={linked}
            held={isMergeHeld(held, key)}
            sending={sending.has(key)}
            onOpenThread={onOpenThread}
            onOpenLink={onOpenLink}
            onMerge={onMerge}
            onSendBack={onSendBack}
          />;
        })
      )}
    </div>
  </>;
}
