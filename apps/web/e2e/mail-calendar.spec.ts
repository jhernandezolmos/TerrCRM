import { expect,test } from "@playwright/test";
import { postCommand,state,storageFor } from "./helpers.js";

test.use({storageState:storageFor("owner")});

test("connections and calendar offer two offline previews, drafts never write or send",async({page})=>{
  const writes:string[]=[];
  const external:string[]=[];
  const origin=state().origin;
  await page.route("**/*",route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin){external.push(url.origin);return route.abort();}
    if(/(task|activity)\.create|mail_calendar\.(begin|finish)/.test(url.pathname))writes.push(url.pathname);
    return route.continue();
  });
  await page.goto("/admin/connections");
  await expect(page.getByText("Live access off")).toHaveCount(2);
  await expect(page.getByRole("button",{name:/Continue with/})).toHaveCount(0);
  const google=page.getByRole("article",{name:"Google"});
  await google.getByText("Setup details").click();
  await expect(google.getByText(origin+"/connections/return/google")).toBeVisible();
  await google.getByRole("link",{name:"Preview Google sample"}).click();
  await expect(page.getByText("Sample data · No account connected")).toBeVisible();
  await expect(page.getByText("Equipment delivery window")).toBeVisible();
  await page.getByRole("button",{name:"Preview task"}).first().click();
  await expect(page.getByLabel("Subject",{exact:true})).toHaveValue("Confirm the trial session");
  await page.getByLabel("Subject",{exact:true}).fill("Trial session follow-up");
  await page.getByLabel("Subject",{exact:true}).press("Enter");
  await expect(page.getByRole("button",{name:"Create task"})).toHaveCount(0);
  await page.getByRole("button",{name:"Close draft"}).click();
  await page.getByRole("button",{name:"Close preview"}).click();
  await expect(page).toHaveURL(/\/mail-calendar$/);
  await page.goto("/calendar");
  await page.getByRole("link",{name:"Mail and calendar"}).click();
  await page.setViewportSize({width:320,height:780});
  await expect(page.getByText("Live access off")).toHaveCount(2);
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBe(320);
  await page.getByRole("link",{name:"Preview Microsoft sample"}).click();
  await expect(page.getByRole("heading",{name:"Microsoft sample"})).toBeVisible();
  await page.getByRole("button",{name:"Preview activity"}).click();
  await expect(page.getByLabel("Subject",{exact:true})).toHaveValue("Courtside planning session");
  await expect(page.getByLabel("Duration in minutes")).toHaveValue("60");
  await expect(page.getByRole("button",{name:"Save activity"})).toHaveCount(0);
  await expect.poll(()=>page.evaluate(()=>document.documentElement.scrollWidth)).toBe(320);
  await page.getByRole("button",{name:"Close draft"}).click();
  expect(external).toEqual([]);
  expect(writes).toEqual([]);
  const blocked=await postCommand(page.request,"mail_calendar.begin",{provider:"google",mail:true,calendar:false});
  expect(blocked.status()).toBe(403);
});

test("an unsolicited OAuth callback strips parameters, reads nothing and permits a fresh start",async({page})=>{
  let reads=0;
  page.on("request",r=>{if(r.url().endsWith("mail_calendar.finish"))reads++;});
  await page.goto("/connections/return/microsoft?state=unknown&code=synthetic");
  await expect(page).toHaveURL(/\/mail-calendar#declined-microsoft$/);
  await expect(page.getByRole("alert")).toContainText("cancelled or expired");
  await page.getByRole("button",{name:"Choose provider"}).click();
  await expect(page.getByText("Live access off")).toHaveCount(2);
  await page.goto("/mail-calendar#ready-google");
  await expect(page.getByRole("alert")).toContainText("cancelled or expired");
  expect(reads).toBe(0);
});

test("explicit one-time read with a simulated return and a manual save",async({page})=>{
  const {origin,owner,tenant}=state();
  const ticket="x".repeat(43);
  let reads=0;
  await page.route("**/api/commands/mail_calendar.finish",route=>{
    reads++;
    expect(route.request().postDataJSON()).toEqual({provider:"google",state:ticket});
    return route.fulfill({json:{status:"executed",result:{mail:[{subject:"Review equipment list",from:"sample@example.test",received:"2026-03-01T10:00:00Z"}],calendar:[]}}});
  });
  await page.goto("/mail-calendar");
  await page.evaluate(p=>sessionStorage.setItem("terr.mail.pending",JSON.stringify(p)),{
    provider:"google",userId:owner.userId,tenantId:tenant.id,state:ticket,mail:true,calendar:false,expires:Date.now()+60_000
  });
  await page.goto(origin+"/mail-calendar#ready-google");
  const load=page.getByRole("button",{name:"Load preview"});
  await expect(load).toBeVisible();
  expect(reads).toBe(0);
  await load.click();
  await expect(page.getByText("Review equipment list")).toBeVisible();
  await expect(page.getByRole("heading",{name:"Next 7 days"})).toHaveCount(0);
  expect(await page.evaluate(()=>sessionStorage.getItem("terr.mail.pending"))).toBeNull();
  await page.getByRole("button",{name:"Draft task"}).click();
  await expect(page.getByLabel("Subject",{exact:true})).toHaveValue("Review equipment list");
  await page.getByRole("button",{name:"Create task"}).click();
  await expect(page.getByRole("link",{name:"View saved task"})).toBeVisible();
  await page.getByRole("button",{name:"Close preview"}).click();
  await expect(page.getByText("Review equipment list")).toHaveCount(0);
  await page.goto(origin+"/mail-calendar#ready-google");
  await expect(page.getByRole("alert")).toContainText("cancelled or expired");
  expect(reads).toBe(1);
});

test("consent requires selecting sources and rejects a provider redirect to any other host",async({page})=>{
  const origin=state().origin;
  const attempts:string[]=[];
  await page.route("**/*",route=>{
    const url=new URL(route.request().url());
    if(url.origin!==origin){attempts.push(url.origin);return route.abort();}
    if(url.pathname.endsWith("/mail_calendar.status"))return route.fulfill({json:{status:"executed",result:{providers:[{provider:"google",enabled:true}]}}});
    if(url.pathname.endsWith("/mail_calendar.begin")){
      expect(route.request().postDataJSON()).toEqual({provider:"google",mail:false,calendar:true});
      const token="y".repeat(43);
      return route.fulfill({json:{status:"executed",result:{state:token,url:"https://accounts.google.com.example.test/o/oauth2/v2/auth?state="+token+"&redirect_uri="+origin+"/connections/return/google"}}});
    }
    return route.continue();
  });
  await page.goto("/mail-calendar");
  const button=page.getByRole("button",{name:"Continue with Google"});
  await expect(button).toBeDisabled();
  await page.getByLabel("Next 7 days, up to 25 events").check();
  await button.click();
  await expect(page.getByRole("alert")).toContainText("Couldn’t open Google");
  expect(attempts).toEqual([]);
  expect(await page.evaluate(()=>sessionStorage.getItem("terr.mail.pending"))).toBeNull();
});
