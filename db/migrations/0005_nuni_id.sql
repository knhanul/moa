-- 누니 ID(카카오) 로그인: moa 사용자 ↔ 누니 회원 ID(sub). 추가만.
ALTER TABLE users ADD COLUMN IF NOT EXISTS nuni_sub text;
CREATE UNIQUE INDEX IF NOT EXISTS users_nuni_sub ON users(nuni_sub) WHERE nuni_sub IS NOT NULL;
