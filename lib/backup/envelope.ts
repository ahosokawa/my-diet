import { nutritionKeys, validEstimate } from "@/lib/nutrition/estimate";
import type {
  Combo,
  Food,
  MealLog,
  NotifPrefs,
  Profile,
  ScheduleDay,
  Snack,
  Targets,
  WeightEntry,
} from "@/lib/db/schema";

import { DB_SCHEMA_VERSION } from "@/lib/db/version";

export const SCHEMA_VERSION = DB_SCHEMA_VERSION;
export const BACKUP_FILENAME = "my-diet-backup.json";

export type EnvelopeTables = {
  profile: Profile[];
  targets: Targets[];
  foods: Food[];
  schedule: ScheduleDay[];
  mealLogs: MealLog[];
  snacks: Snack[]; // v10
  weights: WeightEntry[];
  combos: Combo[];
  prefs: NotifPrefs[];
};

export type Envelope = {
  appVersion: string;
  schemaVersion: number;
  exportedAt: number;
  tables: EnvelopeTables;
};

export type ParseResult =
  | { ok: true; env: Envelope }
  | { ok: false; reason: string };

export function buildEnvelope(tables: EnvelopeTables, appVersion: string, now = Date.now()): Envelope {
  return {
    appVersion,
    schemaVersion: SCHEMA_VERSION,
    exportedAt: now,
    tables,
  };
}

const TABLE_KEYS: (keyof EnvelopeTables)[] = [
  "profile",
  "targets",
  "foods",
  "schedule",
  "mealLogs",
  "snacks",
  "weights",
  "combos",
  "prefs",
];

export function parseEnvelope(json: string): ParseResult {
  let data: unknown;
  try {
    data = JSON.parse(json);
  } catch {
    return { ok: false, reason: "Invalid JSON" };
  }
  if (!data || typeof data !== "object") {
    return { ok: false, reason: "Backup is not an object" };
  }
  const env = data as Partial<Envelope>;
  if (typeof env.schemaVersion !== "number") {
    return { ok: false, reason: "Missing schemaVersion" };
  }
  if (typeof env.exportedAt !== "number") {
    return { ok: false, reason: "Missing exportedAt" };
  }
  if (!env.tables || typeof env.tables !== "object") {
    return { ok: false, reason: "Missing tables" };
  }
  const tables = env.tables as Record<string, unknown>;
  for (const key of TABLE_KEYS) {
    // Tables added by later schema versions are absent from older backups —
    // treat absent as empty, but still reject present-but-malformed values.
    if (tables[key] === undefined) {
      tables[key] = [];
    } else if (!Array.isArray(tables[key])) {
      return { ok: false, reason: `Malformed table: ${key}` };
    }
  }
  for (const profile of env.tables.profile) {
    for (const dates of [profile?.completeDates, profile?.incompleteDates]) {
      if (dates !== undefined && (!Array.isArray(dates) ||
          dates.some(d => typeof d !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d)))) {
        return { ok: false, reason: "Malformed diary completion dates" };
      }
    }
  }
  for (const row of [...env.tables.mealLogs, ...env.tables.snacks]) {
    if (row?.estimate !== undefined && (!validEstimate(row.estimate) ||
        !Array.isArray(row.items) ||
        !nutritionKeys.every(k => {
          const contribution = row.estimate?.[k] ?? 0;
          return Number.isFinite(row[k]) && (row.items.length
            ? row[k] >= contribution : row[k] === contribution);
        }))) {
      return { ok: false, reason: "Malformed quick estimate" };
    }
  }
  for (const log of env.tables.mealLogs) {
    if (log?.time !== undefined &&
        (typeof log.time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(log.time))) {
      return { ok: false, reason: "Malformed meal time" };
    }
  }
  return { ok: true, env: env as Envelope };
}

export type VersionCheck =
  | { ok: true; status: "current" | "older"; backupVersion: number }
  | { ok: false; reason: string };

export function checkVersion(backupVersion: number): VersionCheck {
  if (backupVersion > SCHEMA_VERSION) {
    return {
      ok: false,
      reason: `Backup is from a newer app version (schema v${backupVersion}). Update the app first.`,
    };
  }
  return {
    ok: true,
    status: backupVersion === SCHEMA_VERSION ? "current" : "older",
    backupVersion,
  };
}
