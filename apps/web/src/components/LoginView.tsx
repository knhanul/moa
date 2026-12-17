import React, { useState } from 'react';
import { Lock } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import type { CapabilitiesDTO, UserDTO } from '@nuni-moa/core';

interface LoginViewProps {
  onSuccess: (user: UserDTO, csrfToken: string, capabilities: CapabilitiesDTO) => void;
  /** 누니 ID(카카오) 로그인 사용 가능 여부 */
  nuniLoginAvailable?: boolean;
  /** 카카오 로그인에서 돌아왔을 때의 오류 문구 */
  initialError?: string | null;
}

export function KakaoSymbol({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" aria-hidden="true" focusable="false">
      <path
        fill="currentColor"
        d="M12 3C6.48 3 2 6.48 2 10.78c0 2.78 1.86 5.22 4.66 6.6l-.95 3.48c-.08.3.26.55.52.38l4.15-2.74c.53.06 1.07.1 1.62.1 5.52 0 10-3.48 10-7.82S17.52 3 12 3z"
      />
    </svg>
  );
}

export function LoginView({ onSuccess, nuniLoginAvailable = false, initialError = null }: LoginViewProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(initialError);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!username.trim() || !password) {
      setError('아이디와 비밀번호를 입력해 주세요.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await api.login(username.trim(), password);
      onSuccess(res.user, res.csrfToken, res.capabilities);
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('로그인 중 오류가 발생했습니다.');
      }
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="moa-login-page">
      <div className="moa-login-card">
        <div className="moa-login-brand">
          <img src="/nuni_icon_orange.svg" alt="" width={42} height={42} />
          <div>
            <h1>누니 모아</h1>
            <p>개인 메모 및 자료 보관함</p>
          </div>
        </div>

        {nuniLoginAvailable && (
          <>
            <a href="/auth/nuni/login" className="moa-btn-kakao moa-login-kakao" aria-label="카카오로 로그인 (누니 ID)">
              <KakaoSymbol />
              <span>카카오로 로그인</span>
            </a>
            <div className="moa-login-divider" role="separator">
              <span>또는 아이디로 로그인</span>
            </div>
          </>
        )}

        <form onSubmit={handleSubmit} className="moa-login-form">
          <label className="moa-field">
            <span>아이디</span>
            <input
              type="text"
              autoComplete="username"
              autoFocus={!nuniLoginAvailable}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="아이디 입력"
              disabled={loading}
            />
          </label>
          <label className="moa-field">
            <span>비밀번호</span>
            <input
              type="password"
              autoComplete="current-password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="비밀번호 입력"
              disabled={loading}
            />
          </label>
          {error && (
            <div className="moa-alert-error" role="alert">
              {error}
            </div>
          )}
          <button type="submit" className="moa-btn-primary moa-login-submit" disabled={loading}>
            <Lock size={16} />
            <span>{loading ? '로그인 중…' : '로그인'}</span>
          </button>
        </form>

        <p className="moa-login-note">
          {nuniLoginAvailable
            ? '카카오 로그인은 누니 ID(id.nuni.co.kr)로 연결돼요. 처음 로그인하면 새 계정이 만들어져요.'
            : <>비공개 개인 인스턴스입니다. 계정은 서버 CLI(<code>npm run user:create</code>)로 생성합니다.</>}
        </p>
      </div>
    </main>
  );
}
