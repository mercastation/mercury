// A CLAUDE CODE WHOSE BUNDLE HOLDS NOTHING TO PARSE IS ASKED INSTEAD.
//
// MEASURED 2026-12-21: Claude Code 2.1.353 ships as Bun bytecode, the readers
// found no record and no catalog in it, and the build stopped with all fourteen
// commands "missing" while every one of them still ran, so the app never opened.
// The refusals have to be the same whichever way the answer came: a command or
// an alias the app offers that the headless run does not still stops the build.

import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as commands from '../scripts/read-claude-commands.mjs';
import * as models from '../scripts/read-claude-models.mjs';

/** A file standing for a bytecode bundle: large enough to be read, nothing in it to parse. */
function bytecodeBundle() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agentbox-bytecode-'));
  const at = path.join(dir, 'claude');
  fs.writeFileSync(at, '// @bun @bytecode\nSet the AI model for Claude CodeToggle fast mode');
  return at;
}

const command = (name, more = {}) => ({ name, description: `Does ${name}`, argumentHint: '', builtin: true, ...more });

/** The shape of 2.1.353's `initialize` answer, cut to what the readers read. */
function answer({ dropCommand = [], dropAlias = [] } = {}) {
  return {
    claude_code_version: '2.1.353',
    commands: [
      ...commands.WANTED.filter((n) => !dropCommand.includes(n)).map((n) => command(n)),
      command('usage', { aliases: ['cost', 'stats'] }),
      command('clear'),
      command('__remote-workflow'),
      command('some-skill', { builtin: false }),
    ],
    models: [
      { value: 'default', resolvedModel: 'claude-opus-5-5', displayName: 'Default (recommended)' },
      { value: 'opus', resolvedModel: 'claude-opus-5-5', displayName: 'Opus 5.5' },
      { value: 'fable', resolvedModel: 'claude-fable-5-2', displayName: 'Fable 5.2' },
      { value: 'sonnet', resolvedModel: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5' },
      { value: 'haiku', resolvedModel: 'claude-haiku-5-5', displayName: 'Haiku 5.5' },
      { value: 'claude-fable-5-1', resolvedModel: 'claude-fable-5-1', displayName: 'Fable 5.1', overflow: true },
      { value: 'claude-haiku-4-5-20251001', resolvedModel: 'claude-haiku-4-5-20251001', displayName: 'Haiku 4.5', overflow: true },
      { value: 'claude-sonnet-5', resolvedModel: 'claude-sonnet-5', displayName: 'Sonnet 5', overflow: true },
      { value: 'claude-opus-5', resolvedModel: 'claude-opus-5', displayName: 'Opus 5', overflow: true },
      { value: 'claude-fable-5', resolvedModel: 'claude-fable-5', displayName: 'Fable 5', overflow: true },
      { value: 'claude-opus-4-8', resolvedModel: 'claude-opus-4-8', displayName: 'Opus 4.8', overflow: true },
    ].filter((m) => !dropAlias.includes(m.value)),
  };
}

describe('the commands reader asks a bundle it cannot parse', () => {
  it('builds the table from the headless answer, the fourteen first', () => {
    const table = commands.build(bytecodeBundle(), { ask: () => answer() });
    expect(table.readFrom).toBe('2.1.353');
    expect(table.commands.slice(0, commands.WANTED.length).map((c) => c.name)).toEqual(commands.WANTED);
    expect(table.commands.find((c) => c.name === 'usage')).toMatchObject({ aliases: ['cost', 'stats'], argumentHint: null, whole: true });
  });

  it('leaves out what the menu cannot offer: adapter gaps, internal names, skills that are not built in', () => {
    const names = commands.build(bytecodeBundle(), { ask: () => answer() }).commands.map((c) => c.name);
    expect(names).not.toContain('clear');
    expect(names).not.toContain('__remote-workflow');
    expect(names).not.toContain('some-skill');
  });

  it('still stops the build, with the name in it, when the headless run does not offer one', () => {
    expect(() => commands.build(bytecodeBundle(), { ask: () => answer({ dropCommand: ['compact'] }) }))
      .toThrow(/\/compact/);
  });

  it('stops the build when the CLI gives no answer either', () => {
    expect(() => commands.build(bytecodeBundle(), { ask: () => null })).toThrow(/initialize/);
  });
});

describe('the models reader asks a bundle it cannot parse', () => {
  it('labels each alias with the model the CLI resolves it to, and the one before it in its family', () => {
    const table = models.build(bytecodeBundle(), { ask: () => answer() });
    expect(table.models.map((m) => `${m.alias}=${m.id}`)).toEqual([
      'opus=claude-opus-5-5', 'claude-opus-5=claude-opus-5',
      'sonnet=claude-sonnet-5-5', 'claude-sonnet-5=claude-sonnet-5',
      'haiku=claude-haiku-5-5', 'claude-haiku-4-5-20251001=claude-haiku-4-5-20251001',
      'fable=claude-fable-5-2', 'claude-fable-5-1=claude-fable-5-1',
    ]);
    expect(table.models.find((m) => m.alias === 'fable')?.label).toBe('Fable 5.2');
  });

  it('names no default level, rather than carrying one an older Claude Code read', () => {
    const table = models.build(bytecodeBundle(), { ask: () => answer() });
    expect(table.models.every((m) => m.defaultLevel === null)).toBe(true);
  });

  it('still stops the build when an alias the picker offers is gone', () => {
    expect(() => models.build(bytecodeBundle(), { ask: () => answer({ dropAlias: ['haiku'] }) }))
      .toThrow(/haiku/);
  });
});
