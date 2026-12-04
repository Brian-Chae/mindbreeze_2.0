# SDD-339 — 구현 계획

기준은 [spec.md](spec.md)의 F1–F4와 R1–R12다. 다음 작업은 Stage ③ 승인 후 실행한다. 각 작업은 [verify.md](verify.md)의 해당 실패 사례를 먼저 고정하고 정상·복구·회귀 순서로 확인한다.

## 작업과 파일 소유권

|작업|단독 편집 대상(파일명 기준)|완료 조건|
|---|---|---|
|T1 서버 계약·생성|backend/app/services/ai_meditation_{service,prompts}.py, api/v1/ai_meditation.py, schemas/ai_meditation.py, tasks/ai_meditation_task.py, backend/tests/test_ai_meditation_338.py|글 동의·안전 우선, 토큰 도구, 세대·재발행 계약 통과(R1/2/6/7/12)|
|T2 Live와 화면 전환|frontend/src/lib/ai-meditation/{live-client,live-protocol,flow}.ts, frontend/src/lib/api/ai-meditation.ts, 화면 use-live-voice.ts·ai-meditation-page.tsx|F3·R1–3, 버튼/도구/전사 동시 입력도 생성 1회|
|T3 준비·낭독|라이브러리 player.ts, 화면 use-session-poll.ts·use-meditation-player.ts|F4·R4–9, 첫 음원 준비 및 구간별 오류 복구|
|T4 표현·접근성|화면 screens-{entry,talk,meditation}.tsx, ai-meditation.css, 홈 카드 CSS|F1/2·R3/6/9–11, 33개 접점·너비 조합 실측|
|T5 통합 검증|frontend/tests/ai-meditation-338-{lib,page}.test.*, 브라우저 검증 시나리오|AC1–6, 오류 주입과 실제 브라우저 증거|

화면 경로는 `frontend/src/pages/client/ai-meditation/`이다. 페이지 단계 연결·완료 저장·dev 이벤트 발행은 T2 소유자가 T3·T4의 인터페이스를 받아 반영한다. 시안은 별도 워커 소유이며 승인된 시안의 배치·간격을 T4에서 적용한다.

## T1–T2. 제안부터 생성까지

1. 서버에서 잠그는 `bidiGenerateContentSetup.tools`에 `[{"functionDeclarations":[{"name":"start_meditation","description":"회원이 직전 명상 제안에 동의한 경우 생성으로 전환","parameters":{"type":"OBJECT","properties":{}}}]}]`를 추가한다. 현재 서비스 303–330행이 음성·전사·시스템 지시를 잠그고, 342행이 v1alpha 임시 토큰을 발급한다. 클라이언트는 기존대로 모델만 setup에 넣는다(live-protocol.ts:65, live-client.ts:121). CHAT_SYSTEM에 “사용자가 명상에 동의하면 절대 직접 명상을 안내하지 말고 ‘좋아요, 지금 이야기로 명상을 만들어 볼게요’ 한 문장만 말한 뒤 도구를 호출”을 음성 규칙으로 추가한다. 글은 같은 한 문장과 구조화된 동작으로 응답한다.
2. 공식 계약상 수신은 최상위 `{"toolCall":{"functionCalls":[{"id":"c1","name":"start_meditation","args":{}}]}}`, 응답은 `{"toolResponse":{"functionResponses":[{"id":"c1","name":"start_meditation","response":{"accepted":true}}]}}`다. 이전에는 serverContent가 없으면 즉시 반환했다. 최상위 호출·취소(`toolCallCancellation.ids`)를 독립 파싱하고 프레임 수신 순서대로 처리한다. 이름·인자·id를 검증하고 같은 id는 한 번 소비한다. 미실행 취소는 폐기, 모르는 함수는 실행 없이 오류 응답. ACK는 수락 접수 의미로 열린 소켓에서 닫기 전에 보낸다. [Google Live 메시지 명세](https://ai.google.dev/api/live) · [Google 임시 토큰 설정](https://ai.google.dev/gemini-api/docs/ephemeral-tokens)
3. 모델의 실제 제안 문장 또는 화면에 표시한 명상 제안에서 `offerPending`을 연다. 직후 회원 턴에 한정하고 공백·구두점 정규화 후 “좋아/응/시작하자/그래” 같은 완결 동의만 보조 경로로 인정한다. 부분 전사 “응” 뒤에 “아니 더 얘기할래”가 올 수 있어 조각 수신만으로 커밋하지 않는다. 거절·다른 질문·중단·세션 변경 시 제안을 닫는다. 이미 수락 대기 중인 턴에는 모델 오디오를 버퍼링하고 직접 명상 지시는 내보내지 않는다. 수락 시 고정 전환 문구를 화면에 즉시 표시하고 음성 큐를 비운다. 일반 대화는 확정 후 버퍼를 풀며 연결 지연 시 수동 시작을 제공한다.
4. 도구 호출은 전환 후보로 저장한다. 종료 신호를 기다리는 도구와 turnComplete가 서로 대기하지 않도록, 도구 호출 시점의 **완결된 회원 발화**와 직전 제안을 확인해 접수 응답한다. 전사가 미도착·미확정이면 수락 보류 응답 후 확정 전사 경로 또는 버튼으로 처리한다. 호출·전사 순서, 한국어 모델의 호출 여부와 정확한 확정 경계는 **실환경 미확인**이다. 모호하면 수동 버튼을 남긴다. 실측 시 토큰·발화 본문을 기록하지 않는다.
5. 버튼·도구·동의 전사가 세션별 단일 전환 함수를 호출한다. 동기 잠금 → 준비 화면의 ‘이야기를 정리하고 있어요’ 상태 → 마지막 발화 스냅샷 → 마이크·소켓·음성 큐 종료 → 미저장 턴까지 저장 큐를 비운 뒤 안전 응답 확인 → plan POST → 응답 세대의 폴링 순이다. 같은 턴은 안정적 turn ID로 저장 멱등 처리(구형 요청은 선택 필드 생략 허용). stop이면 crisis, 저장 실패면 같은 세션 재시도. 저장 중에는 일반 음성 출력과 plan을 차단하며 취소·이탈 이후의 응답을 무시한다. 6분 제한만으로 생성하지 않는다.
6. 글은 messages에서 회원 안전 검사 → 직전 제안과 완결 동의 판정 → 고정 문구와 회원 답 저장 → `action: "start_meditation"` 반환 순이다. 일반 답은 기존 reply·suggest_meditation과 `action: null`. 제안이 노출된 턴을 서버에 기록해 거절 후 예전 제안이 되살아나지 않게 한다. 글 전송·생성 버튼을 공통 잠금으로 묶는다. plan 네트워크 결과 미상은 같은 세션 GET으로 확인하고 talking일 때만 재요청한다.
7. 서버는 소유권 확인 후 상태·세대 조건부 갱신 성공자만 enqueue한다. 동시 요청에서 패자는 최신 상태를 반환한다. 발행 실패는 해당 gen이 preparing일 때만 복구 가능 상태로 바꾸고, 명시적 재시도는 새 gen으로 발행한다. 결과 미상·중복 배달은 워커가 (session,gen)을 원자적으로 한 번만 획득하게 한다. 워커 중간 반영도 조건부 갱신하고 S3 prefix에 gen을 넣는다. 구세대 완료 쓰기와 기존 키를 분리하며 저장된 구버전 s3_key는 그대로 읽는다. GET/plan에 읽기 전용 generation을 추가한다(기존 plan.gen, 없으면 0).

도구만으로는 전사가 앞서거나 호출이 누락된 경우를 복구할 수 없어 명시적 제안·버튼 경로를 함께 둔다. 되돌릴 때 서버 추가 필드는 호환 유지하고 도구 선언과 자동 전환만 끌 수 있다. 세대 분리 이후 저장된 음원은 키 기반 조회라 이관 비용이 없다.

## T3. 준비·재생·복구

- 기존 600초 TTL을 유지하고 재생 직전 갱신을 선택한다. 첫 URL 도착 시 세션 GET → 첫 구간 `fetch({mode:'cors',cache:'no-store',signal})` → HTTP 성공·비어 있지 않은 Blob → Object URL → 미디어 canplay를 확인한 뒤 시작을 연다. 준비 후 오래 기다려도 첫 Blob은 유효하다. 첫 탭에서 동기적으로 준비된 audio.play()를 호출해 사용자 제스처를 살리고, 성공 뒤 playing과 BGM을 시작한다. analyser용 crossOrigin/MediaElementSource는 제거하고 물결에는 재생 시에만 가상 음량을 쓴다. MP3와 기존 WAV를 모두 허용한다.
- 재생 중에는 현재·다음 구간만 확보한다. URL 누락은 preparing이면 폴링, ready인데 누락되면 조회 복구로 보낸다. fetch/미디어 error/play 거절은 ended와 분리한다. fetch·디코딩 실패 시 BGM·쉼 타이머 정지 → 같은 세션 GET으로 최신 generation과 index 확인 → 새 URL no-store 재생을 자동 1회만 시도한다. play()의 NotAllowedError는 같은 구간에서 ‘눌러서 이어 듣기’로 복귀한다. 중복 error/rejection은 같은 시도 번호로 합친다. 재실패는 ‘낭독을 불러오지 못했어요’와 재시도·홈을 표시한다. 수동 재시도만 예산을 다시 연다. ended 또는 명시적 다음 조작만 구간을 넘긴다.
- 5↔10분 요청 순간 시작·길이 버튼 잠금, 이전 prefetch 중단, 이전 GET 응답 무효화. 응답 generation으로 폴링 재시작, 새 첫 Blob 확인 후 열기. 실패 시 GET으로 실제 세대를 확인한 후 해당 세대만 복원한다. 같은 세대 진행 중 미생성 구간에서는 BGM도 대기한다. 폴링 3회 연속 실패 시 연결 안내·재조회 버튼을 표시한다.
- visibilitychange(hidden)에서 낭독·BGM·쉼 타이머를 멈추고 진행 위치를 보존한다. 보일 때 명시적 탭으로만 재개한다. 페이지 이탈·재생 허용 단계 종료·생성 세대 변경 시 fetch를 abort하고 Blob URL을 해제하며 이벤트·타이머·오디오를 정리한다. 구세대 콜백은 현재 재생기에 적용하지 않는다.
- Blob은 공유 미디어 캐시 의존을 제거하며 다음 구간까지의 메모리만 사용한다. 되돌릴 비용은 재생 어댑터와 프리로드 교체다. TTL·DB 오디오 형식 변경은 필요 없다.

## T4. 읽기와 조작

- .aim-root 아래 h1/h2/h3/p/span/button/input 및 placeholder에 역할 색을 직접 연결한다. 어두운 패널 본문 #EDE6F2, 보조 #D9D0E0 이상. 밝은 시트·버튼은 지역 변수로 전경을 전환하고 밝은 버튼은 #5F0080. `:where(.aim-root) :where(button)` 리셋으로 컴포넌트의 color/background/border/padding이 이기게 한다. 자식 span·아이콘도 해당 버튼 전경을 따른다. CTA·마이크·보내기·재생·전화·선택 칩·disabled를 실제 계산 색으로 판정한다.
- 모바일 <768은 단열, 자연 스크롤과 하단 조작. 태블릿 768–1199는 넓은 대화 영역과 요약·구성 카드의 재배치. 데스크톱 ≥1200은 왼쪽 대화·준비·재생 무대, 오른쪽 현재 단계에서 이미 확보한 이야기 요약·명상 구성·자막. 동의는 모달, crisis·limit·error는 읽기 폭을 제한하고 관련 행동만 둔다. 상세 비율은 승인 시안 기준. 홈 카드의 스타일은 홈 범위에서 점검한다.
- 브랜드 #5F0080/#6E1A8C/#B373EF/#D2AEFC/#F5EDFC/#01F0C8, Pretendard, 반경 24/16/9999, 최소 터치 44px, 글자 크기 11.5/13/15/18/24/30px. 높이를 clamp()/dvh로 강제하지 않는다. 시트는 최초 포커스·Tab 순환·취소 후 복귀, 배경 inert. finish 실패는 소감 보존 후 재시도 또는 ‘저장하지 않고 홈으로’ 선택. CSS·화면별 배치는 해당 라우트에 국한되어 되돌릴 때 전역 토큰 이관이 없다.

## T5. 계측과 인수

dev에서만 구조화된 console.info를 공통 함수로 발행한다. `transition`은 path(tool/transcript/text/button), result(accepted/blocked/failed), `narration`은 index·attempt(0/1)·reason(http/media/network/gesture)·result(error/recovered/paused)를 가진다. 같은 전환·재생 시도에서 이벤트를 한 번씩 낸다. dev 브라우저 로그를 이벤트명·경로·결과로 집계한다. 회원·세션 ID, 발화, 서명 URL, 토큰, 예외 전문은 제외한다. 서버 변경 없이 제거 가능한 계측이다. 실제 dev 모델 및 브라우저 확인 결과는 구현 뒤 테스트 기록에 남긴다.
