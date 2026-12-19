import { expect,test } from "@playwright/test";
import { postCommand,storageFor } from "./helpers.js";

test.describe("Inbound integrations",()=>{
  test.use({storageState:storageFor("owner")});
  test("sample rolls back and only a confirmed upload writes",async({page})=>{
    const button=(name:string)=>page.getByRole("button",{name,exact:true});
    const count=async()=>{
      const result=await postCommand(page.request,"view.query",{object:"account",criteria:{q:"Integration Check Alpha"}});
      return (await result.json()).result.items.length;
    };
    await page.goto("/admin/integrations/new");
    await page.getByLabel("Integration name").fill("Synthetic inbound");
    const file="external_id,name\nsource1,Integration Check Alpha\n";
    await page.getByLabel("CSV content").fill(file);
    await button("Read columns").click();
    await expect(page.getByLabel("Map name")).toHaveValue("name");
    for(const width of [1440,390,320]){
      await page.setViewportSize({width,height:900});
      await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    await button("Save draft").click();
    await button("Test sample").click();
    await button("Activate integration").click();
    await button("Confirm activate").click();
    await expect(button("Pause integration")).toBeVisible();
    expect(await count()).toBe(0);
    await page.getByLabel("CSV content").fill(file);
    await button("Run now").click();
    await button("Confirm upload").click();
    await expect(page.getByText("Done",{exact:true})).toBeVisible();
    expect(await count()).toBe(1);
    await button("Pause integration").click();
    await button("Confirm pause").click();
    await expect(page.getByText("Paused",{exact:true})).toBeVisible();
  });
});
test.describe("Restricted integration access",()=>{
  test.use({storageState:storageFor("rep")});
  test("a business user cannot manage integrations",async({page})=>{
    await page.goto("/admin/integrations/new");
    await expect(page.getByRole("heading",{name:"Page not found"})).toBeVisible();
    expect((await postCommand(page.request,"integration.list",{})).status()).toBe(403);
  });
});
