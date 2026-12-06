import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it } from "vitest";
import { db } from "../schema";
import {
  addCustomFood,
  previousMeal, setDayComplete, intakeContext, saveWholeSchedule,
  addWeight,
  archiveFood,
  deleteMealLog,
  deleteSnack,
  getSnack,
  getSnacksForDate,
  getCurrentTargets,
  getProfile,
  getReviewState,
  getTargetsForDate,
  getFoodsByIds,
  listCombos,
  listFoods,
  logMeal,
  saveCombo,
  saveProfile,
  saveSnack,
  saveTargets,
  syncBuiltinFoods,
  syncTargetsToWeight,
  updateCustomFood,
} from "../repos";
import { shiftDate } from "@/lib/date";
import { maintenanceKcal } from "@/lib/nutrition/maintenance";
import { kcalForRate } from "@/lib/nutrition/rate";
import seedFoods from "../seed-foods.json";
import type { Profile, Targets } from "../schema";

const baseProfile: Omit<Profile, "id" | "createdAt"> = {
  sex: "male",
  age: 30,
  heightIn: 70,
  weightLb: 180,
  activity: "moderate",
  goal: "maintain",
  goalStartDate: "2026-01-01",
};

function makeTargets(dateEffective: string, kcal: number): Omit<Targets, "id"> {
  return {
    dateEffective,
    kcal,
    proteinG: 180,
    fatG: 72,
    carbG: Math.max(0, Math.round((kcal - 180 * 4 - 72 * 9) / 4)),
    proteinPerLb: 1.0,
    fatPerLb: 0.45,
    rateLbPerWeek: 0,
    source: "auto",
  };
}

beforeEach(async () => {
  await Promise.all(db.tables.map((t) => t.clear()));
});

describe("saveProfile", () => {
  it("fills createdAt when the caller passes undefined", async () => {
    await saveProfile({ ...baseProfile, createdAt: undefined });
    const p = await getProfile();
    expect(typeof p?.createdAt).toBe("number");
    expect(p?.createdAt).toBeGreaterThan(0);
  });

  it("preserves an explicit createdAt", async () => {
    await saveProfile({ ...baseProfile, createdAt: 1234567890 });
    expect((await getProfile())?.createdAt).toBe(1234567890);
  });
});

describe("getTargetsForDate", () => {
  beforeEach(async () => {
    await saveTargets(makeTargets("2026-01-01", 2400));
    await saveTargets(makeTargets("2026-02-01", 2250));
  });

  it("returns the latest row effective on or before the date", async () => {
    expect((await getTargetsForDate("2026-01-15"))?.kcal).toBe(2400);
    expect((await getTargetsForDate("2026-02-01"))?.kcal).toBe(2250);
    expect((await getTargetsForDate("2026-03-01"))?.kcal).toBe(2250);
  });

  it("falls back to the earliest pending row for dates before all targets", async () => {
    expect((await getTargetsForDate("2025-12-01"))?.kcal).toBe(2400);
  });

  it("backs getCurrentTargets", async () => {
    expect((await getCurrentTargets())?.kcal).toBe(2250);
  });
});

describe("saveTargets", () => {
  it("replaces the row for the same effective date instead of duplicating", async () => {
    await saveTargets(makeTargets("2026-02-01", 2250));
    await saveTargets(makeTargets("2026-02-01", 2100));
    const rows = await db.targets.where("dateEffective").equals("2026-02-01").toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0].kcal).toBe(2100);
  });
});

describe("logMeal", () => {
  const entry = {
    date: "2026-07-08",
    index: 0,
    items: [{ foodId: 1, grams: 150 }],
    kcal: 250,
    proteinG: 45,
    fatG: 5,
    carbG: 2,
  };

  it("upserts by [date+index]", async () => {
    await logMeal(entry);
    await logMeal({ ...entry, items: [{ foodId: 2, grams: 80 }], kcal: 300 });
    const rows = await db.mealLogs.where("[date+index]").equals(["2026-07-08", 0]).toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0].kcal).toBe(300);
    expect(rows[0].items).toEqual([{ foodId: 2, grams: 80 }]);
  });

  it("keeps separate rows for different meal indexes", async () => {
    await logMeal(entry);
    await logMeal({ ...entry, index: 1 });
    expect(await db.mealLogs.count()).toBe(2);
  });

  it("round-trips locked flags on items", async () => {
    await logMeal({
      ...entry,
      items: [
        { foodId: 1, grams: 150, locked: 1 },
        { foodId: 2, grams: 80, locked: 0 },
      ],
    });
    const row = await db.mealLogs.where("[date+index]").equals(["2026-07-08", 0]).first();
    expect(row?.items).toEqual([
      { foodId: 1, grams: 150, locked: 1 },
      { foodId: 2, grams: 80, locked: 0 },
    ]);
  });
});

describe("deleteMealLog", () => {
  const entry = {
    date: "2026-07-08",
    index: 0,
    items: [{ foodId: 1, grams: 150 }],
    kcal: 250,
    proteinG: 45,
    fatG: 5,
    carbG: 2,
  };

  it("deletes only the [date+index] row", async () => {
    await logMeal(entry);
    await logMeal({ ...entry, index: 1 });
    await deleteMealLog("2026-07-08", 0);
    const rows = await db.mealLogs.toArray();
    expect(rows).toHaveLength(1);
    expect(rows[0].index).toBe(1);
  });

  it("is a no-op when the row does not exist", async () => {
    await logMeal(entry);
    await deleteMealLog("2026-07-08", 5);
    expect(await db.mealLogs.count()).toBe(1);
  });
});

describe("snacks", () => {
  const snack = {
    date: "2026-07-08",
    time: "15:00",
    items: [{ foodId: 1, grams: 30 }],
    kcal: 160,
    proteinG: 6,
    fatG: 14,
    carbG: 6,
    fiberG: 3,
  };

  it("creates without an id and updates in place with one", async () => {
    const id = await saveSnack(snack);
    expect(await saveSnack({ ...snack, id, kcal: 200 })).toBe(id);
    expect(await db.snacks.count()).toBe(1);
    expect((await getSnack(id))?.kcal).toBe(200);
  });

  it("lists a day's snacks in time order", async () => {
    await saveSnack({ ...snack, time: "21:00" });
    await saveSnack({ ...snack, time: "10:30" });
    await saveSnack({ ...snack, date: "2026-07-09" });
    const rows = await getSnacksForDate("2026-07-08");
    expect(rows.map((r) => r.time)).toEqual(["10:30", "21:00"]);
  });

  it("deletes by id", async () => {
    const id = await saveSnack(snack);
    await deleteSnack(id);
    expect(await getSnack(id)).toBeUndefined();
  });
});

describe("syncBuiltinFoods", () => {
  it("seeds everything into an empty table", async () => {
    await syncBuiltinFoods();
    expect(await db.foods.count()).toBe(seedFoods.length);
  });

  it("adds only missing builtins and never touches existing rows", async () => {
    await syncBuiltinFoods();
    const all = await listFoods();
    const victim = all[0];
    const kept = all[1];
    await db.foods.delete(victim.id!);
    await db.foods.update(kept.id!, { favorite: 1 });

    await syncBuiltinFoods();
    expect(await db.foods.count()).toBe(seedFoods.length);
    const restored = await db.foods.where("slug").equals(victim.slug).first();
    expect(restored).toBeDefined();
    const keptAfter = await db.foods.get(kept.id!);
    expect(keptAfter?.favorite).toBe(1);
  });

  it("leaves custom foods alone", async () => {
    await syncBuiltinFoods();
    await db.foods.add({
      slug: "custom-1",
      name: "My shake",
      kcalPer100: 100,
      proteinPer100: 10,
      fatPer100: 2,
      carbPer100: 8,
      unit: "ml",
      builtin: 0,
      favorite: 0,
    });
    await syncBuiltinFoods();
    expect(await db.foods.count()).toBe(seedFoods.length + 1);
  });
});

const shake = {
  name: "My shake",
  kcalPer100: 100,
  proteinPer100: 10,
  fatPer100: 2,
  carbPer100: 8,
  unit: "ml" as const,
  category: "other",
  servingSize: 300,
};

describe("custom food editing", () => {
  it("renames in place without forking", async () => {
    const id = await addCustomFood(shake);
    const result = await updateCustomFood(id, { ...shake, name: "Morning shake", servingSize: 250 });
    expect(result).toBe(id);
    const [f] = await getFoodsByIds([id]);
    expect(f.name).toBe("Morning shake");
    expect(f.servingSize).toBe(250);
    expect(f.archived).toBeUndefined();
  });

  it("forks a new version on a nutrition change and repoints combos", async () => {
    const id = await addCustomFood(shake);
    await db.foods.update(id, { favorite: 1 });
    await saveCombo("Breakfast", [{ foodId: id, grams: 300, locked: 1 }]);

    const newId = await updateCustomFood(id, { ...shake, proteinPer100: 12 });
    expect(newId).not.toBe(id);

    const [old, next] = await getFoodsByIds([id, newId]);
    expect(old.proteinPer100).toBe(10);
    expect(old.archived).toBe(1);
    expect(old.replacedBy).toBe(newId);
    expect(next.proteinPer100).toBe(12);
    expect(next.favorite).toBe(1);
    expect(next.builtin).toBe(0);

    const picker = await listFoods();
    expect(picker.map((f) => f.id)).toEqual([newId]);
    const [combo] = await listCombos();
    expect(combo.items).toEqual([{ foodId: newId, grams: 300, locked: 1 }]);
  });

  it("archives on delete, keeping the row resolvable", async () => {
    const id = await addCustomFood(shake);
    await archiveFood(id);
    expect(await listFoods()).toHaveLength(0);
    const [f] = await getFoodsByIds([id]);
    expect(f.name).toBe("My shake");
  });

  it("refuses to edit or archive builtins", async () => {
    await syncBuiltinFoods();
    const builtin = (await listFoods())[0];
    await expect(updateCustomFood(builtin.id!, shake)).rejects.toThrow();
    await expect(archiveFood(builtin.id!)).rejects.toThrow();
  });
});

describe("getReviewState — hasWeightData", () => {
  const today = "2026-07-10";

  beforeEach(async () => {
    // 14+ days old so the time-based eligibility check passes.
    await saveProfile({
      ...baseProfile,
      createdAt: Date.now() - 15 * 24 * 60 * 60 * 1000,
    });
  });

  it("is false with no weigh-ins at all", async () => {
    const state = await getReviewState(today);
    expect(state.eligible).toBe(true);
    expect(state.hasWeightData).toBe(false);
  });

  it("is false with weigh-ins in only the current week", async () => {
    await addWeight({ date: "2026-07-09", lbs: 180 });
    expect((await getReviewState(today)).hasWeightData).toBe(false);
  });

  it("is false with weigh-ins in only the previous week", async () => {
    await addWeight({ date: "2026-07-01", lbs: 181 });
    expect((await getReviewState(today)).hasWeightData).toBe(false);
  });

  it("is true with at least one weigh-in in each week", async () => {
    await addWeight({ date: "2026-07-09", lbs: 180 });
    await addWeight({ date: "2026-07-01", lbs: 181 });
    expect((await getReviewState(today)).hasWeightData).toBe(true);
  });
});

describe("syncTargetsToWeight", () => {
  const TODAY = "2026-09-02";

  // Targets anchored to -1 lb/wk at the profile's seed weight of 180 lb.
  async function seedRateAnchoredTargets(rateLbPerWeek: number) {
    await saveProfile(baseProfile);
    const kcal = kcalForRate(maintenanceKcal(baseProfile, 180), rateLbPerWeek);
    await saveTargets({
      ...makeTargets(TODAY, kcal),
      rateLbPerWeek,
    });
  }

  it("no-ops without a weigh-in in the trailing week", async () => {
    await seedRateAnchoredTargets(-1);
    await addWeight({ date: "2026-01-01", lbs: 160 });
    expect(await syncTargetsToWeight(TODAY)).toBe(false);
  });

  it("no-ops before onboarding", async () => {
    expect(await syncTargetsToWeight(TODAY)).toBe(false);
  });

  it("leaves the target alone when weight has barely moved", async () => {
    await seedRateAnchoredTargets(-1);
    const before = await getTargetsForDate(TODAY);
    await addWeight({ date: TODAY, lbs: 180 });
    expect(await syncTargetsToWeight(TODAY)).toBe(false);
    expect((await getTargetsForDate(TODAY))?.kcal).toBe(before?.kcal);
  });

  it("lowers the target as the 7-day average falls, holding the rate", async () => {
    await seedRateAnchoredTargets(-1);
    const before = await getTargetsForDate(TODAY);
    for (let i = 0; i < 6; i++) {
      await addWeight({ date: shiftDate(TODAY, -i), lbs: 168 });
    }
    expect(await syncTargetsToWeight(TODAY)).toBe(true);

    const after = await getTargetsForDate(TODAY);
    expect(after!.kcal).toBeLessThan(before!.kcal);
    expect(after!.rateLbPerWeek).toBe(-1);
    // Protein/fat are per-lb, so they follow the average down too.
    expect(after!.proteinG).toBe(168);
    expect(after!.fatG).toBe(Math.round(168 * 0.45));
    // Still exactly a 1 lb/wk deficit, just at the new maintenance.
    expect(after!.kcal).toBe(
      kcalForRate(maintenanceKcal(baseProfile, 168), -1)
    );
  });

  it("preserves the source of the row it recomputes", async () => {
    await saveProfile(baseProfile);
    const kcal = kcalForRate(maintenanceKcal(baseProfile, 180), -1);
    await saveTargets({ ...makeTargets(TODAY, kcal), rateLbPerWeek: -1, source: "stay" });
    await addWeight({ date: TODAY, lbs: 165 });
    expect(await syncTargetsToWeight(TODAY)).toBe(true);
    expect((await getTargetsForDate(TODAY))?.source).toBe("stay");
  });

  it("writes today's row without disturbing a pending future one", async () => {
    await seedRateAnchoredTargets(-1);
    await saveTargets({ ...makeTargets("2026-09-07", 2000), rateLbPerWeek: -1 });
    await addWeight({ date: TODAY, lbs: 165 });
    await syncTargetsToWeight(TODAY);

    const pending = await db.targets
      .where("dateEffective")
      .equals("2026-09-07")
      .first();
    expect(pending?.kcal).toBe(2000);
  });
});

it("keeps sparse historical slots editable and counts only confirmed intake", async () => {
  const { getDayPlan } = await import("@/lib/plan/day-plan");
  const date = "2026-01-12";
  await saveProfile(baseProfile);
  await saveTargets(makeTargets("2026-01-01", 2000));
  await saveTargets(makeTargets(date, 2000));
  await saveWholeSchedule([{ weekday: 1, mealTimes: ["08:00", "12:00", "16:00", "20:00"] }]);
  const meal = { date, index: 3, items: [{ foodId: 1, grams: 100 }],
    kcal: 400, proteinG: 100, fatG: 0, carbG: 0 };
  await logMeal(meal);
  await logMeal({ ...meal, date: "2026-01-11" });
  await saveWholeSchedule([{ weekday: 1, mealTimes: ["09:00"] }]);
  const plan = await getDayPlan(date);
  expect(plan?.slots[1]).toMatchObject({ index: 3, time: "20:00" });
  expect(plan?.mealTargets[0]?.proteinG).toBe(80);
  expect((await getDayPlan(date, { openIndex: 3 }))?.mealTargets[1]).toBeTruthy();
  expect((await previousMeal(date, 3))?.date).toBe("2026-01-11");
  await saveSnack({ date, items: meal.items, time: "12:00", fiberG: 0, kcal: 100, proteinG: 25, fatG: 0, carbG: 0 });
  await setDayComplete(date, true, false);
  await saveProfile(baseProfile);
  expect(await intakeContext(date)).toEqual({ days: 11, count: 1, estimatedDays: 0, average: 500 });
  await setDayComplete(date, false, false);
  expect((await intakeContext(date)).average).toBeNull();
});

it("requires every scheduled index, includes snacks, and reopens after removing a meal", async () => {
  const date = "2026-01-12";
  await saveProfile(baseProfile);
  await saveWholeSchedule([{ weekday: 1, mealTimes: ["08:00", "12:00"] }]);
  const meal = { date, items: [{ foodId: 1, grams: 100 }],
    kcal: 400, proteinG: 100, fatG: 0, carbG: 0, fiberG: 0 };
  await saveSnack({ ...meal, time: "10:00" });
  await logMeal({ ...meal, index: 0 });
  await logMeal({ ...meal, index: 3 });
  expect((await intakeContext(date)).count).toBe(0);
  await logMeal({ ...meal, index: 1 });
  expect((await intakeContext(date)).average).toBe(1600);
  await setDayComplete(date, false, true);
  await saveProfile(baseProfile);
  expect((await intakeContext(date)).count).toBe(0);
  await setDayComplete(date, true, true);
  expect((await intakeContext(date)).count).toBe(1);
  await deleteMealLog(date, 1);
  expect((await intakeContext(date)).count).toBe(0);
});

it("pending meals and snacks suspend even a manual inclusion until calories are entered", async () => {
  const date = "2026-01-12";
  await saveProfile(baseProfile);
  await saveWholeSchedule([{ weekday: 1, mealTimes: ["12:00"] }]);
  const note = { date, items: [], kcal: 0, proteinG: 0, fatG: 0, carbG: 0, fiberG: 0,
    estimate: { description: "Torta" } };
  await logMeal({ ...note, index: 0 });
  await setDayComplete(date, true, false);
  expect((await intakeContext(date)).average).toBeNull();
  await logMeal({ ...note, index: 0, kcal: 850, estimate: { kcal: 850 } });
  expect(await intakeContext(date)).toMatchObject({ average: 850, count: 1, estimatedDays: 1 });
  await setDayComplete(date, true, true);
  const id = await saveSnack({ ...note, time: "15:00" });
  expect((await intakeContext(date)).count).toBe(0);
  await saveSnack({ ...note, id, time: "15:00", kcal: 200, estimate: { kcal: 200 } });
  expect((await intakeContext(date)).average).toBe(1050);
  expect(await previousMeal("2026-01-13", 0)).toBeUndefined();
});
