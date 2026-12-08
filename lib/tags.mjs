import {err} from './core.mjs';
export const key=s=>s.normalize('NFKC').toLowerCase();
export function tagPath(s){
 if(typeof s!=='string')return null;
 const v=s.trim().replace(/^#/,'').normalize('NFKC');
 if(v.length>160||!v||v.split('/').length>8||!v.split('/').every(x=>/^[\p{L}\p{N}_-]{1,60}$/u.test(x)))return null;
 return v;
}
export const controls=new Set(['모아','분석','원본만','비공개']);
export function inputTags(value,body=''){
 const vals=Array.isArray(value)?value:typeof value==='string'?value.split(/[,\s]+/):[];
 const inline=[...body.matchAll(/(?:^|\s)#([\p{L}\p{N}_/-]+)(?![\p{L}\p{N}_/-])/gu)].map(x=>x[1]);
 return unique([...vals,...inline].map(tagPath).filter(t=>t&&!controls.has(t))).slice(0,40);
}
export function unique(xs){return [...new Map(xs.map(x=>[key(x),x])).values()];}
export function ancestors(p){const a=p.split('/');return a.map((_,i)=>a.slice(0,i+1).join('/'));}
export const under=(p,root)=>key(p)===key(root)||key(p).startsWith(key(root)+'/');
export function resolveTag(raw,paths,aliases={}){
 const t=tagPath(raw);if(!t||controls.has(t))return {input:raw,status:'invalid',path:null,candidates:[]};
 const k=key(t), alias=Object.hasOwn(aliases,k)?aliases[k]:null;
 if(alias)return {input:t,status:'alias',path:alias,candidates:[]};
 if(t.includes('/')){const found=paths.find(p=>key(p)===k);return {input:t,status:found?'matched':'new',path:found||t,candidates:[]};}
 const matches=unique(paths.filter(p=>key(p.split('/').at(-1))===k));
 // A provisional root and a nested match are deliberately ambiguous until explicitly resolved.
 if(matches.length>1)return {input:t,status:'ambiguous',path:null,candidates:matches};
 return {input:t,status:matches.length?'matched':'new',path:matches[0]||t,candidates:[]};
}
export function checkedPath(v){const p=tagPath(v);if(!p||controls.has(p))throw err(400,'잘못된 태그 경로');return p;}
export function validateOps(ops){
 if(!Array.isArray(ops)||!ops.length||ops.length>50)throw err(400,'정리 작업은 1~50개');
 return ops.map(o=>{if(!o||!['move','alias'].includes(o.type))throw err(400,'지원하지 않는 정리 작업');const from=checkedPath(o.from),to=checkedPath(o.to);if(o.type==='move'&&(key(from)===key(to)||under(to,from)))throw err(400,'자기 자신 또는 하위 경로로 이동할 수 없습니다');if(o.type==='alias'&&(from.includes('/')||key(from)===key(to)))throw err(400,'별칭은 짧은 이름이어야 합니다');return {type:o.type,from,to};});
}
export function remap(p,from,to){return under(p,from)?[to,...p.split('/').slice(from.split('/').length)].join('/'):p;}
