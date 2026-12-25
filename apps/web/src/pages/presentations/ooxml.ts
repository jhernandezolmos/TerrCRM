/** Office Open XML packaging shared by the PowerPoint and Word writers. */
import type { Picture } from "./model.js";

export type Parts=Map<string,string|Uint8Array>;
export const header='<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
export const office="http://schemas.openxmlformats.org/officeDocument/2006/relationships/";
export function xml(text:string){
  // Drop lone surrogates and characters XML 1.0 forbids. Pasted CRM text can contain them.
  // eslint-disable-next-line no-control-regex
  return text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]|[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g,"")
    .replaceAll("&","&amp;").replaceAll("<","&lt;").replaceAll(">","&gt;").replaceAll('"',"&quot;");
}
export const rels=(items:[string,string][])=>header+`<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${
  items.map(([type,target],i)=>`<Relationship Id="rId${i+1}" Type="${type.startsWith("http")?type:office+type}" Target="${target}"/>`).join("")}</Relationships>`;

export function properties(parts:Parts,title:string,now:Date){
  const stamp=now.toISOString().slice(0,19)+"Z";
  parts.set("docProps/core.xml",header+`<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"><dc:title>${xml(title)}</dc:title><dc:creator>Terr</dc:creator><dcterms:created xsi:type="dcterms:W3CDTF">${stamp}</dcterms:created><dcterms:modified xsi:type="dcterms:W3CDTF">${stamp}</dcterms:modified></cp:coreProperties>`);
  parts.set("docProps/app.xml",header+`<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties"><Application>Terr</Application></Properties>`);
}
/** Embedded picture files, named by position so nothing from a file name or id reaches the package. */
export function pictureParts(images:Record<string,Picture>,folder:string){
  const names:Record<string,string>={},parts:Parts=new Map();
  Object.entries(images).forEach(([id,picture],i)=>{
    const [head,body]=picture.data.split(",");
    names[id]=`image${i+1}.${head!.includes("png")?"png":"jpeg"}`;
    parts.set(folder+names[id],Uint8Array.from(atob(body!),c=>c.charCodeAt(0)));
  });
  return {names,parts};
}

const crcTable=Uint32Array.from({length:256},(_,n)=>{for(let k=0;k<8;k++)n=n&1?0xedb88320^(n>>>1):n>>>1;return n>>>0;});
function crc32(data:Uint8Array){
  let c=0xffffffff;
  for(const byte of data)c=crcTable[(c^byte)&255]!^(c>>>8);
  return (c^0xffffffff)>>>0;
}
/** Stored (uncompressed) ZIP. The parts are small text and names are ASCII. */
export function zip(parts:Parts):Uint8Array<ArrayBuffer>{
  const encoder=new TextEncoder();
  const chunks:Uint8Array[]=[],directory:Uint8Array[]=[];
  let offset=0;
  for(const [path,content] of parts){
    const name=encoder.encode(path),data=typeof content==="string"?encoder.encode(content):content,crc=crc32(data);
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
