import { describe,it,expect } from "vitest";
import { csvHeader,matchColumns } from "../src/pages/csv-header.js";

describe("local CSV headers",()=>{
  it("handles the byte order mark, quoted separators, quotes and line breaks",()=>{
    expect(csvHeader('\ufeff"Name, city";"One ""quoted""";"two\nlines"\r\n1;2;3')).toEqual(["Name, city",'One "quoted"',"two\nlines"]);
    expect(csvHeader("First name,Last name\r\nA,B")).toEqual(["First name","Last name"]);
    expect(()=>csvHeader("a,a\nb,c")).toThrow();
    expect(()=>csvHeader("a,")).toThrow();
    expect(()=>csvHeader('"unclosed')).toThrow();
  });
  it("suggests writable columns only and preserves explicit skips",()=>{
    const input=["First name","email","Other"];
    const available=["first_name","email"];
    expect(matchColumns(input,available)).toEqual({"First name":"first_name",email:"email",Other:""});
    expect(matchColumns(input,available,{"First name":"hidden",email:"",Other:"email"})).toEqual({"First name":"",email:"",Other:"email"});
  });
});
