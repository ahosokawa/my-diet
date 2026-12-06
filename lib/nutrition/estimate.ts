// Missing values are unknown. The parent log totals include only known values.
export type QuickEstimate = {
  description?: string;
  kcal?: number;
  proteinG?: number;
  fatG?: number;
  carbG?: number;
};

export const macroKeys = ["proteinG", "fatG", "carbG"] as const;
export const nutritionKeys = ["kcal", ...macroKeys] as const;
export type Nutrient = (typeof nutritionKeys)[number];
export const descriptionLimit = 500;
export const calorieLimit = 20000;
export const gramLimit = 2000;

export function validEstimate(value: unknown): value is QuickEstimate {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const e = value as QuickEstimate;
  if (e.description !== undefined && (typeof e.description !== "string" ||
      e.description.length > descriptionLimit)) return false;
  if (e.kcal === undefined && !e.description?.trim()) return false;
  return nutritionKeys.every(key => {
    const n = e[key];
    if (n === undefined) return true;
    return Number.isFinite(n) && (key === "kcal"
      ? Number.isInteger(n) && n > 0 && n <= calorieLimit
      : n >= 0 && n <= gramLimit);
  });
}

export function hasEntry(log: { items: unknown[]; estimate?: QuickEstimate }) {
  return log.items.length > 0 || !!log.estimate;
}

export function pending(log: { estimate?: QuickEstimate }) {
  return !!log.estimate && log.estimate.kcal === undefined;
}

export function missing(e: QuickEstimate | undefined, key: Nutrient) {
  return !!e && e[key] === undefined;
}

export function addEstimate(food: Record<Nutrient, number> & { fiberG: number }, e?: QuickEstimate) {
  const total = { ...food };
  for (const key of nutritionKeys) total[key] += e?.[key] ?? 0;
  return total;
}

export function estimatePrompt(description: string) {
  return "Estimate the food and drinks I consumed. Give one rounded total for calories (kcal), " +
    "protein, fat and carbs (grams), a plausible calorie range, and the portion assumption " +
    "that matters most. Include alcohol in total calories without counting it as carbs. " +
    "List items separately so I can adjust portions.\n\n" +
    (description.trim() || "[Describe what you ate and how much here]");
}
