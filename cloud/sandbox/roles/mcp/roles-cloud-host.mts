// FUSION'S HELPERS IN A CLOUD RUN.
//
// On the Mac, `ask_role` and its siblings are store tools, and they start the
// helper's CLI in the thread's own folder. In a cloud run the store answers
// from the Mac, so a helper started there would work on the Mac's copy of the
// folder, not the one the run is changing, and the store leaves those tools
// out. This serves them in the sandbox instead, on the same roles code, so the
// helpers (Claude Code, Codex, Devin, Antigravity, each on the sign-in the run
// carried) work in the run's own folder.
//
// Copied into the sandbox image with the files it imports (cloud/sandbox/roles,
// tests/a-fusion-thread-in-the-cloud-has-its-helpers-there), and started by Claude Code
// there as the run's roles server (main/cloud/roles.mts).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';
import { askRole, askRoles, listRoles, type AskRoleInput } from './core/roles.mts';
import { MAX_ROLE_DEPTH, ROLE_IDS, ROLE_TOOL_TEXT as T } from '../shared/model-roles.mts';
import { envName } from '../shared/product-name.mjs';

interface ToolResult { isError?: boolean; content: { type: string; text: string }[] }
interface RpcRequest { id?: string | number; method?: string; params?: { protocolVersion?: string; name?: string; arguments?: Record<string, unknown> } }

const one = {
  type: 'object',
  properties: {
    role: { type: 'string', enum: [...ROLE_IDS], description: T.role },
    message: { type: 'string', minLength: 1, description: T.message },
    context: { type: 'string', description: T.context },
    continueSession: { type: 'boolean', description: T.continueSession },
    timeoutSeconds: { type: 'integer', minimum: 10, maximum: 600, description: T.timeoutSeconds },
  },
  required: ['role', 'message'],
};

/** The tools this run may call: asking a helper only below the depth a helper may delegate to. */
export function roleTools(env: NodeJS.ProcessEnv = process.env) {
  const tools: { name: string; description: string; inputSchema: Record<string, unknown> }[] = [
    { name: 'list_roles', description: T.listRoles, inputSchema: { type: 'object', properties: { includeHistory: { type: 'boolean', description: T.includeHistory } } } },
  ];
  if ((Number(env.ZERO_ROLE_DEPTH ?? '0') || 0) < MAX_ROLE_DEPTH) {
    tools.push(
      { name: 'ask_role', description: T.askRole, inputSchema: one },
      { name: 'ask_roles', description: T.askRoles, inputSchema: { type: 'object', properties: { tasks: { type: 'array', minItems: 1, maxItems: 6, items: one, description: T.tasks } }, required: ['tasks'] } },
    );
  }
  return tools;
}

/**
 * The run's role settings, as the Mac sent them in ZERO_ROLES, written where
 * the roles code reads its settings, with the run's Claude sign-in kept for a
 * Claude helper. Answers with the environment the helpers run from.
 */
export function cloudRolesEnv(env: NodeJS.ProcessEnv = process.env, dir: string = fs.mkdtempSync(path.join(os.tmpdir(), 'fusion-roles-'))): NodeJS.ProcessEnv {
  let sent: Record<string, unknown> = {};
  try { const v: unknown = JSON.parse(String(env.ZERO_ROLES ?? '')); if (v && typeof v === 'object') sent = v as Record<string, unknown>; } catch { /* the roles' own defaults */ }
  // Each CLI is found on the image's PATH unless a path to it was named.
  const bins = Object.fromEntries(['claudeBin', 'devinBin', 'antigravityBin', 'codexBin'].filter((k) => typeof sent[k] === 'string').map((k) => [k, sent[k]]));
  const settings = { modelRoles: sent.modelRoles, antigravityMode: sent.antigravityMode ?? null, sessionArgs: sent.sessionArgs ?? null, ...bins, claudeSignedInByToken: true };
  fs.writeFileSync(path.join(dir, 'zero.config.json'), JSON.stringify(settings), { mode: 0o600 });
  const said = (k: string) => (typeof sent[k] === 'string' && sent[k] ? sent[k] as string : null);
  const token = claudeTokenFor(env, String(env.HOME ?? '').trim() || os.homedir());
  return {
    ...env,
    ...(token ? { CLAUDE_CODE_OAUTH_TOKEN: token } : {}),
    ZERO_APP_DIR: dir,
    // The conversation between the helpers is kept here, for this run.
    [envName('HOME')]: String(env[envName('HOME')] ?? '').trim() || dir,
    STORE_ACCOUNT_ID: String(env.STORE_ACCOUNT_ID ?? '').trim() || said('account') || 'cloud',
    ...(said('item') ? { ZERO_ITEM: said('item')! } : {}),
    ...(said('product') ? { ZERO_PRODUCT: said('product')! } : {}),
  };
}

// Claude Code keeps CLAUDE_CODE_OAUTH_TOKEN from its tool servers, so the
// sandbox lays the run's Claude sign-in here for a Claude helper
// (cloud/sandbox/server.mjs CLAUDE_TOKEN_FOR_HELPERS, the same path).
export const CLAUDE_TOKEN_FOR_HELPERS = '.config/agentbox/claude-token';

/** The run's Claude sign-in: from the environment, else from the file the sandbox laid. */
export function claudeTokenFor(env: NodeJS.ProcessEnv, home: string = os.homedir()): string | null {
  const given = String(env.CLAUDE_CODE_OAUTH_TOKEN ?? '').trim();
  if (given) return given;
  try { return fs.readFileSync(path.join(home, CLAUDE_TOKEN_FOR_HELPERS), 'utf8').trim() || null; } catch { return null; }
}

const answer = (value: unknown): ToolResult => ({ content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] });
const failed = (text: string): ToolResult => ({ isError: true, content: [{ type: 'text', text }] });

export async function callRoleTool(name: string | undefined, args: Record<string, unknown>, env: NodeJS.ProcessEnv): Promise<ToolResult> {
  const ctx = { env };
  try {
    if (name === 'list_roles') return answer(listRoles({ includeHistory: args.includeHistory === true }, ctx));
    if (!roleTools(env).some((t) => t.name === name)) return failed(`${name} is not offered here`);
    if (name === 'ask_role') return answer(await askRole(args as unknown as AskRoleInput, ctx));
    return answer(await askRoles((Array.isArray(args.tasks) ? args.tasks : []) as AskRoleInput[], ctx));
  } catch (err) {
    return failed((err as Error)?.message ?? String(err));
  }
}

export function serveRoles(env: NodeJS.ProcessEnv): void {
  const send = (msg: Record<string, unknown>) => process.stdout.write(`${JSON.stringify(msg)}\n`);
  const rl = readline.createInterface({ input: process.stdin });
  rl.on('line', async (line) => {
    let msg: RpcRequest;
    try { msg = JSON.parse(line); } catch { return; }
    const { id, method, params } = msg;
    if (id === undefined) return;
    if (method === 'initialize') {
      send({ jsonrpc: '2.0', id, result: { protocolVersion: params?.protocolVersion ?? '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'Fusion roles', version: '1.0.0' } } });
    } else if (method === 'ping') send({ jsonrpc: '2.0', id, result: {} });
    else if (method === 'tools/list') send({ jsonrpc: '2.0', id, result: { tools: roleTools(env) } });
    else if (method === 'tools/call') send({ jsonrpc: '2.0', id, result: await callRoleTool(params?.name, params?.arguments ?? {}, env) });
    else send({ jsonrpc: '2.0', id, error: { code: -32601, message: `${method} is not offered` } });
  });
  rl.on('close', () => process.exit(0));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) serveRoles(cloudRolesEnv());
