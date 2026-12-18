import { expect,test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { postCommand,storageFor } from "./helpers.js";

test.use({storageState:storageFor("owner")});

test("preview a mapped file, correct errors, confirm a single import and export only the filtered rows",async({page})=>{
  const choose=async(body:string)=>page.getByLabel("CSV file").setInputFiles({name:"clubs.csv",mimeType:"text/csv",buffer:Buffer.from(body)});
  const report=page.getByRole("region",{name:"Import report"});
  await page.goto("/admin/data");
  await choose('Club;industry;country\r\n"North Map Club";Fitness;DE\r\n=BAD;Recreation;invalid\r\n');
  await page.getByLabel("Map Club",{exact:true}).selectOption("name");
  await page.getByText("Save this mapping for reuse").click();
  await page.getByLabel("Mapping name").fill("Club directory");
  await page.getByRole("button",{name:"Save mapping",exact:true}).click();
  await expect(page.getByText("Mapping saved.")).toBeVisible();
  await page.getByRole("button",{name:"Preview import"}).click();
  await expect(report.getByText("Done",{exact:true})).toBeVisible();
  await expect(report.getByRole("region",{name:"Import rows"}).locator("tbody tr")).toHaveCount(2);
  await report.getByLabel("Errors only").check();
  await expect(report.getByRole("region",{name:"Import rows"}).locator("tbody tr")).toHaveCount(1);
  const download=page.waitForEvent("download");
  await report.getByRole("button",{name:"Download errors"}).click();
  const file=await download;
  expect(await readFile(await file.path(),"utf8")).toContain("'=BAD");
  const count=async()=>((await (await postCommand(page.request,"view.query",{object:"account",criteria:{q:"North Map"}})).json()).result.items as unknown[]).length;
  expect(await count()).toBe(0);
  await report.getByText("Discard files").click();
  await report.getByText("Confirm discard").click();
  await expect(report.getByText("Run import")).toHaveCount(0);
  await choose('Club;industry;country\r\n"North Map Club";Fitness;DE\r\nSouth Map Club;=SUM(3);ES\r\n');
  await page.getByRole("combobox",{name:"Saved mapping",exact:true}).selectOption({label:"Club directory"});
  await expect(page.getByLabel("Map Club",{exact:true})).toHaveValue("name");
  await page.getByRole("button",{name:"Preview import"}).click();
  await report.getByText("Run import").click();
  expect(await count()).toBe(0);
  await report.getByText("Confirm import").click();
  await expect(report.getByRole("heading",{name:"Import · clubs.csv"})).toBeVisible();
  await expect(report.getByText("Done",{exact:true})).toBeVisible();
  await expect(report.getByRole("link",{name:"Open record"})).toHaveCount(2);
  expect(await count()).toBe(1);
  await page.goto("/accounts?q=South+Map");
  await page.getByRole("button",{name:"Export CSV"}).click();
  await page.getByRole("combobox",{name:"Separator"}).selectOption(";");
  const csv=page.waitForEvent("download");
  await page.getByRole("button",{name:"Download CSV"}).click();
  const content=await readFile(await (await csv).path(),"utf8");
  expect(content).toContain("South Map Club");
  expect(content).toContain("'=SUM(3)");
  expect(content).not.toContain("North Map Club");
  expect(content.split("\r\n").filter(Boolean)).toHaveLength(2);
});

test("contact imports require a chosen lawful basis and duplicates link to separate visible records",async({page})=>{
  await page.goto("/admin/data?object=contact");
  await page.getByLabel("CSV file").setInputFiles({name:"people.csv",mimeType:"text/csv",buffer:Buffer.from("last_name,email\nAlder,taylor@example.test")});
  await expect(page.getByText("Preview import",{exact:true})).toBeDisabled();
  await page.getByLabel("Lawful basis for all contacts").selectOption("contract");
  await expect(page.getByText("Preview import",{exact:true})).toBeEnabled();
  for(const name of ["Fictional Park","Fictional Park"]){
    expect((await postCommand(page.request,"account.create",{name,confirm_duplicate:true})).ok()).toBe(true);
  }
  await page.setViewportSize({width:390,height:844});
  await page.goto("/admin/data?mode=duplicates&object=account");
  await expect(page.getByRole("link",{name:"Fictional Park"})).toHaveCount(2);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole("link",{name:"Fictional Park"}).first().click();
  await expect(page.getByRole("heading",{name:"Fictional Park"})).toBeVisible();
});

test.describe("limited user",()=>{
  test.use({storageState:storageFor("rep")});
  test("data management stays in Admin and export requires permission",async({page})=>{
    await page.goto("/admin/data");
    await expect(page.getByRole("heading").first()).toBeVisible();
    await expect(page.getByLabel("CSV file")).toHaveCount(0);
    await page.goto("/accounts");
    await expect(page.getByLabel("Search records")).toBeVisible();
    await expect(page.getByRole("button",{name:"Export CSV"})).toHaveCount(0);
    expect((await postCommand(page.request,"data.export_csv",{object:"account",criteria:{},fields:["name"]})).status()).toBe(403);
  });
});

test("mapping check flags duplicate keys and protects sensitive columns on confirmation",async({page})=>{
  await page.goto("/admin/data");
  const file=page.getByLabel("CSV file");
  await file.setInputFiles({name:"repeated.csv",mimeType:"text/csv",buffer:Buffer.from("external_id,name,country\ndup,Demo Alpha,ES\ndup,Demo Beta,invalid\n")});
  await page.getByRole("button",{name:"Check mapping"}).click();
  const review=page.getByRole("region",{name:"Mapping review"});
  await expect(review.getByText("Repeated IDs on rows 1, 2")).toBeVisible();
  await review.locator("summary").click();
  await expect(review.getByRole("row",{name:/Country/})).toContainText("Rows 2");
  await page.getByRole("button",{name:"Preview import"}).click();
  await expect(page.getByRole("region",{name:"Import report"}).getByText("Done",{exact:true})).toBeVisible();
  await expect(page.getByRole("button",{name:"Run import"})).toHaveCount(0);
  await page.goto("/admin/data?object=contact");
  await file.setInputFiles({name:"sensitive.csv",mimeType:"text/csv",buffer:Buffer.from("last_name,email\nBirch,birch@example.test")});
  await page.getByLabel("Lawful basis for all contacts").selectOption("contract");
  await page.getByRole("button",{name:"Preview import"}).click();
  await page.getByRole("button",{name:"Run import"}).click();
  await expect(page.getByRole("button",{name:"Confirm import"})).toBeDisabled();
  await page.getByRole("checkbox",{name:/I reviewed the use/}).check();
  await page.getByRole("button",{name:"Confirm import"}).click();
  await expect(page.getByRole("link",{name:"Open record"})).toBeVisible();
  await page.setViewportSize({width:320,height:820});
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
});
