import jsQR from "jsqr";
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
  await page.getByText("Show QR code").click();
  const qr = page.getByRole("img", { name: "Authenticator setup QR code" });
  await expect(qr).toBeVisible();
  for (const width of [320, 768, 1440, 390]) {
    await page.setViewportSize({ width, height: 844 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    const box = await qr.boundingBox();
    expect(box?.width).toBe(box?.height);
  }
  const pixels = await qr.evaluate((node: HTMLCanvasElement) => {
    const { width, height } = node;
    return Array.from(node.getContext("2d")!.getImageData(0, 0, width, height).data);
  });
  const side = Math.sqrt(pixels.length / 4);
  const decoded = jsQR(new Uint8ClampedArray(pixels), side, side);
  if (!decoded) throw new Error("Cannot scan the authenticator QR code");
  const uri = new URL(decoded.data);
  expect(uri.protocol).toBe("otpauth:");
  expect(uri.hostname).toBe("totp");
  await page.getByText("Can’t scan? Use a setup key").click();
  const key = await page.locator(".setup-key").innerText();
  const scanned = uri.searchParams.get("secret");
  if (!scanned || scanned !== key) throw new Error("Manual and scanned setup keys differ");
  await page.getByLabel("Authenticator code").fill(totpNow(scanned));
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
