import { expect,test,type Page } from "@playwright/test";
import { catalog } from "../src/pages/studio/catalog.js";
import { postCommand,storageFor } from "./helpers.js";

test.use({storageState:storageFor("owner")});

async function widths(page:Page,name:string) {
  for(const width of [1440,768,390,320]){
    await page.setViewportSize({width,height:940});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if(process.env.TERR_LAYOUT_PREVIEW)await page.screenshot({path:test.info().outputPath(name+"-"+width+".png")});
  }
  await page.setViewportSize({width:1280,height:800});
}

test("all starters validate and the gallery has searchable, downloadable source",async({page})=>{
  for(const draft of Object.values(catalog)){
    const response=await postCommand(page.request,"page.validate",{html:draft.html,kind:draft.manifest.kind,manifest:draft.manifest});
    expect(response.ok(),draft.title).toBe(true);
    expect((await response.json()).result,draft.title).toMatchObject({valid:true,errors:[]});
  }
  await page.goto("/pages");
  await page.getByRole("link",{name:"New from template"}).click();
  await expect(page.getByRole("article")).toHaveCount(Object.keys(catalog).length);
  await widths(page,"templates");
  const filters=page.getByRole("group",{name:"Template type"});
  await filters.getByRole("button",{name:/Widgets/}).click();
  await expect(page.getByRole("article")).toHaveCount(3);
  const search=page.getByRole("searchbox",{name:"Search templates"});
  await search.fill("agenda");
  await page.getByRole("button",{name:"Clear filters"}).click();
  await search.fill("sales overview");
  const card=page.getByRole("article",{name:"Sales overview"});
  await card.getByRole("button",{name:"View HTML"}).click();
  const dialog=page.getByRole("dialog",{name:"View HTML"});
  await expect(dialog.getByLabel("HTML source")).toHaveValue(/data-terr-object="deal"/);
  const downloaded=page.waitForEvent("download");
  await dialog.getByRole("button",{name:"Download HTML"}).click();
  expect((await downloaded).suggestedFilename()).toBe("sales-overview.html");
  await dialog.getByRole("button",{name:"Copy HTML"}).click();
  await expect(dialog.getByRole("status")).toContainText(/HTML copied|HTML selected/);
  await page.keyboard.press("Escape");
  await card.getByRole("link",{name:"Use template"}).click();
  await expect(page.getByRole("heading",{name:"Page layout"})).toBeVisible();
  await widths(page,"layout");
  await page.getByRole("button",{name:"Save & preview"}).click();
  const preview=page.frameLocator("iframe");
  await expect(preview.getByRole("heading",{name:"Deal pipeline"})).toBeVisible();
  await expect(preview.locator(".figures strong")).toHaveText([/^\d+\+?$/,/^\d+\+?$/,/^\d+\+?$/]);
  await expect(preview.locator("section.t-card")).toContainText(/No visible records yet|Name/);
  await page.goto("/admin/pages/new?template=sales");
  await expect(page.getByLabel("Slug")).toHaveValue("sales-overview-2");
});

test("edit connected blocks, publish, and inspect live HTML independently from the next private draft",async({page})=>{
  const account=await postCommand(page.request,"account.create",{name:"Aster Marine",industry:"Marine"});
  expect(account.ok()).toBe(true);
  await page.goto("/admin/pages/new?template=blank");
  const button=(name:string)=>page.getByRole("button",{name,exact:true});
  const dialog=page.getByRole("dialog");
  await page.getByLabel("Title",{exact:true}).fill("Service overview");
  await button("Add heading").click();
  await dialog.getByLabel("Heading content").fill("Our partners");
  await button("Add block").click();
  await button("Add table").click();
  await dialog.getByRole("combobox",{name:"Object",exact:true}).selectOption("account");
  await dialog.getByLabel("Block title").fill("Companies");
  await dialog.getByRole("checkbox",{name:"Industry",exact:true}).check();
  await dialog.getByRole("checkbox",{name:"Name",exact:true}).check();
  await button("Move Name earlier").click();
  await dialog.getByLabel("Rows per load").selectOption("100");
  await button("Add block").click();
  await button("Add record count").click();
  await dialog.getByRole("combobox",{name:"Object",exact:true}).selectOption("account");
  await dialog.getByLabel("Block title").fill("Visible companies");
  await button("Add block").click();
  await button("Move Record count 3 up").click();
  await expect(page.getByRole("listitem",{name:"Record count 2"})).toContainText("Visible companies");
  await button("View HTML").click();
  await expect(dialog.getByLabel("HTML source")).toHaveValue(/data-terr-fields="name,industry"/);
  await page.keyboard.press("Escape");
  await button("Save & preview").click();
  const preview=page.frameLocator("iframe");
  await expect(preview.getByRole("heading",{name:"Our partners"})).toBeVisible();
  await expect(preview.getByText("Aster Marine")).toBeVisible();
  await button("Review & publish").click();
  await dialog.getByLabel("I reviewed").check();
  await button("Publish now").click();
  await expect(page.getByText("Published. The reviewed version is now live.")).toBeVisible();
  await button("Layout").click();
  await button("Remove Record count 2").click();
  await button("Remove block").click();
  await button("Edit Heading 1").click();
  await dialog.getByLabel("Heading content").fill("Unreleased heading");
  await button("Update block").click();
  await button("Save & preview").click();
  await expect(preview.getByRole("heading",{name:"Unreleased heading"})).toBeVisible();
  await page.getByRole("link",{name:"Open live page"}).click();
  await button("View HTML").click();
  await expect(dialog.getByLabel("HTML source")).toHaveValue(/Our partners/);
  await expect(dialog.getByLabel("HTML source")).not.toHaveValue(/Unreleased heading|Aster Marine/);
  await page.keyboard.press("Escape");
  await page.getByRole("link",{name:"Manage"}).click();
  await expect(page.getByRole("heading",{name:"Unreleased heading"})).toBeVisible();
  await button("HTML").click();
  await button("Edit as HTML").click();
  await button("Keep layout").click();
  await expect(page.getByLabel("HTML, inline CSS")).not.toBeEditable();
  await button("Edit as HTML").click();
  await button("Switch to HTML").click();
  await expect(page.getByLabel("HTML, inline CSS")).toBeEditable();
  await expect(button("Layout")).toHaveCount(0);
  await expect(page.getByLabel("HTML, inline CSS")).toHaveValue(/Unreleased heading/);
});

test("the follow-up action waits for confirmation and links one task to the open deal",async({page})=>{
  async function create(name:string,input:object) {
    const response=await postCommand(page.request,name,input);
    expect(response.ok(),name).toBe(true);
    return (await response.json()).result.id as string;
  }
  const pipeline_id=await create("pipeline.create",{api_name:"studio_followups",label:{en:"Studio follow-ups"}});
  await create("pipeline.add_stage",{pipeline_id,api_name:"discussion",label:{en:"Discussion"},position:0,probability:20,kind:"open"});
  const account_id=await create("account.create",{name:"Moraine Studio"});
  const id=await create("deal.create",{name:"Partner launch",account_id,pipeline_id});
  await page.goto("/pages/studio/new?template=followUp");
  await expect(page.getByRole("heading",{name:"Create a follow-up"})).toBeVisible();
  await page.getByRole("button",{name:"Save & preview"}).click();
  await page.getByRole("button",{name:"Review & publish"}).click();
  await page.getByLabel("I reviewed").check();
  await page.getByRole("button",{name:"Publish now"}).click();
  await page.getByRole("button",{name:"Add placement"}).click();
  await expect(page.getByText("Placement added.")).toBeVisible();
  await page.goto("/deals/"+id);
  await page.getByRole("button",{name:"Create a follow-up",exact:true}).click();
  const action=page.frameLocator('iframe[title="Create a follow-up"]');
  const subject="Confirm launch schedule";
  await action.locator("#subject").fill(subject);
  await action.locator("#day").fill("2099-10-25");
  await action.getByText("Review task").click();
  const review=page.getByRole("dialog",{name:"Review change"});
  await expect(review).toContainText(subject);
  async function linked(){
    const response=await postCommand(page.request,"task.for_record",{object_type:"deal",record_id:id});
    expect(response.ok()).toBe(true);
    return (await response.json()).result.items;
  }
  expect(await linked()).toHaveLength(0);
  await review.getByText("Confirm change").click();
  await expect(action.locator("#message")).toHaveText("Task created.");
  expect(await linked()).toMatchObject([{subject,due_date:"2099-10-25"}]);
});
