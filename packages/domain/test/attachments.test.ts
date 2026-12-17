import { describe,expect,it } from "vitest";
import { validatedFile } from "../src/attachments.js";

describe("file envelope",()=>{
  const text=Buffer.from("España\nテスト").toString("base64");
  it("preserves UTF-8 bytes, rejects unsafe names, corrupt data, unsupported types and large files",()=>{
    expect(validatedFile("apuntes.txt",text).content.toString("utf8")).toBe("España\nテスト");
    for(const name of ["../example.txt","doc\n.txt","a\\b.txt","f.exe","f.svg","spoof.pdf","spoof.PNG","a\u202eexe.txt",".hidden.txt"]){
      expect(()=>validatedFile(name,text)).toThrow();
    }
    for(const raw of ["",text+" ",text+"***","AA==","/w==",Buffer.alloc(5*1024*1024+1,65).toString("base64")]){
      expect(()=>validatedFile("a.txt",raw)).toThrow();
    }
  });
  it("checks a format signature and matching extension, independent of browser MIME types",()=>{
    const pdf=Buffer.from("%PDF-1.6\n%%EOF\n").toString("base64");
    expect(validatedFile("sheet.PDF",pdf).media).toBe("application/pdf");
    expect(()=>validatedFile("sheet.jpg",pdf)).toThrow();
    expect(()=>validatedFile("sheet.png",pdf)).toThrow();
    expect(validatedFile("pic.jpeg",Buffer.from("ffd8ff00ffd9","hex").toString("base64")).media).toBe("image/jpeg");
    expect(validatedFile("pic.png",Buffer.from("89504e470d0a1a0a0000000d4948445249454e44ae426082","hex").toString("base64")).media).toBe("image/png");
  });
});
