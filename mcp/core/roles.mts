// Cross-engine specialist conversation on the same task thread.
//
// Each role runs on its own provider CLI and subscription (Claude Code,
// Antigravity, Devin, Codex) inside the parent thread's working folder, never
// passing provider API keys and keeping one shared per-thread conversation log.

import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFile as nodeExecFile, spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { resolveAccount } from './account.mts';
import { pathDirs, sharedBinDirs } from '../../main/engine-bin.mts';
import { readEnv } from '../../shared/product-name.mjs';
import {
  DIFF_STAT_CHAR_CAP,
  DIRECT_REPLY_CHAR_CAP,
  MAX_ROLE_DEPTH,
  ROLE_IDS,
  ROLE_SPECS,
  boundDirectReply,
  extractTokenCount,
  formatConversationDigest,
  isRoleId,
  normalizeModelRoles,
  roleEngineLabel,
  specialistSystemPrompt,
  type ActiveRoleCall,
  type ModelRolesConfig,
  type RoleAssignment,
  type RoleEngine,
  type RoleExchangeSummary,
  type RoleId,
  type RoleThreadSnapshot,
} from '../../shared/model-roles.mts';

export interface RoleRunContext {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  appDir?: string;
  now?: () => number;
  spawnProcess?: (file: string, args: string[], opts: SpawnSpecOptions) => ChildProcess;
  findBin?: (engine: RoleEngine, config: WorkspaceRoleConfig, env: NodeJS.ProcessEnv) => string | null;
  runGit?: (args: string[], cwd: string) => Promise<string | null>;
  replyCap?: number;
  lockWaitMs?: number;
}

export interface SpawnSpecOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  stdio: ['pipe', 'pipe', 'pipe'];
  windowsHide: boolean;
}

export interface WorkspaceRoleConfig {
  modelRoles: ModelRolesConfig;
  claudeBin?: string | null;
  antigravityBin?: string | null;
  devinBin?: string | null;
  codexBin?: string | null;
  antigravityMode?: string | null;
  sessionArgs?: string[] | null;
  activeAccount?: Record<string, string | null | undefined> | null;
  projectAccounts?: Record<string, string | null | undefined> | null;
  codexHome?: string | null;
  /** In a cloud run Claude Code is signed in by CLAUDE_CODE_OAUTH_TOKEN, the
   *  person's own subscription, so a Claude helper keeps it (roles-cloud-host.mts). */
  claudeSignedInByToken?: boolean;
}

export interface RoleExchangeRecord extends RoleExchangeSummary {
  id: string;
  sessionId: string | null;
  usage?: Record<string, unknown> | null;
}

export interface AskRoleInput {
  role: string;
  message: string;
  context?: string;
  continueSession?: boolean;
  timeoutSeconds?: number;
}

export interface AskRoleResult {
  role: RoleId;
  label: string;
  engine: RoleEngine;
  engineLabel: string;
  model: string;
  effort: string | null;
  access: string;
  reply: string;
  sessionId: string | null;
  resumed: boolean;
  durationMs: number;
  exchangeId: string;
  truncated?: boolean;
  artifactPath?: string;
  fullChars?: number;
  changedFiles?: string[];
  diffStat?: string;
  usage?: Record<string, unknown> | null;
}

const DEFAULT_TIMEOUT_MS = 5 * 60_000;
const MAX_TIMEOUT_MS = 10 * 60_000;
const MIN_TIMEOUT_MS = 10_000;
const KILL_GRACE_MS = 3_000;
const MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
const DEFAULT_LOCK_WAIT_MS = 30_000;
const STALE_LOCK_MS = 15 * 60_000;
const GIT_TIMEOUT_MS = 5_000;

// Scrub every provider API key so specialists always bill the person's own
// subscription, matching docs/harnesses.md.
const SCRUB_PATTERNS = [
  /^ANTHROPIC_/i,
  /^CLAUDE_CODE_(?!GIT_BASH_PATH$)/i,
  /^CLAUDECODE$/i,
  /^CLAUDE_PID$/i,
  /^CLAUDE_EFFORT$/i,
  /^CLAUDE_CONFIG_DIR$/i,
  /^CLAUDE_SECURESTORAGE_CONFIG_DIR$/i,
  /^OPENAI_/i,
  /^CODEX_/i,
  /^GEMINI_/i,
  /^GOOGLE_/i,
  /^CLOUDSDK_/i,
  /^OPENROUTER_/i,
  /^DEVIN_API_KEY$/i,
  /_API_KEY$/i,
  /_ACCESS_TOKEN$/i,
];

const activeChildren = new Set<ChildProcess>();
const heldLocks = new Set<string>();
const heldActiveFiles = new Map<string, Set<string>>();

function stopActiveRoleChildren(): void {
  for (const child of activeChildren) {
    try { child.kill('SIGTERM'); } catch { /* already gone */ }
  }
  activeChildren.clear();
  for (const lockFile of heldLocks) {
    try { fs.rmSync(lockFile, { force: true }); } catch { /* already gone */ }
  }
  heldLocks.clear();
  for (const [activeFile, ids] of heldActiveFiles) {
    for (const id of ids) clearActiveRoleCall(activeFile, id);
  }
  heldActiveFiles.clear();
}
process.once('exit', stopActiveRoleChildren);

const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]/g;
const stripAnsi = (text: string) => text.replace(ANSI_RE, '').trim();

const safeId = (value: string) => value.replace(/[^A-Za-z0-9_-]/g, '_');

export function resolveAppDir(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = String(env.ZERO_APP_DIR ?? '').trim();
  if (fromEnv) return fromEnv;
  return path.resolve(import.meta.dirname, '..', '..');
}

export function readWorkspaceRoleConfig(appDir: string): WorkspaceRoleConfig {
  const file = path.join(appDir, 'zero.config.json');
  let raw: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (parsed && typeof parsed === 'object') raw = parsed as Record<string, unknown>;
  } catch { /* missing or unreadable config falls back to defaults */ }
  return {
    modelRoles: normalizeModelRoles(raw.modelRoles),
    claudeBin: typeof raw.claudeBin === 'string' && raw.claudeBin ? raw.claudeBin : null,
    antigravityBin: typeof raw.antigravityBin === 'string' && raw.antigravityBin ? raw.antigravityBin : null,
    devinBin: typeof raw.devinBin === 'string' && raw.devinBin ? raw.devinBin : null,
    codexBin: typeof raw.codexBin === 'string' && raw.codexBin ? raw.codexBin : null,
    antigravityMode: typeof raw.antigravityMode === 'string' ? raw.antigravityMode : null,
    sessionArgs: Array.isArray(raw.sessionArgs) ? raw.sessionArgs.filter((x): x is string => typeof x === 'string') : null,
    activeAccount: raw.activeAccount && typeof raw.activeAccount === 'object' ? (raw.activeAccount as Record<string, string | null | undefined>) : null,
    projectAccounts: raw.projectAccounts && typeof raw.projectAccounts === 'object' ? (raw.projectAccounts as Record<string, string | null | undefined>) : null,
    codexHome: typeof raw.codexHome === 'string' && raw.codexHome ? raw.codexHome : null,
    claudeSignedInByToken: raw.claudeSignedInByToken === true,
  };
}

function ownBinPaths(engine: RoleEngine, home: string): string[] {
  switch (engine) {
    case 'claude':
      return [path.join(home, '.local/bin/claude'), path.join(home, '.claude/local/claude')];
    case 'antigravity':
      return [path.join(home, '.local/bin/agy')];
    case 'devin':
      return ['/opt/homebrew/bin/devin', path.join(home, '.local/bin/devin'), '/usr/local/bin/devin'];
    case 'codex':
      return [path.join(home, '.local/bin/codex'), path.join(home, '.codex/packages/standalone/current/bin/codex')];
  }
}

const ENGINE_BIN_NAMES: Readonly<Record<RoleEngine, string>> = Object.freeze({
  claude: 'claude',
  antigravity: 'agy',
  devin: 'devin',
  codex: 'codex',
});

/** Pure filesystem lookup (never spawns a shell). */
export function findRoleBinary(
  engine: RoleEngine,
  config: WorkspaceRoleConfig,
  env: NodeJS.ProcessEnv = process.env,
  { home = os.homedir(), exists = (p: string) => fs.existsSync(p) }: { home?: string; exists?: (p: string) => boolean } = {},
): string | null {
  const configured = engine === 'claude' ? config.claudeBin
    : engine === 'antigravity' ? config.antigravityBin
    : engine === 'devin' ? config.devinBin
    : config.codexBin;
  if (configured && exists(configured)) return configured;
  const bin = ENGINE_BIN_NAMES[engine];
  const candidates = [
    ...ownBinPaths(engine, home),
    ...pathDirs(env).map((dir) => path.join(dir, bin)),
    ...sharedBinDirs(home).map((dir) => path.join(dir, bin)),
  ];
  for (const candidate of new Set(candidates)) {
    if (exists(candidate)) return candidate;
  }
  return null;
}

export function roleWorkerEnv(
  engine: RoleEngine,
  config: WorkspaceRoleConfig,
  baseEnv: NodeJS.ProcessEnv,
  { role, depth, product }: { role: RoleId; depth: number; product?: string | null },
): NodeJS.ProcessEnv {
  const clean: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    if (SCRUB_PATTERNS.some((re) => re.test(key))) continue;
    clean[key] = value;
  }
  if (engine === 'claude') {
    const profile = String(baseEnv.ZERO_CLAUDE_CONFIG_DIR ?? '').trim()
      || (product ? String(config.projectAccounts?.[product] ?? '').trim() : '')
      || String(config.activeAccount?.claude ?? '').trim();
    if (profile && profile !== 'default') clean.CLAUDE_CONFIG_DIR = profile;
    if (config.claudeSignedInByToken && baseEnv.CLAUDE_CODE_OAUTH_TOKEN) clean.CLAUDE_CODE_OAUTH_TOKEN = baseEnv.CLAUDE_CODE_OAUTH_TOKEN;
  } else if (engine === 'codex') {
    const home = String(baseEnv.ZERO_CODEX_HOME ?? '').trim() || String(config.codexHome ?? '').trim();
    if (home && home !== 'default') clean.CODEX_HOME = home;
  }
  clean.ZERO_ROLE_DEPTH = String(depth);
  clean.ZERO_ROLE_NAME = role;
  return clean;
}

/* ------------------------ thread conversation store ----------------------- */

export function roleThreadPath(itemId: string | null, env: NodeJS.ProcessEnv = process.env): string {
  const name = `${safeId(itemId || 'standalone')}.jsonl`;
  const envHome = String(readEnv('HOME', env) ?? env.STORE_HOME ?? env.AGENTBOX_STORE_HOME ?? '').trim();
  const envAccount = String(env.STORE_ACCOUNT_ID ?? '').trim();
  if (envHome && envAccount) {
    return path.join(envHome, 'accounts', envAccount, 'role-threads', name);
  }
  try {
    const account = resolveAccount({ ...(envAccount ? { accountId: envAccount } : {}) });
    return path.join(envHome || account.root, 'accounts', account.accountId, 'role-threads', name);
  } catch {
    return path.join(os.tmpdir(), 'mercury-role-threads', name);
  }
}

export function readRoleThread(filePath: string): RoleExchangeRecord[] {
  let raw = '';
  try { raw = fs.readFileSync(filePath, 'utf8'); } catch { return []; }
  const out: RoleExchangeRecord[] = [];
  for (const line of raw.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && typeof (parsed as RoleExchangeRecord).reply === 'string') {
        out.push(parsed as RoleExchangeRecord);
      }
    } catch { /* ignore half-written line */ }
  }
  return out;
}

export function appendRoleExchange(filePath: string, record: RoleExchangeRecord): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.appendFileSync(filePath, `${JSON.stringify(record)}\n`, 'utf8');
}

export function lastSessionForRole(records: readonly RoleExchangeRecord[], role: RoleId, engine: RoleEngine, model: string): { sessionId: string; ts: number } | null {
  for (let i = records.length - 1; i >= 0; i -= 1) {
    const r = records[i];
    if (r.toRole === role && r.engine === engine && r.model === model && r.sessionId) {
      return { sessionId: r.sessionId, ts: r.ts };
    }
  }
  return null;
}

/* ------------------ active calls, artifacts, write locks ------------------ */

function pidIsAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === 'EPERM';
  }
}

export function roleActivePath(threadFile: string): string {
  return threadFile.replace(/\.jsonl$/, '.active.json');
}

export function readActiveRoleCalls(activeFile: string): ActiveRoleCall[] {
  let raw = '';
  try { raw = fs.readFileSync(activeFile, 'utf8'); } catch { return []; }
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((entry): entry is ActiveRoleCall => (
      !!entry && typeof entry === 'object'
      && typeof (entry as ActiveRoleCall).id === 'string'
      && pidIsAlive((entry as ActiveRoleCall).pid)
    ));
  } catch {
    return [];
  }
}

function writeActiveRoleCall(activeFile: string, call: ActiveRoleCall): void {
  try {
    fs.mkdirSync(path.dirname(activeFile), { recursive: true });
    const current = readActiveRoleCalls(activeFile).filter((c) => c.id !== call.id);
    current.push(call);
    fs.writeFileSync(activeFile, JSON.stringify(current), 'utf8');
    const set = heldActiveFiles.get(activeFile) ?? new Set<string>();
    set.add(call.id);
    heldActiveFiles.set(activeFile, set);
  } catch { /* live visibility is best-effort */ }
}

function clearActiveRoleCall(activeFile: string, callId: string): void {
  try {
    const next = readActiveRoleCalls(activeFile).filter((c) => c.id !== callId);
    if (next.length === 0) fs.rmSync(activeFile, { force: true });
    else fs.writeFileSync(activeFile, JSON.stringify(next), 'utf8');
    heldActiveFiles.get(activeFile)?.delete(callId);
  } catch { /* already gone */ }
}

export function saveRoleArtifact(threadFile: string, exchangeId: string, role: RoleId, fullReply: string): string {
  const dir = threadFile.replace(/\.jsonl$/, '-artifacts');
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `${safeId(exchangeId)}-${role}.md`);
  fs.writeFileSync(file, fullReply, 'utf8');
  return file;
}

export function writeLockPath(threadFile: string, cwd: string): string {
  const hash = crypto.createHash('sha1').update(path.resolve(cwd)).digest('hex').slice(0, 16);
  return path.join(path.dirname(threadFile), '.locks', `${hash}.lock`);
}

interface LockInfo { pid: number; role: RoleId; itemId: string | null; ts: number }

function readLockInfo(lockFile: string): LockInfo | null {
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(lockFile, 'utf8'));
    if (parsed && typeof parsed === 'object' && typeof (parsed as LockInfo).pid === 'number') {
      return parsed as LockInfo;
    }
  } catch { /* ignore */ }
  return null;
}

export async function acquireWriteLock(
  lockFile: string,
  info: LockInfo,
  { waitMs = DEFAULT_LOCK_WAIT_MS, now = () => Date.now() }: { waitMs?: number; now?: () => number } = {},
): Promise<() => void> {
  fs.mkdirSync(path.dirname(lockFile), { recursive: true });
  const deadline = now() + Math.max(0, waitMs);
  while (true) {
    try {
      const fd = fs.openSync(lockFile, 'wx');
      try { fs.writeFileSync(fd, JSON.stringify(info), 'utf8'); } finally { fs.closeSync(fd); }
      heldLocks.add(lockFile);
      return () => {
        heldLocks.delete(lockFile);
        try { fs.rmSync(lockFile, { force: true }); } catch { /* already removed */ }
      };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      const existing = readLockInfo(lockFile);
      const stale = !existing || !pidIsAlive(existing.pid) || (now() - existing.ts > STALE_LOCK_MS);
      if (stale) {
        try { fs.rmSync(lockFile, { force: true }); } catch { /* race lost */ }
        continue;
      }
      if (now() >= deadline) {
        throw new Error(`Shared working folder is locked by "${existing.role}" (pid ${existing.pid}). Wait for it to finish before starting another write role.`);
      }
      await new Promise((r) => setTimeout(r, 80));
    }
  }
}

/* -------------------------- automatic git diff ---------------------------- */

function defaultRunGit(args: string[], cwd: string): Promise<string | null> {
  return new Promise((resolve) => {
    try {
      nodeExecFile('git', args, { cwd, timeout: GIT_TIMEOUT_MS, windowsHide: true, maxBuffer: 512 * 1024 }, (err, stdout) => {
        if (err) resolve(null);
        else resolve(String(stdout ?? ''));
      });
    } catch {
      resolve(null);
    }
  });
}

function parsePorcelainPaths(output: string | null): Map<string, string> {
  const entries = new Map<string, string>();
  if (!output) return entries;
  for (const line of output.split('\n')) {
    if (line.length < 4) continue;
    const status = line.slice(0, 2);
    const rawPath = line.slice(3).trim();
    const renamed = rawPath.includes(' -> ') ? rawPath.split(' -> ').at(-1)!.trim() : rawPath;
    if (renamed) entries.set(renamed, status);
  }
  return entries;
}

async function captureGitDelta(
  beforeStatus: string | null,
  cwd: string,
  runGit: (args: string[], cwd: string) => Promise<string | null>,
): Promise<{ changedFiles: string[]; diffStat: string | null }> {
  const afterStatus = await runGit(['status', '--porcelain'], cwd);
  if (afterStatus === null) return { changedFiles: [], diffStat: null };
  const before = parsePorcelainPaths(beforeStatus);
  const after = parsePorcelainPaths(afterStatus);
  const changed = new Set<string>();
  for (const [file, status] of after) {
    if (before.get(file) !== status) changed.add(file);
  }
  for (const file of before.keys()) {
    if (!after.has(file)) changed.add(file);
  }
  // If already-dirty files were edited further, include all currently modified files.
  const filesToReport = changed.size > 0 ? [...changed] : [...after.keys()];
  const rawStat = await runGit(['diff', '--stat'], cwd);
  const trimmedStat = rawStat ? rawStat.trim() : '';
  const diffStat = trimmedStat
    ? (trimmedStat.length > DIFF_STAT_CHAR_CAP ? `${trimmedStat.slice(0, DIFF_STAT_CHAR_CAP - 1)}…` : trimmedStat)
    : null;
  return { changedFiles: filesToReport.sort(), diffStat };
}

/** Snapshot used by the thread UI to show live calls, timeline, and role metrics. */
export function readRoleThreadSnapshot(itemId: string, env: NodeJS.ProcessEnv = process.env): RoleThreadSnapshot {
  const threadFile = roleThreadPath(itemId, env);
  const exchanges = readRoleThread(threadFile);
  const active = readActiveRoleCalls(roleActivePath(threadFile));
  const byRole: Partial<Record<RoleId, number>> = {};
  const changed = new Set<string>();
  let durationMs = 0;
  let totalTokens = 0;
  for (const ex of exchanges) {
    byRole[ex.toRole] = (byRole[ex.toRole] ?? 0) + 1;
    durationMs += ex.durationMs || 0;
    totalTokens += extractTokenCount(ex.usage);
    for (const f of ex.changedFiles ?? []) changed.add(f);
  }
  return {
    exchanges,
    active,
    totals: {
      exchanges: exchanges.length,
      durationMs,
      byRole,
      totalTokens,
      changedFiles: [...changed].sort(),
    },
  };
}

/* --------------------- engine command & output helpers -------------------- */

const DEVIN_EFFORT_SUFFIX = new Set(['low', 'medium', 'high', 'xhigh', 'max']);

export function devinModelSlug(model: string, effort: string | null): string {
  const clean = model.trim();
  if (!effort || !DEVIN_EFFORT_SUFFIX.has(effort)) return clean;
  if (clean === 'swe-2-1' || clean === 'swe-2' || clean === 'swe-2-flash') return `${clean}-${effort}`;
  return clean;
}

export interface EngineCommandSpec {
  args: string[];
  stdinText: string | null;
  tempFiles: string[];
}

export function buildEngineCommand(
  engine: RoleEngine,
  assignment: RoleAssignment,
  {
    role,
    systemPrompt,
    prompt,
    resumeSessionId,
    config,
  }: {
    role: RoleId;
    systemPrompt: string;
    prompt: string;
    resumeSessionId: string | null;
    config: WorkspaceRoleConfig;
  },
): EngineCommandSpec {
  const access = ROLE_SPECS[role].access;
  const readOnly = access === 'read';

  if (engine === 'claude') {
    const args = ['-p', '--output-format', 'json', '--model', assignment.model];
    if (assignment.effort) args.push('--effort', assignment.effort);
    if (resumeSessionId) args.push('--resume', resumeSessionId);
    if (readOnly) {
      args.push('--permission-mode', 'plan', '--disallowedTools', 'Edit,Write,NotebookEdit');
    } else {
      const bypass = (config.sessionArgs ?? []).includes('bypassPermissions');
      args.push('--permission-mode', bypass ? 'bypassPermissions' : 'acceptEdits');
    }
    args.push('--append-system-prompt', systemPrompt);
    return { args, stdinText: prompt, tempFiles: [] };
  }

  if (engine === 'antigravity') {
    const args = ['--output-format', 'json', '--model', assignment.model];
    if (assignment.effort) args.push('--effort', assignment.effort);
    if (resumeSessionId) args.push('--resume', resumeSessionId);
    if (readOnly) {
      args.push('--mode', 'plan');
    } else if (config.antigravityMode === 'full-access') {
      args.push('--dangerously-skip-permissions');
    } else {
      args.push('--mode', 'accept-edits');
    }
    const body = resumeSessionId ? prompt : `<role_instructions>\n${systemPrompt}\n</role_instructions>\n\n${prompt}`;
    args.push(`-p=${body}`);
    return { args, stdinText: null, tempFiles: [] };
  }

  if (engine === 'devin') {
    const body = `<role_instructions>\n${systemPrompt}\n</role_instructions>\n\n${prompt}`;
    const promptFile = path.join(os.tmpdir(), `mercury-role-${crypto.randomUUID()}.txt`);
    fs.writeFileSync(promptFile, body, 'utf8');
    const args = [
      '--process-model', 'in-process',
      '--model', devinModelSlug(assignment.model, assignment.effort),
      '--respect-workspace-trust', 'false',
      '--permission-mode', readOnly ? 'smart' : 'accept-edits',
      '--prompt-file', promptFile,
      '-p',
    ];
    return { args, stdinText: null, tempFiles: [promptFile] };
  }

  // codex
  const body = `<role_instructions>\n${systemPrompt}\n</role_instructions>\n\n${prompt}`;
  const args = [
    'exec',
    '--model', assignment.model,
    '--sandbox', readOnly ? 'read-only' : 'workspace-write',
    '--skip-git-repo-check',
    '-',
  ];
  return { args, stdinText: body, tempFiles: [] };
}

export interface ParsedEngineReply {
  reply: string;
  sessionId: string | null;
  isError: boolean;
  usage: Record<string, unknown> | null;
}

function lastJsonObject(text: string): Record<string, unknown> | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    const whole: unknown = JSON.parse(trimmed);
    if (whole && typeof whole === 'object' && !Array.isArray(whole)) return whole as Record<string, unknown>;
  } catch { /* fall through to line scan */ }
  const lines = trimmed.split('\n');
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    const line = lines[i].trim();
    if (!line.startsWith('{')) continue;
    try {
      const parsed: unknown = JSON.parse(line);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
    } catch { /* keep scanning */ }
  }
  return null;
}

export function parseEngineOutput(engine: RoleEngine, stdout: string, stderr: string, exitCode: number | null): ParsedEngineReply {
  if (engine === 'claude') {
    const obj = lastJsonObject(stdout);
    if (obj && typeof obj.result === 'string') {
      return {
        reply: obj.result.trim(),
        sessionId: typeof obj.session_id === 'string' && obj.session_id ? obj.session_id : null,
        isError: obj.is_error === true || (exitCode !== null && exitCode !== 0),
        usage: obj.usage && typeof obj.usage === 'object' ? (obj.usage as Record<string, unknown>) : null,
      };
    }
  } else if (engine === 'antigravity') {
    const obj = lastJsonObject(stdout);
    if (obj && typeof obj.response === 'string') {
      const status = typeof obj.status === 'string' ? obj.status.toUpperCase() : '';
      return {
        reply: obj.response.trim(),
        sessionId: typeof obj.conversation_id === 'string' && obj.conversation_id ? obj.conversation_id : null,
        isError: (status !== '' && status !== 'SUCCESS') || (exitCode !== null && exitCode !== 0),
        usage: obj.usage && typeof obj.usage === 'object' ? (obj.usage as Record<string, unknown>) : null,
      };
    }
  }
  const cleanOut = stripAnsi(stdout);
  const cleanErr = stripAnsi(stderr);
  const failed = exitCode !== null && exitCode !== 0;
  return {
    reply: cleanOut || cleanErr,
    sessionId: null,
    isError: failed || (!cleanOut && !!cleanErr),
    usage: null,
  };
}

function runSubprocess(
  bin: string,
  spec: EngineCommandSpec,
  { cwd, env, timeoutMs, spawnProcess }: {
    cwd: string;
    env: NodeJS.ProcessEnv;
    timeoutMs: number;
    spawnProcess: (file: string, args: string[], opts: SpawnSpecOptions) => ChildProcess;
  },
): Promise<{ stdout: string; stderr: string; exitCode: number | null; timedOut: boolean }> {
  return new Promise((resolve) => {
    let stdout = '';
    let stderr = '';
    let settled = false;
    let timedOut = false;
    let killTimer: ReturnType<typeof setTimeout> | null = null;

    const cleanupFiles = () => {
      for (const f of spec.tempFiles) {
        try { fs.rmSync(f, { force: true }); } catch { /* ignore */ }
      }
    };

    let child: ChildProcess;
    try {
      child = spawnProcess(bin, spec.args, { cwd, env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
    } catch (err) {
      cleanupFiles();
      resolve({ stdout: '', stderr: (err as Error)?.message ?? String(err), exitCode: 1, timedOut: false });
      return;
    }

    activeChildren.add(child);
    const finish = (exitCode: number | null) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (killTimer) clearTimeout(killTimer);
      activeChildren.delete(child);
      cleanupFiles();
      resolve({ stdout, stderr, exitCode, timedOut });
    };

    const timer = setTimeout(() => {
      timedOut = true;
      try { child.kill('SIGTERM'); } catch { /* ignore */ }
      killTimer = setTimeout(() => {
        try { child.kill('SIGKILL'); } catch { /* ignore */ }
        finish(124);
      }, KILL_GRACE_MS);
    }, timeoutMs);

    child.stdout?.on('data', (chunk: Buffer | string) => {
      stdout = (stdout + chunk.toString()).slice(-MAX_OUTPUT_BYTES);
    });
    child.stderr?.on('data', (chunk: Buffer | string) => {
      stderr = (stderr + chunk.toString()).slice(-MAX_OUTPUT_BYTES);
    });
    child.on('error', (err: Error) => {
      stderr = `${stderr}\n${err.message}`.trim();
      finish(1);
    });
    child.on('close', (code: number | null) => finish(code));

    if (spec.stdinText !== null) {
      child.stdin?.end(spec.stdinText);
    } else {
      child.stdin?.end();
    }
  });
}

/* ----------------------------- public actions ----------------------------- */

export function listRoles({ includeHistory = false }: { includeHistory?: boolean } = {}, ctx: RoleRunContext = {}) {
  const env = ctx.env ?? process.env;
  const appDir = ctx.appDir ?? resolveAppDir(env);
  const config = readWorkspaceRoleConfig(appDir);
  const finder = ctx.findBin ?? ((engine, cfg, e) => findRoleBinary(engine, cfg, e));
  const itemId = String(env.ZERO_ITEM ?? '').trim() || null;
  const depth = Number(env.ZERO_ROLE_DEPTH ?? '0') || 0;
  const currentRoleRaw = String(env.ZERO_ROLE_NAME ?? '').trim();
  const currentRole: RoleId = isRoleId(currentRoleRaw) ? currentRoleRaw : 'orchestrator';

  const roles = ROLE_IDS.map((id) => {
    const assignment = config.modelRoles.roles[id];
    const spec = ROLE_SPECS[id];
    const bin = finder(assignment.engine, config, env);
    return {
      role: id,
      label: spec.label,
      summary: spec.summary,
      access: spec.access,
      engine: assignment.engine,
      engineLabel: roleEngineLabel(assignment.engine),
      model: assignment.model,
      effort: assignment.effort,
      enabled: assignment.enabled,
      available: !!bin,
    };
  });

  const history = includeHistory ? readRoleThread(roleThreadPath(itemId, env)).slice(-20) : undefined;
  return {
    enabled: config.modelRoles.enabled,
    currentRole,
    depth,
    maxDepth: MAX_ROLE_DEPTH,
    roles,
    ...(history ? { history } : {}),
  };
}

export async function askRole(input: AskRoleInput, ctx: RoleRunContext = {}): Promise<AskRoleResult> {
  const env = ctx.env ?? process.env;
  const now = ctx.now ?? (() => Date.now());
  const appDir = ctx.appDir ?? resolveAppDir(env);
  const config = readWorkspaceRoleConfig(appDir);

  if (!isRoleId(input.role)) {
    throw new Error(`Unknown role "${input.role}". Choose one of: ${ROLE_IDS.join(', ')}.`);
  }
  const role: RoleId = input.role;
  const message = String(input.message ?? '').trim();
  if (!message) throw new Error('Pass a non-empty message for the specialist role.');

  const depth = Number(env.ZERO_ROLE_DEPTH ?? '0') || 0;
  if (depth >= MAX_ROLE_DEPTH) {
    throw new Error(`Role delegation depth limit (${MAX_ROLE_DEPTH}) reached. Answer the requesting role directly instead of delegating further.`);
  }

  const fromRaw = String(env.ZERO_ROLE_NAME ?? '').trim();
  const fromRole: RoleId = isRoleId(fromRaw) ? fromRaw : 'orchestrator';
  if (fromRole === role && depth > 0) {
    throw new Error(`The "${role}" role cannot delegate to itself.`);
  }

  const assignment = config.modelRoles.roles[role];
  if (!assignment.enabled) {
    throw new Error(`The "${role}" role is disabled in Settings.`);
  }

  const finder = ctx.findBin ?? ((engine, cfg, e) => findRoleBinary(engine, cfg, e));
  const bin = finder(assignment.engine, config, env);
  if (!bin) {
    throw new Error(`${roleEngineLabel(assignment.engine)} CLI is not installed on this computer, so "${role}" (${assignment.model}) cannot run.`);
  }

  const cwd = ctx.cwd ?? (String(env.ZERO_CWD ?? '').trim() || process.cwd());
  const itemId = String(env.ZERO_ITEM ?? '').trim() || null;
  const product = String(env.ZERO_PRODUCT ?? '').trim() || null;
  const logFile = roleThreadPath(itemId, env);
  const activeFile = roleActivePath(logFile);
  const exchangeId = `rx-${crypto.randomUUID().slice(0, 8)}`;
  const isWriteRole = ROLE_SPECS[role].access !== 'read';

  let releaseLock: (() => void) | null = null;
  if (isWriteRole) {
    releaseLock = await acquireWriteLock(
      writeLockPath(logFile, cwd),
      { pid: process.pid, role, itemId, ts: now() },
      { waitMs: ctx.lockWaitMs ?? DEFAULT_LOCK_WAIT_MS, now },
    );
  }

  // Register synchronously before any async spawn so parallel calls of the same
  // read-only role see each other immediately and never collide on `--resume`.
  const hasConcurrentSameRole = !isWriteRole && readActiveRoleCalls(activeFile).some((c) => c.toRole === role);
  const priorRecords = readRoleThread(logFile);
  const wantResume = input.continueSession !== false && !hasConcurrentSameRole && (assignment.engine === 'claude' || assignment.engine === 'antigravity');
  const prevSession = wantResume ? lastSessionForRole(priorRecords, role, assignment.engine, assignment.model) : null;

  writeActiveRoleCall(activeFile, {
    id: exchangeId,
    pid: process.pid,
    fromRole,
    toRole: role,
    engine: assignment.engine,
    model: assignment.model,
    effort: assignment.effort,
    message: message.slice(0, 300),
    startedAt: now(),
  });

  const extraContext = String(input.context ?? '').trim();
  const buildPrompt = (resuming: boolean): string => {
    const sections: string[] = [];
    const relevantHistory = resuming && prevSession
      ? priorRecords.filter((r) => r.ts > prevSession.ts)
      : priorRecords;
    const digest = formatConversationDigest(relevantHistory);
    if (digest) sections.push(digest);
    if (extraContext) sections.push(`Additional context:\n${extraContext}`);
    sections.push(`Request from ${fromRole}:\n${message}`);
    return sections.join('\n\n');
  };

  const systemPrompt = specialistSystemPrompt(role, config.modelRoles, { fromRole, depth: depth + 1 });
  const workerEnv = roleWorkerEnv(assignment.engine, config, env, { role, depth: depth + 1, product });
  const timeoutMs = Math.min(
    MAX_TIMEOUT_MS,
    Math.max(MIN_TIMEOUT_MS, typeof input.timeoutSeconds === 'number' && Number.isFinite(input.timeoutSeconds) ? input.timeoutSeconds * 1000 : DEFAULT_TIMEOUT_MS),
  );
  const spawnProcess = ctx.spawnProcess ?? ((file, args, opts) => nodeSpawn(file, args, opts));
  const runGit = ctx.runGit ?? defaultRunGit;

  try {
    const beforeGit = isWriteRole ? await runGit(['status', '--porcelain'], cwd) : null;
    const startedAt = now();
    let resumed = !!prevSession;
    let spec = buildEngineCommand(assignment.engine, assignment, {
      role,
      systemPrompt,
      prompt: buildPrompt(resumed),
      resumeSessionId: prevSession?.sessionId ?? null,
      config,
    });
    let run = await runSubprocess(bin, spec, { cwd, env: workerEnv, timeoutMs, spawnProcess });
    let parsed = parseEngineOutput(assignment.engine, run.stdout, run.stderr, run.exitCode);

    // If resuming an old native session failed, retry once fresh with full digest.
    if (resumed && (run.timedOut || parsed.isError || !parsed.reply)) {
      resumed = false;
      spec = buildEngineCommand(assignment.engine, assignment, {
        role,
        systemPrompt,
        prompt: buildPrompt(false),
        resumeSessionId: null,
        config,
      });
      run = await runSubprocess(bin, spec, { cwd, env: workerEnv, timeoutMs, spawnProcess });
      parsed = parseEngineOutput(assignment.engine, run.stdout, run.stderr, run.exitCode);
    }

    const durationMs = Math.max(0, now() - startedAt);
    if (run.timedOut) {
      throw new Error(`${ROLE_SPECS[role].label} (${roleEngineLabel(assignment.engine)} / ${assignment.model}) timed out after ${Math.round(timeoutMs / 1000)}s.`);
    }
    if (parsed.isError || !parsed.reply) {
      const detail = (parsed.reply || stripAnsi(run.stderr) || `exited with code ${run.exitCode}`).slice(0, 600);
      throw new Error(`${ROLE_SPECS[role].label} (${roleEngineLabel(assignment.engine)} / ${assignment.model}) failed: ${detail}`);
    }

    const gitDelta = isWriteRole ? await captureGitDelta(beforeGit, cwd, runGit) : { changedFiles: [], diffStat: null };
    const replyCap = ctx.replyCap ?? DIRECT_REPLY_CHAR_CAP;
    let artifactPath: string | undefined;
    let directReply = parsed.reply;
    let truncated = false;
    const fullChars = parsed.reply.trim().length;
    if (fullChars > replyCap) {
      artifactPath = saveRoleArtifact(logFile, exchangeId, role, parsed.reply);
      const bounded = boundDirectReply(parsed.reply, artifactPath, replyCap);
      directReply = bounded.text;
      truncated = bounded.truncated;
    }

    const record: RoleExchangeRecord = {
      id: exchangeId,
      ts: now(),
      fromRole,
      toRole: role,
      engine: assignment.engine,
      model: assignment.model,
      effort: assignment.effort,
      message,
      reply: directReply,
      sessionId: parsed.sessionId ?? (resumed ? prevSession?.sessionId ?? null : null),
      durationMs,
      truncated,
      artifactPath: artifactPath ?? null,
      fullChars,
      changedFiles: gitDelta.changedFiles,
      diffStat: gitDelta.diffStat,
      usage: parsed.usage,
    };
    appendRoleExchange(logFile, record);

    return {
      role,
      label: ROLE_SPECS[role].label,
      engine: assignment.engine,
      engineLabel: roleEngineLabel(assignment.engine),
      model: assignment.model,
      effort: assignment.effort,
      access: ROLE_SPECS[role].access,
      reply: directReply,
      sessionId: record.sessionId,
      resumed,
      durationMs,
      exchangeId,
      ...(truncated ? { truncated: true, artifactPath, fullChars } : {}),
      ...(gitDelta.changedFiles.length ? { changedFiles: gitDelta.changedFiles } : {}),
      ...(gitDelta.diffStat ? { diffStat: gitDelta.diffStat } : {}),
      ...(parsed.usage ? { usage: parsed.usage } : {}),
    };
  } finally {
    clearActiveRoleCall(activeFile, exchangeId);
    releaseLock?.();
  }
}

export type AskRolesItemResult =
  | ({ ok: true } & AskRoleResult)
  | { ok: false; role: string; error: string };

/** Runs multiple specialist role requests concurrently inside one MCP call. */
export async function askRoles(
  tasks: readonly AskRoleInput[],
  ctx: RoleRunContext = {},
): Promise<{ count: number; succeeded: number; failed: number; results: AskRolesItemResult[] }> {
  if (!Array.isArray(tasks) || tasks.length === 0) {
    throw new Error('Pass at least one task to ask_roles.');
  }
  const settled = await Promise.all(tasks.map(async (task): Promise<AskRolesItemResult> => {
    try {
      const res = await askRole(task, ctx);
      return { ok: true, ...res };
    } catch (err) {
      return { ok: false, role: String(task?.role ?? ''), error: (err as Error)?.message ?? String(err) };
    }
  }));
  const succeeded = settled.filter((r) => r.ok).length;
  return { count: settled.length, succeeded, failed: settled.length - succeeded, results: settled };
}
