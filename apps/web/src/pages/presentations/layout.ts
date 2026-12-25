/** Turns slides into positioned elements, in inches on a 13.333 x 7.5 slide. The preview and the .pptx file both draw
 * this one result. Long text gets smaller, then continues on another slide. */
import { fieldLabel,fieldText,merge,type Context,type Deck,type Field,type Slide,type ThemeName } from "./model.js";

export const WIDTH=13.333,HEIGHT=7.5;
export type Color="ink"|"white"|"dark"|"soft"|"accent"|"muted"|"light";
export const themes:Record<ThemeName,{label:string;colors:Record<Color,string>}>={
  violet:{label:"Violet",colors:{ink:"28334A",white:"FFFFFF",dark:"171F36",soft:"EEEBFB",accent:"6954C7",muted:"5C667C",light:"AC9AF0"}},
  forest:{label:"Forest",colors:{ink:"263A32",white:"FFFFFF",dark:"173328",soft:"E8F3ED",accent:"2F7157",muted:"566A60",light:"8CC5AB"}},
  berry:{label:"Berry",colors:{ink:"3B2A33",white:"FFFFFF",dark:"3A1626",soft:"FCEBF0",accent:"B03049",muted:"705863",light:"E79BAC"}},
};
interface Box {x:number;y:number;w:number;h:number}
export interface Paragraph {text:string;bullet?:boolean}
export type Element=
  |Box&{kind:"shape";shape:"rect"|"ellipse"|"roundRect";fill:Color}
  |Box&{kind:"text";paragraphs:Paragraph[];size:number;color:Color;bold?:boolean;align?:"left"|"center"|"right";anchor?:"top"|"middle"|"bottom";title?:boolean}
  |Box&{kind:"table";widths:number[];heights:number[];rows:string[][];size:number};
export interface Page {source:number;name:string;background:Color;elements:Element[]}

const LINE=1.2;
function charWidth(c:string){
  if(/[\u1100-\u11ff\u2e80-\ud7ff\uf900-\ufaff\uff00-\uff60]/.test(c)||c>"\uffff")return 1.05;
  if(/[ijl.,:;'|!()[\]ft r-]/.test(c))return .36;
  if(/[mwMW@%]/.test(c))return .95;
  return /[A-Z0-9&€$£+=#]/.test(c)?.7:.57;
}
/** Conservative Arial widths. Bold is wider. Lines keep their spaces, so joining them gives back the exact text.
 * Renderers also break after / and -, which matters for addresses. */
function wrap(text:string,width:number,size:number,bold=false):string[]{
  const max=width*72/size/(bold?1.07:1);
  const lines:string[]=[];
  let line="",used=0;
  for(const word of text.split(/(?<=[\s/-])/)){
    let w=0;
    for(const c of word)w+=charWidth(c);
    if(line&&used+w>max){lines.push(line);line="";used=0;}
    if(w<=max){line+=word;used+=w;continue;}
    for(const c of word){
      if(line&&used+charWidth(c)>max){lines.push(line);line="";used=0;}
      line+=c;used+=charWidth(c);
    }
  }
  lines.push(line);
  return lines;
}
/** Largest size that fits. At the smallest size the rest is cut with an ellipsis and reported. */
function fit(text:string,box:{w:number;h:number},sizes:number[],bold:boolean,cut:()=>void){
  const clean=text.replace(/\s+/g," ").trim();
  let lines:string[]=[],size=sizes[0]!,room=1;
  for(size of sizes){
    lines=wrap(clean,box.w,size,bold);
    room=Math.max(1,Math.floor(box.h*72/(size*LINE)));
    if(lines.length<=room)return {text:clean,size};
  }
  cut();
  return {text:lines.slice(0,room).join("").trimEnd().slice(0,-1).trimEnd()+"…",size};
}

const LEFT=.7,INNER=WIDTH-2*LEFT,TOP=1.85,BOTTOM=6.65;
export function layoutDeck(deck:Deck,data:Context){
  const pages:Page[]=[];
  const missing=new Set<string>(),shortened=new Set<number>();
  const fill=(s:string)=>merge(s,data,missing);

  function content(source:number,title:string,elements:Element[]){
    const cut=()=>shortened.add(source);
    const t=fit(title||"Untitled slide",{w:INNER,h:.95},[32,28,24,20],true,cut);
    pages.push({source,name:t.text,background:"white",elements:[
      {kind:"text",title:true,x:LEFT,y:.6,w:INNER,h:.95,paragraphs:[{text:t.text}],size:t.size,color:"dark",bold:true,anchor:"middle"},...elements]});
  }
  const note=(text:string):Element=>({kind:"text",x:LEFT,y:TOP,w:INNER,h:.6,paragraphs:[{text}],size:18,color:"muted"});

  function draw(slide:Slide,source:number){
    const cut=()=>shortened.add(source);
    const title=fill(slide.title);
    if(slide.kind==="cover"){
      const t=fit(title||"Untitled presentation",{w:8,h:2.2},[48,40,34,28],true,cut);
      const s=fit(fill(slide.subtitle),{w:8,h:1.1},[22,18,16],false,cut);
      pages.push({source,name:t.text,background:"dark",elements:[
        {kind:"shape",shape:"ellipse",x:9.5,y:2.6,w:3.1,h:3.1,fill:"accent"},
        {kind:"shape",shape:"ellipse",x:11.1,y:1.5,w:1.5,h:1.5,fill:"light"},
        {kind:"text",title:true,x:LEFT,y:1.9,w:8,h:2.2,paragraphs:[{text:t.text}],size:t.size,color:"white",bold:true,anchor:"bottom"},
        ...(s.text?[{kind:"text",x:LEFT,y:4.35,w:8,h:1.1,paragraphs:[{text:s.text}],size:s.size,color:"light"} as Element]:[]),
      ]});
    }else if(slide.kind==="text"){
      const paragraphs=fill(slide.body).trim().split(/\r?\n/).map(line=>{
        const bullet=/^\s*[-*•]\s+/.test(line);
        return {text:bullet?line.replace(/^\s*[-*•]\s+/,""):line.trim(),bullet};
      });
      const box=(items:Paragraph[],size:number):Element=>({kind:"text",x:LEFT,y:TOP,w:INNER,h:BOTTOM-TOP,paragraphs:items,size,color:"ink"});
      const width=(p:Paragraph)=>INNER-(p.bullet?.4:0);
      let size=16;
      for(const s of [24,20,18,16]){
        size=s;
        if(paragraphs.reduce((n,p)=>n+wrap(p.text,width(p),s).length+.5,0)*s*LINE/72<=BOTTOM-TOP)break;
      }
      const room=Math.floor((BOTTOM-TOP)*72/(size*LINE));
      let current:Paragraph[]=[],used=0,part=0;
      const flush=()=>{content(source,title+(part++?" (continued)":""),[box(current,size)]);current=[];used=0;};
      for(const p of paragraphs){
        const lines=wrap(p.text,width(p),size);
        let first=true;
        while(lines.length){
          if(used+1>room)flush();
          const take=lines.splice(0,Math.max(1,Math.floor(room-used)));
          current.push({text:take.join("").trimEnd(),bullet:!!p.bullet&&first});
          used+=take.length+.5;first=false;
          if(lines.length)flush();
        }
      }
      flush();
    }else if(slide.kind==="facts"){
      const facts=slide.fields.map(key=>data.fields.find(f=>f.key===key)??null).filter(f=>f!==null);
      for(const f of facts)if(!fieldText(f))missing.add(f.key);
      const n=facts.length,columns=n<4?Math.max(1,n):n===4?2:n<=6?3:4;
      const gap=.3,w=(INNER-gap*(columns-1))/columns,rows=Math.ceil(n/columns),h=Math.min(2.2,(BOTTOM-TOP-gap*(rows-1))/Math.max(1,rows));
      const elements=facts.flatMap((f,i):Element[]=>{
        const x=LEFT+(i%columns)*(w+gap),y=TOP+Math.floor(i/columns)*(h+gap);
        const label=fit(fieldLabel(f),{w:w-.5,h:.35},[14,12],false,cut);
        const value=fit(fieldText(f)||"—",{w:w-.5,h:h-1},[28,24,20,16,14],true,cut);
        return [{kind:"shape",shape:"roundRect",x,y,w,h,fill:"soft"},
          {kind:"text",x:x+.25,y:y+.25,w:w-.5,h:.35,paragraphs:[{text:label.text}],size:label.size,color:"muted"},
          {kind:"text",x:x+.25,y:y+.7,w:w-.5,h:h-.95,paragraphs:[{text:value.text}],size:value.size,color:"dark",bold:true}];
      });
      content(source,title,n?elements:[note("No facts selected or available.")]);
    }else if(slide.kind==="timeline"){
      const steps=slide.steps.filter(s=>s.label||s.date);
      if(!steps.length)return content(source,title,[note("No steps yet.")]);
      const w=INNER/steps.length;
      const elements:Element[]=steps.length>1?[{kind:"shape",shape:"rect",x:LEFT+w/2,y:3.17,w:w*(steps.length-1),h:.06,fill:"light"}]:[];
      steps.forEach((s,i)=>{
        const x=LEFT+i*w;
        const label=fit(fill(s.label),{w:w-.3,h:1},[20,18,16,14],true,cut),date=fit(fill(s.date),{w:w-.3,h:.7},[16,14],false,cut);
        elements.push({kind:"shape",shape:"ellipse",x:x+w/2-.35,y:2.85,w:.7,h:.7,fill:"accent"},
          {kind:"text",x:x+w/2-.35,y:2.85,w:.7,h:.7,paragraphs:[{text:String(i+1)}],size:18,color:"white",bold:true,align:"center",anchor:"middle"},
          {kind:"text",x:x+.15,y:3.8,w:w-.3,h:1,paragraphs:[{text:label.text}],size:label.size,color:"dark",bold:true,align:"center"},
          {kind:"text",x:x+.15,y:4.85,w:w-.3,h:.7,paragraphs:[{text:date.text}],size:date.size,color:"muted",align:"center"});
      });
      content(source,title,elements);
    }else table(slide,source,title,cut);
  }

  function table(slide:Extract<Slide,{kind:"table"}>,source:number,title:string,cut:()=>void){
    const related=data.related[slide.source];
    if(!related)return content(source,title,[note("You can’t export "+slide.source+" for this record.")]);
    if(!related.rows.length)return content(source,title,[note("No "+slide.source+" to show.")]);
    const keys=slide.columns.filter(k=>related.rows[0]!.some(f=>f.key===k));
    if(!keys.length)return content(source,title,[note("No columns available.")]);
    const cell=(row:Field[],k:string)=>fieldText(row.find(f=>f.key===k))||"—";
    const size=14,w=INNER/keys.length;
    const clip=(s:string)=>fit(s,{w:w-.25,h:.75},[size],false,cut).text;
    const height=(row:string[],bold=false)=>Math.max(...row.map(c=>wrap(c,w-.25,size,bold).length))*size*LINE/72+.2;
    const head=keys.map(k=>clip(fieldLabel(related.rows[0]!.find(f=>f.key===k)!)));
    const headHeight=height(head,true);
    let rows:string[][]=[],heights:number[]=[],part=0;
    const flush=()=>{
      content(source,title+(part++?" (continued)":""),[{kind:"table",x:LEFT,y:TOP,w:INNER,h:headHeight+heights.reduce((a,b)=>a+b,0),
        widths:keys.map(()=>w),heights:[headHeight,...heights],rows:[head,...rows],size}]);
      rows=[];heights=[];
    };
    for(const record of related.rows){
      const values=keys.map(k=>clip(cell(record,k))),h=height(values);
      if(rows.length&&headHeight+h+heights.reduce((a,b)=>a+b,0)>BOTTOM-TOP)flush();
      rows.push(values);heights.push(h);
    }
    flush();
    if(related.more)content(source,title+" (continued)",[note("Only the first 100 "+slide.source+" are included.")]);
  }

  deck.slides.forEach(draw);
  const footer=fit(fill(deck.footer),{w:9,h:.3},[11],false,()=>{}).text;
  pages.forEach((page,i)=>{
    if(page.background==="dark")return;
    if(footer)page.elements.push({kind:"text",x:LEFT,y:6.9,w:9,h:.3,paragraphs:[{text:footer}],size:11,color:"muted"});
    page.elements.push({kind:"text",x:WIDTH-LEFT-1,y:6.9,w:1,h:.3,paragraphs:[{text:String(i+1)}],size:11,color:"muted",align:"right"});
  });
  return {pages,missing:[...missing],shortened:[...shortened]};
}
