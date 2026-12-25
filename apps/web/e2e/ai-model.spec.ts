import { expect,test } from "@playwright/test";
import { postCommand,state,storageFor } from "./helpers.js";

test.use({storageState:storageFor("owner")});
test("an admin connects a model, a person drafts slide text and decides whether to use it",async({page})=>{
  const response=await postCommand(page.request,"account.create",{name:"Draft Hall",industry:"Sport"});
  const {result}=await response.json() as {result:{id:string}};
  const present="/present/account/"+result.id;
  await page.goto(present);
  const slides=page.getByRole("navigation",{name:"Slides"});
  await slides.getByRole("button",{name:/Next steps/}).click();
  await expect(page.getByRole("textbox",{name:"Text",exact:true})).toBeVisible();
  await expect(page.getByRole("button",{name:/with AI/})).toHaveCount(0);

  await page.goto("/admin/policy");
  const panel=page.getByRole("article",{name:"Your own AI model"});
  await panel.getByLabel("API address").fill(state().model+"/v1");
  await panel.getByLabel("Model name").fill("test-model");
  await panel.getByLabel("API key").fill("not-a-real-key");
  await panel.getByLabel("Monthly limit in tokens").fill("200000");
  await panel.getByRole("button",{name:"Save connection"}).click();
  await expect(panel.getByText("Connection saved.")).toBeVisible();
  await expect(panel.getByLabel("API key")).toHaveValue("");
  await panel.getByRole("button",{name:"Test connection"}).click();
  await expect(panel.getByText("The model answered.")).toBeVisible();
  await panel.getByRole("button",{name:"Turn on",exact:true}).click();
  await panel.getByRole("button",{name:"Turn on drafting"}).click();
  await expect(panel.getByText(/Drafting is on/)).toBeVisible();
  await expect(panel.getByText(/Used this month: 120 of 200,000/)).toBeVisible();
  for(const width of [1440,320]){
    await page.setViewportSize({width,height:900});
    if(process.env.TERR_LAYOUT_PREVIEW)await panel.screenshot({path:test.info().outputPath("model-"+width+".png")});
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(width);
  }

  await page.setViewportSize({width:1440,height:900});
  await page.goto(present);
  await slides.getByRole("button",{name:/Next steps/}).click();
  const box=page.getByRole("textbox",{name:"Text",exact:true}),before=await box.inputValue();
  await page.getByRole("button",{name:"Write text with AI"}).click();
  await page.getByLabel("What should it say?").fill("Two points for the visit");
  await expect(page.getByText(/Sends your request, the text in this box and field names to/)).toBeVisible();
  await page.getByRole("button",{name:"Write draft"}).click();
  await expect(page.getByText("Check names, figures and promises")).toBeVisible();
  await expect(box).toHaveValue(before);
  if(process.env.TERR_LAYOUT_PREVIEW)await page.screenshot({path:test.info().outputPath("draft.png"),fullPage:true});
  await page.getByRole("button",{name:"Use this text"}).click();
  await expect(page.getByRole("region",{name:"Preview"}).getByText("Draft Hall wants a better Sport offer")).toBeVisible();
  await page.getByRole("button",{name:"Undo"}).click();
  await expect(box).toHaveValue(before);

  await page.getByRole("link",{name:"← Back to record"}).click();
  await page.goto("/admin/policy");
  await panel.getByRole("button",{name:"Remove",exact:true}).click();
  await panel.getByRole("button",{name:"Confirm removal"}).click();
  await expect(panel.getByText("Connection removed.")).toBeVisible();
});
