import { Node, mergeAttributes } from '@tiptap/core';

declare module '@tiptap/core' {
  interface Commands<ReturnType> {
    hashtag: {
      insertHashtag: (attrs: { tagId?: string | null; tagPath: string }) => ReturnType;
    };
  }
}

export const HashtagNode = Node.create({
  name: 'hashtag',
  group: 'inline',
  inline: true,
  selectable: true,
  atom: true,

  addAttributes() {
    return {
      tagId: {
        default: null,
        parseHTML: (el) => el.getAttribute('data-tag-id'),
        renderHTML: (attrs) => (attrs.tagId ? { 'data-tag-id': String(attrs.tagId) } : {}),
      },
      tagPath: {
        default: '',
        parseHTML: (el) => el.getAttribute('data-tag-path') ?? el.textContent?.replace(/^#+/, '') ?? '',
        renderHTML: (attrs) => ({ 'data-tag-path': String(attrs.tagPath ?? '') }),
      },
    };
  },

  parseHTML() {
    return [
      {
        tag: 'span[data-type="hashtag"]',
      },
    ];
  },

  renderHTML({ HTMLAttributes, node }) {
    const tagPath = String(node.attrs.tagPath ?? '');
    return [
      'span',
      mergeAttributes(HTMLAttributes, {
        'data-type': 'hashtag',
        class: 'moa-hashtag-node',
      }),
      `#${tagPath}`,
    ];
  },

  addCommands() {
    return {
      insertHashtag:
        (attrs) =>
        ({ commands }) => {
          return commands.insertContent([
            {
              type: this.name,
              attrs: {
                tagId: attrs.tagId ?? null,
                tagPath: attrs.tagPath.replace(/^#+/, ''),
              },
            },
            { type: 'text', text: ' ' },
          ]);
        },
    };
  },
});
