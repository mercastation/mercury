// WHAT CLAUDE CODE SAYS A HEADLESS RUN OFFERS, ASKED RATHER THAN READ OUT OF
// ITS BINARY.
//
// Since 2.1.353 Claude Code ships its JavaScript as Bun bytecode, so the readers
// beside this one find no command record and no model catalog to parse. A `-p`
// run speaking stream-json answers an `initialize` control request with the
// commands and models that session offers, before any turn and with no model
// call. The scan stays first: it reads an older binary, and the tests' fixtures,
// without starting a process.
//
// It runs in a temporary folder and keeps no session, so a build leaves no
// transcript behind and no project's settings colour the answer. Not `--bare`:
// that drops commands and models a worker's normal headless run has.

import { spawnSync } from 'node:child_process';
import os from 'node:os';

const REQUEST_ID = 'read-claude-initialize';

/**
 * The `initialize` answer of the Claude Code at `binPath`, or null when it gave
 * none (not a CLI, too old to speak the control protocol, or it timed out). The
 * callers decide how loudly a null fails.
 */
export function askClaude(binPath, { timeout = 60_000 } = {}) {
  let ran;
  try {
    ran = spawnSync(binPath, [
      '-p',
      '--input-format', 'stream-json',
      '--output-format', 'stream-json',
      '--verbose',
      '--no-session-persistence',
    ], {
      input: `${JSON.stringify({ type: 'control_request', request_id: REQUEST_ID, request: { subtype: 'initialize' } })}\n`,
      cwd: os.tmpdir(),
      encoding: 'utf8',
      timeout,
      maxBuffer: 64 * 1024 * 1024,
    });
  } catch { return null; }
  for (const line of (ran.stdout ?? '').split('\n')) {
    let event;
    try { event = JSON.parse(line); } catch { continue; }
    const response = event?.type === 'control_response' ? event.response : null;
    if (response?.request_id !== REQUEST_ID) continue;
    return response.subtype === 'success' && response.response && typeof response.response === 'object'
      ? response.response
      : null;
  }
  return null;
}
