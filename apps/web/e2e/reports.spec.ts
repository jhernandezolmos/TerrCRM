import { expect,test } from "@playwright/test";
import { postCommand,storageFor } from "./helpers.js";
test.use({storageState:storageFor("owner")});

test("preview a filtered report, reorder and edit private Home cards, then unpin them",async({page})=>{
  for(const [name,industry,employee_count] of [["Orchard A","Sport",22],["Orchard B","Sport",15],["Orchard C","Leisure",10]]){
    expect((await postCommand(page.request,"account.create",{name,industry,employee_count})).ok()).toBe(true);
  }
  const response=await postCommand(page.request,"view.save",{object:"account",name:"Orchard accounts",criteria:{q:"Orchard"}});
  expect(response.ok()).toBe(true);
  const {result:view}=await response.json();
  await page.goto("/reports");
  const select=(name:string,value:string)=>page.getByRole("combobox",{name,exact:true}).selectOption(value);
  const preview=page.getByRole("region",{name:"Report preview"});
  await page.getByLabel("Report name").fill("Staff by sector");
  await select("Object","account");
  await select("Saved view",view.id);
  await select("Group by","industry");
  await select("Measure","employee_count");
  await expect(preview.getByText("37",{exact:true})).toBeVisible();
  for(const width of [1440,390,320]){
    await page.setViewportSize({width,height:920});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.getByText("Pin to Home").click();
  const staff=page.getByRole("article",{name:"Staff by sector"});
  await expect(staff.getByText("37",{exact:true})).toBeVisible();
  await staff.getByRole("link",{name:/Open saved view/}).click();
  await expect(page.getByRole("link",{name:"Orchard A"})).toBeVisible();
  await page.goto("/reports");
  await page.getByLabel("Report name").fill("New accounts");
  await select("Object","account");
  await select("Group by","created_at");
  await select("Period","year");
  await select("Display","table");
  await page.getByText("Pin to Home").click();
  await expect(page.getByRole("article",{name:"New accounts"})).toBeVisible();
  await page.getByRole("button",{name:"Customize"}).click();
  await page.getByRole("button",{name:"Move New accounts up"}).click();
  await page.getByRole("checkbox",{name:"Pending approvals"}).uncheck();
  await page.getByRole("button",{name:"Save dashboard"}).click();
  await expect(page.getByRole("heading",{name:"Customize Home"})).toHaveCount(0);
  await page.reload();
  await expect(page.locator(".report-grid article").first()).toHaveAttribute("aria-label","New accounts");
  await expect(staff.getByText("Sport")).toBeVisible();
  await expect(page.getByRole("heading",{name:"Pending approvals"})).toHaveCount(0);
  for(const width of [320,390,1440]){
    await page.setViewportSize({width,height:920});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await staff.getByRole("link",{name:"Edit Staff by sector"}).click();
  await select("Display","table");
  await expect(preview.getByRole("cell",{name:"37"})).toBeVisible();
  await page.getByRole("button",{name:"Save report",exact:true}).click();
  await expect(staff.getByRole("cell",{name:"37"})).toBeVisible();
  await page.getByRole("button",{name:"Customize"}).click();
  await page.getByRole("checkbox",{name:"Pending approvals"}).check();
  await page.getByRole("button",{name:"Unpin New accounts"}).click();
  await page.getByRole("button",{name:"Unpin Staff by sector"}).click();
  await page.getByRole("button",{name:"Save dashboard"}).click();
  await expect(page.getByRole("heading",{name:"Pending approvals"})).toBeVisible();
  await expect(staff).toHaveCount(0);
});
