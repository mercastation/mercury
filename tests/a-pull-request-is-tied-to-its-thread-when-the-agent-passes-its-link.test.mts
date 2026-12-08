// A PULL REQUEST IS TIED TO ITS THREAD WHEN THE AGENT PASSES ITS LINK.
//
// Workers can report the GitHub pull request they opened via the `pr` argument
// on `update_work_item`. Valid github.com PR URLs append one `agent` link line
// to the product's pull-requests.jsonl (deduped when already tied), invalid
// links are refused in plain words without writing anything, and both the
// worker brief and shared/instruction-defaults.json tell agents to pass `pr`.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPrLinks } from '../main/pull-requests-disk.mts';
import { foldLinks, prKey } from '../shared/pull-requests.mts';
import { Store } from '../main/store.mts';

const REPO = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const BRIEF_SENTENCE = 'When you open a pull request, pass its link as `pr` to update_work_item, so it is tied to this thread.';

let product: { id: string; name: string; dir: string };
let work: typeof import('../mcp/core/work.mts');
let built: Array<ReturnType<typeof import('../mcp/tools.mts')['buildTools']>> = [];
const inheritedItem = process.env.ZERO_ITEM;

beforeEach(async () => {
  delete process.env.ZERO_ITEM;
  const home = (await import('../main/store/home.mts')).appHome();
  process.env.STORE_ACCOUNT_ID = 'acct-pr-tool';
  fs.mkdirSync(path.join(home, 'accounts', 'acct-pr-tool'), { recursive: true });
  const { resolveAccount } = await import('../mcp/core/account.mts');
  resolveAccount();
  const { createProduct } = await import('../mcp/core/products.mts');
  const made = createProduct(`Shop ${Math.random().toString(36).slice(2, 8)}`);
  product = { id: made.id, name: made.name, dir: path.join(home, 'accounts', 'acct-pr-tool', made.id) };
  work = await import('../mcp/core/work.mts');
});

afterEach(() => {
  for (const b of built) b.claims._stop();
  built = [];
  delete process.env.STORE_ACCOUNT_ID;
  if (inheritedItem === undefined) delete process.env.ZERO_ITEM;
  else process.env.ZERO_ITEM = inheritedItem;
});

async function makeUpdater(ownItem: string) {
  const { buildTools } = await import('../mcp/tools.mts');
  const b = buildTools({ holder: `test-${Math.random()}`, ownItem });
  built.push(b);
  const tool = b.tools.find((t) => t.name === 'update_work_item');
  if (!tool) throw new Error('update_work_item tool not registered');
  return (args: Record<string, unknown>) => tool.run(args);
}

describe('update_work_item pr parameter', () => {
  it('writes one agent line to pull-requests.jsonl, echoes pr, and skips duplicate writes', async () => {
    const row = work.createItem(product.id, { title: 'Add the cart' }, { source: 'founder' });
    const runUpdate = await makeUpdater(row.id);

    const first = await runUpdate({
      id: row.id,
      note: 'Opened the pull request.',
      pr: 'https://github.com/acme/shop/pull/42/files',
    });
    expect(first.isError).toBeUndefined();
    expect(JSON.parse(first.content[0].text)).toMatchObject({
      id: row.id,
      note: 'Opened the pull request.',
      pr: 'https://github.com/acme/shop/pull/42',
    });

    const linesAfterFirst = readPrLinks(product.dir);
    expect(linesAfterFirst).toHaveLength(1);
    expect(linesAfterFirst[0]).toMatchObject({
      repo: 'acme/shop',
      number: 42,
      url: 'https://github.com/acme/shop/pull/42',
      product: product.id,
      thread: row.id,
      source: 'agent',
    });

    const second = await runUpdate({
      id: row.id,
      pr: 'https://github.com/acme/shop/pull/42#issuecomment-7',
    });
    expect(second.isError).toBeUndefined();
    expect(readPrLinks(product.dir)).toHaveLength(1);
  });

  it('ignores an invalid pr link without failing the update and writes nothing', async () => {
    const row = work.createItem(product.id, { title: 'Add the cart' }, { source: 'founder' });
    const runUpdate = await makeUpdater(row.id);

    const bad = await runUpdate({
      id: row.id,
      note: 'Update still lands even with a GitLab link.',
      pr: 'https://gitlab.com/acme/shop/-/merge_requests/42',
    });
    expect(bad.isError).toBeUndefined();
    expect(JSON.parse(bad.content[0].text)).toMatchObject({
      id: row.id,
      note: 'Update still lands even with a GitLab link.',
      prIgnored: 'not a github.com pull request link',
    });
    expect(readPrLinks(product.dir)).toEqual([]);
  });

  it('ignores pr when updating another thread without blocking the note', async () => {
    const own = work.createItem(product.id, { title: 'Own thread' }, { source: 'founder' });
    const other = work.createItem(product.id, { title: 'Other thread' }, { source: 'founder' });
    const runUpdate = await makeUpdater(own.id);

    const res = await runUpdate({
      id: other.id,
      note: 'Cross-thread note.',
      pr: 'https://github.com/acme/shop/pull/99',
    });
    expect(res.isError).toBeUndefined();
    expect(JSON.parse(res.content[0].text)).toMatchObject({
      prIgnored: 'a pull request can only be tied to your own thread',
    });
    expect(readPrLinks(product.dir)).toEqual([]);
  });

  it('keeps the update when appending pull-requests.jsonl throws and reports prIgnored', async () => {
    const row = work.createItem(product.id, { title: 'Unwritable links' }, { source: 'founder' });
    const runUpdate = await makeUpdater(row.id);
    const { prLinksFile } = await import('../main/pull-requests-disk.mts');
    const linksPath = prLinksFile(product.dir);
    fs.mkdirSync(linksPath, { recursive: true });

    const res = await runUpdate({
      id: row.id,
      note: 'Still saved the note.',
      pr: 'https://github.com/acme/shop/pull/77',
    });
    expect(res.isError).toBeUndefined();
    expect(JSON.parse(res.content[0].text)).toMatchObject({
      id: row.id,
      note: 'Still saved the note.',
      prIgnored: 'could not be saved',
    });
  });

  it('delivers prIgnored even when the update answer is not a plain object', async () => {
    const row = work.createItem(product.id, { title: 'Primitive answer' }, { source: 'founder' });
    const { buildTools } = await import('../mcp/tools.mts');
    const b = buildTools({ holder: `test-${Math.random()}`, ownItem: row.id });
    built.push(b);
    b.claims.update = (async () => 'updated') as typeof b.claims.update;
    const tool = b.tools.find((t) => t.name === 'update_work_item')!;

    const res = await tool.run({ id: row.id, note: 'Hi', pr: 'not-a-pr-url' });
    expect(res.isError).toBeUndefined();
    expect(JSON.parse(res.content[0].text)).toEqual({
      result: 'updated',
      prIgnored: 'not a github.com pull request link',
    });
  });

  it('writes the folder slug and lands in the exact folder Store.productDir reads even if project.id differs', async () => {
    const home = (await import('../main/store/home.mts')).appHome();
    const accountRoot = path.join(home, 'accounts', 'acct-pr-tool');
    const folderSlug = `drifted-folder-${Math.random().toString(36).slice(2, 8)}`;
    const driftedDir = path.join(accountRoot, folderSlug);
    fs.mkdirSync(driftedDir, { recursive: true });
    fs.writeFileSync(
      path.join(driftedDir, 'project.json'),
      JSON.stringify({ schemaVersion: 1, id: 'different-project-id', name: 'Drifted Shop' }),
    );
    const { createWorkItem } = await import('../main/store/work-items.mts');
    const row = createWorkItem(driftedDir, { title: 'Drifted thread' }, { source: 'founder' });

    const runUpdate = await makeUpdater(row.id);
    const res = await runUpdate({
      id: row.id,
      note: 'Opened drifted PR.',
      pr: 'https://github.com/acme/drifted/pull/88',
    });
    expect(res.isError).toBeUndefined();

    const store = await new Store({ storeRoot: home, accountId: 'acct-pr-tool', accountRoot, products: [] }).init();
    const found = store.listProducts().find((p) => p.slug === folderSlug);
    expect(found).toBeDefined();
    expect(store.productDir(found!.slug)).toBe(driftedDir);

    const folded = foldLinks(readPrLinks(store.productDir(found!.slug)));
    expect(folded.get(prKey('acme/drifted', 88))).toMatchObject({
      repo: 'acme/drifted',
      number: 88,
      url: 'https://github.com/acme/drifted/pull/88',
      product: found!.slug,
      thread: row.id,
      source: 'agent',
    });
  });
});

describe('worker brief and instruction defaults', () => {
  it('both tell workers to pass pr to update_work_item when opening a pull request', () => {
    const brief = fs.readFileSync(path.join(REPO, 'briefs', 'worker.md'), 'utf8');
    const defaults = JSON.parse(fs.readFileSync(path.join(REPO, 'shared', 'instruction-defaults.json'), 'utf8')) as { system: string };
    expect(brief).toContain(BRIEF_SENTENCE);
    expect(defaults.system).toBe(brief);
  });
});
