// Configurable specialist roles that converse on the same thread using each
// provider's own subscription (Claude Code, Antigravity, Devin, Codex).
// Pure and renderer-safe: no filesystem, process, or transport imports.

export const ROLE_IDS = Object.freeze(['architect', 'orchestrator', 'implementer', 'explorer'] as const);
export type RoleId = (typeof ROLE_IDS)[number];

export const ROLE_ENGINES = Object.freeze(['claude', 'antigravity', 'devin', 'codex'] as const);
export type RoleEngine = (typeof ROLE_ENGINES)[number];

export type RoleAccess = 'read' | 'write' | 'lead';

export interface RoleSpec {
  readonly id: RoleId;
  readonly label: string;
  readonly summary: string;
  readonly access: RoleAccess;
  readonly mandate: string;
}

export interface RoleAssignment {
  engine: RoleEngine;
  model: string;
  effort: string | null;
  enabled: boolean;
}

export interface ModelRolesConfig {
  enabled: boolean;
  roles: Record<RoleId, RoleAssignment>;
}

export interface RoleExchangeSummary {
  ts: number;
  fromRole: RoleId;
  toRole: RoleId;
  engine: RoleEngine;
  model: string;
  effort: string | null;
  message: string;
  reply: string;
  durationMs: number;
  truncated?: boolean;
  artifactPath?: string | null;
  fullChars?: number;
  changedFiles?: string[];
  diffStat?: string | null;
}

export interface ActiveRoleCall {
  id: string;
  pid: number;
  fromRole: RoleId;
  toRole: RoleId;
  engine: RoleEngine;
  model: string;
  effort: string | null;
  message: string;
  startedAt: number;
}

export interface RoleThreadTotals {
  exchanges: number;
  durationMs: number;
  byRole: Partial<Record<RoleId, number>>;
  totalTokens: number;
  changedFiles: string[];
}

export interface RoleThreadSnapshot {
  exchanges: Array<RoleExchangeSummary & { id: string; sessionId: string | null; usage?: Record<string, unknown> | null }>;
  active: ActiveRoleCall[];
  totals: RoleThreadTotals;
}

export const MAX_ROLE_DEPTH = 2;

/** The role tools' words, the same on the Mac (mcp/tools.mts) and in a cloud run (mcp/roles-cloud-host.mts). */
export const ROLE_TOOL_TEXT = Object.freeze({
  listRoles: 'List the specialist model roles configured for multi-agent work on this thread (architect, orchestrator, implementer, explorer), which local subscription CLI each uses, whether it is installed, and optionally the recent role conversation history on this thread.',
  includeHistory: 'include recent role-to-role exchanges on this thread',
  askRole: 'Delegate one task to a specialist subagent (`explorer`, `architect`, `implementer`) on this same thread and shared working folder, running on that role\'s own local subscription (Claude Code, Antigravity, Devin, or Codex) to save this session\'s plan limits. Prefer `ask_role` / `ask_roles` over built-in subagents (`Agent` / `invoke_subagent`) and over running bulk exploration or multi-file edits yourself. Read-only roles (`explorer`, `architect`) never edit files; `implementer` edits the task branch directly and returns `changedFiles` and `diffStat`.',
  role: 'specialist role to spawn: explorer (cheap/fast search & reading), architect (design & review), implementer (code, tests & writing), or orchestrator',
  message: 'clear, self-contained request or follow-up message for this specialist subagent',
  context: 'optional concise extra context (file paths, constraints, or decisions)',
  continueSession: 'continue this role\'s existing conversation on this thread when idle (default true; parallel calls of the same role start fresh automatically)',
  timeoutSeconds: 'maximum wait in seconds (default 300, max 600)',
  askRoles: 'Spawn 2 to 6 specialist subagents IN TRUE PARALLEL inside one turn on this thread and shared working folder (for example 2–4 `explorer` subagents across independent modules or repos, or `explorer` + `architect` together). Much faster than separate `ask_role` calls because all read-only specialists run concurrently; write roles (`implementer`) serialize automatically to avoid file conflicts.',
  tasks: 'parallel specialist tasks to launch together',
});
export const DIRECT_REPLY_CHAR_CAP = 6_000;
export const DIFF_STAT_CHAR_CAP = 2_000;

export const ROLE_ENGINE_LABELS: Readonly<Record<RoleEngine, string>> = Object.freeze({
  claude: 'Claude Code',
  antigravity: 'Antigravity',
  devin: 'Devin',
  codex: 'Codex',
});

export const ROLE_SPECS: Readonly<Record<RoleId, RoleSpec>> = Object.freeze({
  architect: {
    id: 'architect',
    label: 'Architect',
    summary: 'Solutions, architecture, and engineering design only (read-only)',
    access: 'read',
    mandate: 'Focus strictly on architecture, engineering trade-offs, invariants, and solution design. Inspect files as needed, never edit files, and return a concrete, concise design.',
  },
  orchestrator: {
    id: 'orchestrator',
    label: 'Orchestrator',
    summary: 'Leads the thread, delegates work across roles, and reviews results',
    access: 'lead',
    mandate: 'Coordinate specialists on this thread: send codebase exploration to explorer, architecture decisions to architect, and implementation/writing to implementer. Keep your own context lean and verify results.',
  },
  implementer: {
    id: 'implementer',
    label: 'Implementer',
    summary: 'Writes code, tests, and prose directly in the shared task folder',
    access: 'write',
    mandate: 'Implement the requested code, tests, or writing directly in the shared working folder following the given design. Report the files changed and verification performed concisely.',
  },
  explorer: {
    id: 'explorer',
    label: 'Explorer',
    summary: 'Fast, low-cost codebase search, file reading, and mechanical gathering (read-only)',
    access: 'read',
    mandate: 'Do fast codebase exploration, searching, reading, and mechanical fact-gathering. Never edit files. Return compact, high-signal findings with exact file paths and line numbers.',
  },
});

export function defaultModelRoles(): ModelRolesConfig {
  return {
    enabled: false,
    roles: {
      architect: { engine: 'claude', model: 'fable', effort: 'high', enabled: true },
      orchestrator: { engine: 'claude', model: 'opus', effort: 'medium', enabled: true },
      implementer: { engine: 'antigravity', model: 'gemini-4-neon', effort: 'high', enabled: true },
      explorer: { engine: 'devin', model: 'swe-2-1', effort: 'medium', enabled: true },
    },
  };
}

export function isRoleId(value: unknown): value is RoleId {
  return typeof value === 'string' && (ROLE_IDS as readonly string[]).includes(value);
}

export function isRoleEngine(value: unknown): value is RoleEngine {
  return typeof value === 'string' && (ROLE_ENGINES as readonly string[]).includes(value);
}

export function roleEngineLabel(engine: RoleEngine): string {
  return ROLE_ENGINE_LABELS[engine] ?? engine;
}

/** Engines of enabled roles while model roles are turned on. */
export function roleEnginesInUse(raw: unknown): Set<RoleEngine> {
  const cfg = normalizeModelRoles(raw);
  if (!cfg.enabled) return new Set();
  const used = new Set<RoleEngine>();
  for (const id of ROLE_IDS) {
    if (cfg.roles[id].enabled) used.add(cfg.roles[id].engine);
  }
  return used;
}

const VALID_EFFORTS = new Set(['low', 'medium', 'high', 'xhigh', 'max', 'ultra']);
const SAFE_MODEL_RE = /^[a-z0-9][a-z0-9._:/-]{0,79}$/i;

function normalizeEffort(value: unknown, fallback: string | null): string | null {
  if (value === null || value === '') return null;
  if (typeof value !== 'string') return fallback;
  const clean = value.trim().toLowerCase();
  if (!clean) return null;
  return VALID_EFFORTS.has(clean) ? clean : fallback;
}

function normalizeModel(value: unknown, fallback: string): string {
  if (typeof value !== 'string') return fallback;
  const clean = value.trim();
  return SAFE_MODEL_RE.test(clean) ? clean : fallback;
}

export function normalizeModelRoles(raw: unknown): ModelRolesConfig {
  const base = defaultModelRoles();
  if (!raw || typeof raw !== 'object') return base;
  const obj = raw as { enabled?: unknown; roles?: unknown };
  const rolesRaw = obj.roles && typeof obj.roles === 'object' ? (obj.roles as Record<string, unknown>) : {};
  const roles = { ...base.roles };
  for (const id of ROLE_IDS) {
    const fallback = base.roles[id];
    const entry = rolesRaw[id];
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as { engine?: unknown; model?: unknown; effort?: unknown; enabled?: unknown };
    roles[id] = {
      engine: isRoleEngine(item.engine) ? item.engine : fallback.engine,
      model: normalizeModel(item.model, fallback.model),
      effort: 'effort' in item ? normalizeEffort(item.effort, fallback.effort) : fallback.effort,
      enabled: typeof item.enabled === 'boolean' ? item.enabled : fallback.enabled,
    };
  }
  return {
    enabled: obj.enabled === true,
    roles,
  };
}

export function describeAssignment(role: RoleId, assignment: RoleAssignment): string {
  const spec = ROLE_SPECS[role];
  const effort = assignment.effort ? ` (${assignment.effort})` : '';
  const access = spec.access === 'read' ? 'read-only' : spec.access === 'write' ? 'read/write' : 'lead';
  return `- ${role} (${spec.label}, ${access}): ${roleEngineLabel(assignment.engine)} / ${assignment.model}${effort} — ${spec.summary}`;
}

/** System-prompt block added to threads when model roles are enabled. */
export function rolesBrief(config: ModelRolesConfig, { currentRole = 'orchestrator' }: { currentRole?: RoleId | null } = {}): string {
  if (!config.enabled) return '';
  const active = ROLE_IDS.filter((id) => config.roles[id].enabled);
  if (active.length < 2) return '';
  const specialists = currentRole === 'orchestrator'
    ? active.filter((id) => id !== 'orchestrator')
    : active;
  if (specialists.length === 0) return '';
  const hasExplorer = config.roles.explorer.enabled;
  const hasArchitect = config.roles.architect.enabled;
  const hasImplementer = config.roles.implementer.enabled;
  const lines = [
    '# MANDATORY ORCHESTRATOR MODE — DO NOT DO WORK DIRECTLY',
    '',
    'Multi-model orchestration is ENABLED on this thread. Whichever model started this thread is strictly the **Orchestrator** leading it. Delegate work via `ask_role` (one specialist) or `ask_roles` (2–6 specialists in true parallel) to the configured specialist subagents below (each runs on its own local subscription inside this same working folder and thread):',
    ...specialists.map((id) => describeAssignment(id, config.roles[id])),
    '',
    'HARD RULES (NON-NEGOTIABLE — APPLY BY DEFAULT ON EVERY TURN):',
    '- **Act as Orchestrator, NEVER as sole worker.** Your job is to plan the split, dispatch specialists via `ask_role` / `ask_roles`, verify results, and synthesize the final answer while keeping your own context and plan quota small.',
  ];
  if (hasExplorer) {
    lines.push('- **NEVER probe with `Bash`, `Read`, `Grep`, or `Glob` before delegating.** Whenever the answer requires inspecting files, docs, memory, git history, or codebase structure — even for short questions like counting features, checking commits, or reading one repo — you MUST dispatch `explorer` via `ask_role` or `ask_roles` as your **very first action** (right alongside `claim_work_item`).');
    lines.push('- **Choose subagent count and fan out with `ask_roles`.** Launch 1 `explorer` via `ask_role` for one focused area, or **`ask_roles` with 2–4 `explorer` tasks in parallel** (one per module, directory, repo, or independent question) whenever the task spans multiple areas.');
  }
  if (hasArchitect) {
    lines.push('- **Consult `architect` for design & review.** Before non-trivial architecture choices, multi-file refactors, or independent code/infra reviews, call `architect` via `ask_role` (or pair it with `explorer` inside `ask_roles`).');
  }
  if (hasImplementer) {
    lines.push('- **Delegate code edits, tests, and long writing to `implementer`.** Do NOT edit multi-file code or write tests yourself when `implementer` is enabled — it edits this same task branch directly and returns `changedFiles` + `diffStat`. Write roles serialize automatically on the shared folder.');
  }
  lines.push(
    '- **Prefer `ask_role` / `ask_roles` over built-in subagents (`Agent`, `invoke_subagent`).** Built-in subagents burn this session\'s own plan limits; `ask_role` / `ask_roles` route to the specialist\'s separate subscription. Only use a built-in subagent when project rules explicitly require a specific named repo agent.',
    '- **Load `ask_role` and `ask_roles` on Turn 1 when MCP tools are deferred.** If your CLI defers MCP tools behind `ToolSearch`, select `ask_role` and `ask_roles` immediately before doing anything else. Only skip spawning a specialist if the request is pure conversation with ZERO repo, file, or git inspection needed. Oversized replies auto-save to an artifact file with a compact preview.',
  );
  if (currentRole && isRoleId(currentRole) && currentRole !== 'orchestrator') {
    lines.push(`- Your role on this turn is \`${currentRole}\`. ${ROLE_SPECS[currentRole].mandate}`);
  }
  return lines.join('\n');
}

/** Focused system instructions handed to a specialist spawned by `ask_role`. */
export function specialistSystemPrompt(
  role: RoleId,
  config: ModelRolesConfig,
  { fromRole = 'orchestrator', depth = 1 }: { fromRole?: RoleId | null; depth?: number } = {},
): string {
  const spec = ROLE_SPECS[role];
  const parts = [
    `You are acting as the "${spec.label}" (${role}) specialist in a multi-agent conversation on the same task thread.`,
    `Requested by: ${fromRole ?? 'orchestrator'}.`,
    spec.mandate,
    'Work inside the current working directory (the shared task folder).',
    'Reply directly to the requesting agent with high-signal, factual output. Do not add filler or repeat the prompt.',
  ];
  if (spec.access === 'read') {
    parts.push('STRICT RULE: Read-only role. Never modify, create, delete, or commit files.');
  }
  if (depth < MAX_ROLE_DEPTH && config.enabled) {
    const peers = ROLE_IDS.filter((id) => id !== role && config.roles[id].enabled);
    if (peers.length) {
      parts.push(`Available peer roles if needed: ${peers.join(', ')}.`);
    }
  }
  return parts.join('\n');
}

const trim = (s: string, max: number) => {
  const clean = s.trim();
  return clean.length > max ? `${clean.slice(0, max - 1)}…` : clean;
};

/**
 * Shortens embedded absolute/worktree paths inside a specialist prompt so live
 * progress lines show the task instead of `/Users/.../.claude/worktrees/w-...`.
 */
export function shortenRoleMessage(raw: string, max = 72): string {
  let text = String(raw ?? '').replace(/\s+/g, ' ').trim();
  if (!text) return '';
  // Replace absolute paths inside a task worktree with their repo-relative tail.
  text = text.replace(/\/[^\s,.;:)"'`]+\/\.claude\/worktrees\/w-[0-9a-f]{6,}\/([^\s,.;:)"'`]+)/gi, '$1');
  // Drop redundant "in /.../worktrees/w-xxxx" folder preamble since specialists already run there.
  text = text.replace(/^(?:in|inside|under)\s+\/[^\s,.;:)"'`]+\/\.claude\/worktrees\/w-[0-9a-f]{6,}[,:]?\s+/i, '');
  text = text.replace(/\b(?:in|inside|under)\s+\/[^\s,.;:)"'`]+\/\.claude\/worktrees\/w-[0-9a-f]{6,}\b/gi, '');
  text = text.replace(/\/[^\s,.;:)"'`]+\/\.claude\/worktrees\/w-[0-9a-f]{6,}\b/gi, 'this worktree');
  // Shorten remaining deep absolute paths to their last 2 segments.
  text = text.replace(/\/(?:Volumes|Users|home|private|var|opt|etc|tmp)\/[^\s,.;:)"'`]+/g, (match) => {
    const parts = match.split('/').filter(Boolean);
    return parts.length <= 2 ? match : `…/${parts.slice(-2).join('/')}`;
  });
  text = text.replace(/\s+/g, ' ').replace(/^[,;:\s]+/, '').trim();
  if (text && /^[a-z]/.test(text) && !/^[a-z0-9_.-]+\//.test(text)) {
    text = text[0].toUpperCase() + text.slice(1);
  }
  if (text.length <= max) return text;
  const sliced = text.slice(0, max - 1);
  const wordCut = sliced.replace(/\s+\S*$/, '');
  const kept = wordCut.length >= Math.floor(max * 0.45) ? wordCut : sliced;
  return `${kept.trimEnd()}…`;
}

/** Keeps oversized replies from flooding the orchestrator's context window. */
export function boundDirectReply(reply: string, artifactPath: string, cap = DIRECT_REPLY_CHAR_CAP): { text: string; truncated: boolean; fullChars: number } {
  const clean = reply.trim();
  const fullChars = clean.length;
  if (fullChars <= cap) return { text: clean, truncated: false, fullChars };
  const notice = `\n\n[Truncated ${fullChars} chars to protect context window. Full reply saved at: ${artifactPath}]`;
  const budget = Math.max(400, cap - notice.length);
  const headSize = Math.floor(budget * 0.72);
  const tailSize = Math.max(120, budget - headSize - 7);
  const head = clean.slice(0, headSize).trimEnd();
  const tail = clean.slice(-tailSize).trimStart();
  return {
    text: `${head}\n[...]\n${tail}${notice}`,
    truncated: true,
    fullChars,
  };
}

/** Compact shared conversation log handed to peers so all roles stay aligned on the same thread. */
export function formatConversationDigest(entries: readonly RoleExchangeSummary[], maxChars = 6000): string {
  if (!entries.length) return '';
  const blocks: string[] = [];
  let used = 0;
  for (let i = entries.length - 1; i >= 0; i -= 1) {
    const e = entries[i];
    const extra = [
      e.changedFiles?.length ? `Changed files: ${e.changedFiles.join(', ')}` : '',
      e.artifactPath ? `Full reply file: ${e.artifactPath}` : '',
    ].filter(Boolean);
    const block = [
      `[${e.fromRole} -> ${e.toRole} (${roleEngineLabel(e.engine)} / ${e.model})]`,
      `Request: ${trim(e.message, 600)}`,
      `Reply: ${trim(e.reply, 1400)}`,
      ...extra,
    ].join('\n');
    if (blocks.length > 0 && used + block.length + 2 > maxChars) break;
    blocks.unshift(block);
    used += block.length + 2;
  }
  return [
    '--- Prior role conversation on this thread ---',
    ...blocks,
    '--- End prior conversation ---',
  ].join('\n\n');
}

export function extractTokenCount(usage: Record<string, unknown> | null | undefined): number {
  if (!usage || typeof usage !== 'object') return 0;
  if (typeof usage.total_tokens === 'number' && Number.isFinite(usage.total_tokens)) return usage.total_tokens;
  const sum = ['input_tokens', 'output_tokens', 'cache_creation_input_tokens', 'cache_read_input_tokens']
    .map((k) => (typeof usage[k] === 'number' && Number.isFinite(usage[k]) ? usage[k] : 0))
    .reduce((a, b) => a + b, 0);
  return sum;
}
