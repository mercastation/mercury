// A FUSION TURN THE CLOUD STARTS WITH THE COMPUTER SHUT HAS ITS HELPERS (2026-12-06).
//
// Seen on this thread three times: a reply sent while the Mac was away ran in
// the cloud from its kit with no tool config at all (no `--mcp-config` on its
// line, on purpose: the store needs the computer), no Devin sign-in under its
// home and no role tools, so a Fusion thread there had no helpers. The kit
// writer was handed no role settings (`_writeKit` built its own environment),
// and a kit carried only the run's own sign-in. Now a Claude kit of a Fusion
// thread carries a tool config holding only the helpers' server, which needs
// nothing of the computer, and the other sign-ins its helpers use, named for
// the cloud to link as it links the run's own.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { cloudRun } from '../main/cloud/run.mts';
import { CLOUD_ROLES_HOST, ROLES_SERVER, rolesOnlyConfigPath } from '../main/cloud/roles.mts';
import { kitKey, checkKit, startPayload } from '../shared/cloud-kit.mts';
import { envName } from '../shared/product-name.mjs';
import { defaultModelRoles } from '../shared/model-roles.mts';

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));
const FAKE_CLAUDE = here('./fixtures/cloud/fake-claude.mjs');
const STUB = here('../cloud/sandbox/mcp-stub.mjs');
const LOGIN = { engine: 'claude', id: 'L1', key: 'logins/claude/L1.json' };
const DEVIN = { engine: 'devin', id: 'd1', key: 'logins/devin/d1.json' };
const DEVICE = 'a1b2c3d4e5f6';
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
let tmp: string; let objects: Map<string, Buffer>; let mac: string; let storage: Record<string, (...a: never[]) => unknown>;

beforeEach(() => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-kit-roles-')));
  objects = new Map();
  mac = path.join(tmp, 'mac', 'repo');
  fs.mkdirSync(mac, { recursive: true });
  git(mac, 'init', '-q', '-b', 'main');
  git(mac, 'config', 'user.email', 'dev@example.com');
  git(mac, 'config', 'user.name', 'Dev');
  fs.writeFileSync(path.join(mac, 'a.txt'), 'one\n');
  git(mac, 'add', '.');
  git(mac, 'commit', '-q', '-m', 'first');
  git(mac, 'checkout', '-q', '-b', 'agentbox/w-1');
  storage = {
    async put(k: string, body: Buffer) { objects.set(k, Buffer.from(body)); },
    async get(k: string) { return objects.get(k) ?? null; },
    async getUrl(k: string) { return `https://storage.invalid/${k}`; },
    async putUrl(k: string) { return `https://storage.invalid/${k}`; },
  } as never;
});
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const fusion = JSON.stringify({ modelRoles: { ...defaultModelRoles(), enabled: true }, antigravityMode: null, account: 'acct-1' });
const env = (over: Record<string, string> = {}) => ({ ...process.env, ZERO_ITEM: 'w-1', ZERO_PRODUCT: 'alpha', CLAUDE_CONFIG_DIR: path.join(tmp, 'mac', 'claude-home'), [envName('HOME')]: path.join(tmp, 'mac', 'store'), ...over });

async function writeKit({ argv = [FAKE_CLAUDE, '-p', '--output-format', 'stream-json', '--permission-mode', 'bypassPermissions'], over = { ZERO_ROLES: fusion }, also = [DEVIN], caps = ['offline', 'roles', 'devin'] }: { argv?: string[]; over?: Record<string, string>; also?: typeof DEVIN[]; caps?: string[] } = {}) {
  const err = new PassThrough(); let said = ''; err.on('data', (d) => { said += d; });
  const code = await cloudRun({
    argv, env: env(over), cwd: mac, transport: { async invoke() { throw new Error('a kit starts nothing'); }, async stop() {} } as never, storage: storage as never, login: LOGIN,
    also, imageCaps: caps,
    // Claude Code's own line (a kit starts nothing here), which is what takes the helpers' flags.
    stdout: new PassThrough(), stderr: err, remoteCommand: 'claude', stubPath: STUB, watchParent: false, signals: new EventEmitter() as never,
    homeDir: path.join(tmp, 'home'),
    kit: { device: DEVICE, project: 'alpha', item: 'w-1', frame: { before: 'said: ', after: '' }, copy: path.join(tmp, 'mac', 'kits', 'alpha--w-1.json') },
  } as never);
  return { code, said, kit: objects.has(kitKey(DEVICE, 'alpha', 'w-1')) ? JSON.parse(objects.get(kitKey(DEVICE, 'alpha', 'w-1'))!.toString()) : null };
}

describe('the kit of a Fusion thread', () => {
  it('carries a tool config holding only the helpers\' server, on its line before everything else', async () => {
    const { code, said, kit } = await writeKit();
    expect(code, said).toBe(0);
    expect(checkKit(kit)).toBeNull();
    const at = kit.argv.indexOf('--mcp-config');
    expect(at).toBeGreaterThan(0);
    const config = kit.argv[at + 1];
    expect(config).toMatch(new RegExp(`^/tmp/${ROLES_SERVER}-`));
    expect(kit.argv.slice(at, at + 4)).toEqual(['--mcp-config', config, '--allowedTools', `mcp__${ROLES_SERVER}`]);
    expect(kit.argv.indexOf('-p')).toBeGreaterThan(at + 3);
    const file = kit.files.find((f: { path: string }) => f.path === config);
    const servers = JSON.parse(objects.get(file.key)!.toString()).mcpServers;
    expect(Object.keys(servers)).toEqual([ROLES_SERVER]);
    expect(servers[ROLES_SERVER].args).toEqual([CLOUD_ROLES_HOST]);
    expect(JSON.parse(servers[ROLES_SERVER].env.ZERO_ROLES)).toMatchObject({ item: 'w-1', product: 'alpha', sessionArgs: ['bypassPermissions'] });
  }, 60_000);

  it('carries its helpers\' sign-ins by name, and the cloud\'s start names them as it names the run\'s own', async () => {
    const { kit } = await writeKit();
    expect(kit.also).toEqual([DEVIN]);
    const payload = await startPayload(kit, { runId: 'from-phone', loginName: (k) => `name:${k}`, getUrl: (k) => `https://storage.invalid/${k}`, putUrl: (k) => `https://storage.invalid/${k}` });
    expect(payload.login.url).toBe(`name:${LOGIN.key}`);
    expect(payload.also).toEqual([{ engine: 'devin', id: 'd1', url: `name:${DEVIN.key}` }]);
  }, 60_000);

  it('leaves a kit as it was for a thread not in Fusion mode, and one with its own tool config has no second', async () => {
    const plainKit = (await writeKit({ over: {}, also: [] })).kit;
    expect(plainKit.argv).not.toContain('--mcp-config');
    expect(plainKit.also).toBeUndefined();
    const store = path.join(tmp, 'mac', 'mcp.json');
    fs.writeFileSync(store, JSON.stringify({ mcpServers: { agentbox: { command: 'node', args: ['store.mjs'], env: {} } } }));
    const withStore = (await writeKit({ argv: [FAKE_CLAUDE, '-p', '--mcp-config', store] })).kit;
    expect(withStore.argv.filter((a: string) => a === '--mcp-config')).toHaveLength(1);
    const servers = JSON.parse(objects.get(withStore.files.find((f: { path: string }) => f.path === store).key)!.toString()).mcpServers;
    expect(Object.keys(servers).sort()).toEqual(['agentbox', ROLES_SERVER].sort());
  }, 60_000);

  it('is refused with a carried sign-in of a tool the cloud does not carry, or on a Codex kit', async () => {
    const { kit } = await writeKit();
    expect(checkKit({ ...kit, also: [{ engine: 'gemini', key: 'logins/gemini/g.json' }] })).toBe('bad carried sign-in');
    expect(checkKit({ ...kit, also: [{ engine: 'devin', key: 'not-a-login' }] })).toBe('bad carried sign-in');
    expect(rolesOnlyConfigPath('run/1 x')).toBe(`/tmp/${ROLES_SERVER}-run_1_x.json`);
  }, 60_000);
});

describe('the kit writers on the computer', () => {
  const sup = fs.readFileSync(here('../main/supervisor.mts'), 'utf8');
  it('hand a Fusion thread\'s kit its role settings, as a live cloud run\'s start does', () => {
    expect(sup).toContain("...(engine === 'codex' ? {} : this._cloudRolesEnv(fresh)), AGENTBOX_KIT_DEVICE");
    expect(sup).toContain('...this._cloudRolesEnv(stub), AGENTBOX_KIT_DEVICE');
  });
});
