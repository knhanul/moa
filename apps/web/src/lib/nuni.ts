// 누니 ID(카카오) 로그인 결과 — 콜백 뒤 '/?nuni=...' 또는 '/?nuni_error=...' 로 돌아온다 (토큰은 URL 에 없음)

const ERROR_MESSAGES: Record<string, string> = {
  state: '로그인 요청이 만료되었거나 올바르지 않아요. 다시 시도해 주세요.',
  access_denied: '카카오 로그인을 취소했어요.',
  not_configured: '카카오 로그인이 아직 설정되지 않았어요.',
  nuni_unavailable: '누니 ID 에 연결할 수 없어요. 잠시 후 다시 시도해 주세요.',
  nuni_error: '누니 ID 로그인 중 문제가 생겼어요. 다시 시도해 주세요.',
  token: '누니 ID 로그인 확인에 실패했어요. 다시 시도해 주세요.',
  brand: '누니 모아에서 쓸 수 없는 누니 ID 로그인이에요.',
  inactive: '사용이 중지된 계정이에요.',
  link_session: '카카오 계정 연결 중 로그인 상태가 바뀌었어요. 다시 로그인한 뒤 연결해 주세요.',
  already_linked: '이미 이 계정에 연결된 카카오 계정이에요.',
  linked_elsewhere: '이 카카오 계정은 이미 다른 누니 모아 계정에 연결되어 있어요.',
};

export interface NuniResult {
  message: string;
  isError: boolean;
}

/** 주소창의 nuni / nuni_error 값을 읽고 바로 지운다. */
export function takeNuniResult(): NuniResult | null {
  if (typeof window === 'undefined') return null;
  const url = new URL(window.location.href);
  const ok = url.searchParams.get('nuni');
  const err = url.searchParams.get('nuni_error');
  if (!ok && !err) return null;
  url.searchParams.delete('nuni');
  url.searchParams.delete('nuni_error');
  window.history.replaceState(window.history.state, '', url.pathname + (url.search || '') + url.hash);
  if (err) return { message: ERROR_MESSAGES[err] ?? '카카오 로그인에 실패했어요. 다시 시도해 주세요.', isError: true };
  if (ok === 'linked') return { message: '카카오 계정을 연결했어요. 이제 카카오로도 로그인할 수 있어요.', isError: false };
  return null;
}
