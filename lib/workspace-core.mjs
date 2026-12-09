import {err,UUID} from './core.mjs';
export const format=v=>v==='markdown'?'markdown':'plain';
export function wikiRefs(s){return [...new Set([...String(s||'').replace(/```[\s\S]*?```|`[^`\n]*`/g,'').matchAll(/\[\[([^\]\n]{1,250})\]\]/g)].map(m=>m[1].trim()).filter(Boolean))].slice(0,100);}
export function resolveWiki(ref,rows){const [target]=ref.split('|');if(UUID.test(target))return rows.find(r=>r.id===target)||null;const found=rows.filter(r=>r.title?.normalize('NFKC').toLowerCase()===target.normalize('NFKC').toLowerCase());return found.length===1?found[0]:null;}
export function shortInputs(x){const values=Array.isArray(x)?x:typeof x==='string'?x.split(/[,\s]+/):[];if(values.some(t=>typeof t!=='string'||t.includes('/')))throw err(400,'메모에는 짧은 태그만 입력하세요. 계층은 폴더 관리에서 설정합니다.');return values;}
export function tagIds(x){if(typeof x==='string'){try{x=JSON.parse(x);}catch{throw err(400,'태그 선택 형식 오류');}}if(!Array.isArray(x)||x.length>40||x.some(v=>!UUID.test(v)))throw err(400,'태그 선택 오류');return [...new Set(x)];}
export function safeName(s){return String(s||'file').replace(/[\\/\x00-\x1f:*?"<>|]/g,'_').replace(/^\.+/,'_').slice(0,140)||'file';}
export function markdownExport(m){let body=m.original_text||'';const tags=JSON.stringify(m.tags||[]);return `---\ntitle: ${JSON.stringify(m.title||m.ai_title||'')}\ntags: ${tags}\n---\n\n${body}\n`;}
// Rewrite only actual wiki syntax, not code spans/fences. Stable IDs survive title changes.
export function canonicalWiki(s,rows){return String(s||'').replace(/```[\s\S]*?(?:```|$)|`[^`\n]*`|\[\[([^\]\n]{1,250})\]\]/g,(whole,ref)=>{if(!ref)return whole;const target=resolveWiki(ref.trim(),rows);if(!target||UUID.test(ref.split('|')[0]))return whole;return `[[${target.id}|${(ref.split('|').slice(1).join('|')||target.title).replace(/[\]|]/g,'')}]]`;});}
// Routing controls are not classification tags. Preserve literal examples and longer tags.
export function cleanRouting(s){let fence=false;return String(s||'').split('\n').map(line=>{if(/^\s*```/.test(line)){fence=!fence;return line;}if(fence||/^\s*(?:>| {4})/.test(line))return line;return line.split(/(`[^`]*`)/).map((part,i)=>i%2?part:part.replace(/(^|[ \t])#(?:모아|원본만|비공개|분석)(?=$|[ \t])/gu,(_,space)=>space).replace(/[ \t]+$/,'')).join('');}).join('\n').replace(/\n+$/,'');}
