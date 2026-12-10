import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
export async function realLatexHost({ binary = false, release = false } = {}) {
  const root = fileURLToPath(new URL('../../../../',import.meta.url));
  const data = process.env.LATEX_HOST_DATA ?? await mkdtemp(join(tmpdir(),'memnoter-latex-proof-'));
  const env = {...process.env};
  if (process.env.LATEX_HOST_INSTALL) delete env.MEMNOTER_LATEX_TREE;
  const child = spawn(join(root,`target/${release?'release':'debug'}/examples/browser_host`),[data,...(binary?['--binary']:[])],{env,stdio:['pipe','pipe','pipe']});
  let sequence=0, buffered=''; const requests=new Map();
  child.stderr.on('data',chunk=>process.stderr.write(chunk));
  const packet = result => {
    const json=Buffer.from(JSON.stringify({diagnostics:result.diagnostics,ms:result.ms})),pdf=Buffer.from(result.pdf??[]),sync=Buffer.from(result.synctex??[]),header=Buffer.alloc(12);
    header.writeUInt32LE(json.length,0);header.writeUInt32LE(pdf.length,4);header.writeUInt32LE(sync.length,8);
    return Buffer.concat([header,json,pdf,sync]);
  };
  const send = (response,item) => {
    if (!binary) {response.write(JSON.stringify(item)+'\n');return;}
    const bytes=response.latexCommand==='latex_compile' && (item.type==='preview'||item.type==='result') ? packet(item.result) : Buffer.from(JSON.stringify(item.result));
    const header=Buffer.alloc(5);header[0]=item.type==='preview'?1:item.type==='error'?3:2;header.writeUInt32LE(bytes.length,1);
    response.write(header);response.write(bytes);
  };
  let frames=Buffer.alloc(0);
  child.stdout.on('data',chunk=>{
    if(binary){
      frames=Buffer.concat([frames,chunk]);
      while(frames.length>=9){
        const id=frames.readUInt32LE(0),kind=frames[4],length=frames.readUInt32LE(5);
        if(frames.length<9+length)break;
        const response=requests.get(id);
        if(response){response.write(frames.subarray(4,9));response.write(frames.subarray(9,9+length));if(kind!==1&&kind!==4){response.end();requests.delete(id);}}
        frames=frames.subarray(9+length);
      }
      return;
    }
    buffered+=chunk;let line;while((line=buffered.indexOf('\n'))>=0){const item=JSON.parse(buffered.slice(0,line));buffered=buffered.slice(line+1);const response=requests.get(item.id);if(!response)continue;send(response,item);if(item.type!=='preview'&&item.type!=='progress'){response.end();requests.delete(item.id);}}
  });
  const server=createServer(async(request,response)=>{
    response.setHeader('Access-Control-Allow-Origin','*');response.setHeader('Access-Control-Allow-Headers','Content-Type,x-latex-hash');
    if(request.method==='OPTIONS'){response.end();return;}
    response.setHeader('Content-Type',binary?'application/octet-stream':'application/x-ndjson');
    const chunks=[];for await(const chunk of request)chunks.push(chunk);
    const body=Buffer.concat(chunks),command=new URL(request.url,'http://localhost').pathname.slice(1);
    const message=binary ? {command,args:command==='latex_put_blob'?{hash:request.headers['x-latex-hash'],bytesLength:body.length}:JSON.parse(body.toString())} : JSON.parse(body.toString()),id=++sequence;
    response.latexCommand=message.command;requests.set(id,response);child.stdin.write(JSON.stringify({...message,id})+'\n');
    if(binary&&command==='latex_put_blob')child.stdin.write(body);
  });
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  return {url:`http://127.0.0.1:${server.address().port}`,data,close:async()=>{child.stdin.end();await new Promise(resolve=>{if(child.exitCode!==null)resolve();else child.once('exit',resolve)});await new Promise(resolve=>server.close(resolve));}};
}

// Deliver the compiler's native binary packet to the browser. JSON array
// encoding belongs on the Node side: profiling that encoding in WebKit would
// measure the test bridge rather than the desktop IPC path.
export function installBinaryLatexBridge(url) {
  const invoke=window.__TAURI_INTERNALS__.invoke;
  window.__TAURI_INTERNALS__.invoke=async(command,args,options)=>{
    if(!command.startsWith('latex_'))return invoke(command,args,options);
    let reader;
    try {
      const response=await fetch(`${url}/${command}`,{method:'POST',headers:{'Content-Type':command==='latex_put_blob'?'application/octet-stream':'application/json',...(options?.headers??{})},body:command==='latex_put_blob'?args:JSON.stringify(args??{})});
      reader=response.body.getReader();const decoder=new TextDecoder();
      let header=new Uint8Array(5),headerRead=0,body,bodyRead=0,result;
      for(;;){
        const {done,value}=await reader.read();if(done)break;
        let offset=0;
        while(offset<value.length){
          if(headerRead<5){const length=Math.min(5-headerRead,value.length-offset);header.set(value.subarray(offset,offset+length),headerRead);headerRead+=length;offset+=length;if(headerRead<5)continue;body=new Uint8Array(new DataView(header.buffer).getUint32(1,true));}
          const length=Math.min(body.length-bodyRead,value.length-offset);body.set(value.subarray(offset,offset+length),bodyRead);bodyRead+=length;offset+=length;
          if(bodyRead<body.length)continue;
          if(header[0]===3)throw new Error(JSON.parse(decoder.decode(body)));
          if(header[0]===4){window.dispatchEvent(new CustomEvent('latex-host-progress',{detail:JSON.parse(decoder.decode(body))}));}
          else if(command==='latex_compile'){
            if(header[0]===1){window.realPreviewCount=(window.realPreviewCount??0)+1;args.onPreview?.onmessage(body);}
            else result=body;
          }else result=JSON.parse(decoder.decode(body));
          headerRead=0;bodyRead=0;
        }
      }
      if(headerRead||bodyRead)throw new Error('Truncated compiler response');
      if(command==='latex_compile'){
        const view=new DataView(result.buffer,result.byteOffset,result.byteLength),metadata=JSON.parse(decoder.decode(result.subarray(12,12+view.getUint32(0,true))));
        window.realCompileCount=(window.realCompileCount??0)+1;window.lastRealCompile={...metadata,pdfBytes:view.getUint32(4,true)};
      }
      if(command==='latex_sync_inverse')window.lastSourceLocation=result;
      return result;
    } finally {
      // Retire the reader even after EOF. Otherwise WebKit can keep its native
      // response buffers rooted after the Response itself becomes collectible.
      if(reader){await reader.cancel().catch(()=>{});reader.releaseLock();}
      if(command==='latex_compile')window.__TAURI_INTERNALS__.unregisterCallback(args.onPreview.id);
    }
  };
}
