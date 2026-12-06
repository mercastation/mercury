// A CLOUD RUN IN FUSION MODE CARRIES ITS HELPERS (mcp/roles-cloud-host.mts).
//
// The store answers a cloud run from the Mac, so its role tools would start
// a helper in the Mac's copy of the folder, and it leaves them out. When the
// thread is in Fusion mode and the image can run the helpers itself (its caps
// say `roles`), the run gets a roles server of its own in the sandbox, allowed
// as the store is, with the role settings this Mac has.
import { nameSlug } from '../../shared/product-name.mjs';
import { normalizeModelRoles, roleEnginesInUse, type RoleEngine } from '../../shared/model-roles.mts';

export const CLOUD_ROLES_HOST = '/opt/agentbox/roles/mcp/roles-cloud-host.mts';
export const ROLES_SERVER = `${nameSlug}-roles`;

/** What the supervisor hands a Fusion run for the cloud (ZERO_ROLES). */
export interface CloudRoles {
  modelRoles: unknown;
  antigravityMode: string | null;
  account: string | null;
  item?: string | null;
  product?: string | null;
}

/** The run's role settings, or null when the thread is not in Fusion mode. */
export function cloudRolesFrom(env: NodeJS.ProcessEnv): CloudRoles | null {
  try {
    const v: unknown = JSON.parse(String(env.ZERO_ROLES ?? ''));
    return v && typeof v === 'object' ? v as CloudRoles : null;
  } catch { return null; }
}

/** Devin and Antigravity sign-ins the helpers will want, beside the Codex one a Claude run always carries. */
export function helperLoginsWanted(env: NodeJS.ProcessEnv): RoleEngine[] {
  const roles = cloudRolesFrom(env);
  if (!roles) return [];
  const used = roleEnginesInUse({ ...normalizeModelRoles(roles.modelRoles), enabled: true });
  return (['devin', 'antigravity'] as const).filter((e) => used.has(e));
}

/** Where a run with no tool config of its own gets one holding only the helpers, in the sandbox's /tmp. */
export const rolesOnlyConfigPath = (runId: string) => `/tmp/${ROLES_SERVER}-${runId.replace(/[^A-Za-z0-9_.-]/g, '_')}.json`;

/** The helpers ask nothing when the run itself asks nothing. */
function sessionArgs(argv: readonly string[]): string[] | null {
  const i = argv.indexOf('--permission-mode');
  const mode = i >= 0 ? argv[i + 1] : null;
  return mode === 'bypassPermissions' || argv.includes('--dangerously-skip-permissions') ? ['bypassPermissions'] : null;
}

/** The roles server a cloud run starts in its sandbox, and its line on the command, or null to leave the run without. */
export function rolesForTheCloud({ env, caps, engine, argv, cwd }: { env: NodeJS.ProcessEnv; caps: readonly string[]; engine: string; argv: readonly string[]; cwd: string }) {
  const roles = cloudRolesFrom(env);
  if (!roles || engine !== 'claude' || !caps.includes('roles')) return null;
  return {
    name: ROLES_SERVER,
    server: {
      command: 'node', args: [CLOUD_ROLES_HOST],
      env: { ZERO_ROLES: JSON.stringify({ item: env.ZERO_ITEM ?? null, product: env.ZERO_PRODUCT ?? null, ...roles, sessionArgs: sessionArgs(argv) }), ZERO_CWD: cwd },
    },
    allow: ['--allowedTools', `mcp__${ROLES_SERVER}`],
  };
}
