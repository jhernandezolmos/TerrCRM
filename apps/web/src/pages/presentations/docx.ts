/** The same slides as a Word document (A4). Text flows, so nothing is shortened. Shapes and positions are left out. */
import { paragraphsOf,themes,type Paragraph } from "./layout.js";
import { fieldLabel,fieldText,merge,tableContent,visible,type Context,type Deck,type Slide } from "./model.js";
import { header,pictureParts,properties,rels,xml,zip,type Parts } from "./ooxml.js";

const WIDTH=9638; // text width in twentieths of a point
const ns='xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';
const run=(text:string,style="")=>`<w:r>${style?`<w:rPr>${style}</w:rPr>`:""}<w:t xml:space="preserve">${xml(text)}</w:t></w:r>`;
const paragraph=(text:string,style="",bullet=false)=>`<w:p><w:pPr>${style?`<w:pStyle w:val="${style}"/>`:""}${bullet?'<w:numPr><w:ilvl w:val="0"/><w:numId w:val="1"/></w:numPr>':""}</w:pPr>${text?run(text):""}</w:p>`;
const body=(items:Paragraph[])=>items.map(p=>paragraph(p.text,"",!!p.bullet)).join("");

export function documentParts(deck:Deck,data:Context,title:string,now:Date):Parts{
  const colors=themes[deck.theme].colors,parts:Parts=new Map();
  const pictures=pictureParts(deck.images??{},"word/media/"),ids=Object.keys(pictures.names);
  const fill=(s:string)=>merge(s,data,new Set());
  const line=(s:string)=>fill(s).replace(/\s+/g," ").trim();
  let drawings=0;
  const picture=(id:string|null|undefined,width:number,height:number)=>{
    const image=id?deck.images?.[id]:undefined;
    if(!image)return "";
    const scale=Math.min(width/image.w,height/image.h),size=`cx="${Math.round(image.w*scale*914400)}" cy="${Math.round(image.h*scale*914400)}"`,n=++drawings;
    return `<w:p><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent ${size}/><wp:docPr id="${n}" name="Image ${n}" descr="Image"/><a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${n}" name="Image ${n}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId${ids.indexOf(id!)+4}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext ${size}/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`;
  };
  const table=(rows:string[][],head:boolean,total=false)=>{
    const columns=rows[0]!.length,first=!head&&columns===2?3200:Math.floor(WIDTH/columns);
    const widths=Array.from({length:columns},(_,i)=>!head&&columns===2?(i?WIDTH-first:first):first);
    return `<w:tbl><w:tblPr><w:tblW w:w="${widths.reduce((a,b)=>a+b,0)}" w:type="dxa"/><w:tblBorders>${["top","left","bottom","right","insideH"].map(side=>
      `<w:${side} w:val="${side==="left"||side==="right"?"nil":"single"}" w:sz="4" w:space="0" w:color="${colors.light}"/>`).join("")}</w:tblBorders><w:tblLayout w:type="fixed"/><w:tblCellMar><w:top w:w="70" w:type="dxa"/><w:left w:w="100" w:type="dxa"/><w:bottom w:w="70" w:type="dxa"/><w:right w:w="100" w:type="dxa"/></w:tblCellMar></w:tblPr><w:tblGrid>${widths.map(w=>`<w:gridCol w:w="${w}"/>`).join("")}</w:tblGrid>${
      rows.map((row,r)=>`<w:tr><w:trPr><w:cantSplit/>${head&&!r?"<w:tblHeader/>":""}</w:trPr>${row.map((cell,c)=>{
        const top=head&&!r,bold=top||(total&&r===rows.length-1)||(!head&&!c);
        return `<w:tc><w:tcPr><w:tcW w:w="${widths[c]}" w:type="dxa"/>${top?`<w:shd w:val="clear" w:color="auto" w:fill="${colors.accent}"/>`:""}</w:tcPr><w:p><w:pPr><w:spacing w:after="0"/></w:pPr>${run(cell,(bold?"<w:b/>":"")+(top?`<w:color w:val="${colors.white}"/>`:""))}</w:p></w:tc>`;
      }).join("")}</w:tr>`).join("")}</w:tbl>${paragraph("")}`;
  };
  const section=(slide:Slide):string=>{
    if(slide.kind==="cover")return picture(deck.logo,2.5,.9)+paragraph(line(slide.title)||"Untitled presentation","Title")+paragraph(line(slide.subtitle),"Subtitle");
    if(slide.kind==="free"){
      const heading=slide.elements.find(e=>e.type==="text"&&e.heading);
      return slide.elements.toSorted((a,b)=>Number(b===heading)-Number(a===heading)).map(e=>e.type==="shape"||(e.type==="image"&&e.image===deck.logo)?"":e.type==="image"?picture(e.image,Math.min(e.w,6.6),e.h):
        e===heading?paragraph(line(e.text),"Heading1"):e.bold&&!/^\d+$/.test(e.text)?paragraph(line(e.text),"Heading2"):body(paragraphsOf(fill(e.text)))).join("");
    }
    const top=paragraph(line(slide.title)||"Untitled slide","Heading1");
    if(slide.kind==="text")return top+body(paragraphsOf(fill(slide.body)));
    if(slide.kind==="image")return top+picture(slide.image,6.6,4.5)+(slide.body.trim()?body(paragraphsOf(fill(slide.body))):"");
    if(slide.kind==="cards")return top+slide.items.map(i=>paragraph(line(i.title),"Heading2")+body(paragraphsOf(fill(i.body)))).join("");
    if(slide.kind==="timeline")return top+(slide.steps.length?table(slide.steps.map(s=>[line(s.label),line(s.date)]),false):"");
    if(slide.kind==="facts"){
      const facts=slide.fields.flatMap(k=>data.fields.filter(f=>f.key===k));
      return top+(facts.length?table(facts.map(f=>[fieldLabel(f),fieldText(f)||"—"]),false):"");
    }
    const content=tableContent(slide,data);
    return top+("note" in content?paragraph(content.note):table([content.head,...content.rows],true,content.total)+(content.more?paragraph(content.more):""));
  };
  const types="application/vnd.openxmlformats-officedocument.wordprocessingml.";
  parts.set("[Content_Types].xml",header+`<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/>${
    [["word/document","document.main"],["word/styles","styles"],["word/numbering","numbering"],["word/footer1","footer"]].map(([path,type])=>`<Override PartName="/${path}.xml" ContentType="${types}${type}+xml"/>`).join("")
  }<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/><Override PartName="/docProps/app.xml" ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/></Types>`);
  parts.set("_rels/.rels",rels([["officeDocument","word/document.xml"],["http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties","docProps/core.xml"],["extended-properties","docProps/app.xml"]]));
  properties(parts,title,now);
  parts.set("word/document.xml",header+`<w:document ${ns}><w:body>${deck.slides.filter(s=>visible(s,data)).map(section).join("")}<w:sectPr><w:footerReference w:type="default" r:id="rId3"/><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="567" w:footer="567" w:gutter="0"/></w:sectPr></w:body></w:document>`);
  parts.set("word/_rels/document.xml.rels",rels([["styles","styles.xml"],["numbering","numbering.xml"],["footer","footer1.xml"],...ids.map((id):[string,string]=>["image","media/"+pictures.names[id]])]));
  for(const [path,bytes] of pictures.parts)parts.set(path,bytes);
  const small=`<w:color w:val="${colors.muted}"/><w:sz w:val="16"/>`;
  parts.set("word/footer1.xml",header+`<w:ftr ${ns}><w:p><w:pPr><w:tabs><w:tab w:val="right" w:pos="${WIDTH}"/></w:tabs></w:pPr>${run(line(deck.footer),small)}<w:r><w:rPr>${small}</w:rPr><w:tab/></w:r><w:fldSimple w:instr=" PAGE "><w:r><w:rPr>${small}</w:rPr><w:t>1</w:t></w:r></w:fldSimple></w:p></w:ftr>`);
  const style=(id:string,name:string,size:number,color:string,before:number,after:number,outline?:number)=>`<w:style w:type="paragraph" w:styleId="${id}"><w:name w:val="${name}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="${before}" w:after="${after}"/>${outline===undefined?"":`<w:outlineLvl w:val="${outline}"/>`}</w:pPr><w:rPr>${id==="Subtitle"?"":"<w:b/>"}<w:color w:val="${color}"/><w:sz w:val="${size*2}"/></w:rPr></w:style>`;
  parts.set("word/styles.xml",header+`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial" w:eastAsia="Arial" w:cs="Arial"/><w:color w:val="${colors.ink}"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="120" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${
    style("Title","Title",28,colors.dark,0,60)+style("Subtitle","Subtitle",13,colors.muted,0,240)+style("Heading1","heading 1",18,colors.dark,360,120,0)+style("Heading2","heading 2",13,colors.accent,200,60,1)}</w:styles>`);
  parts.set("word/numbering.xml",header+`<w:numbering ${ns}><w:abstractNum w:abstractNumId="0"><w:multiLevelType w:val="hybridMultilevel"/><w:lvl w:ilvl="0"><w:start w:val="1"/><w:numFmt w:val="bullet"/><w:lvlText w:val="•"/><w:lvlJc w:val="left"/><w:pPr><w:ind w:left="400" w:hanging="280"/></w:pPr></w:lvl></w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num></w:numbering>`);
  return parts;
}
export const DOCX_TYPE="application/vnd.openxmlformats-officedocument.wordprocessingml.document";
export const docxFile=(deck:Deck,data:Context,title:string,now:Date)=>zip(documentParts(deck,data,title,now));
