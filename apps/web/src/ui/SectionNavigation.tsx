import { useEffect,useId,useLayoutEffect,useRef,useState } from "react";
import { Link,matchPath,useLocation } from "react-router";

interface Section {to:string;label:string}
interface Props {sections:Section[];admin:boolean}

// Leave complete labels on the bar. Keep the current section visible when it would
// otherwise fall into More, and preserve the original order in both groups.
function fit(width:number,gap:number,sizes:number[],more:number,current:number){
  const total=sizes.reduce((sum,w)=>sum+w,0)+gap*(sizes.length-1);
  if(total<=width)return sizes.map((_,i)=>i);
  let remaining=width-more;
  const chosen:number[]=[];
  if(current>=0&&sizes[current]!+gap<=remaining){
    remaining-=sizes[current]!+gap;
    chosen.push(current);
  }
  for(const [i,w] of sizes.entries()){
    if(i===current)continue;
    if(w+gap>remaining)break;
    chosen.push(i);
    remaining-=w+gap;
  }
  return chosen.sort((a,b)=>a-b);
}

function Chevron(){
  return <svg aria-hidden="true" width="16" height="16" viewBox="0 0 16 16" fill="none">
    <path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
  </svg>;
}

export function SectionNavigation({sections,admin}:Props){
  const nav=useRef<HTMLElement>(null);
  const sizes=useRef<HTMLDivElement>(null);
  const trigger=useRef<HTMLButtonElement>(null);
  const popover=useRef<HTMLDivElement>(null);
  const id=useId();
  const {pathname}=useLocation();
  const path=pathname.startsWith("/p/")?"/pages":pathname==="/mail-calendar"||pathname.startsWith("/work/")?"/calendar":pathname;
  const current=sections.findIndex(s=>matchPath({path:s.to,end:s.to==="/"||s.to==="/admin"},path));
  const [visible,setVisible]=useState<number[]>([]);
  const [open,setOpen]=useState(false);
  const keys=sections.map(s=>s.to).join("|");

  useLayoutEffect(()=>{
    const row=nav.current!,measure=sizes.current!;
    const recalculate=()=>{
      const widths=Array.from(measure.children,el=>el.getBoundingClientRect().width);
      const more=widths.pop()!;
      const gap=parseFloat(getComputedStyle(row).columnGap)||0;
      const next=fit(row.getBoundingClientRect().width,gap,widths,more,current);
      setVisible(previous=>previous.join(",")===next.join(",")?previous:next);
    };
    recalculate();
    const observer=new ResizeObserver(recalculate);
    observer.observe(row);
    observer.observe(measure);
    return ()=>observer.disconnect();
  },[keys,current]);

  const overflow=sections.filter((_,index)=>!visible.includes(index));
  useEffect(()=>setOpen(false),[pathname,visible]);
  useEffect(()=>{
    if(!open)return;
    const dismiss=(e:Event)=>{
      if(!trigger.current?.contains(e.target as Node)&&!popover.current?.contains(e.target as Node))setOpen(false);
    };
    const close=(e:KeyboardEvent)=>{
      if(e.key==="Escape"){setOpen(false);trigger.current?.focus();}
    };
    document.addEventListener("pointerdown",dismiss);
    document.addEventListener("focusin",dismiss);
    document.addEventListener("keydown",close);
    return ()=>{
      document.removeEventListener("pointerdown",dismiss);
      document.removeEventListener("focusin",dismiss);
      document.removeEventListener("keydown",close);
    };
  },[open]);

  function link(section:Section){
    return <Link key={section.to} to={section.to} className="section-link"
      aria-current={section===sections[current]?"page":undefined} onClick={()=>setOpen(false)}>{section.label}</Link>;
  }
  return <nav ref={nav} aria-label={admin?"Administration":"Workspace sections"} className="sections top-sections">
    <div className="measure-clip" aria-hidden="true">
      <div className="section-sizes" ref={sizes}>
        {sections.map(s=><span key={s.to} className="section-link" data-title={s.label}/>)}
        <span className="section-link more-trigger" data-title="More"><Chevron/></span>
      </div>
    </div>
    <div className="section-strip">
      {sections.filter((_,index)=>visible.includes(index)).map(link)}
      {overflow.length>0&&<button type="button" className="section-link more-trigger" ref={trigger}
        aria-controls={open?id:undefined} aria-expanded={open} onClick={()=>setOpen(!open)}>More<Chevron/></button>}
    </div>
    {overflow.length>0&&open&&<div className="section-overflow" role="group" aria-label="More sections" id={id} ref={popover}>
      {overflow.map(link)}
    </div>}
  </nav>;
}
