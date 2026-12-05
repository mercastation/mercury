import { useState } from 'react';
import {
  ROLE_ENGINES,
  ROLE_IDS,
  ROLE_SPECS,
  defaultModelRoles,
  normalizeModelRoles,
  roleEngineLabel,
  type ModelRolesConfig,
  type RoleAssignment,
  type RoleEngine,
  type RoleId,
} from '../../../shared/model-roles.mts';

const ENGINE_MODEL_HINTS: Readonly<Record<RoleEngine, readonly string[]>> = Object.freeze({
  claude: ['fable', 'opus', 'sonnet', 'haiku'],
  antigravity: ['gemini-4-neon', 'gemini-4-carbon', 'gemini-4-hydrogen', 'claude-opus-5-5'],
  devin: ['swe-2-1', 'swe-2-flash', 'swe-2'],
  codex: ['gpt-6-luna', 'gpt-5.6-luna', 'gpt-5.6-terra'],
});

const EFFORT_CHOICES = ['', 'low', 'medium', 'high', 'xhigh', 'max'] as const;

export function ModelRolesRows({
  value,
  available,
  onSave,
}: {
  value?: ModelRolesConfig;
  available?: Partial<Record<RoleEngine, boolean>>;
  onSave: (next: ModelRolesConfig) => void | Promise<unknown>;
}) {
  const current = normalizeModelRoles(value);
  const [draftModels, setDraftModels] = useState<Partial<Record<RoleId, string>>>({});

  const update = (next: ModelRolesConfig) => onSave(normalizeModelRoles(next));

  const patchRole = (id: RoleId, patch: Partial<RoleAssignment>) => {
    const prev = current.roles[id];
    const nextEngine = patch.engine ?? prev.engine;
    const nextModel = patch.model !== undefined
      ? patch.model
      : (patch.engine && patch.engine !== prev.engine ? ENGINE_MODEL_HINTS[nextEngine][0] : prev.model);
    if (patch.engine && patch.engine !== prev.engine) {
      setDraftModels((d) => ({ ...d, [id]: nextModel }));
    }
    update({
      ...current,
      roles: {
        ...current.roles,
        [id]: { ...prev, ...patch, engine: nextEngine, model: nextModel },
      },
    });
  };

  return (
    <>
      <div className="set-row">
        <div className="set-row-copy">
          <div className="set-row-label">Fusion mode (default for new threads)</div>
          <div className="set-row-desc">
            You can toggle Fusion directly in any thread's chat options. Turn this on only if you want new threads to start in Fusion mode by default across all projects.
          </div>
        </div>
        <div className="set-row-ctl">
          <button
            type="button"
            role="switch"
            aria-checked={current.enabled}
            aria-label="Specialist roles on the same thread"
            className={`set-sw ${current.enabled ? 'on' : ''}`}
            onClick={() => update({ ...current, enabled: !current.enabled })}
          />
        </div>
      </div>

      {current.enabled && ROLE_IDS.map((id) => {
        const spec = ROLE_SPECS[id];
        const role = current.roles[id];
        const isInstalled = available ? available[role.engine] !== false : true;
        const modelText = draftModels[id] ?? role.model;
        const listId = `role-models-${id}`;
        return (
          <div key={id} className="set-row set-role-row">
            <div className="set-row-copy">
              <div className="set-row-label">
                {spec.label}
                {!isInstalled && <span className="set-role-missing">CLI not found</span>}
              </div>
              <div className="set-row-desc">{spec.summary}</div>
            </div>
            <div className="set-row-ctl set-role-controls">
              <select
                aria-label={`${spec.label} engine`}
                className="set-role-select"
                value={role.engine}
                onChange={(e) => patchRole(id, { engine: e.target.value as RoleEngine })}
              >
                {ROLE_ENGINES.map((eng) => (
                  <option key={eng} value={eng}>{roleEngineLabel(eng)}</option>
                ))}
              </select>
              <input
                type="text"
                list={listId}
                aria-label={`${spec.label} model`}
                className="set-role-input"
                value={modelText}
                onChange={(e) => setDraftModels((d) => ({ ...d, [id]: e.target.value }))}
                onBlur={() => {
                  const trimmed = (draftModels[id] ?? role.model).trim();
                  if (trimmed && trimmed !== role.model) patchRole(id, { model: trimmed });
                  else setDraftModels((d) => { const copy = { ...d }; delete copy[id]; return copy; });
                }}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') (e.currentTarget as HTMLInputElement).blur();
                }}
              />
              <datalist id={listId}>
                {ENGINE_MODEL_HINTS[role.engine].map((hint) => (
                  <option key={hint} value={hint} />
                ))}
              </datalist>
              <select
                aria-label={`${spec.label} effort`}
                className="set-role-select set-role-effort"
                value={role.effort ?? ''}
                onChange={(e) => patchRole(id, { effort: e.target.value || null })}
              >
                {EFFORT_CHOICES.map((lvl) => (
                  <option key={lvl || 'default'} value={lvl}>{lvl ? lvl[0].toUpperCase() + lvl.slice(1) : 'Auto'}</option>
                ))}
              </select>
            </div>
          </div>
        );
      })}

      {current.enabled && (
        <div className="set-row">
          <div className="set-row-copy">
            <div className="set-row-label">Recommended combination</div>
            <div className="set-row-desc">Fable 5.2 (Architect), Opus 5.5 (Orchestrator), Gemini 4 Neon (Implementer), SWE-2.1 (Explorer).</div>
          </div>
          <div className="set-row-ctl">
            <button
              type="button"
              className="set-ghost"
              onClick={() => {
                setDraftModels({});
                update({ ...defaultModelRoles(), enabled: true });
              }}
            >
              Reset defaults
            </button>
          </div>
        </div>
      )}
    </>
  );
}
