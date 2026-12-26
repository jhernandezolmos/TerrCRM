import type { Kind, Manifest, Slot } from "./types.js";
export type Draft={title:string;slug:string;html:string;manifest:Manifest};
export function defaults(kind:Kind):Manifest{
  const slots:Slot[]=kind==="page"||kind==="app"?[]:kind==="widget"?["record.sidebar"]:["record.header"];
  return {kind,description:"",objects:kind==="page"||kind==="app"?[]:["account"],slots,reads:[],writes:[],storage:{page:false,user:false,record:false}};
}
export const slugFor=(title:string)=>title.normalize("NFD").replace(/\p{M}/gu,"").toLowerCase().replace(/[^a-z0-9]+/g,"-").slice(0,80).replace(/^-+|-+$/g,"");
export function blank(kind:Kind):Draft {
  return {title:"",slug:"",html:"",manifest:defaults(kind)};
}
const page:Draft={
  title:"Deal review",slug:"deal-review",
  manifest:{...defaults("page"),description:"Browse the deals you can see and open a record for details.",reads:["deal.list"]},
  html:`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <title>Deal review</title>
  <style>
    .overview {display:grid;grid-template-columns:1fr auto;align-items:center;gap:24px;
      padding:24px;background:var(--terr-color-brand-midnight);color:white;border-radius:12px}
    .overview p {color:#dcd6f7;margin-top:8px;max-width:42ch}
    .overview .t-stat {min-width:100px;border-left:1px solid #536078;padding-left:22px;font-size:32px}
    .overview small {color:#dcd6f7}
    @media(max-width:480px){.overview{grid-template-columns:1fr;gap:12px}.overview .t-stat{border:none;padding:0}}
  </style>
</head>
<body>
  <div class="t-stack">
    <header class="overview">
      <div><h1>Deal review</h1><p>Open a deal to check the next step or update its closing date.</p></div>
      <div class="t-stat"><span data-terr-object="deal" data-terr-mode="count"></span><small>Visible deals</small></div>
    </header>
    <section class="t-card">
      <div data-terr-object="deal" data-terr-fields="name,amount,currency,close_date" data-terr-limit="12"></div>
    </section>
  </div>
</body>
</html>`,
};
const app:Draft={
  title:"Sales desk",slug:"sales-desk",
  manifest:{...defaults("app"),description:"Search your deals, see open value by month and open a record.",reads:["deal.list"]},
  html:`<style>
  .desk{display:grid;gap:16px;padding:20px;max-width:1100px;margin:auto}
  .bar{display:flex;flex-wrap:wrap;gap:12px;align-items:end;justify-content:space-between}
  .cards{display:grid;gap:12px;grid-template-columns:repeat(auto-fill,minmax(230px,1fr))}
  .deal{display:grid;gap:4px;text-align:left;cursor:pointer;font:inherit}
  svg text{font-size:11px;fill:currentColor}
</style>
<div id="app"></div>
<script type="module" data-module="chart.js">
  import { html } from "htm/preact";
  export function Months({data}) {
    const top=Math.max(1,...data.map(d=>d.total));
    return html\`<svg viewBox="0 0 \${data.length*90} 130" height="130" role="img" aria-label="Deal value by closing month">
      \${data.map((d,i)=>html\`<g key=\${d.month}><rect x=\${i*90+10} y=\${105-d.total/top*90} width="60" height=\${d.total/top*90} rx="4" fill="#6951c6"/>
        <text x=\${i*90+40} y="122" text-anchor="middle">\${d.month}</text></g>\`)}</svg>\`;
  }
</script>
<script type="module">
  import { html, render, useEffect, useMemo, useState } from "htm/preact";
  import { Months } from "./chart.js";
  function App() {
    const [deals,setDeals]=useState(null),[search,setSearch]=useState(""),[error,setError]=useState("");
    useEffect(()=>{ terr.query("deal.list",{limit:200}).then(r=>setDeals(r.items),e=>setError(e.message)); },[]);
    const shown=useMemo(()=>(deals??[]).filter(d=>d.name.toLowerCase().includes(search.toLowerCase())),[deals,search]);
    const currency=shown.find(d=>d.currency)?.currency;
    const months=useMemo(()=>{
      const all={};
      for(const d of shown)if(d.close_date&&d.currency===currency)all[d.close_date.slice(0,7)]=(all[d.close_date.slice(0,7)]??0)+Number(d.amount??0);
      return Object.keys(all).sort().slice(0,8).map(month=>({month,total:all[month]}));
    },[shown]);
    if(error)return html\`<p role="alert">\${error}</p>\`;
    if(!deals)return html\`<p>Loading deals…</p>\`;
    return html\`<main class="desk">
      <div class="bar"><div><h1>Sales desk</h1><p class="t-muted">\${shown.length} of \${deals.length} deals you can see</p></div>
        <label class="t-field">Search<input class="t-input" type="search" value=\${search} onInput=\${e=>setSearch(e.target.value)}/></label></div>
      \${months.length>0&&html\`<section class="t-card"><h2>Value by closing month (\${currency})</h2><\${Months} data=\${months}/></section>\`}
      <div class="cards">\${shown.map(d=>html\`<button key=\${d.id} class="t-card deal" onClick=\${()=>terr.open({object:"deal",id:d.id})}>
        <strong>\${d.name}</strong><span>\${d.amount==null?"No amount":Number(d.amount).toLocaleString(undefined,d.currency?{style:"currency",currency:d.currency}:{})}</span>
        <small class="t-muted">\${d.close_date?"Closes "+new Date(d.close_date).toLocaleDateString():"No closing date"}</small></button>\`)}</div>
    </main>\`;
  }
  render(html\`<\${App}/>\`,document.getElementById("app"));
</script>`,
};
const widget:Draft={
  title:"Account brief",slug:"account-brief",
  manifest:{...defaults("widget"),description:"See the current account’s company details in the sidebar.",reads:["account.get"]},
  html:`<section class="t-stack">
  <div data-terr-mode="record" data-terr-object="account"
    data-terr-fields="name,industry,country,website"></div>
</section>`,
};
const action:Draft={
  title:"Log a call",slug:"log-a-call",
  manifest:{...defaults("action"),description:"Add a call note to the open account after reviewing it.",writes:["activity.create"]},
  html:`<div class="t-stack">
  <label class="t-field">What did you discuss?
    <textarea id="note" class="t-input" rows="5" maxlength="4000"></textarea>
  </label>
  <button type="button" class="t-btn t-btn--primary" id="log">Review call</button>
  <p id="result" class="t-muted" role="status"></p>
</div>
<script>
  const ctx = await terr.context();
  const note = document.getElementById("note");
  const button = document.getElementById("log");
  const status = document.getElementById("result");
  button.addEventListener("click", async () => {
    if (!note.value.trim()) { status.textContent = "Enter a note first."; return; }
    button.disabled = true;
    try {
      const out = await terr.run("activity.create", {
        type: "call", subject: "Call", body: note.value,
        links: [{object_type: ctx.object, record_id: ctx.recordId}]
      }, {summary: "Log a call on this account"});
      note.value = "";
      status.textContent = out.status === "executed" ? "Call logged." : "Submitted for approval.";
    } catch (e) { status.textContent = e.message; }
    finally { button.disabled = false; }
  });
</script>`,
};
export const templates={page,app,widget,action};
const embedded=/<script\b(?=[^>]*\bid\s*=\s*["']terr-manifest["'])(?=[^>]*\btype\s*=\s*["']application\/json["'])[^>]*>([\s\S]*?)<\/script\s*>/i;
const list=(v:unknown):string[]=>{
  if(!Array.isArray(v)||v.some(x=>typeof x!=="string"))throw Error("Check the lists in the embedded manifest.");
  return v;
};
/** Treat files as text throughout. DOMParser on an untrusted upload could start a network load. */
export function importText(source:string,filename:string,existing:Draft):Draft {
  if(!source.trim()||source.includes("\0"))throw Error("Choose a nonempty UTF-8 HTML document.");
  const match=source.match(embedded);
  let manifest=existing.manifest;
  if(match){
    let raw:Partial<Manifest>;
    try {raw=JSON.parse(match[1]!);}catch{throw Error("Fix the JSON in the embedded terr-manifest block.");}
    if(!raw||!raw.kind||!Object.hasOwn(templates,raw.kind))throw Error("Choose page, app, widget or action in terr-manifest.");
    const slots=list(raw.slots??[]);
    if(slots.some(x=>!["home","record.sidebar","record.header","list.toolbar"].includes(x)))throw Error("Unknown placement in the manifest.");
    manifest={kind:raw.kind,description:typeof raw.description==="string"?raw.description:"",reads:list(raw.reads??[]),
      writes:list(raw.writes??[]),slots:slots as Slot[],objects:list(raw.objects??[]),
      storage:{user:raw.storage?.user===true,page:raw.storage?.page===true,record:raw.storage?.record===true}};
    source=source.replace(embedded,"").trim();
  }
  const name=existing.title||source.match(/<title[^>]*>([^<]{1,120})<\/title>/i)?.[1]?.trim()||filename.replace(/\.html?$/i,"").replace(/[-_]/g," ").slice(0,120);
  return {title:name,slug:existing.slug||slugFor(name),html:source,manifest};
}
export function htmlFile(d:Draft) {
  const block='<script type="application/json" id="terr-manifest">'+JSON.stringify(d.manifest,null,2).replaceAll("<","\\u003c")+"</script>";
  const text=d.html.replace(embedded,"").trim();
  return /<\/body\s*>/i.test(text)?text.replace(/<\/body\s*>/i,end=>block+end):text+"\n"+block;
}
export function download(name:string,data:string,type="text/html") {
  const url=URL.createObjectURL(new Blob([data],{type:type+";charset=utf-8"}));
  const link=document.createElement("a");
  link.href=url;link.download=name;link.click();
  window.setTimeout(()=>URL.revokeObjectURL(url),2000);
}
