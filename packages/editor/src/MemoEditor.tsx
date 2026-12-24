import React, { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import { Color, FontSize, TextStyle } from '@tiptap/extension-text-style';
import Highlight from '@tiptap/extension-highlight';
import TextAlign from '@tiptap/extension-text-align';
import TaskList from '@tiptap/extension-task-list';
import TaskItem from '@tiptap/extension-task-item';
import { Table, TableCell, TableHeader, TableRow } from '@tiptap/extension-table';
import Placeholder from '@tiptap/extension-placeholder';
import {
  AlertTriangle,
  AlignCenter,
  AlignLeft,
  AlignRight,
  Bold,
  Check,
  CheckSquare,
  Code,
  Code2,
  FileCode,
  Hash,
  Heading1,
  Heading2,
  Heading3,
  Highlighter,
  Image as ImageIcon,
  IndentDecrease,
  IndentIncrease,
  Italic,
  Link as LinkIcon,
  List,
  ListOrdered,
  Minus,
  Paperclip,
  Quote,
  Redo2,
  RemoveFormatting,
  Save,
  Strikethrough,
  Table as TableIcon,
  Type,
  Underline as UnderlineIcon,
  Undo2,
  X,
} from 'lucide-react';
import {
  parseTagPath,
  type EditorHostAdapter,
  type EditorTagCandidate,
  type EditorUploadedFile,
} from '@nuni-moa/core';
import { AttachmentImage } from './extensions/attachment-image';
import { HashtagNode } from './extensions/hashtag';

export interface MemoEditorHandle {
  focus: () => void;
  getHtml: () => string;
  /** Replaces the content and returns it as the editor represents it. The cursor stays where it was if possible. */
  setHtml: (html: string) => string;
  insertImage: (attachmentId: string, alt?: string) => void;
  openHashtagPicker: () => void;
  toggleSourceMode: () => void;
}

export interface MemoEditorProps {
  host: EditorHostAdapter;
  initialHtml: string;
  autoFocus?: boolean;
  saving?: boolean;
  saveLabel?: string;
  /** With autosave the save button shows the state of saving; clicking it still saves at once. */
  saveStatus?: { label: string; tone: 'saved' | 'busy' | 'idle' | 'error' };
  placeholder?: string;
  onChange?: (html: string) => void;
  onSave?: (html: string) => void;
  onSaveAndClose?: (html: string) => void;
  onClose?: () => void;
  onFileUploaded?: (file: EditorUploadedFile, isInline: boolean) => void;
  onTagSelected?: (tag: { id?: string | null; fullPath: string }) => void;
  onError?: (message: string) => void;
  extraToolbarSlot?: React.ReactNode;
}

interface HashSuggestState {
  open: boolean;
  query: string;
  from: number;
  to: number;
  candidates: EditorTagCandidate[];
  selectedIndex: number;
  error: string | null;
}

function isImeEvent(e: KeyboardEvent | React.KeyboardEvent): boolean {
  const native = 'nativeEvent' in e ? e.nativeEvent : e;
  return Boolean(native.isComposing || (native as KeyboardEvent).keyCode === 229);
}

/**
 * Strips resolved `src` from `<img data-attachment-id="...">` before returning HTML to caller/server.
 */
function stripResolvedImageSrc(html: string): string {
  return html.replace(/<img\b([^>]*data-attachment-id="[^"]+"[^>]*)>/gi, (full) =>
    full.replace(/\s+src="[^"]*"/gi, ''),
  );
}

const TEXT_COLORS = ['#1f2429', '#fc6719', '#15803d', '#1d4ed8', '#b91c1c', '#6d28d9', '#64748b'];
const BG_COLORS = ['#fef08a', '#dcfce7', '#dbeafe', '#fee2e2', '#f3e8ff', '#ffedd5'];

interface SlashMenuState {
  open: boolean;
  query: string;
  from: number;
  to: number;
  selectedIndex: number;
}

interface SlashCommandItem {
  id: string;
  label: string;
  description: string;
  keywords: string[];
  icon: React.ReactNode;
  run: () => void;
}

export const MemoEditor = React.forwardRef<MemoEditorHandle, MemoEditorProps>(function MemoEditor(
  {
    host,
    initialHtml,
    autoFocus = false,
    saving = false,
    saveLabel = '저장',
    saveStatus,
    placeholder = '메모를 입력하세요… (/ 로 표·목록 삽입, # 으로 태그)',
    onChange,
    onSave,
    onSaveAndClose,
    onClose,
    onFileUploaded,
    onTagSelected,
    onError,
    extraToolbarSlot,
  },
  ref,
) {
  const [showFormatBar, setShowFormatBar] = useState(false);
  const [sourceMode, setSourceMode] = useState(false);
  const [sourceHtml, setSourceHtml] = useState(initialHtml);
  const [uploadingCount, setUploadingCount] = useState(0);
  const [showColorMenu, setShowColorMenu] = useState<'text' | 'bg' | null>(null);
  const [showTableMenu, setShowTableMenu] = useState(false);
  const [hashSuggest, setHashSuggest] = useState<HashSuggestState>({
    open: false,
    query: '',
    from: 0,
    to: 0,
    candidates: [],
    selectedIndex: 0,
    error: null,
  });
  const [slashMenu, setSlashMenu] = useState<SlashMenuState>({
    open: false,
    query: '',
    from: 0,
    to: 0,
    selectedIndex: 0,
  });

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const imageInputRef = useRef<HTMLInputElement | null>(null);
  const hostRef = useRef(host);
  hostRef.current = host;

  const isComposingRef = useRef(false);
  const plainPasteRef = useRef(false);
  const editorRefLocal = useRef<Editor | null>(null);
  const syncTriggersRef = useRef<(ed: Editor) => void>(() => {});

  const extensions = useMemo(
    () => [
      StarterKit.configure({
        heading: { levels: [1, 2, 3] },
        link: {
          openOnClick: false,
          autolink: true,
          HTMLAttributes: { target: '_blank', rel: 'noopener noreferrer nofollow' },
        },
      }),
      TextStyle,
      Color,
      FontSize,
      Highlight.configure({ multicolor: true }),
      TextAlign.configure({ types: ['heading', 'paragraph'] }),
      TaskList,
      TaskItem.configure({ nested: true }),
      Table.configure({ resizable: true }),
      TableRow,
      TableHeader,
      TableCell,
      Placeholder.configure({ placeholder }),
      AttachmentImage.configure({
        resolveUrl: (id) => hostRef.current.resolveAttachmentUrl(id),
      }),
      HashtagNode,
    ],
    [placeholder],
  );

  const handleUploadFiles = useCallback(
    async (files: File[], insertInlineImages: boolean) => {
      if (!editor || files.length === 0) return;
      setUploadingCount((c) => c + files.length);
      for (const file of files) {
        try {
          const uploaded = await hostRef.current.uploadFile(file);
          const inline = insertInlineImages && uploaded.isImage;
          if (inline && !sourceMode) {
            editor.chain().focus().insertAttachmentImage({
              attachmentId: uploaded.id,
              alt: uploaded.originalFilename,
            }).run();
          }
          onFileUploaded?.(uploaded, inline);
        } catch (err) {
          onError?.(err instanceof Error ? err.message : '파일 업로드에 실패했습니다.');
        } finally {
          setUploadingCount((c) => Math.max(0, c - 1));
        }
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [onError, onFileUploaded, sourceMode],
  );

  const editor = useEditor({
    extensions,
    content: initialHtml,
    autofocus: autoFocus ? 'end' : false,
    editorProps: {
      attributes: {
        class: 'moa-tiptap-content',
        spellcheck: 'true',
        'aria-label': '메모 본문 편집기',
      },
      handleDOMEvents: {
        compositionstart: () => {
          isComposingRef.current = true;
          return false;
        },
        compositionend: () => {
          isComposingRef.current = false;
          queueMicrotask(() => {
            if (editorRefLocal.current) syncTriggersRef.current(editorRefLocal.current);
          });
          return false;
        },
      },
      handlePaste: (_view, event) => {
        const clipboard = event.clipboardData;
        if (!clipboard) return false;

        // Ctrl+Shift+V: plain text only
        if (plainPasteRef.current) {
          plainPasteRef.current = false;
          const text = clipboard.getData('text/plain');
          if (text) {
            event.preventDefault();
            editor?.chain().focus().insertContent(text).run();
            return true;
          }
        }

        // Handle actual image files from clipboard without duplicate insertion
        const imageFiles: File[] = [];
        for (const item of Array.from(clipboard.items)) {
          if (item.kind === 'file' && item.type.startsWith('image/')) {
            const f = item.getAsFile();
            if (f) imageFiles.push(f);
          }
        }
        if (imageFiles.length > 0) {
          event.preventDefault();
          void handleUploadFiles(imageFiles, true);
          return true;
        }
        return false;
      },
      handleDrop: (_view, event) => {
        const dt = event.dataTransfer;
        if (!dt || dt.files.length === 0) return false;
        event.preventDefault();
        void handleUploadFiles(Array.from(dt.files), true);
        return true;
      },
    },
    onUpdate: ({ editor: ed }) => {
      const html = stripResolvedImageSrc(ed.getHTML());
      onChange?.(html);
      if (isComposingRef.current) return;
      syncTriggersRef.current(ed);
    },
  });

  editorRefLocal.current = editor;

  syncTriggersRef.current = (ed: Editor) => {
    if (ed.isActive('code') || ed.isActive('codeBlock')) {
      setHashSuggest((s) => (s.open ? { ...s, open: false } : s));
      setSlashMenu((s) => (s.open ? { ...s, open: false } : s));
      return;
    }
    const { from } = ed.state.selection;
    const textBefore = ed.state.doc.textBetween(Math.max(0, from - 100), from, '\n', '\0');

    // 1. Check inline #hashtag trigger
    const hashMatch = textBefore.match(/(?:^|[\s([{"'])#([^\s#]*)$/);
    if (hashMatch && hashMatch[1] !== undefined) {
      const query = hashMatch[1];
      const triggerStart = from - query.length - 1;
      const parsed = query ? parseTagPath(query) : null;
      setSlashMenu((s) => (s.open ? { ...s, open: false } : s));
      setHashSuggest((prev) => ({
        ...prev,
        open: true,
        query,
        from: triggerStart,
        to: from,
        selectedIndex: 0,
        error: parsed && !parsed.valid && !query.endsWith('/') ? (parsed.error ?? null) : null,
      }));
      return;
    }
    setHashSuggest((s) => (s.open ? { ...s, open: false } : s));

    // 2. Check Notion-style /slash trigger (only at line start or after whitespace, never inside links)
    if (!ed.isActive('link')) {
      const slashMatch = textBefore.match(/(?:^|\s)\/([^\s/]*)$/);
      if (slashMatch && slashMatch[1] !== undefined) {
        const query = slashMatch[1];
        const triggerStart = from - query.length - 1;
        setSlashMenu({
          open: true,
          query,
          from: triggerStart,
          to: from,
          selectedIndex: 0,
        });
        return;
      }
    }
    setSlashMenu((s) => (s.open ? { ...s, open: false } : s));
  };

  // Search tags when hashtag popup is open
  useEffect(() => {
    if (!hashSuggest.open) return;
    let active = true;
    hostRef.current
      .searchTags(hashSuggest.query)
      .then((candidates) => {
        if (active) {
          setHashSuggest((prev) => ({ ...prev, candidates, selectedIndex: 0 }));
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [hashSuggest.open, hashSuggest.query]);

  // Update editor content when switching memos externally
  const lastInitialRef = useRef(initialHtml);
  useEffect(() => {
    if (!editor) return;
    if (initialHtml !== lastInitialRef.current) {
      lastInitialRef.current = initialHtml;
      setSourceMode(false);
      setSourceHtml(initialHtml);
      setHashSuggest((s) => (s.open ? { ...s, open: false } : s));
      setSlashMenu((s) => (s.open ? { ...s, open: false } : s));
      editor.commands.setContent(initialHtml, { emitUpdate: false });
      if (autoFocus) {
        editor.commands.focus('end');
      }
    }
  }, [editor, initialHtml, autoFocus]);

  const getCurrentHtml = useCallback(() => {
    if (sourceMode) return stripResolvedImageSrc(sourceHtml);
    return editor ? stripResolvedImageSrc(editor.getHTML()) : '';
  }, [editor, sourceHtml, sourceMode]);

  const commitHashtag = useCallback(
    (tag: { id?: string | null; fullPath: string }) => {
      if (!editor) return;
      const parsed = parseTagPath(tag.fullPath);
      if (!parsed.valid) {
        onError?.(parsed.error ?? '유효하지 않은 태그 경로입니다.');
        return;
      }
      editor
        .chain()
        .focus()
        .deleteRange({ from: hashSuggest.from, to: hashSuggest.to })
        .insertHashtag({ tagId: tag.id ?? null, tagPath: parsed.displayPath })
        .run();
      setHashSuggest((s) => ({ ...s, open: false, query: '' }));
      onTagSelected?.({ id: tag.id ?? null, fullPath: parsed.displayPath });
    },
    [editor, hashSuggest.from, hashSuggest.to, onError, onTagSelected],
  );

  const toggleSourceMode = useCallback(() => {
    if (!editor) return;
    setHashSuggest((s) => (s.open ? { ...s, open: false } : s));
    setSlashMenu((s) => (s.open ? { ...s, open: false } : s));
    if (!sourceMode) {
      setSourceHtml(stripResolvedImageSrc(editor.getHTML()));
      setSourceMode(true);
    } else {
      editor.commands.setContent(sourceHtml, { emitUpdate: true });
      setSourceMode(false);
    }
  }, [editor, sourceHtml, sourceMode]);

  useImperativeHandle(
    ref,
    () => ({
      focus: () => editor?.commands.focus('end'),
      getHtml: getCurrentHtml,
      setHtml: (html: string) => {
        setSourceHtml(html);
        if (!editor) return html;
        const { from, to } = editor.state.selection;
        editor.commands.setContent(html, { emitUpdate: false });
        const end = editor.state.doc.content.size;
        editor.commands.setTextSelection({ from: Math.min(from, end), to: Math.min(to, end) });
        return sourceMode ? html : stripResolvedImageSrc(editor.getHTML());
      },
      insertImage: (attachmentId: string, alt?: string) => {
        editor?.chain().focus().insertAttachmentImage({ attachmentId, alt }).run();
      },
      openHashtagPicker: () => {
        if (!editor || sourceMode) return;
        editor.chain().focus().insertContent('#').run();
      },
      toggleSourceMode,
    }),
    [editor, getCurrentHtml, sourceMode, toggleSourceMode],
  );

  const handleInsertLink = useCallback(() => {
    if (!editor) return;
    const prev = editor.getAttributes('link').href as string | undefined;
    const url = window.prompt('링크 URL을 입력하세요 (https://...)', prev ?? 'https://');
    if (url === null) return;
    const trimmed = url.trim();
    if (!trimmed) {
      editor.chain().focus().extendMarkRange('link').unsetLink().run();
      return;
    }
    if (!/^https?:\/\/|^mailto:/i.test(trimmed)) {
      onError?.('http://, https:// 또는 mailto: 형식의 주소만 허용됩니다.');
      return;
    }
    editor.chain().focus().extendMarkRange('link').setLink({ href: trimmed }).run();
  }, [editor, onError]);

  const allSlashCommands: SlashCommandItem[] = useMemo(() => {
    if (!editor) return [];
    return [
      {
        id: 'table',
        label: '표',
        description: '3×3 표 삽입',
        keywords: ['표', '테이블', 'table', 'grid'],
        icon: <TableIcon size={16} />,
        run: () => editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(),
      },
      {
        id: 'bulletList',
        label: '글머리 목록',
        description: '점(•) 목록 만들기',
        keywords: ['목록', '글머리', '불릿', '리스트', 'bullet', 'ul', 'list'],
        icon: <List size={16} />,
        run: () => editor.chain().focus().toggleBulletList().run(),
      },
      {
        id: 'orderedList',
        label: '번호 목록',
        description: '1. 2. 3. 순서 목록',
        keywords: ['번호', '숫자', '순서', 'ordered', 'ol'],
        icon: <ListOrdered size={16} />,
        run: () => editor.chain().focus().toggleOrderedList().run(),
      },
      {
        id: 'taskList',
        label: '체크리스트',
        description: '할 일 체크박스 목록',
        keywords: ['체크', '할일', '투두', 'todo', 'task', 'check'],
        icon: <CheckSquare size={16} />,
        run: () => editor.chain().focus().toggleTaskList().run(),
      },
      {
        id: 'h1',
        label: '제목 1',
        description: '큰 섹션 제목',
        keywords: ['제목', '제목1', '헤딩', 'h1', 'heading'],
        icon: <Heading1 size={16} />,
        run: () => editor.chain().focus().toggleHeading({ level: 1 }).run(),
      },
      {
        id: 'h2',
        label: '제목 2',
        description: '중간 섹션 제목',
        keywords: ['제목', '제목2', 'h2', 'heading'],
        icon: <Heading2 size={16} />,
        run: () => editor.chain().focus().toggleHeading({ level: 2 }).run(),
      },
      {
        id: 'h3',
        label: '제목 3',
        description: '작은 섹션 제목',
        keywords: ['제목', '제목3', 'h3', 'heading'],
        icon: <Heading3 size={16} />,
        run: () => editor.chain().focus().toggleHeading({ level: 3 }).run(),
      },
      {
        id: 'blockquote',
        label: '인용',
        description: '강조할 인용 블록',
        keywords: ['인용', 'quote', 'blockquote'],
        icon: <Quote size={16} />,
        run: () => editor.chain().focus().toggleBlockquote().run(),
      },
      {
        id: 'codeBlock',
        label: '코드 블록',
        description: '여러 줄 코드 입력',
        keywords: ['코드', 'code', 'codeblock'],
        icon: <Code2 size={16} />,
        run: () => editor.chain().focus().toggleCodeBlock().run(),
      },
      {
        id: 'hr',
        label: '구분선',
        description: '가로 구분선 삽입',
        keywords: ['구분', '구분선', '선', '라인', 'hr', 'divider', 'line'],
        icon: <Minus size={16} />,
        run: () => editor.chain().focus().setHorizontalRule().run(),
      },
      {
        id: 'image',
        label: '사진',
        description: '이미지 파일 추가',
        keywords: ['사진', '이미지', '그림', 'image', 'img', 'photo'],
        icon: <ImageIcon size={16} />,
        run: () => imageInputRef.current?.click(),
      },
      {
        id: 'file',
        label: '파일 첨부',
        description: '문서·기타 파일 첨부',
        keywords: ['파일', '첨부', '문서', 'file', 'attach'],
        icon: <Paperclip size={16} />,
        run: () => fileInputRef.current?.click(),
      },
      {
        id: 'link',
        label: '링크',
        description: '웹 주소 링크 삽입',
        keywords: ['링크', '주소', 'url', 'link'],
        icon: <LinkIcon size={16} />,
        run: () => handleInsertLink(),
      },
    ];
  }, [editor, handleInsertLink]);

  const filteredSlashCommands = useMemo(() => {
    const q = slashMenu.query.trim().toLowerCase();
    if (!q) return allSlashCommands;
    return allSlashCommands.filter(
      (cmd) =>
        cmd.label.toLowerCase().includes(q) ||
        cmd.description.toLowerCase().includes(q) ||
        cmd.keywords.some((k) => k.toLowerCase().includes(q)),
    );
  }, [allSlashCommands, slashMenu.query]);

  const executeSlashCommand = useCallback(
    (cmd: SlashCommandItem) => {
      if (!editor) return;
      editor.chain().focus().deleteRange({ from: slashMenu.from, to: slashMenu.to }).run();
      setSlashMenu((s) => ({ ...s, open: false, query: '' }));
      cmd.run();
    },
    [editor, slashMenu.from, slashMenu.to],
  );

  const handleKeyDown = (e: React.KeyboardEvent) => {
    // Track Ctrl+Shift+V for plain-text paste
    if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'v') {
      plainPasteRef.current = true;
      setTimeout(() => {
        plainPasteRef.current = false;
      }, 200);
      return;
    }

    // Never intercept keys during Korean IME composition
    if (isImeEvent(e) || isComposingRef.current) return;

    if (slashMenu.open) {
      const total = filteredSlashCommands.length;
      if (e.key === 'ArrowDown' && total > 0) {
        e.preventDefault();
        setSlashMenu((s) => ({ ...s, selectedIndex: (s.selectedIndex + 1) % total }));
        return;
      }
      if (e.key === 'ArrowUp' && total > 0) {
        e.preventDefault();
        setSlashMenu((s) => ({ ...s, selectedIndex: (s.selectedIndex - 1 + total) % total }));
        return;
      }
      if ((e.key === 'Enter' || e.key === 'Tab') && total > 0) {
        e.preventDefault();
        const cmd = filteredSlashCommands[slashMenu.selectedIndex] ?? filteredSlashCommands[0];
        if (cmd) executeSlashCommand(cmd);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setSlashMenu((s) => ({ ...s, open: false }));
        return;
      }
    }

    if (hashSuggest.open) {
      const canCreate = Boolean(hashSuggest.query.trim()) && parseTagPath(hashSuggest.query).valid;
      const exactMatch = hashSuggest.candidates.some(
        (c) => c.fullPath.toLowerCase() === hashSuggest.query.trim().toLowerCase(),
      );
      const total = hashSuggest.candidates.length + (canCreate && !exactMatch ? 1 : 0);

      if (e.key === 'ArrowDown' && total > 0) {
        e.preventDefault();
        setHashSuggest((s) => ({ ...s, selectedIndex: (s.selectedIndex + 1) % total }));
        return;
      }
      if (e.key === 'ArrowUp' && total > 0) {
        e.preventDefault();
        setHashSuggest((s) => ({ ...s, selectedIndex: (s.selectedIndex - 1 + total) % total }));
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        if (total > 0) {
          e.preventDefault();
          const cand = hashSuggest.candidates[hashSuggest.selectedIndex];
          if (cand) {
            commitHashtag({ id: cand.id, fullPath: cand.fullPath });
          } else if (canCreate) {
            commitHashtag({ id: null, fullPath: hashSuggest.query.trim() });
          }
          return;
        }
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setHashSuggest((s) => ({ ...s, open: false }));
        return;
      }
    }

    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      onSave?.(getCurrentHtml());
      return;
    }
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
      e.preventDefault();
      onSaveAndClose?.(getCurrentHtml());
      return;
    }
    if (e.key === 'Escape') {
      e.preventDefault();
      onClose?.();
    }
  };

  const isImageSelected = Boolean(editor?.isActive('attachmentImage'));
  const canCreateNewTag =
    hashSuggest.open &&
    Boolean(hashSuggest.query.trim()) &&
    parseTagPath(hashSuggest.query).valid &&
    !hashSuggest.candidates.some(
      (c) => c.fullPath.toLowerCase() === hashSuggest.query.trim().toLowerCase(),
    );

  return (
    <div className="moa-editor-shell" onKeyDownCapture={handleKeyDown}>
      {/* Hidden file inputs */}
      <input
        ref={fileInputRef}
        type="file"
        multiple
        className="moa-sr-only"
        aria-label="파일 첨부 선택"
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          void handleUploadFiles(files, false);
        }}
      />
      <input
        ref={imageInputRef}
        type="file"
        accept="image/*"
        multiple
        className="moa-sr-only"
        aria-label="사진 첨부 선택"
        onChange={(e) => {
          const files = e.target.files ? Array.from(e.target.files) : [];
          e.target.value = '';
          void handleUploadFiles(files, true);
        }}
      />

      {/* Expanded formatting toolbar (Aa) */}
      {showFormatBar && !sourceMode && editor && (
        <div className="moa-format-toolbar" role="toolbar" aria-label="서식 도구">
          <button type="button" className={editor.isActive('heading', { level: 1 }) ? 'active' : ''} onClick={() => editor.chain().focus().toggleHeading({ level: 1 }).run()} aria-label="제목 1" title="제목 1"><Heading1 size={16} /></button>
          <button type="button" className={editor.isActive('heading', { level: 2 }) ? 'active' : ''} onClick={() => editor.chain().focus().toggleHeading({ level: 2 }).run()} aria-label="제목 2" title="제목 2"><Heading2 size={16} /></button>
          <button type="button" className={editor.isActive('heading', { level: 3 }) ? 'active' : ''} onClick={() => editor.chain().focus().toggleHeading({ level: 3 }).run()} aria-label="제목 3" title="제목 3"><Heading3 size={16} /></button>
          <select
            className="moa-fontsize-select"
            aria-label="글자 크기"
            value={(editor.getAttributes('textStyle').fontSize as string | undefined) ?? ''}
            onChange={(e) => {
              const v = e.target.value;
              if (!v) editor.chain().focus().unsetFontSize().run();
              else editor.chain().focus().setFontSize(v).run();
            }}
          >
            <option value="">기본</option>
            <option value="13px">작게</option>
            <option value="16px">보통</option>
            <option value="19px">크게</option>
            <option value="24px">아주 크게</option>
          </select>
          <span className="moa-tb-sep" />
          <button type="button" className={editor.isActive('bold') ? 'active' : ''} onClick={() => editor.chain().focus().toggleBold().run()} aria-label="굵게" title="굵게"><Bold size={16} /></button>
          <button type="button" className={editor.isActive('italic') ? 'active' : ''} onClick={() => editor.chain().focus().toggleItalic().run()} aria-label="기울임" title="기울임"><Italic size={16} /></button>
          <button type="button" className={editor.isActive('underline') ? 'active' : ''} onClick={() => editor.chain().focus().toggleUnderline().run()} aria-label="밑줄" title="밑줄"><UnderlineIcon size={16} /></button>
          <button type="button" className={editor.isActive('strike') ? 'active' : ''} onClick={() => editor.chain().focus().toggleStrike().run()} aria-label="취소선" title="취소선"><Strikethrough size={16} /></button>
          <div className="moa-tb-pop-wrap">
            <button type="button" onClick={() => setShowColorMenu((m) => (m === 'text' ? null : 'text'))} aria-label="글자 색상" title="글자 색상"><Type size={16} /></button>
            {showColorMenu === 'text' && (
              <div className="moa-color-pop">
                {TEXT_COLORS.map((c) => (
                  <button key={c} type="button" className="moa-swatch" style={{ background: c }} aria-label={`색상 ${c}`} onClick={() => { editor.chain().focus().setColor(c).run(); setShowColorMenu(null); }} />
                ))}
                <button type="button" className="moa-swatch-reset" onClick={() => { editor.chain().focus().unsetColor().run(); setShowColorMenu(null); }}>초기화</button>
              </div>
            )}
          </div>
          <div className="moa-tb-pop-wrap">
            <button type="button" onClick={() => setShowColorMenu((m) => (m === 'bg' ? null : 'bg'))} aria-label="배경 강조" title="배경 강조"><Highlighter size={16} /></button>
            {showColorMenu === 'bg' && (
              <div className="moa-color-pop">
                {BG_COLORS.map((c) => (
                  <button key={c} type="button" className="moa-swatch" style={{ background: c }} aria-label={`강조 ${c}`} onClick={() => { editor.chain().focus().toggleHighlight({ color: c }).run(); setShowColorMenu(null); }} />
                ))}
                <button type="button" className="moa-swatch-reset" onClick={() => { editor.chain().focus().unsetHighlight().run(); setShowColorMenu(null); }}>해제</button>
              </div>
            )}
          </div>
          <span className="moa-tb-sep" />
          <button type="button" className={editor.isActive({ textAlign: 'left' }) ? 'active' : ''} onClick={() => editor.chain().focus().setTextAlign('left').run()} aria-label="왼쪽 정렬" title="왼쪽 정렬"><AlignLeft size={16} /></button>
          <button type="button" className={editor.isActive({ textAlign: 'center' }) ? 'active' : ''} onClick={() => editor.chain().focus().setTextAlign('center').run()} aria-label="가운데 정렬" title="가운데 정렬"><AlignCenter size={16} /></button>
          <button type="button" className={editor.isActive({ textAlign: 'right' }) ? 'active' : ''} onClick={() => editor.chain().focus().setTextAlign('right').run()} aria-label="오른쪽 정렬" title="오른쪽 정렬"><AlignRight size={16} /></button>
          <span className="moa-tb-sep" />
          <button type="button" className={editor.isActive('bulletList') ? 'active' : ''} onClick={() => editor.chain().focus().toggleBulletList().run()} aria-label="글머리 목록" title="글머리 목록"><List size={16} /></button>
          <button type="button" className={editor.isActive('orderedList') ? 'active' : ''} onClick={() => editor.chain().focus().toggleOrderedList().run()} aria-label="번호 목록" title="번호 목록"><ListOrdered size={16} /></button>
          <button type="button" className={editor.isActive('taskList') ? 'active' : ''} onClick={() => editor.chain().focus().toggleTaskList().run()} aria-label="체크리스트" title="체크리스트"><CheckSquare size={16} /></button>
          <button type="button" onClick={() => editor.chain().focus().sinkListItem('listItem').run()} aria-label="들여쓰기" title="들여쓰기"><IndentIncrease size={16} /></button>
          <button type="button" onClick={() => editor.chain().focus().liftListItem('listItem').run()} aria-label="내어쓰기" title="내어쓰기"><IndentDecrease size={16} /></button>
          <span className="moa-tb-sep" />
          <button type="button" className={editor.isActive('blockquote') ? 'active' : ''} onClick={() => editor.chain().focus().toggleBlockquote().run()} aria-label="인용" title="인용"><Quote size={16} /></button>
          <button type="button" className={editor.isActive('code') ? 'active' : ''} onClick={() => editor.chain().focus().toggleCode().run()} aria-label="인라인 코드" title="인라인 코드"><Code size={16} /></button>
          <button type="button" className={editor.isActive('codeBlock') ? 'active' : ''} onClick={() => editor.chain().focus().toggleCodeBlock().run()} aria-label="코드 블록" title="코드 블록"><Code2 size={16} /></button>
          <button type="button" onClick={() => editor.chain().focus().setHorizontalRule().run()} aria-label="구분선" title="구분선"><Minus size={16} /></button>
          <button type="button" className={editor.isActive('link') ? 'active' : ''} onClick={handleInsertLink} aria-label="링크" title="링크"><LinkIcon size={16} /></button>
          <div className="moa-tb-pop-wrap">
            <button type="button" className={editor.isActive('table') ? 'active' : ''} onClick={() => setShowTableMenu((v) => !v)} aria-label="표" title="표"><TableIcon size={16} /></button>
            {showTableMenu && (
              <div className="moa-table-pop">
                <button type="button" onClick={() => { editor.chain().focus().insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run(); setShowTableMenu(false); }}>표 삽입 (3×3)</button>
                <button type="button" onClick={() => { editor.chain().focus().addRowAfter().run(); setShowTableMenu(false); }}>행 추가</button>
                <button type="button" onClick={() => { editor.chain().focus().deleteRow().run(); setShowTableMenu(false); }}>행 삭제</button>
                <button type="button" onClick={() => { editor.chain().focus().addColumnAfter().run(); setShowTableMenu(false); }}>열 추가</button>
                <button type="button" onClick={() => { editor.chain().focus().deleteColumn().run(); setShowTableMenu(false); }}>열 삭제</button>
                <button type="button" onClick={() => { editor.chain().focus().deleteTable().run(); setShowTableMenu(false); }}>표 삭제</button>
              </div>
            )}
          </div>
          <span className="moa-tb-sep" />
          <button type="button" onClick={() => editor.chain().focus().unsetAllMarks().clearNodes().run()} aria-label="서식 제거" title="서식 제거"><RemoveFormatting size={16} /></button>
          <button type="button" onClick={() => editor.chain().focus().undo().run()} disabled={!editor.can().undo()} aria-label="실행 취소" title="실행 취소"><Undo2 size={16} /></button>
          <button type="button" onClick={() => editor.chain().focus().redo().run()} disabled={!editor.can().redo()} aria-label="다시 실행" title="다시 실행"><Redo2 size={16} /></button>
        </div>
      )}

      {/* Selected image resize bar */}
      {isImageSelected && editor && !sourceMode && (
        <div className="moa-img-resize-bar" role="toolbar" aria-label="이미지 크기 조절">
          <span>이미지 크기:</span>
          {['25%', '50%', '75%', '100%'].map((w) => (
            <button key={w} type="button" onClick={() => editor.chain().focus().setAttachmentImageWidth(w).run()}>
              {w}
            </button>
          ))}
        </div>
      )}

      {/* Main editor surface */}
      <div className="moa-editor-body">
        {sourceMode ? (
          <textarea
            className="moa-source-textarea"
            value={sourceHtml}
            aria-label="HTML 소스 편집"
            onChange={(e) => {
              setSourceHtml(e.target.value);
              onChange?.(e.target.value);
            }}
          />
        ) : (
          <EditorContent editor={editor} />
        )}

        {/* Inline #hashtag autocomplete popover */}
        {hashSuggest.open && !sourceMode && (
          <div className="moa-hash-popover" role="listbox" aria-label="폴더 태그 추천">
            <div className="moa-hash-popover-head">
              <span>폴더 태그 선택</span>
              <button type="button" aria-label="닫기" onClick={() => setHashSuggest((s) => ({ ...s, open: false }))}>
                <X size={14} />
              </button>
            </div>
            {hashSuggest.error && <div className="moa-hash-error">{hashSuggest.error}</div>}
            {hashSuggest.candidates.map((cand, idx) => (
              <button
                key={cand.id}
                type="button"
                role="option"
                aria-selected={idx === hashSuggest.selectedIndex}
                className={`moa-hash-item ${idx === hashSuggest.selectedIndex ? 'selected' : ''}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  commitHashtag({ id: cand.id, fullPath: cand.fullPath });
                }}
              >
                <span className="moa-hash-path">#{cand.fullPath}</span>
                {cand.isFavorite && <span className="moa-hash-badge">즐겨찾기</span>}
                {!cand.isFavorite && cand.isRecent && <span className="moa-hash-badge">최근</span>}
              </button>
            ))}
            {canCreateNewTag && (
              <button
                type="button"
                role="option"
                aria-selected={hashSuggest.selectedIndex === hashSuggest.candidates.length}
                className={`moa-hash-item moa-hash-create ${hashSuggest.selectedIndex === hashSuggest.candidates.length ? 'selected' : ''}`}
                onMouseDown={(e) => {
                  e.preventDefault();
                  commitHashtag({ id: null, fullPath: hashSuggest.query.trim() });
                }}
              >
                새 폴더 만들기: <strong>#{hashSuggest.query.trim()}</strong>
              </button>
            )}
            {!hashSuggest.error && hashSuggest.candidates.length === 0 && !canCreateNewTag && (
              <div className="moa-hash-empty">일치하는 폴더가 없습니다. 경로를 입력해 만드세요.</div>
            )}
          </div>
        )}

        {/* Notion-style /slash quick-insert popover */}
        {slashMenu.open && !sourceMode && (
          <div className="moa-hash-popover moa-slash-popover" role="listbox" aria-label="블록 빠른 삽입">
            <div className="moa-hash-popover-head">
              <span>블록 삽입 (/{slashMenu.query})</span>
              <button type="button" aria-label="닫기" onClick={() => setSlashMenu((s) => ({ ...s, open: false }))}>
                <X size={14} />
              </button>
            </div>
            <div className="moa-slash-list">
              {filteredSlashCommands.map((cmd, idx) => (
                <button
                  key={cmd.id}
                  type="button"
                  role="option"
                  aria-selected={idx === slashMenu.selectedIndex}
                  className={`moa-hash-item moa-slash-item ${idx === slashMenu.selectedIndex ? 'selected' : ''}`}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    executeSlashCommand(cmd);
                  }}
                >
                  <span className="moa-slash-icon" aria-hidden="true">{cmd.icon}</span>
                  <span className="moa-slash-text">
                    <span className="moa-slash-label">{cmd.label}</span>
                    <span className="moa-slash-desc">{cmd.description}</span>
                  </span>
                </button>
              ))}
              {filteredSlashCommands.length === 0 && (
                <div className="moa-hash-empty">일치하는 블록이 없습니다.</div>
              )}
            </div>
          </div>
        )}
      </div>

      {/* Primary compact action bar: 첨부, 사진, Aa, #, (extra), 저장 */}
      <div className="moa-editor-actions">
        <div className="moa-editor-actions-left">
          <button
            type="button"
            className="moa-act-btn"
            onClick={() => fileInputRef.current?.click()}
            disabled={uploadingCount > 0}
            aria-label="파일 첨부"
            title="파일 첨부"
          >
            <Paperclip size={18} />
            <span>첨부</span>
          </button>
          <button
            type="button"
            className="moa-act-btn"
            onClick={() => imageInputRef.current?.click()}
            disabled={uploadingCount > 0}
            aria-label="사진 추가"
            title="사진 추가"
          >
            <ImageIcon size={18} />
            <span>사진</span>
          </button>
          <button
            type="button"
            className={`moa-act-btn ${showFormatBar ? 'active' : ''}`}
            onClick={() => setShowFormatBar((v) => !v)}
            disabled={sourceMode}
            aria-label="서식 도구 열기"
            aria-pressed={showFormatBar}
            title="서식 (Aa)"
          >
            <span className="moa-aa-label">Aa</span>
          </button>
          <button
            type="button"
            className="moa-act-btn"
            onClick={() => editor?.chain().focus().insertContent('#').run()}
            disabled={sourceMode}
            aria-label="태그 입력"
            title="폴더 태그 (#)"
          >
            <Hash size={18} />
          </button>
          <button
            type="button"
            className={`moa-act-btn ${sourceMode ? 'active' : ''}`}
            onClick={toggleSourceMode}
            aria-label={sourceMode ? '서식 화면으로 복귀' : 'HTML 소스 편집'}
            title={sourceMode ? '서식 화면으로 복귀' : 'HTML 소스'}
          >
            <FileCode size={18} />
          </button>
          {extraToolbarSlot}
        </div>
        <div className="moa-editor-actions-right">
          {uploadingCount > 0 && <span className="moa-upload-status">업로드 중 ({uploadingCount})…</span>}
          <button
            type="button"
            className={`moa-save-btn ${saveStatus ? `status-${saveStatus.tone}` : ''}`}
            disabled={saving || uploadingCount > 0}
            onClick={() => onSave?.(getCurrentHtml())}
            aria-label={saveStatus ? `메모 저장 (${saveStatus.label})` : '메모 저장'}
            title="지금 바로 저장 (Ctrl+S)"
          >
            {saveStatus?.tone === 'saved' ? (
              <Check size={16} />
            ) : saveStatus?.tone === 'error' ? (
              <AlertTriangle size={16} />
            ) : (
              <Save size={16} />
            )}
            <span>{saveStatus?.label ?? (saving ? '저장 중…' : saveLabel)}</span>
          </button>
        </div>
      </div>
    </div>
  );
});
