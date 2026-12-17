import { expect, test } from "@playwright/test";
import { state, storageFor } from "./helpers.js";

test.use({ storageState: storageFor("owner") });

test("lists, finds and filters live accounts with URL state", async ({ page }) => {
  for (const name of ["River Zeta", "River Alpha"]) {
    const res = await page.request.post("/api/commands/account.create", { headers: { origin: state().origin }, data: { name } });
    expect(res.ok()).toBe(true);
  }
  await page.goto("/");
  await page.getByRole("link", { name: "Accounts", exact: true }).click();
  await page.getByLabel("Show records").selectOption("mine");
  await expect(page).toHaveURL(/scope=mine/);
  await expect(page.getByText("River Zeta")).toBeVisible();
  await page.getByLabel("Search records").fill("River");
  await page.getByRole("button", { name: "Search" }).click();
  await expect(page).toHaveURL(/q=River/);
  await page.getByLabel("Sort this page").selectOption("asc");
  await expect(page).toHaveURL(/q=River.*sort=asc/);
  await page.reload();
  await expect(page.locator("tbody tr").first()).toContainText("River Alpha");
  await page.getByLabel("Search records").fill("nonexistent");
  await page.getByRole("button", { name: "Search" }).click();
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
    const res = await page.request.post("/api/commands/"+name,{headers:{origin:state().origin},data});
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
