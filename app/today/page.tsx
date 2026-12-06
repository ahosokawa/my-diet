"use client";

import { NutritionLine } from "@/components/NutritionLine";
import { hasEntry, pending } from "@/lib/nutrition/estimate";
import { dayCompletion } from "@/lib/plan/completion";
import { setDayComplete } from "@/lib/db/repos";

import { Suspense, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { motion, type PanInfo } from "framer-motion";
import { Header } from "@/components/Header";
import { MacroRow } from "@/components/MacroBar";
import { TabBar } from "@/components/TabBar";
import { IconButton } from "@/components/ui/IconButton";
import { Skeleton } from "@/components/ui/Skeleton";
import { ChevronLeft, ChevronRight, Check, Dumbbell, Plus } from "@/components/ui/Icon";
import {
  getReviewState,
  syncBuiltinFoods,
  syncTargetsToWeight,
} from "@/lib/db/repos";
import type { Targets, MealLog, Snack } from "@/lib/db/schema";
import type { MacroOverage } from "@/lib/plan/remaining";
import { getDayPlan } from "@/lib/plan/day-plan";
import { parseYmd, shiftDate, todayStr } from "@/lib/date";

type Macros = { kcal: number; proteinG: number; fatG: number; carbG: number };

type MealCard = {
  index: number;
  time: string;
  postWorkout: boolean;
  // Live remaining share for empty meals; null once logged.
  target: Macros | null;
  logged?: MealLog;
};

type TimelineEntry =
  | { kind: "meal"; time: string; meal: MealCard }
  | { kind: "snack"; time: string; snack: Snack };

const MACRO_NAMES: Record<keyof MacroOverage, string> = {
  proteinG: "Protein",
  fatG: "Fat",
  carbG: "Carbs",
};

function overageNote(over: MacroOverage, emptyMeals: number): string | null {
  const keys = (Object.keys(MACRO_NAMES) as (keyof MacroOverage)[]).filter(
    (k) => over[k] > 0
  );
  if (keys.length === 0) return null;
  const parts = keys.map((k) => `${MACRO_NAMES[k]} over by ${over[k]}g`);
  const head = parts.join(", ");
  if (emptyMeals === 0) return head;
  const zeros = keys.map((k) => `0g ${MACRO_NAMES[k].toLowerCase()}`).join(", ");
  return `${head} — remaining meals get ${zeros}`;
}

function formatDate(s: string): string {
  const today = todayStr();
  if (s === today) return "Today";
  if (s === shiftDate(today, -1)) return "Yesterday";
  if (s === shiftDate(today, 1)) return "Tomorrow";
  return parseYmd(s).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

function TodayView() {
  const router = useRouter();
  const search = useSearchParams();
  const dateParam = search.get("d");
  const date = useMemo(() => dateParam ?? todayStr(), [dateParam]);
  const [automatic, setAutomatic] = useState(false);
  const [complete, setComplete] = useState<string | null>(null);
  const isToday = date === todayStr();

  const scrollRef = useRef<HTMLElement>(null);
  const [targets, setTargets] = useState<Targets | null>(null);
  const [meals, setMeals] = useState<MealCard[]>([]);
  const [snacks, setSnacks] = useState<Snack[]>([]);
  const [over, setOver] = useState<MacroOverage>({ proteinG: 0, fatG: 0, carbG: 0 });
  const [reviewPending, setReviewPending] = useState(false);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    (async () => {
      // Targets are anchored to a weekly rate, so bring today's row in line
      // with the latest weigh-ins before reading the day's plan off it.
      await syncTargetsToWeight().catch(() => false);
      if (cancelled) return;
      const plan = await getDayPlan(date);
      if (cancelled) return;
      if (!plan) {
        setLoading(false);
        return;
      }
      setTargets(plan.targets);

      const cards: MealCard[] = plan.slots.map((s, i) => ({
        index: s.index,
        time: s.time,
        postWorkout: s.postWorkout,
        target: plan.mealTargets[i],
        logged: plan.logs.find((l) => l.index === s.index && hasEntry(l)),
      }));
      const status = dayCompletion(date, plan.day, plan.logs, plan.profile, plan.snacks);
      setAutomatic(status.automatic);
      setComplete(status.complete ? date : null);
      setMeals(cards);
      setSnacks(plan.snacks);
      setOver(plan.over);
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [date]);

  useEffect(() => {
    (async () => {
      const state = await getReviewState(todayStr());
      setReviewPending(
        state.eligible &&
          state.windowOpen &&
          state.hasWeightData &&
          !state.doneThisWeek
      );
    })();
  }, [date]);

  // Deliver builtin foods added in newer releases to existing installs.
  useEffect(() => {
    syncBuiltinFoods().catch(() => {});
  }, []);

  const totalTarget = targets
    ? { kcal: targets.kcal, proteinG: targets.proteinG, fatG: targets.fatG, carbG: targets.carbG }
    : { kcal: 0, proteinG: 0, fatG: 0, carbG: 0 };

  const eaten = [
    ...meals.flatMap((m) => (m.logged ? [m.logged] : [])),
    ...snacks,
  ];
  const totalActual = eaten.reduce<Macros & { fiberG: number }>(
    (acc, e) => ({
      kcal: acc.kcal + e.kcal,
      proteinG: acc.proteinG + e.proteinG,
      fatG: acc.fatG + e.fatG,
      carbG: acc.carbG + e.carbG,
      fiberG: acc.fiberG + (e.fiberG ?? 0),
    }),
    { kcal: 0, proteinG: 0, fatG: 0, carbG: 0, fiberG: 0 }
  );
  const estimates = eaten.flatMap(e => e.estimate ? [e.estimate] : []);
  const caloriesPending = eaten.some(pending);
  const loggedCount = meals.filter((m) => m.logged).length;
  const overNote = overageNote(over, meals.length - loggedCount);

  // Meals and snacks in time order; a snack at a meal's exact time sorts after it.
  const timeline: TimelineEntry[] = [
    ...meals.map((m): TimelineEntry => ({ kind: "meal", time: m.time, meal: m })),
    ...snacks.map((s): TimelineEntry => ({ kind: "snack", time: s.time, snack: s })),
  ].sort(
    (a, b) =>
      a.time.localeCompare(b.time) ||
      (a.kind === b.kind ? 0 : a.kind === "meal" ? -1 : 1)
  );

  function go(d: string) {
    if (d === todayStr()) router.replace("/today/");
    else router.replace(`/today/?d=${d}`);
  }

  function onSwipeEnd(_: unknown, info: PanInfo) {
    const threshold = 60;
    if (info.offset.x < -threshold || info.velocity.x < -400) go(shiftDate(date, 1));
    else if (info.offset.x > threshold || info.velocity.x > 400) go(shiftDate(date, -1));
  }

  return (
    <>
      <main ref={scrollRef} className="relative flex-1 overflow-y-auto overflow-x-hidden">
        <Header title={formatDate(date)} scrollRef={scrollRef} />

        <div className="px-4 pb-28 pt-2">
          <div className="mb-3 flex items-center justify-between">
            <IconButton
              label="Previous day"
              variant="tinted"
              onClick={() => go(shiftDate(date, -1))}
            >
              <ChevronLeft className="h-5 w-5" strokeWidth={2.4} />
            </IconButton>
            {!isToday ? (
              <button
                className="rounded-full bg-brand-500 px-4 py-2 text-sm font-semibold text-white transition-transform active:scale-95 active:bg-brand-600"
                onClick={() => go(todayStr())}
              >
                Jump to today
              </button>
            ) : (
              <span className="text-sm text-fg-3 tabular-nums">{date}</span>
            )}
            <IconButton
              label="Next day"
              variant="tinted"
              onClick={() => go(shiftDate(date, 1))}
            >
              <ChevronRight className="h-5 w-5" strokeWidth={2.4} />
            </IconButton>
          </div>

          {isToday && reviewPending && (
            <Link
              href="/review"
              className="card mb-4 flex items-center justify-between bg-brand-50 active:bg-brand-100 dark:bg-brand-900/30 dark:active:bg-brand-900/50"
            >
              <div>
                <div className="text-xs font-semibold uppercase tracking-wide text-brand-700 dark:text-brand-300">
                  Weekly check-in
                </div>
                <div className="text-sm text-fg-1">Review this week's trend</div>
              </div>
              <ChevronRight className="h-5 w-5 text-brand-600 dark:text-brand-300" />
            </Link>
          )}

          <motion.div
            drag="x"
            dragConstraints={{ left: 0, right: 0 }}
            dragElastic={0.2}
            onDragEnd={onSwipeEnd}
          >
            {loading || !targets ? (
              <>
                <Skeleton className="mb-4 h-32" />
                <div className="space-y-3">
                  <Skeleton className="h-20" />
                  <Skeleton className="h-20" />
                  <Skeleton className="h-20" />
                </div>
              </>
            ) : (
              <>
                <div className="card mb-4">
                  <div className="mb-3 flex items-baseline justify-between">
                    <h2 className="font-semibold">Daily totals</h2>
                    <span className="text-xs font-medium text-fg-3 tabular-nums">
                      {loggedCount} / {meals.length} logged
                    </span>
                  </div>
                  {!caloriesPending && date <= todayStr() && (eaten.length > 0 || complete === date) && (
                    <label className="mb-3 flex items-center gap-2 text-sm">
                      <input type="checkbox" checked={complete === date} onChange={async e => {
                        const checked = e.target.checked;
                        try {
                          await setDayComplete(date, checked, automatic);
                          setComplete(checked ? date : null);
                        } catch {
                          alert("Couldn’t update this day. Try again.");
                        }
                      }} />
                      Day complete · {automatic && complete === date ? "all meals logged" : "include in weekly average"}
                    </label>
                  )}
                  {estimates.length > 0 && (
                    <p className="mb-3 text-xs text-fg-2">
                      {caloriesPending ? "Calories pending · excluded from weekly average." : "Includes estimated calories."}
                      {" "}Partial totals show only known amounts.
                      {loggedCount < meals.length && " Remaining targets are approximate. Missing meal macros keep their usual share. Only known snack amounts are deducted."}
                    </p>
                  )}
                  <MacroRow estimates={estimates} target={totalTarget} current={totalActual} fiberG={totalActual.fiberG} />
                  {overNote && (
                    <p
                      data-overage
                      className="mt-3 rounded-lg bg-amber-50 px-3 py-2 text-xs font-medium text-amber-800 dark:bg-amber-900/30 dark:text-amber-200"
                    >
                      {overNote}
                    </p>
                  )}
                </div>

                <div className="space-y-3">
                  {timeline.map((e) => {
                    if (e.kind === "snack") {
                      const sn = e.snack;
                      return (
                        <Link
                          key={`s${sn.id}`}
                          href={`/meals/?d=${date}&snack=${sn.id}`}
                          data-snack-card
                          className="card block transition-transform active:scale-[0.99]"
                        >
                          <div className="flex items-center justify-between gap-2">
                            <span className="font-semibold">Snack</span>
                            <span className="text-sm text-fg-3 tabular-nums">{sn.time}</span>
                          </div>
                          <NutritionLine m={sn} />
                        </Link>
                      );
                    }
                    const m = e.meal;
                    return (
                      <Link
                        key={`m${m.index}`}
                        href={`/meals/?d=${date}&i=${m.index}`}
                        data-meal-card={m.index}
                        className="card block transition-transform active:scale-[0.99]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold">Meal {m.index + 1}</span>
                            {m.postWorkout && (
                              <span className="inline-flex items-center gap-1 rounded-full bg-brand-50 px-2 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-brand-700 dark:bg-brand-900/40 dark:text-brand-300">
                                <Dumbbell className="h-3 w-3" /> Post-workout
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-2">
                            <span className="text-sm text-fg-3 tabular-nums">{m.time || "Time unknown"}</span>
                            {!!m.logged && (
                              <span className="inline-flex h-6 w-6 items-center justify-center rounded-full bg-brand-500 text-white">
                                <Check className="h-4 w-4" strokeWidth={3} />
                              </span>
                            )}
                          </div>
                        </div>
                        {m.logged ? (
                          <NutritionLine m={m.logged} />
                        ) : (
                          m.target && <NutritionLine m={m.target} approximate={estimates.length > 0} />
                        )}
                      </Link>
                    );
                  })}
                </div>

                <Link
                  href={`/meals/?d=${date}&snack=new`}
                  className="mt-3 flex w-full items-center justify-center gap-1 rounded-xl bg-brand-50 py-3 text-sm font-semibold text-brand-700 transition-transform active:scale-[0.99] active:bg-brand-100 dark:bg-brand-900/30 dark:text-brand-300 dark:active:bg-brand-900/50"
                >
                  <Plus className="h-4 w-4" strokeWidth={2.4} /> Snack
                </Link>
              </>
            )}
          </motion.div>
        </div>
      </main>
      <TabBar />
    </>
  );
}

export default function TodayPage() {
  return (
    <Suspense
      fallback={
        <>
          <main className="flex-1 overflow-y-auto p-4">
            <Header title="Today" />
          </main>
          <TabBar />
        </>
      }
    >
      <TodayView />
    </Suspense>
  );
}
