import variant from "@jitl/quickjs-singlefile-browser-release-sync";
import { newQuickJSWASMModuleFromVariant, type QuickJSHandle } from "quickjs-emscripten-core";
import { resolveModule } from "../../../../packages/domain/src/pages/allowed.js";
import type { PageScript } from "../pages/studio/types.js";
import { makeElement, parseHtml, setAttribute, setCss, SVG } from "./dom.js";
import prelude from "./guest.js?raw";
import { builtIn } from "./modules.js";

export type Request = (method:string,...args:unknown[])=>Promise<unknown>;
export type Notify = (event:string,data?:unknown)=>void;
/** Initial defaults, not measured. A turn is one script start, event, timer or reply. */
const LIMITS={memory:64*1024*1024,start:5000,turn:1000,nodes:60000,message:8*1024*1024,timers:200};
const moves=new Set(["pointermove","mousemove","touchmove","scroll","wheel","drag","dragover"]);
const events=[...moves,..."click dblclick contextmenu input beforeinput change submit reset keydown keyup focus blur focusin focusout pointerdown pointerup pointercancel pointerover pointerout pointerenter pointerleave mousedown mouseup mouseover mouseout mouseenter mouseleave touchstart touchend touchcancel dragstart dragend dragenter dragleave drop animationend transitionend compositionstart compositionend toggle resize".split(" ")];
const details="bubbles cancelable key code altKey ctrlKey metaKey shiftKey repeat isComposing button buttons clientX clientY pageX pageY offsetX offsetY movementX movementY deltaX deltaY deltaMode data inputType detail pointerId pointerType isPrimary propertyName animationName".split(" ");
const readable=new Set("value checked indeterminate selected selectedIndex selectionStart selectionEnd scrollTop scrollLeft scrollWidth scrollHeight clientWidth clientHeight offsetWidth offsetHeight offsetTop offsetLeft".split(" "));
const writable=new Set("value checked indeterminate selected selectedIndex selectionStart selectionEnd scrollTop scrollLeft".split(" "));
const callable=new Set(["focus","blur","select","scrollIntoView"]);
const unsupported = () :never=> {throw new Error("Unsupported operation");};
type Snapshot=[number,string]|[number,string,boolean,[string,string][],Snapshot[]];

/** Runs page code in QuickJS. Only JSON crosses this boundary: no browser object, session or address enters the VM, and
 * nothing in the VM can reach the network. `notify("log")` carries page text and is shown in preview only. */
export async function play(root:HTMLElement, scripts:PageScript[], viewer:{locale:string;timezone:string}, context:object, request:Request, notify:Notify) {
  const wasm=await newQuickJSWASMModuleFromVariant(variant);
  const vm=wasm.newContext();
  vm.runtime.setMemoryLimit(LIMITS.memory);
  vm.runtime.setMaxStackSize(512*1024);
  const head=document.createElement("div");
  head.hidden=true;
  document.body.append(head);
  const nodes=new Map<number,Node>(),ids=new WeakMap<Node,number>(),timers=new Map<number,number>();
  const controller=new AbortController();
  let deadline=0,stopped=false,running=false,next=1,busy=0,since=performance.now();
  const guest:{receive?:QuickJSHandle}={};
  vm.runtime.setInterruptHandler(()=>performance.now()>deadline);
  const remember=(node:Node,id:number)=>{
    if(nodes.size>=LIMITS.nodes)throw new Error("too many elements");
    nodes.set(id,node);ids.set(node,id);
  };
  function snapshot(node:Node):Snapshot|undefined {
    const id=next++;
    if(node.nodeType===3){remember(node,id);return [id,node.nodeValue??""];}
    if(!(node instanceof Element))return;
    remember(node,id);
    return [id,node.localName,node.namespaceURI===SVG,Array.from(node.attributes,a=>[a.name,a.value]),Array.from(node.childNodes,snapshot).filter(x=>!!x)];
  }
  function stop(reason?:string) {
    if(stopped)return;
    stopped=true;
    controller.abort();
    for(const t of timers.values())clearTimeout(t);
    if(reason)notify("error",reason);
    // The VM may still be on the stack here.
    setTimeout(()=>{guest.receive?.dispose();try{vm.dispose();}catch{/* A stopped script can leave handles behind. The frame is discarded with them. */}},0);
  }
  window.addEventListener("pagehide",()=>stop(),{once:true});
  const late=()=>performance.now()>deadline;
  function turn(work:()=>void,limit=LIMITS.turn) {
    if(stopped)return;
    const started=performance.now();
    deadline=started+limit;
    running=true;
    try {
      work();
      while(!stopped) {
        const ran=vm.runtime.executePendingJobs(64);
        if(ran.error){ran.error.dispose();return stop(late()?"It ran for too long without a pause.":"It used too much memory.");}
        if(!ran.value)break;
        if(late())return stop("It ran for too long without a pause.");
      }
      tell({kind:"flush"});
    } catch(e) {stop(late()?"It ran for too long without a pause.":e instanceof Error&&e.message==="too many elements"?"It created too many elements.":"Check the console in preview, the script syntax and memory use.");}
    finally {
      running=false;
      const now=performance.now();
      if(now-since>10000){busy=0;since=now;}
      busy+=now-started;
      if(busy>9000&&now-since>9500)stop("It kept the page busy.");
    }
  }
  function tell(message:object):{prevented?:boolean} {
    const val=vm.newString(JSON.stringify(message));
    try {
      const response=vm.callFunction(guest.receive!,vm.undefined,val);
      if(response.error){response.error.dispose();return unsupported();}
      const text=vm.getString(response.value);
      response.value.dispose();
      return JSON.parse(text) as {prevented?:boolean};
    } finally {val.dispose();}
  }
  function deliver(message:object):{prevented?:boolean} {
    if(stopped||!guest.receive)return {};
    // A change made by the script can fire an event while it still runs. That event waits for the end of the turn.
    if(running){queueMicrotask(()=>deliver(message));return {};}
    let out={};
    turn(()=>{out=tell(message);});
    return out;
  }
  const refused=(what:string)=>notify("log",{level:"warn",text:"Not allowed in a page: "+what});
  const near=(target:EventTarget|null)=>{
    let node=target instanceof Node?target:null;
    while(node&&!ids.has(node))node=node.parentNode;
    return node?ids.get(node):undefined;
  };
  function listen(type:string) {
    if(!events.includes(type))return;
    let queued:Event|undefined,prevented=false;
    const forward=(e:Event)=>{
      const target=e.target===window?"window":near(e.target);
      if(target===undefined)return;
      const data:Record<string,unknown>={type:e.type};
      for(const key of details){const v:unknown=Reflect.get(e,key);if(v===null||["string","number","boolean"].includes(typeof v))data[key]=v;}
      prevented=!!deliver({kind:"event",target,related:near((e as MouseEvent).relatedTarget??null),data}).prevented;
    };
    const handler=(e:Event)=>{
      if(type==="dragstart")(e as DragEvent).dataTransfer?.setData("text/plain","");
      if(!moves.has(type))forward(e);
      else {
        if(!queued)requestAnimationFrame(()=>{const last=queued!;queued=undefined;forward(last);});
        queued=e;
      }
      if(prevented&&e.cancelable)e.preventDefault();
    };
    if(type==="resize")window.addEventListener(type,handler,{signal:controller.signal});
    else root.addEventListener(type,handler,{signal:controller.signal,capture:true,passive:false});
  }
  // The sandbox blocks form submission together with its event. A page still gets the event, and never a real submission.
  function submit(form:HTMLFormElement|null,by?:Element|null){
    const target=form&&ids.get(form);
    if(!form||!target||(!form.hasAttribute("novalidate")&&!HTMLFormElement.prototype.reportValidity.call(form)))return;
    deliver({kind:"event",target,data:{type:"submit",bubbles:true,cancelable:true,submitterId:by?near(by):undefined}});
  }
  window.addEventListener("click",e=>{
    const button=e.target instanceof Element?e.target.closest<HTMLButtonElement|HTMLInputElement>("button,input[type=submit]"):null;
    if(e.defaultPrevented||!button||button.type!=="submit"||button.disabled)return;
    e.preventDefault();
    submit(button.form,button);
  },{signal:controller.signal});
  window.addEventListener("keydown",e=>{
    const field=e.target;
    if(e.defaultPrevented||e.key!=="Enter"||e.isComposing||!(field instanceof HTMLInputElement)||!field.form)return;
    if(!field.form.querySelector("button:not([type]),button[type=submit],input[type=submit]"))submit(field.form);
  },{signal:controller.signal});
  const lookup=(id:unknown)=>nodes.get(id as number)??unsupported();
  const element=(id:unknown)=>{const node=lookup(id);return node instanceof Element?node:unsupported();};
  function apply(op:unknown[]) {
    const [kind,a,b,c,d]=op;
    switch(kind) {
      case "c":{
        const node=makeElement(String(b),c===true);
        if(node.localName!==b)refused("<"+String(b).slice(0,40)+">");
        if(node.localName==="input"||node.localName==="textarea")node.setAttribute("autocomplete","off");
        return remember(node,a as number);
      }
      case "t":return remember(c===true?document.createComment(""):document.createTextNode(String(b)),a as number);
      case "a":{
        const el=element(a);
        if(!setAttribute(el,String(b),c===null?null:String(c)))refused(String(b).slice(0,40)+" on <"+el.localName+">");
        return;
      }
      case "i":{
        const parent=element(a),child=lookup(b);
        if(child===root||child===head)return unsupported();
        // Prototype methods: a control named "append" can shadow the form's own.
        Node.prototype.insertBefore.call(parent,child,c?lookup(c):null);
        return setCss(parent);
      }
      case "r":{const node=lookup(a);if(node!==root&&node!==head&&node.parentNode)Node.prototype.removeChild.call(node.parentNode,node);return;}
      case "d":{const node=lookup(a);if(node.nodeType===3){node.nodeValue=String(b);if(node.parentElement)setCss(node.parentElement);}return;}
      case "p":{
        const el=element(a);
        if(!writable.has(String(b))||!(String(b) in el)||!["string","number","boolean"].includes(typeof c))return unsupported();
        Reflect.set(el,String(b),c);
        return;
      }
      // Only take focus when the person is already in this page, never from the CRM around it.
      case "call":{const el=element(a);if(callable.has(String(b))&&(b!=="focus"||document.hasFocus())){const fn:unknown=Reflect.get(el,String(b));if(typeof fn==="function")fn.call(el,...(b==="focus"?[{preventScroll:true}]:[]));}return;}
      case "f":for(const id of a as number[]){const n=nodes.get(id);if(n&&!n.isConnected)nodes.delete(id);}return;
      case "listen":return listen(String(a));
      default:void d;return unsupported();
    }
  }
  function bridge([op,key,a,b,...rest]:unknown[]):unknown {
    if(late())return unsupported();
    switch(op) {
      case "flush":
        for(const change of key as unknown[][]) {
          try{apply(change);}catch(e){if(e instanceof Error&&e.message==="too many elements"){stop("It created too many elements.");throw e;}refused("change "+String(change[0]));}
          if(late())return unsupported();
        }
        return;
      case "now":return performance.now();
      case "uuid":{const b=crypto.getRandomValues(new Uint8Array(16));b[6]=b[6]!&15|64;b[8]=b[8]!&63|128;return Array.from(b,(x,i)=>([4,6,8,10].includes(i)?"-":"")+x.toString(16).padStart(2,"0")).join("");}
      case "log":return notify("log",{level:String(key).slice(0,8),text:String(a).slice(0,4000)});
      case "rpc":{
        if(typeof key!=="number"||typeof a!=="string"||!["query","run","external","storage_get","storage_set"].includes(a))return unsupported();
        void request(a,b,...rest).then(value=>deliver({kind:"reply",id:key,ok:true,value}),err=>deliver({kind:"reply",id:key,ok:false,error:err instanceof Error?err.message:"Request declined"}));
        return;
      }
      case "open":case "resize":case "toast":case "close":return notify(op,key);
      case "timer":{
        if(timers.size>=LIMITS.timers||typeof key!=="number")return unsupported();
        const wait=Math.max(b?16:0,Math.min(Number(a)||0,2**31-1));
        const fire=()=>{if(b)timers.set(key,window.setTimeout(fire,wait));else timers.delete(key);deliver({kind:"timer",id:key});};
        timers.set(key,window.setTimeout(fire,wait));
        return;
      }
      case "clear":clearTimeout(timers.get(key as number));timers.delete(key as number);return;
      case "frame":requestAnimationFrame(now=>deliver({kind:"frame",now}));return;
      case "active":return near(document.activeElement)??0;
      case "media":return window.matchMedia(String(key).slice(0,200)).matches;
      case "intl":{
        const l=String(a),o=(b??{}) as object,v=rest[0];
        if(key==="number")return new Intl.NumberFormat(l,o).format(v as number);
        if(key==="date")return new Intl.DateTimeFormat(l,{timeZone:viewer.timezone,...o}).format(v as number);
        if(key==="relative")return new Intl.RelativeTimeFormat(l,o).format((v as [number])[0],(v as [number,Intl.RelativeTimeFormatUnit])[1]);
        if(key==="plural")return new Intl.PluralRules(l,o).select(v as number);
        return key==="list"?new Intl.ListFormat(l,o).format(v as string[]):unsupported();
      }
    }
    const el=element(key);
    switch(op) {
      case "query":case "matches":{
        // :has() can make the browser itself slow, outside the interpreter's time limit.
        if(typeof a!=="string"||a.length>300||/:has/i.test(a))return unsupported();
        if(op==="matches")return Element.prototype.matches.call(el,a);
        const query=Element.prototype.querySelectorAll.call(el,a);
        return Array.from(query).slice(0,b?1:5000).map(n=>ids.get(n)).filter(n=>n!==undefined);
      }
      case "get":
        if(a==="valid")return "checkValidity" in el&&(el as HTMLInputElement).checkValidity();
        if(a==="windowHeight")return window.innerHeight;
        return typeof a==="string"&&readable.has(a)?Reflect.get(el,a)??null:unsupported();
      case "rect":{const r=el.getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height,top:r.top,right:r.right,bottom:r.bottom,left:r.left};}
      case "parse":return parseHtml(String(a),el,refused);
      case "html":return el.innerHTML;
      case "style":return getComputedStyle(el).getPropertyValue(String(a).slice(0,100));
      default:return unsupported();
    }
  }
  const start={initial:{root:snapshot(root),head:snapshot(head),next},viewer,context,events};
  const own=new Map(scripts.filter(s=>s.module).map(s=>[s.name,s.code]));
  vm.runtime.setModuleLoader(
    name=>builtIn[name]??own.get(name)??{error:new Error("Module unavailable: "+name)},
    (from,name)=>resolveModule(from,name,path=>own.has(path))??(own.has(name)?name:{error:new Error("The import “"+name+"” is unavailable")}),
  );
  const failed=(error:QuickJSHandle)=>{
    const e:unknown=vm.dump(error);
    error.dispose();
    if(late())return unsupported();
    const {name="Error",message="",stack=""}=(e??{}) as {name?:string;message?:string;stack?:string};
    notify("log",{level:"error",text:(name+": "+message+"\n"+stack).slice(0,4000)});
    notify("toast","Script stopped. Check the code and data permissions.");
  };
  const send=vm.newFunction("dispatch",handle=>{
    try {
      const text=vm.getString(handle);
      if(text.length>LIMITS.message)return vm.undefined;
      const data:unknown=JSON.parse(text);
      return Array.isArray(data)?vm.newString(JSON.stringify({value:bridge(data)})):vm.undefined;
    } catch {return vm.undefined;}
  });
  deadline=performance.now()+LIMITS.start;
  const boot=vm.newString(JSON.stringify(start));
  const setup=vm.evalCode(prelude.replace("export default function install","(function install")+"\n)","terr.js");
  if(setup.error){setup.error.dispose();return unsupported();}
  const installed=vm.callFunction(setup.value,vm.undefined,send,boot);
  setup.value.dispose();boot.dispose();send.dispose();
  if(installed.error){installed.error.dispose();return unsupported();}
  guest.receive=installed.value;
  function start1(code:string,name:string,type:"module"|"global") {
    turn(()=>{
      const out=vm.evalCode(code,name,{type});
      if(out.error)return failed(out.error);
      vm.setProp(vm.global,"__terrRun",out.value);
      out.value.dispose();
      tell({kind:"module"});
    },LIMITS.start);
  }
  // Plain scripts share one scope and keep top-level await. Modules follow, as in a browser.
  const plain=scripts.filter(s=>!s.module).map(s=>s.code);
  if(plain.length)start1(`(async function(){"use strict";\n${plain.join("\n;\n")}\n})()`,"page.js","global");
  for(const s of scripts)if(s.module&&!s.lazy)start1(s.code,s.name,"module");
}
