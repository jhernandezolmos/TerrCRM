import { expect, test } from "@playwright/test";
import { postCommand,state,storageFor } from "./helpers.js";

test.use({ storageState: storageFor("owner") });

test("lists, finds and filters live accounts with URL state", async ({ page }) => {
  for (const name of ["River Zeta", "River Alpha"]) {
    const res = await postCommand(page.request,"account.create",{name});
    expect(res.ok()).toBe(true);
  }
  await page.goto("/");
  await page.getByRole("link", { name: "Accounts", exact: true }).click();
  await page.getByLabel("Show records").selectOption("mine");
  await expect(page).toHaveURL(/scope=mine/);
  await expect(page.getByText("River Zeta")).toBeVisible();
  await page.getByLabel("Search records").fill("River");
  await page.getByRole("button", { name: "Search",exact:true }).click();
  await expect(page).toHaveURL(/q=River/);
  await page.getByLabel("Sort all records").selectOption("asc");
  await expect(page).toHaveURL(/q=River.*sort=asc/);
  await page.reload();
  await expect(page.locator("tbody tr").first()).toContainText("River Alpha");
  await page.getByLabel("Search records").fill("nonexistent");
  await page.getByRole("button", { name: "Search",exact:true }).click();
  await expect(page.getByText("No matches")).toBeVisible();
});

test("create, update, note, task, delete and restore", async ({ page }) => {
  await page.goto("/accounts");
  await page.getByText("New account").click();
  await page.getByLabel("Name",{exact:true}).fill("Arbor Test");
  await page.getByText("Save changes").click();
  await page.getByText("Edit details").click();
  await page.getByLabel("Industry").fill("Design");
  await page.getByText("Save changes").click();
  await expect(page.getByText("Design",{exact:true})).toBeVisible();
  await page.getByLabel("Note",{exact:true}).fill("Initial meeting");
  await page.getByText("Add note").click();
  await expect(page.locator("article").getByText("Initial meeting")).toBeVisible();
  await page.getByLabel("Task",{exact:true}).fill("Follow up");
  await page.getByText("Add task").click();
  await page.getByText("Mark done").click();
  await expect(page.getByText("done",{exact:true})).toBeVisible();
  await page.getByText("Delete",{exact:true}).click();
  await page.getByText("Confirm delete").click();
  await page.getByLabel("Show records").selectOption("deleted");
  await page.getByText("Restore",{exact:true}).click();
  await expect(page.getByText("No records in this view")).toBeVisible();
  await page.getByLabel("Show records").selectOption("all");
  await expect(page.getByRole("link",{name:"Arbor Test"})).toBeVisible();
});

test("move a deal between configured stages and see history", async ({page}) => {
  const run = async (name:string, data:object) => {
    const res = await postCommand(page.request,name,data);
    expect(res.ok(),name).toBe(true);
    return (await res.json() as {result:{id:string}}).result.id;
  };
  const pipeline_id = await run("pipeline.create",{api_name:"sales",label:{en:"Sales"},is_default:true});
  for (const [position,label] of ["Discovery","Review"].entries()) {
    await run("pipeline.add_stage",{pipeline_id,api_name:label.toLowerCase(),label:{en:label},position,probability:20,kind:"open"});
  }
  const account_id = await run("account.create",{name:"Studio Board"});
  await run("deal.create",{name:"Pilot project",account_id});
  await page.goto("/deals");
  await page.getByText("Pipeline view").click();
  await page.getByLabel("Stage for Pilot project").selectOption({label:"Review"});
  await page.getByText("Move deal").click();
  await expect(page.getByText("Move deal")).toHaveCount(0);
  await page.getByText("Pilot project").click();
  await expect(page.getByText(/^Review ·/)).toBeVisible();
});

test("read a task reminder from the bell",async({page})=>{
  await page.goto("/");
  await page.getByLabel("Task reminders (1)").click();
  await expect(page.getByRole("banner").getByText("Confirm meeting")).toBeVisible();
  await page.getByText("Mark read").click();
  await expect(page.getByText("No unread reminders.")).toBeVisible();
});

test("create and finish a personal task at home",async({page})=>{
  await page.goto("/");
  await page.getByLabel("Task subject").fill("Prepare agenda");
  await page.getByRole("button",{name:"Add task"}).click();
  await page.getByRole("button",{name:"Complete Prepare agenda"}).click();
  await expect(page.getByText("Prepare agenda",{exact:true})).toHaveCount(0);
});

for (const width of [390,768,1440]) {
  test("record layouts fit "+width+"px",async({page},testInfo)=>{
    await page.setViewportSize({width,height:900});
    for (const url of ["/accounts","/contacts/new","/deals?board=default","/approvals","/admin","/admin/members","/admin/objects","/admin/objects/account","/admin/pipelines","/connections"]) {
      await page.goto(url);
      await expect(page.locator("main").getByRole("heading").first()).toBeVisible();
      await expect(page.locator("main [aria-busy=true]")).toHaveCount(0);
      if (process.env.TERR_LAYOUT_PREVIEW && ["/admin","/admin/objects"].includes(url)) {
        await page.screenshot({path:testInfo.outputPath(url.split("/").pop()+"-"+width+".png")});
      }
      expect(await page.evaluate(()=>document.documentElement.scrollWidth-window.innerWidth),url).toBeLessThanOrEqual(0);
    }
  });
}

test("sort a filtered list across pages, customize columns and reopen a private view",async({page})=>{
  await page.goto("/objects/season");
  await page.getByRole("button",{name:"Filters and columns"}).click();
  await page.getByRole("button",{name:"Add filter"}).click();
  await page.getByLabel("Filter field 1").selectOption("industry");
  await page.getByLabel("Value 1").fill("Seasonal");
  await page.getByRole("combobox",{name:"Order by"}).selectOption("employee_count");
  await page.getByText("Columns · Default").click();
  await page.getByRole("checkbox",{name:"Employee count"}).check();
  await page.getByRole("button",{name:"Apply filters"}).click();
  await expect(page.getByRole("columnheader",{name:"Employee count"})).toBeVisible();
  await expect(page.locator("tbody tr").first()).toContainText("Season 01");
  await page.getByRole("button",{name:"Next page"}).click();
  await expect(page.locator("tbody tr").first()).toContainText("Season 26");
  await page.getByRole("link",{name:"Season 27"}).click();
  await page.getByText("← Back to list").click();
  await expect(page.locator("tbody tr").first()).toContainText("Season 26");
  await page.getByRole("button",{name:"Save view",exact:true}).click();
  await page.getByLabel("Private view name").fill("My seasonal accounts");
  await page.getByRole("button",{name:"Save private view"}).click();
  await expect(page).toHaveURL(/view=/);
  expect(page.url()).not.toContain("Seasonal");
  await page.reload();
  await expect(page.locator("tbody tr").first()).toContainText("Season 01");
  await page.getByRole("button",{name:"Reset",exact:true}).click();
  await page.getByLabel("Saved views").selectOption({label:"My seasonal accounts"});
  await expect(page.locator("tbody tr").first()).toContainText("Season 01");
  await page.getByRole("button",{name:"Delete view"}).click();
  await page.getByRole("button",{name:"Confirm removal"}).click();
  await expect(page.getByLabel("Saved views").locator("option")).toHaveCount(1);
});

test("find related records by name, follow a reference and open a task from global search",async({page})=>{
  const run=async(name:string,data:object)=>{
    const res=await postCommand(page.request,name,data);
    expect(res.ok(),name).toBe(true);
    return (await res.json()).result.id as string;
  };
  const id=await run("account.create",{name:"Juniper Place"});
  await run("task.create",{subject:"Confirm Juniper date",links:[{object_type:"account",record_id:id}]});
  await run("object.create",{api_name:"clinic",label:{en:"Clinics"}});
  await run("field.create",{object:"clinic",api_name:"venue",label:{en:"Venue"},type:"reference",options:{object:"account"}});
  await run("field.create",{object:"clinic",api_name:"coach",label:{en:"Coach"},type:"user"});
  await page.goto("/objects/clinic/new");
  await page.getByLabel("Name",{exact:true}).fill("Juniper Clinic");
  await page.getByLabel("Find venue").fill("Juniper");
  await page.getByRole("combobox",{name:"Venue",exact:true}).selectOption(id);
  await page.getByRole("combobox",{name:"Coach",exact:true}).selectOption(state().rep.userId);
  await page.getByText("Save changes").click();
  await expect(page.getByText(state().rep.name,{exact:true})).toBeVisible();
  await page.getByRole("link",{name:"Juniper Place"}).click();
  await expect(page.getByRole("heading",{name:"Juniper Place"})).toBeVisible();
  await page.keyboard.press("Control+k");
  const modal=page.getByRole("dialog",{name:"Search CRM"});
  await modal.getByRole("searchbox").fill("Juniper");
  await expect(modal.getByText("Juniper Clinic")).toBeVisible();
  await modal.getByText("Confirm Juniper date").click();
  await expect(page.getByRole("heading",{name:"Confirm Juniper date"})).toBeVisible();
  await page.getByRole("combobox",{name:"Status",exact:true}).selectOption("in_progress");
  await page.getByRole("button",{name:"Update status"}).click();
  await expect(page.getByText("in_progress",{exact:true})).toBeVisible();
  await page.getByRole("button",{name:"Search CRM"}).click();
  await page.keyboard.press("Escape");
  await expect(modal).not.toBeVisible();
});

test("review a bulk edit and report a stale record without overwriting it", async({page})=>{
  const run=async(name:string,data:object)=>{
    const res=await postCommand(page.request,name,data);
    expect(res.status()).toBe(200);
    return (await res.json()).result;
  };
  const first=await run("account.create",{name:"Bulk East"});
  const second=await run("account.create",{name:"Bulk West"});
  await page.goto("/accounts?q=Bulk");
  await page.getByLabel("Select this page").check();
  await page.getByText("Edit selected").click();
  await page.getByRole("combobox",{name:"Field to update"}).selectOption("industry");
  await page.getByLabel("New value").fill("Recreation");
  await page.getByText("Review changes").click();
  await expect(page.getByText("Industry → Recreation")).toBeVisible();
  expect((await run("account.get",{id:first.id})).industry).toBeNull();
  await run("account.update",{id:second.id,version:second.version,industry:"Already updated"});
  await page.getByText("Confirm update · 2").click();
  await expect(page.getByText(/1 changed .* 1 failed/)).toBeVisible();
  expect((await run("account.get",{id:first.id})).industry).toBe("Recreation");
  expect((await run("account.get",{id:second.id})).industry).toBe("Already updated");
  await page.getByLabel("Select Bulk East").check();
  await page.getByText("Delete selected").click();
  await page.getByText("Confirm delete · 1").click();
  await expect(page.getByRole("link",{name:"Bulk East"})).toHaveCount(0);
  await page.getByLabel("Show records").selectOption("deleted");
  await page.getByLabel("Select Bulk East").check();
  await page.getByText("Restore selected").click();
  await page.getByText("Confirm restore · 1").click();
  await expect(page.getByLabel("Select Bulk East")).toHaveCount(0);
});
test("show existing duplicate matches, allow correction and only create a second record on explicit confirmation",async({page})=>{
  const res=await postCommand(page.request,"account.create",{name:"Willow Courts"});
  expect(res.ok()).toBe(true);
  await page.goto("/accounts/new");
  const name=page.getByLabel("Name",{exact:true});
  await name.fill("Willow Courts");
  await page.getByText("Save changes").click();
  await expect(page.getByRole("link",{name:"Willow Courts"})).toBeVisible();
  await name.fill("Willow Courts North");
  await expect(page.getByText("Possible duplicate")).toHaveCount(0);
  await name.fill("Willow Courts");
  await page.getByText("Save changes").click();
  await page.getByText("Create separate account anyway").click();
  await expect(page.getByRole("heading",{name:"Willow Courts"})).toBeVisible();
});

test("record controls align and section jumps keep a draft and the related-record return path",async({page})=>{
  const create=async(name:string,data:object)=>{
    const response=await postCommand(page.request,name,data);
    expect(response.status(),name).toBe(200);
    return (await response.json() as {result:{id:string}}).result.id;
  };
  const id=await create("account.create",{name:"Alignment Club "+("North".repeat(12)),country:"DE"});
  await create("contact.create",{first_name:"Taylor",last_name:"Alder",account_id:id});
  await page.goto("/accounts?q=Alignment");
  await expect(page.getByRole("checkbox",{name:"Select this page"})).toBeVisible();
  expect(await page.locator("th.select-cell").evaluate(cell=>cell.clientWidth)).toBeLessThan(56);
  await page.getByRole("link",{name:/^Alignment Club/}).click();
  const task=page.getByLabel("Task",{exact:true});
  await task.fill("Draft before navigating");
  for (const width of [1440,1024,768,390,320]) {
    await page.setViewportSize({width,height:820});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    const [props,stream,context]=await page.locator(".record-grid > *").evaluateAll(items=>items.map(el=>el.getBoundingClientRect()));
    if(width>768){
      expect(stream!.left-props!.right).toBeGreaterThanOrEqual(12);
      if(width>=1280)expect(context!.left-stream!.right).toBeGreaterThanOrEqual(12);
      else expect(context!.top-props!.bottom).toBeGreaterThanOrEqual(12);
    }else{
      expect(stream!.top-props!.bottom).toBeGreaterThanOrEqual(12);
      expect(context!.top-stream!.bottom).toBeGreaterThanOrEqual(12);
    }
    const actions=await page.locator(".record-actions button").evaluateAll(buttons=>buttons.map(b=>b.getBoundingClientRect()));
    expect(actions).toHaveLength(2);
    expect(actions[0]!.height).toBeGreaterThanOrEqual(44);
    expect(actions[0]!.height).toBe(actions[1]!.height);
    expect(actions[1]!.left-actions[0]!.right).toBeGreaterThanOrEqual(8);
    expect(actions[0]!.top).toBe(actions[1]!.top);
    const dates=await page.locator(".task-compose input").evaluateAll(inputs=>inputs.map(el=>el.getBoundingClientRect()));
    if(width<=390){
      expect(dates[0]!.width).toBe(dates[1]!.width);
      expect(dates[1]!.top).toBeGreaterThan(dates[0]!.bottom);
    }else expect(dates[1]!.bottom).toBe(dates[2]!.bottom);
  }
  await page.getByRole("button",{name:"Edit details"}).click();
  await expect(page.locator(".record-grid")).toBeHidden();
  await page.getByRole("button",{name:"Cancel",exact:true}).click();
  await expect(task).toHaveValue("Draft before navigating");
  await page.getByRole("navigation",{name:"Record sections"}).getByText("Tasks").click();
  await expect(page.locator("#tasks")).toBeFocused();
  await expect(task).toHaveValue("Draft before navigating");
  const related=page.getByRole("button",{name:/Taylor Alder/});
  await related.click();
  await page.keyboard.press("Escape");
  await expect(related).toBeFocused();
  await related.click();
  await page.getByRole("link",{name:"Open full record"}).click();
  await expect(page.getByRole("heading",{name:"Taylor Alder"})).toBeVisible();
  await page.getByRole("link",{name:/Back to record/}).click();
  await expect(page.getByRole("heading",{name:/^Alignment Club/})).toBeVisible();
  await page.getByText("← Back to list").click();
  await expect(page.getByLabel("Search records")).toHaveValue("Alignment");
});

test("phone lists show labeled fields without horizontal clipping and preserve selection on resize",async({page})=>{
  const longName="Phone record "+("West".repeat(18));
  const website="https://"+("example".repeat(8))+".test";
  for(const name of [longName,"Phone record East"]){
    const response=await postCommand(page.request,"account.create",{name,industry:"Training",country:"DE",website:name===longName?website:"https://east.example.test"});
    expect(response.status()).toBe(200);
  }
  await page.setViewportSize({width:320,height:780});
  await page.goto("/accounts?q=Phone+record");
  const list=page.getByRole("region",{name:"Accounts results"});
  await expect(list.getByRole("listitem")).toHaveCount(2);
  const item=list.getByRole("listitem").filter({hasText:longName});
  await expect(item.getByText("Industry",{exact:true})).toBeVisible();
  await expect(item.getByText("Training",{exact:true})).toBeVisible();
  await expect(item.getByText(website,{exact:true})).toBeVisible();
  const selectAll=list.getByRole("checkbox",{name:"Select this page"});
  await item.getByRole("checkbox").check();
  await expect(selectAll).toBeChecked({indeterminate:true});
  for(const width of [320,390,640,768]){
    await page.setViewportSize({width,height:780});
    expect(await list.evaluate(el=>el.scrollWidth-el.clientWidth)).toBe(0);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBe(width);
    const rects=await item.locator("label,a").evaluateAll(items=>items.map(el=>el.getBoundingClientRect()));
    expect(rects).toHaveLength(2);
    expect(rects[0]!.right).toBeLessThanOrEqual(rects[1]!.left);
    expect(rects.every(r=>r.height>=44)).toBe(true);
  }
  await page.setViewportSize({width:1280,height:840});
  await expect(list.getByRole("table")).toBeVisible();
  await expect(selectAll).toBeChecked({indeterminate:true});
  await expect(list.getByRole("checkbox",{name:"Select "+longName})).toBeChecked();
  await page.setViewportSize({width:375,height:780});
  await expect(item.getByRole("checkbox")).toBeChecked();
  await selectAll.check();
  await expect(list.getByRole("checkbox",{checked:true})).toHaveCount(3);
  await page.getByRole("button",{name:"Clear selection"}).click();
  await item.getByRole("link").click();
  await expect(page.getByRole("heading",{level:1,name:longName})).toBeVisible();
  await page.getByText("← Back to list").click();
  await expect(page.getByLabel("Search records")).toHaveValue("Phone record");
});

test("paired phone actions have equal heights and sit on the same line",async({page})=>{
  for(const [url,first,second] of [["/deals","Pipeline view","New deal"],["/calendar","Log activity","New task"]] as const){
    await page.goto(url);
    const header=page.locator("main .list-heading");
    const a=header.getByText(first,{exact:true});
    const b=header.getByText(second,{exact:true});
    await expect(a).toBeVisible();
    await expect(b).toBeVisible();
    for(const width of [320,375,390,430,480,640,1024]){
      await page.setViewportSize({width,height:800});
      // Read both controls in one layout pass so a font or header resize cannot move the second measurement.
      const [left,right]=await a.or(b).evaluateAll(items=>items.map(item=>item.getBoundingClientRect()));
      expect(left!.height).toBeGreaterThanOrEqual(44);
      expect(right!.height).toBe(left!.height);
      expect(right!.y).toBe(left!.y);
      expect(right!.x-left!.x-left!.width).toBeGreaterThanOrEqual(8);
      expect(right!.x+right!.width).toBeLessThanOrEqual(width);
    }
  }
});
