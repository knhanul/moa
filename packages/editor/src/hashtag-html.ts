/**
 * Mutates matching inline hashtag nodes in the editor HTML and returns the result,
 * or null when nothing matched:
 * - mode='remove': removes the node completely (used when promoting to top bar).
 * - mode='unwrap': replaces node with plain text without leading '#' if inside prose
 *   (keeps sentence intact while preventing tag resurrection on save), or removes if standalone.
 */
export function mutateInlineHashtag(
  html: string,
  match: { tagId?: string | null; tagPath?: string | null },
  mode: 'remove' | 'unwrap',
): string | null {
  const doc = new DOMParser().parseFromString(`<div id="__moa__">${html}</div>`, 'text/html');
  const root = doc.getElementById('__moa__');
  if (!root) return null;
  let changed = false;
  const normTargetPath = match.tagPath?.trim().replace(/^#+/, '').toLowerCase() ?? null;

  for (const el of Array.from(root.querySelectorAll('span[data-type="hashtag"]'))) {
    const elId = el.getAttribute('data-tag-id');
    const elPath = (el.getAttribute('data-tag-path') ?? el.textContent ?? '').trim().replace(/^#+/, '');
    const matched =
      (match.tagId && elId === match.tagId) ||
      (normTargetPath && elPath.toLowerCase() === normTargetPath);
    if (!matched) continue;
    changed = true;

    const parent = el.parentElement;
    const isStandaloneInBlock = (() => {
      if (!parent || !['P', 'DIV', 'H1', 'H2', 'H3'].includes(parent.tagName)) return false;
      const clone = parent.cloneNode(true) as HTMLElement;
      for (const n of Array.from(clone.querySelectorAll('span[data-type="hashtag"]'))) n.remove();
      return (clone.textContent ?? '').replace(/\u00A0/g, ' ').trim() === '' && clone.children.length === 0;
    })();

    if (mode === 'unwrap' && !isStandaloneInBlock) {
      const plainWord = elPath.slice(elPath.lastIndexOf('/') + 1) || elPath;
      el.replaceWith(doc.createTextNode(plainWord));
    } else {
      el.remove();
      if (parent && parent !== root && isStandaloneInBlock && (parent.textContent ?? '').trim() === '') {
        parent.remove();
      }
    }
  }

  return changed ? root.innerHTML : null;
}
