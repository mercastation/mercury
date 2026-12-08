// A BLOCKED PULL REQUEST GOES BACK TO ITS THREAD AS A REPLY.
//
// When a pull request is blocked by something its thread can fix (conflicts,
// failing checks or being behind base), sendBack composes the plain-language
// reply, posts it via store.answerItem with status 'open' (reopening even a
// done thread), and pokes wake so the supervisor starts a turn.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PullRequests, languageOf, sendBackWords, type PrStore } from '../main/pull-requests.mts';
import { appendPrLink } from '../main/pull-requests-disk.mts';
import type { RunGh, RunGit } from '../main/pull-requests-gh.mts';
import type { PrRow } from '../shared/pull-requests.mts';

const T0 = 1_795_000_000_000;

let tmp: string;
let productDir: string;
let userDir: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'prs-send-back-'));
  productDir = path.join(tmp, 'shop');
  userDir = path.join(tmp, 'user');
  fs.mkdirSync(productDir, { recursive: true });
  fs.mkdirSync(userDir, { recursive: true });
});

afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

const noGit: RunGit = async () => ({ code: 128, out: '' });

function row(patch: Partial<PrRow> = {}): PrRow {
  return {
    repo: 'acme/shop',
    number: 24,
    url: 'https://github.com/acme/shop/pull/24',
    title: 'Add the cart',
    createdAt: '2026-12-01T10:00:00Z',
    base: 'main',
    headOid: 'oid-24',
    group: 'blocked',
    why: ['conflict'],
    failing: [],
    canMerge: false,
    canSendBack: true,
    ...patch,
  };
}

describe('composing send-back words for a blocked pull request', () => {
  it('names conflicts, one/several/unnamed failing checks, and being behind in order', () => {
    expect(sendBackWords(row({ why: ['conflict'] }), 'feat/cart')).toBe(
      'Pull request #24 (https://github.com/acme/shop/pull/24) cannot be merged yet: it conflicts with main.\n'
      + 'Fix it on its branch (feat/cart), push, and say when it is ready to merge.',
    );

    expect(sendBackWords(row({ why: ['checks'], failing: ['unit-tests'] }), 'feat/cart')).toBe(
      'Pull request #24 (https://github.com/acme/shop/pull/24) cannot be merged yet: these checks are failing: unit-tests.\n'
      + 'Fix it on its branch (feat/cart), push, and say when it is ready to merge.',
    );

    expect(sendBackWords(row({ why: ['checks'], failing: ['unit-tests', 'typecheck'] }), 'feat/cart')).toBe(
      'Pull request #24 (https://github.com/acme/shop/pull/24) cannot be merged yet: these checks are failing: unit-tests, typecheck.\n'
      + 'Fix it on its branch (feat/cart), push, and say when it is ready to merge.',
    );

    expect(sendBackWords(row({ why: ['checks'], failing: [] }), 'feat/cart')).toBe(
      'Pull request #24 (https://github.com/acme/shop/pull/24) cannot be merged yet: its checks are failing.\n'
      + 'Fix it on its branch (feat/cart), push, and say when it is ready to merge.',
    );

    expect(sendBackWords(row({ why: ['behind'], base: 'release' }), 'feat/cart')).toBe(
      'Pull request #24 (https://github.com/acme/shop/pull/24) cannot be merged yet: its branch is behind release.\n'
      + 'Fix it on its branch (feat/cart), push, and say when it is ready to merge.',
    );

    // Non-fixable reasons (review, pending) are omitted; fixable ones stay in order.
    expect(sendBackWords(row({ why: ['conflict', 'checks', 'behind', 'review'], failing: ['lint'] }), 'feat/cart')).toBe(
      'Pull request #24 (https://github.com/acme/shop/pull/24) cannot be merged yet: it conflicts with main; these checks are failing: lint; its branch is behind main.\n'
      + 'Fix it on its branch (feat/cart), push, and say when it is ready to merge.',
    );
  });

  it('composes Portuguese replies and picks the language from the thread title and body', () => {
    expect(languageOf('Add the cart page')).toBe('en');
    expect(languageOf('Fix one bug com login')).toBe('en');
    expect(languageOf('Adicionar página de carrinho')).toBe('pt');
    expect(languageOf('Como fazer uma tela para o carrinho')).toBe('pt');

    expect(sendBackWords(row({ why: ['conflict'] }), 'feat/cart', 'pt')).toBe(
      'A PR #24 (https://github.com/acme/shop/pull/24) ainda não pode ser mesclada: tem conflito com main.\n'
      + 'Corrija no ramo dela (feat/cart), envie e avise quando estiver pronta para o merge.',
    );
    expect(sendBackWords(row({ why: ['checks'], failing: ['unit-tests', 'lint'] }), 'feat/cart', 'pt')).toBe(
      'A PR #24 (https://github.com/acme/shop/pull/24) ainda não pode ser mesclada: estas checagens estão falhando: unit-tests, lint.\n'
      + 'Corrija no ramo dela (feat/cart), envie e avise quando estiver pronta para o merge.',
    );
    expect(sendBackWords(row({ why: ['checks'], failing: [] }), 'feat/cart', 'pt')).toBe(
      'A PR #24 (https://github.com/acme/shop/pull/24) ainda não pode ser mesclada: as checagens estão falhando.\n'
      + 'Corrija no ramo dela (feat/cart), envie e avise quando estiver pronta para o merge.',
    );
    expect(sendBackWords(row({ why: ['behind'], base: 'release' }), 'feat/cart', 'pt')).toBe(
      'A PR #24 (https://github.com/acme/shop/pull/24) ainda não pode ser mesclada: o ramo está atrás de release.\n'
      + 'Corrija no ramo dela (feat/cart), envie e avise quando estiver pronta para o merge.',
    );
  });
});

describe('sending a blocked pull request back to its thread', () => {
  it('reopens a done thread via answerItem with status open and wakes the supervisor, and refuses unlinked or review-only PRs', async () => {
    appendPrLink(productDir, {
      repo: 'acme/shop', number: 24, url: 'https://github.com/acme/shop/pull/24',
      product: 'shop', thread: 'w-done', source: 'agent', head: 'feat/cart', at: T0 - 5_000,
    });
    appendPrLink(productDir, {
      repo: 'acme/shop', number: 25, url: 'https://github.com/acme/shop/pull/25',
      product: 'shop', thread: 'w-review', source: 'agent', head: 'feat/review', at: T0 - 5_000,
    });

    const replies: Array<{ slug: string; id: string; input: { answer?: string | null; status?: string | null; typed?: string } }> = [];
    let wakes = 0;
    const items = [
      { product: 'shop', id: 'w-done', title: 'Add the cart', status: 'done', createdAt: T0 - 10_000 },
      { product: 'shop', id: 'w-review', title: 'Review me', status: 'open', createdAt: T0 - 10_000 },
    ];
    const store: PrStore = {
      listProducts: () => [{ slug: 'shop', repoPath: null }],
      listItems: () => items,
      productDir: () => productDir,
      readItem: (slug, id) => items.find((i) => i.product === slug && i.id === id) ?? null,
      answerItem: (slug, id, input) => { replies.push({ slug, id, input }); },
    };

    const gh: RunGh = async (args) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
      }
      if (args[0] === 'auth' && args[1] === 'token') return { code: 0, out: 'tok-octo\n' };
      if (args[0] === 'search') {
        return {
          code: 0,
          out: JSON.stringify([{ number: 26, url: 'https://github.com/acme/shop/pull/26', repository: { nameWithOwner: 'acme/shop' } }]),
        };
      }
      if (args[0] === 'pr' && args[1] === 'view') {
        const num = Number(args[2]);
        if (num === 24) {
          return {
            code: 0,
            out: JSON.stringify({
              number: 24, url: 'https://github.com/acme/shop/pull/24', title: 'Add the cart',
              state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'UNSTABLE',
              statusCheckRollup: [{ name: 'unit-tests', status: 'COMPLETED', conclusion: 'FAILURE' }],
              reviewDecision: 'APPROVED', baseRefName: 'main', headRefName: 'feat/cart', headRefOid: 'oid-24',
              createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:05:00Z',
            }),
          };
        }
        if (num === 25) {
          return {
            code: 0,
            out: JSON.stringify({
              number: 25, url: 'https://github.com/acme/shop/pull/25', title: 'Waiting on review',
              state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', mergeStateStatus: 'BLOCKED',
              statusCheckRollup: [], reviewDecision: 'REVIEW_REQUIRED',
              baseRefName: 'main', headRefName: 'feat/review', headRefOid: 'oid-25',
              createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:05:00Z',
            }),
          };
        }
        if (num === 26) {
          return {
            code: 0,
            out: JSON.stringify({
              number: 26, url: 'https://github.com/acme/shop/pull/26', title: 'No thread PR',
              state: 'OPEN', isDraft: false, mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY',
              statusCheckRollup: [], reviewDecision: 'APPROVED',
              baseRefName: 'main', headRefName: 'feat/unlinked', headRefOid: 'oid-26',
              createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:05:00Z',
            }),
          };
        }
      }
      return { code: 1, out: '' };
    };

    const acmeGit: RunGit = async (args) => (
      args.includes('get-url') ? { code: 0, out: 'https://github.com/acme/shop.git\n' } : { code: 128, out: '' }
    );
    const watcher = new PullRequests({
      store, userDir, repoFolderOf: () => '/repos/shop', gh, git: acmeGit, now: () => T0,
      wake: () => { wakes += 1; },
    });
    await watcher.refresh();

    expect(await watcher.sendBack({ repo: 'acme/shop', number: 24 })).toEqual({ ok: true });
    expect(wakes).toBe(1);
    expect(replies).toHaveLength(1);
    expect(replies[0]).toEqual({
      slug: 'shop',
      id: 'w-done',
      input: {
        answer:
          'Pull request #24 (https://github.com/acme/shop/pull/24) cannot be merged yet: these checks are failing: unit-tests.\n'
          + 'Fix it on its branch (feat/cart), push, and say when it is ready to merge.',
        typed:
          'Pull request #24 (https://github.com/acme/shop/pull/24) cannot be merged yet: these checks are failing: unit-tests.\n'
          + 'Fix it on its branch (feat/cart), push, and say when it is ready to merge.',
        status: 'open',
      },
    });

    expect(await watcher.sendBack({ repo: 'acme/shop', number: 25 })).toEqual({
      ok: false,
      said: 'Nothing here a thread can fix.',
    });
    expect(await watcher.sendBack({ repo: 'acme/shop', number: 26 })).toEqual({
      ok: false,
      said: 'There is no thread to send this to.',
    });
    expect(wakes).toBe(1);
  });

  it('posts the reply in Portuguese when the thread itself is written in Portuguese', async () => {
    appendPrLink(productDir, {
      repo: 'acme/shop', number: 27, url: 'https://github.com/acme/shop/pull/27',
      product: 'shop', thread: 'w-pt', source: 'agent', head: 'feat/carrinho', at: T0 - 5_000,
    });
    const replies: Array<{ slug: string; id: string; input: { answer?: string; status?: 'open'; typed?: string } }> = [];
    const items = [
      { product: 'shop', id: 'w-pt', title: 'Adicionar o carrinho de compras', body: 'Para fazer o fluxo completo', status: 'open', createdAt: T0 - 10_000 },
    ];
    const store: PrStore = {
      listProducts: () => [{ slug: 'shop', repoPath: null }],
      listItems: () => items,
      productDir: () => productDir,
      readItem: (slug, id) => items.find((i) => i.product === slug && i.id === id) ?? null,
      answerItem: (slug, id, input) => { replies.push({ slug, id, input }); },
    };
    const gh: RunGh = async (args) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
      }
      if (args[0] === 'auth' && args[1] === 'token') return { code: 0, out: 'tok-octo\n' };
      if (args[0] === 'search') return { code: 0, out: '[]' };
      if (args[0] === 'pr' && args[1] === 'view') {
        return {
          code: 0,
          out: JSON.stringify({
            number: 27, url: 'https://github.com/acme/shop/pull/27', title: 'Adicionar carrinho',
            state: 'OPEN', isDraft: false, mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY',
            statusCheckRollup: [], reviewDecision: 'APPROVED',
            baseRefName: 'main', headRefName: 'feat/carrinho', headRefOid: 'oid-27',
            createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:05:00Z',
          }),
        };
      }
      return { code: 1, out: '' };
    };
    const watcher = new PullRequests({ store, userDir, repoFolderOf: () => null, gh, git: noGit, now: () => T0 });
    await watcher.refresh();

    expect(await watcher.sendBack({ repo: 'acme/shop', number: 27 })).toEqual({ ok: true });
    expect(replies[0]?.input.answer).toBe(
      'A PR #27 (https://github.com/acme/shop/pull/27) ainda não pode ser mesclada: tem conflito com main.\n'
      + 'Corrija no ramo dela (feat/carrinho), envie e avise quando estiver pronta para o merge.',
    );
  });

  it('guards concurrent sends, re-checks fresh PR state, sets busy sent-back, and cools down same head for 10 min', async () => {
    appendPrLink(productDir, {
      repo: 'acme/shop', number: 28, url: 'https://github.com/acme/shop/pull/28',
      product: 'shop', thread: 'w-fix', source: 'agent', head: 'feat/fix', at: T0 - 5_000,
    });
    const replies: Array<{ slug: string; id: string; answer?: string }> = [];
    const items = [
      { product: 'shop', id: 'w-fix', title: 'Fix tests', status: 'open', createdAt: T0 - 10_000 },
    ];
    const store: PrStore = {
      listProducts: () => [{ slug: 'shop', repoPath: null }],
      listItems: () => items,
      productDir: () => productDir,
      readItem: (slug, id) => items.find((i) => i.product === slug && i.id === id) ?? null,
      answerItem: (slug, id, input) => { replies.push({ slug, id, answer: input.answer }); },
    };

    let clock = T0;
    let currentHead = 'oid-a';
    let failing = true;
    let holdView: (() => void) | null = null;
    let viewGate: Promise<void> | null = null;

    const gh: RunGh = async (args) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
      }
      if (args[0] === 'auth' && args[1] === 'token') return { code: 0, out: 'tok-octo\n' };
      if (args[0] === 'search') return { code: 0, out: '[]' };
      if (args[0] === 'pr' && args[1] === 'view') {
        if (viewGate) await viewGate;
        return {
          code: 0,
          out: JSON.stringify({
            number: 28, url: 'https://github.com/acme/shop/pull/28', title: 'Fix tests',
            state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE',
            mergeStateStatus: failing ? 'UNSTABLE' : 'CLEAN',
            statusCheckRollup: failing ? [{ name: 'unit-tests', status: 'COMPLETED', conclusion: 'FAILURE' }] : [],
            reviewDecision: 'APPROVED', baseRefName: 'main', headRefName: 'feat/fix', headRefOid: currentHead,
            createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:05:00Z',
          }),
        };
      }
      return { code: 1, out: '' };
    };

    const watcher = new PullRequests({ store, userDir, repoFolderOf: () => null, gh, git: noGit, now: () => clock });
    await watcher.refresh();

    // Concurrent sendBack refuses the second call while the first is in flight.
    viewGate = new Promise<void>((resolve) => { holdView = resolve; });
    const first = watcher.sendBack({ repo: 'acme/shop', number: 28 });
    expect(await watcher.sendBack({ repo: 'acme/shop', number: 28 })).toEqual({
      ok: false,
      said: 'Already sending.',
    });
    holdView!();
    viewGate = null;
    expect(await first).toEqual({ ok: true });
    expect(replies).toHaveLength(1);
    expect(watcher.view().rows[0]?.busy).toBe('sent-back');

    // Same head within 10 minutes is refused, and refresh preserves busy: 'sent-back'.
    clock += 5 * 60_000;
    const midView = await watcher.refresh({ force: true });
    expect(midView.rows[0]?.busy).toBe('sent-back');
    expect(await watcher.sendBack({ repo: 'acme/shop', number: 28 })).toEqual({
      ok: false,
      said: 'Already sent back. The thread is working on it.',
    });
    expect(replies).toHaveLength(1);

    // After a new commit on the same PR, busy clears and sendBack works again; if clean on re-read, it refuses.
    currentHead = 'oid-b';
    failing = false;
    expect(await watcher.sendBack({ repo: 'acme/shop', number: 28 })).toEqual({
      ok: false,
      said: 'Nothing here a thread can fix.',
    });
    expect(replies).toHaveLength(1);

    // Failing on new head allows sending again; and after 10 min cooldown on same head it also clears.
    failing = true;
    const afterNewHead = await watcher.refresh({ force: true });
    expect(afterNewHead.rows[0]?.busy).toBeUndefined();
    expect(await watcher.sendBack({ repo: 'acme/shop', number: 28 })).toEqual({ ok: true });
    expect(replies).toHaveLength(2);

    clock += 10 * 60_000;
    const afterCooldown = await watcher.refresh({ force: true });
    expect(afterCooldown.rows[0]?.busy).toBeUndefined();
    expect(await watcher.sendBack({ repo: 'acme/shop', number: 28 })).toEqual({ ok: true });
    expect(replies).toHaveLength(3);
  });

  it('refuses cleanly without recording cooldown when answerItem is absent or throws', async () => {
    appendPrLink(productDir, {
      repo: 'acme/shop', number: 29, url: 'https://github.com/acme/shop/pull/29',
      product: 'shop', thread: 'w-err', source: 'agent', head: 'feat/err', at: T0 - 5_000,
    });
    const items = [
      { product: 'shop', id: 'w-err', title: 'Fix error', status: 'open', createdAt: T0 - 10_000 },
    ];
    let wakes = 0;
    const gh: RunGh = async (args) => {
      if (args[0] === 'auth' && args[1] === 'status') {
        return { code: 0, out: JSON.stringify({ hosts: { 'github.com': [{ state: 'success', active: true, login: 'octo' }] } }) };
      }
      if (args[0] === 'auth' && args[1] === 'token') return { code: 0, out: 'tok-octo\n' };
      if (args[0] === 'search') return { code: 0, out: '[]' };
      if (args[0] === 'pr' && args[1] === 'view') {
        return {
          code: 0,
          out: JSON.stringify({
            number: 29, url: 'https://github.com/acme/shop/pull/29', title: 'Fix error',
            state: 'OPEN', isDraft: false, mergeable: 'CONFLICTING', mergeStateStatus: 'DIRTY',
            statusCheckRollup: [], reviewDecision: 'APPROVED',
            baseRefName: 'main', headRefName: 'feat/err', headRefOid: 'oid-29',
            createdAt: '2026-12-01T10:00:00Z', updatedAt: '2026-12-01T10:05:00Z',
          }),
        };
      }
      return { code: 1, out: '' };
    };

    // Absent answerItem: returns refusal and records no cooldown.
    const store: PrStore = {
      listProducts: () => [{ slug: 'shop', repoPath: null }],
      listItems: () => items,
      productDir: () => productDir,
      readItem: (slug, id) => items.find((i) => i.product === slug && i.id === id) ?? null,
    };
    const acmeGit: RunGit = async (args) => (
      args.includes('get-url') ? { code: 0, out: 'https://github.com/acme/shop.git\n' } : { code: 128, out: '' }
    );
    const watcher = new PullRequests({
      store, userDir, repoFolderOf: () => '/repos/shop', gh, git: acmeGit, now: () => T0,
      wake: () => { wakes += 1; },
    });
    await watcher.refresh();

    expect(await watcher.sendBack({ repo: 'acme/shop', number: 29 })).toEqual({
      ok: false,
      said: 'This thread cannot take a reply.',
    });
    expect(watcher.view().rows[0]?.busy).toBeUndefined();
    expect(wakes).toBe(0);

    // Throwing answerItem: caught, returns its message, records no cooldown.
    store.answerItem = () => { throw new Error('disk full'); };
    expect(await watcher.sendBack({ repo: 'acme/shop', number: 29 })).toEqual({
      ok: false,
      said: 'disk full',
    });
    expect(watcher.view().rows[0]?.busy).toBeUndefined();
    expect(wakes).toBe(0);

    // Working answerItem right after (same head, same timestamp) succeeds because no cooldown was recorded.
    let answered = false;
    store.answerItem = () => { answered = true; };
    expect(await watcher.sendBack({ repo: 'acme/shop', number: 29 })).toEqual({ ok: true });
    expect(answered).toBe(true);
    expect(watcher.view().rows[0]?.busy).toBe('sent-back');
    expect(wakes).toBe(1);
  });
});
