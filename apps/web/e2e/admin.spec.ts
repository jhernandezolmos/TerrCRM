import {test,expect} from "@playwright/test";
import {state,storageFor} from "./helpers.js";
test.use({storageState:storageFor("owner"),trace:"off",screenshot:"off"});
test("update workspace settings and invite a member",async({page,browser})=>{
  await page.goto("/admin");
  await page.getByLabel("Currency").fill("EUR");
  await page.getByText("Save settings").click();
  await expect(page.getByText("Settings saved.")).toBeVisible();
  await page.getByRole("link",{name:"Members",exact:true}).click();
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

test("admin navigation separates schema from business records",async({page})=>{
  await page.goto("/");
  const nav = page.getByRole("navigation",{name:"Workspace sections"});
  await expect(nav.getByText(/^(Objects|Connections)$/)).toHaveCount(0);
  await page.getByRole("link",{name:"Admin",exact:true}).click();
  const admin = page.getByRole("navigation",{name:"Administration"});
  await expect(admin.getByText("Accounts")).toHaveCount(0);
  await admin.getByText("Connections").click();
  await expect(page.getByText("Enable MCP connections")).toBeVisible();
  await admin.getByText("Objects").click();
  await page.getByText("New object",{exact:true}).click();
  await page.getByLabel("Display label").fill("Venues");
  await page.getByLabel("API name",{exact:true}).fill("venue");
  await page.getByText("Create object",{exact:true}).click();
  await page.getByText("New field",{exact:true}).click();
  await page.getByLabel("Display label").fill("Court count");
  await page.getByLabel("API name",{exact:true}).fill("court_count");
  await page.getByLabel("Field type").selectOption("number");
  await page.getByText("Create field",{exact:true}).click();
  await expect(page.getByText("Court count",{exact:true})).toBeVisible();
  await page.getByText("View records in CRM").click();
  await expect(page).toHaveURL(/\/objects\/venue$/);
  await expect(nav).toBeVisible();
});

test("business users keep personal revocation without admin routes",async({browser})=>{
  const page=await browser.newPage({storageState:storageFor("rep")});
  await page.goto("/");
  await expect(page.getByRole("navigation",{name:"Workspace sections"})).toBeVisible();
  await expect(page.getByRole("link",{name:"Admin",exact:true})).toHaveCount(0);
  for (const route of ["/admin","/admin/objects","/admin/members","/admin/connections"]) {
    await page.goto(route);
    await expect(page.getByRole("heading",{name:"Page not found"})).toBeVisible();
  }
  await page.getByRole("button",{name:/^Account:/}).click();
  await page.getByText("My connections",{exact:true}).click();
  await expect(page.getByRole("heading",{name:"My connections"})).toBeVisible();
  await expect(page.getByText("Enable MCP connections")).toHaveCount(0);
  await page.close();
});
