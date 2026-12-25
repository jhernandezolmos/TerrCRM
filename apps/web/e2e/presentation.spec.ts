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
    await page.getByLabel("Template name").fill("Visit plan");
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
    await expect(page.getByRole("button",{name:"Delete template"})).toBeVisible();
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

test.describe("slide layouts",()=>{
  test.use({storageState:storageFor("owner")});
  test("place elements freely, add an image, hide a slide by condition, share the template and download Word",async({page})=>{
    const response=await postCommand(page.request,"account.create",{name:"Canvas Hall",industry:"Sport"});
    const {result}=await response.json() as {result:{id:string}};
    await page.goto("/present/account/"+result.id);
    const slides=page.getByRole("navigation",{name:"Slides"}),preview=page.getByRole("region",{name:"Preview"}),form=page.getByRole("region",{name:"Edit slide"});
    const add=page.getByRole("combobox",{name:"Add a slide"});
    await add.selectOption("cards");
    await form.getByRole("combobox",{name:"Style"}).selectOption("steps");
    await form.getByRole("textbox",{name:"Heading",exact:true}).first().fill("Plan {{industry}}");
    await expect(preview.getByText("Plan Sport")).toBeVisible();
    await form.getByRole("button",{name:"Edit freely"}).click();
    await expect(form.getByRole("heading",{name:"Free layout slide"})).toBeVisible();
    const box=preview.getByRole("button",{name:/Plan/});
    await box.scrollIntoViewIfNeeded();
    const before=(await box.boundingBox())!;
    await page.mouse.move(before.x+20,before.y+10);await page.mouse.down();
    await page.mouse.move(before.x+60,before.y+40,{steps:4});await page.mouse.move(before.x+120,before.y+70,{steps:4});await page.mouse.up();
    const after=(await box.boundingBox())!;
    expect(after.x-before.x).toBeGreaterThan(90);expect(after.y-before.y).toBeGreaterThan(50);
    const left=form.getByRole("spinbutton",{name:"Left"}),x=Number(await left.inputValue());
    await box.press("ArrowRight");
    expect(Number(await left.inputValue())).toBeCloseTo(x+.1,2);
    const width=Number(await form.getByRole("spinbutton",{name:"Width"}).inputValue());
    const handle=(await preview.locator(".slide-resize").boundingBox())!;
    await page.mouse.move(handle.x+10,handle.y+10);await page.mouse.down();await page.mouse.move(handle.x+70,handle.y+30,{steps:4});await page.mouse.up();
    expect(Number(await form.getByRole("spinbutton",{name:"Width"}).inputValue())).toBeGreaterThan(width+.3);
    // One undo per action: resize, arrow key, drag.
    for(let i=0;i<3;i++)await page.getByRole("button",{name:"Undo"}).click();
    expect((await box.boundingBox())!.x).toBeCloseTo(before.x,0);
    await page.getByRole("button",{name:"Redo"}).click();
    expect((await box.boundingBox())!.x).toBeGreaterThan(before.x+90);

    // A real picture, drawn here so no binary file is needed in the repository.
    const png=Buffer.from(await page.evaluate(()=>{const c=document.createElement("canvas");c.width=400;c.height=200;const d=c.getContext("2d")!;d.fillStyle="#2a7";d.fillRect(0,0,400,200);return c.toDataURL("image/png").split(",")[1]!;}),"base64");
    await add.selectOption("image");
    await form.getByLabel("Choose image").setInputFiles({name:"site.png",mimeType:"image/png",buffer:png});
    await expect(preview.locator("img")).toHaveJSProperty("naturalWidth",400);
    await page.getByLabel("Add logo").setInputFiles({name:"logo.png",mimeType:"image/png",buffer:png});
    await expect(preview.locator("img")).toHaveCount(2);
    await page.getByLabel("Replace logo").setInputFiles({name:"bad.png",mimeType:"image/png",buffer:Buffer.from("no")});
    await expect(page.getByRole("alert")).toContainText("can’t be read");

    await add.selectOption("text");
    await form.getByRole("textbox",{name:"Title",exact:true}).fill("Only finance");
    await form.getByRole("combobox",{name:"When"}).selectOption("industry");
    await form.getByRole("combobox",{name:"Condition"}).selectOption("eq");
    await form.getByLabel("Value").fill("Finance");
    await expect(slides.getByText("Hidden for this record")).toBeVisible();

    await page.getByRole("button",{name:"Save as template"}).click();
    await page.getByLabel("Template name").fill("House deck");
    await page.getByLabel("Share with the workspace").check();
    await page.getByRole("button",{name:"Save template"}).click();
    await expect(page.getByText("Template saved.")).toBeVisible();
    const get=async(name:string)=>{const started=page.waitForEvent("download");await page.getByRole("button",{name}).click();const file=await started;return {name:file.suggestedFilename(),text:(await readFile(await file.path())).toString("latin1")};};
    const deck=await get("Download PowerPoint"),word=await get("Download Word");
    expect(deck.name).toBe("Canvas-Hall.pptx");expect(word.name).toBe("Canvas-Hall.docx");
    for(const file of [deck,word]){expect(file.text).toContain("Plan Sport");expect(file.text).toContain("media/image1.png");expect(file.text).not.toContain("Only finance");}
    await page.reload();
    await page.getByRole("combobox",{name:"Template"}).selectOption({label:"House deck"});
    await expect(page.getByRole("button",{name:"Delete template"})).toBeVisible();
    await slides.getByRole("button",{name:/Highlights/}).click();
    for(const w of [1440,320]){
      await page.setViewportSize({width:w,height:900});
      await preview.getByRole("button",{name:/Plan/}).click();
      if(process.env.TERR_LAYOUT_PREVIEW)await page.screenshot({path:test.info().outputPath("free-"+w+".png"),fullPage:true});
      expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(w);
    }
    await page.getByRole("button",{name:"Delete template"}).click();
    await page.getByRole("button",{name:"Confirm delete"}).click();
    await expect(page.getByRole("option",{name:"House deck"})).toHaveCount(0);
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
