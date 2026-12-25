/** A small PowerPoint (OOXML) writer without dependencies. Text, shapes and tables stay editable. Colours and fonts use
 * the file's theme. No macros, links, external content or speaker notes. */
import { HEIGHT,WIDTH,themes,type Color,type Element,type Page } from "./layout.js";
import type { ThemeName } from "./model.js";

const ns='xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"';
const header='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const office="http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
const emu=(inches:number)=>Math.round(inches*914400);
const scheme:Record<Color,string>={ink:"tx1",white:"bg1",dark:"tx2",soft:"bg2",accent:"accent1",light:"accent2",muted:"accent3"};
const paint=(c:Color)=>`<a:solidFill><a:schemeClr val="${scheme[c]}"/></a:solidFill>`;
export function xml(text:string){
  // Drop lone surrogates and characters XML 1.0 forbids. Pasted CRM text can contain them.
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g,"")
    .replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
}
const xfrm=(e:{x:number;y:number;w:number;h:number},tag="a")=>
  `<${tag}:xfrm><a:off x="${emu(e.x)}" y="${emu(e.y)}"/><a:ext cx="${emu(e.w)}" cy="${emu(e.h)}"/></${tag}:xfrm>`;
const run=(text:string,size:number,color:Color,bold=false)=>
  text?`<a:r><a:rPr lang="en-US" sz="${size*100}" b="${bold?1:0}" dirty="0">${paint(color)}</a:rPr><a:t>${xml(text)}</a:t></a:r>`:
    `<a:endParaRPr lang="en-US" sz="${size*100}"/>`;

function element(e:Element,id:number){
  if(e.kind==="shape")return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="Shape ${id}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr>
<p:spPr>${xfrm(e)}<a:prstGeom prst="${e.shape}"><a:avLst>${e.shape==="roundRect"?'<a:gd name="adj" fmla="val 6000"/>':""}</a:avLst></a:prstGeom>${paint(e.fill)}<a:ln><a:noFill/></a:ln></p:spPr></p:sp>`;
  if(e.kind==="table"){
    const rows=e.rows.map((row,i)=>`<a:tr h="${emu(e.heights[i]!)}">${row.map(cell=>
      `<a:tc><a:txBody><a:bodyPr/><a:lstStyle/><a:p>${run(cell,e.size,i?"ink":"white",!i)}</a:p></a:txBody><a:tcPr marL="${emu(.1)}" marR="${emu(.1)}" marT="${emu(.08)}" marB="${emu(.08)}" anchor="ctr">${
        ["L","R","T"].map(side=>`<a:ln${side} w="0"><a:noFill/></a:ln${side}>`).join("")}<a:lnB w="6350">${paint("soft")}</a:lnB>${paint(!i?"accent":"white")}</a:tcPr></a:tc>`).join("")}</a:tr>`).join("");
    return `<p:graphicFrame><p:nvGraphicFramePr><p:cNvPr id="${id}" name="Table ${id}"/><p:cNvGraphicFramePr><a:graphicFrameLocks noGrp="1"/></p:cNvGraphicFramePr><p:nvPr/></p:nvGraphicFramePr>
${xfrm(e,"p")}<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/table"><a:tbl><a:tblPr firstRow="1"/><a:tblGrid>${
  e.widths.map(w=>`<a:gridCol w="${emu(w)}"/>`).join("")}</a:tblGrid>${rows}</a:tbl></a:graphicData></a:graphic></p:graphicFrame>`;
  }
  const align=e.align==="center"?"ctr":e.align==="right"?"r":"l";
  const spacing=e.paragraphs.length>1?`<a:spcAft><a:spcPts val="${e.size*50}"/></a:spcAft>`:"";
  const paragraphs=e.paragraphs.map(p=>`<a:p><a:pPr ${p.bullet?`marL="${emu(.35)}" indent="${-emu(.35)}"`:'marL="0" indent="0"'} algn="${align}">${spacing}${
    p.bullet?`<a:buClr><a:schemeClr val="accent1"/></a:buClr><a:buFont typeface="Arial"/><a:buChar char="&#8226;"/>`:"<a:buNone/>"}</a:pPr>${run(p.text,e.size,e.color,e.bold)}</a:p>`).join("");
  return `<p:sp><p:nvSpPr><p:cNvPr id="${id}" name="${e.title?"Title":"Text"} ${id}"/><p:cNvSpPr${e.title?"":' txBox="1"'}/><p:nvPr>${e.title?'<p:ph type="title"/>':""}</p:nvPr></p:nvSpPr>
<p:spPr>${xfrm(e)}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr>
<p:txBody><a:bodyPr wrap="square" lIns="0" tIns="0" rIns="0" bIns="0" anchor="${e.anchor==="middle"?"ctr":e.anchor==="bottom"?"b":"t"}"><a:noAutofit/></a:bodyPr><a:lstStyle/>${paragraphs}</p:txBody></p:sp>`;
}
const tree=(content:string)=>`<p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>${content}</p:spTree>`;
const rels=(items:[string,string][])=>header+`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${
  items.map(([type,target],i)=>`<Relationship Id="rId${i+1}" Type="${type.startsWith("http")?type:office+type}" Target="${target}"/>`).join("")}</Relationships>`;

function theme(name:ThemeName){
  const c=themes[name].colors;
  const slots:[string,Color][]=[["dk1","ink"],["lt1","white"],["dk2","dark"],["lt2","soft"],["accent1","accent"],["accent2","light"],["accent3","muted"],["accent4","dark"],["accent5","accent"],["accent6","light"],["hlink","accent"],["folHlink","muted"]];
  const font='<a:latin typeface="Arial"/><a:ea typeface=""/><a:cs typeface=""/>';
  const solid='<a:solidFill><a:schemeClr val="phClr"/></a:solidFill>';
  const effect='<a:effectStyle><a:effectLst/></a:effectStyle>';
  return header+`<a:theme xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" name="Terr ${themes[name].label}"><a:themeElements><a:clrScheme name="Terr ${themes[name].label}">${
    slots.map(([slot,color])=>`<a:${slot}><a:srgbClr val="${c[color]}"/></a:${slot}>`).join("")}</a:clrScheme><a:fontScheme name="Terr"><a:majorFont>${font}</a:majorFont><a:minorFont>${font}</a:minorFont></a:fontScheme><a:fmtScheme name="Terr"><a:fillStyleLst>${solid.repeat(3)}</a:fillStyleLst><a:lnStyleLst>${
    [6350,12700,19050].map(w=>`<a:ln w="${w}">${solid}</a:ln>`).join("")}</a:lnStyleLst><a:effectStyleLst>${effect.repeat(3)}</a:effectStyleLst><a:bgFillStyleLst>${solid.repeat(3)}</a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>`;
}
const titleHolder=`<p:sp><p:nvSpPr><p:cNvPr id="2" name="Title"/><p:cNvSpPr><a:spLocks noGrp="1"/></p:cNvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:spPr>${xfrm({x:.7,y:.6,w:WIDTH-1.4,h:.95})}<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></p:spPr><p:txBody><a:bodyPr lIns="0" tIns="0" rIns="0" bIns="0" anchor="ctr"/><a:lstStyle/><a:p><a:r><a:rPr lang="en-US"/><a:t>Title</a:t></a:r></a:p></p:txBody></p:sp>`;

export function presentationParts(pages:Page[],themeName:ThemeName,title:string,now:Date):Map<string,string>{
  const types="application/vnd.openxmlformats-officedocument.";
  const parts=new Map<string,string>();
  const overrides:[string,string][]=[["ppt/presentation.xml","presentationml.presentation.main"],["ppt/slideMasters/slideMaster1.xml","presentationml.slideMaster"],
    ["ppt/slideLayouts/slideLayout1.xml","presentationml.slideLayout"],["ppt/theme/theme1.xml","theme"],["docProps/app.xml","extended-properties"],
    ...pages.map((_,i):[string,string]=>[`ppt/slides/slide${i+1}.xml`,"presentationml.slide"])];
  parts.set("[Content_Types].xml",header+`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>${
    overrides.map(([path,type])=>`<Override PartName="/${path}" ContentType="${types}${type}+xml"/>`).join("")}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/></Types>`);
  parts.set("_rels/.rels",rels([["officeDocument","ppt/presentation.xml"],["http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties","docProps/core.xml"],["extended-properties","docProps/app.xml"]]));
  const stamp=now.toISOString().slice(0,19)+"Z";
  parts.set("docProps/core.xml",header+`<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xml(title)}</dc:title><dc:creator>Terr</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${stamp}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${stamp}</dcterms:modified></cp:coreProperties>`);
  parts.set("docProps/app.xml",header+`<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Terr</Application><Slides>${pages.length}</Slides></Properties>`);
  parts.set("ppt/presentation.xml",header+`<p:presentation ${ns}><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId1"/></p:sldMasterIdLst><p:sldIdLst>${
    pages.map((_,i)=>`<p:sldId id="${256+i}" r:id="rId${i+3}"/>`).join("")}</p:sldIdLst><p:sldSz cx="${emu(WIDTH)}" cy="${emu(HEIGHT)}"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>`);
  parts.set("ppt/_rels/presentation.xml.rels",rels([["slideMaster","slideMasters/slideMaster1.xml"],["theme","theme/theme1.xml"],
    ...pages.map((_,i):[string,string]=>["slide",`slides/slide${i+1}.xml`])]));
  parts.set("ppt/theme/theme1.xml",theme(themeName));
  const background=(c:Color)=>`<p:bg><p:bgPr>${paint(c)}<a:effectLst/></p:bgPr></p:bg>`;
  parts.set("ppt/slideMasters/slideMaster1.xml",header+`<p:sldMaster ${ns}><p:cSld>${background("white")}${tree(titleHolder)}</p:cSld><p:clrMap bg1="lt1" tx1="dk1" bg2="lt2" tx2="dk2" accent1="accent1" accent2="accent2" accent3="accent3" accent4="accent4" accent5="accent5" accent6="accent6" hlink="hlink" folHlink="folHlink"/><p:sldLayoutIdLst><p:sldLayoutId id="2147483649" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles><p:titleStyle><a:lvl1pPr algn="l"><a:buNone/><a:defRPr sz="3200" b="1">${paint("dark")}<a:latin typeface="+mj-lt"/></a:defRPr></a:lvl1pPr></p:titleStyle><p:bodyStyle><a:lvl1pPr algn="l"><a:defRPr sz="1800">${paint("ink")}<a:latin typeface="+mn-lt"/></a:defRPr></a:lvl1pPr></p:bodyStyle><p:otherStyle><a:lvl1pPr algn="l"><a:defRPr sz="1800">${paint("ink")}<a:latin typeface="+mn-lt"/></a:defRPr></a:lvl1pPr></p:otherStyle></p:txStyles></p:sldMaster>`);
  parts.set("ppt/slideMasters/_rels/slideMaster1.xml.rels",rels([["slideLayout","../slideLayouts/slideLayout1.xml"],["theme","../theme/theme1.xml"]]));
  parts.set("ppt/slideLayouts/slideLayout1.xml",header+`<p:sldLayout ${ns} type="titleOnly" preserve="1"><p:cSld name="Title only">${tree(titleHolder)}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>`);
  parts.set("ppt/slideLayouts/_rels/slideLayout1.xml.rels",rels([["slideMaster","../slideMasters/slideMaster1.xml"]]));
  pages.forEach((page,i)=>{
    parts.set(`ppt/slides/slide${i+1}.xml`,header+`<p:sld ${ns}><p:cSld>${background(page.background)}${tree(page.elements.map((e,n)=>element(e,n+2)).join("\n"))}</p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>`);
    parts.set(`ppt/slides/_rels/slide${i+1}.xml.rels`,rels([["slideLayout","../slideLayouts/slideLayout1.xml"]]));
  });
  return parts;
}

const crcTable=Uint32Array.from({length:256},(_,n)=>{for(let k=0;k<8;k++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
function crc32(data:Uint8Array){
  let c=0xffffffff;
  for(const byte of data)c=crcTable[(c^byte)&255]!^(c>>>8);
  return (c^0xffffffff)>>>0;
}
/** Stored (uncompressed) ZIP. The parts are small text and names are ASCII. */
export function zip(parts:Map<string,string>):Uint8Array<ArrayBuffer>{
  const encoder=new TextEncoder();
  const chunks:Uint8Array[]=[],directory:Uint8Array[]=[];
  let offset=0;
  for(const [path,content] of parts){
    const name=encoder.encode(path),data=encoder.encode(content),crc=crc32(data);
    const record=(central:boolean)=>{
      const head=new Uint8Array((central?46:30)+name.length),v=new DataView(head.buffer);
      let at=0;
      const u16=(n:number)=>{v.setUint16(at,n,true);at+=2;},u32=(n:number)=>{v.setUint32(at,n,true);at+=4;};
      u32(central?0x02014b50:0x04034b50);if(central)u16(20);
      u16(20);u16(0);u16(0);u16(0);u16(0x21);u32(crc);u32(data.length);u32(data.length);u16(name.length);u16(0);
      if(central){u16(0);u16(0);u16(0);u32(0);u32(offset);}
      head.set(name,at);
      return head;
    };
    directory.push(record(true));
    const local=record(false);
    chunks.push(local,data);offset+=local.length+data.length;
  }
  const size=directory.reduce((n,d)=>n+d.length,0),end=new Uint8Array(22),v=new DataView(end.buffer);
  v.setUint32(0,0x06054b50,true);v.setUint16(8,parts.size,true);v.setUint16(10,parts.size,true);v.setUint32(12,size,true);v.setUint32(16,offset,true);
  const out=new Uint8Array(offset+size+22);
  let at=0;
  for(const chunk of [...chunks,...directory,end]){out.set(chunk,at);at+=chunk.length;}
  return out;
}
export const pptxFile=(pages:Page[],themeName:ThemeName,title:string,now:Date)=>zip(presentationParts(pages,themeName,title,now));
export const PPTX_TYPE="application/vnd.openxmlformats-officedocument.presentationml.presentation";
