// 2026-12-05: Devin in the cloud. Fusion's helpers can run on Devin, but the
// cloud had no Devin: no sign-in kept there, no `devin` in the image, and a
// Claude run carried only Codex. Measured on Devin CLI 3000.14:
// `devin auth login --force-manual-token-flow` prints a link to app.devin.ai,
// reads the pasted code only in a terminal (through a plain pipe it says "user
// canceled"), then writes its one key to $XDG_DATA_HOME/devin/credentials.toml
// and exits 0, or says "Failed to exchange code" and exits 1. `devin auth
// status` exits 0 either way and says "Logged in" with an Email line, or "Not
// logged in". So the cloud signs Devin in the way it signs Claude in, keeps
// that one file, and a Claude run lays it under its home for `devin`.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createSandbox, pickBaseEnv, devinLoginSecrets, DEVIN_CREDENTIALS, CLAUDE_TOKEN_FOR_HELPERS } from '../cloud/sandbox/server.mjs';
import { DEVIN_KEY, TOKEN } from './fixtures/cloud/fake-vendor-cli.mjs';

const FAKE = fileURLToPath(new URL('./fixtures/cloud/fake-vendor-cli.mjs', import.meta.url));
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();

let tmp: string; let files: Map<string, Buffer>; let fileServer: http.Server; let base: string; let bin: string;
let sandbox: ReturnType<typeof createSandbox> | null = null;

beforeEach(async () => {
  tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'cloud-devin-')));
  files = new Map();
  fileServer = http.createServer((req, res) => {
    if (req.method === 'GET') {
      const body = files.get(req.url!);
      if (!body) { res.writeHead(404); return res.end(); }
      res.writeHead(200); return res.end(body);
    }
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => { files.set(req.url!, Buffer.concat(chunks)); res.writeHead(200); res.end(); });
  });
  await new Promise<void>((r) => fileServer.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(fileServer.address() as { port: number }).port}`;
  bin = path.join(tmp, 'bin');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'devin'), `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" devin "$@"\n`, { mode: 0o755 });
});

afterEach(async () => {
  await sandbox?.close();
  sandbox = null;
  fileServer.closeAllConnections();
  await new Promise((r) => fileServer.close(r));
  fs.rmSync(tmp, { recursive: true, force: true });
});

const makeSandbox = (mode = '') => {
  sandbox = createSandbox({
    workRoot: path.join(tmp, 'vm-work'), pathRoot: path.join(tmp, 'vm'), bridgeSocket: path.join(tmp, 'bridge.sock'),
    baseEnv: { ...pickBaseEnv(process.env), PATH: `${bin}:${process.env.PATH}`, ...(mode ? { FAKE_VENDOR_MODE: mode } : {}) },
    terminal: (line: string) => ['sh', '-c', line], uploadRetryMs: 10, enterAfterMs: 10,
  });
  return sandbox;
};

async function until<T>(fn: () => Promise<T>, what: string, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

type Event = { kind?: string; state?: string; url?: string; message?: string; email?: string; data?: string };
const allEvents = async (): Promise<Event[]> => (await sandbox!.handle({ action: 'events', since: 0, maxBytes: 8 * 1024 * 1024 })).events;
const lastSignin = async () => (await allEvents()).filter((e) => e.kind === 'signin').at(-1);
const ended = () => until(async () => { const s = await lastSignin(); return ['saved', 'failed'].includes(s?.state ?? '') && s; }, 'the end');
const askedForCode = () => until(async () => (await allEvents()).find((e) => e.kind === 'signin' && e.state === 'needs-code'), 'the link');

describe('signing in to Devin in the cloud', () => {
  it('sends the Mac Devin’s link, takes the pasted code, and keeps only its credentials file', async () => {
    makeSandbox();
    expect((await sandbox!.handle({ action: 'signin', runId: 'si-a', engine: 'devin', saveUrl: `${base}/login-devin` })).ok).toBe(true);
    const asks = await askedForCode();
    // The link as written, not the terminal's hyperlink codes around it.
    expect(asks!.url).toBe('https://app.devin.ai/auth/cli/continue?state=s&prompt=select_account&code_challenge=c&code_challenge_method=S256&cli_pkce_marker=1');
    expect((await sandbox!.handle({ action: 'signin-code', runId: 'si-a', code: '  good-devin-code \n' })).ok).toBe(true);
    const end = await ended();
    expect(end, end?.message).toMatchObject({ state: 'saved', email: 'person@example.com' });
    const kept = JSON.parse(files.get('/login-devin')!.toString());
    expect(kept.engine).toBe('devin');
    expect(Object.keys(kept.files)).toEqual([DEVIN_CREDENTIALS]);
    expect(Buffer.from(kept.files[DEVIN_CREDENTIALS], 'base64').toString()).toContain(DEVIN_KEY);
    expect(JSON.stringify(await allEvents())).not.toContain(DEVIN_KEY);
  });

  it('sends the link whole when the line comes in two reads cut inside the terminal’s hyperlink code', async () => {
    makeSandbox('devin-split');
    await sandbox!.handle({ action: 'signin', runId: 'si-s', engine: 'devin', saveUrl: `${base}/login-devin` });
    const asks = await askedForCode();
    expect(asks!.url).toBe('https://app.devin.ai/auth/cli/continue?state=s&prompt=select_account&code_challenge=c&code_challenge_method=S256&cli_pkce_marker=1');
  });

  it('says Devin did not take a wrong code, and keeps nothing', async () => {
    makeSandbox();
    await sandbox!.handle({ action: 'signin', runId: 'si-b', engine: 'devin', saveUrl: `${base}/login-devin` });
    await askedForCode();
    await sandbox!.handle({ action: 'signin-code', runId: 'si-b', code: 'not-the-code' });
    const end = await ended();
    expect(end!.state).toBe('failed');
    expect(end!.message).toMatch(/^Devin didn’t accept that code/);
    expect(files.has('/login-devin')).toBe(false);
  });

  it('keeps nothing when Devin itself does not answer on the new key', async () => {
    makeSandbox('devin-refuses');
    await sandbox!.handle({ action: 'signin', runId: 'si-c', engine: 'devin', saveUrl: `${base}/login-devin` });
    await askedForCode();
    await sandbox!.handle({ action: 'signin-code', runId: 'si-c', code: 'good-devin-code' });
    const end = await ended();
    expect(end!.state).toBe('failed');
    expect(end!.message).toMatch(/Devin did not answer/);
    expect(files.has('/login-devin')).toBe(false);
  });
});

describe('a Claude run carrying the Devin sign-in kept in the cloud', () => {
  function packedRepo() {
    const repo = path.join(tmp, 'mac', 'repo');
    fs.mkdirSync(repo, { recursive: true });
    git(repo, 'init', '-q', '-b', 'main');
    git(repo, 'config', 'user.email', 'a@example.com');
    git(repo, 'config', 'user.name', 'A');
    fs.writeFileSync(path.join(repo, 'a.txt'), 'one\n');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'first');
    git(repo, 'checkout', '-q', '-b', 'agentbox/w-1');
    const bundle = path.join(tmp, 'in.bundle');
    git(repo, 'bundle', 'create', bundle, 'agentbox/w-1', 'main');
    files.set('/in.bundle', fs.readFileSync(bundle));
    return repo;
  }
  const credentials = `windsurf_api_key = "${DEVIN_KEY}"\napi_server_url = "https://server.example.com"\n`;
  const start = (runId: string, also: { engine: string; url: string }[]) => sandbox!.handle({
    action: 'start', runId, cwd: packedRepo(), branch: 'agentbox/w-1', bundleUrl: `${base}/in.bundle`,
    argv: [path.join(bin, 'devin'), 'print-login'],
    // The fake reads Devin's file where the run's home has it.
    env: { XDG_DATA_HOME: path.join(tmp, 'vm', process.env.HOME!, '.local', 'share') },
    login: { engine: 'claude', id: 'C1', url: `${base}/login-claude` }, also,
    results: { bundleUrl: `${base}/out.bundle`, changesUrl: `${base}/changes.bundle`, eventsUrl: `${base}/events.jsonl`, doneUrl: `${base}/done.json`, bring: [] },
  });

  it('lays the file where devin reads it under the run’s home, and never lets the run print the key', async () => {
    makeSandbox();
    files.set('/login-claude', Buffer.from(JSON.stringify({ engine: 'claude', token: TOKEN })));
    files.set('/login-devin', Buffer.from(JSON.stringify({ engine: 'devin', files: { [DEVIN_CREDENTIALS]: Buffer.from(credentials).toString('base64') } })));
    const out = await start('r-1', [{ engine: 'devin', url: `${base}/login-devin` }]);
    expect(out.ok, JSON.stringify(out)).toBe(true);
    // How the Mac learns this image can sign Devin in and carry it.
    expect(out.caps).toContain('devin');
    await until(async () => files.has('/done.json') || (await allEvents()).some((e) => e.kind === 'state' && e.state === 'failed'), 'the results');
    expect(fs.readFileSync(path.join(tmp, 'vm', process.env.HOME!, DEVIN_CREDENTIALS), 'utf8')).toBe(credentials);
    // The run's own Claude sign-in, for a Claude helper: Claude Code keeps it from its tool servers.
    const forHelpers = path.join(tmp, 'vm', process.env.HOME!, CLAUDE_TOKEN_FOR_HELPERS);
    expect(fs.readFileSync(forHelpers, 'utf8')).toBe(TOKEN);
    expect(fs.statSync(forHelpers).mode & 0o777).toBe(0o600);
    const events = await allEvents();
    expect(events.filter((e) => e.kind === 'stdout').map((e) => Buffer.from(e.data!, 'base64').toString()).join('')).toContain('windsurf_api_key');
    expect(JSON.stringify(events)).not.toContain(DEVIN_KEY);
  });

  it('runs on without Devin when the kept login is not Devin’s', async () => {
    makeSandbox();
    files.set('/login-claude', Buffer.from(JSON.stringify({ engine: 'claude', token: TOKEN })));
    files.set('/login-devin', Buffer.from(JSON.stringify({ engine: 'codex', auth: {} })));
    const out = await start('r-2', [{ engine: 'devin', url: `${base}/login-devin` }]);
    expect(out.ok, JSON.stringify(out)).toBe(true);
    await until(async () => files.has('/done.json') || (await allEvents()).some((e) => e.kind === 'state' && e.state === 'failed'), 'the results');
    expect(files.has('/done.json')).toBe(true);
    expect(fs.existsSync(path.join(tmp, 'vm', process.env.HOME!, DEVIN_CREDENTIALS))).toBe(false);
  });

  it('refuses a carried login of a tool it does not know, and one on a run that is not Claude’s', async () => {
    makeSandbox();
    const bad = await sandbox!.handle({ action: 'start', runId: 'r-3', cwd: '/x', branch: 'b', bundleUrl: `${base}/in.bundle`, argv: ['x'],
      login: { engine: 'claude', id: 'C', url: `${base}/c` }, also: [{ engine: 'gemini', url: `${base}/g` }] });
    expect(bad.ok).toBe(false);
    const notClaude = await sandbox!.handle({ action: 'start', runId: 'r-4', cwd: '/x', branch: 'b', bundleUrl: `${base}/in.bundle`, argv: ['x'],
      login: { engine: 'codex', id: 'X', url: `${base}/x` }, also: [{ engine: 'devin', url: `${base}/d` }] });
    expect(notClaude.ok).toBe(false);
  });
});

describe('what of a Devin login is never printed', () => {
  it('is its key, not its addresses', () => {
    expect(devinLoginSecrets(Buffer.from(`windsurf_api_key = "${DEVIN_KEY}"\napi_server_url = "https://server.codeium.com"\ndevin_webapp_host = "https://app.devin.ai"\n`))).toEqual([DEVIN_KEY]);
  });
});
