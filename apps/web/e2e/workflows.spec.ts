import { expect,test, type Page } from "@playwright/test";
import { postCommand,signInViaApi,state,storageFor } from "./helpers.js";

async function fits(page:Page){
  for(const width of [1440,768,390,320]){
    await page.setViewportSize({width,height:900});
    await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }
  await page.setViewportSize({width:1440,height:940});
}

test.describe("Workflows",()=>{
  test.use({storageState:storageFor("owner")});
  test("an admin tests without writing, explicitly activates, reviews a run, and stops the live version",async({page})=>{
    const command=async(name:string,input:object)=>{
      const response=await postCommand(page.request,name,input);
      expect(response.status(),name).toBe(200);
      return (await response.json()).result;
    };
    const add=(name:string)=>command("account.create",{name});
    const {id}=await add("W Test record");
    const count=async()=>(await command("view.query",{object:"task",criteria:{q:"Workflow Canary"}})).items.length as number;
    const button=(name:string)=>page.getByRole("button",{name,exact:true});
    await page.goto("/admin");
    await page.getByRole("link",{name:/^Workflows.*Build/}).click();
    await expect(page.getByRole("heading",{name:"Create your first workflow"})).toBeVisible();
    await fits(page);
    await page.getByRole("link",{name:/Follow up with a new account/}).click();
    await page.getByLabel("Workflow name").fill("Workflow Sandbox Demo");
    await page.getByLabel("Subject",{exact:true}).fill("Workflow Canary");
    await fits(page);
    await button("Save draft").first().click();
    await expect(page.getByText("Draft saved.")).toBeVisible();
    await button("Check workflow").click();
    await expect(page.getByText("Workflow check passed")).toBeVisible();
    await button("Test on a record").click();
    await page.getByRole("searchbox",{name:"Find test record"}).fill("W Test record");
    await page.getByRole("combobox",{name:"Test record",exact:true}).selectOption(id);
    await button("Run test").click();
    await expect(page.getByText("Test matched · No changes saved")).toBeVisible();
    expect(await count()).toBe(0);
    await fits(page);
    await button("Activate workflow").click();
    await button("Confirm activation").click();
    await expect(page.getByText("Workflow activated.")).toBeVisible();
    await add("W Triggered");
    await page.getByRole("link",{name:"Run history"}).click();
    await expect(page.locator("summary").getByText("Done")).toBeVisible({timeout:12000});
    expect(await count()).toBe(1);
    await page.locator("summary").click();
    await page.getByRole("link",{name:"Open version 1"}).click();
    await page.getByLabel("Subject",{exact:true}).fill("Different task");
    await button("Save draft").first().click();
    await expect(page.getByText(/Version 1 is live. Edits stay/)).toBeVisible();
    await button("Deactivate").click();
    await button("Confirm deactivation").click();
    await expect(page.getByText("Workflow deactivated.")).toBeVisible();
    await add("W After stop");
    expect((await command("workflow.runs",{})).items).toHaveLength(1);
  });
  test("admins can confirm a manual workflow from a record",async({page})=>{
    const created=await postCommand(page.request,"account.create",{name:"Manual Test Account"});
    const record=(await created.json()).result;
    const button=(name:string)=>page.getByRole("button",{name,exact:true});
    await page.goto("/admin/workflows");
    await page.getByRole("link",{name:/Follow up with a new account/}).click();
    await page.getByLabel("Workflow name").fill("Manual Account Follow Up");
    await page.getByRole("combobox",{name:"Trigger",exact:true}).selectOption("manual");
    await page.getByLabel("Subject",{exact:true}).fill("Manual follow up check");
    await button("Save draft").first().click();
    await button("Check workflow").click();
    await button("Activate workflow").click();
    await button("Confirm activation").click();
    await expect(page.getByText("Workflow activated.")).toBeVisible();
    await page.goto("/accounts/"+record.id);
    await button("Run workflow").click();
    await expect(page.getByText(/This can change live records/)).toBeVisible();
    await button("Cancel").click();
    await fits(page);
    await button("Run workflow").click();
    await button("Confirm run").click();
    await expect(page.getByText(/Workflow queued for Manual Test Account/)).toBeVisible();
    await page.getByRole("link",{name:"View runs"}).click();
    await expect.poll(async()=>{
      const res=await postCommand(page.request,"view.query",{object:"task",criteria:{q:"Manual follow up check"}});
      return (await res.json()).result.items.length;
    },{timeout:12000}).toBe(1);
  });
});

test.describe("Business users",()=>{
  test.use({storageState:storageFor("rep")});
  test("workflow administration is unavailable from the UI and command API",async({page})=>{
    // The shell sign-out test can invalidate the saved rep session.
    if((await page.request.get("/auth/session")).status()===401)await signInViaApi(page.request,state().rep);
    await page.goto("/admin/workflows/new");
    await expect(page.getByRole("heading",{name:"Page not found"})).toBeVisible();
    expect((await postCommand(page.request,"workflow.list",{})).status()).toBe(403);
  });
});
