import type { CSSProperties } from "react";
import { HEIGHT,WIDTH,themes,type Element,type Page } from "./layout.js";
import type { Picture,ThemeName } from "./model.js";

/** Draws the same elements as the .pptx writer. Sizes use container units, so a thumbnail is a smaller slide. */
export function SlidePreview({page,theme,images,label}:{page:Page;theme:ThemeName;images?:Record<string,Picture>|undefined;label?:string}){
  const colors=themes[theme].colors;
  const font=(points:number)=>points/72/WIDTH*100+"cqw";
  const box=(e:Element):CSSProperties=>({left:e.x/WIDTH*100+"%",top:e.y/HEIGHT*100+"%",width:e.w/WIDTH*100+"%",height:e.h/HEIGHT*100+"%"});
  return <div className="slide-preview" {...(label?{role:"group","aria-label":label}:{"aria-hidden":true})} style={{background:"#"+colors[page.background]}}>
    {page.elements.map((e,i)=>{
      if(e.kind==="shape")return <span key={i} style={{...box(e),...(e.outline?{border:".16cqw solid #"+colors[e.fill]}:{background:"#"+colors[e.fill]}),borderRadius:e.shape==="ellipse"?"50%":e.shape==="roundRect"?"1cqw":0}}/>;
      if(e.kind==="image")return <img key={i} style={box(e)} src={images?.[e.image]?.data} alt="" draggable={false}/>;
      if(e.kind==="table")return <table key={i} style={{...box(e),fontSize:font(e.size),color:"#"+colors.ink}}>
        <colgroup>{e.widths.map((w,n)=><col key={n} style={{width:w/e.w*100+"%"}}/>)}</colgroup>
        <thead><tr style={{background:"#"+colors.accent,color:"#"+colors.white}}>{e.rows[0]!.map((c,n)=><th key={n} scope="col">{c}</th>)}</tr></thead>
        <tbody>{e.rows.slice(1).map((r,n)=><tr key={n} style={{borderColor:"#"+colors.soft,fontWeight:e.total&&n===e.rows.length-2?700:400}}>{r.map((c,m)=><td key={m}>{c}</td>)}</tr>)}</tbody>
      </table>;
      return <div key={i} style={{...box(e),fontSize:font(e.size),color:"#"+colors[e.color],fontWeight:e.bold?700:400,textAlign:e.align??"left",
        justifyContent:e.anchor==="middle"?"center":e.anchor==="bottom"?"flex-end":"flex-start"}}>
        {e.paragraphs.map((p,n)=><p key={n} className={p.bullet?"bullet":""} style={{marginBottom:e.paragraphs.length>1?".5em":0}}>{p.text||"\u00a0"}</p>)}
      </div>;
    })}
  </div>;
}
