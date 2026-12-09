import { test, expect } from "@playwright/test";
import { seedEnvelope } from "./support/seed";
import { readTable } from "./support/db";
import { makeDay3MidWeek } from "./support/fixtures";

const date = "2026-04-19";

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date(date + "T10:00:00"));
  await seedEnvelope(page, makeDay3MidWeek({ today: date }).tables);
  await page.goto("/today?d=" + date);
});

test("capture, copy, finish and remove a one-time restaurant meal", async ({ page }) => {
  const lunch = page.locator('[data-meal-card="1"]');
  const dinner = page.locator('[data-meal-card="2"]');
  const usual = (await dinner.innerText()).match(/\d+F/)![0];
  const name = "Carnitas torta and margarita";
  await lunch.click();
  await page.getByRole("button", { name: /Quick estimate/ }).click();
  await expect(page.getByRole("button", { name: "Save estimate" })).toBeDisabled();
  await page.getByLabel("What did you eat?").fill(name);
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { value: undefined }));
  await page.getByRole("button", { name: "Copy AI prompt" }).click();
  await expect(page.getByLabel("AI prompt", { exact: true })).toHaveValue(/alcohol[\s\S]*Carnitas torta/);
  await page.getByRole("button", { name: "Save as pending" }).click();
  await expect(lunch).toContainText("Calories pending");
  await expect(page.getByText(/excluded from weekly average/)).toBeVisible();
  await page.reload();
  await lunch.click();
  await page.getByRole("button", { name: /Edit estimate/ }).click();
  await expect(page.getByLabel("What did you eat?")).toHaveValue(name);
  await page.getByLabel("Calories (kcal)").fill("1125");
  await page.getByRole("textbox", { name: "Protein" }).fill("40");
  await page.getByRole("button", { name: "Save estimate" }).click();
  await expect(lunch).toContainText("1125 kcal");
  await expect(lunch).toContainText("40P");
  await expect(dinner).toContainText(usual);
  await expect(page.getByText("Fat · partial")).toBeVisible();
  expect((await readTable(page, "foods")).some(f => f.name === name)).toBe(false);

  await lunch.click();
  await page.getByRole("button", { name: /Edit estimate/ }).click();
  await page.getByRole("button", { name: "Remove estimate" }).click();
  await expect(page.getByText("0 / 3 logged")).toBeVisible();
});

test("adding and removing an estimate preserves snack foods", async ({ page }) => {
  await page.getByRole("link", { name: "Snack", exact: true }).click();
  await page.getByRole("button", { name: /Add food/ }).click();
  await page.getByPlaceholder("Search foods…").fill("chicken breast cooked");
  await page.getByRole("button", { name: /^Chicken breast \(cooked\)/ }).first().click();
  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: /Quick estimate/ }).click();
  await page.getByRole("slider").press("ArrowRight");
  await expect(page.getByLabel("Calories (kcal)")).toHaveValue("50");
  await page.getByRole("button", { name: "Save estimate" }).click();
  const snack = page.locator("[data-snack-card]");
  await expect(snack).toContainText("Estimated");
  const [before] = await readTable(page, "snacks");
  await snack.click();
  await page.getByRole("button", { name: /Edit estimate/ }).click();
  await page.getByRole("button", { name: "Remove estimate" }).click();
  await expect(snack).toBeVisible();
  const rows = await readTable(page, "snacks");
  expect(rows).toHaveLength(1);
  expect(rows[0].items).toEqual(before.items);
  expect(rows[0].kcal).toBe(before.kcal - 50);
});

test("balance keeps a complete estimate fixed and clearing foods keeps the estimate", async ({ page }) => {
  const meal = page.locator('[data-meal-card="0"]');
  await meal.click();
  await page.getByRole("button", { name: /Quick estimate/ }).click();
  await page.getByLabel("What did you eat?").fill("Carnitas torta and margarita");
  await page.getByLabel("Calories (kcal)").fill("1200");
  for (const [name, grams] of [["Protein", "45"], ["Fat", "35"], ["Carbs", "110"]]) {
    await page.getByRole("textbox", { name }).fill(grams);
  }
  await page.getByRole("button", { name: "Save estimate" }).click();
  await expect(meal).toContainText("1200 kcal");
  await meal.click();
  await page.getByRole("button", { name: /Add food/ }).click();
  await page.getByPlaceholder("Search foods…").fill("chicken breast cooked");
  await page.getByRole("button", { name: /^Chicken breast \(cooked\)/ }).first().click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog", { name: "Add food" })).not.toBeVisible();
  // The estimate supplies 45 g of the 60 g protein target.
  await expect(page.locator('[data-macro="protein"]')).toHaveAttribute("data-current", "60");
  await expect(page.getByRole("button", { name: /Edit estimate/ })).toContainText("1200 kcal");
  await page.getByRole("button", { name: "Clear", exact: true }).click();
  await page.getByRole("button", { name: "Done" }).click();
  await expect(meal).toContainText("1200 kcal");
  await expect(meal).toContainText("45P");
});
