"use client";

import { useState } from "react";
import { Sheet } from "@/components/ui/Sheet";
import { Slider } from "@/components/ui/Slider";
import { Copy } from "@/components/ui/Icon";
import {
  calorieLimit, descriptionLimit, estimatePrompt, gramLimit, macroKeys,
  nutritionKeys, validEstimate, type QuickEstimate,
} from "@/lib/nutrition/estimate";

const labels = { proteinG: "Protein", fatG: "Fat", carbG: "Carbs" };
const sliderMax = 2500;

export function QuickEstimateSheet({ initial, onSave, onClose }: {
  initial?: QuickEstimate;
  onSave: (value?: QuickEstimate) => void;
  onClose: () => void;
}) {
  const [description, setDescription] = useState(initial?.description ?? "");
  const [fields, setFields] = useState({
    kcal: String(initial?.kcal ?? ""),
    proteinG: String(initial?.proteinG ?? ""),
    fatG: String(initial?.fatG ?? ""),
    carbG: String(initial?.carbG ?? ""),
  });
  const [copy, setCopy] = useState<"ready" | "copied" | "manual">("ready");
  const prompt = estimatePrompt(description);
  async function copyPrompt() {
    try {
      await navigator.clipboard.writeText(prompt);
      setCopy("copied");
    } catch {
      setCopy("manual");
    }
  }
  const value: QuickEstimate = {};
  if (description.trim()) value.description = description.trim();
  for (const key of nutritionKeys) {
    const raw = fields[key].trim();
    if (raw) value[key] = /^(?:\d+\.?\d*|\.\d+)$/.test(raw) ? Number(raw) : NaN;
  }
  const valid = validEstimate(value);
  const badCalories = value.kcal !== undefined && (!Number.isInteger(value.kcal) ||
    value.kcal <= 0 || value.kcal > calorieLimit);
  const badGrams = macroKeys.some(k => value[k] !== undefined &&
    (!Number.isFinite(value[k]) || value[k]! > gramLimit));
  const setCalories = (kcal: string) => setFields(f => ({ ...f, kcal }));

  return (
    <Sheet open title="Quick estimate" detent="auto" onClose={onClose} footer={
      <button className="btn-primary w-full disabled:opacity-50" disabled={!valid}
        onClick={() => valid && onSave(value)}>
        {value.kcal === undefined && value.description ? "Save as pending" : "Save estimate"}
      </button>
    }>
      <div className="space-y-4">
        <div>
          <label className="block text-sm font-medium">
            What did you eat?
            <textarea className="input mt-1 w-full resize-none text-base" rows={2}
              maxLength={descriptionLimit} value={description}
              placeholder="Carnitas torta and a margarita"
              onChange={e => { setDescription(e.target.value); setCopy("ready"); }} />
          </label>
          <button className="inline-flex min-h-10 items-center gap-1.5 text-sm font-semibold text-brand-700 dark:text-brand-300"
            onClick={copyPrompt}>
            <Copy className="h-4 w-4" /> Copy AI prompt
          </button>
          <p role="status" className="text-xs text-fg-2">
            {copy === "copied" ? "Copied. Paste into your AI chat and enter the totals here." :
              copy === "manual" ? "Select and copy the prompt below." :
              "Copies the prompt and description for a separate chat."}
          </p>
          {copy === "manual" && <textarea className="input mt-2 w-full" rows={4}
            aria-label="AI prompt" readOnly value={prompt} onFocus={e => e.target.select()} />}
        </div>
        <div className="border-t border-hairline pt-3">
          <label className="flex items-center justify-between gap-2 text-sm font-medium">
            Calories (kcal)
            <input className="input w-28 text-right text-lg font-semibold tabular-nums"
              inputMode="numeric" placeholder="—" value={fields.kcal}
              aria-invalid={badCalories} onChange={e => setCalories(e.target.value)} />
          </label>
          <div className="my-2">
            <Slider ariaLabel="Adjust calories" min={0} max={sliderMax} step={50}
              value={Math.min(sliderMax, Math.round((value.kcal || 0) / 50) * 50)}
              ariaValueText={value.kcal ? value.kcal + " kcal" : "Pending"}
              onChange={n => setCalories(n ? String(n) : "")} />
          </div>
          <div className="flex justify-between text-xs text-fg-2">
            <span>Pending</span><span>2,500 kcal</span>
          </div>
        </div>
        <fieldset>
          <legend className="text-sm font-medium">Macros in grams · optional</legend>
          <div className="mt-2 grid grid-cols-3 gap-2">
            {macroKeys.map(k => (
              <label key={k} className="text-xs text-fg-2">{labels[k]}
                <input className="input mt-1 w-full text-base tabular-nums" inputMode="decimal"
                  placeholder="—" value={fields[k]} onChange={e => setFields({ ...fields, [k]: e.target.value })} />
              </label>
            ))}
          </div>
        </fieldset>
        <p className="text-xs text-fg-2" aria-live="polite">
          {badCalories ? "Enter whole calories from 1 to 20,000 or leave blank." :
            badGrams ? "Enter grams from 0 to 2,000 or leave blank." :
            value.kcal === undefined ? "Save a description now. Add calories later to include this day in your weekly average." :
            "Include only what you haven’t logged as food. Calories and macros can differ."}
        </p>
        {initial && <button className="min-h-10 text-sm font-semibold text-red-600"
          onClick={() => onSave(undefined)}>Remove estimate</button>}
      </div>
    </Sheet>
  );
}
