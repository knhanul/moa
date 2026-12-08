import crypto from 'node:crypto'; import path from 'node:path';
export const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const purposes=['아이디어','참고자료','할 일','구매 예정','계획·일정','학습','단순 보관','불명확'];
export function err(status,message){return Object.assign(new Error(message),{status});}
export const text=(x,n=50000)=>typeof x==='string'?x.trim().slice(0,n):'';
export const list=(x,max=20)=>[...new Set((Array.isArray(x)?x:typeof x==='string'?x.split(/[,\n]/):[]).filter(v=>typeof v==='string').map(v=>v.trim().replace(/^#/,'').slice(0,160)).filter(Boolean))].slice(0,max);
export function tagsFrom(s){return list(Array.from(s.matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]{1,160})/gu),m=>m[1]));}
export const hash=s=>crypto.createHash('sha256').update(s).digest('hex');
export function equal(a,b){const x=Buffer.from(String(a)),y=Buffer.from(String(b));return x.length===y.length&&crypto.timingSafeEqual(x,y);}
export function session(id,secret,exp=Date.now()+30*864e5){const s=`${id}.${exp}`;return `${s}.${crypto.createHmac('sha256',secret).update(s).digest('hex')}`;}
export function sessionId(token,secret){const [id,exp,sig,...rest]=String(token||'').split('.');return !rest.length&&UUID.test(id||'')&&Number.isSafeInteger(Number(exp))&&Number(exp)>Date.now()&&equal(session(id,secret,Number(exp)),token)?id:null;}
export function storagePath(root,key){if(typeof key!=='string'||key.includes('\\')||path.isAbsolute(key)||key.split('/').some(p=>!p||p==='..'||p==='.') )throw err(400,'잘못된 파일 경로');const resolved=path.resolve(root,key);if(!resolved.startsWith(path.resolve(root)+path.sep))throw err(400,'잘못된 파일 경로');return resolved;}
export function imageMime(b){if(b.length>8&&b.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10])))return 'image/png';if(b.length>3&&b[0]===255&&b[1]===216&&b[2]===255)return 'image/jpeg';if(b.length>12&&b.toString('ascii',0,4)==='RIFF'&&b.toString('ascii',8,12)==='WEBP')return 'image/webp';if(b.length>6&&/^GIF8[79]a$/.test(b.toString('ascii',0,6)))return 'image/gif';return null;}
export function validUrl(v){try{const u=new URL(v);return ['http:','https:'].includes(u.protocol)?u.href.slice(0,4000):'';}catch{return '';}}
export function normalizeAI(raw,categories,projects){if(!raw||typeof raw!=='object'||!text(raw.title,200)||!text(raw.summary,4000))throw Error('AI 응답 형식 오류');return {title:text(raw.title,200),summary:text(raw.summary,4000),extracted_text:text(raw.extracted_text,20000),category:categories.includes(raw.category)?raw.category:'',purpose:purposes.includes(raw.purpose)?raw.purpose:'불명확',project:projects.includes(raw.project)?raw.project:'',tags:list(raw.tags,8),intent_status:raw.intent_status==='inferred'&&text(raw.intent_guess,1000)?'inferred':'unknown',intent_guess:text(raw.intent_guess,1000),intent_basis:text(raw.intent_basis,1000),question:text(raw.question,500),review:raw.review!==false||raw.intent_status!=='inferred'};}
