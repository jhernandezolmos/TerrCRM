import variant from "@jitl/quickjs-singlefile-browser-release-sync";
import { newQuickJSWASMModuleFromVariant, type QuickJSHandle } from "quickjs-emscripten-core";
import prelude from "./guest.js?raw";

export type Request = (method:string,...args:unknown[])=>Promise<unknown>;
export type Notify = (event:string,data?:unknown)=>void;
const events = new Set(["click","change","input","submit","blur","focus"]);
const creatable = new Set("div section header article span strong b small em mark p h1 h2 h3 h4 h5 h6 br ul ol li dl dt dd table thead tbody tr th td label button input select option textarea code pre blockquote".split(" "));
const strings = new Set(["textContent","value","className","id","title"]);
const flags = new Set(["hidden","checked","disabled"]);
const unsupported = () :never=> {throw new Error("Unsupported operation");};

// Only JSON crosses this boundary. In particular no HTML strings go to an HTML
// parser, no browser objects enter the VM, and no secret or session is in this frame.
export async function play(root:HTMLElement, scripts:string[], viewer:object, context:object, request:Request, notify:Notify) {
  const wasm=await newQuickJSWASMModuleFromVariant(variant);
  const vm=wasm.newContext();
  vm.runtime.setMemoryLimit(16*1024*1024);
  vm.runtime.setMaxStackSize(320*1024);
  let deadline=0,stopped=false,ops=0,bytes=0,listeners=0;
  const nodes:HTMLElement[]=[root];
  const ids=new Map<HTMLElement,number>([[root,0]]);
  const controller=new AbortController();
  vm.runtime.setInterruptHandler(()=>performance.now()>deadline);
  let receive:QuickJSHandle | undefined;
  function stop(failed=false) {
    if(stopped)return;
    stopped=true;
    controller.abort();
    if(failed)notify("error");
    receive?.dispose();
    vm.dispose();
  }
  window.addEventListener("pagehide",()=>stop(),{once:true});
  function turn(work:()=>void) {
    if(stopped)return;
    deadline=performance.now()+150;
    try {
      work();
      for(let jobs=0;jobs<256;jobs++) {
        const ran=vm.runtime.executePendingJobs(1);
        if(ran.error){ ran.error.dispose();return stop(true); }
        if(!ran.value)return;
        if(performance.now()>deadline)break;
      }
      stop(true);
    } catch {stop(true);}
  }
  function deliver(message:object) {
    if(stopped||!receive)return;
    turn(()=>{
      const val=vm.newString(JSON.stringify(message));
      try {
        const response=vm.callFunction(receive!,vm.undefined,val);
        if (response.error) {response.error.dispose(); unsupported();}
        else response.value.dispose();
      } finally {val.dispose();}
    });
  }
  const register=(node:Element|null) => {
    if(!node || !(node instanceof HTMLElement) || (!root.contains(node) && node.isConnected))return null;
    if(ids.has(node))return ids.get(node);
    if(nodes.length>=12000)unsupported();
    const id=nodes.push(node)-1;
    ids.set(node,id);
    return id;
  };
  const lookup=(index:unknown) => {
    if(typeof index !== "number" || !Number.isSafeInteger(index) || !nodes[index])return unsupported();
    return nodes[index];
  };
  function bridge(args:unknown[]):unknown {
    const [op,key,a,b,...rest]=args;
    if(++ops>60000 || performance.now()>deadline)return unsupported();
    switch(op) {
      case "viewer":return viewer;
      case "context":return context;
      case "error":return notify("error");
      case "rpc":{
        if(typeof key!=="number"||typeof a!=="string"||!["query","run","storage_get","storage_set"].includes(a))return unsupported();
        void request(a,b,...rest).then(value=>deliver({id:key,ok:true,value}),err=>deliver({id:key,ok:false,error:err instanceof Error?err.message:"Request declined"}));
        return;
      }
      case "open":case "resize":case "toast":case "close":return notify(op,key);
      case "make":return typeof key==="string"&&creatable.has(key)?register(document.createElement(key)):unsupported();
      case "byId":return typeof key==="string"?register(document.getElementById(key)):unsupported();
    }
    const node=lookup(key);
    switch(op) {
      case "find":{
        // Compound selectors with descendant or child combinators only. No
        // :has(), pseudo classes or complex selector backtracking in native code.
        if(typeof a!=="string"||a.length>120||!/^[\w.#\s>-]+$/.test(a)||a.trim().split(/\s+|>/).length>5)return unsupported();
        return Array.from(node.querySelectorAll(a)).slice(0,2000).map(register);
      }
      case "get":{
        if(typeof a!=="string" || (!strings.has(a)&&!flags.has(a)))return unsupported();
        const value=Reflect.get(node,a);
        return typeof value==="boolean"||typeof value==="string" ? value : null;
      }
      case "set":{
        if(typeof a!=="string"||(!strings.has(a)&&!flags.has(a))||!["boolean","string","number"].includes(typeof b))return unsupported();
        Reflect.set(node,a,flags.has(a)?!!b:String(b));
        return;
      }
      case "listen":{
        if(typeof a!=="string"||!events.has(a)||typeof b!=="number"||++listeners>1000)return unsupported();
        node.addEventListener(a,ev=>{ev.preventDefault();deliver({event:true,id:b});},{signal:controller.signal});
        return;
      }
      case "class":{
        if(typeof b!=="string"||b.length>128)return unsupported();
        if(a==="add"||a==="remove"||a==="contains"||a==="toggle")return node.classList[a](b);
        return unsupported();
      }
      case "append":{const child=lookup(a); if(child===root||child.contains(node))return unsupported();node.appendChild(child);return;}
      case "text":if(typeof a==="string")node.append(a);return;
      case "empty":node.replaceChildren();return;
      case "remove":if(node!==root)node.remove();return;
      default:return unsupported();
    }
  }
  turn(()=>{
    const send=vm.newFunction("dispatch",handle=>{
      try {
        if(vm.typeof(handle)!=="string")return vm.undefined;
        const text=vm.getString(handle);
        bytes+=text.length;
        if(text.length>100000 || bytes>12*1024*1024)return vm.undefined;
        const data:unknown=JSON.parse(text);
        if(!Array.isArray(data)||data.length>8)return vm.undefined;
        return vm.newString(JSON.stringify({ok:true,value:bridge(data)}));
      } catch {return vm.undefined;}
    });
    try {
      const setup=vm.evalCode(prelude.replace("export default function install","(function install")+"\n)","terr-bridge.js");
      if(setup.error){setup.error.dispose();return unsupported();}
      try {
        const result=vm.callFunction(setup.value,vm.undefined,send);
        if(result.error){result.error.dispose();return unsupported();}
        receive=result.value;
      } finally {setup.value.dispose();}
    } finally {send.dispose();}
    const source=`(async function(){"use strict";\n${scripts.join("\n;\n")}\n})().catch(()=>terr.toast("Script stopped. Check the code and data permissions."));`;
    const script=vm.evalCode(source,"uploaded-page.js");
    if(script.error){script.error.dispose();return unsupported();}
    script.value.dispose();
  });
}
