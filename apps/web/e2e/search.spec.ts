import { expect, test } from "@playwright/test";
import { postCommand, storageFor } from "./helpers.js";

test.use({ storageState: storageFor("owner") });

test("keyboard search navigates CRM sections, shortcuts and live results", async ({ page }) => {
  const account = await postCommand(page.request, "account.create", { name: "Daybreak Marina" });
  expect(account.ok()).toBe(true);
  await page.goto("/");
  const trigger = page.getByRole("button", { name: "Search CRM" });
  await trigger.focus();
  await page.keyboard.press("Control+k");
  const modal = page.getByRole("dialog", { name: "Search CRM" });
  const input = modal.getByRole("searchbox");
  const active = modal.getByRole("option", { selected: true });
  await expect(input).toBeFocused();
  await expect(active).toContainText("Home");
  await input.press("ArrowDown");
  await expect(active).toContainText("Accounts");
  await input.press("ArrowUp");
  await expect(active).toContainText("Home");
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(input).toBeInViewport({ ratio: 1 });
    await expect.poll(() => modal.evaluate(el => el.scrollWidth - el.clientWidth)).toBe(0);
    if (process.env.TERR_LAYOUT_PREVIEW) await page.screenshot({path:test.info().outputPath("search-"+width+".png")});
  }
  await input.fill("dEAl");
  await expect(active).toContainText("Deals");
  await input.press("ArrowDown");
  await expect(active).toContainText("New deal");
  await input.press("Escape");
  await expect(modal).toBeHidden();
  await expect(trigger).toBeFocused();
  await trigger.click();
  await expect(input).toHaveValue("");
  await input.fill("Daybreak");
  await expect(active).toContainText("Daybreak Marina");
  await input.fill("NoSuchMarina");
  await input.press("Enter");
  await expect(modal.getByRole("status")).toContainText("No matches");
  await expect(page).toHaveURL(/\/$/);
  await input.fill("Daybreak");
  await expect(active).toContainText("Daybreak Marina");
  await input.press("Enter");
  await expect(page.getByRole("heading", { name: "Daybreak Marina" })).toBeVisible();
  await trigger.click();
  await input.fill("new account");
  await input.press("Enter");
  await expect(page).toHaveURL(/\/accounts\/new$/);
});

test("restricted navigation stays usable when record search fails", async ({ page }) => {
  await page.route("**/me", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), permissions: ["contact:read:own"] } });
  });
  await page.route("**/api/commands/search.global", route => route.fulfill({ status: 500, json: { error: "server" } }));
  await page.goto("/");
  await page.getByRole("button", { name: "Search CRM" }).click();
  const dialog = page.getByRole("dialog", { name: "Search CRM" });
  await expect(dialog.getByRole("option", { name: /New |Accounts|Deals|Pipeline|Admin/ })).toHaveCount(0);
  const input = dialog.getByRole("searchbox");
  await input.fill("Contact");
  await expect(dialog.getByRole("alert")).toContainText("Couldn’t search records");
  await input.press("Enter");
  await expect(page).toHaveURL(/\/contacts$/);
});
