// On-disk store for a project's pull-request links (pull-requests.jsonl).
//
// Node fs only, with no Electron imports, because the MCP server runs in a
// separate process and appends to this same file. Each record is written in a
// single appendFileSync call so concurrent appends do not interleave.
import fs from 'node:fs';
import path from 'node:path';
import type { PrLink, PrSource } from '../shared/pull-requests.mts';
import { machineryPath } from './store/home.mts';

const FILE = 'pull-requests.jsonl';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function asSource(value: unknown): PrSource {
  if (value === 'agent' || value === 'folder' || value === 'mention') return value;
  return 'mention';
}

function parseLine(raw: string): PrLink | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed)) return null;
  const { repo, number, thread, url, product, head, source, at, mergedAt, closedAt } = parsed;
  if (typeof repo !== 'string' || !repo) return null;
  if (typeof number !== 'number' || !Number.isInteger(number) || number <= 0) return null;
  if (typeof product !== 'string' || !product.trim()) return null;
  if (typeof thread !== 'string' || !thread) return null;

  const link: PrLink = {
    repo,
    number,
    url: typeof url === 'string' && url ? url : `https://github.com/${repo}/pull/${number}`,
    product,
    thread,
    source: asSource(source),
    at: typeof at === 'number' && Number.isFinite(at) ? at : 0,
  };
  if (typeof head === 'string' && head) link.head = head;
  if (typeof mergedAt === 'number' && Number.isFinite(mergedAt)) link.mergedAt = mergedAt;
  if (typeof closedAt === 'number' && Number.isFinite(closedAt)) link.closedAt = closedAt;
  return link;
}

/** Where a project's pull-requests.jsonl lives, beside its demands.jsonl. */
export function prLinksFile(dir: string): string {
  return machineryPath(dir, FILE);
}

export function appendPrLink(dir: string, link: PrLink): void {
  const file = prLinksFile(dir);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.appendFileSync(file, `${JSON.stringify(link)}\n`, 'utf8');
}

export function readPrLinks(dir: string): PrLink[] {
  let raw: string;
  try {
    raw = fs.readFileSync(prLinksFile(dir), 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw err;
  }
  const links: PrLink[] = [];
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue;
    const parsed = parseLine(line);
    if (parsed) links.push(parsed);
  }
  return links;
}
