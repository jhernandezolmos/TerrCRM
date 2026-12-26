/** Every change to the visible page goes through here and the shared allow-list (D49). */
import { checkAttribute, htmlTags, safeCss, svgTags } from "../../../../packages/domain/src/pages/allowed.js";
import type { TreeNode } from "../pages/studio/types.js";

export const SVG="http://www.w3.org/2000/svg";
export type Parsed=string|{tag:string;svg:boolean;attrs:[string,string][];children:Parsed[]};
/** An element outside the list becomes a hidden box, so the script's own tree stays in step. */
export function makeElement(tag:string,svg:boolean){
  if(svg&&svgTags.has(tag))return document.createElementNS(SVG,tag);
  if(!svg&&(htmlTags.has(tag)||tag==="style"))return document.createElement(tag);
  const box=document.createElement("span");
  box.hidden=true;
  return box;
}
/** False = refused. The HTML spec keeps names on form controls from reaching `document`. */
export function setAttribute(el:Element,name:string,value:string|null){
  if(value===null){if(/^[\w:.-]+$/.test(name))el.removeAttribute(name);return true;}
  const verdict=checkAttribute(el.localName,name,value);
  if(verdict==="keep")el.setAttribute(name,value);
  return verdict!=="refuse";
}
export const setCss=(node:Element)=>{if(node.localName==="style"&&!safeCss(node.textContent??""))node.textContent="";};
/** Markup built by page code, often from record values. It is parsed in an inert document and rebuilt from the allow-list,
 * so scripts, handlers, links and remote content are gone before anything is shown. */
export function parseHtml(source:string,parent:Element,refused:(what:string)=>void):Parsed[]{
  // No browsing context: nothing in this document runs or loads. The parent's tag decides how rows and options parse.
  const inert=document.implementation.createHTMLDocument("");
  const box=parent.namespaceURI===SVG?inert.createElementNS(SVG,parent.localName):inert.createElement(parent.localName);
  box.innerHTML=source;
  let count=0;
  const walk=(node:Node,out:Parsed[],depth:number)=>{
    if(++count>12000||depth>64)throw new Error("Too much markup");
    if(node.nodeType===3){out.push(node.nodeValue??"");return;}
    if(!(node.nodeType===1))return;
    const el=node as Element,svg=el.namespaceURI===SVG,tag=el.localName;
    if(!(svg?svgTags:htmlTags).has(tag)){refused("<"+tag.slice(0,40)+">");return;}
    const attrs:[string,string][]=[];
    for(const {name,value} of Array.from(el.attributes)){
      const verdict=checkAttribute(tag,name,value);
      if(verdict==="keep")attrs.push([name,value]);
      if(verdict==="refuse")refused(name.slice(0,40)+" on <"+tag+">");
    }
    const children:Parsed[]=[];
    for(const child of Array.from(el.childNodes))walk(child,children,depth+1);
    out.push({tag,svg,attrs,children});
  };
  const result:Parsed[]=[];
  for(const child of Array.from(box.childNodes))walk(child,result,0);
  return result;
}
/** The uploaded document, which the API has already checked. */
export function add(parent:Element,node:TreeNode){
  if(typeof node==="string"){parent.append(document.createTextNode(node));return;}
  const child=makeElement(node.tag,node.tag==="svg"||(parent.namespaceURI===SVG&&svgTags.has(node.tag)));
  for(const [name,value] of Object.entries(node.attrs))setAttribute(child,name,value);
  if(["input","form","textarea"].includes(node.tag))child.setAttribute("autocomplete","off");
  Node.prototype.appendChild.call(parent,child);
  for(const sub of node.children)add(child,sub);
}
