import { readCommand, type Context } from "../pages/studio/types.js";
import type { Notify, Request } from "./vm.js";
type Row=Record<string,unknown> & {custom?:Record<string,unknown>};
const value=(row:Row,key:string)=>{
  const v=Object.hasOwn(row,key) ? row[key] : row.custom && Object.hasOwn(row.custom,key) ? row.custom[key] : null;
  if (v===null||v===undefined||v==="")return "—";
  if(typeof v==="object")return Array.isArray(v)?v.join(", "):JSON.stringify(v);
  return String(v);
};
function el<K extends keyof HTMLElementTagNameMap>(tag:K,text?:string,cls?:string) {
  const node=document.createElement(tag);
  if(text!==undefined)node.textContent=text;
  if(cls)node.className=cls;
  return node;
}
/** Declarative bindings use only text nodes. No field value becomes markup, CSS or a URL. */
export async function connect(node:HTMLElement,context:Context,request:Request,notify:Notify) {
  const source=node;
  const target=source.dataset.terrTarget;
  if(target){
    const mount=document.getElementById(target);
    if(!mount||mount===source||mount.contains(source)||mount.closest("head")){
      node.textContent="The target element is missing. Check its ID.";
      return;
    }
    node=mount;
    source.remove();
  }
  const object=source.dataset.terrObject!;
  const mode=source.dataset.terrMode;
  const fields=(source.dataset.terrFields??"").split(",").map(f=>f.trim());
  const labels=source.dataset.terrLabels?.split("|") ?? [];
  const name=(key:string,j:number)=>labels[j]||key.replaceAll("_"," ").replace(/^\w/,c=>c.toUpperCase());
  const limit=Math.min(200,Math.max(1,Number(source.dataset.terrLimit)||20));
  const command=readCommand(object,mode==="record");
  const typed=command.startsWith("record.")?{object}:{};
  const loading=el("span","Loading…","t-muted");
  node.replaceChildren(loading);
  const error=()=>node.replaceChildren(el("p","Data unavailable. Check your access and the connection settings.","t-empty"));
  try {
    if(mode==="record") {
      if(!context.recordId||context.object!==object)return error();
      const row=await request("query",command,{...typed,id:context.recordId}) as Row;
      if(fields.length===1){node.textContent=value(row,fields[0]!);return;}
      const dl=el("dl",undefined,"terr-details");
      fields.forEach((f,j)=>dl.append(el("dt",name(f,j),"t-muted"),el("dd",value(row,f))));
      node.replaceChildren(dl);
      return;
    }
    const rows:Row[]=[];
    const scroll=el("div",undefined,"terr-scroll");
    const table=el("table",undefined,"t-table");
    const head=table.createTHead().insertRow();
    fields.forEach((f,j)=>head.append(el("th",name(f,j))));
    const body=table.createTBody();
    const more=el("button","Load more","t-btn t-btn--small");
    more.type="button";
    scroll.append(table);
    let cursor:string|undefined;
    async function load() {
      more.disabled=true;
      const response=await request("query",command,{...typed,limit:mode==="count"?200:limit,...(cursor?{after:cursor}:{})}) as {items:Row[];next:string|null};
      cursor=response.next??undefined;
      if(mode==="count") {node.textContent=String(response.items.length)+(cursor?"+":"");return;}
      if(!rows.length&&!response.items.length){node.replaceChildren(el("p","No visible records yet.","t-empty"));return;}
      if(!rows.length)node.replaceChildren(scroll,more);
      for(const row of response.items) {
        rows.push(row);
        const tr=body.insertRow();
        fields.forEach((f,j)=>{
          const td=tr.insertCell();
          const text=value(row,f);
          if(j===0&&typeof row.id==="string"&&source.dataset.terrOpen!=="false"&&!["task","activity"].includes(object)) {
            const button=el("button",text,"terr-record");
            button.type="button";
            button.addEventListener("click",()=>notify("open",{object,id:row.id}));
            td.append(button);
          } else td.textContent=text;
        });
      }
      more.hidden=!cursor||rows.length>=1000;
      more.disabled=false;
      notify("resize");
    }
    more.addEventListener("click",()=>void load().catch(error));
    await load();
  } catch {error();}
}
