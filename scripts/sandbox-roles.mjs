// FUSION'S HELPERS GO INTO THE CLOUD IMAGE AS THE MAC'S OWN CODE.
//
// The image is built from cloud/sandbox alone, so the files a cloud run's roles
// server runs (mcp/roles-cloud-host.mts and what it imports) are copied into
// cloud/sandbox/roles at the same paths. They use Node's own modules only.
// Run this after changing any of them; tests/a-fusion-thread-in-the-cloud-has-its-helpers-there
// fails until you do.
//
//   node scripts/sandbox-roles.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const SANDBOX_ROLES = path.join(root, 'cloud', 'sandbox', 'roles');

export const ROLES_FILES = [
  'mcp/roles-cloud-host.mts',
  'mcp/core/roles.mts',
  'mcp/core/account.mts',
  'main/engine-bin.mts',
  'main/process-alive.mts',
  'main/replace-file.mts',
  'main/store/project.mts',
  'main/store/paths.mts',
  'main/store/home.mts',
  'main/store/migrate.mts',
  'main/store/project-lock.mts',
  'main/store/projects-changed.mts',
  'main/store/chats.mts',
  'shared/contracts.mts',
  'shared/model-roles.mts',
  'shared/product-name.mjs',
];

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  fs.rmSync(SANDBOX_ROLES, { recursive: true, force: true });
  for (const rel of ROLES_FILES) {
    const to = path.join(SANDBOX_ROLES, rel);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(path.join(root, rel), to);
  }
  console.log(`copied ${ROLES_FILES.length} files into ${path.relative(root, SANDBOX_ROLES)}`);
}
