import { test, expect } from "@playwright/test";
import { seedEnvelope } from "./support/seed";
import { makeDay3MidWeek } from "./support/fixtures";

// Runs against the production static export via playwright.static.config.ts
// (baseURL http://localhost:<port>/my-diet/). All paths must be relative so
// they resolve under the basePath.
const TODAY = "2026-04-19";

test.describe("Static export smoke", () => {
  test("serves the app under the basePath with working navigation", async ({ page }) => {
    await page.clock.setFixedTime(new Date(`${TODAY}T10:00:00`));
    await seedEnvelope(page, makeDay3MidWeek({ today: TODAY }).tables, { gotoPath: "./" });

    await page.goto("./today/");
    await expect(page).toHaveURL(/\/my-diet\/today\//);
    await expect(page.getByText("Daily totals")).toBeVisible();

    // Client-side navigation respects the basePath.
    await page.getByRole("link", { name: "Weight" }).click();
    await expect(page).toHaveURL(/\/my-diet\/weight\//);
    await expect(page.getByRole("heading", { name: "Weight" }).first()).toBeVisible();
  });

  test("adds new built-in foods to an existing catalog and finds them in the picker", async ({
    page,
  }) => {
    await page.clock.setFixedTime(new Date(`${TODAY}T10:00:00`));
    const { tables } = makeDay3MidWeek({ today: TODAY });
    tables.foods = tables.foods.filter((food) => food.slug === "spinach-raw");
    await seedEnvelope(page, tables, { gotoPath: "./" });

    await page.goto("./today/");
    await page.getByRole("link", { name: /Meal 1/ }).click();
    await page.getByRole("button", { name: "Add food" }).click();
    const picker = page.getByRole("dialog", { name: "Add food" });
    const search = picker.getByPlaceholder("Search foods…");

    await search.fill("steamed spinach");
    await expect(picker.getByRole("button", { name: /^Spinach \(steamed\)/ })).toBeVisible();
    await search.fill("baked butternut squash");
    await expect(picker.getByRole("button", { name: /^Butternut squash \(baked\)/ })).toBeVisible();
    await search.fill("ground beef 93/7 cooked");
    await expect(picker.getByRole("button", { name: /^Ground beef 93\/7 \(cooked\)/ })).toBeVisible();
  });

  test("service worker precaches the shell; unvisited routes work offline", async ({
    page,
    context,
  }) => {
    await page.clock.setFixedTime(new Date(`${TODAY}T10:00:00`));
    await seedEnvelope(page, makeDay3MidWeek({ today: TODAY }).tables, { gotoPath: "./" });

    await page.goto("./today/");
    await expect(page.getByText("Daily totals")).toBeVisible();

    // Wait for the SW to activate and take control (skipWaiting + clients.claim).
    await page.waitForFunction(
      async () => {
        const reg = await navigator.serviceWorker?.getRegistration();
        return !!reg?.active && !!navigator.serviceWorker.controller;
      },
      null,
      { timeout: 15_000 }
    );
    // Give the install-time precache a moment to finish writing.
    await page.waitForFunction(
      async () => {
        const keys = await caches.keys();
        if (keys.length === 0) return false;
        const cache = await caches.open(keys[0]);
        return (await cache.keys()).length > 1;
      },
      null,
      { timeout: 15_000 }
    );

    await context.setOffline(true);
    // /review was never visited — offline load must come from the precache.
    await page.goto("./review/");
    await expect(page.getByRole("heading", { name: "Weekly check-in" }).first()).toBeVisible({
      timeout: 10_000,
    });
    await page.goto("./today/");
    await page.locator('[data-meal-card="1"]').click();
    await page.getByRole("button", { name: /Quick estimate/ }).click();
    await page.getByLabel("What did you eat?").fill("Dinner out");
    await page.getByRole("button", { name: "Save as pending" }).click();
    await expect(page).toHaveURL(/\/my-diet\/today\//);
    await expect(page.locator('[data-meal-card="1"]')).toContainText("Dinner out");
    await context.setOffline(false);
  });
});
