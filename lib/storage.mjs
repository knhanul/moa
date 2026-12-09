import fs from 'node:fs/promises';
import path from 'node:path';
import {storagePath,err} from './core.mjs';
export function createStorage(root,env=process.env,fetcher=fetch){
 const provider=env.STORAGE_PROVIDER||((env.WEBDAV_URL||env.WEBDAV_BASE_URL)?'webdav':'local');
 if(!['local','webdav'].includes(provider))throw Error('Unsupported STORAGE_PROVIDER');
 const local=k=>storagePath(root,k);
 if(provider==='local')return {provider,init:()=>fs.mkdir(root,{recursive:true,mode:0o700}),async put(k,b){const p=local(k);await fs.mkdir(path.dirname(p),{recursive:true,mode:0o700});await fs.writeFile(p,b,{flag:'wx',mode:0o600});},async read(k){return fs.readFile(local(k));},async remove(k){try{await fs.unlink(local(k));}catch(e){if(e.code!=='ENOENT')throw e;}},async probe(){await fs.access(root);}};
 const base=new URL(env.WEBDAV_URL||env.WEBDAV_BASE_URL), prefix=(env.WEBDAV_ROOT||'').split('/').filter(Boolean);
 if(!['http:','https:'].includes(base.protocol)||base.username||base.password||base.search||base.hash)throw Error('Invalid WebDAV URL');
 const auth='Basic '+Buffer.from(`${env.WEBDAV_USERNAME||env.WEBDAV_USER||''}:${env.WEBDAV_PASSWORD||''}`).toString('base64');
 const make=(parts,dir=false)=>{const u=new URL(base);u.pathname=base.pathname.replace(/\/$/,'')+'/'+parts.map(encodeURIComponent).join('/')+(dir?'/':'');return u;};
 const request=async(method,parts,body,dir=false)=>{try{return await fetcher(make(parts,dir),{method,headers:{Authorization:auth,...(method==='PUT'?{'Content-Type':'application/octet-stream','If-None-Match':'*'}:{}),...(method==='PROPFIND'?{Depth:'0'}:{})},body,redirect:'error',signal:AbortSignal.timeout(Number(env.WEBDAV_TIMEOUT_MS)||30000)});}catch{throw err(503,'WebDAV 연결 실패');}};
 const check=(r,allow=[])=>{if(!r.ok&&!allow.includes(r.status))throw err(r.status===404?404:503,'WebDAV 저장소 오류 ('+r.status+')');};
 const parts=k=>{local(k);return [...prefix,...k.split('/')];};
 const mkdir=async pp=>{for(let i=1;i<=pp.length;i++){const r=await request('MKCOL',pp.slice(0,i),undefined,true);check(r,[405]);await r.body?.cancel();}};
 return {provider,async init(){/* no local fallback; boot independent of NAS */},async probe(){const r=await request('PROPFIND',prefix,undefined,true);check(r);await r.body?.cancel();},async put(k,b){const p=parts(k);await mkdir(p.slice(0,-1));const r=await request('PUT',p,b);check(r);await r.body?.cancel();},async read(k){const r=await request('GET',parts(k));check(r);let n=0;const chunks=[];for await(const b of r.body){n+=b.length;if(n>8*1024*1024)throw err(413,'파일 크기 초과');chunks.push(Buffer.from(b));}return Buffer.concat(chunks);},async remove(k){const r=await request('DELETE',parts(k));check(r,[404]);await r.body?.cancel();}};
}
