import { expect, test, type Page } from "@playwright/test";
import { postCommand, storageFor } from "./helpers.js";

test.use({ storageState: storageFor("owner") });

async function checkWidths(page: Page, view: string) {
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (process.env.TERR_LAYOUT_PREVIEW) await page.screenshot({path:test.info().outputPath(view+"-"+width+".png")});
  }
}

test("pipeline counts include all cards and Home summaries are opt-in", async ({ page }) => {
  async function create(name: string, input: object) {
    const response = await postCommand(page.request, name, input);
    expect(response.ok(), name).toBe(true);
    return (await response.json()).result.id as string;
  }
  const pipeline_id = await create("pipeline.create", { api_name: "services", label: { en: "Services" } });
  for (const [position, label] of ["Scoping", "Negotiation"].entries()) {
    await create("pipeline.add_stage", { pipeline_id, api_name: label.toLowerCase(), label: { en: label }, position, probability: 20, kind: "open" });
  }
  const account_id = await create("account.create", { name: "Dovetail Services" });
  for (const [name, amount, currency] of [
    ["Fitting", "750.05", "EUR"], ["Delivery", "250.05", "EUR"], ["Inspection", "42", "USD"], ["Warranty"],
  ] as const) {
    await create("deal.create", { account_id, pipeline_id, name, amount, currency });
  }
  // Ask the real list command for smaller pages to exercise the boundary without a large seed.
  await page.route("**/api/commands/deal.list", route => route.continue({
    postData: JSON.stringify({ ...route.request().postDataJSON(), limit: 2 }),
  }));
  await page.goto("/deals?board=" + pipeline_id);
  const first = page.getByRole("region", { name: "Scoping", exact: true });
  const second = page.getByRole("region", { name: "Negotiation", exact: true });
  await expect(first.getByText("4 deals")).toBeVisible();
  await expect(first.getByRole("article")).toHaveCount(2);
  await expect(first.getByText("1,000.10 EUR")).toBeVisible();
  await expect(first.getByText("1 without an amount")).toBeVisible();
  await expect(second.getByText("0 deals")).toBeVisible();
  await first.getByRole("button", { name: "Next deals" }).click();
  await expect(first.getByRole("link", { name: "Inspection" })).toBeVisible();
  await expect(first.getByText("4 deals")).toBeVisible();
  await first.getByLabel("Stage for Inspection").selectOption({ label: "Negotiation" });
  await first.getByRole("button", { name: "Move deal" }).click();
  await expect(first.getByText("3 deals")).toBeVisible();
  await expect(second.getByText("1 deal", { exact: true })).toBeVisible();
  await expect(second.locator(".stage-summary").getByText("42.00 USD")).toBeVisible();
  // Align the first cards even when only one header needs an extra line for unpriced deals.
  await expect(first.getByRole("article")).toHaveCount(1);
  await expect(second.getByRole("article")).toHaveCount(1);
  expect((await first.getByRole("article").boundingBox())?.y).toBe((await second.getByRole("article").boundingBox())?.y);
  await checkWidths(page, "board");
  await page.getByRole("link", { name: "New deal", exact: true }).click();
  await expect(page.getByRole("combobox", { name: "Pipeline", exact: true })).toHaveValue(pipeline_id);
  await page.getByRole("button", { name: "Cancel" }).click();
  await expect(page).toHaveURL("/deals?board=" + pipeline_id);

  await create("activity.create", { type: "note", subject: "Dovetail visit", occurred_at: "2070-01-03T12:00:00Z" });
  await page.goto("/");
  const summary = page.getByRole("heading", { name: "Pipeline summary" });
  await expect(summary).toHaveCount(0);
  async function toggle() {
    await page.getByRole("button", { name: "Customize" }).click();
    for (const name of ["Pipeline summary", "Recent activity"]) await page.getByRole("checkbox", { name }).click();
    await page.getByRole("button", { name: "Save dashboard" }).click();
    await expect(page.getByRole("heading", { name: "Customize Home" })).toHaveCount(0);
  }
  await toggle();
  await page.reload();
  await expect(summary).toBeVisible();
  await page.getByRole("combobox", { name: "Pipeline", exact: true }).selectOption(pipeline_id);
  await expect(first.getByText("1,000.10 EUR")).toBeVisible();
  await expect(second.getByText("42.00 USD")).toBeVisible();
  await expect(page.getByRole("link", { name: "Open board" })).toHaveAttribute("href", "/deals?board=" + pipeline_id);
  await expect(page.getByRole("region", { name: "Recent activity" }).getByText("Dovetail visit")).toBeVisible();
  await checkWidths(page, "summary");
  await toggle();
  await expect(summary).toHaveCount(0);
});
