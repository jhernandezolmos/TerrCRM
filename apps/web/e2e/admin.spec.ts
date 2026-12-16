import {test,expect} from "@playwright/test";
import {state,storageFor} from "./helpers.js";
test.use({storageState:storageFor("owner"),trace:"off",screenshot:"off"});
test("update workspace settings and invite a member",async({page,browser})=>{
  await page.goto("/admin");
  await page.getByLabel("Currency").fill("EUR");
  await page.getByText("Save settings").click();
  await expect(page.getByText("Settings saved.")).toBeVisible();
  await page.getByLabel("Display name").fill("Guest");
  await page.getByLabel("Email").fill("guest@example.test");
  await page.getByRole("combobox",{name:"Role",exact:true}).first().selectOption("sales_rep");
  await page.getByText("Add member").click();
  const link=await page.locator(".setup-key").innerText();
  await page.getByText("Done",{exact:true}).click();
  const guest=await browser.newPage({storageState:{cookies:[],origins:[]}});
  await guest.goto(link);
  await expect(guest.getByLabel("Invitation code")).toBeVisible();
  expect(await guest.getByLabel("Invitation code").inputValue().then(v=>v.length>0)).toBe(true);
  await guest.close();
});
test("grant and revoke a record share",async({page})=>{
  await page.goto("/accounts");
  await page.getByText("Sample Reject",{exact:true}).click();
  await page.getByText("Share record").click();
  await page.getByLabel("Person or team").selectOption("user:"+state().rep.userId);
  await page.getByText("Grant access").click();
  await page.getByText("Revoke",{exact:true}).click();
  await expect(page.getByText("Revoke",{exact:true})).toHaveCount(0);
});
