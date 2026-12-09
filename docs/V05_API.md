# v0.5 신규 API

기존 `/api/v1` Bearer API 및 세션 API 규격은 유지한다. health 버전 값은 `0.5.0`. 아래 웹 전용 경로는 로그인 쿠키와 기존 CSRF/소유자 검증을 적용한다.

| Method | Path | 내용 |
|---|---|---|
| GET | /api/tags | 전체 경로, ID, count, 별칭 |
| POST | /api/tags/prune | `{confirm:true}` 미사용 태그 정리 |
| GET | /api/tags/history | 최근 변경 이력 |
| DELETE | /api/tags/aliases | `{alias}` 별칭 삭제 |
| POST | /api/organize/preview | 기존 작업 제안 + 영향 수치 |
| GET | /api/memos?tags=A&tags=B&tag_mode=and | 다중 태그 검색 (or 가능) |
| POST/PATCH | /api/memos[/ID] | `format:plain/markdown`, `tag_ids` UUID 배열, 신규 짧은 tags. PATCH revision 충돌 감지 |
| GET | /api/workspace/titles | 메모 제목 및 ID |
| GET | /api/workspace/memos/ID/links | 링크/백링크/언급/미연결 |
| POST | /api/workspace/memos/ID/links | `{target_id,reason}` 직접 연결 |
| PATCH | /api/workspace/memos/ID/links | `{target_id,kind:"ai",status:"accepted"/"rejected"}` |
| DELETE | /api/workspace/memos/ID/links | `{target_id,kind}` 연결 제거 |
| POST | /api/workspace/memos/ID/suggest | `{consent:true}` 서버 AI 추천 |
| GET | /api/workspace/graph | 승인된 링크 그래프 |
| POST | /api/workspace/memos/ID/files | multipart 반복 files |
| GET | /api/workspace/files | 활성 메모 파일 및 정리 대기열 |
| DELETE | /api/workspace/files/ID | 첨부 영구 삭제 |
| POST | /api/workspace/files/cleanup | 실패 파일 재정리 |
| GET | /api/workspace/storage | 저장소 확인 |
| POST | /api/workspace/export | `{ids?,format:"md"/"txt",hierarchy:true/false}` ZIP 응답 |
| POST | /api/workspace/import | multipart files (TXT/MD/자체 ZIP) |

## OpenClaw/Grok 연결 추천 확장 (선택)
기존 분석 및 저장 API는 변경하지 않는다. 기존 `memos:read` 권한으로 AI 허용 메모 후보를 조회하고, Grok에서 중심 메모와 관련성이 높은 실제 메모 ID를 선택한다. 최대 5개. `analysis:write` 권한으로:
```
POST /api/v1/memos/<source_uuid>/link-proposals
Authorization: Bearer <기존 토큰>
Content-Type: application/json

{"revision":1,"items":[{"id":"<target_uuid>","reason":"동일한 NAS 설정을 참고한다"}]}
```
양쪽 메모의 소유자 및 AI 전송 허용을 검증한다. revision이 바뀌면 409. 외부 AI는 승인된 관계를 직접 만들 수 없으며 웹에서 사용자가 승인한다. 외부 스킬의 실제 코드 수정은 별도 작업이다.
