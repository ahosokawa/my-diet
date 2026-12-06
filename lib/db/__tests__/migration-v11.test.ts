import "fake-indexeddb/auto";
import Dexie from "dexie";
import { it, expect } from "vitest";

it("upgrading a v10 diary leaves historical foods, meals and snacks untouched", async () => {
  const old = new Dexie("my-diet");
  old.version(10).stores({
    profile: "id",
    targets: "++id, dateEffective",
    foods: "++id, &slug, name, builtin, favorite, category",
    schedule: "weekday",
    mealLogs: "++id, [date+index], date",
    snacks: "++id, date",
    weights: "++id, &date",
    combos: "++id, name, createdAt",
    prefs: "id",
    backup: "id",
  });
  const food = { id: 1, slug: "custom", name: "Custom", kcalPer100: 303, proteinPer100: 20,
    carbPer100: 40, fatPer100: 7, unit: "g", category: "protein", builtin: 0, favorite: 1 };
  const log = { id: 1, date: "2026-10-01", time: "13:30", items: [{ foodId: 1, grams: 100 }],
    kcal: 303, proteinG: 20, carbG: 40, fatG: 7, fiberG: 0, loggedAt: 123 };
  await old.table("foods").add(food);
  await old.table("mealLogs").add({ ...log, index: 2 });
  await old.table("snacks").add(log);
  old.close();

  const { db } = await import("../schema");
  expect(await db.foods.get(1)).toEqual(food);
  expect(await db.mealLogs.get(1)).toEqual({ ...log, index: 2 });
  expect(await db.snacks.get(1)).toEqual(log);
});
