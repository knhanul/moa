import React, { useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderOpen,
  MoreHorizontal,
  Star,
} from 'lucide-react';
import type { TagNode } from '@nuni-moa/core';
import { TAG_DRAG_TYPE } from '../lib/tags';

interface TagTreeProps {
  nodes: TagNode[];
  selectedTagId: string | null;
  expandedIds: Set<string>;
  onToggleExpand: (tagId: string) => void;
  onSelectTag: (tagId: string) => void;
  onAction: (
    action: 'create_child' | 'rename' | 'move' | 'merge' | 'bulk_change_memos' | 'favorite' | 'delete',
    node: TagNode,
  ) => void;
  onDropMemo: (memoId: string, targetTagId: string, move: boolean) => void;
  onDropTag: (sourceTagId: string, targetTagId: string) => void;
}

export function TagTree({
  nodes,
  selectedTagId,
  expandedIds,
  onToggleExpand,
  onSelectTag,
  onAction,
  onDropMemo,
  onDropTag,
}: TagTreeProps) {
  const [menuTagId, setMenuTagId] = useState<string | null>(null);
  const [dragOverId, setDragOverId] = useState<string | null>(null);

  const renderNode = (node: TagNode, depth: number) => {
    const hasChildren = node.children.length > 0;
    const isExpanded = expandedIds.has(node.id);
    const isSelected = selectedTagId === node.id;
    const isDragOver = dragOverId === node.id;

    return (
      <li key={node.id} className="moa-tree-li">
        <div
          className={`moa-tree-row ${isSelected ? 'active' : ''} ${isDragOver ? 'drag-over' : ''}`}
          style={{ paddingLeft: `${8 + depth * 14}px` }}
          draggable
          onDragStart={(e) => {
            e.dataTransfer.setData(TAG_DRAG_TYPE, node.id);
            e.dataTransfer.effectAllowed = 'copyMove';
          }}
          onDragOver={(e) => {
            if (
              e.dataTransfer.types.includes('application/x-moa-memo') ||
              e.dataTransfer.types.includes(TAG_DRAG_TYPE)
            ) {
              e.preventDefault();
              if (e.dataTransfer.types.includes(TAG_DRAG_TYPE)) e.dataTransfer.dropEffect = 'move';
              setDragOverId(node.id);
            }
          }}
          onDragLeave={() => {
            if (dragOverId === node.id) setDragOverId(null);
          }}
          onDrop={(e) => {
            e.preventDefault();
            setDragOverId(null);
            const memoId = e.dataTransfer.getData('application/x-moa-memo');
            if (memoId) {
              onDropMemo(memoId, node.id, e.shiftKey);
              return;
            }
            const srcTag = e.dataTransfer.getData(TAG_DRAG_TYPE);
            if (srcTag && srcTag !== node.id) {
              onDropTag(srcTag, node.id);
            }
          }}
          onContextMenu={(e) => {
            e.preventDefault();
            setMenuTagId(node.id);
          }}
        >
          <button
            type="button"
            className="moa-tree-chevron"
            aria-label={isExpanded ? '폴더 접기' : '폴더 펼치기'}
            style={{ visibility: hasChildren ? 'visible' : 'hidden' }}
            onClick={(e) => {
              e.stopPropagation();
              onToggleExpand(node.id);
            }}
          >
            {isExpanded ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
          </button>

          <button
            type="button"
            className="moa-tree-label"
            onClick={() => onSelectTag(node.id)}
            title={`#${node.fullPath}`}
          >
            {isSelected || isExpanded ? (
              <FolderOpen size={15} className="moa-tree-icon" />
            ) : (
              <Folder size={15} className="moa-tree-icon" />
            )}
            <span className="moa-tree-name">{node.name}</span>
            {node.isFavorite && <Star size={12} className="moa-tree-star" fill="currentColor" />}
          </button>

          <span className="moa-tree-count">{node.memoCount ?? 0}</span>

          <button
            type="button"
            className="moa-tree-more"
            aria-label={`${node.name} 폴더 메뉴`}
            onClick={(e) => {
              e.stopPropagation();
              setMenuTagId((prev) => (prev === node.id ? null : node.id));
            }}
          >
            <MoreHorizontal size={14} />
          </button>

          {menuTagId === node.id && (
            <div className="moa-context-menu" role="menu" onMouseLeave={() => setMenuTagId(null)}>
              <button type="button" role="menuitem" onClick={() => { setMenuTagId(null); onAction('create_child', node); }}>
                하위 폴더 만들기
              </button>
              <button type="button" role="menuitem" onClick={() => { setMenuTagId(null); onAction('rename', node); }}>
                이름 변경
              </button>
              <button type="button" role="menuitem" onClick={() => { setMenuTagId(null); onAction('move', node); }}>
                다른 폴더로 이동
              </button>
              <button type="button" role="menuitem" onClick={() => { setMenuTagId(null); onAction('merge', node); }}>
                다른 폴더로 병합
              </button>
              <button type="button" role="menuitem" onClick={() => { setMenuTagId(null); onAction('bulk_change_memos', node); }}>
                메모 폴더 일괄 변경
              </button>
              <button type="button" role="menuitem" onClick={() => { setMenuTagId(null); onAction('favorite', node); }}>
                {node.isFavorite ? '즐겨찾기 해제' : '즐겨찾기 추가'}
              </button>
              <button type="button" role="menuitem" className="danger" onClick={() => { setMenuTagId(null); onAction('delete', node); }}>
                폴더 삭제 (메모 유지)
              </button>
            </div>
          )}
        </div>

        {hasChildren && isExpanded && (
          <ul className="moa-tree-ul">{node.children.map((c) => renderNode(c, depth + 1))}</ul>
        )}
      </li>
    );
  };

  if (nodes.length === 0) {
    return <div className="moa-tree-empty">아직 폴더가 없습니다. 설정의 <strong>폴더 구조</strong>에서 미리 등록하거나 메모에 <code>#폴더/하위</code>를 써 보세요.</div>;
  }

  return <ul className="moa-tree-ul">{nodes.map((n) => renderNode(n, 0))}</ul>;
}
