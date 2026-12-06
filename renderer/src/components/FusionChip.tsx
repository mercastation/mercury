export function FusionGlyph() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <circle cx="4" cy="4.5" r="1.8" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="4" cy="11.5" r="1.8" stroke="currentColor" strokeWidth="1.4" />
      <circle cx="12" cy="8" r="1.8" stroke="currentColor" strokeWidth="1.4" />
      <path d="M5.7 5.2 10.3 7.3M5.7 10.8 10.3 8.7" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" />
    </svg>
  );
}

export function FusionChip({
  active,
  onToggle,
  title,
  labelClassName = 'tc-chip-label',
  drop,
}: {
  active: boolean;
  onToggle: () => void;
  title?: string;
  labelClassName?: string;
  /** Its rank in a row that folds to fit (threads/fit-row.ts). */
  drop?: number;
}) {
  const resolvedTitle = title ?? (active
    ? 'Modo Fusion ativo nesta thread (clique para desativar)'
    : 'Ativar modo Fusion nesta thread');
  return (
    <button
      type="button"
      className={`tc-chip tc-fusion${active ? ' is-on' : ''}`}
      aria-pressed={active}
      title={resolvedTitle}
      data-drop={drop}
      onClick={onToggle}
    >
      <FusionGlyph />
      <span className={labelClassName}>Fusion</span>
    </button>
  );
}
