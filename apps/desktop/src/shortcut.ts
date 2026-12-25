/** 누른 키를 Rust 단축키 형식(예: Ctrl+Alt+N)으로 바꾼다. 아직 완성되지 않은 조합은 null이다. */
export function shortcutFromEvent(
  e: Pick<KeyboardEvent, 'code' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'metaKey'>,
): string | null {
  // 한글 입력 상태에서도 같도록 글자(key)가 아니라 자판 위치(code)를 쓴다.
  const key =
    /^Key([A-Z])$/.exec(e.code)?.[1] ??
    /^Digit([0-9])$/.exec(e.code)?.[1] ??
    /^(F(?:[1-9]|1[0-2]))$/.exec(e.code)?.[1];
  if (!key) return null;
  const mods = [e.ctrlKey && 'Ctrl', e.altKey && 'Alt', e.shiftKey && 'Shift', e.metaKey && 'Super'].filter(Boolean);
  // Shift만으로는 평소의 글자 입력을 가로챈다.
  if (!e.ctrlKey && !e.altKey && !e.metaKey) return null;
  return [...mods, key].join('+');
}
