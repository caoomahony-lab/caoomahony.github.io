// Build a single-file release from the same ES modules as production.
// All dependencies and source URLs are resolved at build time, except for
// ephemeral blob URLs needed for native module and worker loading.
import {readFileSync,writeFileSync,readdirSync} from "node:fs";
import {gzipSync} from "node:zlib";
import {posix} from "node:path";

const read=(path)=>readFileSync("dist/"+path,"utf8");
const files=dir=>readdirSync("dist/"+dir,{recursive:true,withFileTypes:true})
  .filter(d=>d.isFile()).map(d=>posix.join(d.parentPath.replaceAll("\\","/").slice(5),d.name)).sort();
const assets={},modules={},order=[],active=new Set();
for(const file of files("public")) {
  assets[file]=file.endsWith(".wav")?readFileSync("dist/"+file).toString("base64"):read(file);
}

function compile(path) {
  if(modules[path])return;
  if(active.has(path))throw Error("Circular static dependency at "+path);
  active.add(path);
  const resolve=ref=>posix.normalize(posix.join(posix.dirname(path),ref));
  const code=read(path)
    .replace(/\bfrom\s*["'](\.[^"']+\.js)["']/g,(_,ref)=>{
      const name=resolve(ref);compile(name);
      return 'from "__MODULE__'+name+'"';
    })
    .replace(/\bimport\(\s*["'](\.[^"']+\.js)["']\s*\)/g,(_,ref)=>
      'import(globalThis.hhPortable.modules['+JSON.stringify(resolve(ref))+'])')
    .replace(/new URL\(\s*["'](\.[^"']+)["']\s*,\s*import\.meta\.url\s*\)/g,(_,ref)=>{
      const name=resolve(ref);
      if(name.startsWith("public/"))return 'new URL('+JSON.stringify(name)+',globalThis.hhPortable.base)';
      return 'globalThis.hhPortable.modules['+JSON.stringify(name)+']';
    });
  if(code.includes("import.meta.url"))throw Error("Unresolved URL in "+path);
  active.delete(path);modules[path]=code;order.push(path);
}
for(const path of files("src").filter(f=>f.endsWith(".js"))) compile(path);

async function start() {
  const status=document.getElementById("app");
  try {
    if(typeof DecompressionStream!=="function" || !globalThis.crypto?.subtle)
      throw Error("Open the downloaded HTML file in a recent version of Chrome or Edge.");
    const bytes=s=>Uint8Array.from(atob(s),ch=>ch.charCodeAt(0));
    const data=bytes(document.getElementById("bundle").textContent.trim());
    const stream=new Blob([data]).stream().pipeThrough(new DecompressionStream("gzip"));
    const pack=await new Response(stream).json();
    const assets=pack.assets, modules=Object.create(null);
    const base="https://harmony.invalid/";
    globalThis.hhPortable={base,modules};
    for(const name of pack.order) {
      const source=pack.modules[name].replace(/__MODULE__([\w./-]+\.js)/g,(_,ref)=>{
        if(!modules[ref])throw Error("Unresolved module "+ref);
        return modules[ref];
      });
      modules[name]=URL.createObjectURL(new Blob([source],{type:"text/javascript"}));
    }
    const tracks=JSON.parse(assets["public/tracks/tracks.json"]);
    for(const t of tracks) t.audio=URL.createObjectURL(new Blob([bytes(assets[t.audio.replace(/^\.\//,"")])],{type:"audio/wav"}));
    assets["public/tracks/tracks.json"]=JSON.stringify(tracks);
    globalThis.fetch=async (input,{signal}={})=>{
      signal?.throwIfAborted();
      const url=new URL(input,base);
      const key=url.pathname.slice(1);
      if(url.origin!==new URL(base).origin||!Object.hasOwn(assets,key)) return new Response(null,{status:404});
      return new Response(assets[key],{headers:{"Content-Type":key.endsWith(".json")?"application/json":"text/plain;charset=UTF-8"}});
    };
    document.getElementById("credits").textContent=[assets["public/artists/NOTICE.md"],assets["public/catalog/pdmx-v9/NOTICE.md"]].join("\n");
    await import(modules["src/main.js"]);
  } catch(e) {status.textContent="Could not start Holographic Harmony. "+e.message;}
}

const pack=gzipSync(JSON.stringify({assets,modules,order}),{level:9}).toString("base64");
const html=read("index.html")
  .replace(/<link rel="stylesheet" href="\.\/([^"]+)" \/>/g,(_,path)=>"<style>"+read(path)+"</style>")
  .replace('<main id="app"></main>','<main id="app" style="min-height:60vh">Opening Holographic Harmony…</main>')
  .replace('<script type="module" src="./src/main.js"></script>',()=>[
    '<details style="width:min(1150px,94%);margin:18px auto;color:#b2c7de;font-size:13px"><summary>Offline edition · HHF 3.15 · Sources and credits</summary><pre id="credits" style="white-space:pre-wrap;overflow-wrap:anywhere"></pre></details>',
    '<script id="bundle" type="application/octet-stream">'+pack+'</script>',
    '<script>('+start.toString()+')();</script>'
  ].join("\n"));
if(html.includes('src="./src/')||!html.includes('id="bundle"'))throw Error("Offline entrypoint missing");
writeFileSync("dist/Holographic-Harmony.html",html);
console.log("Portable HTML contains "+order.length+" modules and "+Object.keys(assets).length+" assets.");
