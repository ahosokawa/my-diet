"use client";

import { Suspense, useEffect, useState, useMemo, useCallback, useRef } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { Header } from "@/components/Header";
import { QuickEstimateSheet } from "@/components/QuickEstimateSheet";
import { NutritionLine } from "@/components/NutritionLine";
import { addEstimate, macroKeys, missing, type QuickEstimate } from "@/lib/nutrition/estimate";
import { MacroRow } from "@/components/MacroBar";
import { GramsStepper } from "@/components/GramsStepper";
import { Sheet } from "@/components/ui/Sheet";
import { IconButton } from "@/components/ui/IconButton";
import { FoodEditorSheet } from "@/components/FoodEditorSheet";
import { Lock, LockOpen, X, Plus, Sparkles, Star, Search, Trash2, Copy, Check, Pencil } from "@/components/ui/Icon";
import { haptic } from "@/lib/ui/haptics";
import { createSaveQueue, type SaveQueue, type SyncState } from "@/lib/ui/save-queue";
import {
  previousMeal,
  deleteMealLog,
  deleteSnack,
  getSnack,
  listFoods,
  logMeal,
  listCombos,
  saveCombo,
  deleteCombo,
  toggleFavoriteFood,
  getFoodsByIds,
  saveSnack,
} from "@/lib/db/repos";
import type { Combo, Food, MealLogItem } from "@/lib/db/schema";
import { getDayPlan } from "@/lib/plan/day-plan";
import { solvePortions, macrosFor, type FoodMacros } from "@/lib/nutrition/solver";
import { minutesToHhmm, todayStr } from "@/lib/date";
import { rankFoods } from "@/lib/ui/food-search";

type Selection = { food: Food; grams: number; locked: boolean };

// Autosave snapshots carry their own date/index: navigating between meals
// re-uses the same component instance, so a pending write must target the
// meal it was made on, not whichever meal is current when it lands.
type Totals = { estimate?: QuickEstimate; kcal: number; proteinG: number; fatG: number; carbG: number; fiberG: number };

// Snack snapshots carry `draft` instead of an id until the first save creates
// the row; later snapshots for the same draft resolve to that id.
type MealSnapshot =
  | { kind: "put"; time?: string; date: string; index: number; items: MealLogItem[]; totals: Totals }
  | { kind: "delete"; date: string; index: number }
  | {
      kind: "snackPut";
      id: number | null;
      draft: string;
      date: string;
      time: string;
      items: MealLogItem[];
      totals: Totals;
    }
  | { kind: "snackDelete"; id: number | null; draft: string };

function MealDetail() {
  const router = useRouter();
  const params = useSearchParams();
  const date = params.get("d") ?? todayStr();
  const mealIndex = Number(params.get("i") ?? "0");
  // `?snack=<id>` edits a snack; `?snack=new` starts one. Snack mode is the
  // same picker with no target, no solver, and no locks.
  const snackParam = params.get("snack");
  const isSnack = snackParam !== null;
  const snackId = isSnack && snackParam !== "new" ? Number(snackParam) : null;
  const pageKey = isSnack ? `${date}:snack:${snackParam}` : `${date}:${mealIndex}`;

  const [estimate, setEstimate] = useState<QuickEstimate>();
  const [showEstimate, setShowEstimate] = useState(false);
  const [approximate, setApproximate] = useState(false);
  const returnAfterSave = useRef(false);
  const partialMacros = macroKeys.some(k => missing(estimate, k));
  const [allFoods, setAllFoods] = useState<Food[]>([]);
  const [combos, setCombos] = useState<Combo[]>([]);
  const [target, setTarget] = useState<{ kcal: number; proteinG: number; fatG: number; carbG: number } | null>(null);
  const [selected, setSelected] = useState<Selection[]>([]);
  const [syncState, setSyncState] = useState<SyncState | null>(null);
  const [search, setSearch] = useState("");
  const [showPicker, setShowPicker] = useState(false);
  const [showCombos, setShowCombos] = useState(false);
  const [showSaveCombo, setShowSaveCombo] = useState(false);
  const [comboName, setComboName] = useState("");
  const [showCustomForm, setShowCustomForm] = useState(false);
  const [editingFood, setEditingFood] = useState<Food | null>(null);
  const [loading, setLoading] = useState(true);
  const [snackTime, setSnackTime] = useState("12:00");
  const [snackMissing, setSnackMissing] = useState(false);

  // Draft key → id of the snack row its first save created.
  const createdSnacks = useRef(new Map<string, number>());
  const snackDraft = useRef("");
  const queueRef = useRef<SaveQueue<MealSnapshot> | null>(null);
  if (!queueRef.current) {
    queueRef.current = createSaveQueue<MealSnapshot>(
      async (snap) => {
        if (snap.kind === "delete") await deleteMealLog(snap.date, snap.index);
        else if (snap.kind === "put")
          await logMeal({ date: snap.date, index: snap.index, time: snap.time, items: snap.items, ...snap.totals });
        else {
          const created = createdSnacks.current;
          const id = snap.id ?? created.get(snap.draft) ?? null;
          if (snap.kind === "snackDelete") {
            if (id != null) await deleteSnack(id);
            created.delete(snap.draft);
          } else {
            const saved = await saveSnack({
              ...(id != null ? { id } : {}),
              date: snap.date,
              time: snap.time,
              items: snap.items,
              ...snap.totals,
            });
            if (snap.id == null) created.set(snap.draft, saved);
          }
        }
      },
      { delayMs: 600, onState: setSyncState }
    );
  }
  const queue = queueRef.current;
  // Set to the current `pageKey` on the first autosave-effect run
  // after hydration, so rehydrated state isn't immediately re-written.
  const hydratedFor = useRef<string | null>(null);
  const mealTime = useRef<string | undefined>(undefined);
  const [previous, setPrevious] = useState<Awaited<ReturnType<typeof previousMeal>>>();
  const [undo, setUndo] = useState<{ before: Selection[]; after: Selection[] }>();

  async function reload() {
    const [foods, cs] = await Promise.all([listFoods(), listCombos()]);
    setAllFoods(foods);
    setCombos(cs);
  }

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setShowEstimate(false);
    returnAfterSave.current = false;
    setUndo(undefined);
    setSyncState(null);
    // A pending write may still target the previous meal — land it first.
    void queue.flush();
    (async () => {
      if (isSnack) {
        const [foods, snack] = await Promise.all([
          listFoods(),
          snackId != null ? getSnack(snackId) : Promise.resolve(undefined),
        ]);
        // Logged items may point at archived foods, which listFoods() hides.
        const logged = await getFoodsByIds((snack?.items ?? []).map((it) => it.foodId));
        if (cancelled) return;
        setAllFoods(foods);
        setTarget(null);
        setEstimate(snack?.estimate);
        snackDraft.current = `${pageKey}:${Date.now()}`;
        setSnackMissing(snackId != null && !snack);
        if (snack) {
          setSnackTime(snack.time);
        } else {
          const now = new Date();
          setSnackTime(
            date === todayStr()
              ? minutesToHhmm(now.getHours() * 60 + now.getMinutes())
              : "12:00"
          );
        }
        const byId = new Map(logged.map((f) => [f.id!, f]));
        setSelected(
          (snack?.items ?? [])
            .map((it) => {
              const f = byId.get(it.foodId);
              return f ? { food: f, grams: it.grams, locked: false } : null;
            })
            .filter((s): s is Selection => s !== null)
        );
        setLoading(false);
        return;
      }

      const [plan, foods, cs] = await Promise.all([
        // Plan this meal as if it were empty, so its target is its share of
        // what's left after the rest of the day's food.
        getDayPlan(date, { openIndex: mealIndex }),
        listFoods(),
        listCombos(),
      ]);
      if (cancelled) return;
      setAllFoods(foods);
      setCombos(cs);
      if (!plan) {
        setLoading(false);
        return;
      }
      const last = await previousMeal(date, mealIndex);
      if (cancelled) return;
      setPrevious(last);
      setTarget(plan.mealTargets[plan.slots.findIndex(s => s.index === mealIndex)] ?? null);

      const log = plan.logs.find((l) => l.index === mealIndex);
      setEstimate(log?.estimate);
      setApproximate(plan.logs.some(l => l.index !== mealIndex && l.estimate) ||
        plan.snacks.some(s => s.estimate));
      mealTime.current = log?.time ?? plan.day.mealTimes[mealIndex];
      if (log && log.items.length > 0) {
        const logged = await getFoodsByIds(log.items.map((it) => it.foodId));
        if (cancelled) return;
        const byId = new Map(logged.map((f) => [f.id!, f]));
        const sel: Selection[] = log.items
          .map((it) => {
            const f = byId.get(it.foodId);
            if (!f) return null;
            return { food: f, grams: it.grams, locked: it.locked === 1 };
          })
          .filter((s): s is Selection => s !== null);
        setSelected(sel);
      } else {
        setSelected([]);
      }
      setLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [date, mealIndex, isSnack, snackId, pageKey, queue]);

  // Flush pending writes when the page is hidden or the component unmounts —
  // the PWA can be killed without warning (mirrors lib/backup/scheduler.ts).
  useEffect(() => {
    const flush = () => void queue.flush();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") flush();
    };
    window.addEventListener("pagehide", flush);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("pagehide", flush);
      document.removeEventListener("visibilitychange", onVisibility);
      flush();
    };
  }, [queue]);

  useEffect(() => {
    if (syncState !== "error") return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [syncState]);

  const filteredFoods = useMemo(() => {
    const q = search.trim();
    if (!q) return allFoods.slice(0, 60);
    return rankFoods(allFoods, q);
  }, [allFoods, search]);

  const selectedIds = useMemo(
    () => new Set(selected.map((s) => s.food.id)),
    [selected]
  );

  const balance = useCallback(
    (sel: Selection[]): Selection[] => {
      if (!target || partialMacros || sel.length === 0) return sel;
      const unlocked = sel.filter((s) => !s.locked);
      if (unlocked.length === 0) return sel;
      const foods: FoodMacros[] = sel.map((s) => ({
        proteinPer100: s.food.proteinPer100,
        fatPer100: s.food.fatPer100,
        carbPer100: s.food.carbPer100,
      }));
      const result = solvePortions(
        foods,
        {
          proteinG: Math.max(0, target.proteinG - (estimate?.proteinG ?? 0)),
          fatG: Math.max(0, target.fatG - (estimate?.fatG ?? 0)),
          carbG: Math.max(0, target.carbG - (estimate?.carbG ?? 0)),
        },
        { locked: sel.map((s) => ({ grams: s.grams, locked: s.locked })) }
      );
      return sel.map((s, i) => ({ ...s, grams: result.grams[i] }));
    },
    [target, partialMacros, estimate]
  );

  const togglePickFood = useCallback(
    (food: Food) => {
      setSelected((prev) => {
        const exists = prev.some((s) => s.food.id === food.id);
        if (exists) return prev.filter((s) => s.food.id !== food.id);
        return [...prev, { food, grams: 100, locked: false }];
      });
      haptic("light");
    },
    []
  );

  const removeFood = useCallback(
    (foodId: number) => {
      setSelected((prev) => prev.filter((s) => s.food.id !== foodId));
      haptic("light");
    },
    []
  );

  const setGrams = useCallback(
    (foodId: number, grams: number) => {
      // GramsStepper commits on every blur, even unchanged — don't let a
      // mere focus/blur lock the food or trigger a rebalance.
      const cur = selected.find((s) => s.food.id === foodId);
      if (!cur || cur.grams === grams) return;
      setSelected((prev) =>
        prev.map((s) =>
          s.food.id === foodId ? { ...s, grams, locked: !isSnack } : s
        )
      );
    },
    [selected, isSnack]
  );

  const toggleLock = useCallback((foodId: number) => {
    setSelected((prev) =>
      prev.map((s) => (s.food.id === foodId ? { ...s, locked: !s.locked } : s))
    );
    haptic("light");
  }, []);

  async function toggleFav(foodId: number) {
    await toggleFavoriteFood(foodId);
    await reload();
  }

  function openCustomForm() {
    setEditingFood(null);
    setShowCustomForm(true);
  }

  function openEditFood(food: Food) {
    setEditingFood(food);
    setShowCustomForm(true);
  }

  async function onFoodSaved(food: Food, previousId: number | null) {
    await reload();
    if (!editingFood) {
      setSelected((prev) =>
        prev.some((s) => s.food.id === food.id)
          ? prev
          : [...prev, { food, grams: 100, locked: false }]
      );
      setSearch("");
    } else {
      // Fixing a food mid-meal should fix this meal too; other logged meals
      // keep the version they were logged with.
      const oldId = previousId ?? food.id;
      setSelected((prev) =>
        prev.some((s) => s.food.id === oldId)
          ? prev.map((s) => (s.food.id === oldId ? { ...s, food } : s))
          : prev
      );
    }
    setShowCustomForm(false);
  }

  async function onFoodArchived() {
    await reload();
    setShowCustomForm(false);
  }

  function autoBalance() {
    const after = balance(selected);
    if (after.every((s, i) => s.grams === selected[i].grams)) return;
    setUndo({ before: selected, after });
    setSelected(after);
    haptic("medium");
  }

  async function loadCombo(combo: { items: MealLogItem[] }) {
    const ids = combo.items.map((it) => it.foodId);
    const foods = await getFoodsByIds(ids);
    const sel: Selection[] = combo.items
      .map((it) => {
        const f = foods.find((x) => x.id === it.foodId);
        if (!f) return null;
        return { food: f, grams: it.grams, locked: it.locked === 1 };
      })
      .filter((s): s is Selection => s !== null);
    if (sel.length !== combo.items.length) {
      alert("A saved food is missing. Your meal was left unchanged.");
      return;
    }
    setSelected(sel);
    setShowCombos(false);
    haptic("light");
  }

  async function handleSaveCombo() {
    if (!comboName.trim() || selected.length === 0) return;
    await saveCombo(
      comboName.trim(),
      selected.map((s) => ({
        foodId: s.food.id!,
        grams: s.grams,
        locked: s.locked ? 1 : 0,
      }))
    );
    setComboName("");
    setShowSaveCombo(false);
    haptic("success");
    await reload();
  }

  async function handleDeleteCombo(id: number) {
    await deleteCombo(id);
    await reload();
  }

  const foodTotals = useMemo(() => {
    if (selected.length === 0) return { kcal: 0, proteinG: 0, fatG: 0, carbG: 0, fiberG: 0 };
    return macrosFor(
      selected.map((s) => ({
        proteinPer100: s.food.proteinPer100,
        fatPer100: s.food.fatPer100,
        carbPer100: s.food.carbPer100,
        fiberPer100: s.food.fiberPer100,
      })),
      selected.map((s) => s.grams)
    );
  }, [selected]);

  const actual = useMemo(() => ({ ...addEstimate(foodTotals, estimate), estimate }), [foodTotals, estimate]);
  const backHref = date === todayStr() ? "/today/" : `/today/?d=${date}`;
  const handleDone = useCallback(async () => {
    if (!(await queue.flush())) return;
    haptic("success");
    router.push(backHref);
  }, [queue, router, backHref]);

  // Keep the row until both the foods and the estimate have been removed.
  useEffect(() => {
    if (loading || (isSnack ? snackMissing : !target)) return;
    if (hydratedFor.current !== pageKey) {
      // First run after (re)hydration — state mirrors the DB, nothing to save.
      hydratedFor.current = pageKey;
      return;
    }
    if (isSnack) {
      const draft = snackDraft.current;
      if (!selected.length && !estimate) {
        queue.push({ kind: "snackDelete", id: snackId, draft });
      } else {
        queue.push({
          kind: "snackPut",
          id: snackId,
          draft,
          date,
          time: snackTime,
          items: selected.map((s) => ({ foodId: s.food.id!, grams: s.grams })),
          totals: actual,
        });
      }
    } else if (!selected.length && !estimate) {
      queue.push({ kind: "delete", date, index: mealIndex });
    } else {
      queue.push({
        kind: "put",
        time: mealTime.current,
        date,
        index: mealIndex,
        items: selected.map((s) => ({
          foodId: s.food.id!,
          grams: s.grams,
          locked: s.locked ? 1 : 0,
        })),
        totals: actual,
      });
    }
    if (returnAfterSave.current) {
      returnAfterSave.current = false;
      void handleDone();
    }
  }, [selected, estimate, handleDone, loading, target, date, mealIndex, actual, queue, isSnack, snackMissing, pageKey, snackId, snackTime]);

  function clearMeal() {
    setSelected([]);
    haptic("medium");
  }

  const title = isSnack ? "Snack" : `Meal ${mealIndex + 1}`;

  if (loading) {
    return (
      <main className="flex-1 overflow-y-auto">
        <Header title={isSnack ? "Snack" : "Meal"} back={backHref} />
        <p className="mt-12 text-center text-fg-3">Loading…</p>
      </main>
    );
  }

  if (isSnack && snackMissing) {
    return (
      <main className="flex-1 overflow-y-auto">
        <Header title="Snack" back={backHref} />
        <div className="mx-4 mt-12 rounded-xl bg-surface-2 p-6 text-center">
          <p className="font-semibold">Snack not found</p>
          <p className="mt-1 text-sm text-fg-3">It may have been deleted.</p>
          <button className="btn-secondary mt-4" onClick={() => router.push(backHref)}>
            Back to day
          </button>
        </div>
      </main>
    );
  }

  if (!isSnack && !target) {
    return (
      <main className="flex-1 overflow-y-auto">
        <Header title="Meal" back={backHref} />
        <div className="mx-4 mt-12 rounded-xl bg-surface-2 p-6 text-center">
          <p className="font-semibold">Meal not found</p>
          <p className="mt-1 text-sm text-fg-3">
            This day doesn't have a meal #{mealIndex + 1}. Your schedule may have changed.
          </p>
          <button className="btn-secondary mt-4" onClick={() => router.push(backHref)}>
            Back to day
          </button>
        </div>
      </main>
    );
  }

  return (
    <>
      <main className="relative flex-1 overflow-y-auto">
        <Header title={title} back={backHref} onBack={handleDone} />

        <div className="px-4 pb-40 pt-2">
          {isSnack ? (
            <div className="card mb-4 space-y-3">
              <div className="flex items-center justify-between gap-3">
                <label htmlFor="snack-time" className="text-sm font-medium text-fg-2">
                  Time
                </label>
                <input
                  id="snack-time"
                  type="time"
                  aria-label="Snack time"
                  className="input w-auto tabular-nums"
                  value={snackTime}
                  onChange={(e) => {
                    if (e.target.value) setSnackTime(e.target.value);
                  }}
                />
              </div>
              <div data-snack-totals className="border-t border-hairline pt-3">
                <span className="text-sm font-medium text-fg-2">Total</span>
                <NutritionLine m={actual} />
              </div>
              <p className="text-xs text-fg-2">Known snack amounts come off the remaining targets.</p>
            </div>
          ) : (
            target && (
              <div className="card mb-4">
                <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-fg-3">{approximate ? "Approximate target" : "Target"}</h3>
                <MacroRow target={target} current={actual} estimates={estimate ? [estimate] : []} />
                {(approximate || estimate) && <p className="mt-2 text-xs text-fg-2">
                  {partialMacros ? "Fill in all three estimated macros to balance other foods." :
                    "Balance uses macro targets. Calories can differ."}
                </p>}
              </div>
            )
          )}

          <button className="card mb-3 block w-full text-left" onClick={() => setShowEstimate(true)}>
            <span className="flex items-center gap-2 text-sm font-semibold text-brand-700 dark:text-brand-300">
              {estimate ? <Pencil className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
              {estimate ? "Edit estimate" : "Quick estimate"}
            </span>
            {estimate ? <NutritionLine m={{
              kcal: 0, proteinG: 0, fatG: 0, carbG: 0, ...estimate, estimate,
            }} /> : <span className="mt-1 block text-xs text-fg-2">Log calories or leave a note for later.</span>}
          </button>

          {!isSnack && !estimate && !selected.length && previous && (
            <button className="btn-secondary mb-3 w-full" onClick={() => loadCombo(previous)}>
              Repeat last meal · {previous.date}
            </button>
          )}
          {undo?.after === selected && (
            <button className="btn-secondary mb-3 w-full" onClick={() => setSelected(undo.before)}>Undo balance</button>
          )}
          {selected.length > 0 && (
            <div className="card mb-4 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="font-semibold">Foods</h3>
                <div className="flex items-center gap-1">
                  {!isSnack && (
                    <>
                      <button
                        className="inline-flex items-center gap-1 rounded-full disabled:opacity-40 bg-brand-50 px-3 py-1.5 text-sm font-semibold text-brand-700 active:bg-brand-100 dark:bg-brand-900/30 dark:text-brand-300"
                        aria-label="Balance to target"
                        disabled={partialMacros}
                        onClick={autoBalance}
                      >
                        <Sparkles className="h-4 w-4" /> Balance
                      </button>
                      <button
                        className="inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-sm font-medium text-fg-2 active:bg-surface-3"
                        onClick={() => setShowSaveCombo(true)}
                      >
                        <Copy className="h-4 w-4" /> Save
                      </button>
                    </>
                  )}
                  <button
                    className="inline-flex items-center gap-1 rounded-full px-3 py-1.5 text-sm font-medium text-red-600 active:bg-surface-3 dark:text-red-400"
                    onClick={clearMeal}
                  >
                    <Trash2 className="h-4 w-4" /> Clear
                  </button>
                </div>
              </div>
              {selected.map((s) => (
                <div key={s.food.id} data-food-row data-food-name={s.food.name} className="space-y-2">
                  <div className="flex items-center gap-2">
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-semibold">{s.food.name}</div>
                      <div className="truncate text-xs tabular-nums text-fg-3">
                        {s.food.kcalPer100} kcal / 100{s.food.unit}
                      </div>
                    </div>
                    <IconButton
                      label="Remove"
                      tone="neutral"
                      variant="ghost"
                      onClick={() => removeFood(s.food.id!)}
                    >
                      <X className="h-[18px] w-[18px]" />
                    </IconButton>
                  </div>
                  <div className="flex items-center gap-2">
                    <div className="flex-1">
                      <GramsStepper
                        value={s.grams}
                        onChange={(v) => setGrams(s.food.id!, v)}
                        unit={s.food.unit}
                      />
                    </div>
                    {!isSnack && (
                      <button
                        aria-pressed={s.locked}
                        onClick={() => toggleLock(s.food.id!)}
                        title={
                          s.locked
                            ? "Locked — auto-balance will not change"
                            : "Tap to lock portion"
                        }
                        className={`inline-flex h-11 items-center gap-1 rounded-full px-3 text-xs font-semibold transition-colors ${
                          s.locked
                            ? "bg-amber-100 text-amber-700 active:bg-amber-200 dark:bg-amber-900/30 dark:text-amber-300"
                            : "text-fg-3 active:bg-surface-3"
                        }`}
                      >
                        {s.locked ? (
                          <Lock className="h-4 w-4" />
                        ) : (
                          <LockOpen className="h-4 w-4" />
                        )}
                        {s.locked ? "Locked" : "Lock"}
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}

        </div>
      </main>

      <div
        className="border-t border-hairline bg-surface-2/95 px-4 pt-3 backdrop-blur"
        style={{ paddingBottom: "max(0.75rem, env(safe-area-inset-bottom))" }}
      >
        <div className="flex gap-2">
          <button
            className="btn-secondary flex flex-1 items-center justify-center gap-1 text-sm"
            onClick={() => setShowPicker(true)}
          >
            <Plus className="h-4 w-4" /> Add food
          </button>
          {!isSnack && combos.length > 0 && (
            <button
              className="btn-secondary flex flex-1 items-center justify-center gap-1 text-sm"
              onClick={() => setShowCombos(true)}
            >
              <Copy className="h-4 w-4" /> Load combo
            </button>
          )}
        </div>
        {syncState === "error" && (
          <div role="alert" className="mt-2 text-sm">
            Changes couldn’t be saved. Keep this editor open.
            <button className="btn-secondary ml-2" onClick={() => void queue.flush()}>Retry</button>
          </div>
        )}
        <button className="btn-primary mt-2 w-full" onClick={handleDone}>
          Done
        </button>
        <div
          data-sync-state={syncState ?? "idle"}
          className="mt-1 flex h-4 items-center justify-center gap-1 text-[11px] font-medium text-fg-3"
          aria-live="polite"
        >
          {syncState === "saved" && (
            <>
              <Check className="h-3 w-3" /> Saved
            </>
          )}
          {(syncState === "dirty" || syncState === "saving") && "Saving…"}
        </div>
      </div>

      {showEstimate && (
        <QuickEstimateSheet initial={estimate} onClose={() => setShowEstimate(false)}
          onSave={value => {
            returnAfterSave.current = true;
            setEstimate(value);
            setShowEstimate(false);
          }} />
      )}

      <Sheet
        open={showPicker}
        onClose={() => {
          setShowPicker(false);
          setSearch("");
        }}
        title="Add food"
        detent="large"
        footer={
          <button
            className="btn-primary w-full"
            onClick={() => {
              setShowPicker(false);
              setSearch("");
            }}
          >
            Done{selected.length > 0 ? ` · ${selected.length} selected` : ""}
          </button>
        }
      >
        <div className="relative mb-3">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-fg-3" />
          <input
            autoFocus
            className="input pl-9 pr-11"
            placeholder="Search foods…"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
          {search && (
            <button
              aria-label="Clear search"
              onClick={() => setSearch("")}
              className="absolute right-1 top-1/2 inline-flex h-11 w-11 -translate-y-1/2 items-center justify-center rounded-full text-fg-3 active:bg-surface-3"
            >
              <X className="h-4 w-4" />
            </button>
          )}
        </div>
        <div className="space-y-1">
          <button
            onClick={openCustomForm}
            className="flex w-full items-center gap-2 rounded-xl py-2 text-left text-sm font-semibold text-brand-600 active:bg-surface-3 dark:text-brand-300"
          >
            <span className="ml-1 flex h-8 w-8 items-center justify-center rounded-full border border-dashed border-brand-400/70 text-brand-600 dark:border-brand-400/60 dark:text-brand-300">
              <Plus className="h-4 w-4" strokeWidth={2.4} />
            </span>
            <span className="min-w-0 flex-1 truncate">
              {search.trim() && filteredFoods.length === 0
                ? `Add "${search.trim()}" as custom food`
                : "Add custom food"}
            </span>
          </button>
          {filteredFoods.map((f) => {
            const picked = selectedIds.has(f.id!);
            return (
              <div
                key={f.id}
                className="flex items-center gap-1 rounded-xl active:bg-surface-3"
              >
                <IconButton
                  label={f.favorite ? "Unfavorite" : "Favorite"}
                  tone={f.favorite ? "warning" : "neutral"}
                  variant="ghost"
                  onClick={() => toggleFav(f.id!)}
                >
                  <Star
                    className="h-[18px] w-[18px]"
                    fill={f.favorite ? "currentColor" : "none"}
                  />
                </IconButton>
                <button
                  className="min-w-0 flex-1 py-2 text-left"
                  onClick={() => togglePickFood(f)}
                  aria-pressed={picked}
                >
                  <div className="truncate text-sm font-semibold">{f.name}</div>
                  <div className="truncate text-xs tabular-nums text-fg-3">
                    {f.kcalPer100} kcal · {f.proteinPer100}P · {f.fatPer100}F ·{" "}
                    {f.carbPer100}C
                    {f.fiberPer100 ? ` · ${f.fiberPer100}Fb` : ""} / 100{f.unit}
                  </div>
                </button>
                {!f.builtin && (
                  <IconButton
                    label={`Edit ${f.name}`}
                    variant="ghost"
                    onClick={() => openEditFood(f)}
                  >
                    <Pencil className="h-4 w-4" />
                  </IconButton>
                )}
                <span
                  className={`mr-2 flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full transition-colors ${
                    picked
                      ? "bg-brand-500 text-white"
                      : "border border-hairline text-fg-3"
                  }`}
                  aria-hidden
                >
                  {picked ? (
                    <Check className="h-4 w-4" strokeWidth={3} />
                  ) : (
                    <Plus className="h-4 w-4" />
                  )}
                </span>
              </div>
            );
          })}
        </div>
      </Sheet>

      <FoodEditorSheet
        open={showCustomForm}
        onClose={() => setShowCustomForm(false)}
        food={editingFood}
        initialName={search}
        onSaved={onFoodSaved}
        onArchived={onFoodArchived}
      />

      <Sheet
        open={showCombos}
        onClose={() => setShowCombos(false)}
        title="Combos"
        detent="large"
      >
        <div className="space-y-1">
          {combos.map((c) => (
            <div key={c.id} className="flex items-center gap-1">
              <button
                className="min-w-0 flex-1 rounded-xl py-3 text-left active:bg-surface-3"
                onClick={() => loadCombo(c)}
              >
                <div className="truncate text-sm font-semibold">{c.name}</div>
                <div className="text-xs text-fg-3">
                  {c.items.length} food{c.items.length !== 1 ? "s" : ""}
                </div>
              </button>
              <IconButton
                label="Delete combo"
                tone="danger"
                variant="ghost"
                onClick={() => handleDeleteCombo(c.id!)}
              >
                <Trash2 className="h-[18px] w-[18px]" />
              </IconButton>
            </div>
          ))}
        </div>
      </Sheet>

      <Sheet
        open={showSaveCombo}
        onClose={() => {
          setShowSaveCombo(false);
          setComboName("");
        }}
        title={estimate ? "Save foods only as combo" : "Save as combo"}
        detent="medium"
        footer={
          <div className="flex gap-2">
            <button
              className="btn-secondary flex-1"
              onClick={() => {
                setShowSaveCombo(false);
                setComboName("");
              }}
            >
              Cancel
            </button>
            <button
              className="btn-primary flex-1"
              disabled={!comboName.trim()}
              onClick={handleSaveCombo}
            >
              Save
            </button>
          </div>
        }
      >
        <input
          autoFocus
          aria-label="Combo name"
          className="input"
          placeholder="Combo name (e.g. 'Chicken & Rice')"
          value={comboName}
          onChange={(e) => setComboName(e.target.value)}
        />
        <p className="mt-2 text-xs text-fg-3">
          Saves the current foods and grams. Locked status is preserved.
        </p>
      </Sheet>
    </>
  );
}

export default function MealPage() {
  return (
    <Suspense
      fallback={
        <main className="flex-1 overflow-y-auto">
          <Header title="Meal" back="/today" />
        </main>
      }
    >
      <MealDetail />
    </Suspense>
  );
}
