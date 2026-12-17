import { Node, mergeAttributes } from '@tiptap/core';

export interface AttachmentImageOptions {
  resolveUrl: (attachmentId: string) => string;
}

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    attachmentImage: {
      insertAttachmentImage: (attrs: {
        attachmentId: string;
        alt?: string;
        width?: string;
      }) => ReturnType;
      setAttachmentImageWidth: (width: string) => ReturnType;
    };
  }
}

export const AttachmentImage = Node.create<AttachmentImageOptions>({
  name: 'attachmentImage',
  group: 'block',
  draggable: true,
  selectable: true,
  atom: true,

  addOptions() {
    return {
      resolveUrl: (id: string) => `/api/v1/attachments/${id}/content`,
    };
  },

  addAttributes() {
    return {
      attachmentId: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-attachment-id'),
        renderHTML: (attrs) =>
          attrs.attachmentId ? { 'data-attachment-id': String(attrs.attachmentId) } : {},
      },
      alt: {
        default: '',
        parseHTML: (el) => el.getAttribute('alt') ?? '',
        renderHTML: (attrs) => (attrs.alt ? { alt: String(attrs.alt) } : {}),
      },
      width: {
        default: '100%',
        parseHTML: (el) => el.getAttribute('data-width') ?? '100%',
        renderHTML: (attrs) => (attrs.width ? { 'data-width': String(attrs.width) } : {}),
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'img[data-attachment-id]',
      },
    ];
  },

  renderHTML({ HTMLAttributes }) {
    const id = HTMLAttributes['data-attachment-id'] as string | undefined;
    const width = (HTMLAttributes['data-width'] as string | undefined) ?? '100%';
    // Note: server sanitizer strips `src` before storing; `src` is only for live display.
    return [
      'img',
      mergeAttributes(HTMLAttributes, {
        src: id ? this.options.resolveUrl(id) : '',
        loading: 'lazy',
        class: 'moa-inline-image',
        style: `width:${width};max-width:100%;height:auto;`,
      }),
    ];
  },

  addCommands() {
    return {
      insertAttachmentImage:
        (attrs) =>
        ({ commands }) => {
          return commands.insertContent([
            {
              type: this.name,
              attrs: {
                attachmentId: attrs.attachmentId,
                alt: attrs.alt ?? '',
                width: attrs.width ?? '100%',
              },
            },
            { type: 'paragraph' },
          ]);
        },
      setAttachmentImageWidth:
        (width) =>
        ({ commands }) => {
          return commands.updateAttributes(this.name, { width });
        },
    };
  },
});
