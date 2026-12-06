import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { db } from "@/lib/db/schema";
import { addEstimate, validEstimate } from "@/lib/nutrition/estimate";
import { buildEnvelope, parseEnvelope } from "../envelope";
import { restoreFromEnvelopeJson } from "../restore";
import { ANALYSIS_FILENAME, FOOD_LOG_FILENAME, buildAnalysisFiles } from "../analysis";

const empty = { kcal: 0, proteinG: 0, fatG: 0, carbG: 0, fiberG: 0 };
const estimate = { description: "Torta, margarita", kcal: 850, fatG: 0 };
const meal = { id: 1, date: "2026-04-14", index: 0, items: [], loggedAt: 123,
  estimate, ...addEstimate(empty, estimate) };
const snack = { id: 1, date: "2026-04-15", time: "10:00", items: [], loggedAt: 456,
  estimate: { description: "=tea" }, ...empty };
const env = buildEnvelope({
  mealLogs: [meal], snacks: [snack], foods: [], schedule: [], profile: [],
  weights: [], prefs: [], combos: [], targets: [],
}, "test");

describe("quick estimates in backups", () => {
  it("round trips a pending snack, independent calories, explicit zero and absent macros", async () => {
    expect(await restoreFromEnvelopeJson(JSON.stringify(env))).toMatchObject({ ok: true });
    expect(await db.mealLogs.get(1)).toEqual(meal);
    expect(await db.snacks.get(1)).toEqual(snack);
  });

  it("rejects bad fields and contradictory totals before restoring", () => {
    for (const estimate of [{}, { description: "   " }, { kcal: 0 }, { kcal: Infinity },
      { description: [] }, { kcal: 850, fatG: "0" }, { kcal: 850, proteinG: -2 }]) {
      expect(validEstimate(estimate)).toBe(false);
    }
    for (const row of [{ ...meal, kcal: 0 }, { ...meal, carbG: 1 },
      { ...meal, items: [{ foodId: 1, grams: 100 }], kcal: 800 }]) {
      expect(parseEnvelope(JSON.stringify({ ...env, tables: { mealLogs: [row] } })).ok).toBe(false);
    }
  });

  it("labels known subtotals, excludes pending days and leaves unknown CSV values blank", () => {
    const files = buildAnalysisFiles(env.tables);
    expect(files[FOOD_LOG_FILENAME]).toContain('"Estimated · Torta, margarita",,,850,,,0,');
    expect(files[FOOD_LOG_FILENAME]).toContain("Calories pending · =tea");
    expect(files[ANALYSIS_FILENAME]).toContain("2026-04-13,1,850,,,0,");
    expect(files[ANALYSIS_FILENAME]).toContain("proteinG carbG fiberG");
  });
});
