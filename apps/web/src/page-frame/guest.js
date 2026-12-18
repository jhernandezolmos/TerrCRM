// This function's source is read as text by Vite and runs ONLY in QuickJS.
// A guest can mutate its own globals. The trusted renderer rechecks every call.
export default function install(send) {
  "use strict";
  const requests = new Map(), handlers = new Map();
  let next = 1;
  function call(method,...args) {
    const data = send(JSON.stringify([method,...args]));
    if (typeof data !== "string") throw new Error("Unsupported operation");
    const reply = JSON.parse(data);
    if (!reply.ok) throw new Error("Operation unavailable");
    return reply.value;
  }
  function rpc(method,...args) {
    return new Promise((resolve,reject) => {
      const id = next++;
      requests.set(id,{resolve,reject});
      try { call("rpc",id,method,...args); }
      catch(e) { requests.delete(id); reject(e); }
    });
  }
  function report() { call("error"); }
  function listen(id,type,callback) {
    if (typeof callback !== "function") throw new Error("A callback is required");
    const key = next++;
    call("listen",id,type,key);
    handlers.set(key,{callback,id,type});
  }
  const elements = new Map();
  function element(id) {
    if (id == null) return null;
    if (elements.has(id)) return elements.get(id);
    const el = {
      querySelector: query => element(call("find",id,query)[0]),
      querySelectorAll: query => call("find",id,query).map(element),
      appendChild: child => { call("append",id,child.__id); return child; },
      append(...children) { for (const child of children) {if(typeof child === "string") call("text",id,child); else this.appendChild(child);} },
      replaceChildren(...children) { call("empty",id); this.append(...children); },
      addEventListener: (type,callback) => listen(id,type,callback),
      remove: () => call("remove",id),
      classList: {
        add: name => call("class",id,"add",name),
        remove: name => call("class",id,"remove",name),
        toggle: name => call("class",id,"toggle",name),
        contains: name => call("class",id,"contains",name),
      },
    };
    Object.defineProperty(el,"__id",{value:id});
    for (const key of ["textContent","value","checked","hidden","disabled","className","id","title"]) {
      Object.defineProperty(el,key,{get:()=>call("get",id,key),set:value=>{call("set",id,key,value);}});
    }
    Object.defineProperty(el,"onclick",{set:fn=>{listen(id,"click",fn);}});
    elements.set(id,el);
    return el;
  }
  const body = element(0);
  globalThis.document = Object.freeze({
    body,readyState:"complete",getElementById:name=>element(call("byId",name)),
    querySelector:body.querySelector,querySelectorAll:body.querySelectorAll,
    createElement:tag=>element(call("make",tag)),
    addEventListener(type,fn) {
      if (type !== "DOMContentLoaded") throw new Error("Unsupported event");
      Promise.resolve().then(fn).catch(report);
    },
  });
  const store = scope => Object.freeze({
    get:key=>rpc("storage_get",scope,key),
    set:(key,value,version=0)=>rpc("storage_set",scope,key,value,version),
  });
  globalThis.terr = Object.freeze({
    context:async()=>call("context"),viewer:async()=>call("viewer"),
    query:(command,input={})=>rpc("query",command,input),
    run:(command,input={},options={})=>rpc("run",command,input,options.summary),
    open:target=>call("open",target),toast:text=>call("toast",String(text)),
    resize:()=>call("resize"),close:(options={})=>call("close",!!options.refresh),
    storage:Object.freeze({page:store("page"),record:store("record"),user:store("user")}),
  });
  return function receive(json) {
    const msg=JSON.parse(json);
    if (msg.event) {
      const listener=handlers.get(msg.id);
      if (!listener) return;
      const target=element(listener.id);
      Promise.resolve().then(()=>listener.callback.call(target,{type:listener.type,target,currentTarget:target,preventDefault(){}})).catch(report);
    } else {
      const req=requests.get(msg.id);
      if (!req) return;
      requests.delete(msg.id);
      if(msg.ok) req.resolve(msg.value);
      else req.reject(new Error(msg.error));
    }
  };
}
