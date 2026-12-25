import { expect,test } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { postCommand,storageFor } from "./helpers.js";

test.describe("owner",()=>{
  test.use({storageState:storageFor("owner")});
  test("edit slides from a record, reuse a private template and download a PowerPoint file",async({page})=>{
    const create=async(name:string,data:object)=>{
      const response=await postCommand(page.request,name,data);
      expect(response.ok()).toBe(true);
      return (await response.json()).result as {id:string};
    };
    const account=await create("account.create",{name:"Lakeside & Co",industry:"Leisure",website:"https://lakeside.example/a/very/long/address/for/a/card"});
    await create("contact.create",{first_name:"Mira",last_name:"Lakewood",email:"mira@example.test",account_id:account.id,lawful_basis:"contract"});
    await page.goto("/accounts/"+account.id);
    await page.getByRole("link",{name:"Create presentation"}).click();
    await expect(page.getByRole("heading",{name:"Lakeside & Co",level:1})).toBeVisible();
    const preview=page.getByRole("region",{name:"Preview"});
    await expect(preview.getByText("Lakeside & Co")).toBeVisible();
    const slides=page.getByRole("navigation",{name:"Slides"});
    await slides.getByRole("button",{name:/People/}).click();
    await expect(preview.getByRole("cell",{name:"Lakewood"})).toBeVisible();
    await slides.getByRole("button",{name:/Next steps/}).click();
    await page.getByRole("textbox",{name:"Text",exact:true}).fill("- Visit {{record_name}}");
    await page.getByRole("combobox",{name:"Insert field in text"}).selectOption("industry");
    await expect(preview.getByText("Visit Lakeside & Co Leisure")).toBeVisible();
    await page.getByRole("combobox",{name:"Add a slide"}).selectOption("timeline");
    await expect(slides.getByRole("listitem")).toHaveCount(6);
    await page.getByRole("button",{name:"Move up"}).click();
    await expect(slides.getByRole("listitem").nth(4)).toContainText("Timeline");
    await page.getByRole("link",{name:"← Back to record"}).click();
    await page.getByRole("button",{name:"Keep editing"}).click();

    await page.getByRole("button",{name:"Save as template"}).click();
    await page.getByLabel("Private template name").fill("Visit plan");
    await page.getByRole("button",{name:"Save template"}).click();
    await expect(page.getByText("Template saved.")).toBeVisible();
    const started=page.waitForEvent("download");
    await page.getByRole("button",{name:"Download PowerPoint"}).click();
    const file=await started;
    expect(file.suggestedFilename()).toBe("Lakeside-Co.pptx");
    const bytes=(await readFile(await file.path())).toString("utf8");
    expect(bytes.startsWith("PK")).toBe(true);
    expect(bytes).toContain("Visit Lakeside &amp; Co Leisure");
    expect(bytes).toContain("mira@example.test");
    await expect(page.getByText("6 slides downloaded.")).toBeVisible();

    const second=await create("account.create",{name:"Hilltop Hall",industry:"Sport"});
    await page.goto("/present/account/"+second.id);
    await page.getByRole("combobox",{name:"Template"}).selectOption({label:"Visit plan"});
    await slides.getByRole("button",{name:/Next steps/}).click();
    await expect(preview.getByText("Visit Hilltop Hall Sport")).toBeVisible();
    for(const width of [1440,768,320]){
      await page.setViewportSize({width,height:900});
      if(process.env.TERR_LAYOUT_PREVIEW)await page.screenshot({path:test.info().outputPath("presentation-"+width+".png"),fullPage:true});
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
    }
    await page.getByRole("button",{name:"Delete template"}).click();
    await page.getByRole("button",{name:"Confirm delete"}).click();
    await expect(page.getByRole("combobox",{name:"Template"}).getByRole("option",{name:"Visit plan"})).toHaveCount(0);
  });
});

test.describe("sales rep",()=>{
  test.use({storageState:storageFor("rep")});
  test("without export permission there is no action and the direct address is refused",async({page})=>{
    const response=await postCommand(page.request,"account.create",{name:"Rep Hall"});
    const {result}=await response.json();
    await page.goto("/accounts/"+result.id);
    await expect(page.getByRole("button",{name:"Edit details"})).toBeVisible();
    await expect(page.getByRole("link",{name:"Create presentation"})).toHaveCount(0);
    await page.goto("/present/account/"+result.id);
    await expect(page.getByText("You don't have access to this.")).toBeVisible();
  });
});
