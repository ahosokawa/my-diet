import { missing, type Nutrient, type QuickEstimate } from "@/lib/nutrition/estimate";

export function NutritionLine({ m, approximate = false }: {
  m: Record<Nutrient, number> & { estimate?: QuickEstimate };
  approximate?: boolean;
}) {
  const e = m.estimate;
  function amount(key: Nutrient) {
    const n = Math.round(m[key]);
    return missing(e, key) ? (n ? n + "+" : "—") : n;
  }
  return (
    <div className="mt-2 text-xs text-fg-2">
      {e && <p className="mb-1 break-words">
        <strong>{e.kcal === undefined ? "Calories pending" : "Estimated"}</strong>
        {e.description && " · " + e.description}
      </p>}
      {approximate && <p className="mb-1">Approximate target</p>}
      <div className="flex flex-wrap gap-x-3 tabular-nums">
        <span className="font-medium text-fg-1">{amount("kcal")} kcal</span>
        <span>{amount("proteinG")}P</span>
        <span>{amount("fatG")}F</span>
        <span>{amount("carbG")}C</span>
      </div>
    </div>
  );
}
