import {test,expect} from "@playwright/test";
import {storageFor} from "./helpers.js";
test.use({storageState:storageFor("owner"),trace:"off",screenshot:"off"});
test("show a new token once, narrow it and revoke",async({page})=>{
  await page.goto("/connections");
  await page.getByLabel("Token label").fill("Test connector");
  await page.getByLabel("Record scope").selectOption("team");
  await page.getByText("Create token").click();
  await page.getByText("Done",{exact:true}).click();
  await expect(page.locator(".setup-key")).toHaveCount(0);
  await page.locator("article").getByLabel("Record scope").selectOption("own");
  await page.getByText("Narrow access").click();
  await expect(page.getByText(/read · own · Active/)).toBeVisible();
  await page.getByText("Revoke",{exact:true}).click();
  await page.getByText("Confirm revoke").click();
  await expect(page.getByText(/read · own · Inactive/)).toBeVisible();
});
