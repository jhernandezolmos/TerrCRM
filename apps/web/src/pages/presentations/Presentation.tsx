import { useQuery } from "@tanstack/react-query";
import { useEffect,useMemo,useState } from "react";
import { Link,useBlocker,useParams } from "react-router";
import { describeError,read,type Me } from "../../api.js";
import { useAccess } from "../../session.js";
import { RecordIcon } from "../../ui/RecordIcon.js";
import { ErrorState,Loading } from "../../ui/states.js";
import { useWrite } from "../../write.js";
import { downloadBlob } from "../ExportCsv.js";
import { recordPath } from "../Lookup.js";
import { formattedDate } from "../record-data.js";
import { layoutDeck,themes } from "./layout.js";
import { fieldLabel,kinds,MAX_SLIDES,newSlide,starters,tableColumns,type Context,type Deck,type RecordData,type Slide,type ThemeName } from "./model.js";
import { PPTX_TYPE,pptxFile } from "./pptx.js";
import { SlidePreview } from "./Preview.js";
import "./presentation.css";

interface Template {id:string;name:string;version:number;deck:Deck}
const contextOf=(data:RecordData,me:Me):Context=>({...data,workspace:me.tenantName??"",me:me.displayName??"",today:formattedDate(new Date().toISOString())});

export function PresentationPage(){
  const {object="",id=""}=useParams();
  const access=useAccess();
  const data=useQuery({queryKey:["presentation",object,id],queryFn:()=>read<RecordData>("presentation.data",{object,id,purpose:"preview"}),refetchOnWindowFocus:false});
  const templates=useQuery({queryKey:["presentation-templates",object],queryFn:()=>read<{items:Template[]}>("presentation.templates",{object})});
  const back=<Link to={recordPath(object,id)}>← Back to record</Link>;
  if(data.isError)return <section className="stack">{back}<ErrorState error={data.error}/></section>;
  if(templates.isError)return <section className="stack">{back}<ErrorState error={templates.error}/></section>;
  if(access.state!=="ready"||!data.data||!templates.data)return <Loading label="Preparing slides…"/>;
  return <Workspace key={object+id} object={object} id={id} data={data.data} me={access.me} saved={templates.data.items}/>;
}

function Workspace({object,id,data,me,saved}:{object:string;id:string;data:RecordData;me:Me;saved:Template[]}){
  const builtIn=useMemo(()=>starters(object),[object]);
  const [source,setSource]=useState(builtIn[0]!.id);
  const [deck,setDeck]=useState<Deck>(builtIn[0]!.deck);
  const [baseline,setBaseline]=useState(()=>JSON.stringify(builtIn[0]!.deck));
  const [selected,select]=useState(0);
  const [pending,setPending]=useState<string>();
  const [panel,setPanel]=useState<"save"|"remove">();
  const [building,setBuilding]=useState(false);
  const [message,setMessage]=useState("");
  const [error,setError]=useState("");
  const {busy,feedback,save}=useWrite();
  const context=useMemo(()=>contextOf(data,me),[data,me]);
  const result=useMemo(()=>layoutDeck(deck,context),[deck,context]);
  const dirty=JSON.stringify(deck)!==baseline;
  const blocker=useBlocker(({currentLocation,nextLocation})=>dirty&&currentLocation.pathname!==nextLocation.pathname);
  useEffect(()=>{
    if(!dirty)return;
    const prevent=(e:BeforeUnloadEvent)=>e.preventDefault();
    window.addEventListener("beforeunload",prevent);
    return ()=>window.removeEventListener("beforeunload",prevent);
  },[dirty]);
  const own=saved.find(t=>t.id===source);
  const slide=deck.slides[selected]!;
  const pages=result.pages.filter(p=>p.source===selected);

  function change(next:Deck){setDeck(next);setMessage("");setError("");}
  function changeSlide(next:Slide){change({...deck,slides:deck.slides.map((s,i)=>i===selected?next:s)});}
  function open(choice:string){
    const next=saved.find(t=>t.id===choice)?.deck??builtIn.find(t=>t.id===choice)?.deck;
    if(!next)return;
    setSource(choice);setDeck(next);setBaseline(JSON.stringify(next));select(0);setPending(undefined);setPanel(undefined);setMessage("");
  }
  function move(offset:number){
    const slides=[...deck.slides];
    slides.splice(selected+offset,0,slides.splice(selected,1)[0]!);
    change({...deck,slides});select(selected+offset);
  }
  function insert(added:Slide){
    change({...deck,slides:[...deck.slides.slice(0,selected+1),added,...deck.slides.slice(selected+1)]});select(selected+1);
  }
  async function download(){
    setBuilding(true);setError("");setMessage("");
    try{
      // Read again: values or access may have changed while the slides were being edited.
      const fresh=await read<RecordData>("presentation.data",{object,id,purpose:"download"});
      const {pages}=layoutDeck(deck,contextOf(fresh,me));
      const name=(fresh.name||"presentation").normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu,"-").replace(/^-|-$/g,"").slice(0,80)||"presentation";
      downloadBlob(new Blob([pptxFile(pages,deck.theme,fresh.name||"Presentation",new Date())],{type:PPTX_TYPE}),name+".pptx");
      setMessage(pages.length+(pages.length===1?" slide":" slides")+" downloaded.");
    }catch(e){setError(describeError(e));}finally{setBuilding(false);}
  }
  function saveTemplate(form:FormData){
    const update=own&&!form.has("copy");
    const stored=deck;
    void save("presentation.save_template",{object,name:form.get("name"),deck:stored,...(update?{id:own.id,version:own.version}:{})},row=>{
      setSource(row.id);setBaseline(JSON.stringify(stored));setPanel(undefined);setMessage("Template saved.");
    });
  }

  return <section className="stack record-detail presentation">
    <nav className="record-nav" aria-label="Record navigation"><Link to={recordPath(object,id)}>← Back to record</Link></nav>
    <header className="panel stack">
      <div className="presentation-bar">
        <div><p className="eyebrow">Presentation</p><h1>{data.name||"Record"}</h1></div>
        <button className="button" disabled={building} onClick={()=>void download()}><RecordIcon name="download"/>{building?"Preparing…":"Download PowerPoint"}</button>
      </div>
      <div className="toolbar presentation-tools">
        <label>Template<select value={source} onChange={e=>{if(dirty)setPending(e.target.value);else open(e.target.value);}}>
          <optgroup label="Built in">{builtIn.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>
          {!!saved.length&&<optgroup label="My templates">{saved.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>}
        </select></label>
        <label>Theme<select value={deck.theme} onChange={e=>change({...deck,theme:e.target.value as ThemeName})}>
          {Object.entries(themes).map(([key,t])=><option key={key} value={key}>{t.label}</option>)}</select></label>
        <label>Footer<input value={deck.footer} maxLength={200} onChange={e=>change({...deck,footer:e.target.value})}/></label>
        <button className="quiet" aria-expanded={panel==="save"} onClick={()=>setPanel(panel==="save"?undefined:"save")}><RecordIcon name="bookmark"/>Save as template</button>
        {own&&<button className="quiet danger" onClick={()=>setPanel("remove")}>Delete template</button>}
      </div>
      {panel==="save"&&<form className="toolbar" onSubmit={e=>{e.preventDefault();saveTemplate(new FormData(e.currentTarget));}}>
        <label>Private template name<input name="name" required maxLength={100} defaultValue={own?.name}/></label>
        {own&&<label className="check-row"><input type="checkbox" name="copy"/> Save as a new template</label>}
        <button className="button" disabled={busy}>Save template</button>
        <button className="quiet" type="button" onClick={()=>setPanel(undefined)}>Cancel</button>
        <p>Placeholders are filled again for each record. Text you type is stored as it is, so avoid personal details.</p>
      </form>}
      {panel==="remove"&&own&&<div className="toolbar" role="group" aria-label="Confirm template deletion"><span>Delete “{own.name}”?</span>
        <button className="quiet danger" disabled={busy} onClick={()=>void save("presentation.remove_template",{object,id:own.id,version:own.version},()=>open(builtIn[0]!.id))}>Confirm delete</button>
        <button className="quiet" onClick={()=>setPanel(undefined)}>Cancel</button></div>}
      {(pending||blocker.state==="blocked")&&<div className="toolbar" role="alert"><span>Discard your changes to these slides?</span>
        <button className="quiet danger" onClick={()=>{if(blocker.state==="blocked")blocker.proceed();else open(pending!);}}>Discard changes</button>
        <button className="quiet" onClick={()=>{setPending(undefined);if(blocker.state==="blocked")blocker.reset();}}>Keep editing</button></div>}
      {feedback}{error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
      {!!result.missing.length&&<p className="presentation-note">Empty or unavailable for this record: {result.missing.map(key=>{
        const f=data.fields.find(v=>v.key===key);return f?fieldLabel(f):key;}).join(", ")}.</p>}
      {!!result.shortened.length&&<p className="presentation-note">Shortened to fit on slide {result.shortened.map(i=>i+1).join(", ")}. Check the preview.</p>}
    </header>
    <div className="presentation-grid">
      <nav className="panel stack" aria-label="Slides">
        <ol>{deck.slides.map((s,i)=>{
          const page=result.pages.find(p=>p.source===i)!;
          return <li key={i}><button className="slide-thumb" aria-current={i===selected?"true":undefined} onClick={()=>select(i)}>
            <SlidePreview page={page} theme={deck.theme}/><span>{i+1}. {page.name||kinds[s.kind]}</span></button></li>;
        })}</ol>
        <label>Add a slide<select value="" disabled={deck.slides.length>=MAX_SLIDES} onChange={e=>insert(newSlide(e.target.value as Slide["kind"],data))}>
          <option value="">Choose a type</option>
          {(Object.keys(kinds) as Slide["kind"][]).filter(k=>k!=="table"||data.related.contacts||data.related.deals).map(k=><option key={k} value={k}>{kinds[k]}</option>)}
        </select></label>
      </nav>
      <section className="stack" aria-label="Preview">
        {pages.map((p,i)=><SlidePreview key={i} page={p} theme={deck.theme} label={"Preview of slide "+(selected+1)+(i?", part "+(i+1):"")}/>)}
      </section>
      <section className="panel stack" aria-label="Edit slide">
        <h2>{kinds[slide.kind]} slide</h2>
        <SlideForm key={selected+slide.kind} slide={slide} data={data} change={changeSlide}/>
        <div className="toolbar">
          <button className="quiet" disabled={!selected} onClick={()=>move(-1)}>Move up</button>
          <button className="quiet" disabled={selected===deck.slides.length-1} onClick={()=>move(1)}>Move down</button>
          <button className="quiet" disabled={deck.slides.length>=MAX_SLIDES} onClick={()=>insert(structuredClone(slide))}><RecordIcon name="duplicate"/>Duplicate</button>
          <button className="quiet danger" disabled={deck.slides.length===1} onClick={()=>{change({...deck,slides:deck.slides.filter((_,i)=>i!==selected)});select(Math.max(0,selected-1));}}><RecordIcon name="remove"/>Remove slide</button>
        </div>
      </section>
    </div>
  </section>;
}

function TextInput({label,value,max,data,rows,change}:{label:string;value:string;max:number;data:RecordData;rows?:number;change:(v:string)=>void}){
  const options=[...[["record_name","Record name"],["workspace","Workspace"],["me","My name"],["today","Today"]].map(([key,name])=>({key:key!,name:name!})),
    ...data.fields.map(f=>({key:f.key,name:fieldLabel(f)}))];
  const props={value,maxLength:max,onChange:(e:{target:{value:string}})=>change(e.target.value)};
  return <div className="stack presentation-field">
    <label>{label}{rows?<textarea rows={rows} {...props}/>:<input {...props}/>}</label>
    <select aria-label={"Insert field in "+label.toLowerCase()} value="" onChange={e=>{
      const next=(value&&!/\s$/.test(value)?value+" ":value)+"{{"+e.target.value+"}}";
      if(next.length<=max)change(next);
    }}><option value="">Insert field…</option>{options.map(o=><option key={o.key} value={o.key}>{o.name}</option>)}</select>
  </div>;
}

function Choices({legend,options,value,max,change}:{legend:string;options:{key:string;name:string}[];value:string[];max:number;change:(v:string[])=>void}){
  return <fieldset className="choices"><legend>{legend} · {value.length} of {max}</legend>
    {options.map(o=>{
      const at=value.indexOf(o.key);
      return <label key={o.key} className="check-row"><input type="checkbox" checked={at>=0} disabled={at<0&&value.length>=max}
        onChange={()=>change(at<0?[...value,o.key]:value.filter(k=>k!==o.key))}/>{o.name}{at>=0&&" · "+(at+1)}</label>;
    })}
  </fieldset>;
}

function SlideForm({slide,data,change}:{slide:Slide;data:RecordData;change:(s:Slide)=>void}){
  const title=<TextInput label="Title" value={slide.title} max={200} data={data} change={v=>change({...slide,title:v})}/>;
  if(slide.kind==="cover")return <>{title}<TextInput label="Subtitle" value={slide.subtitle} max={400} data={data} change={subtitle=>change({...slide,subtitle})}/></>;
  if(slide.kind==="text")return <>{title}<TextInput label="Text" rows={9} value={slide.body} max={4000} data={data} change={body=>change({...slide,body})}/>
    <p className="lede">Start a line with “- ” for a bullet. Long text continues on another slide.</p></>;
  if(slide.kind==="facts")return <>{title}<Choices legend="Facts" max={8} value={slide.fields} options={data.fields.map(f=>({key:f.key,name:fieldLabel(f)}))} change={fields=>change({...slide,fields})}/></>;
  if(slide.kind==="table"){
    const sources=(["contacts","deals"] as const).filter(s=>data.related[s]||s===slide.source);
    const first=data.related[slide.source]?.rows[0];
    return <>{title}<label>Records<select value={slide.source} onChange={e=>{const source=e.target.value as typeof slide.source;change({...slide,source,columns:tableColumns[source]});}}>
      {sources.map(s=><option key={s} value={s}>{s==="contacts"?"Contacts":"Deals"}</option>)}</select></label>
      {first?<Choices legend="Columns" max={6} value={slide.columns} options={first.map(f=>({key:f.key,name:fieldLabel(f)}))} change={columns=>{if(columns.length)change({...slide,columns});}}/>:
        <p className="lede">Columns can be changed on a record that has {slide.source}.</p>}</>;
  }
  const edit=(i:number,step:Partial<{label:string;date:string}>)=>change({...slide,steps:slide.steps.map((s,n)=>n===i?{...s,...step}:s)});
  return <>{title}{slide.steps.map((s,i)=><fieldset key={i} className="stack"><legend>Step {i+1}</legend>
    <label>Name<input value={s.label} maxLength={100} onChange={e=>edit(i,{label:e.target.value})}/></label>
    <label>Date or note<input value={s.date} maxLength={100} onChange={e=>edit(i,{date:e.target.value})}/></label>
    <button className="quiet" onClick={()=>change({...slide,steps:slide.steps.filter((_,n)=>n!==i)})}>Remove step {i+1}</button></fieldset>)}
    <button className="quiet" disabled={slide.steps.length>=6} onClick={()=>change({...slide,steps:[...slide.steps,{label:"",date:""}]})}><RecordIcon name="plus"/>Add step</button></>;
}
