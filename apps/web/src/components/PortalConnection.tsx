import React, { useEffect, useState } from 'react';
import type { PortalStatusDTO } from '@nuni-moa/core';
import { api } from '../lib/api';

interface PortalConnectionProps {
  onNotify: (msg: string, isError?: boolean) => void;
}

export function PortalConnection({ onNotify }: PortalConnectionProps) {
  const [status, setStatus] = useState<PortalStatusDTO | null>(null);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .portalStatus()
      .then(setStatus)
      .catch(() => setError('연결 상태를 불러오지 못했습니다.'));
  }, []);

  const connect = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!key.trim()) return;
    setBusy(true);
    setError(null);
    try {
      setStatus(await api.portalConnect(key.trim()));
      setKey('');
      onNotify('누니 포탈을 연결했습니다.');
    } catch (err) {
      setError(err instanceof Error ? err.message : '연결하지 못했습니다.');
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    if (!window.confirm('누니 포탈 연결을 끊을까요?\n이미 보낸 글은 포탈에 그대로 남습니다.')) return;
    setBusy(true);
    try {
      await api.portalDisconnect();
      setStatus(await api.portalStatus());
      onNotify('누니 포탈 연결을 끊었습니다.');
    } catch (err) {
      onNotify(err instanceof Error ? err.message : '연결을 끊지 못했습니다.', true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="moa-settings-section">
      <h3>누니 포탈에 게시</h3>
      {status?.connected ? (
        <>
          <p className="moa-muted">
            {status.nickname ? `${status.nickname} 계정으로 연결되어 있습니다.` : '연결되어 있습니다.'} 메모의 더보기 메뉴에서 게시할 수 있습니다.
          </p>
          <div className="moa-row-gap">
            <button type="button" className="moa-btn-secondary-sm" disabled={busy} onClick={() => void disconnect()}>
              연결 끊기
            </button>
          </div>
        </>
      ) : (
        <>
          <p className="moa-muted">포탈의 관리 화면에서 모아 연결을 열고, 만든 연결 키를 붙여 넣으세요.</p>
          <form className="moa-row-gap" onSubmit={connect}>
            <input
              type="password"
              autoComplete="off"
              className="moa-portal-key"
              value={key}
              onChange={(e) => setKey(e.target.value)}
              aria-label="포탈 연결 키"
              placeholder="nuni_portal_…"
            />
            <button type="submit" className="moa-btn-primary" disabled={busy || !key.trim()}>
              {busy ? '확인 중…' : '연결'}
            </button>
          </form>
        </>
      )}
      {error && <p className="moa-version-error" role="alert">{error}</p>}
    </section>
  );
}
