import React, { useEffect, useRef, useState } from 'react';
import { ExternalLink, Send, X } from 'lucide-react';
import { isImageMime, type AttachmentDTO, type MemoDTO, type PortalStatusDTO, type PortalTransferDTO } from '@nuni-moa/core';
import { api } from '../lib/api';
import { formatBytes } from '../lib/highlight';

const MAX_FILE_BYTES = 30 * 1024 * 1024;
const POLL_MS = 1000;

interface PortalPublishProps {
  memo: MemoDTO;
  onOpenSettings: () => void;
  onClose: () => void;
}

const message = (err: unknown, fallback: string) => (err instanceof Error ? err.message : fallback);

export function PortalPublish({ memo, onOpenSettings, onClose }: PortalPublishProps) {
  const [status, setStatus] = useState<PortalStatusDTO | null>(null);
  const [previous, setPrevious] = useState<PortalTransferDTO | null>(null);
  const [current, setCurrent] = useState<PortalTransferDTO | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const topicTags = memo.tags.map((t) => t.fullPath).filter((t) => !t.includes('/'));
  const [title, setTitle] = useState(memo.title.slice(0, 150));
  const [tags, setTags] = useState<string[]>([]);
  const [fileIds, setFileIds] = useState<string[]>(() => memo.attachments.filter((a) => a.sizeBytes <= MAX_FILE_BYTES).map((a) => a.id));
  const [coverId, setCoverId] = useState('');
  // 응답을 받지 못해 다시 눌러도 같은 전송으로 이어지게 화면을 여는 동안 같은 ID 를 쓴다
  const idRef = useRef(crypto.randomUUID());
  // 확인한 내용과 보내는 내용이 같아야 하므로 처음 연 메모의 버전을 쓴다
  const [revision] = useState(memo.revision);

  useEffect(() => {
    let active = true;
    Promise.all([api.portalStatus(), api.portalTransfers(memo.id)])
      .then(([s, list]) => {
        if (!active) return;
        const last = list.items[0] ?? null;
        setStatus(s);
        // 끝나지 않은 전송이 있으면 새 초안을 만들기 전에 그것부터 보여 준다
        if (last && ['sending', 'incomplete', 'failed'].includes(last.status)) setCurrent(last);
        else setPrevious(last);
      })
      .catch((err) => active && setError(message(err, '게시 상태를 불러오지 못했습니다.')));
    return () => {
      active = false;
    };
  }, [memo.id]);

  const sendingId = current?.status === 'sending' ? current.id : null;
  useEffect(() => {
    if (!sendingId) return;
    let active = true;
    let timer = 0;
    const poll = async () => {
      try {
        const next = await api.portalTransfer(sendingId);
        if (!active) return;
        setError(null);
        setCurrent(next);
      } catch (err) {
        if (active) setError(message(err, '진행 상태를 확인하지 못했습니다.'));
      }
      if (active) timer = window.setTimeout(() => void poll(), POLL_MS);
    };
    timer = window.setTimeout(() => void poll(), POLL_MS);
    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [sendingId]);

  const run = async (action: () => Promise<PortalTransferDTO>) => {
    setBusy(true);
    setError(null);
    try {
      setCurrent(await action());
    } catch (err) {
      setError(message(err, '보내지 못했습니다.'));
    } finally {
      setBusy(false);
    }
  };

  const toggle = (list: string[], v: string) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  const images = memo.attachments.filter((a) => isImageMime(a.mimeType) && fileIds.includes(a.id));

  const startNew = () => {
    idRef.current = crypto.randomUUID();
    setPrevious(current);
    setCurrent(null);
    setError(null);
  };

  const fileRow = (a: AttachmentDTO) => {
    const tooLarge = a.sizeBytes > MAX_FILE_BYTES;
    return (
      <li key={a.id}>
        <label className="moa-inline-check">
          <input
            type="checkbox"
            checked={fileIds.includes(a.id)}
            disabled={tooLarge}
            onChange={() => {
              setFileIds((prev) => toggle(prev, a.id));
              if (coverId === a.id) setCoverId('');
            }}
          />
          <span>{a.originalFilename}</span>
        </label>
        <span className="moa-muted">{tooLarge ? '30MB를 넘어 보낼 수 없습니다' : formatBytes(a.sizeBytes)}</span>
      </li>
    );
  };

  const form = (
    <form
      className="moa-portal-form"
      onSubmit={(e) => {
        e.preventDefault();
        void run(() =>
          api.portalPublish(memo.id, { id: idRef.current, revision, title: title.trim(), tags, attachmentIds: fileIds, coverId: coverId || null }),
        );
      }}
    >
      <p className="moa-muted">
        포탈에 비공개 초안을 만듭니다. 공개는 포탈에서 확인한 뒤에 합니다. 보낸 뒤 이 메모를 고치거나 지워도 포탈 글은 바뀌지 않습니다.
      </p>
      {previous && (
        <p className="moa-banner-info">
          <span>{new Date(previous.createdAt).toLocaleString('ko-KR')}에 보낸 적이 있습니다. 다시 보내면 새 초안이 생깁니다.</span>
          {previous.editUrl && (
            <a href={previous.editUrl} target="_blank" rel="noopener noreferrer">보낸 글 보기</a>
          )}
        </p>
      )}
      <label className="moa-portal-field">
        <span>제목</span>
        <input type="text" value={title} maxLength={150} required onChange={(e) => setTitle(e.target.value)} />
      </label>
      {topicTags.length > 0 && (
        <fieldset>
          <legend>태그</legend>
          <div className="moa-row-gap">
            {topicTags.map((t) => (
              <label key={t} className="moa-inline-check">
                <input type="checkbox" checked={tags.includes(t)} onChange={() => setTags((prev) => toggle(prev, t))} />
                <span>#{t}</span>
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {memo.attachments.length > 0 && (
        <fieldset>
          <legend>사진과 파일</legend>
          <ul className="moa-portal-files">{memo.attachments.map(fileRow)}</ul>
        </fieldset>
      )}
      {images.length > 0 && (
        <label className="moa-portal-field">
          <span>대표 이미지</span>
          <select value={coverId} onChange={(e) => setCoverId(e.target.value)}>
            <option value="">없음</option>
            {images.map((a) => <option key={a.id} value={a.id}>{a.originalFilename}</option>)}
          </select>
        </label>
      )}
      <p className="moa-muted">폴더 이름과 본문의 해시태그, 사진의 위치 정보는 포탈에 남지 않습니다.</p>
      <button type="submit" className="moa-btn-primary" disabled={busy || !title.trim()}>
        <Send size={14} /> 초안 만들기
      </button>
    </form>
  );

  const left = current?.files.filter((f) => f.state === 'waiting' || f.state === 'failed') ?? [];
  const received = current?.files.filter((f) => f.state === 'received').length ?? 0;
  const result = current && (
    <div className="moa-portal-form" role="status">
      <strong>
        {current.status === 'sending' && '포탈에 보내는 중입니다'}
        {current.status === 'ready' && '포탈에 초안을 만들었습니다'}
        {current.status === 'incomplete' && `초안은 만들었지만 파일 ${left.length}개를 보내지 못했습니다`}
        {(current.status === 'failed' || current.status === 'closed') && '포탈에 보내지 못했습니다'}
      </strong>
      {current.status === 'sending' && current.files.length > 0 && <p className="moa-muted">파일 {current.files.length}개 중 {received}개를 보냈습니다. 창을 닫아도 계속 보냅니다.</p>}
      {current.message && <p>{current.message}</p>}
      {current.status === 'incomplete' && (
        <>
          <ul className="moa-portal-files">
            {left.map((f) => (
              <li key={f.id}><span>{f.filename}</span><span className="moa-muted">{f.error ?? '아직 보내지 못했습니다.'}</span></li>
            ))}
          </ul>
          <p className="moa-muted">다시 보내거나, 포탈에서 그 파일을 빼고 진행할 수 있습니다.</p>
        </>
      )}
      {current.status === 'ready' && current.notes.length > 0 && (
        <ul className="moa-muted">{current.notes.map((n) => <li key={n}>{n}</li>)}</ul>
      )}
      <div className="moa-row-gap">
        {current.editUrl && current.status !== 'sending' && current.status !== 'closed' && (
          <a className="moa-btn-primary" href={current.editUrl} target="_blank" rel="noopener noreferrer">
            <ExternalLink size={14} /> 포탈에서 확인하기
          </a>
        )}
        {(current.status === 'incomplete' || current.status === 'failed') && (
          <button type="button" className="moa-btn-secondary" disabled={busy} onClick={() => void run(() => api.portalResume(current.id))}>
            이어서 보내기
          </button>
        )}
        {current.status !== 'sending' && (
          <button type="button" className="moa-btn-secondary" onClick={startNew}>새로 보내기</button>
        )}
      </div>
    </div>
  );

  return (
    <div className="moa-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div
        className="moa-modal-card"
        role="dialog"
        aria-modal="true"
        aria-label="누니 포탈에 게시"
        onKeyDown={(e) => e.key === 'Escape' && onClose()}
      >
        <div className="moa-modal-head">
          <h2>누니 포탈에 게시</h2>
          <button type="button" className="moa-icon-btn" autoFocus onClick={onClose} aria-label="닫기">
            <X size={18} />
          </button>
        </div>
        <div className="moa-modal-body">
          {error && <p className="moa-version-error" role="alert">{error}</p>}
          {!status && !error && <p>불러오는 중…</p>}
          {status && !status.connected && !current && (
            <div className="moa-portal-form">
              <p>누니 포탈을 먼저 연결해 주세요.</p>
              <button type="button" className="moa-btn-primary" onClick={onOpenSettings}>설정에서 연결하기</button>
            </div>
          )}
          {result ?? (status?.connected && form)}
        </div>
      </div>
    </div>
  );
}
