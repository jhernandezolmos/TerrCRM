import { expect, test, type Page } from "@playwright/test";
import { postCommand, state, storageFor } from "./helpers.js";

test.use({ storageState: storageFor("owner") });

async function checkWidths(page: Page, view: string) {
  for (const width of [1440, 768, 390, 320]) {
    await page.setViewportSize({ width, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if (process.env.TERR_LAYOUT_PREVIEW) await page.screenshot({path:test.info().outputPath(view+"-"+width+".png")});
  }
}

test("filter tasks across dates and assignees, complete and reopen from the list", async ({ page }) => {
  const subject = "Review fleet estimate";
  const assigned = await postCommand(page.request, "task.create", {
    subject, due_date: "2001-02-03", assignee_id: state().rep.userId,
  });
  expect(assigned.ok()).toBe(true);
  await page.goto("/");
  await page.getByRole("link", { name: "View tasks" }).click();
  const list = page.getByRole("region", { name: "Task list" });
  await list.getByRole("button", { name: "Overdue" }).click();
  await expect(list.getByText("No tasks in this view.")).toBeVisible();
  await list.getByLabel("Task scope").selectOption("all");
  await expect(list.getByRole("link", { name: subject })).toBeVisible();
  await list.getByLabel("Task scope").selectOption("mine");
  await list.getByRole("button", { name: "Due today" }).click();
  await page.getByRole("button", { name: "New task" }).click();
  await page.getByLabel("Subject", { exact: true }).fill("Check supply order");
  await page.getByLabel("Priority").selectOption("high");
  await page.getByRole("button", { name: "Create task" }).click();
  const task = list.getByRole("link", { name: "Check supply order" });
  await expect(task).toBeVisible();
  await expect(list.getByText("High priority").first()).toBeVisible();
  await checkWidths(page, "tasks");
  await list.getByRole("button", { name: "Complete Check supply order" }).click();
  await expect(task).toHaveCount(0);
  await list.getByRole("button", { name: "Completed", exact: true }).click();
  await task.click();
  await page.getByRole("link", { name: /Back to tasks/ }).click();
  await expect(list.getByRole("button", { name: "Completed", exact: true })).toHaveAttribute("aria-pressed", "true");
  await list.getByRole("button", { name: "Reopen Check supply order" }).click();
  await expect(task).toHaveCount(0);
  await list.getByRole("button", { name: "Open", exact: true }).click();
  await expect(task).toBeVisible();
});

test("search the notes log, edit a note and filter logged calls", async ({ page }) => {
  await page.goto("/calendar");
  const nav = page.getByRole("navigation", { name: "Work views" });
  await nav.getByRole("link", { name: "Notes" }).click();
  await page.getByRole("button", { name: "New note" }).click();
  await page.getByLabel("Subject", { exact: true }).fill("Harbor visit");
  await page.getByRole("textbox", { name: "Notes", exact: true }).fill("Meet at the boathouse");
  await page.getByRole("button", { name: "Save activity" }).click();
  await expect(page.getByText("Meet at the boathouse")).toBeVisible();
  const search = page.getByRole("searchbox", { name: "Search notes" });
  await search.fill("nowhere");
  await expect(page.getByText("No notes in this view.")).toBeVisible();
  await search.fill("boathouse");
  await page.getByRole("link", { name: "Harbor visit" }).click();
  await page.getByRole("button", { name: "Edit details" }).click();
  await page.getByLabel("Subject", { exact: true }).fill("Harbor visit updated");
  await page.getByRole("button", { name: "Save changes" }).click();
  await expect(page.getByRole("heading", { name: "Harbor visit updated" })).toBeVisible();
  await page.getByRole("link", { name: /Back to notes/ }).click();
  await expect(search).toHaveValue("boathouse");
  await expect(page.getByRole("link", { name: "Harbor visit updated" })).toBeVisible();
  await nav.getByRole("link", { name: "Calls" }).click();
  await page.getByRole("button", { name: "Log call" }).click();
  await page.getByLabel("Subject", { exact: true }).fill("Confirm delivery");
  await page.getByRole("combobox", { name: "Direction", exact: true }).selectOption("outbound");
  await page.getByLabel("Duration in minutes").fill("12");
  await page.getByRole("button", { name: "Save activity" }).click();
  await expect(page.getByText("12 min", { exact: true })).toBeVisible();
  const direction = page.getByLabel("Call direction");
  await direction.selectOption("inbound");
  await expect(page.getByRole("link", { name: "Confirm delivery" })).toHaveCount(0);
  await direction.selectOption("outbound");
  await expect(page.getByRole("link", { name: "Confirm delivery" })).toBeVisible();
  await checkWidths(page, "calls");
  await page.keyboard.press("Control+k");
  const input = page.getByRole("dialog", { name: "Search CRM" }).getByRole("searchbox");
  await input.fill("Meetings");
  await input.press("Enter");
  await expect(page.getByRole("heading", { name: "Meetings", exact: true })).toBeVisible();
  await expect(page.getByRole("link", { name: "Confirm delivery" })).toHaveCount(0);
});

test("daily work links and creation controls follow read and create permissions", async ({ page }) => {
  await page.route("**/me", async route => {
    const response = await route.fetch();
    await route.fulfill({ response, json: { ...await response.json(), permissions: ["activity:read:own"] } });
  });
  await page.goto("/calendar/notes");
  const nav = page.getByRole("navigation", { name: "Work views" });
  await expect(nav.getByRole("link", { name: "Notes" })).toHaveAttribute("aria-current", "page");
  await expect(nav.getByRole("link", { name: "Tasks" })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "New note" })).toHaveCount(0);
  await page.getByRole("button", { name: "Search CRM" }).click();
  await expect(page.getByRole("option", { name: "Tasks" })).toHaveCount(0);
  await page.goto("/calendar/tasks");
  await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
});
