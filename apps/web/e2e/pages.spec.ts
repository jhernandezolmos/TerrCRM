import {test,expect,type Page} from "@playwright/test";
import {postCommand,storageFor} from "./helpers.js";
test.use({storageState:storageFor("owner")});
async function publish(page:Page){
  await page.getByRole("button",{name:"Review & publish"}).click();
  await page.getByLabel("I reviewed").check();
  await page.getByRole("button",{name:"Publish now"}).click();
  await expect(page.getByText("Published. The reviewed version is now live.")).toBeVisible();
}
test("upload a private file, bind a field, publish and read current values",async({page})=>{
  const name="Page Studio Fixture";
  const created=(await (await postCommand(page.request,"account.create",{name})).json()).result;
  await page.goto("/admin/pages/new");
  await page.getByLabel("HTML file",{exact:true}).setInputFiles({name:"accounts-book.html",mimeType:"text/html",buffer:Buffer.from('<title>Accounts book</title><h2>Directory</h2><section id="rows"></section>')});
  await page.getByRole("button",{name:"Connect data"}).click();
  const dlg=page.getByRole("dialog");
  await dlg.getByRole("combobox",{name:"Object",exact:true}).selectOption("account");
  await dlg.getByRole("checkbox",{name:"Name",exact:true}).check();
  await dlg.getByLabel("Element ID").fill("rows");
  await dlg.getByRole("combobox",{name:"Rows per load"}).selectOption("100");
  await dlg.getByRole("button",{name:"Add connection"}).click();
  await page.getByRole("button",{name:"Save & preview"}).click();
  await expect(page.frameLocator("iframe").locator("#rows")).toContainText(name,{timeout:10000});
  await publish(page);
  await page.getByText("Open live page").click();
  const f=page.frameLocator("iframe");
  await expect(f.locator("#rows")).toContainText(name);
  expect((await postCommand(page.request,"account.update",{id:created.id,version:created.version,name:"Updated studio fixture"})).ok()).toBeTruthy();
  await page.getByRole("button",{name:"Refresh data"}).click();
  await expect(f.locator("#rows")).toContainText("Updated studio fixture");
  await f.getByText("Updated studio fixture").click();
  await expect(page).toHaveURL(/accounts\//);
});
test("isolates guest JS, limits capabilities and renders script results",async({page})=>{
  // The preceding tests share one owner. Refill the actual API bucket (60 burst,
  // 600/min) so this zero-console-error check starts with an independent budget.
  await new Promise(resolve=>setTimeout(resolve,60*60_000/600));
  const errors:string[]=[];
  page.on("pageerror",e=>errors.push(e.message));
  page.on("console",m=>{if(m.type()==="error")errors.push(m.text().slice(0,120));});
  await page.goto("/admin/pages/new");
  await page.getByLabel("Title",{exact:true}).fill("Safe call");
  await page.getByLabel("HTML, inline CSS").fill(`<div id="result">Starting</div><script>
    const APIs=[typeof top,typeof parent,typeof fetch,typeof XMLHttpRequest,typeof WebSocket,typeof Worker,typeof Image,typeof RTCPeerConnection,typeof location,typeof document.cookie,typeof localStorage,typeof open,typeof eval];
    const c=await terr.context();
    document.getElementById("result").textContent=APIs.every(x=>x==="undefined")?c.kind+" isolated":"unsafe";
  </script>`);
  await page.getByText("Save & preview").click();
  await expect(page.frameLocator("iframe").locator("#result")).toHaveText("page isolated",{timeout:9000}).catch(e=>{throw Error(errors.join(" / ")+e.message)});
  await expect(page.locator("iframe")).toHaveAttribute("sandbox","allow-scripts");
  expect(errors).toEqual([]);
});
test("rejects remote sources and shows useful validation",async({page})=>{
  await page.goto("/admin/pages/new");
  await page.getByLabel("HTML, inline CSS").fill('<img src="https://invalid.example/photo.png">');
  await page.getByRole("button",{name:"Check HTML"}).click();
  await expect(page.getByRole("alert")).toContainText("Remove src");
  await expect(page.locator("iframe")).toHaveCount(0);
});

test("place a live sidebar and require human confirmation to log a call",async({page})=>{
  const account=(await (await postCommand(page.request,"account.create",{name:"Placed account",industry:"Recreation"})).json()).result;
  for (const kind of ["widget","action"]) {
    await page.goto("/admin/pages/new?template="+kind);
    await page.getByRole("button",{name:"Save & preview"}).click();
    await expect(page.getByRole("heading",{name:"Preview · v1"})).toBeVisible();
    await publish(page);
    await page.getByRole("button",{name:"Add placement"}).click();
    await expect(page.getByText("Placement added.")).toBeVisible();
  }
  await page.goto("/accounts/"+account.id);
  await expect(page.frameLocator('iframe[title="Account brief"]').getByText("Recreation")).toBeVisible();
  const placed=page.getByRole("button",{name:"Log a call",exact:true});
  await expect(placed).toBeVisible();
  for(const width of [320,390,1440]){
    await page.setViewportSize({width,height:820});
    const buttons=await page.locator(".record-intro button").evaluateAll(items=>items.map(el=>el.getBoundingClientRect()));
    expect(buttons).toHaveLength(3);
    for(const button of buttons){
      expect(button.height).toBeGreaterThanOrEqual(44);
      expect(button.right).toBeLessThanOrEqual(width);
    }
    if(width===1440)expect(buttons[0]!.top).toBe(buttons[1]!.top);
    else expect(buttons[1]!.top-buttons[0]!.bottom).toBeGreaterThanOrEqual(8);
  }
  await placed.click();
  const action=page.frameLocator('iframe[title="Log a call"]');
  await action.locator("#note").fill("Synthetic call note");
  await action.getByText("Review call").click();
  const approval=page.getByRole("dialog",{name:"Review change"});
  await expect(approval).toContainText("Synthetic call note");
  await approval.getByText("Cancel").click();
  await expect(action.locator("#result")).toContainText("cancelled");
  await action.getByText("Review call").click();
  await approval.getByText("Confirm change").click();
  await expect(action.locator("#result")).toHaveText("Call logged.");
  const linked=await postCommand(page.request,"activity.for_record",{object_type:"account",record_id:account.id});
  expect((await linked.json()).result.items.filter((r:{body:string})=>r.body==="Synthetic call note")).toHaveLength(1);
});
