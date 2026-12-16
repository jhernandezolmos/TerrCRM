import { expect, test } from "@playwright/test";
import { state, storageFor } from "./helpers.js";

test.use({ storageState: storageFor("owner") });

test("lists, finds and filters live accounts with URL state", async ({ page }) => {
  for (const name of ["River Zeta", "River Alpha"]) {
    const res = await page.request.post("/api/commands/account.create", { headers: { origin: state().origin }, data: { name } });
    expect(res.ok()).toBe(true);
  }
  await page.goto("/");
  await page.getByRole("link", { name: "Accounts", exact: true }).click();
  await page.getByLabel("Show records").selectOption("mine");
  await expect(page.getByText("River Zeta")).toBeVisible();
  await page.getByLabel("Search records").fill("River");
  await page.getByRole("button", { name: "Search" }).click();
  await page.getByLabel("Sort this page").selectOption("asc");
  await page.reload();
  await expect(page.locator("tbody tr").first()).toContainText("River Alpha");
  await page.getByLabel("Search records").fill("nonexistent");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page.getByText("No matches")).toBeVisible();
});
