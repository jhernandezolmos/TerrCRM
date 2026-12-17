import { expect, test } from "@playwright/test";
import { state, storageFor } from "./helpers.js";

test.use({ storageState: storageFor("owner") });

test("create and edit a custom record using metadata, preserving untouched values", async ({ page }) => {
  const run = async (name:string, data:object) => {
    const res = await page.request.post("/api/commands/"+name,{headers:{origin:state().origin},data});
    expect(res.status(), name).toBe(200);
    return (await res.json() as {result:{custom:Record<string,unknown>}}).result;
  };
  const object = "project";
  await run("object.create",{api_name:object,label:{en:"Projects"}});
  const createField = (api_name:string,type:string,en:string,extra:object={}) =>
    run("field.create",{object,api_name,type,label:{en},...extra});
  await createField("project_code","text","Project code",{required:true});
  await createField("funded","boolean","Funded");
  await createField("budget","currency","Budget",{options:{currency:"EUR"}});
  await createField("phase","picklist","Phase",{default_value:"start",options:{values:[
    {value:"start",label:{en:"Start"}},{value:"finish",label:{en:"Finish"}},
  ]}});
  await page.goto("/objects");
  await page.getByRole("link",{name:"Projects"}).click();
  await page.getByText("New project",{exact:true}).click();
  await page.getByLabel("Name",{exact:true}).fill("Trial rollout");
  await page.getByText("Save changes").click();
  await expect(page.getByText("Check Project code.")).toBeVisible();
  await page.getByLabel("Project code").fill("Blue");
  await page.getByLabel("Funded").selectOption("false");
  await page.getByLabel("Budget amount").fill("100.50");
  await page.getByText("Save changes").click();
  await expect(page.getByRole("complementary").getByText("Start",{exact:true})).toBeVisible();
  await expect(page.getByText("100.50 EUR",{exact:true})).toBeVisible();
  await page.getByText("Edit details").click();
  await page.getByLabel("Phase").selectOption("finish");
  await page.getByText("Save changes").click();
  await expect(page.getByRole("complementary").getByText("Finish",{exact:true})).toBeVisible();
  const id = new URL(page.url()).pathname.split("/").pop();
  expect((await run("record.get",{id,object})).custom).toEqual({
    project_code:"Blue",phase:"finish",funded:false,budget:{amount:"100.50",currency:"EUR"},
  });
});
