import { defineConfig } from "vite";

export default defineConfig({
  publicDir:false,
  build:{
    emptyOutDir:false,
    sourcemap:false,
    lib:{entry:"src/page-frame/index.ts",formats:["iife"],name:"TerrFrame",fileName:()=>"page-frame.js"},
    rolldownOptions:{output:{codeSplitting:false}},
  },
});
