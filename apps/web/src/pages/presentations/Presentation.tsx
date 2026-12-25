import { useQuery } from "@tanstack/react-query";
import { useEffect,useMemo,useRef,useState } from "react";
import { Link,useBlocker,useParams } from "react-router";
import { describeError,read,type Me } from "../../api.js";
import { useAccess } from "../../session.js";
import { RecordIcon } from "../../ui/RecordIcon.js";
import { ErrorState,Loading } from "../../ui/states.js";
import { useWrite } from "../../write.js";
import { downloadBlob } from "../ExportCsv.js";
import { recordPath } from "../Lookup.js";
import { formattedDate } from "../record-data.js";
import { AiDraft,AiTarget } from "./AiDraft.js";
import { DOCX_TYPE,docxFile } from "./docx.js";
import { ColorSelect,FreeCanvas,MAX_ELEMENTS,nameOf,place } from "./FreeCanvas.js";
import { addPicture,readPicture } from "./images.js";
import { layoutDeck,themes,toFree } from "./layout.js";
import { cardStyles,conditions,fieldLabel,kinds,MAX_SLIDES,newSlide,prune,starters,tableColumns,visible,type CardStyle,type Condition,type Context,type FreeElement,type Picture,type Deck,type RecordData,type Slide,type ThemeName } from "./model.js";
import { PPTX_TYPE,pptxFile } from "./pptx.js";
import { SlidePreview } from "./Preview.js";
import "./presentation.css";

interface Template {id:string;name:string;version:number;shared:boolean}
const contextOf=(data:RecordData,me:Me):Context=>({...data,workspace:me.tenantName??"",me:me.displayName??"",today:formattedDate(new Date().toISOString())});

export function PresentationPage(){
  const {object="",id=""}=useParams();
  const access=useAccess();
  const data=useQuery({queryKey:["presentation",object,id],queryFn:()=>read<RecordData>("presentation.data",{object,id,purpose:"preview"}),refetchOnWindowFocus:false});
  const templates=useQuery({queryKey:["presentation-templates",object],queryFn:()=>read<{items:Template[]}>("presentation.templates",{object})});
  const ai=useQuery({queryKey:["ai-status"],queryFn:()=>read<{ready:false}|{ready:true;host:string;model:string}>("ai_text.status")});
  const target=useMemo(()=>ai.data?.ready?{object,id,host:ai.data.host,model:ai.data.model}:null,[ai.data,object,id]);
  const back=<Link to={recordPath(object,id)}>← Back to record</Link>;
  if(data.isError)return <section className="stack">{back}<ErrorState error={data.error}/></section>;
  if(templates.isError)return <section className="stack">{back}<ErrorState error={templates.error}/></section>;
  if(access.state!=="ready"||!data.data||!templates.data)return <Loading label="Preparing slides…"/>;
  return <AiTarget value={target}><Workspace key={object+id} object={object} id={id} data={data.data} me={access.me} saved={templates.data.items}/></AiTarget>;
}

function Workspace({object,id,data,me,saved}:{object:string;id:string;data:RecordData;me:Me;saved:Template[]}){
  const builtIn=useMemo(()=>starters(object),[object]);
  const [source,setSource]=useState(builtIn[0]!.id);
  // Undo keeps whole decks. Slides and pictures are shared between them, so this stays small.
  const [history,setHistory]=useState<{past:Deck[];deck:Deck;future:Deck[]}>({past:[],deck:builtIn[0]!.deck,future:[]});
  const lastStep=useRef({name:"",at:0});
  const {deck}=history;
  const [baseline,setBaseline]=useState(()=>JSON.stringify(builtIn[0]!.deck));
  const [chosen,setChosen]=useState(0);
  const [picked,pick]=useState<number>();
  const [version,setVersion]=useState(0);
  const [pending,setPending]=useState<string>();
  const [panel,setPanel]=useState<"save"|"remove">();
  const [opening,setOpening]=useState(false);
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
  const admin=me.permissions.some(p=>p==="schema:admin:all"||p==="*:admin:all");
  const current=saved.find(t=>t.id===source);
  const own=current&&(!current.shared||admin)?current:undefined;
  const selected=Math.min(chosen,deck.slides.length-1);
  const select=(i:number)=>{setChosen(i);pick(undefined);};
  const slide=deck.slides[selected]!;
  const shown=visible(slide,data);
  const pages=shown?result.pages.filter(p=>p.source===selected):layoutDeck({...deck,slides:[{...slide,when:undefined}]},context).pages;
  const free=useMemo(()=>toFree(slide,deck,context),[slide,deck,context]);

  /** Typing in one field or one drag is a single undo step. */
  function change(next:Deck,step=""){
    if(opening)return; // The template that is loading would replace this edit.
    const now=Date.now(),last=lastStep.current;
    const same=step!==""&&step===last.name&&(step.startsWith("drag")||now-last.at<1000);
    lastStep.current={name:step,at:now};
    setHistory(h=>({past:same?h.past:[...h.past.slice(-49),h.deck],deck:next,future:[]}));
    setMessage("");setError("");
  }
  function changeSlide(next:Slide,step=""){change({...deck,slides:deck.slides.map((s,i)=>i===selected?next:s)},step);}
  function travel(back:boolean){
    lastStep.current={name:"",at:0};pick(undefined);setMessage("");setError("");
    setHistory(h=>back?h.past.length?{past:h.past.slice(0,-1),deck:h.past.at(-1)!,future:[h.deck,...h.future]}:h:
      h.future.length?{past:[...h.past,h.deck],deck:h.future[0]!,future:h.future.slice(1)}:h);
  }
  async function addImage(file:File,put:(deck:Deck,id:string)=>Deck){
    try{
      const picture=await readPicture(file);
      change(addPicture(deck,picture,put));
    }catch(e){setError(e instanceof Error?e.message:describeError(e));}
  }
  async function open(choice:string){
    setPending(undefined);setError("");
    let next=builtIn.find(t=>t.id===choice)?.deck;
    if(!next){
      setOpening(true);
      try{
        const row=await read<{version:number;deck:Deck}>("presentation.template",{object,id:choice});
        next=row.deck;setVersion(row.version);
      }catch(e){setError(describeError(e));return;}finally{setOpening(false);}
    }
    lastStep.current={name:"",at:0};
    setSource(choice);setHistory({past:[],deck:next,future:[]});setBaseline(JSON.stringify(next));select(0);setPanel(undefined);setMessage("");
  }
  function move(offset:number){
    const slides=[...deck.slides];
    slides.splice(selected+offset,0,slides.splice(selected,1)[0]!);
    change({...deck,slides});select(selected+offset);
  }
  function insert(added:Slide){
    change({...deck,slides:[...deck.slides.slice(0,selected+1),added,...deck.slides.slice(selected+1)]});select(selected+1);
  }
  async function download(word:boolean){
    setBuilding(true);setError("");setMessage("");
    try{
      // Read again: values or access may have changed while the slides were being edited.
      const fresh=await read<RecordData>("presentation.data",{object,id,purpose:"download"});
      const now=contextOf(fresh,me);
      if(!deck.slides.some(s=>visible(s,fresh))){setError("Every slide is hidden for this record.");return;}
      const name=(fresh.name||"presentation").normalize("NFKD").replace(/[^\p{L}\p{N}]+/gu,"-").replace(/^-|-$/g,"").slice(0,80)||"presentation";
      const used=prune(deck),title=fresh.name||"Presentation";
      if(word){
        downloadBlob(new Blob([docxFile(used,now,title,new Date())],{type:DOCX_TYPE}),name+".docx");
        setMessage("Word document downloaded.");
        return;
      }
      const {pages}=layoutDeck(used,now);
      downloadBlob(new Blob([pptxFile(pages,used.theme,title,new Date(),used.images)],{type:PPTX_TYPE}),name+".pptx");
      setMessage(pages.length+(pages.length===1?" slide":" slides")+" downloaded.");
    }catch(e){setError(describeError(e));}finally{setBuilding(false);}
  }
  function saveTemplate(form:FormData){
    const update=own&&!form.has("copy");
    const stored=prune(deck);
    const shared=update?own.shared:form.has("shared");
    void save("presentation.save_template",{object,name:form.get("name"),shared,deck:stored,...(update?{id:own.id,version}:{})},row=>{
      setSource(row.id);setVersion(row.version);setHistory(h=>({...h,deck:stored}));setBaseline(JSON.stringify(stored));setPanel(undefined);setMessage("Template saved.");
    });
  }

  return <section className="stack record-detail presentation">
    <nav className="record-nav" aria-label="Record navigation"><Link to={recordPath(object,id)}>← Back to record</Link></nav>
    <header className="panel stack">
      <div className="presentation-bar">
        <div><p className="eyebrow">Presentation</p><h1>{data.name||"Record"}</h1></div>
        <div className="toolbar"><button className="quiet" disabled={building} onClick={()=>void download(true)}><RecordIcon name="download"/>Download Word</button>
          <button className="button" disabled={building} onClick={()=>void download(false)}><RecordIcon name="download"/>{building?"Preparing…":"Download PowerPoint"}</button></div>
      </div>
      <div className="toolbar presentation-tools">
        <label>Template<select disabled={opening} value={source} onChange={e=>{if(dirty)setPending(e.target.value);else void open(e.target.value);}}>
          <optgroup label="Built in">{builtIn.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>
          {([["Workspace",true],["My templates",false]] as const).map(([label,shared])=>{
            const items=saved.filter(t=>t.shared===shared);
            return !!items.length&&<optgroup key={label} label={label}>{items.map(t=><option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>;
          })}
        </select></label>
        <label>Theme<select value={deck.theme} onChange={e=>change({...deck,theme:e.target.value as ThemeName})}>
          {Object.entries(themes).map(([key,t])=><option key={key} value={key}>{t.label}</option>)}</select></label>
        <label>Footer<input value={deck.footer} maxLength={200} onChange={e=>change({...deck,footer:e.target.value},"footer")}/></label>
        <ImageButton label={deck.logo?"Replace logo":"Add logo"} choose={f=>addImage(f,(d,logo)=>({...d,logo}))}/>
        {deck.logo&&<button className="quiet" onClick={()=>change(prune({...deck,logo:null}))}>Remove logo</button>}
        <button className="quiet" disabled={!history.past.length} onClick={()=>travel(true)}>Undo</button>
        <button className="quiet" disabled={!history.future.length} onClick={()=>travel(false)}>Redo</button>
        <button className="quiet" aria-expanded={panel==="save"} onClick={()=>setPanel(panel==="save"?undefined:"save")}><RecordIcon name="bookmark"/>Save as template</button>
        {own&&<button className="quiet danger" onClick={()=>setPanel("remove")}>Delete template</button>}
      </div>
      {panel==="save"&&<form className="toolbar" onSubmit={e=>{e.preventDefault();saveTemplate(new FormData(e.currentTarget));}}>
        <label>Template name<input name="name" required maxLength={100} defaultValue={own?.name}/></label>
        {own&&<label className="check-row"><input type="checkbox" name="copy"/> Save as a new template</label>}
        {admin&&!own&&<label className="check-row"><input type="checkbox" name="shared"/> Share with the workspace</label>}
        {own?.shared&&<p>This changes the template for everyone in the workspace. A new template is private.</p>}
        <button className="button" disabled={busy}>Save template</button>
        <button className="quiet" type="button" onClick={()=>setPanel(undefined)}>Cancel</button>
        <p>Placeholders are filled again for each record. Text you type is stored as it is, so avoid personal details.</p>
      </form>}
      {panel==="remove"&&own&&<div className="toolbar" role="group" aria-label="Confirm template deletion"><span>Delete “{own.name}”{own.shared?" for everyone":""}?</span>
        <button className="quiet danger" disabled={busy} onClick={()=>void save("presentation.remove_template",{object,id:own.id,version:own.version},()=>void open(builtIn[0]!.id))}>Confirm delete</button>
        <button className="quiet" onClick={()=>setPanel(undefined)}>Cancel</button></div>}
      {(pending||blocker.state==="blocked")&&<div className="toolbar" role="alert"><span>Discard your changes to these slides?</span>
        <button className="quiet danger" onClick={()=>{if(blocker.state==="blocked")blocker.proceed();else void open(pending!);}}>Discard changes</button>
        <button className="quiet" onClick={()=>{setPending(undefined);if(blocker.state==="blocked")blocker.reset();}}>Keep editing</button></div>}
      {feedback}{error&&<p role="alert">{error}</p>}{message&&<p role="status">{message}</p>}
      {!!result.missing.length&&<p className="presentation-note">Empty or unavailable for this record: {result.missing.map(key=>{
        const f=data.fields.find(v=>v.key===key);return f?fieldLabel(f):key;}).join(", ")}.</p>}
      {!!result.shortened.length&&<p className="presentation-note">Shortened to fit on slide {result.shortened.map(i=>i+1).join(", ")}. Check the preview.</p>}
    </header>
    <div className="presentation-grid" inert={opening}>
      <nav className="panel stack" aria-label="Slides">
        <ol>{deck.slides.map((s,i)=>{
          const page=result.pages.find(p=>p.source===i);
          return <li key={i}><button className="slide-thumb" aria-current={i===selected?"true":undefined} onClick={()=>select(i)}>
            {page?<SlidePreview page={page} theme={deck.theme} images={deck.images}/>:<span className="slide-hidden">Hidden for this record</span>}
            <span>{i+1}. {page?.name||s.title||kinds[s.kind]}</span></button></li>;
        })}</ol>
        <label>Add a slide<select value="" disabled={deck.slides.length>=MAX_SLIDES} onChange={e=>insert(newSlide(e.target.value as Slide["kind"],data))}>
          <option value="">Choose a type</option>
          {(Object.keys(kinds) as Slide["kind"][]).filter(k=>k!=="table"||data.related.contacts||data.related.deals).map(k=><option key={k} value={k}>{kinds[k]}</option>)}
        </select></label>
      </nav>
      <section className="stack presentation-preview" aria-label="Preview">
        {!shown&&<p className="presentation-note">Hidden for this record by its condition. It is not in the downloaded file.</p>}
        {slide.kind==="free"&&pages[0]?<FreeCanvas slide={slide} page={pages[0]} theme={deck.theme} images={deck.images??{}} label={"Preview of slide "+(selected+1)} picked={picked} pick={pick}
          change={changeSlide} remove={i=>{pick(undefined);changeSlide({...slide,elements:slide.elements.filter((_,n)=>n!==i)});}}/>:
        pages.map((p,i)=><SlidePreview key={i} page={p} theme={deck.theme} images={deck.images} label={"Preview of slide "+(selected+1)+(i?", part "+(i+1):"")}/>)}
      </section>
      <section className="panel stack" aria-label="Edit slide">
        <h2>{kinds[slide.kind]} slide</h2>
        {slide.kind==="free"?<FreeForm slide={slide} data={data} theme={deck.theme} picked={picked} pick={pick} change={changeSlide}
          addImage={(f,put)=>void addImage(f,(d,id)=>({...d,slides:d.slides.map((s,i)=>i===selected&&s.kind==="free"?put(s,id):s)}))}/>:
        <SlideForm key={selected+slide.kind} slide={slide} data={data} images={deck.images??{}} change={changeSlide}
          addImage={f=>void addImage(f,(d,image)=>({...d,slides:d.slides.map((s,i)=>i===selected&&s.kind==="image"?{...s,image}:s)}))}/>}
        <WhenForm key={"when"+selected} slide={slide} data={data} change={changeSlide}/>
        {free&&<button className="quiet" onClick={()=>changeSlide(free)}>Edit freely</button>}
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
    {!!rows&&<AiDraft label={label} value={value} max={max} use={change}/>}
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

function ImageButton({label,choose}:{label:string;choose:(f:File)=>void}){
  return <label className="quiet file-button">{label}<input type="file" accept="image/png,image/jpeg,image/webp" onChange={e=>{const f=e.target.files?.[0];e.target.value="";if(f)choose(f);}}/></label>;
}
function WhenForm({slide,data,change}:{slide:Slide;data:RecordData;change:(s:Slide,step?:string)=>void}){
  const rule=slide.when;
  return <fieldset className="stack"><legend>Show this slide</legend>
    <label>When<select value={rule?.field??""} onChange={e=>change({...slide,when:e.target.value?{op:"filled",value:"",...rule,field:e.target.value}:undefined})}>
      <option value="">Always</option>
      {rule&&!data.fields.some(f=>f.key===rule.field)&&<option value={rule.field}>{rule.field}</option>}
      {data.fields.map(f=><option key={f.key} value={f.key}>{fieldLabel(f)}</option>)}</select></label>
    {rule&&<label>Condition<select value={rule.op} onChange={e=>change({...slide,when:{...rule,op:e.target.value as Condition["op"]}})}>
      {Object.entries(conditions).map(([k,name])=><option key={k} value={k}>{name}</option>)}</select></label>}
    {rule&&rule.op!=="filled"&&rule.op!=="empty"&&<label>Value<input value={rule.value} maxLength={200} placeholder="Dates as 2027-01-31" onChange={e=>change({...slide,when:{...rule,value:e.target.value}},"when")}/></label>}
  </fieldset>;
}
type Free=Extract<Slide,{kind:"free"}>;
function FreeForm({slide,data,theme,picked,pick,change,addImage}:{slide:Free;data:RecordData;theme:ThemeName;picked:number|undefined;pick:(i:number|undefined)=>void;
  change:(s:Slide,step?:string)=>void;addImage:(f:File,put:(s:Free,id:string)=>Free)=>void}){
  const e=picked===undefined?undefined:slide.elements[picked];
  const full=slide.elements.length>=MAX_ELEMENTS;
  const set=(part:Partial<FreeElement>,step="")=>change({...slide,elements:slide.elements.map((x,i)=>i===picked?{...x,...part} as FreeElement:x)},step&&step+picked);
  const add=(x:FreeElement)=>{change({...slide,elements:[...slide.elements,x]});pick(slide.elements.length);};
  const layer=(to:number)=>{const elements=[...slide.elements];elements.splice(to,0,elements.splice(picked!,1)[0]!);change({...slide,elements});pick(to);};
  const number=(label:string,k:"x"|"y"|"w"|"h")=><label>{label}<input type="number" step=".1" min="0" max={k==="x"||k==="w"?13.33:7.5} value={e![k]}
    onChange={event=>{const n=event.target.valueAsNumber;if(Number.isFinite(n))set(place({x:e!.x,y:e!.y,w:e!.w,h:e!.h,[k]:n}),"box"+k);}}/></label>;
  return <>
    <label>Background<select value={slide.background} onChange={x=>change({...slide,background:x.target.value as Free["background"]})}>
      <option value="white">White</option><option value="soft">Soft</option><option value="dark">Dark</option></select></label>
    <div className="toolbar">
      <button className="quiet" disabled={full} onClick={()=>add({type:"text",x:.7,y:2.5,w:5,h:1.2,text:"Text",size:18,color:slide.background==="dark"?"white":"ink",bold:false,align:"left",anchor:"top",heading:false})}><RecordIcon name="plus"/>Text</button>
      <button className="quiet" disabled={full} onClick={()=>add({type:"shape",x:.7,y:2.5,w:3,h:2,shape:"roundRect",fill:"soft",outline:false})}><RecordIcon name="plus"/>Shape</button>
      {!full&&<ImageButton label="Add image" choose={f=>{addImage(f,(s,image)=>({...s,elements:[...s.elements,{type:"image",x:4.2,y:2,w:5,h:4,image}]}));pick(slide.elements.length);}}/>}
    </div>
    <label>Element<select value={e?picked:""} onChange={x=>pick(x.target.value===""?undefined:Number(x.target.value))}><option value="">None selected</option>
      {slide.elements.map((x,i)=><option key={i} value={i}>{nameOf(x,i)}</option>)}</select></label>
    {!e&&<p className="lede">Select an element on the slide, then drag it. Arrow keys move it and Shift with an arrow key resizes it.</p>}
    {e?.type==="text"&&<><TextInput key={picked} label="Text" rows={4} value={e.text} max={4000} data={data} change={text=>set({text},"text")}/>
      <div className="pair"><label>Size<input type="number" min="8" max="96" value={e.size} onChange={x=>{const size=x.target.valueAsNumber;if(size>=8&&size<=96)set({size},"size");}}/></label>
        <ColorSelect label="Colour" value={e.color} theme={theme} change={color=>set({color})}/>
        <label>Align<select value={e.align} onChange={x=>set({align:x.target.value as typeof e.align})}><option value="left">Left</option><option value="center">Centre</option><option value="right">Right</option></select></label>
        <label>Position<select value={e.anchor} onChange={x=>set({anchor:x.target.value as typeof e.anchor})}><option value="top">Top</option><option value="middle">Middle</option><option value="bottom">Bottom</option></select></label></div>
      <label className="check-row"><input type="checkbox" checked={e.bold} onChange={()=>set({bold:!e.bold})}/> Bold</label>
      <label className="check-row"><input type="checkbox" checked={e.heading} onChange={()=>change({...slide,elements:slide.elements.map((x,i)=>x.type==="text"?{...x,heading:i===picked&&!e.heading}:x)})}/> Slide title</label></>}
    {e?.type==="shape"&&<><div className="pair"><label>Shape<select value={e.shape} onChange={x=>set({shape:x.target.value as typeof e.shape})}><option value="roundRect">Rounded box</option><option value="rect">Box</option><option value="ellipse">Circle</option></select></label>
      <ColorSelect label="Colour" value={e.fill} theme={theme} change={fill=>set({fill})}/></div>
      <label className="check-row"><input type="checkbox" checked={e.outline} onChange={()=>set({outline:!e.outline})}/> Outline only</label></>}
    {e&&<><div className="pair">{number("Left","x")}{number("Top","y")}{number("Width","w")}{number("Height","h")}</div>
      <div className="toolbar"><button className="quiet" disabled={picked===slide.elements.length-1} onClick={()=>layer(slide.elements.length-1)}>To front</button>
        <button className="quiet" disabled={!picked} onClick={()=>layer(0)}>To back</button>
        <button className="quiet danger" onClick={()=>{pick(undefined);change({...slide,elements:slide.elements.filter((_,i)=>i!==picked)});}}>Remove element</button></div></>}
  </>;
}

function SlideForm({slide,data,images,change,addImage}:{slide:Exclude<Slide,{kind:"free"}>;data:RecordData;images:Record<string,Picture>;change:(s:Slide,step?:string)=>void;addImage:(f:File)=>void}){
  const title=<TextInput label="Title" value={slide.title} max={200} data={data} change={v=>change({...slide,title:v},"title")}/>;
  if(slide.kind==="cover")return <>{title}<TextInput label="Subtitle" value={slide.subtitle} max={400} data={data} change={subtitle=>change({...slide,subtitle},"subtitle")}/></>;
  if(slide.kind==="text")return <>{title}<TextInput label="Text" rows={9} value={slide.body} max={4000} data={data} change={body=>change({...slide,body},"body")}/>
    <p className="lede">Start a line with “- ” for a bullet. Long text continues on another slide.</p></>;
  if(slide.kind==="facts")return <>{title}<Choices legend="Facts" max={8} value={slide.fields} options={data.fields.map(f=>({key:f.key,name:fieldLabel(f)}))} change={fields=>change({...slide,fields})}/></>;
  if(slide.kind==="table"){
    const sources=(["contacts","deals"] as const).filter(s=>data.related[s]||s===slide.source);
    const first=data.related[slide.source]?.rows[0];
    return <>{title}<label>Records<select value={slide.source} onChange={e=>{const source=e.target.value as typeof slide.source;change({...slide,source,columns:tableColumns[source]});}}>
      {sources.map(s=><option key={s} value={s}>{s==="contacts"?"Contacts":"Deals"}</option>)}</select></label>
      {first?<Choices legend="Columns" max={6} value={slide.columns} options={first.map(f=>({key:f.key,name:fieldLabel(f)}))} change={columns=>{if(columns.length)change({...slide,columns});}}/>:
        <p className="lede">Columns can be changed on a record that has {slide.source}.</p>}
      <label className="check-row"><input type="checkbox" checked={!!slide.total} onChange={()=>change({...slide,total:!slide.total})}/> Total amounts per currency</label></>;
  }
  if(slide.kind==="image")return <>{title}
    <div className="toolbar"><ImageButton label={slide.image&&images[slide.image]?"Replace image":"Choose image"} choose={addImage}/>
      {slide.image&&<button className="quiet" onClick={()=>change({...slide,image:null})}>Remove image</button>}</div>
    <label>Image side<select value={slide.side} onChange={e=>change({...slide,side:e.target.value as "left"|"right"})}><option value="left">Left</option><option value="right">Right</option></select></label>
    <TextInput label="Text" rows={6} value={slide.body} max={2000} data={data} change={body=>change({...slide,body},"body")}/></>;
  if(slide.kind==="cards"){
    const edit=(i:number,part:Partial<{title:string;body:string}>,step:string)=>change({...slide,items:slide.items.map((x,n)=>n===i?{...x,...part}:x)},step+i);
    return <>{title}<label>Style<select value={slide.style} onChange={e=>change({...slide,style:e.target.value as CardStyle})}>
      {Object.entries(cardStyles).map(([k,name])=><option key={k} value={k}>{name}</option>)}</select></label>
      {slide.items.map((x,i)=><fieldset key={i} className="stack"><legend>Box {i+1}</legend>
        <TextInput label={slide.style==="stats"?"Number":"Heading"} value={x.title} max={200} data={data} change={v=>edit(i,{title:v},"card")}/>
        <TextInput label="Text" rows={3} value={x.body} max={1000} data={data} change={v=>edit(i,{body:v},"cardbody")}/>
        <button className="quiet" disabled={slide.items.length===1} onClick={()=>change({...slide,items:slide.items.filter((_,n)=>n!==i)})}>Remove box {i+1}</button></fieldset>)}
      <button className="quiet" disabled={slide.items.length>=6} onClick={()=>change({...slide,items:[...slide.items,{title:"",body:""}]})}><RecordIcon name="plus"/>Add box</button></>;
  }
  const edit=(i:number,step:Partial<{label:string;date:string}>)=>change({...slide,steps:slide.steps.map((s,n)=>n===i?{...s,...step}:s)},"step"+i+Object.keys(step)[0]);
  return <>{title}{slide.steps.map((s,i)=><fieldset key={i} className="stack"><legend>Step {i+1}</legend>
    <label>Name<input value={s.label} maxLength={100} onChange={e=>edit(i,{label:e.target.value})}/></label>
    <label>Date or note<input value={s.date} maxLength={100} onChange={e=>edit(i,{date:e.target.value})}/></label>
    <button className="quiet" onClick={()=>change({...slide,steps:slide.steps.filter((_,n)=>n!==i)})}>Remove step {i+1}</button></fieldset>)}
    <button className="quiet" disabled={slide.steps.length>=6} onClick={()=>change({...slide,steps:[...slide.steps,{label:"",date:""}]})}><RecordIcon name="plus"/>Add step</button></>;
}
