import {createServer as httpServer} from 'node:http';
import {readFile} from 'node:fs/promises';
import {extname,join} from 'node:path';
const mime={'.js':'text/javascript','.css':'text/css','.html':'text/html','.pdf':'application/pdf','.wasm':'application/wasm','.json':'application/json','.woff2':'font/woff2','.png':'image/png','.svg':'image/svg+xml'};
export async function createServer(){
 const root=process.env.LATEX_PRODUCTION_DIR;
 const httpServerInstance=httpServer(async(req,res)=>{try{
 let path=decodeURIComponent(new URL(req.url,'http://localhost').pathname);
 if(['/src/lib/latex/stub-compiler.ts','/src/lib/latex/project.ts','/src/lib/write-lifecycle.ts'].includes(path)){res.setHeader('Content-Type','text/javascript');res.end('export * from "/assets/bench.js";');return;}
 if(!extname(path))path='/index.html';
 const bytes=await readFile(join(root,path));res.setHeader('Content-Type',mime[extname(path)]??'application/octet-stream');res.end(bytes);
 }catch(e){res.statusCode=404;res.end(String(e));}});
 return {httpServer:httpServerInstance,listen:()=>new Promise(r=>httpServerInstance.listen(0,'127.0.0.1',r)),close:()=>new Promise(r=>httpServerInstance.close(r))};
}
