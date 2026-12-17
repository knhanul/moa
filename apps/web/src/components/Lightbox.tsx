import React, { useEffect } from 'react';
import { ChevronLeft, ChevronRight, Download, ExternalLink, X } from 'lucide-react';

export interface LightboxItem {
  id: string;
  url: string;
  filename: string;
  memoId?: string;
}

interface LightboxProps {
  items: LightboxItem[];
  index: number;
  onClose: () => void;
  onChangeIndex: (index: number) => void;
  onOpenMemo?: (memoId: string) => void;
}

export function Lightbox({ items, index, onClose, onChangeIndex, onOpenMemo }: LightboxProps) {
  const current = items[index];

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
      else if (e.key === 'ArrowLeft' && items.length > 1) {
        onChangeIndex((index - 1 + items.length) % items.length);
      } else if (e.key === 'ArrowRight' && items.length > 1) {
        onChangeIndex((index + 1) % items.length);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [index, items.length, onChangeIndex, onClose]);

  if (!current) return null;

  return (
    <div className="moa-lightbox" role="dialog" aria-modal="true" aria-label="이미지 확대 보기" onClick={onClose}>
      <div className="moa-lightbox-bar" onClick={(e) => e.stopPropagation()}>
        <span className="moa-lightbox-title">
          {current.filename} ({index + 1} / {items.length})
        </span>
        <div className="moa-lightbox-actions">
          {current.memoId && onOpenMemo && (
            <button
              type="button"
              onClick={() => {
                onOpenMemo(current.memoId!);
                onClose();
              }}
              aria-label="원문 메모 열기"
            >
              <ExternalLink size={16} />
              <span>원문 열기</span>
            </button>
          )}
          <a href={`${current.url}?download=true`} download={current.filename} className="moa-lightbox-link" aria-label="다운로드">
            <Download size={16} />
            <span>다운로드</span>
          </a>
          <button type="button" onClick={onClose} aria-label="닫기">
            <X size={18} />
          </button>
        </div>
      </div>

      <div className="moa-lightbox-stage" onClick={(e) => e.stopPropagation()}>
        {items.length > 1 && (
          <button
            type="button"
            className="moa-lightbox-nav prev"
            aria-label="이전 이미지"
            onClick={() => onChangeIndex((index - 1 + items.length) % items.length)}
          >
            <ChevronLeft size={28} />
          </button>
        )}
        <img src={current.url} alt={current.filename} className="moa-lightbox-img" />
        {items.length > 1 && (
          <button
            type="button"
            className="moa-lightbox-nav next"
            aria-label="다음 이미지"
            onClick={() => onChangeIndex((index + 1) % items.length)}
          >
            <ChevronRight size={28} />
          </button>
        )}
      </div>
    </div>
  );
}
