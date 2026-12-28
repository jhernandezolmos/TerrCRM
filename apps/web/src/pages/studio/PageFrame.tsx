import { useEffect, useRef, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "react-router";
import { ApiError, describeError, pageFrameConfig, postExternal, read, type CommandResult } from "../../api.js";
import type { FrameSpec, Payload, Scope } from "./types.js";

export function Modal({title,children,dismiss,side=false,wide=false}:{title:string;children:ReactNode;dismiss:()=>void;side?:boolean;wide?:boolean}){
  const ref=useRef<HTMLDialogElement>(null);
  useEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    return ()=>dialog.close();
  },[]);
  return <dialog aria-label={title} className={"studio-dialog"+(side?" studio-drawer":wide?" studio-wide":"")} ref={ref} onCancel={e=>{e.preventDefault();dismiss();}}>
    <div className="studio-dialog-title"><h2>{title}</h2><button className="studio-icon" aria-label="Close dialog" type="button" onClick={dismiss}>×</button></div>
    {children}
  </dialog>;
}
type Prompt={name:string;summary:string;input:unknown;resolve:(allow:boolean)=>void};
type Props={spec:FrameSpec;title:string;compact?:boolean;full?:boolean;onClose?:(refresh:boolean)=>void};
type Render=Payload & {handle:string;expires:number};
function recordPath(value:unknown){
  if(!value||typeof value!=="object")return;
  const {object,id}=value as {object?:unknown;id?:unknown};
  if(typeof object!=="string"||!/^[a-z][a-z0-9_]{0,62}$/.test(object)||typeof id!=="string"||!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))return;
  if(["task","activity"].includes(object))return "/work/"+object+"/"+id;
  return (["account","contact","deal"].includes(object)?"/"+object+"s":"/objects/"+object)+"/"+id;
}

export function PageFrame(props:Props){
  const key=JSON.stringify(props.spec);
  const [revision,setRevision]=useState(0);
  return <SessionFrame key={key+revision} {...props} reload={()=>setRevision(n=>n+1)}/>;
}

function SessionFrame({spec,title,compact,full,onClose,reload}:Props&{reload:()=>void}){
  const container=useRef<HTMLDivElement>(null);
  const iframe=useRef<HTMLIFrameElement>(null);
  const [url,setUrl]=useState("");
  const [height,setHeight]=useState(compact?105:260);
  const [ready,setReady]=useState(false);
  const [active,setActive]=useState(!compact);
  const [problem,setProblem]=useState("");
  const [feedback,setFeedback]=useState("");
  const [ask,setAsk]=useState<Prompt>();
  const [lines,setLines]=useState<{level:string;text:string}[]>([]);
  const nav=useNavigate();
  const client=useQueryClient();
  useEffect(()=>{
    if(active)return;
    const observer=new IntersectionObserver(entries=>{
      if(entries.some(entry=>entry.isIntersecting)){setActive(true);observer.disconnect();}
    },{rootMargin:"80px"});
    observer.observe(container.current!);
    return ()=>observer.disconnect();
  },[active]);
  useEffect(()=>{
    if(!active)return;
    let closed=false;
    const nonce=crypto.randomUUID();
    let port:MessagePort|undefined;
    let waiting:Prompt|undefined;
    let expected:string|null=null;
    let render:Render|undefined;
    let connecting=false;
    let expires:number|undefined;
    let toastUntil=0;
    const timer=window.setTimeout(()=>fail("The renderer did not respond. Refresh to try again."),30000);
    function fail(message:string){
      if(closed)return;
      setProblem(message);
      setAsk(undefined);
      waiting?.resolve(false);
      port?.close();
      closed=true;
      window.clearTimeout(timer);
    }
    function confirmChange(name:string,summary:string,input:unknown){
      if(waiting||closed)return Promise.resolve(false);
      return new Promise<boolean>(resolve=>{
        waiting={name,summary,input,resolve:allow=>{waiting=undefined;setAsk(undefined);resolve(allow);}};
        setAsk(waiting);
      });
    }
    async function request(data:Render,method:string,args:unknown[]){
      const [target,input,option,version]=args;
      const {handle,manifest,preview}=data;
      if(typeof target!=="string"||JSON.stringify(args).length>100000)throw Error();
      if(method==="external"&&manifest.connections?.includes(target)&&input&&typeof input==="object"&&!Array.isArray(input))return postExternal("/api/apps/external",{handle,name:target,values:input});
      if(method==="query"||method==="run"){
        if(typeof input!=="object"||!input||Array.isArray(input))throw Error();
        if(method==="query"&&manifest.reads.includes(target))return read("page.query",{handle,command:target,input});
        if(method==="run"&&!preview&&manifest.writes.includes(target)){
          const summary=typeof option==="string"&&option.trim()?option.trim().slice(0,160):"Requested from "+title.slice(0,120);
          if(!await confirmChange(target,summary,input)) throw Error();
          const out=await read<CommandResult<unknown>>("page.run",{handle,command:target,input,summary,confirmed:true});
          if(!closed)setFeedback(out.status==="pending_approval"?"Submitted for approval. The record is unchanged.":"Change saved.");
          void client.invalidateQueries({predicate:q=>["records","detail","related","reports","approvals","agenda"].includes(String(q.queryKey[0]))});
          return out;
        }
      }
      if(!preview&&["user","page","record"].includes(target)&&manifest.storage[target as Scope]&&typeof input==="string"){
        if(method==="storage_get")return read("page.storage_get",{handle,scope:target,key:input});
        if(method==="storage_set"){
          const summary=target==="page"?"Everyone who can open this item will be able to read this value.":target==="record"?"Save this value on the current record.":"Save this preference for your account.";
          if(!await confirmChange("Save "+target+" data",summary,{key:input,value:option}))throw Error();
          return read("page.storage_set",{handle,scope:target,key:input,value:option,version,confirmed:true});
        }
      }
      throw Error();
    }
    async function receive({data:m}:MessageEvent){
      if(closed||!port||!m||typeof m!=="object")return;
      if(m.type==="connected"&&!connecting){
        connecting=true;
        try{
          const pass=await read<{token:string}>("page.prepare",spec);
          if(closed)return;
          render=await read<Render>("page.render",{token:pass.token});
          if(closed)return;
          const {handle:_handle,expires:_expires,...payload}=render;
          // The frame receives no handle, ticket, identity id or cookie.
          port.postMessage({type:"document",payload});
          expires=window.setTimeout(()=>fail("This view expired. Refresh to reconnect."),30*60*1000);
        }catch(e){fail(describeError(e));}
        return;
      }
      if(!render)return;
      if(m.type==="resize"&&Number.isFinite(m.data))setHeight(Math.max(compact?58:145,Math.min(compact?600:2400,Math.ceil(m.data)+2)));
      if(m.type==="rendered"){window.clearTimeout(timer);setReady(true);}
      if(m.type==="error")fail("The script stopped. "+(typeof m.data==="string"?m.data.slice(0,160):""));
      if(m.type==="log"&&render.preview&&typeof m.data?.text==="string")setLines(old=>[...old.slice(-49),{level:String(m.data.level),text:m.data.text}]);
      if(m.type==="toast"&&typeof m.data==="string"&&Date.now()>toastUntil){
        toastUntil=Date.now()+1000;
        setFeedback(title+" · "+m.data.slice(0,160));
      }
      if(m.type==="close"&&!spec.preview)onClose?.(m.data===true);
      if(m.type==="open"&&!spec.preview){
        const path=recordPath(m.data);
        if(path) void nav(path);
      }
      if(m.type!=="request"||!Number.isSafeInteger(m.id)||!Array.isArray(m.args))return;
      try{
        const value=await request(render,m.method,m.args);
        if(!closed)port.postMessage({type:"response",id:m.id,ok:true,value});
      }catch(e){
        const error=e instanceof ApiError?describeError(e):"Request cancelled or outside this page’s permissions.";
        if(e instanceof ApiError && ["context_changed","unauthenticated","not_found"].includes(e.code??""))return fail(error);
        if(!closed)port.postMessage({type:"response",id:m.id,ok:false,error});
      }
    }
    function handshake(e:MessageEvent){
      const target=iframe.current?.contentWindow;
      if(closed||port||!target||e.source!==target||e.origin!=="null"||e.data?.type!=="terr:ready"||e.data.nonce!==nonce)return;
      if(!expected||e.data.build!==expected)return fail("Renderer version mismatch. Refresh after deployment.");
      const channel=new MessageChannel();
      port=channel.port1;
      port.onmessage=event=>void receive(event);
      // A sandboxed document has an opaque origin. Transfer only an empty port
      // to the exact WindowProxy after the authenticated parent picked its URL.
      target.postMessage({type:"terr:connect",nonce},"*",[channel.port2]);
    }
    window.addEventListener("message",handshake);
    void pageFrameConfig().then(({origin,build})=>{
      if(closed)return;
      if(!origin||!build||new URL(origin).origin===window.location.origin)return fail("This installation needs a separate Pages renderer.");
      expected=build;
      setUrl(origin+"/?v="+build+"#"+nonce);
    }).catch(e=>fail(describeError(e)));
    return ()=>{
      closed=true;port?.close();window.removeEventListener("message",handshake);
      window.clearTimeout(timer);window.clearTimeout(expires);waiting?.resolve(false);
    };
  },[active]);
  return <div ref={container} className={"studio-frame"+(compact?" is-compact":full?" is-full":"")} aria-busy={!ready&&!problem}>
    {problem?<div className="studio-error" role="alert">{problem} <button type="button" className="quiet" onClick={reload}>Refresh</button></div>:
      <>
        {!ready&&<span className="studio-loader" role="status">Opening {title}…</span>}
        {url&&<iframe ref={iframe} src={url} title={title} sandbox="allow-scripts" referrerPolicy="no-referrer" height={full?undefined:height} />}
        {feedback&&<div className="studio-toast" role="status">{feedback}<button type="button" className="studio-icon" aria-label="Dismiss message" onClick={()=>setFeedback("")}>×</button></div>}
      </>}
    {!!lines.length&&<details className="studio-plain" open><summary>Console ({lines.length})</summary><pre className="studio-json">{lines.map(l=>(l.level==="log"?"":l.level+": ")+l.text).join("\n")}</pre></details>}
    {ask&&<Modal title="Review change" dismiss={()=>ask.resolve(false)}>
      <p><strong>{title}</strong> requests <code>{ask.name}</code></p>
      <p>{ask.summary}</p>
      <pre className="studio-json">{JSON.stringify(ask.input,null,2)}</pre>
      <div className="studio-actions"><button type="button" className="secondary" onClick={()=>ask.resolve(false)}>Cancel</button>
        <button type="button" className="button" onClick={()=>ask.resolve(true)}>Confirm change</button></div>
    </Modal>}
  </div>;
}
