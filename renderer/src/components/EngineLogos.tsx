// THE CLAUDE AND CODEX MARKS, so an account says at a glance which it is
// (2026-10-14: "I don't know what the C and the X are ... You probably need
// logos"). Shapes from the Lobe Icons set (MIT); the marks themselves are
// Anthropic's, OpenAI's and OpenCode's, used only to name which kind of
// account a row is, the way a sign-in button names its provider.
// MERCURY: and Antigravity's, Google's flat arch, in the text's colour.
import { useId } from 'react';
import { AgentFace } from './AgentFace';
import { CLAUDE_MARK as CLAUDE, CODEX_MARK as CODEX, OPENAI_MARK as OPENAI } from '../engine-marks';
import './harness-mark.css';

const ANTIGRAVITY = 'M21.751 22.607c1.34 1.005 3.35.335 1.508-1.508C17.73 15.74 18.904 1 12.037 1 5.17 1 6.342 15.74.815 21.1c-2.01 2.009.167 2.511 1.507 1.506 5.192-3.517 4.857-9.714 9.715-9.714 4.857 0 4.522 6.197 9.714 9.715z';

// OpenCode's mark, from the same set. A further harness with no mark here draws none.
const OPENCODE = 'M16 6H8v12h8V6zm4 16H4V2h16v20z';

/** Claude's in its orange, and Codex's in its purple to blue (Lobe Icons' codex-color). */
export function EngineLogo({ engine, size = 18 }: { engine: string; size?: number }) {
  const fill = useId();
  if (engine === 'antigravity') return <svg className="engine-logo antigravity" width={size} height={size} viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" aria-hidden="true"><path d={ANTIGRAVITY} /></svg>;
  if (engine === 'opencode') return <svg className="engine-logo opencode" width={size} height={size} viewBox="0 0 24 24" fill="currentColor" fillRule="evenodd" aria-hidden="true"><path clipRule="evenodd" d={OPENCODE} /></svg>;
  // Devin has no mark here: the diamond its Settings page is drawn with, in the text's colour.
  if (engine === 'devin') return <svg className="engine-logo devin" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinejoin="round" aria-hidden="true"><path d="M12 4.5 19.5 12 12 19.5 4.5 12z" /><circle cx="12" cy="12" r="2" /></svg>;
  if (engine !== 'claude' && engine !== 'codex') return null;
  return engine === 'codex'
    ? <svg className="engine-logo codex" width={size} height={size} viewBox="0 0 24 24" fillRule="evenodd" aria-hidden="true">
      <defs><linearGradient id={fill} gradientUnits="userSpaceOnUse" x1="12" x2="12" y1="0" y2="24"><stop stopColor="#B1A7FF" /><stop offset=".5" stopColor="#7A9DFF" /><stop offset="1" stopColor="#3941FF" /></linearGradient></defs>
      <path clipRule="evenodd" fill={`url(#${fill})`} d={CODEX} />
    </svg>
    : <svg className="engine-logo claude" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true"><path fill="#D97757" d={CLAUDE} /></svg>;
}

// The svg fills the tile's 16px inside and its viewBox holds the margin round
// the 11px mark. An 11px svg sat 2.5px in, which Chromium rounds to 3: half a
// pixel right of centre and half a pixel low.
const MARGIN = (24 * 16 / 11 - 24) / 2;
const IN_TILE = `${-MARGIN} ${-MARGIN} ${24 + 2 * MARGIN} ${24 + 2 * MARGIN}`;

/** The harness a thread of yours runs on, as its maker's mark in a small tile; the agent face for one with no mark. */
export function HarnessMark({ engine }: { engine: string }) {
  if (engine !== 'claude' && engine !== 'codex' && engine !== 'antigravity' && engine !== 'opencode') return <AgentFace />;
  return <span className={`harness-mark ${engine}`} aria-hidden="true">
    <svg viewBox={IN_TILE}>{engine === 'codex' ? <path fillRule="evenodd" d={OPENAI} /> : engine === 'antigravity' ? <path fillRule="evenodd" d={ANTIGRAVITY} /> : engine === 'opencode' ? <path fillRule="evenodd" d={OPENCODE} /> : <path d={CLAUDE} />}</svg>
  </span>;
}
