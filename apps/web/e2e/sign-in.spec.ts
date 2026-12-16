import { randomBytes } from "node:crypto";
import { expect, test } from "@playwright/test";
import { state, totpNow } from "./helpers.js";

test.use({ storageState: { cookies: [], origins: [] }, trace: "off", screenshot: "off" });

test("activate, enroll, choose workspace and return with a recovery code", async ({ page }) => {
  const password = randomBytes(24).toString("base64url");
  const signIn = async () => {
    await page.getByLabel("Email").fill("new@example.test");
    await page.getByLabel("Password", { exact: true }).fill(password);
    await page.getByRole("button", { name: "Sign in", exact: true }).click();
  };
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/");
  await page.getByText("Accept an invitation").click();
  await page.getByLabel("Invitation code").fill(state().invite);
  await page.getByLabel("New password").fill(password);
  await page.getByText("Set password", { exact: true }).click();
  await signIn();
  await page.getByText("Show setup key").click();
  const key = await page.locator(".setup-key").innerText();
  await page.getByLabel("Authenticator code").fill(totpNow(key));
  await page.getByRole("button", { name: "Verify" }).click();
  const recovery = await page.locator(".recovery-list code").first().innerText();
  await page.getByText("I’ve saved my codes").click();
  await page.getByRole("button", { name: state().tenant.name }).click();
  await expect(page.getByRole("heading", { name: state().tenant.name })).toBeVisible();
  await page.getByRole("button", { name: "Account: New Member" }).click();
  const other = await page.context().newPage();
  await other.goto("/accounts");
  await expect(other.getByRole("heading", { name: "Accounts", exact: true })).toBeVisible();
  const old = (await page.request.get("/me")).json();
  const {userId,tenantId} = await old as {userId:string;tenantId:string};
  await page.getByRole("button", { name: "Switch to Second Workspace" }).click();
  for (const tab of [page, other]) {
    await expect(tab.getByRole("heading", {name:"Second Workspace"})).toBeVisible();
    await expect(tab.getByText(state().tenant.name, {exact:true})).toHaveCount(0);
  }
  const stale = await page.request.post("/api/commands/account.create", {
    headers:{origin:state().origin,"x-terr-context":userId+":"+tenantId},data:{name:"Stale tab"},
  });
  expect(stale.status()).toBe(409);
  expect(await stale.json()).toMatchObject({error:"context_changed"});
  await page.getByRole("button", { name: "Account: New Member" }).click();
  await page.getByText("Sign out", { exact: true }).click();
  await expect(other.getByRole("heading", {name:"Sign in"})).toBeVisible();
  await other.close();
  await signIn();
  await page.getByText("Use a recovery code").click();
  await page.getByLabel("Recovery code", { exact: true }).fill(recovery);
  await page.getByRole("button", { name: "Verify" }).click();
  await expect(page.getByRole("button", { name: state().tenant.name })).toBeVisible();
});
