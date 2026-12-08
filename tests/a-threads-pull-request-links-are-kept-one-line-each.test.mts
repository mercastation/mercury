// A THREAD'S PULL-REQUEST LINKS ARE KEPT ONE LINE EACH.
//
// Both the main app and the MCP server append PR links to a project's
// pull-requests.jsonl. Each write lands as one JSON line beside demands.jsonl,
// a missing file reads as empty, and torn or incomplete lines are skipped
// without losing the valid records around them.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { appendPrLink, prLinksFile, readPrLinks } from '../main/pull-requests-disk.mts';
import { foldLinks, prKey, type PrLink } from '../shared/pull-requests.mts';

const T0 = 1_795_000_000_000;
const MIN = 60_000;

let dir: string;
beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pr-links-'));
});
afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('reading and appending pull-request links on disk', () => {
  it('returns an empty list when pull-requests.jsonl does not exist yet', () => {
    expect(readPrLinks(dir)).toEqual([]);
  });

  it('appends one JSON line per link and reads them back in order', () => {
    const first: PrLink = {
      repo: 'acme/app',
      number: 11,
      url: 'https://github.com/acme/app/pull/11',
      product: 'app',
      thread: 'w-1',
      head: 'fix/one',
      source: 'folder',
      at: T0,
    };
    const second: PrLink = {
      repo: 'acme/app',
      number: 11,
      url: 'https://github.com/acme/app/pull/11',
      product: 'app',
      thread: 'w-1',
      source: 'agent',
      at: T0 + MIN,
      mergedAt: T0 + 2 * MIN,
    };

    appendPrLink(dir, first);
    appendPrLink(dir, second);

    const file = prLinksFile(dir);
    expect(path.basename(file)).toBe('pull-requests.jsonl');
    const raw = fs.readFileSync(file, 'utf8');
    expect(raw.endsWith('\n')).toBe(true);
    expect(raw.trimEnd().split('\n')).toHaveLength(2);

    const read = readPrLinks(dir);
    expect(read).toEqual([first, second]);
    expect(foldLinks(read).get(prKey('acme/app', 11))).toEqual({
      ...second,
      head: 'fix/one',
    });
  });

  it('skips malformed lines and lines missing repo, number or thread', () => {
    const valid: PrLink = {
      repo: 'acme/app',
      number: 5,
      url: 'https://github.com/acme/app/pull/5',
      product: 'app',
      thread: 'w-5',
      source: 'agent',
      at: T0,
    };
    const file = prLinksFile(dir);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(
      file,
      [
        '{not valid json',
        'null',
        '["an","array"]',
        JSON.stringify({ number: 1, thread: 'w-1', source: 'agent', at: T0 }),
        JSON.stringify({ repo: 'acme/app', thread: 'w-1', source: 'agent', at: T0 }),
        JSON.stringify({ repo: 'acme/app', number: 1, source: 'agent', at: T0 }),
        JSON.stringify({ repo: 'acme/app', number: 0, thread: 'w-1', source: 'agent', at: T0 }),
        JSON.stringify({ repo: 'acme/app', number: 2, product: '', thread: 'w-1', source: 'agent', at: T0 }),
        JSON.stringify({ repo: 'acme/app', number: 3, thread: 'w-1', source: 'agent', at: T0 }),
        JSON.stringify(valid),
        '',
      ].join('\n'),
      'utf8',
    );

    expect(readPrLinks(dir)).toEqual([valid]);
  });
});
