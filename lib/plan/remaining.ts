import { missing, nutritionKeys, type QuickEstimate } from "@/lib/nutrition/estimate";
import { distributeMeals, type MealSlot } from "@/lib/nutrition/distribute";
import { kcalFromMacros as energy, type MacroTarget } from "@/lib/nutrition/macros";

export type Eaten = { estimate?: QuickEstimate; kcal?: number; proteinG: number; fatG: number; carbG: number };

export type MacroOverage = { proteinG: number; fatG: number; carbG: number };

export type RemainingPlan = {
  // Per slot: the live target for empty (or `openIndex`) meals; null for
  // meals that are already logged.
  mealTargets: (MacroTarget | null)[];
  // Grams eaten past the daily target, per macro (0 when under).
  over: MacroOverage;
};

/**
 * Live per-meal targets: the daily target minus everything already eaten
 * (logged meals + snacks), clamped at 0 per macro, re-split across the meals
 * still empty with the normal distribution (post-workout carb bias intact).
 *
 * `openIndex` treats that meal as empty even if it's logged — the meal being
 * edited solves toward the share it would get without its own foods, so its
 * target doesn't jump when the first food goes in.
 */
export function planRemaining(params: {
  daily: MacroTarget;
  slots: MealSlot[];
  loggedMeals: { index: number; macros: Eaten }[];
  snacks: Eaten[];
  postWorkoutCarbBias: number;
  openIndex?: number;
}): RemainingPlan {
  const { daily, slots, loggedMeals, snacks, postWorkoutCarbBias, openIndex } = params;
  const loggedByIndex = new Map(loggedMeals.map((m) => [m.index, m.macros]));
  const isOpen = (i: number) => i === openIndex || !loggedByIndex.has(i);

  const eaten: Eaten = { proteinG: 0, fatG: 0, carbG: 0 };
  const add = (m: Eaten) => {
    eaten.proteinG += m.proteinG;
    eaten.fatG += m.fatG;
    eaten.carbG += m.carbG;
  };
  // Day plans include logged slots removed from the current schedule.
  for (const s of slots) {
    const m = loggedByIndex.get(s.index);
    if (m && !isOpen(s.index)) add(m);
  }
  snacks.forEach(add);

  // Logged grams carry a decimal; distribution works in whole grams.
  const left = (target: number, used: number) => Math.round(target - used);
  const rem = {
    proteinG: left(daily.proteinG, eaten.proteinG),
    fatG: left(daily.fatG, eaten.fatG),
    carbG: left(daily.carbG, eaten.carbG),
  };
  const over: MacroOverage = {
    proteinG: Math.max(0, -rem.proteinG),
    fatG: Math.max(0, -rem.fatG),
    carbG: Math.max(0, -rem.carbG),
  };

  const openSlots = slots.filter((s) => isOpen(s.index));
  const split = distributeMeals(
    {
      // distributeMeals derives per-meal kcal from grams; this is unused.
      kcal: 0,
      proteinG: Math.max(0, rem.proteinG),
      fatG: Math.max(0, rem.fatG),
      carbG: Math.max(0, rem.carbG),
    },
    openSlots,
    { postWorkoutCarbBias }
  );
  // An unknown nutrient keeps its live share of the plan, never becoming
  // invented intake. Snacks have no scheduled share, so deduct known amounts.
  const closed = slots.filter(s => !isOpen(s.index));
  const entries = [...closed.map(s => loggedByIndex.get(s.index)!), ...snacks];
  if (openSlots.length && entries.some(e => e.estimate)) {
    for (const key of nutritionKeys) {
      const unknown = new Set(closed.filter(s => missing(loggedByIndex.get(s.index)?.estimate, key))
        .map(s => s.index));
      if (!unknown.size && key !== "kcal") continue;
      const amount = (m: Eaten) => m[key] ?? energy(m);
      for (;;) {
        const included = slots.filter(s => isOpen(s.index) || unknown.has(s.index));
        const deducted = [...snacks, ...closed.filter(s => !unknown.has(s.index))
          .map(s => loggedByIndex.get(s.index)!)];
        const available = { ...daily };
        for (const k of nutritionKeys) {
          const spent = deducted.reduce((sum, m) => sum + (m[k] ?? energy(m)), 0);
          available[k] = Math.max(0, left(daily[k], spent));
        }
        const shares = distributeMeals(available, included, { postWorkoutCarbBias });
        // Calories can include alcohol. Split their independent budget in
        // proportion to the usual meal sizes, preserving the rounded total.
        if (key === "kcal") {
          const total = shares.reduce((sum, m) => sum + m.kcal, 0);
          let cumulative = 0;
          let assigned = 0;
          for (const m of shares) {
            cumulative += total ? m.kcal / total : 1 / shares.length;
            m.kcal = Math.round(available.kcal * cumulative) - assigned;
            assigned += m.kcal;
          }
        }
        // Mixed meals may already exceed their share in known foods alone.
        // Deduct those and re-split. Each retry removes at least one slot.
        const excess = included.filter((s, i) => unknown.has(s.index) &&
          amount(loggedByIndex.get(s.index)!) > shares[i][key]);
        if (excess.length) {
          excess.forEach(s => unknown.delete(s.index));
          continue;
        }
        let next = 0;
        included.forEach((s, i) => {
          if (isOpen(s.index)) split[next++][key] = shares[i][key];
        });
        break;
      }
    }
  }
  const byIndex = new Map(openSlots.map((s, k) => [s.index, split[k]]));

  return {
    mealTargets: slots.map((s) => byIndex.get(s.index) ?? null),
    over,
  };
}
