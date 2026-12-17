import { expect,test } from "@playwright/test";
import { postCommand,storageFor } from "./helpers.js";
test.use({storageState:storageFor("owner")});

test("extended fields preserve addresses, numeric values and contact preferences when collapsed",async({page})=>{
  const field=(name:string)=>page.getByLabel(name,{exact:true});
  const save=()=>page.getByRole("button",{name:"Save changes",exact:true}).click();
  const edit=page.getByRole("button",{name:"Edit details"});
  const address=page.locator("summary").filter({hasText:"Billing address"});
  await page.setViewportSize({width:320,height:820});
  await page.goto("/accounts/new");
  await field("Name").fill("Elm Courtyard");
  await page.getByText("Company details",{exact:true}).click();
  await field("Employee count").fill("17");
  await field("Annual revenue").fill("12345.60");
  await field("Revenue currency").fill("eur");
  await address.click();
  await field("Billing address city").fill("Harbor");
  await field("Billing address country").fill("de");
  await field("Billing address postal code").fill("01234");
  await page.getByText("Ownership",{exact:true}).click();
  await expect(page.getByRole("combobox",{name:"Team",exact:true})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(320);
  await address.click();
  await save();
  await expect(edit).toBeVisible();
  const id=new URL(page.url()).pathname.split("/").pop();
  await edit.click();
  await address.click();
  await expect(field("Billing address postal code")).toHaveValue("01234");
  await field("Billing address city").fill("Valley");
  await save();
  await expect(edit).toBeVisible();
  const account=await postCommand(page.request,"account.get",{id});
  expect((await account.json()).result).toMatchObject({
    billing_address:{country:"DE",postal_code:"01234",city:"Valley"},employee_count:17,annual_revenue:"12345.60",annual_revenue_currency:"EUR"
  });
  await page.goto("/contacts/new");
  await field("Last name").fill("Hillcourt");
  await page.getByText("Contact preferences").click();
  await field("Language").fill("es");
  await field("Lawful basis").selectOption("contract");
  await field("Do not contact").selectOption("true");
  await save();
  await expect(edit).toBeVisible();
  await edit.click();
  await page.getByText("Contact preferences").click();
  await expect(field("Language")).toHaveValue("es");
  await expect(field("Do not contact")).toHaveValue("true");
  await expect(field("Lawful basis")).toHaveValue("contract");
});

test("a record type restricts choices, asks for required details and displays its label",async({page})=>{
  const run=async(name:string,data:object)=>{
    const res=await postCommand(page.request,name,data);
    expect(res.status(),name).toBe(200);
    return (await res.json() as {result:{id:string}}).result.id;
  };
  await run("object.create",{api_name:"training_site",label:{en:"Training site"}});
  await run("field.create",{object:"training_site",api_name:"facility",label:{en:"Facility"},type:"picklist",
    options:{values:[{value:"indoors",label:{en:"Indoor"}},{value:"outdoors",label:{en:"Outdoor"}}]}});
  const type=await run("record_type.create",{object:"training_site",api_name:"inside",label:{en:"Indoor venue"},
    required_fields:["facility"],picklist_values:{facility:["indoors"]}});
  await page.goto("/objects/training_site/new");
  await page.getByLabel("Name",{exact:true}).fill("Maple Court");
  await page.getByRole("combobox",{name:"Record type"}).selectOption(type);
  const choice=page.getByRole("combobox",{name:"Facility"});
  await expect(choice.locator("option").filter({hasText:"Outdoor"})).toHaveCount(0);
  await page.getByRole("button",{name:"Save changes"}).click();
  await expect(page.getByText("Check Facility.")).toBeVisible();
  await choice.selectOption("indoors");
  await page.getByRole("button",{name:"Save changes"}).click();
  await expect(page.getByRole("heading",{name:"Maple Court"})).toBeVisible();
  await expect(page.getByText("Indoor venue",{exact:true})).toBeVisible();
});
