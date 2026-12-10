# [FIX] AI 명상 마이크 실패 안내·재시도 — summary

## 결과
- 마이크 열기 실패 시 세션을 만들지 않고 시작 화면에 남는다. 사유별 안내 + [다시 시도]·[글로 하기].
- `MicError.domName` 보존, `[aim] {event:'mic', stage:'open'|'start', name}` 기록(dev 빌드만). 장치 라벨·ID·메시지는 기록하지 않음.
- 대화 중 `failReason==='mic'`은 "마이크를 쓸 수 없어요".
- 부수 수정: 권한 대기 중 화면을 벗어나면 세션을 만들지 않음. 시작 화면 안내 문구가 모바일에서 잘리던 CSS 우선순위 문제.

## 변경 파일 (frontend)
- 신규 `src/lib/ai-meditation/mic-error.ts`, `tests/ai-meditation-mic-error.test.tsx`
- `src/lib/ai-meditation/{mic-capture,aim-log,live-client}.ts`
- `src/pages/client/ai-meditation/{ai-meditation-page,screens-entry,screens-talk}.tsx`, `ai-meditation.css`(1줄)
- `tests/ai-meditation-338-page.test.tsx`(QA338-36 동작 갱신)
- `flow.ts`·백엔드 변경 없음

## 검증
| 항목 | 결과 |
|---|---|
| 신규 테스트(V1~V9) | 구현 전 16건 중 15건 실패 → 구현 후 통과 |
| `npx vitest run tests/ai-meditation` | 통과 |
| `npm run build`(tsc 포함), eslint(AI 명상 폴더) | 통과 |
| `npx vitest run` 전체 | 54건 실패. `.cjs` 브라우저 테스트 4개 파일을 뺀 17개 파일은 origin/develop에서도 47건 동일 실패 |
| 로컬 Chrome(API 모킹, 390·1280px, NotAllowedError) | 안내·버튼 표시, 세션 POST 0회 |

## 남은 것
- 실제 권한 차단·장치 환경의 dev 재현은 안 함. 대화 중 마이크 문구의 실화면 확인 안 함(테스트만).
- 모바일에서 안내가 뜨면 설명 문장 일부가 하단 패널에 가려진다(본문 영역 스크롤 가능).
