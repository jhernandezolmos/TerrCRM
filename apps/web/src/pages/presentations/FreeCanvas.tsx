import { useRef,type KeyboardEvent,type PointerEvent } from "react";
import { HEIGHT,WIDTH,themes,type Page } from "./layout.js";
import type { Box,Color,FreeElement,Picture,Slide,ThemeName } from "./model.js";
import { SlidePreview } from "./Preview.js";

type Free=Extract<Slide,{kind:"free"}>;
export const MAX_ELEMENTS=60;
const GRID=.1,MIN={w:.2,h:.1};
const snap=(n:number)=>Math.round(Math.round(n/GRID)*GRID*100)/100;
/** Keeps an element on the slide. */
export function place(box:Box):Box{
  const w=Math.min(WIDTH,Math.max(MIN.w,box.w)),h=Math.min(HEIGHT,Math.max(MIN.h,box.h));
  const tidy=(n:number)=>Math.floor(n*100+1e-6)/100;
  return {x:tidy(Math.min(WIDTH-w,Math.max(0,box.x))),y:tidy(Math.min(HEIGHT-h,Math.max(0,box.y))),w:tidy(w),h:tidy(h)};
}
export const nameOf=(e:FreeElement,i:number)=>(e.type==="text"?"Text":e.type==="image"?"Image":"Shape")+" "+(i+1)+(e.type==="text"&&e.text.trim()?": "+e.text.trim().slice(0,40):"");

/** Drag to move, drag the corner to resize. Arrow keys do the same, so a mouse is not needed. */
export function FreeCanvas({slide,page,theme,images,label,picked,pick,change,remove}:{slide:Free;page:Page;theme:ThemeName;images:Record<string,Picture>;label:string;
  picked:number|undefined;pick:(i:number|undefined)=>void;change:(s:Free,step:string)=>void;remove:(i:number)=>void}){
  const frame=useRef<HTMLDivElement>(null);
  const drag=useRef<{x:number;y:number;box:Box;resize:boolean;step:string}>(undefined);
  const set=(i:number,box:Box,step:string)=>change({...slide,elements:slide.elements.map((e,n)=>n===i?{...e,...place(box)}:e)},step);
  function down(event:PointerEvent<HTMLElement>,i:number,resize=false){
    if(event.button)return;
    const e=slide.elements[i]!;
    if(resize)event.preventDefault(); // Focus stays on the element.
    pick(i);
    // Touch scrolls the page until the element is selected.
    if(event.pointerType==="touch"&&picked!==i)return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current={x:event.clientX,y:event.clientY,box:{x:e.x,y:e.y,w:e.w,h:e.h},resize,step:"drag"+event.timeStamp};
  }
  function moving(event:PointerEvent<HTMLElement>,i:number){
    const from=drag.current;
    if(!from||!frame.current)return;
    const inch=frame.current.clientWidth/WIDTH,dx=(event.clientX-from.x)/inch,dy=(event.clientY-from.y)/inch;
    if(Math.hypot(event.clientX-from.x,event.clientY-from.y)<3)return;
    const b=from.box;
    set(i,from.resize?{...b,w:snap(Math.min(WIDTH-b.x,b.w+dx)),h:snap(Math.min(HEIGHT-b.y,b.h+dy))}:{...b,x:snap(b.x+dx),y:snap(b.y+dy)},from.step);
  }
  function key(event:KeyboardEvent,i:number){
    if(event.key==="Delete"||event.key==="Backspace"){event.preventDefault();remove(i);return;}
    if(event.key==="Escape"){pick(undefined);return;}
    const d=({ArrowLeft:[-GRID,0],ArrowRight:[GRID,0],ArrowUp:[0,-GRID],ArrowDown:[0,GRID]} as Record<string,[number,number]>)[event.key];
    if(!d)return;
    event.preventDefault();
    const b=slide.elements[i]!;
    set(i,event.shiftKey?{x:b.x,y:b.y,w:Math.min(WIDTH-b.x,b.w+d[0]),h:Math.min(HEIGHT-b.y,b.h+d[1])}:{x:b.x+d[0],y:b.y+d[1],w:b.w,h:b.h},"keys"+i);
  }
  const corner=picked===undefined?undefined:slide.elements[picked];
  const stop=()=>{drag.current=undefined;};
  return <div className="slide-canvas" ref={frame} role="group" aria-label={label}>
    <SlidePreview page={page} theme={theme} images={images}/>
    {slide.elements.map((e,i)=><button key={i} type="button" className="slide-handle" aria-pressed={picked===i} aria-label={nameOf(e,i)}
      style={{left:e.x/WIDTH*100+"%",top:e.y/HEIGHT*100+"%",width:e.w/WIDTH*100+"%",height:e.h/HEIGHT*100+"%"}}
      onFocus={()=>pick(i)} onPointerDown={event=>down(event,i)} onPointerMove={event=>moving(event,i)} onPointerUp={stop} onPointerCancel={stop} onKeyDown={event=>key(event,i)}/>)}
    {corner&&picked!==undefined&&<span className="slide-resize" aria-hidden="true" style={{left:(corner.x+corner.w)/WIDTH*100+"%",top:(corner.y+corner.h)/HEIGHT*100+"%"}}
      onPointerDown={event=>down(event,picked,true)} onPointerMove={event=>moving(event,picked)} onPointerUp={stop} onPointerCancel={stop}/>}
  </div>;
}

const colorNames:Record<Color,string>={dark:"Dark",accent:"Accent",light:"Light",soft:"Soft",ink:"Text",muted:"Grey",white:"White"};
export function ColorSelect({label,value,theme,change}:{label:string;value:Color;theme:ThemeName;change:(c:Color)=>void}){
  return <label>{label}<span className="color-select"><span aria-hidden="true" style={{background:"#"+themes[theme].colors[value]}}/>
    <select value={value} onChange={e=>change(e.target.value as Color)}>{Object.entries(colorNames).map(([k,name])=><option key={k} value={k}>{name}</option>)}</select></span></label>;
}
