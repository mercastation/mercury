import { useEffect, useState } from 'react';
import { api } from '../api';
import { onPhone } from '../phone-screen';
import { oneAtATime, pollEvery } from '../phone-polls';
import {
  ROLE_IDS,
  ROLE_SPECS,
  roleEngineLabel,
  type RoleThreadSnapshot,
} from '../../../shared/model-roles.mts';
import './role-timeline.css';

const EMPTY: RoleThreadSnapshot = {
  exchanges: [],
  active: [],
  totals: { exchanges: 0, durationMs: 0, byRole: {}, totalTokens: 0, changedFiles: [] },
};

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms}ms`;
  const s = ms / 1000;
  return s < 60 ? `${s.toFixed(1)}s` : `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`;
}

function formatTokens(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M tok`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k tok`;
  return `${n} tok`;
}

function snippet(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
}

export function RoleTimeline({
  itemId,
  running,
  updatedAt,
}: {
  itemId: string;
  running: boolean;
  updatedAt?: number;
}) {
  const [data, setData] = useState<RoleThreadSnapshot>(EMPTY);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    let live = true;
    const read = oneAtATime(() => api.roleThread({ id: itemId }).then((res) => {
      if (live) setData(res);
    }).catch(() => {}));
    read();
    if (!running) return () => { live = false; };
    const timer = setInterval(read, pollEvery(2500, onPhone()));
    return () => {
      live = false;
      clearInterval(timer);
    };
  }, [itemId, running, updatedAt]);

  if (data.exchanges.length === 0 && data.active.length === 0) return null;

  const { totals } = data;
  const metaParts = [
    totals.exchanges > 0 ? `${totals.exchanges} ${totals.exchanges === 1 ? 'exchange' : 'exchanges'}` : '',
    totals.durationMs > 0 ? formatDuration(totals.durationMs) : '',
    totals.totalTokens > 0 ? formatTokens(totals.totalTokens) : '',
    totals.changedFiles.length > 0 ? `${totals.changedFiles.length} ${totals.changedFiles.length === 1 ? 'file' : 'files'}` : '',
  ].filter(Boolean);

  return (
    <section className="role-tl" aria-label="Specialist role conversation">
      <button
        type="button"
        className="role-tl-head"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className="role-tl-title">Specialist roles</span>
        {metaParts.length > 0 && <span className="role-tl-meta">{metaParts.join(' · ')}</span>}
        <span className="role-tl-badges">
          {ROLE_IDS.filter((r) => (totals.byRole[r] ?? 0) > 0).map((r) => (
            <span key={r} className="role-tl-pill">{ROLE_SPECS[r].label} ×{totals.byRole[r]}</span>
          ))}
        </span>
        <span className="role-tl-caret">{open ? 'Hide' : 'Show'}</span>
      </button>

      {data.active.length > 0 && (
        <div className="role-tl-live">
          {data.active.map((call) => (
            <div key={call.id} className="role-tl-active">
              <span className="role-tl-dot" aria-hidden="true" />
              <span className="live-word is-shimmering">
                {ROLE_SPECS[call.toRole].label} ({roleEngineLabel(call.engine)} / {call.model}) running…
              </span>
              <span className="role-tl-active-msg">{snippet(call.message, 90)}</span>
            </div>
          ))}
        </div>
      )}

      {open && data.exchanges.length > 0 && (
        <div className="role-tl-list">
          {data.exchanges.map((ex) => (
            <article key={ex.id} className="role-tl-item">
              <div className="role-tl-item-head">
                <span className="role-tl-route">
                  {ROLE_SPECS[ex.fromRole].label} → {ROLE_SPECS[ex.toRole].label}
                </span>
                <span className="role-tl-engine">
                  {roleEngineLabel(ex.engine)} · {ex.model}{ex.effort ? ` (${ex.effort})` : ''}
                </span>
                <span className="role-tl-time">{formatDuration(ex.durationMs)}</span>
                {ex.truncated && <span className="role-tl-pill">Saved full output</span>}
              </div>
              <div className="role-tl-req">{snippet(ex.message, 220)}</div>
              <div className="role-tl-reply">{snippet(ex.reply, 360)}</div>
              {ex.changedFiles && ex.changedFiles.length > 0 && (
                <div className="role-tl-files">
                  {ex.changedFiles.slice(0, 8).map((f) => (
                    <span key={f} className="role-tl-file">{f}</span>
                  ))}
                  {ex.changedFiles.length > 8 && <span className="role-tl-file">+{ex.changedFiles.length - 8} more</span>}
                </div>
              )}
              {ex.diffStat && <pre className="role-tl-diff">{ex.diffStat}</pre>}
            </article>
          ))}
        </div>
      )}
    </section>
  );
}
