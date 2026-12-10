import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
export async function realLatexHost() {
  const root = fileURLToPath(new URL('../../../../',import.meta.url));
  const data = process.env.LATEX_HOST_DATA ?? await mkdtemp(join(tmpdir(),'memnoter-latex-proof-'));
  const env = {...process.env};
  if (process.env.LATEX_HOST_INSTALL) {delete env.MEMNOTER_LATEX_ENGINE;delete env.MEMNOTER_LATEX_BUNDLE;}
  else {env.MEMNOTER_LATEX_ENGINE ??= process.env.HOME+'/latex-spike/tectonic';env.MEMNOTER_LATEX_BUNDLE ??= process.env.HOME+'/latex-spike/union-subset.zip';}
  const child = spawn(join(root,'target/debug/examples/browser_host'),[data],{env,stdio:['pipe','pipe','pipe']});
  let sequence=0, buffered=''; const requests=new Map();
  child.stderr.on('data',chunk=>process.stderr.write(chunk));
  child.stdout.on('data',chunk=>{buffered+=chunk;let line;while((line=buffered.indexOf('\n'))>=0){const item=JSON.parse(buffered.slice(0,line));buffered=buffered.slice(line+1);const response=requests.get(item.id);if(!response)continue;response.write(JSON.stringify(item)+'\n');if(item.type!=='preview'&&item.type!=='progress'){response.end();requests.delete(item.id);}}});
  const server=createServer(async(request,response)=>{
    response.setHeader('Access-Control-Allow-Origin','*');response.setHeader('Access-Control-Allow-Headers','Content-Type');
    if(request.method==='OPTIONS'){response.end();return;}
    response.setHeader('Content-Type','application/x-ndjson');
    let body='';for await(const chunk of request)body+=chunk;
    const message=JSON.parse(body),id=++sequence;requests.set(id,response);child.stdin.write(JSON.stringify({...message,id})+'\n');
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  return {url:`http://127.0.0.1:${server.address().port}`,data,close:async()=>{child.stdin.end();await new Promise(resolve=>{if(child.exitCode!==null)resolve();else child.once('exit',resolve)});await new Promise(resolve=>server.close(resolve));}};
}
