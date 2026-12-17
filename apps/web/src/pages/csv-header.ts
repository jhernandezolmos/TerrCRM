/** Read just the header locally. The importer validates every row in the preview. */
export function csvHeader(content:string){
  const text=content.replace(/^\uFEFF/,"").replace(/^[\r\n]+/,"");
  let quoted=false,semis=0,commas=0,end=0;
  for(;end<text.length;end++){
    const c=text[end];
    if(c==='"')quoted=!quoted;
    else if(!quoted&&(c==="\n"||c==="\r"))break;
    else if(!quoted&&c===";")semis++;
    else if(!quoted&&c===",")commas++;
  }
  if(quoted||end===0)throw new Error("Check that the file starts with a complete row of column names.");
  const delimiter=semis>commas?";":",";
  const headers:string[]=[];
  let cell="";
  for(let i=0;i<end;i++){
    const c=text[i];
    if(c==='"'){
      if(quoted&&text[i+1]==='"'){cell+='"';i++;}
      else quoted=!quoted;
    }else if(c===delimiter&&!quoted){headers.push(cell.trim());cell="";}
    else cell+=c;
  }
  headers.push(cell.trim());
  if(headers.some(h=>!h||h.length>200||h==="__proto__")||new Set(headers).size!==headers.length)
    throw new Error("Use unique, nonempty column names of up to 200 characters.");
  if(headers.length>500)throw new Error("Split the file into groups of up to 500 columns.");
  return headers;
}

export function matchColumns(headers:string[],fields:string[],saved?:Record<string,string>){
  const known=new Set(fields);
  return Object.fromEntries(headers.map(header=>{
    const normalized=header.toLowerCase().replace(/\s+/g,"_");
    const proposed=saved?(Object.hasOwn(saved,header)?saved[header]:""):normalized;
    return [header,proposed&&known.has(proposed)?proposed:""];
  }));
}
