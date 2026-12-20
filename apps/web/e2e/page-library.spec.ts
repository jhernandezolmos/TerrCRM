import { expect, test, type Page } from "@playwright/test";
import { catalog } from "../src/pages/studio/catalog.js";
import { postCommand, state, storageFor } from "./helpers.js";

test.use({ storageState: storageFor("owner") });

type Saved = { id: string; version: number; number: number; sha256: string };
async function run<T = Saved>(page: Page, name: string, input: object) {
  const response = await postCommand(page.request,name,input);
  expect(response.ok(),name).toBe(true);
  return (await response.json()).result as T;
}
async function create(page: Page, template: string, title: string, slug: string, publish = false) {
  const draft = catalog[template]!;
  const saved = await run(page,"page.create_draft",{ ...draft, title, slug, kind:draft.manifest.kind });
  if (!publish) return saved;
  const { id, version, number, sha256 } = saved;
  return run(page,"page.publish",{ id, version, number, sha256, reviewed:true });
}
async function widths(page: Page, name: string) {
  for (const width of [1440, 960, 768, 390, 320]) {
    await page.setViewportSize({width,height:940});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    if(process.env.TERR_LAYOUT_PREVIEW)await page.screenshot({path:test.info().outputPath(name+"-"+width+".png")});
  }
  await page.setViewportSize({width:1280,height:840});
}

test("organize multiple pages across lists, filter drafts and keep the original private settings when duplicating",async({page,browser})=>{
  const atlas=await create(page,"handbook","Atlas handbook","atlas-handbook",true);
  await create(page,"agenda","Beacon guide","beacon-guide",true);
  await create(page,"deal","Offer widget","offer-widget");
  await run(page,"page.update_draft",{id:atlas.id,version:atlas.version,title:"Atlas internal draft",
    manifest:catalog.agenda!.manifest,html:catalog.agenda!.html});
  await run(page,"page.share",{recordId:atlas.id,granteeType:"user",granteeId:state().rep.userId,access:"read"});
  await page.goto("/pages");
  const article=(name:string)=>page.getByRole("article",{name,exact:true});
  const button=(name:string)=>page.getByRole("button",{name,exact:true});
  const dialog=page.getByRole("dialog");
  await expect(article("Atlas handbook")).toBeVisible();
  await expect(page.getByText("Atlas internal draft")).toHaveCount(0);
  await button("Favorite Atlas handbook").click();
  await expect(button("Favorite Atlas handbook")).toHaveAttribute("aria-pressed","true");
  await button("Select items").click();
  await page.getByLabel("Select Atlas handbook").check();
  await page.getByLabel("Select Beacon guide").check();
  await button("Move selected").click();
  await dialog.getByLabel("Destination").selectOption("new");
  await dialog.getByLabel("Folder name").fill("Field team");
  await button("Create and move").click();
  await expect(page.getByRole("heading",{name:/Field team 2/})).toBeVisible();
  await page.reload();
  await expect(page.getByRole("button",{name:/Field team 2/})).toHaveAttribute("aria-pressed","true");
  await expect(page.getByRole("article")).toHaveCount(2);
  await expect(button("Favorite Atlas handbook")).toHaveAttribute("aria-pressed","true");
  await widths(page,"reader");
  await page.getByLabel("Sort items").selectOption("title");
  await article("Atlas handbook").getByRole("link",{name:"Open Atlas handbook"}).click();
  await expect(page).toHaveURL(/\/p\/atlas-handbook/);
  await page.goBack();
  await expect(page.getByLabel("Sort items")).toHaveValue("title");
  await expect(page.getByRole("button",{name:/Field team 2/})).toHaveAttribute("aria-pressed","true");
  await article("Atlas handbook").getByRole("button",{name:"View HTML"}).click();
  await expect(dialog.getByLabel("HTML source")).toHaveValue(/Getting started/);
  await expect(dialog.getByLabel("HTML source")).not.toHaveValue(/Discussion topics/);
  await page.keyboard.press("Escape");
  await page.getByRole("link",{name:"Page studio"}).click();
  await expect(article("Atlas internal draft")).toContainText("Draft v2");
  await expect(article("Atlas internal draft")).toContainText("Field team");
  await widths(page,"manager");
  await page.getByLabel("Filter by kind").selectOption("widget");
  await expect(article("Offer widget")).toBeVisible();
  await expect(article("Atlas internal draft")).toHaveCount(0);
  await page.getByLabel("Filter by kind").selectOption("page");
  await page.getByLabel("Filter by status").selectOption("draft");
  await expect(article("Beacon guide")).toHaveCount(0);
  await page.getByRole("searchbox",{name:"Find an item"}).fill("atlas-handbook");
  await article("Atlas internal draft").getByRole("button",{name:"View HTML"}).click();
  await expect(dialog.getByLabel("HTML source")).toHaveValue(/Discussion topics/);
  await page.keyboard.press("Escape");
  await page.getByRole("link",{name:"Duplicate Atlas internal draft as draft"}).click();
  await expect(page.getByLabel("Title",{exact:true})).toHaveValue("Copy of Atlas internal draft");
  await expect(page.getByLabel("Slug")).toHaveValue("copy-of-atlas-handbook");
  await expect(page.getByRole("heading",{name:"Page layout"})).toBeVisible();
  await button("Save & preview").click();
  await expect(page.getByRole("heading",{name:"Preview · v1"})).toBeVisible();
  const copy=page.url().split("/").at(-1)!;
  expect(copy).not.toBe(atlas.id);
  const detail=await run(page,"page.get",{id:copy});
  expect(detail).toMatchObject({status:"draft",number:1,live:null,html:catalog.agenda!.html});
  expect(await run(page,"page.get",{id:atlas.id})).toMatchObject({number:2,live:1});
  const rep=await browser.newPage({baseURL:state().origin,storageState:storageFor("rep")});
  try {
    await rep.goto("/pages");
    await expect(rep.getByRole("article",{name:"Atlas handbook"})).toBeVisible();
    await expect(rep.getByRole("button",{name:"Favorite Atlas handbook"})).toHaveAttribute("aria-pressed","false");
    await expect(rep.getByText("Field team")).toHaveCount(0);
    expect((await postCommand(rep.request,"page.get",{id:copy})).status()).toBe(404);
  } finally { await rep.close(); }
  await page.goto("/pages");
  await page.setViewportSize({width:390,height:850});
  await button("Filters").click();
  await page.getByLabel("Sort items").selectOption("title");
  await button("Filters •").click();
  const folders=page.getByLabel("View folder");
  await folders.selectOption({label:"Field team (2)"});
  await button("Rename folder").click();
  await dialog.getByLabel("Folder name").fill("Reference");
  await button("Save name").click();
  await expect(page.getByRole("heading",{name:/Reference 2/})).toBeVisible();
  await button("Remove folder").click();
  await dialog.getByRole("button",{name:"Remove folder"}).click();
  await expect(folders).toHaveValue("all");
  await folders.selectOption("favorites");
  await expect(article("Atlas handbook")).toBeVisible();
  await expect(article("Beacon guide")).toHaveCount(0);
  await folders.selectOption("unfiled");
  await expect(article("Beacon guide")).toBeVisible();
  await expect(article("Atlas handbook")).toBeVisible();
});

test("conflicting tabs refresh without overwriting a folder and clearing settings leaves the page",async({page})=>{
  const saved=await create(page,"handbook","Launch guide","launch-guide",true);
  await page.goto("/pages");
  const button=(name:string)=>page.getByRole("button",{name,exact:true});
  const newFolder=button("New folder");
  await expect(newFolder).toBeEnabled();
  const second=await page.context().newPage();
  try {
    await second.goto("/pages");
    await second.getByRole("button",{name:"New folder",exact:true}).click();
    await second.getByLabel("Folder name").fill("Launch plans");
    await second.getByRole("button",{name:"Create folder",exact:true}).click();
    await expect(second.getByRole("heading",{name:/Launch plans 0/})).toBeVisible();
  } finally { await second.close(); }
  await button("Favorite Launch guide").click();
  await expect(page.getByRole("alert")).toContainText("Your library changed");
  await expect(page.getByRole("button",{name:/Launch plans 0/})).toBeVisible();
  await expect(button("Favorite Launch guide")).toHaveAttribute("aria-pressed","false");
  await button("Favorite Launch guide").click();
  await expect(button("Favorite Launch guide")).toHaveAttribute("aria-pressed","true");
  await button("Move Launch guide to folder").click();
  await page.getByLabel("Destination").selectOption({label:"Launch plans"});
  await button("Move").click();
  await expect(page.getByRole("heading",{name:/Launch plans 1/})).toBeVisible();
  await button("Select items").click();
  await page.getByLabel("Select Launch guide").check();
  await button("Move selected").click();
  await expect(page.getByLabel("Destination").locator("option:checked")).toHaveText("Launch plans");
  await page.getByLabel("Destination").selectOption({label:"Unfiled"});
  await button("Move").click();
  await expect(page.getByRole("heading",{name:/Unfiled/})).toBeVisible();
  await expect(button("Favorite Launch guide")).toHaveAttribute("aria-pressed","true");
  await page.getByText("My saved page data").click();
  await button("Clear my data").click();
  await page.getByRole("dialog").getByRole("button",{name:"Clear my data"}).click();
  await expect(page.getByText("Your saved preferences were cleared.")).toBeVisible();
  await expect(page.getByRole("button",{name:/Launch plans/})).toHaveCount(0);
  await expect(button("Favorite Launch guide")).toHaveAttribute("aria-pressed","false");
  expect(await run(page,"page.get",{id:saved.id})).toMatchObject({status:"published",live:1});
});
