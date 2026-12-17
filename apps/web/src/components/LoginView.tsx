import React, { useState } from 'react';
import { Lock } from 'lucide-react';
import { api, ApiError } from '../lib/api';
import type { CapabilitiesDTO, UserDTO } from '@nuni-moa/core';

interface LoginViewProps {
  onSuccess: (user: UserDTO, csrfToken: string, capabilities: CapabilitiesDTO) => void;
}

export function LoginView({ onSuccess }: LoginViewProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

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
          <img src="/icon.svg" alt="" width={40} height={40} />
          <div>
            <h1>누니 모아</h1>
            <p>개인 메모 및 자료 보관함</p>
          </div>
        </div>

        <form onSubmit={handleSubmit} className="moa-login-form">
          <label className="moa-field">
            <span>아이디</span>
            <input
              type="text"
              autoComplete="username"
              autoFocus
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
          비공개 개인 인스턴스입니다. 계정은 서버 CLI(<code>npm run user:create</code>)로 생성합니다.
        </p>
      </div>
    </main>
  );
}
