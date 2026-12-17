import {test,expect} from "@playwright/test";
import {state,storageFor} from "./helpers.js";
test.use({storageState:storageFor("owner"),trace:"off",screenshot:"off"});
test("update workspace settings and invite a member",async({page,browser})=>{
  await page.goto("/admin");
  await page.getByLabel("Currency").fill("EUR");
  await page.getByText("Save settings").click();
  await expect(page.getByText("Settings saved.")).toBeVisible();
  await page.getByRole("link",{name:"Members",exact:true}).click();
  await page.getByLabel("Display name").fill("Guest");
  await page.getByLabel("Email").fill("guest@example.test");
  await page.getByRole("combobox",{name:"Role",exact:true}).first().selectOption("sales_rep");
  await page.getByText("Add member").click();
  const link=await page.locator(".setup-key").innerText();
  await page.getByText("Done",{exact:true}).click();
  const guest=await browser.newPage({storageState:{cookies:[],origins:[]}});
  await guest.goto(link);
  await expect(guest.getByLabel("Invitation code")).toBeVisible();
  expect(await guest.getByLabel("Invitation code").inputValue().then(v=>v.length>0)).toBe(true);
  await guest.close();
});
test("grant and revoke a record share",async({page})=>{
  await page.goto("/accounts");
  await page.getByText("Sample Reject",{exact:true}).click();
  await page.getByText("Share record").click();
  await page.getByLabel("Person or team").selectOption("user:"+state().rep.userId);
  await page.getByText("Grant access").click();
  await page.getByText("Revoke",{exact:true}).click();
  await expect(page.getByText("Revoke",{exact:true})).toHaveCount(0);
});

test("admin navigation separates schema from business records",async({page})=>{
  await page.goto("/");
  const nav = page.getByRole("navigation",{name:"Workspace sections"});
  await expect(nav.getByText(/^(Objects|Connections)$/)).toHaveCount(0);
  await page.getByRole("link",{name:"Admin",exact:true}).click();
  const admin = page.getByRole("navigation",{name:"Administration"});
  await expect(admin.getByText("Accounts")).toHaveCount(0);
  await admin.getByText("Connections").click();
  await expect(page.getByText("Enable MCP connections")).toBeVisible();
  await admin.getByText("Objects").click();
  await page.getByText("New object",{exact:true}).click();
  await page.getByLabel("Display label").fill("Venues");
  await page.getByLabel("API name",{exact:true}).fill("venue");
  await page.getByText("Create object",{exact:true}).click();
  await page.getByText("New field",{exact:true}).click();
  await page.getByLabel("Display label").fill("Court count");
  await page.getByLabel("API name",{exact:true}).fill("court_count");
  await page.getByLabel("Field type").selectOption("number");
  await page.getByText("Create field",{exact:true}).click();
  await expect(page.getByText("Court count",{exact:true})).toBeVisible();
  await page.getByText("View records in CRM").click();
  await expect(page).toHaveURL(/\/objects\/venue$/);
  await expect(nav).toBeVisible();
});

test("business users keep personal revocation without admin routes",async({browser})=>{
  const page=await browser.newPage({storageState:storageFor("rep")});
  await page.goto("/");
  await expect(page.getByRole("navigation",{name:"Workspace sections"})).toBeVisible();
  await expect(page.getByRole("link",{name:"Admin",exact:true})).toHaveCount(0);
  for (const route of ["/admin","/admin/objects","/admin/members","/admin/connections"]) {
    await page.goto(route);
    await expect(page.getByRole("heading",{name:"Page not found"})).toBeVisible();
  }
  await page.getByRole("button",{name:/^Account:/}).click();
  await page.getByText("My connections",{exact:true}).click();
  await expect(page.getByRole("heading",{name:"My connections"})).toBeVisible();
  await expect(page.getByText("Enable MCP connections")).toHaveCount(0);
  await page.close();
});

test("object manager preserves stored choice values and updates the business form",async({page})=>{
  await page.goto("/admin/objects");
  await page.getByText("New object",{exact:true}).click();
  await page.getByLabel("Display label").fill("Bookings");
  await page.getByLabel("API name",{exact:true}).fill("booking");
  await page.getByText("Create object",{exact:true}).click();
  await page.getByRole("button",{name:"Edit object"}).click();
  await page.getByLabel("Display label").fill("Reservations");
  await page.getByText("Save object").click();
  await expect(page.getByRole("heading",{name:"Reservations"})).toBeVisible();
  for(const [key,kind] of [["capacity","currency"],["venue_link","reference"],["category","picklist"]] as const){
    await page.getByText("New field",{exact:true}).click();
    await page.getByLabel("Display label").fill(key);
    await page.getByLabel("API name",{exact:true}).fill(key);
    await page.getByLabel("Field type").selectOption(kind);
    if(kind==="currency") await page.getByRole("textbox",{name:"Currency"}).fill("EUR");
    if(kind==="reference") await page.getByLabel("Related object").selectOption("account");
    if(kind==="picklist"){
      await page.getByLabel("Choice 1 label").fill("Open");
      await page.getByLabel("Choice 1 value").fill("open");
    }
    await page.getByText("Create field",{exact:true}).click();
    await expect(page.getByRole("button",{name:"Edit "+key})).toBeVisible();
  }
  await page.getByRole("button",{name:"Edit category"}).click();
  await page.getByLabel("Display label").fill("Status");
  await expect(page.getByLabel("Choice 1 value")).toHaveAttribute("readonly","");
  await page.getByLabel("Choice 1 label").fill("Available");
  await page.getByText("Add choice").click();
  await page.getByLabel("Choice 2 label").fill("Booked");
  await page.getByLabel("Choice 2 value").fill("booked");
  await page.getByText("Save field").click();
  await expect(page.getByRole("button",{name:"Edit Status"})).toBeVisible();
  await page.goto("/objects/booking/new");
  await expect(page.getByLabel("Status",{exact:true}).locator('option[value="open"]')).toHaveText("Available");
  await expect(page.getByLabel("Status",{exact:true}).locator('option[value="booked"]')).toHaveText("Booked");
});

test("configure a pipeline and assign a deal type",async({page})=>{
  await page.goto("/admin/pipelines");
  await page.getByText("New pipeline",{exact:true}).click();
  await page.getByLabel("Display label").fill("Partnerships");
  await page.getByLabel("API name",{exact:true}).fill("partnerships");
  await page.getByText("Save pipeline",{exact:true}).click();
  const pipeline=page.locator("article").filter({hasText:"Partnerships"});
  await pipeline.getByText("Add stage").click();
  await pipeline.getByLabel("Display label").fill("In review");
  await pipeline.getByLabel("API name",{exact:true}).fill("review");
  await pipeline.getByLabel("Probability (%)").fill("30");
  await pipeline.getByText("Save stage").click();
  await expect(pipeline.getByText("Open · 30%")).toBeVisible();
  await pipeline.getByText("Edit stage").click();
  await pipeline.getByLabel("Probability (%)").fill("40");
  await pipeline.getByText("Save stage").click();
  await expect(pipeline.getByText("Open · 40%")).toBeVisible();
  await page.goto("/admin/objects/deal");
  await page.getByText("New record type").click();
  await page.getByLabel("Type label").fill("Partner deal");
  await page.getByLabel("API name",{exact:true}).fill("partner_deal");
  await page.getByRole("combobox",{name:"Pipeline",exact:true}).selectOption({label:"Partnerships"});
  await page.getByText("Save record type").click();
  const type=page.locator("article").filter({hasText:"Partner deal"});
  await type.getByText("Assignments (0)").click();
  await type.getByLabel("Role or permission set API name").fill("sales_rep");
  await type.getByText("Assign",{exact:true}).click();
  await expect(type.getByText("Assignments (1)")).toBeVisible();
  await page.goto("/deals/new");
  await expect(page.getByRole("combobox",{name:"Pipeline",exact:true}).locator("option").filter({hasText:"Partnerships"})).toHaveCount(1);
  await expect(page.getByRole("combobox",{name:"Record type"}).locator("option").filter({hasText:"Partner deal"})).toHaveCount(1);
});

test("configure a role, grant a permission set and manage team membership",async({page,browser})=>{
  await page.goto("/admin/access");
  const create=async(kind:string,name:string)=>{
    await page.getByRole("button",{name:"New role, set or team"}).click();
    await page.getByRole("combobox",{name:"Kind",exact:true}).selectOption(kind);
    await page.getByLabel("Display label",{exact:true}).fill(name);
    await page.getByLabel("API name",{exact:true}).fill(name);
    await page.getByRole("button",{name:"Create",exact:true}).click();
    await expect(page.getByRole("combobox",{name:"Role, permission set or team",exact:true}).locator("option:checked")).toHaveText(name);
  };
  await create("role","test_access_role");
  await page.getByRole("combobox",{name:"Read",exact:true}).selectOption("team");
  await page.getByRole("combobox",{name:"Phone",exact:true}).selectOption("hidden");
  await page.getByRole("button",{name:"Save permissions"}).click();
  await expect(page.getByText("Permissions saved.")).toBeVisible();
  await page.reload();
  await page.getByRole("combobox",{name:"Role, permission set or team",exact:true}).selectOption({label:"test_access_role"});
  await expect(page.getByRole("combobox",{name:"Phone",exact:true})).toHaveValue("hidden");
  await create("set","test_access_set");
  const member=page.locator(".access-member").filter({hasText:state().rep.name});
  await member.getByText("Grant set").click();
  await member.getByText("Revoke set").click();
  await expect(member.getByText("Grant set")).toBeVisible();
  await create("team","test_access_team");
  await member.getByText("Add to team").click();
  await member.getByText("Remove from team").click();
  await expect(member.getByText("Add to team")).toBeVisible();
  const rep=await browser.newPage({storageState:storageFor("rep")});
  await rep.goto("/admin/access");
  await expect(rep.getByRole("button",{name:"New role, set or team"})).toHaveCount(0);
  await rep.close();
});

test("configure standard sharing and AI limits, check record privacy and audit history",async({page})=>{
  await page.goto("/admin/objects/contact");
  await page.getByRole("button",{name:"Edit object"}).click();
  await page.getByRole("combobox",{name:"Default sharing"}).selectOption("team_read");
  await page.getByRole("button",{name:"Save object"}).click();
  await page.getByRole("button",{name:"Edit object"}).click();
  await expect(page.getByRole("combobox",{name:"Default sharing"})).toHaveValue("team_read");
  await page.getByRole("combobox",{name:"Default sharing"}).selectOption("private");
  await page.getByRole("button",{name:"Save object"}).click();
  await expect(page.getByRole("button",{name:"Save object"})).toHaveCount(0);
  await page.getByRole("link",{name:"AI policy",exact:true}).click();
  await page.getByRole("combobox",{name:"AI access"}).selectOption("read");
  await page.getByRole("button",{name:"Save object policy"}).click();
  await expect(page.getByText("Object policy saved.")).toBeVisible();
  const phone=page.getByRole("checkbox",{name:"Block Phone",exact:true});
  await phone.click();
  await expect(phone).toBeChecked();
  await page.reload();
  await expect(phone).toBeChecked();
  await expect(page.getByRole("combobox",{name:"AI access"})).toHaveValue("read");
  await phone.click();
  await expect(phone).not.toBeChecked();
  await page.getByRole("combobox",{name:"AI access"}).selectOption("propose");
  await page.getByRole("button",{name:"Save object policy"}).click();
  await expect(page.getByText("Object policy saved.")).toBeVisible();
  await page.goto("/accounts");
  await page.getByText("Sample Reject",{exact:true}).click();
  await page.getByRole("button",{name:"AI privacy"}).click();
  await page.getByText("Exclude record from AI").click();
  await page.getByText("Remove individual exclusion").click();
  await expect(page.getByText("Exclude record from AI")).toBeVisible();
  await page.goto("/admin/audit");
  await page.getByLabel("Command contains").fill("ai_exclusion.set");
  await page.getByRole("button",{name:"Filter log"}).click();
  await expect(page.getByRole("cell",{name:"ai_exclusion.set",exact:true}).first()).toBeVisible();
  await expect(page.getByRole("cell",{name:"account.create"})).toHaveCount(0);
  await page.getByRole("button",{name:"Verify audit chain"}).click();
  await expect(page.getByText(/Verified .* entries/)).toBeVisible();
});
