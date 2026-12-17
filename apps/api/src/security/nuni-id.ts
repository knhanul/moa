/**
 * 누니 ID(id.nuni.co.kr) OIDC 클라이언트 — 카카오 로그인은 누니 ID 가 맡는다.
 * Authorization Code + PKCE(S256) + state + nonce. id_token(RS256)은 JWKS 로 검증한다.
 * 토큰·시크릿은 로그에 남기지 않는다. (rent.nuni.co.kr 의 nuni_auth.py 와 같은 방식)
 */
import crypto from 'node:crypto';

export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
/** argon2 해시 형식이 아니므로 어떤 비밀번호도 맞지 않는다 (누니 ID 전용 계정). */
export const NO_PASSWORD = '!nuni-id';

export interface NuniIdConfig {
  issuer: string;
  clientId: string;
  clientSecret: string;
  redirectUri: string;
  postLogoutUri: string;
  brand: string;
  idpHint: string;
  logoutSso: boolean;
}

export function isNuniConfigured(c: NuniIdConfig): boolean {
  return Boolean(c.issuer && c.clientId && c.clientSecret && c.redirectUri);
}

export class NuniError extends Error {
  constructor(
    public readonly code: string,
    public readonly detail = '',
  ) {
    super(code);
  }
}

export interface HttpResult {
  status: number;
  json: Record<string, unknown>;
}
export type HttpFn = (
  url: string,
  init?: { method?: 'GET' | 'POST'; body?: string; headers?: Record<string, string> },
) => Promise<HttpResult>;

export const defaultHttp: HttpFn = async (url, init) => {
  try {
    const res = await fetch(url, {
      method: init?.method ?? 'GET',
      body: init?.body,
      headers: init?.headers,
      redirect: 'error',
      signal: AbortSignal.timeout(10_000),
    });
    const text = await res.text();
    let json: Record<string, unknown> = {};
    try {
      json = text ? (JSON.parse(text) as Record<string, unknown>) : {};
    } catch {
      json = {};
    }
    return { status: res.status, json };
  } catch (err) {
    throw new NuniError('nuni_unavailable', (err as Error)?.name ?? 'fetch');
  }
};

export const b64u = (b: Buffer) => b.toString('base64url');

export function pkceChallenge(verifier: string): string {
  return b64u(crypto.createHash('sha256').update(verifier).digest());
}

// ── 흐름 쿠키(서명) — 키는 클라이언트 시크릿에서 파생 ──
export interface FlowState {
  state: string;
  nonce: string;
  verifier: string;
  mode: 'login' | 'link';
  uid?: string; // link 모드: 연결을 시작한 모아 사용자
  exp: number; // epoch seconds
}

function flowKey(c: NuniIdConfig) {
  return crypto.createHash('sha256').update('moa-oidc-flow:' + c.clientSecret).digest();
}
export function signFlow(flow: FlowState, c: NuniIdConfig): string {
  const p = b64u(Buffer.from(JSON.stringify(flow)));
  const s = b64u(crypto.createHmac('sha256', flowKey(c)).update('flow:' + p).digest());
  return p + '.' + s;
}
export function readFlow(v: string | undefined, c: NuniIdConfig): FlowState | null {
  try {
    const [p, s, extra] = String(v ?? '').split('.');
    if (!p || !s || extra !== undefined) return null;
    const expect = b64u(crypto.createHmac('sha256', flowKey(c)).update('flow:' + p).digest());
    const a = Buffer.from(s);
    const b = Buffer.from(expect);
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
    const o = JSON.parse(Buffer.from(p, 'base64url').toString('utf8')) as FlowState;
    if (typeof o.exp !== 'number' || o.exp <= Date.now() / 1000) return null;
    if (!o.state || !o.nonce || !o.verifier || (o.mode !== 'login' && o.mode !== 'link')) return null;
    return o;
  } catch {
    return null;
  }
}

export interface NuniClaims {
  sub: string;
  nickname: string | null;
  idToken: string;
}

interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  end_session_endpoint?: string;
  revocation_endpoint?: string;
}

export class NuniIdClient {
  private disc: Discovery | null = null;
  private discAt = 0;
  private keys = new Map<string, crypto.KeyObject>();
  private keysAt = 0;

  constructor(
    public readonly cfg: NuniIdConfig,
    private readonly http: HttpFn = defaultHttp,
    private readonly now: () => number = () => Date.now() / 1000,
  ) {}

  get configured() {
    return isNuniConfigured(this.cfg);
  }

  async discovery(): Promise<Discovery> {
    if (this.disc && this.now() - this.discAt < 3600) return this.disc;
    const { status, json } = await this.http(this.cfg.issuer + '/.well-known/openid-configuration');
    const d = json as unknown as Discovery;
    if (status !== 200 || !d.authorization_endpoint || !d.token_endpoint || !d.jwks_uri || d.issuer !== this.cfg.issuer) {
      throw new NuniError('nuni_unavailable', 'discovery');
    }
    this.disc = d;
    this.discAt = this.now();
    return d;
  }

  private async keyFor(kid: string | undefined): Promise<crypto.KeyObject | null> {
    const pick = () => (kid ? this.keys.get(kid) : this.keys.size === 1 ? [...this.keys.values()][0] : undefined) ?? null;
    let k = pick();
    if (k && this.now() - this.keysAt < 3600) return k;
    // 키가 없거나 오래됐으면 다시 받는다 (키 교체 대응, 너무 잦은 조회는 막음)
    if (this.now() - this.keysAt > 30) {
      const d = await this.discovery();
      const { status, json } = await this.http(d.jwks_uri);
      const list = Array.isArray(json.keys) ? (json.keys as Record<string, unknown>[]) : [];
      if (status === 200) {
        const next = new Map<string, crypto.KeyObject>();
        for (const jwk of list) {
          if (jwk.kty !== 'RSA' || (jwk.use && jwk.use !== 'sig')) continue;
          try {
            next.set(String(jwk.kid ?? ''), crypto.createPublicKey({ key: jwk as crypto.JsonWebKey, format: 'jwk' }));
          } catch {
            /* skip */
          }
        }
        this.keys = next;
        this.keysAt = this.now();
      }
      k = pick();
    }
    return k;
  }

  async verifyIdToken(idToken: string, nonce: string, accessToken?: string): Promise<NuniClaims> {
    const c = this.cfg;
    const parts = idToken.split('.');
    if (parts.length !== 3) throw new NuniError('token', 'malformed');
    let h: Record<string, unknown>;
    let p: Record<string, unknown>;
    try {
      h = JSON.parse(Buffer.from(parts[0]!, 'base64url').toString('utf8'));
      p = JSON.parse(Buffer.from(parts[1]!, 'base64url').toString('utf8'));
    } catch {
      throw new NuniError('token', 'malformed');
    }
    if (h.alg !== 'RS256') throw new NuniError('token', 'alg');
    const key = await this.keyFor(typeof h.kid === 'string' ? h.kid : undefined);
    if (!key) throw new NuniError('token', 'kid');
    const ok = crypto.verify(
      'RSA-SHA256',
      Buffer.from(parts[0] + '.' + parts[1]),
      key,
      Buffer.from(parts[2]!, 'base64url'),
    );
    if (!ok) throw new NuniError('token', 'signature');
    const now = this.now();
    if (p.iss !== c.issuer) throw new NuniError('token', 'iss');
    const aud = Array.isArray(p.aud) ? p.aud : [p.aud];
    if (!aud.includes(c.clientId) || (aud.length > 1 && p.azp !== c.clientId)) throw new NuniError('token', 'aud');
    if (typeof p.exp !== 'number' || p.exp + 60 < now) throw new NuniError('token', 'expired');
    if (typeof p.iat === 'number' && p.iat - 60 > now) throw new NuniError('token', 'iat');
    if (!p.nonce || p.nonce !== nonce) throw new NuniError('token', 'nonce');
    const sub = String(p.sub ?? '').toLowerCase();
    if (!UUID_RE.test(sub)) throw new NuniError('token', 'sub');
    if (p.brand_id !== c.brand) throw new NuniError('brand', String(p.brand_id ?? ''));
    if (accessToken && typeof p.at_hash === 'string') {
      const atHash = b64u(crypto.createHash('sha256').update(accessToken).digest().subarray(0, 16));
      if (p.at_hash !== atHash) throw new NuniError('token', 'at_hash');
    }
    let nickname: string | null = null;
    for (const k of ['nickname', 'preferred_username']) {
      const v = p[k];
      if (typeof v === 'string' && v.trim()) {
        nickname = v.trim().slice(0, 40);
        break;
      }
    }
    return { sub, nickname, idToken };
  }

  async authorizeUrl(state: string, nonce: string, verifier: string, opts?: { forceLogin?: boolean }): Promise<string> {
    const c = this.cfg;
    const q = new URLSearchParams({
      response_type: 'code',
      client_id: c.clientId,
      redirect_uri: c.redirectUri,
      scope: 'openid',
      state,
      nonce,
      code_challenge: pkceChallenge(verifier),
      code_challenge_method: 'S256',
    });
    if (c.idpHint) q.set('idp_hint', c.idpHint);
    if (opts?.forceLogin) q.set('prompt', 'login');
    return (await this.discovery()).authorization_endpoint + '?' + q.toString();
  }

  private basicAuth() {
    const c = this.cfg;
    return 'Basic ' + Buffer.from(encodeURIComponent(c.clientId) + ':' + encodeURIComponent(c.clientSecret)).toString('base64');
  }

  async exchange(code: string, verifier: string, nonce: string): Promise<NuniClaims> {
    const c = this.cfg;
    const d = await this.discovery();
    const headers = { 'Content-Type': 'application/x-www-form-urlencoded', Authorization: this.basicAuth() };
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code,
      redirect_uri: c.redirectUri,
      code_verifier: verifier,
    }).toString();
    const { status, json: t } = await this.http(d.token_endpoint, { method: 'POST', body, headers });
    if (status !== 200 || typeof t.id_token !== 'string') {
      throw new NuniError('token', 'HTTP ' + status + ' ' + String(t.error ?? '').slice(0, 40));
    }
    const claims = await this.verifyIdToken(t.id_token, nonce, typeof t.access_token === 'string' ? t.access_token : undefined);
    if (typeof t.refresh_token === 'string') {
      // refresh token 은 쓰지 않으므로 바로 폐기한다.
      const revokeUrl = d.revocation_endpoint || c.issuer + '/oauth/revoke';
      await this.http(revokeUrl, {
        method: 'POST',
        headers,
        body: new URLSearchParams({ token: t.refresh_token, token_type_hint: 'refresh_token' }).toString(),
      }).catch(() => undefined);
    }
    return claims;
  }

  async endSessionUrl(idTokenHint: string | null): Promise<string | null> {
    const d = await this.discovery();
    if (!d.end_session_endpoint) return null;
    const q = new URLSearchParams({ client_id: this.cfg.clientId, post_logout_redirect_uri: this.cfg.postLogoutUri });
    if (idTokenHint) q.set('id_token_hint', idTokenHint);
    return d.end_session_endpoint + '?' + q.toString();
  }
}
