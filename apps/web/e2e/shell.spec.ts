import { expect, test, type Page } from "@playwright/test";
import { state, storageFor } from "./helpers.js";

/** Fails the test on any browser console error (CSP violations show up here too). */
function watchConsole(page: Page): string[] {
  const errors: string[] = [];
  page.on("console", (m) => {
    if (m.type() === "error") errors.push(m.text());
  });
  page.on("pageerror", (e) => errors.push(e.message));
  return errors;
}

test.describe("signed out", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("the app sends you to sign-in and shows no workspace data", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveURL(/\/sign-in$/);
    await expect(page.getByRole("heading", { name: "Sign in" })).toBeVisible();
    await expect(page.getByText(state().tenant.name)).toHaveCount(0);
  });

  test("a deep link keeps where you were going", async ({ page }) => {
    await page.goto("/somewhere/deep?x=1");
    await expect(page).toHaveURL(/\/sign-in\?next=%2Fsomewhere%2Fdeep%3Fx%3D1$/);
  });
});

test.describe("signed in", () => {
  test.use({ storageState: storageFor("owner") });

  test("the shell shows the workspace, the person and the top navigation", async ({ page }) => {
    const errors = watchConsole(page);
    const s = state();
    const res = await page.goto("/");
    expect(res?.headers()["content-security-policy"]).toContain("script-src 'self'");
    await expect(page.getByRole("link", { name: `Terr: ${s.tenant.name} home` })).toBeVisible();
    const nav = page.getByRole("navigation", { name: "Workspace sections" });
    await expect(nav.getByRole("link", { name: "Home" })).toHaveAttribute("aria-current", "page");
    await expect(page.getByRole("heading", { level: 1, name: s.tenant.name })).toBeVisible();
    await expect(page.getByText(`Signed in as ${s.owner.name}, owner.`)).toBeVisible();
    expect(errors).toEqual([]);
  });

  test("an unknown address inside the app says so", async ({ page }) => {
    await page.goto("/no/such/page");
    await expect(page.getByRole("heading", { name: "Page not found" })).toBeVisible();
    await page.getByRole("link", { name: "Go to Home" }).click();
    await expect(page).toHaveURL(/\/$/);
  });

  test("the account menu opens, closes with Escape and returns focus", async ({ page }) => {
    await page.goto("/");
    const trigger = page.getByRole("button", { name: `Account: ${state().owner.name}` });
    await trigger.click();
    await expect(page.getByRole("group", { name: "Account" })).toBeVisible();
    await expect(trigger).toHaveAttribute("aria-expanded", "true");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("group", { name: "Account" })).toBeHidden();
    await expect(trigger).toBeFocused();
  });

  test("api paths never fall back to the app", async ({ request }) => {
    const res = await request.get("/api/nothing-here", { headers: { accept: "text/html" } });
    expect(res.status()).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
  });

  for (const [w, h] of [
    [390, 844],
    [768, 1024],
    [1440, 900],
  ] as const) {
    test(`no sideways scrolling at ${w}px`, async ({ page }) => {
      await page.setViewportSize({ width: w, height: h });
      await page.goto("/");
      await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow).toBeLessThanOrEqual(0);
    });
  }
});

test.describe("signing out", () => {
  test.use({ storageState: storageFor("rep") });

  test("ends the session and returns to sign-in", async ({ page }) => {
    await page.goto("/");
    await page.getByRole("button", { name: `Account: ${state().rep.name}` }).click();
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL(/\/sign-in$/);
    expect((await page.request.get("/auth/session")).status()).toBe(401);
    await page.goto("/");
    await expect(page).toHaveURL(/\/sign-in$/);
  });
});
