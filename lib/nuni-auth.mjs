// moa 로그인 = 누니 ID(카카오). 비밀번호 로그인 없음.
//   GET  /auth/nuni/login[?invite=코드]  → 누니 ID(카카오)로 보냄 (PKCE·state·nonce 는 서명된 짧은 쿠키에)
//   GET  /auth/nuni/callback             → id_token 검증 → moa 사용자 찾기/만들기 → moa_session 쿠키(기존과 같음)
//   POST /api/auth/logout                → moa 세션 삭제 + 누니 ID 로그아웃 주소 반환
//   POST /api/auth/emergency             → 비상 로그인(MOA_EMERGENCY_LOGIN_SECRET 이 있을 때만, 기본 꺼짐) — 관리자 계정으로
// 가입 규칙: users.nuni_sub(누니 회원 ID)로만 사용자를 찾는다.
//   MOA_ADMIN_NUNI_SUB 와 같은 sub → 관리자(admin) 계정 생성. 그 밖의 사람은 moa_service.signup_mode 를 따른다:
//   private(기본) = 거절, invite = 관리자가 발급한 초대 코드가 있어야, public = 누구나 빈 계정 생성.
import crypto from 'node:crypto';
import {createNuniClient,nuniConfig,nuniConfigured} from './nuni-id.mjs';

const UUID_RE=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const b64u=b=>Buffer.from(b).toString('base64url');
export const nuniEmail=sub=>`${sub}@nuni-id.invalid`; // users.email 은 NOT NULL·UNIQUE 라 자리만 채움(실제 메일 아님)
export const NO_PASSWORD='!nuni-id'; // bcrypt 해시가 아님 → 어떤 비밀번호로도 맞지 않음

export function signBlob(obj,secret){const p=b64u(JSON.stringify(obj));return p+'.'+crypto.createHmac('sha256',secret).update('moa-oidc:'+p).digest('base64url');}
export function readBlob(v,secret){const [p,s,...rest]=String(v||'').split('.');if(!p||!s||rest.length)return null;const want=crypto.createHmac('sha256',secret).update('moa-oidc:'+p).digest('base64url');const a=Buffer.from(s),b=Buffer.from(want);if(a.length!==b.length||!crypto.timingSafeEqual(a,b))return null;try{const o=JSON.parse(Buffer.from(p,'base64url').toString('utf8'));return o&&o.exp>Date.now()?o:null;}catch{return null;}}
export function getCookie(req,name){const m=(req.headers.cookie||'').match(new RegExp('(?:^|;\\s*)'+name+'=([^;]+)'));return m?m[1]:null;}

// 누가 로그인/가입할 수 있는지 — DB 트랜잭션 안에서 호출
export async function provision({sub,nickname,invite},{one,c,hash,adminSub}){
 if(!UUID_RE.test(sub||''))throw Object.assign(Error('sub'),{code:'bad_sub'});
 const found=await one('SELECT id FROM users WHERE nuni_sub=$1',[sub],c);
 if(found){if(nickname)await one('UPDATE users SET display_name=$2 WHERE id=$1 RETURNING id',[found.id,nickname],c);return found.id;}
 const isAdmin=!!adminSub&&sub===adminSub;
 if(!isAdmin){const s=await one('SELECT signup_mode FROM moa_service FOR UPDATE',[],c);const mode=s?.signup_mode||'private';
  if(mode==='private')throw Object.assign(Error('closed'),{code:'signup_closed'});
  if(mode==='invite'&&!(invite&&await one('DELETE FROM moa_invites WHERE token_hash=$1 AND expires_at>now() RETURNING token_hash',[hash(String(invite).slice(0,200))],c)))throw Object.assign(Error('invite'),{code:'invite_required'});}
 const u=await one('INSERT INTO users(email,password_hash,display_name,role,nuni_sub) VALUES($1,$2,$3,$4,$5) RETURNING id',[nuniEmail(sub),NO_PASSWORD,nickname||'누니 회원',isAdmin?'admin':'user',sub],c);
 return u.id;
}

export function nuniAuth(d){
 const env=d.env||process.env,cfg=nuniConfig(env),configured=nuniConfigured(env),client=d.client||createNuniClient(cfg);
 const SECURE=d.SECURE,sec=SECURE?'; Secure':'';
 const flowCookie=(v,age)=>`moa_oidc=${v}; Path=/auth/nuni; HttpOnly; SameSite=Lax; Max-Age=${age}${sec}`;
 const idtCookie=(v,age)=>`moa_idt=${v}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${age}${sec}`;
 const reloginCookie=(v,age)=>`moa_relogin=${v}; Path=/auth/nuni; HttpOnly; SameSite=Lax; Max-Age=${age}${sec}`;
 const emergencySecret=String(env.MOA_EMERGENCY_LOGIN_SECRET||'');
 const emergencyOn=emergencySecret.length>=24;
 const fail=(res,code)=>d.redirect(res,'/login?error='+encodeURIComponent(code));
 return {
  configured,emergencyOn,
  async handle(req,res,url){
   const p=url.pathname;
   if(p==='/auth/nuni/login'&&req.method==='GET'){
    if(!configured)return fail(res,'not_configured');
    d.rate('nuni-login:'+req.socket.remoteAddress,30,60000);
    const state=b64u(crypto.randomBytes(24)),nonce=b64u(crypto.randomBytes(24)),verifier=b64u(crypto.randomBytes(48));
    const invite=d.text(url.searchParams.get('invite')||'',200)||null;
    const forceLogin=getCookie(req,'moa_relogin')==='1';
    let to;try{to=await client.authorizeUrl({state,nonce,verifier,forceLogin});}catch{return fail(res,'nuni_unavailable');}
    res.setHeader('Set-Cookie',[flowCookie(signBlob({state,nonce,verifier,invite,exp:Date.now()+600000},d.SECRET),600),reloginCookie('',0)]);
    return d.redirect(res,to);
   }
   if(p==='/auth/nuni/callback'&&req.method==='GET'){
    const flow=readBlob(getCookie(req,'moa_oidc'),d.SECRET);res.setHeader('Set-Cookie',flowCookie('',0));
    if(url.searchParams.get('error'))return fail(res,url.searchParams.get('error')==='access_denied'?'access_denied':'nuni_error');
    const code=url.searchParams.get('code'),state=url.searchParams.get('state')||'';
    if(!flow||!code||!d.equal(state,flow.state))return fail(res,'state');
    let claims;try{claims=await client.exchange({code,verifier:flow.verifier,nonce:flow.nonce});}catch(e){console.error('nuni-id exchange failed',e.message,e.detail||'');return fail(res,'token');}
    let id;try{id=await d.tx(async c=>{await d.q('SELECT pg_advisory_xact_lock(611267020)',[],c);return provision({sub:claims.sub,nickname:claims.nickname,invite:flow.invite},{one:d.one,c,hash:d.hash,adminSub:String(env.MOA_ADMIN_NUNI_SUB||'').trim().toLowerCase()});});}
    catch(e){if(e.code)return fail(res,e.code);throw e;}
    res.setHeader('Set-Cookie',[flowCookie('',0),d.sessionCookie(d.session(id,d.SECRET),30*86400),idtCookie(claims.idToken,30*86400)]);
    return d.redirect(res,'/memos');
   }
   return false;
  },
  async logout(req,res){
   const hint=getCookie(req,'moa_idt');let to='/login';
   if(configured&&cfg.logoutSso){try{to=(await client.endSessionUrl(hint))||'/login';}catch{to='/login';}}
   res.setHeader('Set-Cookie',[d.sessionCookie('',0),idtCookie('',0),reloginCookie('1',30*86400)]);
   return d.send(res,200,{ok:true,redirect:to});
  },
  async emergency(req,res){
   if(!emergencyOn)throw d.err(404,'찾을 수 없습니다');
   d.rate('emergency:'+req.socket.remoteAddress,5,600000);
   const b=await d.body(req);if(!d.equal(String(b.secret||''),emergencySecret))throw d.err(401,'비상 로그인 실패');
   const u=await d.one("SELECT id FROM users WHERE role='admin' ORDER BY created_at LIMIT 1");if(!u)throw d.err(409,'관리자 계정이 아직 없습니다');
   console.warn('moa emergency login used');
   res.setHeader('Set-Cookie',d.sessionCookie(d.session(u.id,d.SECRET),12*3600));return d.send(res,200,{ok:true});
  }
 };
}
