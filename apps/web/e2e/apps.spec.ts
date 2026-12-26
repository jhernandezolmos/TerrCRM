import {test,expect} from "@playwright/test";
import {storageFor} from "./helpers.js";
test.use({storageState:storageFor("rep")});
test("a business user adds an app and an administrator reviews, opens it to everyone and blocks it",async({page,browser})=>{
  const name="Planner "+Date.now();
  await page.goto("/apps");
  await page.getByRole("link",{name:"Add app"}).click();
  await page.locator('input[aria-label="HTML file"]').setInputFiles([
    {name:"index.html",mimeType:"text/html",buffer:Buffer.from('<link rel="stylesheet" href="style.css"><div id="app"></div><script type="module" src="main.js"></script>')},
    {name:"style.css",mimeType:"text/css",buffer:Buffer.from("h1{color:rgb(1,2,3)}")},
    {name:"main.js",mimeType:"text/javascript",buffer:Buffer.from('import {html,render} from "htm/preact"; import title from "./title.js"; render(html`<h1>${title}</h1>`,document.getElementById("app"));')},
    {name:"title.js",mimeType:"text/javascript",buffer:Buffer.from('export default "Planner is running"')},
  ]);
  await page.getByLabel("Title",{exact:true}).fill(name);
  await page.getByText("Save & preview").click();
  await expect(page.frameLocator("iframe").getByRole("heading",{name:"Planner is running"})).toHaveCSS("color","rgb(1, 2, 3)",{timeout:10000});
  await expect(page.getByRole("button",{name:/publish/i})).toHaveCount(0);
  await page.getByRole("button",{name:"Send for review"}).click();
  await expect(page.getByText("is waiting for review")).toBeVisible();
  await page.goto("/admin/apps");
  await expect(page.getByRole("heading",{name:"Manage apps"})).toHaveCount(0);

  const context=await browser.newContext({storageState:storageFor("owner")}),admin=await context.newPage();
  await admin.goto("/admin/apps");
  const row=admin.getByRole("article",{name});
  await expect(row).toContainText("Waiting for review");
  if(process.env.TERR_LAYOUT_PREVIEW)await admin.screenshot({path:"test-results/manage-apps.png"});
  await row.getByRole("link",{name:"Review"}).click();
  await admin.getByRole("button",{name:"Send back"}).click();
  await admin.getByLabel("What needs to change?").fill("Please add a description");
  await admin.locator(".studio-dialog").getByRole("button",{name:"Send back"}).click();
  await expect(admin.getByText("Changes requested:")).toBeVisible();

  await page.goto("/apps");
  await expect(page.getByText("Reviewer: Please add a description").last()).toBeVisible();
  await page.getByRole("link",{name}).click();
  await page.getByRole("button",{name:"Send for review"}).click();
  await expect(page.getByText("is waiting for review")).toBeVisible();

  await admin.goto("/admin/apps");
  await row.getByRole("link",{name:"Review"}).click();
  await admin.getByRole("button",{name:"Review & publish"}).click();
  await admin.getByLabel("I reviewed").check();
  await admin.getByRole("button",{name:"Publish now"}).click();
  await expect(admin.getByRole("link",{name:"Open live app"})).toBeVisible({timeout:10000});
  await admin.goto("/admin/apps");
  await admin.getByRole("button",{name:/^Available/}).click();
  await row.getByLabel("Who can use "+name).selectOption("everyone");
  await expect(admin.getByText(name+" is available to everyone.")).toBeVisible();

  await page.goto("/apps");
  await page.getByRole("list",{name:"Available apps"}).getByRole("link",{name}).click();
  await expect(page.frameLocator("iframe").getByRole("heading",{name:"Planner is running"})).toBeVisible({timeout:10000});
  await row.getByRole("button",{name:"Block"}).click();
  await admin.locator(".studio-dialog").getByRole("button",{name:"Block"}).click();
  await expect(admin.getByText(name+" is blocked.")).toBeVisible();
  await page.reload();
  await expect(page.locator("iframe")).toHaveCount(0);
  await context.close();
});
test("the example app reads deals the person can see",async({page})=>{
  await page.goto("/pages/studio/new?template=salesDesk");
  await page.getByText("Save & preview").click();
  const f=page.frameLocator("iframe");
  await expect(f.getByRole("heading",{name:"Sales desk"})).toBeVisible({timeout:15000});
  if(process.env.TERR_LAYOUT_PREVIEW)await page.screenshot({path:"test-results/sales-desk.png"});
  await f.getByLabel("Search").fill("no such deal");
  await expect(f.getByText(/^0 of/)).toBeVisible();
});
