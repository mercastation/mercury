// Ephemeral, local status from matched tool start/end events. A persisted trace
// is history and cannot prove a command is still running. Nothing here executes
// commands, records reasoning, or changes worker permissions.
import { commandWork, isBookkeeping, PLAIN_PATTERN, shortPath } from '../shared/work-lines.mts';
import type { BackgroundTask } from './claude-input.mts';
import { TURN_DONE, toolWordOf, STORE_SERVERS } from './antigravity.mts';
import type { AcpFrame } from './antigravity.mts';
import { isRoleId, ROLE_SPECS, type ActiveRoleCall } from '../shared/model-roles.mts';

export interface ActiveTool { id: string; label: string; detail: string; startedAt: number; background?: boolean; role?: string; roleCount?: number }
export interface ActivitySession { activeTools?: Map<string, ActiveTool> }

interface ContentPart { type?: string; name?: string; id?: string; input?: Record<string, unknown>; tool_use_id?: string }
interface ClaudeLine {
  parent_tool_use_id?: string | null;
  type?: string;
  subtype?: string;
  tasks?: (BackgroundTask | null)[];
  message?: { content?: ContentPart[] | string };
}
interface CodexItem {
  id?: string;
  status?: string;
  type?: string;
  command?: string;
  changes?: ({ path?: string } | null)[];
  tool?: string;
  server?: string;
  query?: string;
}

const clean: (value: unknown) => string = value => typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : '';

const MODEL_SHORT_NAMES: Readonly<Record<string, string>> = Object.freeze({
  fable: 'Fable',
  opus: 'Opus',
  sonnet: 'Sonnet',
  haiku: 'Haiku',
  'gemini-4-neon': 'Gemini 4 Neon',
  'gemini-4-carbon': 'Gemini 4 Carbon',
  'gemini-4-hydrogen': 'Gemini 4 Hydrogen',
  'swe-2-1': 'SWE-2.1',
  'swe-2-flash': 'SWE-2 Flash',
  'swe-2': 'SWE-2',
});

function isAskRoleTool(name: string): boolean {
  const bare = name.startsWith('mcp__') ? name.slice(name.lastIndexOf('__') + 2) : name;
  return bare === 'ask_role' || bare === 'ask_roles' || /^mcp_[a-z0-9_-]+_ask_roles?$/i.test(bare);
}

function roleDisplayModel(model: string | null | undefined): string {
  const raw = clean(model);
  if (!raw) return '';
  return MODEL_SHORT_NAMES[raw.toLowerCase()] ?? raw;
}

export function roleActivityLabel(role: unknown, model: string | null | undefined, message: unknown): string {
  const roleWord = clean(role).toLowerCase();
  const name = isRoleId(roleWord) ? ROLE_SPECS[roleWord].label : (roleWord ? roleWord[0].toUpperCase() + roleWord.slice(1) : 'Specialist');
  const mod = roleDisplayModel(model);
  const head = mod ? `${name} (${mod})` : name;
  const msg = clean(message);
  if (!msg) return `Asking ${head}`;
  const cut = msg.length > 72 ? `${msg.slice(0, 71).replace(/\s+\S*$/, '')}…` : msg;
  return `${head} · ${cut}`;
}

/** Merges live specialist role calls into a session's native activity and subagent count. */
export function mergeRoleActivity(
  activity: readonly ActiveTool[],
  activeRoles: readonly ActiveRoleCall[],
  existingHelpers = 0,
): { activity: ActiveTool[]; helpers: number | undefined } {
  const rawRoleTools = activity.filter((a) => !!a.role);
  if (!activeRoles.length && !rawRoleTools.length) {
    return { activity: [...activity], helpers: existingHelpers || undefined };
  }
  const roleEntries: ActiveTool[] = activeRoles.map((call) => ({
    id: `role:${call.id}`,
    label: roleActivityLabel(call.toRole, call.model, call.message),
    detail: call.message,
    startedAt: call.startedAt,
    role: call.toRole,
  }));
  // Replace raw `ask_role` tool entries once `.active.json` has the richer live entry with model.
  const kept = activeRoles.length > 0
    ? activity.filter((a) => !a.role)
    : [...activity];
  const merged = [...kept, ...roleEntries].sort((a, b) => a.startedAt - b.startedAt);
  const rawRoleCount = rawRoleTools.reduce((sum, a) => sum + (a.roleCount ?? 1), 0);
  const roleCount = Math.max(activeRoles.length, rawRoleCount);
  return {
    activity: merged,
    helpers: (existingHelpers + roleCount) || undefined,
  };
}

function add(session: ActivitySession, id: string | undefined, label: string, detail: unknown, role?: string, roleCount?: number) {
  if (!id || !label) return false;
  const pending = session.activeTools ??= new Map();
  if (pending.has(id)) return false;
  pending.set(id, {
    id,
    label: label.length > 240 ? `${label.slice(0, 237)}…` : label,
    detail: String(detail ?? ''),
    startedAt: Date.now(),
    ...(role ? { role } : {}),
    ...(roleCount && roleCount > 1 ? { roleCount } : {}),
  });
  return true;
}
function finish(session: ActivitySession, id: string | undefined) { return session.activeTools?.delete(id!) ?? false; }
// A turn ending clears what it was doing, but not a background job: that is
// still running, and the session is kept open waiting for it
// (main/claude-input.mts), so the row keeps saying what it waits on.
function clear(session: ActivitySession) {
  let changed = false;
  for (const [id, entry] of session.activeTools ?? []) {
    if (entry.background) continue;
    session.activeTools!.delete(id);
    changed = true;
  }
  return changed;
}
function backgroundJobs(session: ActivitySession, tasks: (BackgroundTask | null)[]) {
  const pending = session.activeTools ??= new Map();
  const live = new Set(tasks.map(t => `bg:${t?.task_id}`));
  let changed = false;
  for (const [id, entry] of pending) if (entry.background && !live.has(id)) { pending.delete(id); changed = true; }
  for (const task of tasks) {
    const description = clean(task?.description);
    const plain = commandWork(description);
    const label = plain ? `${plain.doing} ${plain.subject}`.trim() : `Waiting on: ${description || 'a background job'}`;
    if (add(session, `bg:${task?.task_id}`, label, description)) { pending.get(`bg:${task?.task_id}`)!.background = true; changed = true; }
  }
  return changed;
}
// A command the app cannot put into words is never shown as the command; it is in `detail`.
export function commandLabel(command: string): string {
  const plain = commandWork(command);
  return plain ? `${plain.doing} ${plain.subject}`.trim() : 'Running a command';
}
export function currentActivity(session: ActivitySession) { return [...(session.activeTools?.values() ?? [])]; }
function toolLabel(name: string, input: Record<string, unknown>): [string, unknown] {
  const command = clean(input.command);
  const file = clean(input.file_path ?? input.path);
  if (name === 'Bash') {
    // WHAT IT IS DOING, IN WORDS, when the whole command is recognised. The
    // line under a running row is the same event as the line in the thread
    // above it, read in the present tense (`doing`, shared/work-lines.mts).
    return [commandLabel(command), input.command ?? ''];
  }
  if (['Read','Write','Edit','MultiEdit'].includes(name)) return [`${name === 'Read' ? 'Reading' : name === 'Write' ? 'Writing' : 'Editing'} ${shortPath(file) || 'file'}`, file];
  if (['Grep','Glob'].includes(name)) {
    const pattern = clean(input.pattern);
    return [pattern && PLAIN_PATTERN.test(pattern) ? `Searching for ${pattern}` : 'Searching the files', input.pattern ?? ''];
  }
  if (name === 'WebSearch') return [`Searching ${clean(input.query) || 'the web'}`, input.query ?? ''];
  if (name === 'WebFetch') return ['Reading web page', input.url ?? ''];
  if (isAskRoleTool(name)) {
    if (Array.isArray(input.tasks) && input.tasks.length > 0) {
      const count = input.tasks.length;
      const summary = input.tasks.map((t) => clean((t as { role?: unknown })?.role)).filter(Boolean).join(', ');
      return [`Running ${count} ${count === 1 ? 'specialist' : 'specialists'}${summary ? ` (${summary})` : ''}`, summary];
    }
    return [roleActivityLabel(input.role, null, input.message), clean(input.message)];
  }
  const friendly = clean(name).split('__').pop()!.replace(/_/g, ' ');
  return [`Using ${friendly || 'tool'}`, clean(input.description ?? input.title)];
}
export function claudeActivity(session: ActivitySession, line: string) {
  try {
    const obj = JSON.parse(line) as ClaudeLine;
    if (obj.parent_tool_use_id) return false;
    if (obj.type === 'result') return clear(session);
    if (obj.type === 'system' && obj.subtype === 'background_tasks_changed' && Array.isArray(obj.tasks)) return backgroundJobs(session, obj.tasks);
    let changed = false;
    for (const part of Array.isArray(obj.message?.content) ? obj.message.content : []) {
      if (obj.type === 'assistant' && part.type === 'tool_use') {
        // The store's own records never become the word on the row: taking the
        // item is not what the session is doing (w-0bd0d8b2ef).
        if (isBookkeeping(part.name)) continue;
        const input = part.input ?? {};
        const [label, detail] = toolLabel(part.name!, input);
        const askRole = isAskRoleTool(part.name!);
        const roleTag = askRole ? (Array.isArray(input.tasks) ? 'roles' : (clean(input.role) || 'role')) : undefined;
        const roleCount = askRole && Array.isArray(input.tasks) && input.tasks.length > 0 ? input.tasks.length : undefined;
        changed = add(session, part.id, label, detail, roleTag, roleCount) || changed;
      }
      if (obj.type === 'user' && part.type === 'tool_result') changed = finish(session, part.tool_use_id) || changed;
    }
    return changed;
  } catch { return false; }
}
/** An ACP run, off the joined tool events its worker sends (main/acp-worker.mts). */
export function acpActivity(session: ActivitySession, method: string, params: { id?: string; kind?: string; detail?: string; status?: string } | null | undefined) {
  if (method === 'agentbox/turn') return clear(session);
  if (method !== 'agentbox/tool' || !params?.id) return false;
  if (params.status !== 'started') return finish(session, params.id);
  const detail = clean(params.detail);
  if (params.kind === 'execute') {
    return add(session, params.id, commandLabel(detail), params.detail);
  }
  const file = detail ? shortPath(detail) : '';
  const label = params.kind === 'edit' ? `Editing ${file || 'files'}`
    : params.kind === 'read' ? `Reading ${file || 'a file'}`
    : params.kind === 'delete' ? `Deleting ${file || 'a file'}`
    : params.kind === 'move' ? `Moving ${file || 'a file'}`
    : params.kind === 'search' ? 'Searching'
    : params.kind === 'fetch' ? 'Fetching a page'
    : params.kind === 'think' ? '' : `Using ${detail || 'a tool'}`;
  return add(session, params.id, label, params.detail);
}
export function codexActivity(session: ActivitySession, method: string, params: { item?: CodexItem } | null | undefined) {
  if (method === 'turn/completed' || method === 'turn/failed') return clear(session);
  const item = params?.item;
  if (!item?.id) return false;
  if (method === 'item/completed') return finish(session, item.id);
  if (method !== 'item/started') return false;
  if (item.status && !['inProgress', 'in_progress', 'running'].includes(item.status)) return false;
  switch (item.type) {
    case 'commandExecution': {
      return add(session, item.id, commandLabel(clean(item.command)), item.command);
    }
    case 'fileChange': return add(session, item.id, 'Editing files', (Array.isArray(item.changes) ? item.changes : []).map(c => c?.path ?? '').join('\n'));
    case 'mcpToolCall': {
      const tool = clean(item.tool);
      if (isBookkeeping(tool)) return false;
      if (isAskRoleTool(tool)) return add(session, item.id, 'Asking specialist role', `${item.server ?? ''} · ${tool}`, 'role');
      return add(session, item.id, `Using ${tool.replace(/_/g, ' ') || 'tool'}`, `${item.server ?? ''} · ${tool}`);
    }
    case 'webSearch': return add(session, item.id, 'Searching the web', item.query ?? '');
    default: return false;
  }
}

// Antigravity's tool updates (main/antigravity.mts). A tool waiting on a card
// is `pending`, and it is still the thing the run is doing.
export function antigravityActivity(session: ActivitySession, method: string, params: AcpFrame | null | undefined) {
  if (method === TURN_DONE) return clear(session);
  if (method !== 'session/update') return false;
  const u = params?.update;
  if (u?.sessionUpdate !== 'tool_call' && u?.sessionUpdate !== 'tool_call_update') return false;
  const id = clean(u.toolCallId);
  if (!id) return false;
  if (u.status === 'completed' || u.status === 'failed') return finish(session, id);
  if (u.status !== 'in_progress' && u.status !== 'pending') return false;
  const tool = toolWordOf(u, STORE_SERVERS);
  if (!tool) return false;
  switch (tool.word) {
    case 'Bash': return add(session, id, commandLabel(clean(tool.detail)), tool.detail);
    case 'Edit': case 'Write': case 'Delete': case 'Move': return add(session, id, `Editing ${shortPath(tool.detail) || 'files'}`, tool.detail);
    case 'Read': return add(session, id, `Reading ${shortPath(tool.detail) || 'file'}`, tool.detail);
    case 'Grep': {
      const pattern = clean(tool.detail);
      return add(session, id, pattern && PLAIN_PATTERN.test(pattern) ? `Searching for ${pattern}` : 'Searching the files', tool.detail);
    }
    case 'WebSearch': return add(session, id, 'Searching the web', tool.detail);
    case 'WebFetch': return add(session, id, 'Reading web page', tool.detail);
    default: {
      if (isBookkeeping(tool.word)) return false;
      if (isAskRoleTool(tool.word)) {
        const raw = u.rawInput ?? {};
        if (Array.isArray(raw.tasks) && raw.tasks.length > 0) {
          const count = raw.tasks.length;
          return add(session, id, `Running ${count} ${count === 1 ? 'specialist' : 'specialists'}`, clean(u.title), 'roles', count);
        }
        const roleTag = clean(raw.role) || 'role';
        return add(session, id, roleActivityLabel(raw.role, null, raw.message), clean(raw.message) || clean(u.title), roleTag);
      }
      const friendly = tool.word.split('__').pop()!.replace(/_/g, ' ');
      return add(session, id, `Using ${friendly || 'tool'}`, clean(u.title));
    }
  }
}
