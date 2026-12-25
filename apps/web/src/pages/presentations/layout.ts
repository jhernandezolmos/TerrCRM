/** Turns slides into positioned elements, in inches on a 13.333 x 7.5 slide. The preview and the .pptx file both draw
 * this one result. Long text gets smaller, then continues on another slide. */
import { fieldLabel,fieldText,merge,tableContent,visible,type Box,type Color,type Context,type Deck,type Field,type FreeElement,type Slide,type ThemeName } from "./model.js";

export const WIDTH=13.333,HEIGHT=7.5;
export const themes:Record<ThemeName,{label:string;colors:Record<Color,string>}>={
  violet:{label:"Violet",colors:{ink:"28334A",white:"FFFFFF",dark:"171F36",soft:"EEEBFB",accent:"6954C7",muted:"5C667C",light:"AC9AF0"}},
  forest:{label:"Forest",colors:{ink:"263A32",white:"FFFFFF",dark:"173328",soft:"E8F3ED",accent:"2F7157",muted:"566A60",light:"8CC5AB"}},
  berry:{label:"Berry",colors:{ink:"3B2A33",white:"FFFFFF",dark:"3A1626",soft:"FCEBF0",accent:"B03049",muted:"705863",light:"E79BAC"}},
};
export interface Paragraph {text:string;bullet?:boolean}
export type Element=
  |Box&{kind:"shape";shape:"rect"|"ellipse"|"roundRect";fill:Color;outline?:boolean}
  |Box&{kind:"image";image:string}
  |Box&{kind:"text";paragraphs:Paragraph[];size:number;color:Color;bold?:boolean;align?:"left"|"center"|"right";anchor?:"top"|"middle"|"bottom";title?:boolean}
  |Box&{kind:"table";widths:number[];heights:number[];rows:string[][];size:number;total?:boolean};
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
/** Lines that start with "- " become bullets. */
export function paragraphsOf(text:string):Paragraph[]{
  return text.trim().split(/\r?\n/).map(line=>{
    const bullet=/^\s*[-*•]\s+/.test(line);
    return {text:bullet?line.replace(/^\s*[-*•]\s+/,""):line.trim(),bullet};
  });
}
/** `raw` keeps placeholders instead of values, to turn a slide into editable free elements. */
export function layoutDeck(deck:Deck,data:Context,raw=false){
  const pages:Page[]=[];
  const missing=new Set<string>(),shortened=new Set<number>();
  const fill=(s:string)=>raw?s:merge(s,data,missing);
  const contain=(id:string|null|undefined,b:Box,align:"left"|"center"|"right"="center"):Element[]=>{
    const picture=id?deck.images?.[id]:undefined;
    if(!picture)return [];
    const scale=Math.min(b.w/picture.w,b.h/picture.h),w=picture.w*scale,h=picture.h*scale;
    return [{kind:"image",image:id!,x:b.x+(align==="left"?0:align==="right"?b.w-w:(b.w-w)/2),y:b.y+(b.h-h)/2,w,h}];
  };
  /** One box of text. Shrinks to the smallest size, then reports that it does not fit. */
  function block(text:string,b:Box,sizes:number[],style:{color:Color;bold?:boolean;align?:"left"|"center"|"right";anchor?:"top"|"middle"|"bottom";title?:boolean},cut:()=>void):Element{
    const paragraphs=paragraphsOf(text);
    let size=sizes[0]!,fits=false;
    for(size of sizes){
      const lines=paragraphs.reduce((n,p)=>n+wrap(p.text,b.w-(p.bullet?.4:0),size,style.bold).length,0)+(paragraphs.length-1)*.5;
      if((fits=lines*size*LINE/72<=b.h+.02))break;
    }
    if(!fits)cut();
    return {kind:"text",...b,paragraphs,size,...style};
  }

  function content(source:number,title:string,elements:Element[]){
    const cut=()=>shortened.add(source);
    const logo=contain(deck.logo,{x:WIDTH-LEFT-1.8,y:.7,w:1.8,h:.7},"right");
    const w=INNER-(logo.length?2.1:0);
    const t=fit(title||"Untitled slide",{w,h:.95},[32,28,24,20],true,cut);
    pages.push({source,name:t.text,background:"white",elements:[
      {kind:"text",title:true,x:LEFT,y:.6,w,h:.95,paragraphs:[{text:t.text}],size:t.size,color:"dark",bold:true,anchor:"middle"},...logo,...elements]});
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
        ...contain(deck.logo,{x:LEFT,y:.7,w:3,h:.9},"left"),
        ...(s.text?[{kind:"text",x:LEFT,y:4.35,w:8,h:1.1,paragraphs:[{text:s.text}],size:s.size,color:"light"} as Element]:[]),
      ]});
    }else if(slide.kind==="text"){
      const paragraphs=paragraphsOf(fill(slide.body));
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
      const shown=(f:Field)=>raw?"{{"+f.key+"}}":fieldText(f);
      for(const f of facts)if(!raw&&!fieldText(f))missing.add(f.key);
      const n=facts.length,columns=n<4?Math.max(1,n):n===4?2:n<=6?3:4;
      const gap=.3,w=(INNER-gap*(columns-1))/columns,rows=Math.ceil(n/columns),h=Math.min(2.2,(BOTTOM-TOP-gap*(rows-1))/Math.max(1,rows));
      const elements=facts.flatMap((f,i):Element[]=>{
        const x=LEFT+(i%columns)*(w+gap),y=TOP+Math.floor(i/columns)*(h+gap);
        const label=fit(fieldLabel(f),{w:w-.5,h:.35},[14,12],false,cut);
        const value=fit(shown(f)||"—",{w:w-.5,h:h-1},[28,24,20,16,14],true,cut);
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
    }else if(slide.kind==="cards")cards(slide,source,title,cut);
    else if(slide.kind==="image"){
      const w=(INNER-.6)/2,left={x:LEFT,y:TOP,w,h:BOTTOM-TOP},right={...left,x:LEFT+w+.6};
      const [picture,words]=slide.side==="left"?[left,right]:[right,left];
      const found=contain(slide.image,picture);
      content(source,title,[...(found.length?found:[{kind:"shape",shape:"roundRect",...picture,fill:"soft"},
        {kind:"text",...picture,paragraphs:[{text:"Choose an image"}],size:16,color:"muted",align:"center",anchor:"middle"}] as Element[]),
        ...(slide.body.trim()?[block(fill(slide.body),words,[22,20,18,16,14,12],{color:"ink"},cut)]:[])]);
    }else if(slide.kind==="free")free(slide,source,cut);
    else table(slide,source,title,cut);
  }

  function cards(slide:Extract<Slide,{kind:"cards"}>,source:number,title:string,cut:()=>void){
    const n=slide.items.length,row=slide.style==="columns"||slide.style==="steps",gap=.3;
    const columns=row?n:n<4?n:n===4?2:3,rows=Math.ceil(n/columns);
    const top=slide.style==="steps"?TOP+.95:TOP,w=(INNER-gap*(columns-1))/columns,h=(BOTTOM-top-gap*(rows-1))/rows;
    const elements=slide.items.flatMap((item,i):Element[]=>{
      const x=LEFT+(i%columns)*(w+gap),y=top+Math.floor(i/columns)*(h+gap);
      const heading=fill(item.title),body=fill(item.body);
      if(slide.style==="stats")return [{kind:"shape",shape:"roundRect",x,y,w,h,fill:"soft"},
        block(heading,{x:x+.25,y:y+.25,w:w-.5,h:h*.5-.25},[60,54,48,40,32,24,18,14],{color:"accent",bold:true,align:"center",anchor:"bottom"},cut),
        block(body,{x:x+.25,y:y+h*.5+.15,w:w-.5,h:h*.5-.35},[18,16,14,12],{color:"ink",align:"center"},cut)];
      const boxed=slide.style!=="columns",solid=slide.style==="solid",pad=boxed?.25:0;
      const shapes:Element[]=boxed?[{kind:"shape",shape:"roundRect",x,y,w,h,fill:solid?"dark":slide.style==="steps"?"soft":"light",...(slide.style==="outline"?{outline:true}:{})}]:[];
      if(slide.style==="steps")shapes.push({kind:"shape",shape:"ellipse",x,y:TOP,w:.7,h:.7,fill:"accent"},
        {kind:"text",x,y:TOP,w:.7,h:.7,paragraphs:[{text:String(i+1)}],size:18,color:"white",bold:true,align:"center",anchor:"middle"});
      return [...shapes,block(heading,{x:x+pad,y:y+pad,w:w-2*pad,h:.6},[20,18,16,14,12],{color:solid?"white":"dark",bold:true},cut),
        block(body,{x:x+pad,y:y+pad+.7,w:w-2*pad,h:h-2*pad-.7},[18,16,14,12],{color:solid?"soft":"ink"},cut)];
    });
    content(source,title,elements);
  }
  function free(slide:Extract<Slide,{kind:"free"}>,source:number,cut:()=>void){
    let titled=false;
    const elements=slide.elements.flatMap((e):Element[]=>{
      const b={x:e.x,y:e.y,w:e.w,h:e.h};
      if(e.type==="shape")return [{kind:"shape",...b,shape:e.shape,fill:e.fill,...(e.outline?{outline:true}:{})}];
      if(e.type==="image")return contain(e.image,b);
      const title=e.heading&&!titled;
      if(title)titled=true;
      const text=block(fill(e.text),b,[1,.9,.8,.7,.6].map(f=>Math.max(8,Math.round(e.size*f))),{color:e.color,bold:e.bold,align:e.align,anchor:e.anchor,title},cut);
      // A slide title is one paragraph in the outline.
      return [title&&text.kind==="text"?{...text,paragraphs:[{text:text.paragraphs.map(p=>p.text).join(" ")}]}:text];
    });
    const heading=slide.elements.find(e=>e.type==="text"&&e.heading);
    pages.push({source,name:heading?.type==="text"&&fill(heading.text)||fill(slide.title),background:slide.background,elements});
  }

  function table(slide:Extract<Slide,{kind:"table"}>,source:number,title:string,cut:()=>void){
    const table=tableContent(slide,data);
    if("note" in table)return content(source,title,[note(table.note)]);
    const size=14,w=INNER/table.head.length;
    const clip=(s:string)=>fit(s,{w:w-.25,h:.75},[size],false,cut).text;
    const height=(row:string[],bold=false)=>Math.max(...row.map(c=>wrap(c,w-.25,size,bold).length))*size*LINE/72+.2;
    const head=table.head.map(clip);
    const headHeight=height(head,true);
    let rows:string[][]=[],heights:number[]=[],part=0;
    let total=false;
    const flush=()=>{
      content(source,title+(part++?" (continued)":""),[{kind:"table",x:LEFT,y:TOP,w:INNER,h:headHeight+heights.reduce((a,b)=>a+b,0),
        widths:head.map(()=>w),heights:[headHeight,...heights],rows:[head,...rows],size,...(total?{total}:{})}]);
      rows=[];heights=[];
    };
    const add=(values:string[],bold=false)=>{
      const h=height(values,bold);
      if(rows.length&&headHeight+h+heights.reduce((a,b)=>a+b,0)>BOTTOM-TOP)flush();
      rows.push(values);heights.push(h);
    };
    table.rows.forEach((row,i)=>{
      const last=table.total&&i===table.rows.length-1;
      add(row.map(clip),last);
      total=last;
    });
    flush();
    if(table.more)content(source,title+" (continued)",[note(table.more)]);
  }

  deck.slides.forEach((s,i)=>{if(raw||visible(s,data))draw(s,i);});
  if(raw)return {pages,missing:[],shortened:[]};
  const footer=fit(fill(deck.footer),{w:9,h:.3},[11],false,()=>{}).text;
  pages.forEach((page,i)=>{
    if(page.background==="dark")return;
    if(footer)page.elements.push({kind:"text",x:LEFT,y:6.9,w:9,h:.3,paragraphs:[{text:footer}],size:11,color:"muted"});
    page.elements.push({kind:"text",x:WIDTH-LEFT-1,y:6.9,w:1,h:.3,paragraphs:[{text:String(i+1)}],size:11,color:"muted",align:"right"});
  });
  return {pages,missing:[...missing],shortened:[...shortened]};
}

const round=(n:number)=>Math.round(n*100)/100;
/** The same slide as movable elements with its placeholders kept. Tables and slides that need more than one page stay as they are. */
export function toFree(slide:Slide,deck:Deck,data:Context):Slide|null{
  if(slide.kind==="free"||slide.kind==="table")return null;
  const {pages}=layoutDeck({...deck,slides:[slide]},data,true);
  const page=pages[0];
  if(pages.length!==1||!page)return null;
  const elements=page.elements.flatMap((e):FreeElement[]=>{
    const box={x:round(e.x),y:round(e.y),w:round(e.w),h:round(e.h)};
    if(e.kind==="shape")return [{type:"shape",...box,shape:e.shape,fill:e.fill,outline:!!e.outline}];
    if(e.kind==="image")return [{type:"image",...box,image:e.image}];
    if(e.kind==="table")return [];
    return [{type:"text",...box,text:e.paragraphs.map(p=>(p.bullet?"- ":"")+p.text).join("\n"),size:e.size,color:e.color,bold:!!e.bold,align:e.align??"left",anchor:e.anchor??"top",heading:!!e.title}];
  });
  return {kind:"free",title:slide.title,background:page.background==="dark"?"dark":"white",elements,...(slide.when?{when:slide.when}:{})};
}
