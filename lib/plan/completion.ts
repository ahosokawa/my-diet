import { hasEntry, pending } from "@/lib/nutrition/estimate";
import type { MealLog, Profile, ScheduleDay, Snack } from "@/lib/db/schema";

export function dayCompletion(
  date: string, day: ScheduleDay, logs: MealLog[], profile?: Profile, snacks: Snack[] = []
) {
  if (logs.some(pending) || snacks.some(pending)) return { automatic: false, complete: false };
  const logged = new Set(logs.filter(hasEntry).map(l => l.index));
  const automatic = day.mealTimes.length > 0 && day.mealTimes.every((_, i) => logged.has(i));
  const complete = !profile?.incompleteDates?.includes(date) &&
    (automatic || !!profile?.completeDates?.includes(date));
  return { automatic, complete };
}
