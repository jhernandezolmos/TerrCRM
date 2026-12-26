/** Turns the files of a built web app into the single document that Terr stores (D49). Works on text only: nothing in the
 * upload is parsed by the browser or loaded. The API checks the result like any other upload. */
export interface SourceFile {path:string;text():Promise<string>;bytes():Promise<Uint8Array>}
const images:Record<string,string>={png:"png",jpg:"jpeg",jpeg:"jpeg",gif:"gif",webp:"webp"};
const extension=(path:string)=>path.split(".").pop()!.toLowerCase();
const attribute=(tag:string,name:string)=>new RegExp("\\b"+name+"\\s*=\\s*(?:\"([^\"]*)\"|'([^']*)'|([^\\s>]+))","i").exec(tag)?.slice(1).find(v=>v!==undefined);
const base64=(bytes:Uint8Array)=>{let s="";for(let i=0;i<bytes.length;i+=8192)s+=String.fromCharCode(...bytes.subarray(i,i+8192));return btoa(s);};

export async function bundle(files:SourceFile[]):Promise<{name:string;html:string}>{
  // A chosen folder adds its own name to every path.
  const top=files.length>1&&files.every(f=>f.path.includes("/")&&f.path.split("/")[0]===files[0]!.path.split("/")[0]);
  const all=new Map(files.map(f=>[(top?f.path.slice(f.path.indexOf("/")+1):f.path).replace(/^\.?\//,""),f]));
  const pages=[...all.keys()].filter(p=>/^html?$/.test(extension(p))).sort((a,b)=>a.split("/").length-b.split("/").length);
  const page=pages.find(p=>/(^|\/)index\.html?$/i.test(p))??pages[0];
  if(!page||(pages.length>1&&!/index\.html?$/i.test(page)))throw Error("Choose one HTML file, or a folder with an index.html.");
  const folder=page.includes("/")?page.slice(0,page.lastIndexOf("/")+1):"";
  const used=new Set([page]);
  const find=(ref:string|undefined)=>{
    if(!ref||/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(ref))return;
    const clean=decodeURI(ref.split(/[?#]/)[0]!).replace(/^\.?\//,"");
    // Hosted builds often start their paths at the site root.
    const path=[folder+clean,clean].find(p=>all.has(p))??[...all.keys()].find((p,_,keys)=>p.endsWith("/"+clean)&&keys.filter(k=>k.endsWith("/"+clean)).length===1)
      ??(clean.includes("/")?undefined:[...all.keys()].find(p=>p.split("/").pop()===clean));
    if(path)used.add(path);
    return path;
  };
  const replace=async(html:string,pattern:RegExp,make:(match:string)=>Promise<string>)=>{
    let out="",at=0;
    for(const m of html.matchAll(pattern)){out+=html.slice(at,m.index)+await make(m[0]);at=m.index+m[0].length;}
    return out+html.slice(at);
  };
  const script=(code:string)=>code.replace(/<\/(script)/gi,"<\\/$1").replace(/^\/\/# sourceMappingURL=.*$/gm,"");
  const name=(path:string)=>path.replace(/[^\w@./-]/g,"_");
  let html=await all.get(page)!.text();
  html=await replace(html,/<link\b[^>]*>/gi,async tag=>{
    if(!/\bstylesheet\b/i.test(attribute(tag,"rel")??""))return "";
    const path=find(attribute(tag,"href"));
    return path?"<style>\n"+(await all.get(path)!.text()).replace(/<\/style/gi,"<\\/style")+"\n</style>":tag;
  });
  html=await replace(html,/<script\b[^>]*\bsrc\s*=[^>]*>\s*<\/script\s*>/gi,async tag=>{
    const path=find(attribute(tag,"src"));
    if(!path)return tag;
    const code=script(await all.get(path)!.text());
    return attribute(tag,"type")==="module"?"<script type=\"module\" data-entry=\""+name(path)+"\">\n"+code+"\n</script>":"<script>\n"+code+"\n</script>";
  });
  html=await replace(html,/<img\b[^>]*>/gi,async tag=>{
    const src=attribute(tag,"src"),path=find(src),type=path&&images[extension(path)];
    return path&&type?tag.replace(src!,"data:image/"+type+";base64,"+base64(await all.get(path)!.bytes())):tag;
  });
  // Files that other modules import.
  let modules="";
  for(const [path,file] of all)if(!used.has(path)&&["js","mjs"].includes(extension(path)))
    modules+="<script type=\"module\" data-module=\""+name(path)+"\">\n"+script(await file.text())+"\n</script>\n";
  if(modules)html=/<\/body\s*>/i.test(html)?html.replace(/<\/body\s*>/i,end=>modules+end):html+"\n"+modules;
  return {name:page,html};
}
