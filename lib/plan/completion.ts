import type { MealLog, Profile, ScheduleDay } from "@/lib/db/schema";

export function dayCompletion(
  date: string, day: ScheduleDay, logs: MealLog[], profile?: Profile
) {
  const logged = new Set(logs.filter(l => l.items.length > 0).map(l => l.index));
  const automatic = day.mealTimes.length > 0 && day.mealTimes.every((_, i) => logged.has(i));
  const complete = !profile?.incompleteDates?.includes(date) &&
    (automatic || !!profile?.completeDates?.includes(date));
  return { automatic, complete };
}
