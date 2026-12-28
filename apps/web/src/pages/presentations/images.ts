import { MAX_DECK_LENGTH,prune,type Deck,type Picture } from "./model.js";

const MAX_FILE=15*1024*1024,TARGET=150_000;
/** Redraws the picture, which drops its metadata (such as a photo's location), then shrinks it until it fits a template. */
export async function readPicture(file:File):Promise<Picture>{
  if(!["image/png","image/jpeg","image/webp"].includes(file.type)||file.size>MAX_FILE)throw new Error("Choose a PNG, JPEG or WebP image up to 15 MB.");
  let source:ImageBitmap;
  try{source=await createImageBitmap(file);}catch{throw new Error("This image can’t be read.");}
  try{
    let picture:Picture|undefined;
    for(const edge of [1600,1200,900,600,400]){
      const scale=Math.min(1,edge/Math.max(source.width,source.height));
      const canvas=document.createElement("canvas");
      canvas.width=Math.max(1,Math.round(source.width*scale));canvas.height=Math.max(1,Math.round(source.height*scale));
      const draw=canvas.getContext("2d")!;
      draw.drawImage(source,0,0,canvas.width,canvas.height);
      const size={w:canvas.width,h:canvas.height};
      // Only PNG keeps transparency, which logos need.
      if(file.type!=="image/jpeg")picture={data:canvas.toDataURL("image/png"),...size};
      if(!picture||(picture.data.length>TARGET&&opaque(draw,size)))picture={data:canvas.toDataURL("image/jpeg",.8),...size};
      if(picture.data.length<=TARGET)break;
      if(edge>400)picture=undefined;
    }
    if(!picture||picture.data.length>420_000)throw new Error("This image is too detailed. Choose a smaller one.");
    return picture;
  }finally{source.close();}
}
function opaque(draw:CanvasRenderingContext2D,{w,h}:{w:number;h:number}){
  const {data}=draw.getImageData(0,0,w,h);
  for(let i=3;i<data.length;i+=4)if(data[i]!<250)return false;
  return true;
}
/** Adds the picture and lets `place` refer to it. Pictures no slide uses any more are dropped. */
export function addPicture(deck:Deck,picture:Picture,place:(deck:Deck,id:string)=>Deck):Deck{
  let n=1;
  while(deck.images?.["i"+n])n++;
  const id="i"+n;
  const next=prune(place({...deck,images:{...deck.images,[id]:picture}},id));
  if(JSON.stringify(next).length>MAX_DECK_LENGTH)throw new Error("These slides hold too many images. Remove one first.");
  return next;
}
