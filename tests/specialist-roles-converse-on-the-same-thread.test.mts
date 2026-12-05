// Specialist roles (architect, orchestrator, implementer, explorer) let one
// thread converse across Claude Code, Antigravity, Devin, and Codex using each
// provider's own subscription inside the same working folder. Verified against
// `claude -p --output-format json`, `agy --output-format json -p=...`,
// and `devin --process-model in-process --model swe-2-1-low -p`.

import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ChildProcess } from 'node:child_process';
import {
  MAX_ROLE_DEPTH,
  ROLE_IDS,
  defaultModelRoles,
  formatConversationDigest,
  normalizeModelRoles,
  rolesBrief,
  shortenRoleMessage,
} from '../shared/model-roles.mts';
import {
  acquireWriteLock,
  askRole,
  askRoles,
  buildEngineCommand,
  devinModelSlug,
  findRoleBinary,
  listRoles,
  parseEngineOutput,
  readRoleThread,
  readRoleThreadSnapshot,
  roleThreadPath,
  roleWorkerEnv,
  writeLockPath,
  type SpawnSpecOptions,
} from '../mcp/core/roles.mts';
import { REQUEST_CHANNELS } from '../shared/bridge-map.mts';
import { fullSubject, isBookkeeping, workSubject, workVerb } from '../shared/work-lines.mts';
import { antigravityActivity, claudeActivity, mergeRoleActivity, roleActivityLabel, type ActivitySession } from '../main/agent-activity.mts';
import { searchSettings } from '../renderer/src/settings-search.ts';
import { storeRootEnv } from '../main/store/home.mts';

interface FakeCall {
  file: string;
  args: string[];
  opts: SpawnSpecOptions;
  stdin: string;
  promptFileContent?: string;
}

function makeFakeSpawn(handler: (call: FakeCall) => { stdout?: string; stderr?: string; code?: number; hang?: boolean }) {
  const calls: FakeCall[] = [];
  const spawnProcess = (file: string, args: string[], opts: SpawnSpecOptions): ChildProcess => {
    const proc = new EventEmitter() as unknown as ChildProcess & {
      stdout: EventEmitter;
      stderr: EventEmitter;
      stdin: { end: (text?: string) => void };
      killed: boolean;
      kill: (sig?: string) => boolean;
    };
    proc.stdout = new EventEmitter();
    proc.stderr = new EventEmitter();
    proc.killed = false;
    const call: FakeCall = { file, args: [...args], opts, stdin: '' };
    const pfIndex = args.indexOf('--prompt-file');
    if (pfIndex >= 0 && args[pfIndex + 1] && fs.existsSync(args[pfIndex + 1])) {
      call.promptFileContent = fs.readFileSync(args[pfIndex + 1], 'utf8');
    }
    proc.kill = () => {
      proc.killed = true;
      queueMicrotask(() => proc.emit('close', 143));
      return true;
    };
    proc.stdin = {
      end(text?: string) {
        call.stdin = text ?? '';
        calls.push(call);
        const res = handler(call);
        if (res.hang) return;
        queueMicrotask(() => {
          if (res.stdout) proc.stdout.emit('data', Buffer.from(res.stdout));
          if (res.stderr) proc.stderr.emit('data', Buffer.from(res.stderr));
          proc.emit('close', res.code ?? 0);
        });
      },
    };
    return proc as unknown as ChildProcess;
  };
  return { calls, spawnProcess };
}

describe('specialist roles converse on the same thread', () => {
  let tmpDir: string;
  let storeDir: string;
  let workDir: string;
  let baseEnv: NodeJS.ProcessEnv;

  beforeEach(() => {
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mercury-roles-test-'));
    storeDir = path.join(tmpDir, 'store');
    workDir = path.join(tmpDir, 'worktree');
    fs.mkdirSync(path.join(storeDir, 'accounts', 'acc-1'), { recursive: true });
    fs.mkdirSync(workDir, { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'zero.config.json'), JSON.stringify({
      accountId: 'acc-1',
      modelRoles: { ...defaultModelRoles(), enabled: true },
      antigravityMode: 'full-access',
      sessionArgs: ['--permission-mode', 'bypassPermissions'],
      projectAccounts: { 'demo-app': '/custom/claude-profile' },
    }, null, 2));
    baseEnv = {
      PATH: process.env.PATH,
      STORE_HOME: storeDir,
      STORE_ACCOUNT_ID: 'acc-1',
      ZERO_APP_DIR: tmpDir,
      ZERO_CWD: workDir,
      ZERO_ITEM: 'w-test-thread',
      ZERO_PRODUCT: 'demo-app',
      ANTHROPIC_API_KEY: 'sk-ant-should-be-scrubbed',
      OPENAI_API_KEY: 'sk-openai-should-be-scrubbed',
      GEMINI_API_KEY: 'gm-should-be-scrubbed',
      DEVIN_API_KEY: 'devin-should-be-scrubbed',
      CLAUDECODE: '1',
    };
  });

  afterEach(() => {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  });

  it('defaults to Fable 5.2, Opus 5.5, Gemini 4 Neon, and SWE-2.1 and stays off until enabled', () => {
    const defaults = defaultModelRoles();
    expect(defaults.enabled).toBe(false);
    expect(ROLE_IDS).toEqual(['architect', 'orchestrator', 'implementer', 'explorer']);
    expect(defaults.roles.architect).toEqual({ engine: 'claude', model: 'fable', effort: 'high', enabled: true });
    expect(defaults.roles.orchestrator).toEqual({ engine: 'claude', model: 'opus', effort: 'medium', enabled: true });
    expect(defaults.roles.implementer).toEqual({ engine: 'antigravity', model: 'gemini-4-neon', effort: 'high', enabled: true });
    expect(defaults.roles.explorer).toEqual({ engine: 'devin', model: 'swe-2-1', effort: 'medium', enabled: true });
    expect(rolesBrief(defaults)).toBe('');

    const on = { ...defaults, enabled: true };
    const brief = rolesBrief(on);
    expect(brief).toContain('ask_role');
    expect(brief).toContain('ask_roles');
    expect(brief).toContain('Whichever model started this thread is strictly the **Orchestrator**');
    expect(brief).toContain('2–4 `explorer` tasks in parallel');
    expect(brief).toContain('Prefer `ask_role` / `ask_roles` over built-in subagents');
    expect(brief).toContain('Claude Code / fable');
    expect(brief).toContain('Antigravity / gemini-4-neon');
    expect(brief).toContain('Devin / swe-2-1');
    expect(brief).not.toContain('- orchestrator (');
  });

  it('normalizes invalid config entries safely back to defaults', () => {
    const cleaned = normalizeModelRoles({
      enabled: true,
      roles: {
        explorer: { engine: 'unknown-engine', model: 'bad model with spaces', effort: 'bogus', enabled: true },
        implementer: { engine: 'antigravity', model: 'gemini-4-carbon', effort: 'low', enabled: false },
      },
    });
    expect(cleaned.enabled).toBe(true);
    expect(cleaned.roles.explorer).toEqual({ engine: 'devin', model: 'swe-2-1', effort: 'medium', enabled: true });
    expect(cleaned.roles.implementer).toEqual({ engine: 'antigravity', model: 'gemini-4-carbon', effort: 'low', enabled: false });
  });

  it('scrubs every provider API key and routes Claude to the project subscription folder', () => {
    const cfg = {
      modelRoles: { ...defaultModelRoles(), enabled: true },
      projectAccounts: { 'demo-app': '/custom/claude-profile' },
    };
    const env = roleWorkerEnv('claude', cfg, baseEnv, { role: 'architect', depth: 1, product: 'demo-app' });
    expect(env.ANTHROPIC_API_KEY).toBeUndefined();
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.GEMINI_API_KEY).toBeUndefined();
    expect(env.DEVIN_API_KEY).toBeUndefined();
    expect(env.CLAUDECODE).toBeUndefined();
    expect(env.CLAUDE_CONFIG_DIR).toBe('/custom/claude-profile');
    expect(env.ZERO_ROLE_DEPTH).toBe('1');
    expect(env.ZERO_ROLE_NAME).toBe('architect');
  });

  it('builds read-only flags for architect/explorer and write flags for implementer across engines', () => {
    const cfg = {
      modelRoles: { ...defaultModelRoles(), enabled: true },
      antigravityMode: 'full-access',
      sessionArgs: ['--permission-mode', 'bypassPermissions'],
    };

    const arch = buildEngineCommand('claude', cfg.modelRoles.roles.architect, {
      role: 'architect',
      systemPrompt: 'sys',
      prompt: 'design it',
      resumeSessionId: 'sess-1',
      config: cfg,
    });
    expect(arch.args).toContain('--permission-mode');
    expect(arch.args).toContain('plan');
    expect(arch.args).toContain('--disallowedTools');
    expect(arch.args).toContain('--resume');
    expect(arch.args).toContain('sess-1');
    expect(arch.stdinText).toBe('design it');

    const impl = buildEngineCommand('antigravity', cfg.modelRoles.roles.implementer, {
      role: 'implementer',
      systemPrompt: 'sys',
      prompt: 'code it',
      resumeSessionId: null,
      config: cfg,
    });
    expect(impl.args).toContain('--output-format');
    expect(impl.args).toContain('json');
    expect(impl.args).toContain('--model');
    expect(impl.args).toContain('gemini-4-neon');
    expect(impl.args).toContain('--dangerously-skip-permissions');
    expect(impl.args.some((a) => a.startsWith('-p=') && a.includes('code it'))).toBe(true);

    const expl = buildEngineCommand('devin', cfg.modelRoles.roles.explorer, {
      role: 'explorer',
      systemPrompt: 'sys',
      prompt: 'find files',
      resumeSessionId: null,
      config: cfg,
    });
    expect(expl.args).toContain('--process-model');
    expect(expl.args).toContain('in-process');
    expect(expl.args).toContain('swe-2-1-medium');
    expect(expl.args).toContain('smart');
    expect(expl.tempFiles).toHaveLength(1);
    for (const f of expl.tempFiles) fs.rmSync(f, { force: true });

    expect(devinModelSlug('swe-2-1', 'low')).toBe('swe-2-1-low');
    expect(devinModelSlug('swe-2-1-high', 'low')).toBe('swe-2-1-high');
  });

  it('parses Claude JSON, Antigravity JSON, and Devin plain output cleanly', () => {
    const claude = parseEngineOutput('claude', JSON.stringify({
      type: 'result',
      result: 'Use a thin adapter.',
      session_id: 'c-123',
      is_error: false,
      usage: { input_tokens: 10 },
    }), '', 0);
    expect(claude).toEqual({ reply: 'Use a thin adapter.', sessionId: 'c-123', isError: false, usage: { input_tokens: 10 } });

    const agy = parseEngineOutput('antigravity', JSON.stringify({
      conversation_id: 'ag-456',
      status: 'SUCCESS',
      response: 'Implemented file.ts\n',
      usage: { total_tokens: 42 },
    }), '', 0);
    expect(agy).toEqual({ reply: 'Implemented file.ts', sessionId: 'ag-456', isError: false, usage: { total_tokens: 42 } });

    const devin = parseEngineOutput('devin', '\x1b[32mFound 3 matches in main/foo.mts\x1b[0m\n', '', 0);
    expect(devin).toEqual({ reply: 'Found 3 matches in main/foo.mts', sessionId: null, isError: false, usage: null });
  });

  it('lets explorer, architect, and implementer converse in one thread, sharing worktree and resuming sessions', async () => {
    const { calls, spawnProcess } = makeFakeSpawn((call) => {
      if (call.file === '/fake/devin') {
        return { stdout: 'Found auth logic in src/auth.ts:12-40' };
      }
      if (call.file === '/fake/claude') {
        return { stdout: JSON.stringify({ type: 'result', result: 'Split token check into verifyToken()', session_id: 'claude-arch-1', is_error: false }) };
      }
      if (call.file === '/fake/agy') {
        const resuming = call.args.includes('--resume');
        return {
          stdout: JSON.stringify({
            conversation_id: 'agy-impl-1',
            status: 'SUCCESS',
            response: resuming ? 'Added edge-case test too.' : 'Wrote verifyToken() in src/auth.ts.',
          }),
        };
      }
      return { stderr: 'unexpected binary', code: 1 };
    });

    const findBin = (engine: string) => ({ claude: '/fake/claude', antigravity: '/fake/agy', devin: '/fake/devin', codex: '/fake/codex' }[engine] ?? null);
    let tick = 1000;
    const ctx = { env: baseEnv, spawnProcess, findBin, now: () => (tick += 100) };

    const r1 = await askRole({ role: 'explorer', message: 'Where is auth handled?' }, ctx);
    expect(r1.engine).toBe('devin');
    expect(r1.reply).toContain('src/auth.ts:12-40');

    const r2 = await askRole({ role: 'architect', message: 'Design the refactor for auth.' }, ctx);
    expect(r2.engine).toBe('claude');
    expect(r2.sessionId).toBe('claude-arch-1');
    // Architect receives Explorer's finding from the shared thread log.
    expect(calls[1].stdin).toContain('src/auth.ts:12-40');
    expect(calls[1].opts.cwd).toBe(workDir);

    const r3 = await askRole({ role: 'implementer', message: 'Apply the refactor in src/auth.ts.' }, ctx);
    expect(r3.engine).toBe('antigravity');
    expect(r3.resumed).toBe(false);
    expect(r3.sessionId).toBe('agy-impl-1');
    expect(calls[2].args.find((a) => a.startsWith('-p='))).toContain('verifyToken()');

    // Follow-up to implementer resumes its native Antigravity conversation ID.
    const r4 = await askRole({ role: 'implementer', message: 'Now add an edge-case test.' }, ctx);
    expect(r4.resumed).toBe(true);
    expect(calls[3].args).toContain('--resume');
    expect(calls[3].args).toContain('agy-impl-1');
    expect(r4.reply).toBe('Added edge-case test too.');

    // Shared conversation log holds all 4 turns.
    const history = readRoleThread(roleThreadPath('w-test-thread', baseEnv));
    expect(history).toHaveLength(4);
    expect(history.map((h) => h.toRole)).toEqual(['explorer', 'architect', 'implementer', 'implementer']);

    const listed = listRoles({ includeHistory: true }, ctx);
    expect(listed.enabled).toBe(true);
    expect(listed.history).toHaveLength(4);
    expect(listed.roles.every((r) => r.available)).toBe(true);
  });

  it('retries fresh with full digest if a native session resume fails', async () => {
    let agyAttempts = 0;
    const { calls, spawnProcess } = makeFakeSpawn((call) => {
      agyAttempts += 1;
      if (agyAttempts === 1) {
        return { stdout: JSON.stringify({ conversation_id: 'stale-id', status: 'SUCCESS', response: 'First reply.' }) };
      }
      if (call.args.includes('--resume')) {
        return { stderr: 'conversation expired', code: 1 };
      }
      return { stdout: JSON.stringify({ conversation_id: 'fresh-id', status: 'SUCCESS', response: 'Recovered reply.' }) };
    });

    const ctx = { env: baseEnv, spawnProcess, findBin: () => '/fake/agy' };
    await askRole({ role: 'implementer', message: 'Step 1' }, ctx);
    const second = await askRole({ role: 'implementer', message: 'Step 2' }, ctx);

    expect(second.resumed).toBe(false);
    expect(second.sessionId).toBe('fresh-id');
    expect(second.reply).toBe('Recovered reply.');
    expect(calls).toHaveLength(3);
    expect(calls[2].args).not.toContain('--resume');
    expect(calls[2].args.find((a) => a.startsWith('-p='))).toContain('First reply.');
  });

  it('blocks recursion past MAX_ROLE_DEPTH, self-delegation, disabled roles, and missing binaries', async () => {
    const deepEnv = { ...baseEnv, ZERO_ROLE_DEPTH: String(MAX_ROLE_DEPTH) };
    await expect(askRole({ role: 'explorer', message: 'loop?' }, { env: deepEnv })).rejects.toThrow(/depth limit/i);

    const selfEnv = { ...baseEnv, ZERO_ROLE_DEPTH: '1', ZERO_ROLE_NAME: 'architect' };
    await expect(askRole({ role: 'architect', message: 'ask myself' }, { env: selfEnv })).rejects.toThrow(/cannot delegate to itself/i);

    await expect(askRole({ role: 'explorer', message: 'where is bin' }, { env: baseEnv, findBin: () => null })).rejects.toThrow(/not installed/i);

    expect(findRoleBinary('devin', { modelRoles: defaultModelRoles() }, { PATH: '/none' }, { home: '/none', exists: (p) => p === '/opt/homebrew/bin/devin' })).toBe('/opt/homebrew/bin/devin');
  });

  it('exposes list_roles and ask_role in MCP tools locally and hides ask_role at max depth or in cloud', async () => {
    const { buildTools } = await import('../mcp/tools.mts');
    const rootVars = storeRootEnv(storeDir);
    const saved = new Map<string, string | undefined>();
    const setEnv = (k: string, v: string | undefined) => {
      if (!saved.has(k)) saved.set(k, process.env[k]);
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    };
    for (const [k, v] of Object.entries(rootVars)) setEnv(k, v);
    setEnv('STORE_ACCOUNT_ID', 'acc-1');
    try {
      setEnv('ZERO_ROLE_DEPTH', undefined);
      const local = buildTools({ holder: 't-local', ownItem: 'w-test-thread' });
      const localNames = local.tools.map((t) => t.name);
      expect(localNames).toContain('list_roles');
      expect(localNames).toContain('ask_role');
      expect(localNames).toContain('ask_roles');
      local.claims._stop();

      setEnv('ZERO_ROLE_DEPTH', String(MAX_ROLE_DEPTH));
      const deep = buildTools({ holder: 't-deep', ownItem: 'w-test-thread' });
      const deepNames = deep.tools.map((t) => t.name);
      expect(deepNames).toContain('list_roles');
      expect(deepNames).not.toContain('ask_role');
      expect(deepNames).not.toContain('ask_roles');
      deep.claims._stop();

      setEnv('ZERO_ROLE_DEPTH', undefined);
      const cloud = buildTools({ holder: 't-cloud', ownItem: 'w-test-thread', requestCloudResource: () => null });
      const cloudNames = cloud.tools.map((t) => t.name);
      expect(cloudNames).not.toContain('ask_role');
      expect(cloudNames).not.toContain('ask_roles');
      cloud.claims._stop();
    } finally {
      for (const [k, v] of saved) {
        if (v === undefined) delete process.env[k];
        else process.env[k] = v;
      }
    }
  });

  it('keeps conversation digest bounded and searchable in Settings', () => {
    const digest = formatConversationDigest([
      { ts: 1, fromRole: 'orchestrator', toRole: 'explorer', engine: 'devin', model: 'swe-2-1', effort: 'medium', message: 'm1', reply: 'a'.repeat(400), durationMs: 10 },
      { ts: 2, fromRole: 'orchestrator', toRole: 'architect', engine: 'claude', model: 'fable', effort: 'high', message: 'm2', reply: 'b'.repeat(400), durationMs: 10 },
    ], 600);
    expect(digest).toContain('architect');
    expect(digest.length).toBeLessThan(800);

    const hits = searchSettings('model roles', { pages: ['running'] });
    expect(hits.some((h) => h.page === 'running' && h.anchor === 'model-roles')).toBe(true);
    const fusionHits = searchSettings('fusion', { pages: ['running'] });
    expect(fusionHits.some((h) => h.page === 'running' && h.anchor === 'model-roles')).toBe(true);
    expect(REQUEST_CHANNELS.roleThread).toBe('zero:role-thread');
  });

  it('caps oversized specialist replies and saves the full output to an artifact file', async () => {
    const huge = `HEAD_MARKER ${'x'.repeat(2500)} TAIL_MARKER`;
    const { spawnProcess } = makeFakeSpawn(() => ({ stdout: huge }));
    const res = await askRole(
      { role: 'explorer', message: 'Dump everything' },
      { env: baseEnv, spawnProcess, findBin: () => '/fake/devin', replyCap: 700 },
    );
    expect(res.truncated).toBe(true);
    expect(res.fullChars).toBe(huge.length);
    expect(res.artifactPath).toBeTruthy();
    expect(fs.existsSync(res.artifactPath!)).toBe(true);
    expect(fs.readFileSync(res.artifactPath!, 'utf8')).toBe(huge);
    expect(res.reply.length).toBeLessThanOrEqual(720);
    expect(res.reply).toContain('HEAD_MARKER');
    expect(res.reply).toContain('TAIL_MARKER');
    expect(res.reply).toContain(res.artifactPath!);
  });

  it('automatically captures changedFiles and git diff --stat for write roles only', async () => {
    let gitCalls = 0;
    const runGit = async (args: string[]) => {
      gitCalls += 1;
      if (args[0] === 'status') {
        return gitCalls === 1 ? '' : ' M src/auth.ts\n?? src/auth.test.ts\n';
      }
      if (args[0] === 'diff') {
        return ' src/auth.ts | 14 +++++++-------\n 1 file changed, 7 insertions(+), 7 deletions(-)\n';
      }
      return '';
    };
    const { spawnProcess } = makeFakeSpawn(() => ({
      stdout: JSON.stringify({ conversation_id: 'ag-diff', status: 'SUCCESS', response: 'Updated auth.', usage: { total_tokens: 320 } }),
    }));
    const impl = await askRole(
      { role: 'implementer', message: 'Refactor auth' },
      { env: baseEnv, spawnProcess, findBin: () => '/fake/agy', runGit },
    );
    expect(impl.changedFiles).toEqual(['src/auth.test.ts', 'src/auth.ts']);
    expect(impl.diffStat).toContain('src/auth.ts | 14');

    const beforeExplorerCalls = gitCalls;
    await askRole(
      { role: 'explorer', message: 'Just search' },
      { env: baseEnv, spawnProcess: makeFakeSpawn(() => ({ stdout: 'Found it' })).spawnProcess, findBin: () => '/fake/devin', runGit },
    );
    expect(gitCalls).toBe(beforeExplorerCalls);

    const snap = readRoleThreadSnapshot('w-test-thread', baseEnv);
    expect(snap.active).toEqual([]);
    expect(snap.totals.exchanges).toBe(2);
    expect(snap.totals.totalTokens).toBe(320);
    expect(snap.totals.changedFiles).toEqual(['src/auth.test.ts', 'src/auth.ts']);
    expect(snap.totals.byRole).toEqual({ implementer: 1, explorer: 1 });
  });

  it('serializes write roles with a folder lock, reclaims stale locks, and tracks live active calls', async () => {
    const threadFile = roleThreadPath('w-test-thread', baseEnv);
    const lockFile = writeLockPath(threadFile, workDir);

    // Live lock blocks a second write role when waitMs is 0.
    const release = await acquireWriteLock(lockFile, { pid: process.pid, role: 'implementer', itemId: 'w-test-thread', ts: Date.now() });
    try {
      await expect(askRole(
        { role: 'implementer', message: 'Concurrent edit' },
        { env: baseEnv, findBin: () => '/fake/agy', lockWaitMs: 0, spawnProcess: makeFakeSpawn(() => ({ stdout: '{}' })).spawnProcess },
      )).rejects.toThrow(/locked by "implementer"/i);

      // Read-only explorer still succeeds while a write lock is held.
      let sawActiveDuringRun = false;
      const { spawnProcess } = makeFakeSpawn(() => {
        const snap = readRoleThreadSnapshot('w-test-thread', baseEnv);
        sawActiveDuringRun = snap.active.some((a) => a.toRole === 'explorer');
        return { stdout: 'Parallel read ok' };
      });
      const expl = await askRole({ role: 'explorer', message: 'Read while locked' }, { env: baseEnv, findBin: () => '/fake/devin', spawnProcess });
      expect(expl.reply).toBe('Parallel read ok');
      expect(sawActiveDuringRun).toBe(true);
    } finally {
      release();
    }

    // Stale lock from a dead PID is reclaimed cleanly.
    fs.mkdirSync(path.dirname(lockFile), { recursive: true });
    fs.writeFileSync(lockFile, JSON.stringify({ pid: 999_999_999, role: 'implementer', itemId: 'old', ts: 1 }), 'utf8');
    const reclaimed = await acquireWriteLock(lockFile, { pid: process.pid, role: 'implementer', itemId: 'w-test-thread', ts: Date.now() }, { waitMs: 50 });
    reclaimed();
    expect(fs.existsSync(lockFile)).toBe(false);
  });

  it('plugs specialist role calls into Mercury native live activity, subagent count, and work lines', () => {
    // Bookkeeping hides list_roles while ask_role formats cleanly in transcripts.
    expect(isBookkeeping('mcp__mercury__list_roles')).toBe(true);
    expect(isBookkeeping('list_roles')).toBe(true);
    expect(isBookkeeping('mcp__mercury__ask_role')).toBe(false);
    expect(workVerb('mcp__mercury__ask_role')).toBe('asked');
    expect(workVerb('mcp_mercury_ask_role')).toBe('asked');
    expect(workSubject({ role: 'explorer', message: 'Find auth middleware' })).toBe('Explorer · Find auth middleware');
    expect(fullSubject({ role: 'architect', message: 'Design cache invalidation\n' })).toBe('architect: Design cache invalidation');

    // Claude and Antigravity live streams recognize ask_role and tag it as a specialist subagent.
    const claudeSess: ActivitySession = {};
    const changedClaude = claudeActivity(claudeSess, JSON.stringify({
      type: 'assistant',
      message: {
        content: [
          { type: 'tool_use', id: 'tu-1', name: 'mcp__mercury__ask_role', input: { role: 'explorer', message: 'Locate all IPC handlers' } },
          { type: 'tool_use', id: 'tu-2', name: 'mcp__mercury__list_roles', input: {} },
        ],
      },
    }));
    expect(changedClaude).toBe(true);
    expect(claudeSess.activeTools?.size).toBe(1);
    const claudeTool = claudeSess.activeTools?.get('tu-1');
    expect(claudeTool?.label).toBe('Explorer · Locate all IPC handlers');
    expect(claudeTool?.role).toBe('explorer');

    const agySess: ActivitySession = {};
    const changedAgy = antigravityActivity(agySess, 'session/update', {
      update: {
        sessionUpdate: 'tool_call',
        toolCallId: 'ag-1',
        status: 'in_progress',
        name: 'mcp_mercury_ask_role',
        title: 'Ask role',
        rawInput: { role: 'implementer', message: 'Write unit tests' },
      },
    });
    expect(changedAgy).toBe(true);
    expect(agySess.activeTools?.get('ag-1')?.label).toBe('Implementer · Write unit tests');
    expect(agySess.activeTools?.get('ag-1')?.role).toBe('implementer');

    // Merging `.active.json` replaces raw ask_role entries with model-enriched lines and drives `helpers`.
    expect(roleActivityLabel('explorer', 'swe-2-1', 'Scan routes')).toBe('Explorer (SWE-2.1) · Scan routes');
    // Long worktree/absolute paths are shortened cleanly instead of collapsing to "In…".
    expect(roleActivityLabel(
      'explorer',
      'swe-2-1',
      'In /Volumes/Disk/demo/app/.claude/worktrees/w-d723c2f49e read main/ipc.mts and explain push flow',
    )).toBe('Explorer (SWE-2.1) · Read main/ipc.mts and explain push flow');
    expect(shortenRoleMessage('Inspect /Volumes/Disk/demo/app/.claude/worktrees/w-d723c2f49e/renderer/src/Live.tsx', 60))
      .toBe('Inspect renderer/src/Live.tsx');
    expect(shortenRoleMessage('Check /Users/alice/workspace/service/src/auth/verify.ts for bugs', 60))
      .toBe('Check …/auth/verify.ts for bugs');
    const merged = mergeRoleActivity(
      [
        { id: 'read-1', label: 'Reading main/supervisor.mts', detail: '', startedAt: 100 },
        { id: 'tu-1', label: 'Explorer · Locate all IPC handlers', detail: '', startedAt: 150, role: 'explorer' },
      ],
      [
        { id: 'call-1', pid: process.pid, fromRole: 'orchestrator', toRole: 'explorer', engine: 'devin', model: 'swe-2-1', message: 'Locate all IPC handlers', startedAt: 160 },
        { id: 'call-2', pid: process.pid, fromRole: 'orchestrator', toRole: 'architect', engine: 'claude', model: 'fable', message: 'Review trade-offs', startedAt: 170 },
      ],
      0,
    );
    expect(merged.helpers).toBe(2);
    expect(merged.activity.map((a) => a.label)).toEqual([
      'Reading main/supervisor.mts',
      'Explorer (SWE-2.1) · Locate all IPC handlers',
      'Architect (Fable) · Review trade-offs',
    ]);

    // Even before `.active.json` is written, a raw ask_role tool counts as 1 active subagent.
    const rawOnly = mergeRoleActivity(
      [{ id: 'tu-1', label: 'Explorer · Scan routes', detail: '', startedAt: 150, role: 'explorer' }],
      [],
      1,
    );
    expect(rawOnly.helpers).toBe(2);
    expect(rawOnly.activity).toHaveLength(1);
  });

  it('fans out parallel calls of the same read-only role without colliding on --resume', async () => {
    // Seed one prior architect session so a sequential follow-up would resume it.
    const seed = makeFakeSpawn(() => ({
      stdout: JSON.stringify({ type: 'result', result: 'Initial design.', session_id: 'arch-sess-1', is_error: false }),
    }));
    await askRole({ role: 'architect', message: 'First pass' }, { env: baseEnv, spawnProcess: seed.spawnProcess, findBin: () => '/fake/claude' });

    // Launch two concurrent architect calls in the same tick and hold them until both are spawned.
    const releaseFns: Array<() => void> = [];
    const seenArgs: string[][] = [];
    let maxActiveSeen = 0;
    const parallelSpawn = (_file: string, args: string[]): ChildProcess => {
      seenArgs.push([...args]);
      const proc = new EventEmitter() as unknown as ChildProcess & {
        stdout: EventEmitter;
        stderr: EventEmitter;
        stdin: { end: () => void };
        kill: () => boolean;
      };
      proc.stdout = new EventEmitter();
      proc.stderr = new EventEmitter();
      proc.kill = () => true;
      proc.stdin = {
        end() {
          const snap = readRoleThreadSnapshot('w-test-thread', baseEnv);
          maxActiveSeen = Math.max(maxActiveSeen, snap.active.length);
          releaseFns.push(() => {
            proc.stdout.emit('data', Buffer.from(JSON.stringify({
              type: 'result',
              result: `Parallel reply ${seenArgs.length}`,
              session_id: `arch-par-${seenArgs.length}`,
              is_error: false,
            })));
            proc.emit('close', 0);
          });
          if (releaseFns.length === 2) {
            queueMicrotask(() => {
              for (const fn of releaseFns) fn();
            });
          }
        },
      };
      return proc as unknown as ChildProcess;
    };

    const batch = await askRoles([
      { role: 'architect', message: 'Review service A' },
      { role: 'architect', message: 'Review service B' },
    ], { env: baseEnv, spawnProcess: parallelSpawn, findBin: () => '/fake/claude' });

    expect(batch.count).toBe(2);
    expect(batch.succeeded).toBe(2);
    expect(batch.failed).toBe(0);
    expect(maxActiveSeen).toBe(2);
    expect(batch.results[0].ok && batch.results[0].resumed).toBe(true);
    expect(batch.results[1].ok && batch.results[1].resumed).toBe(false);
    expect(seenArgs[0]).toContain('--resume');
    expect(seenArgs[1]).not.toContain('--resume');

    expect(workVerb('mcp__mercury__ask_roles')).toBe('asked');
    expect(workSubject({ tasks: [{ role: 'explorer', message: 'a' }, { role: 'architect', message: 'b' }] })).toBe('2 specialists (explorer, architect)');

    // Batch ask_roles immediately reports the full task count as active subagents even before `.active.json` is written.
    const batchSess: ActivitySession = {};
    claudeActivity(batchSess, JSON.stringify({
      type: 'assistant',
      message: {
        content: [{
          type: 'tool_use',
          id: 'tu-batch',
          name: 'mcp__mercury__ask_roles',
          input: {
            tasks: [
              { role: 'explorer', message: 'a' },
              { role: 'explorer', message: 'b' },
              { role: 'architect', message: 'c' },
            ],
          },
        }],
      },
    }));
    const batchMerged = mergeRoleActivity([...(batchSess.activeTools?.values() ?? [])], [], 0);
    expect(batchMerged.helpers).toBe(3);
    expect(batchMerged.activity[0]?.label).toContain('Running 3 specialists');
  });

  it('propagates per-session ZERO_CWD and ZERO_APP_DIR through the shared tool host', async () => {
    const { shareToolServers } = await import('../main/tool-host.mts');
    const hostDir = path.join(tmpDir, 'tool-host');
    fs.mkdirSync(path.join(hostDir, 'passes'), { recursive: true });
    fs.writeFileSync(path.join(hostDir, 'host.json'), JSON.stringify({ port: 45123, pid: process.pid }));
    const cfgFile = path.join(tmpDir, 'mcp.json');
    fs.writeFileSync(cfgFile, JSON.stringify({
      mcpServers: {
        mercury: { command: '/bin/store', env: { STORE_ACCOUNT_ID: 'acc-1', MERCURY_HOME: storeDir } },
      },
    }));
    const pass = shareToolServers(cfgFile, {
      dir: hostDir,
      item: 'w-host-1',
      product: 'demo-app',
      storeServer: 'mercury',
      extraEnv: { ZERO_APP_DIR: tmpDir, ZERO_CWD: workDir },
    });
    expect(pass).toBeTruthy();
    const passData = JSON.parse(fs.readFileSync(pass!, 'utf8')) as { env: Record<string, string> };
    expect(passData.env.ZERO_APP_DIR).toBe(tmpDir);
    expect(passData.env.ZERO_CWD).toBe(workDir);
  });

  it('persists per-thread fusion flag in the ledger and overrides global default in Supervisor', async () => {
    const workItemsDisk = await import('../main/store/work-items.mts');
    const { Supervisor } = await import('../main/supervisor.mts');
    const prodDir = path.join(storeDir, 'accounts', 'acc-1', 'demo-app');
    fs.mkdirSync(prodDir, { recursive: true });

    const created = workItemsDisk.createWorkItem(prodDir, { title: 'Test fusion toggle', kind: 'directive', labels: ['founder'] }, { source: 'system' });
    const enabledItem = workItemsDisk.updateWorkItem(prodDir, created.id, { fusion: true }, { source: 'founder' });
    expect(enabledItem?.fusion).toBe(true);

    const disabledItem = workItemsDisk.updateWorkItem(prodDir, created.id, { fusion: false }, { source: 'founder' });
    expect(disabledItem?.fusion).toBe(false);

    // Supervisor with global default OFF still enables Fusion for threads with fusion: true.
    const fakeStore = { listProducts: () => [], listItems: () => [] };
    const supOff = new Supervisor({
      storeRoot: storeDir,
      accountId: 'acc-1',
      modelRoles: { ...defaultModelRoles(), enabled: false },
    }, fakeStore as never, tmpDir, tmpDir, tmpDir);
    expect(supOff.isFusionFor(null)).toBe(false);
    expect(supOff.isFusionFor({ fusion: true })).toBe(true);
    expect(supOff.modelRolesBrief({ fusion: false })).toBe('');
    expect(supOff.modelRolesBrief({ fusion: true })).toContain('MANDATORY ORCHESTRATOR MODE');

    // Supervisor with global default ON respects per-thread fusion: false.
    const supOn = new Supervisor({
      storeRoot: storeDir,
      accountId: 'acc-1',
      modelRoles: { ...defaultModelRoles(), enabled: true },
    }, fakeStore as never, tmpDir, tmpDir, tmpDir);
    expect(supOn.isFusionFor(null)).toBe(true);
    expect(supOn.isFusionFor({ fusion: false })).toBe(false);
    expect(supOn.modelRolesBrief({ fusion: false })).toBe('');
  });
});
