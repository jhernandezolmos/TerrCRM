// Trusted renderer. This is built as a single file with no network imports.
// The only way to receive a document is through a port from the permitted parent.
import tokens from "../../../../design/terr-app/system/tokens.css?raw";
import kit from "../../../../design/terr-app/system/pages-kit.css?raw";
import style from "./renderer.css?raw";
import type { Payload, TreeNode } from "../pages/studio/types.js";
import { connect } from "./bindings.js";
import { play, type Request, type Notify } from "./vm.js";

const nonce=window.location.hash.slice(1);
const valid=/^[a-z0-9-]{24,64}$/i.test(nonce);
const pending=new Map<number,{resolve:(value:unknown)=>void;reject:(reason:Error)=>void}>();
let serial=0;
function add(parent:HTMLElement,node:TreeNode) {
  if(typeof node==="string"){parent.append(document.createTextNode(node));return;}
  const child=document.createElement(node.tag);
  for(const [name,value] of Object.entries(node.attrs))child.setAttribute(name,value);
  if(["input","form","textarea"].includes(node.tag))child.setAttribute("autocomplete","off");
  parent.append(child);
  for(const sub of node.children)add(child,sub);
}
let lastGesture=0;
window.addEventListener("submit",e=>e.preventDefault(),true);
for(const event of ["click","keydown","submit"])window.addEventListener(event,e=>{
  if(e.isTrusted)lastGesture=Date.now();
},true);
function userAction() {
  if(Date.now()-lastGesture>4000) return false;
  lastGesture=0;
  return true;
}
async function render(port:MessagePort,data:Payload) {
  const {tree,context,viewer}=data;
  const root=document.createElement("main");
  for (const [k,v] of Object.entries(tree.body))root.setAttribute(k,v);
  const css=document.createElement("style");
  css.textContent=[tokens,kit,style,...tree.styles].join("\n");
  document.head.append(css);
  document.body.replaceChildren(root);
  for(const node of tree.children)add(root,node);
  let frame=0;
  let previous=-1;
  function size() {
    if(frame)return;
    frame=requestAnimationFrame(()=>{
      frame=0;
      const height=Math.ceil(Math.max(root.offsetHeight,root.scrollHeight,document.body.offsetHeight));
      if(height!==previous)port.postMessage({type:"resize",data:height});
      previous=height;
    });
  }
  const notify:Notify=(type,value)=>{
    if(type==="resize")return size();
    if(type==="open"&&!userAction())return;
    if(type==="toast"&&typeof value!=="string")return;
    port.postMessage({type,data:typeof value==="string"?value.slice(0,160):value});
  };
  const request:Request=(method,...args)=>new Promise((resolve,reject)=>{
    if(pending.size>=10||serial>=2000)return reject(new Error("Too many requests."));
    if(["run","storage_set"].includes(method)&&(data.preview || !userAction()))return reject(new Error("Use a button in a published item to make changes."));
    const id=++serial;
    pending.set(id,{resolve,reject});
    port.postMessage({type:"request",id,method,args});
  });
  const observer=new ResizeObserver(size);
  observer.observe(root);
  size();
  await Promise.all([...root.querySelectorAll<HTMLElement>("[data-terr-object]")].map(node=>connect(node,context,request,notify)));
  if(tree.scripts.length)await play(root,tree.scripts,viewer,context,request,notify);
  size();
  port.postMessage({type:"rendered"});
}
function hello(e:MessageEvent) {
  if(e.source!==window.parent||e.origin==="null"||e.data?.type!=="terr:connect"||e.data.nonce!==nonce||e.ports.length!==1)return;
  window.removeEventListener("message",hello);
  const port=e.ports[0]!;
  let started=false;
  port.onmessage=({data})=>{
    if(data?.type==="document"&&!started) {
      started=true;
      void render(port,data.payload).catch(()=>port.postMessage({type:"error"}));
    } else if(data?.type==="response") {
      const pair=pending.get(data.id);
      if(!pair)return;
      pending.delete(data.id);
      if(data.ok)pair.resolve(data.value);
      else pair.reject(new Error(data.error||"Request failed."));
    }
  };
  port.postMessage({type:"connected"});
}
if(window.parent!==window&&valid) {
  window.addEventListener("message",hello);
  window.parent.postMessage({type:"terr:ready",nonce,build:document.querySelector<HTMLMetaElement>('meta[name="terr-build"]')?.content},"*");
}
