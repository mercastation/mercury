// A FUSION THREAD IN THE CLOUD HAS ITS HELPERS THERE (2026-12-05).
//
// "precisa adicionar suporte da conta do devin na cloud": Fusion's helpers can
// run on Devin, Antigravity, Codex or Claude Code, but a thread that ran in the
// cloud had none of them. The store answers a cloud run from the Mac, and it
// leaves `ask_role`, `ask_roles` and `list_roles` out there (mcp/tools.mts),
// because a helper started on the Mac would work on the Mac's copy of the
// folder, not the one the run changes. Read in the code: no cloud run's tool
// list held a role tool, and the cloud image had no `devin`. Now a Fusion
// thread's Claude run in the cloud gets a roles server in the sandbox, on the
// Mac's own roles code, its helpers on the sign-ins the run carried.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { CLOUD_ROLES_HOST, ROLES_SERVER, helperLoginsWanted, rolesForTheCloud } from '../main/cloud/roles.mts';
import { loginsCarriedBy } from '../main/cloud/run-cli.mts';
import { markCloudLogin, recordCloudLogin } from '../main/cloud/logins.mts';
import { Supervisor } from '../main/supervisor.mts';
import { ROLES_FILES, SANDBOX_ROLES } from '../scripts/sandbox-roles.mjs';
import { CLAUDE_TOKEN_FOR_HELPERS } from '../mcp/roles-cloud-host.mts';
import { CLAUDE_TOKEN_FOR_HELPERS as SANDBOX_CLAUDE_TOKEN } from '../cloud/sandbox/server.mjs';
import { defaultModelRoles } from '../shared/model-roles.mts';
import { devinTiles } from '../renderer/src/components/Settings.tsx';
import { SETUP, kindName, planName, signInView } from '../renderer/src/cloud-setup.ts';
import type { CloudStatus, CloudSignIn } from '../renderer/src/cloud-menu.ts';

const ROOT = path.resolve(import.meta.dirname, '..');
const read = (p: string) => fs.readFileSync(p, 'utf8');

let tmp: string;
beforeEach(() => { tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'fusion-cloud-'))); });
afterEach(() => { fs.rmSync(tmp, { recursive: true, force: true }); });

const fusion = (over: Record<string, unknown> = {}) => JSON.stringify({ modelRoles: { ...defaultModelRoles(), enabled: true }, antigravityMode: 'full-access', account: 'acct-1', ...over });

describe('which cloud runs get the helpers', () => {
  const ask = (env: NodeJS.ProcessEnv, o: { caps?: string[]; engine?: string; argv?: string[] } = {}) => rolesForTheCloud({ env, caps: o.caps ?? ['offline', 'roles'], engine: o.engine ?? 'claude', argv: o.argv ?? ['-p', '--permission-mode', 'bypassPermissions'], cwd: '/Users/someone/proj' });

  it('a Fusion thread\'s Claude run, on an image that can, with the server allowed as the store is', () => {
    const got = ask({ ZERO_ROLES: fusion(), ZERO_ITEM: 'w-0a1b2c3d4e', ZERO_PRODUCT: 'proj' });
    expect(got?.name).toBe(ROLES_SERVER);
    expect(got?.server.command).toBe('node');
    expect(got?.server.args).toEqual([CLOUD_ROLES_HOST]);
    expect(got?.server.env.ZERO_CWD).toBe('/Users/someone/proj');
    expect(JSON.parse(got!.server.env.ZERO_ROLES)).toMatchObject({ item: 'w-0a1b2c3d4e', product: 'proj', account: 'acct-1', antigravityMode: 'full-access', sessionArgs: ['bypassPermissions'] });
    expect(got?.allow).toEqual(['--allowedTools', `mcp__${ROLES_SERVER}`]);
  });

  it('asks the helpers to ask nothing only when the run itself asks nothing', () => {
    const asking = ask({ ZERO_ROLES: fusion() }, { argv: ['-p', '--permission-mode', 'acceptEdits'] });
    expect(JSON.parse(asking!.server.env.ZERO_ROLES).sessionArgs).toBeNull();
  });

  it('none for a thread not in Fusion mode, a Codex or Antigravity run, or an image that cannot', () => {
    expect(ask({})).toBeNull();
    expect(ask({ ZERO_ROLES: 'not json' })).toBeNull();
    expect(ask({ ZERO_ROLES: fusion() }, { engine: 'codex' })).toBeNull();
    expect(ask({ ZERO_ROLES: fusion() }, { engine: 'antigravity' })).toBeNull();
    expect(ask({ ZERO_ROLES: fusion() }, { caps: ['offline', 'browser'] })).toBeNull();
  });

  it('wants the Devin and Antigravity sign-ins its enabled helpers run on, and nothing outside Fusion', () => {
    expect(helperLoginsWanted({ ZERO_ROLES: fusion() })).toEqual(['devin', 'antigravity']);
    const roles = defaultModelRoles();
    roles.roles.explorer.enabled = false;
    expect(helperLoginsWanted({ ZERO_ROLES: fusion({ modelRoles: roles }) })).toEqual(['antigravity']);
    expect(helperLoginsWanted({})).toEqual([]);
  });
});

describe('the sign-ins a Fusion run carries', () => {
  it('carries Codex as before, and the Devin and Antigravity accounts its helpers want', () => {
    recordCloudLogin('codex', 'acct-c', { id: 'c1', expiresAt: Date.now() + 10 * 24 * 3_600_000 }, { home: tmp });
    recordCloudLogin('devin', 'acct-d', { id: 'd1', email: 'person@example.com' }, { home: tmp });
    recordCloudLogin('antigravity', 'acct-g', { id: 'g1', email: 'person@example.com' }, { home: tmp });
    expect(loginsCarriedBy('claude', { home: tmp }).map((l) => l.engine)).toEqual(['codex']);
    const all = loginsCarriedBy('claude', { home: tmp, helpers: ['devin', 'antigravity'] });
    expect(all.map((l) => [l.engine, l.id])).toEqual([['codex', 'c1'], ['devin', 'd1'], ['antigravity', 'g1']]);
    expect(all[1].key).toMatch(/^logins\/devin\/d1\.json$/);
    expect(loginsCarriedBy('codex', { home: tmp, helpers: ['devin'] })).toEqual([]);
  });

  it('carries nothing for a helper with no cloud account', () => {
    expect(loginsCarriedBy('claude', { home: tmp, helpers: ['devin'] })).toEqual([]);
  });
});

describe('the helpers\' server in the sandbox', () => {
  // Stand-ins for the CLIs, by path, so no real Devin or Claude Code ever runs.
  function fakes() {
    const bin = path.join(tmp, 'bin');
    fs.mkdirSync(bin);
    const seen = path.join(tmp, 'seen');
    fs.mkdirSync(seen);
    const script = (name: string, reply: string) => {
      const js = path.join(bin, `${name}.mjs`);
      fs.writeFileSync(js, `import fs from 'node:fs';\nconst seen = { argv: process.argv.slice(2), cwd: process.cwd(), token: process.env.CLAUDE_CODE_OAUTH_TOKEN || null, apiKey: process.env.ANTHROPIC_API_KEY || null, depth: process.env.ZERO_ROLE_DEPTH || null };\nfs.writeFileSync(${JSON.stringify(path.join(seen, name + '.json'))}, JSON.stringify(seen));\nprocess.stdout.write(${JSON.stringify(reply)});\n`);
      const sh = path.join(bin, name);
      fs.writeFileSync(sh, `#!/bin/sh\nexec "${process.execPath}" "${js}" "$@"\n`, { mode: 0o755 });
      return sh;
    };
    return {
      seen: (name: string) => JSON.parse(read(path.join(seen, `${name}.json`))),
      devinBin: script('devin', 'Found the three files the parser reads.\n'),
      claudeBin: script('claude', JSON.stringify({ result: 'Keep the parser pure.', session_id: 's-1', is_error: false })),
    };
  }

  async function talk(env: NodeJS.ProcessEnv, calls: Record<string, unknown>[]) {
    const child = spawn(process.execPath, [path.join(ROOT, 'mcp', 'roles-cloud-host.mts')], { cwd: env.ZERO_CWD, env, stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    child.stdout.on('data', (d) => { out += d; });
    let err = '';
    child.stderr.on('data', (d) => { err += d; });
    const lines = [{ jsonrpc: '2.0', id: 0, method: 'initialize', params: { protocolVersion: '2024-11-05' } }, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, ...calls.map((c, i) => ({ jsonrpc: '2.0', id: i + 2, method: 'tools/call', params: c }))];
    for (const l of lines) child.stdin.write(`${JSON.stringify(l)}\n`);
    const want = lines.length;
    const end = Date.now() + 30_000;
    while (out.split('\n').filter(Boolean).length < want) {
      if (Date.now() > end) throw new Error(`no answer: ${out}\n${err}`);
      await new Promise((r) => setTimeout(r, 25));
    }
    child.stdin.end();
    return out.split('\n').filter(Boolean).map((l) => JSON.parse(l)).sort((a, b) => a.id - b.id);
  }

  it('offers the role tools and runs a Devin helper in the run\'s own folder', async () => {
    const f = fakes();
    const work = path.join(tmp, 'work');
    fs.mkdirSync(work);
    const env = { PATH: process.env.PATH, HOME: path.join(tmp, 'home'), ZERO_CWD: work, ZERO_ROLES: fusion({ item: 'w-0a1b2c3d4e', devinBin: f.devinBin, claudeBin: f.claudeBin }) };
    const [init, list, asked] = await talk(env, [{ name: 'ask_role', arguments: { role: 'explorer', message: 'Which files read the parser?' } }]);
    expect(init.result.capabilities).toEqual({ tools: {} });
    expect(list.result.tools.map((t: { name: string }) => t.name)).toEqual(['list_roles', 'ask_role', 'ask_roles']);
    expect(asked.result.isError).toBeUndefined();
    const reply = JSON.parse(asked.result.content[0].text);
    expect(reply).toMatchObject({ role: 'explorer', engine: 'devin', engineLabel: 'Devin', reply: 'Found the three files the parser reads.' });
    const devin = f.seen('devin');
    expect(devin.cwd).toBe(work);
    expect(devin.argv).toEqual(expect.arrayContaining(['--model', 'swe-2-1-medium', '--permission-mode', 'smart', '-p']));
    expect(devin.depth).toBe('1');
  });

  it('keeps the run\'s Claude sign-in for a Claude helper, and never an API key', async () => {
    const f = fakes();
    const work = path.join(tmp, 'work');
    fs.mkdirSync(work);
    const token = 'sk-ant-oat01-' + 'T'.repeat(40); // public-check: allow (made up)
    const env = { PATH: process.env.PATH, HOME: path.join(tmp, 'home'), ZERO_CWD: work, CLAUDE_CODE_OAUTH_TOKEN: token, ANTHROPIC_API_KEY: 'sk-ant-api03-made-up', ZERO_ROLES: fusion({ devinBin: f.devinBin, claudeBin: f.claudeBin }) };
    const [, , asked] = await talk(env, [{ name: 'ask_role', arguments: { role: 'architect', message: 'Pure or not?' } }]);
    expect(JSON.parse(asked.result.content[0].text)).toMatchObject({ role: 'architect', engine: 'claude', reply: 'Keep the parser pure.' });
    expect(f.seen('claude')).toMatchObject({ token, apiKey: null, cwd: work });
  });

  // Seen in a real cloud run (2026-12-05): the helper answered "Not logged in".
  // Claude Code hands its tool servers every variable but CLAUDE_CODE_OAUTH_TOKEN,
  // so the sandbox lays the run's token in a file only the agent reads.
  it('finds the run\'s Claude sign-in in the sandbox\'s file when Claude Code kept it from the server', async () => {
    const f = fakes();
    const work = path.join(tmp, 'work');
    fs.mkdirSync(work);
    const home = path.join(tmp, 'home');
    const token = 'sk-ant-oat01-' + 'F'.repeat(40); // public-check: allow (made up)
    fs.mkdirSync(path.join(home, path.dirname(CLAUDE_TOKEN_FOR_HELPERS)), { recursive: true });
    fs.writeFileSync(path.join(home, CLAUDE_TOKEN_FOR_HELPERS), `${token}\n`, { mode: 0o600 });
    const env = { PATH: process.env.PATH, HOME: home, ZERO_CWD: work, ZERO_ROLES: fusion({ devinBin: f.devinBin, claudeBin: f.claudeBin }) };
    const [, , architect, explorer] = await talk(env, [
      { name: 'ask_role', arguments: { role: 'architect', message: 'Pure or not?' } },
      { name: 'ask_role', arguments: { role: 'explorer', message: 'Which files?' } },
    ]);
    expect(architect.result.isError).toBeUndefined();
    expect(explorer.result.isError).toBeUndefined();
    expect(f.seen('claude').token).toBe(token);
    // Only a Claude helper is given it.
    expect(f.seen('devin').token).toBeNull();
  });

  it('lays the token where the server reads it, the same place on both sides', () => {
    expect(CLAUDE_TOKEN_FOR_HELPERS).toBe(SANDBOX_CLAUDE_TOKEN);
  });

  it('says why a helper could not run, as the tool\'s error', async () => {
    const f = fakes();
    const work = path.join(tmp, 'work');
    fs.mkdirSync(work);
    const roles = defaultModelRoles();
    roles.roles.explorer.enabled = false;
    const env = { PATH: process.env.PATH, HOME: path.join(tmp, 'home'), ZERO_CWD: work, ZERO_ROLES: fusion({ modelRoles: { ...roles, enabled: true }, devinBin: f.devinBin, claudeBin: f.claudeBin }) };
    const [, , asked] = await talk(env, [{ name: 'ask_role', arguments: { role: 'explorer', message: 'x' } }]);
    expect(asked.result.isError).toBe(true);
    expect(asked.result.content[0].text).toMatch(/disabled/);
  });

  it('offers no asking to a helper already at the depth a helper may delegate to', async () => {
    const work = path.join(tmp, 'work');
    fs.mkdirSync(work);
    const [, list] = await talk({ PATH: process.env.PATH, HOME: path.join(tmp, 'home'), ZERO_CWD: work, ZERO_ROLE_DEPTH: '2', ZERO_ROLES: fusion() }, []);
    expect(list.result.tools.map((t: { name: string }) => t.name)).toEqual(['list_roles']);
  });
});

describe('the roles code in the cloud image', () => {
  it.each(ROLES_FILES)('%s is the Mac\'s own, as it is now', (rel) => {
    expect(read(path.join(SANDBOX_ROLES, rel)), `run node scripts/sandbox-roles.mjs: ${rel} changed`).toBe(read(path.join(ROOT, rel)));
  });

  it('holds every file the roles server imports, and nothing else of the app', () => {
    const relative = (from: string) => [...read(path.join(ROOT, from)).matchAll(/^import [^;]*? from '(\.[^']+)';/gm)].map((m) => path.relative(ROOT, path.resolve(path.dirname(path.join(ROOT, from)), m[1])));
    const reached = new Set<string>();
    const walk = (rel: string) => { if (reached.has(rel)) return; reached.add(rel); for (const next of relative(rel)) walk(next); };
    walk('mcp/roles-cloud-host.mts');
    expect([...reached].sort()).toEqual([...ROLES_FILES].sort());
  });

  it('is installed in the image where the Mac starts it, beside Devin', () => {
    const docker = read(path.join(ROOT, 'cloud', 'sandbox', 'Dockerfile'));
    expect(docker).toMatch(/^COPY roles \/opt\/agentbox\/roles$/m);
    expect(docker).toMatch(/static\.devin\.ai\/cli\/current\/manifest\.json/);
    expect(docker).toMatch(/sha256sum -c -/);
    expect(CLOUD_ROLES_HOST).toBe('/opt/agentbox/roles/mcp/roles-cloud-host.mts');
  });
});

describe('the app\'s side', () => {
  const supervisor = (over: Record<string, unknown> = {}) => Object.assign(new Supervisor({ home: tmp, storeRoot: tmp, maxConcurrentSessions: 1, authProfiles: ['default'], accountId: 'acct-1', ...over }, { listItems: () => [], listProducts: () => [] }, '/nonexistent-app'), {
    engineChoices: () => [{ id: 'claude' }, { id: 'codex' }],
  });

  it('offers a Devin account for the cloud where this Mac has Devin and the image can sign it in', () => {
    const kinds = (here: boolean, image: boolean) => Object.assign(supervisor(), { _devinHere: () => here, _imageSignsDevinIn: () => image })._cloudKinds();
    expect(kinds(true, true)).toEqual(['claude', 'codex', 'devin']);
    expect(kinds(false, true)).toEqual(['claude', 'codex']);
    // An image older than Devin's sign-in refuses it, and trying again would never help.
    expect(kinds(true, false)).toEqual(['claude', 'codex']);
  });

  it('lists the Devin accounts added for the cloud, and hands a run the one that is this Mac\'s', () => {
    recordCloudLogin('devin', 'acct-d', { id: 'd1', email: 'person@example.com' }, { home: tmp });
    const sup = supervisor();
    expect(sup._cloudAccounts().filter((a) => a.engine === 'devin')).toEqual([expect.objectContaining({ engine: 'devin', key: 'acct-d', name: 'person@example.com', ready: true })]);
    expect(sup._cloudAccountEnv().AGENTBOX_CLOUD_DEVIN_ACCOUNT).toBe('acct-d');
  });

  it('hands a run a working Devin login before a broken one added first', () => {
    recordCloudLogin('devin', 'acct-d', { id: 'd1', email: 'person@example.com' }, { home: tmp });
    recordCloudLogin('devin', 'acct-e', { id: 'e1', email: 'person@example.com' }, { home: tmp });
    markCloudLogin('devin', 'acct-d', 'd1', { broken: 'missing' }, { home: tmp });
    expect(supervisor()._cloudAccountEnv().AGENTBOX_CLOUD_DEVIN_ACCOUNT).toBe('acct-e');
  });

  it('starts a Devin sign-in as Devin\'s, not as Claude\'s', async () => {
    const sup = supervisor();
    await sup.cloudSignIn('start', 'devin', null);
    expect(sup._cloudSignInsNow().map((s) => s.engine)).toEqual(['devin']);
    await expect(sup.cloudSignIn('start', 'gemini', null)).rejects.toThrow(/not an engine/);
  });

  it('hands a Fusion thread\'s cloud run its role settings, and no other thread', () => {
    const sup = supervisor({ antigravityMode: 'auto', cloudAntigravityMode: 'full-access' });
    const env = sup._cloudRolesEnv({ id: 'w-0a1b2c3d4e', product: 'proj', fusion: true } as never);
    expect(JSON.parse(env.ZERO_ROLES!)).toMatchObject({ modelRoles: { enabled: true }, antigravityMode: 'full-access', account: 'acct-1' });
    expect(sup._cloudRolesEnv({ id: 'w-0a1b2c3d4f', product: 'proj', fusion: false } as never)).toEqual({});
  });
});

describe('the Devin page with a cloud', () => {
  const cloud = (accounts: unknown[] = [], kinds = ['claude', 'codex', 'devin']) => ({ setUp: true, mode: 'all', accounts, kinds }) as unknown as CloudStatus;
  const reading = { profile: 'default', account: 'A Person', plan: 'Pro', limits: [], at: 1 };
  const asked: unknown[] = [];
  const onCloudSignIn = (key: string | null, email: string | null) => { asked.push([key, email]); };

  it('offers Add to cloud on this computer\'s Devin until the cloud has one', () => {
    const [here] = devinTiles(reading, cloud(), { onCloudSignIn });
    expect(here.places).toEqual(['here']);
    expect(here.cloudAct?.word).toBe('Add to cloud');
    here.cloudAct!.onUse();
    expect(asked.at(-1)).toEqual([null, null]);
  });

  it('tags it Cloud once the cloud has its login, and asks again for a broken one', () => {
    const [here] = devinTiles(reading, cloud([{ engine: 'devin', key: 'acct-d', name: 'person@example.com', ready: true, state: 'ok' }]), { onCloudSignIn });
    expect(here.places).toEqual(['here', 'cloud']);
    expect(here.cloudAct).toBeNull();
    const [broken] = devinTiles(reading, cloud([{ engine: 'devin', key: 'acct-d', name: 'person@example.com', ready: false, state: 'broken' }]), { onCloudSignIn });
    expect(broken.cloudAct?.word).toBe('Sign in to cloud again');
  });

  it('offers nothing for the cloud where none is set up, while Devin is signed out here, or where the image cannot sign Devin in', () => {
    expect(devinTiles(reading, null, { onCloudSignIn })[0].cloudAct).toBeNull();
    expect(devinTiles({ profile: 'default', signedOut: true }, cloud(), { onCloudSignIn })[0].cloudAct).toBeNull();
    expect(devinTiles(reading, cloud([], ['claude', 'codex']), { onCloudSignIn })[0].cloudAct).toBeNull();
  });

  it('names Devin\'s page and its use on the cloud setup screen', () => {
    expect(kindName('devin')).toBe('Devin');
    expect(planName('devin')).toBe('For Fusion’s helpers');
    expect(SETUP.signInHead('devin')).toBe('Sign in to Devin');
    const s = { engine: 'devin', key: 'acct-d', state: 'needs-code', url: 'https://app.devin.ai/auth/cli/continue?x=1', code: null, message: null } as CloudSignIn;
    expect(signInView(s).lead).toBe('Approve on Devin’s page, then copy the code it shows.');
    expect(SETUP.homeLedeHelpers.split(' ').length).toBeLessThanOrEqual(10);
  });
});
