import { missing, type QuickEstimate, type Nutrient } from "@/lib/nutrition/estimate";

export function MacroBar({
  label,
  current,
  target,
  color,
  partial,
}: {
  label: string;
  current: number;
  target: number;
  color: string;
  partial?: boolean;
}) {
  const pct = target > 0 ? Math.min(100, (current / target) * 100) : 0;
  return (
    <div
      data-macro={label.toLowerCase()}
      data-current={Math.round(current)}
      data-target={Math.round(target)}
    >
      <div className="mb-1 flex justify-between text-xs font-medium text-fg-2">
        <span>{label}{partial && " · partial"}</span>
        <span>
          {Math.round(current)} <span className="text-fg-3">/ {Math.round(target)}</span>
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={partial ? label + " · partial" : label}
        aria-valuenow={Math.round(current)}
        aria-valuemin={0}
        aria-valuemax={Math.round(target)}
        className="h-2 overflow-hidden rounded-full bg-surface-3"
      >
        <div
          className="h-full rounded-full transition-all"
          style={{ width: `${pct}%`, background: color }}
        />
      </div>
    </div>
  );
}

export function MacroRow({
  target,
  current,
  fiberG,
  estimates = [],
}: {
  target: { proteinG: number; fatG: number; carbG: number; kcal: number };
  current: { proteinG: number; fatG: number; carbG: number; kcal: number };
  // Fiber has no target, so it's a plain total rather than a bar. Omit to hide.
  fiberG?: number;
  estimates?: QuickEstimate[];
}) {
  const partial = (key: Nutrient) => estimates.some(e => missing(e, key));
  return (
    <div
      className="space-y-2.5"
      data-macro-row
      data-kcal-current={Math.round(current.kcal)}
      data-kcal-target={target.kcal}
    >
      <div className="flex items-baseline justify-between">
        <span className="text-sm font-medium text-fg-2">kcal{partial("kcal") && " · partial"}</span>
        <span className="text-lg font-semibold tabular-nums">
          {Math.round(current.kcal)}{" "}
          <span className="text-sm font-normal text-fg-3">/ {target.kcal}</span>
        </span>
      </div>
      <MacroBar label="Protein" partial={partial("proteinG")} current={current.proteinG} target={target.proteinG} color="#26a55e" />
      <MacroBar label="Fat" partial={partial("fatG")} current={current.fatG} target={target.fatG} color="#f59e0b" />
      <MacroBar label="Carbs" partial={partial("carbG")} current={current.carbG} target={target.carbG} color="#3b82f6" />
      {fiberG !== undefined && (
        <div
          className="flex justify-between text-xs font-medium text-fg-2"
          data-macro="fiber"
          data-current={Math.round(fiberG)}
        >
          <span>Fiber{estimates.length > 0 && " · partial"}</span>
          <span className="tabular-nums">{Math.round(fiberG)} g</span>
        </div>
      )}
    </div>
  );
}
