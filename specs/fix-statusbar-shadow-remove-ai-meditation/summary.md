# [FIX] 상태바 경계와 AI 명상 진입점 수정 결과

기준 커밋은 `c0e912db`이다. 원인 분석과 구현 전 검증 기준은 `158d1544`에 커밋했다.

## iOS 상태바

- iPhone 18 Pro 시뮬레이터(iOS 27.2)에서 합성 회원의 ‘나의 리포트’를 열어 원인을 격리했다. 동일한 앱에서 웹뷰의 `topEdgeEffect.isHidden`만 바꾸자 상태바 아래에서 보이던 띠가 사라졌다. 실제 수정 전후 앱도 각각 로컬에서 빌드해 같은 결과를 확인했다.
- `MBBridgeViewController.capacitorDidLoad()`에서 iOS 26 이상 앱 공통 WKWebView의 상단 스크롤 효과만 끈다. 상태바 배치·배경·아이콘 스타일과 웹 헤더 CSS는 기존 설정을 사용한다.
- 390×844 브라우저에서 상단 47px·하단 34px 안전 영역을 모의했다. 공통 헤더는 전후 58px이며 배경·위치가 일치했다. 헤더·가상 요소·인접 스크롤 영역의 `box-shadow`, `background-image`, `backdrop-filter`는 전후 모두 `none`이다. 헤더 하단 테두리는 0px이다. 네이티브 픽셀 비교에서 상태바 배경은 흰색으로 같고, 경계 아래 배경 샘플은 수정 후 `#FAF9FC`로 일정했다.

## AI 명상

- 기존·UI v2 회원 사이드바, 두 하단 내비게이션과 공용 스와이프 메뉴, 기존·UI v2 회원 홈의 배너 연결을 제거했다. 리포트·설정·클래스 및 코치·기관관리자 메뉴에서 별도 AI 명상 진입점은 발견되지 않았다.
- `/app/ai`, `/ai-meditation`, `/app/ai-meditation` 및 하위 URL은 `/app`으로 replace 이동한다. dev 웹의 `VITE_AI_MEDITATION_ENABLED`는 `false`다. 기존 `/app/chat`·`/app/chat/lucy` 동작, 명상 내부 페이지·카드·플래그, 서버 설정·API·기존 데이터·스펙을 보존했다.
- 390px에서 홈·내 클래스·대화·리포트·설정 다섯 탭이 한 줄로 표시되며 터치 영역은 약 71×64px이다. 브라우저에서 다섯 화면, 루시 대화 직접 진입, 명상 주소 네 가지의 홈 이동을 확인했다.

## 검증

- 신규 Vitest 10건은 수정 전 요구사항 단언에서 모두 실패했고 수정 후 모두 통과했다. 두 홈·사이드바와 두 하단 바를 각각 렌더하고, 실제 `App`의 라우트 설정으로 직접 진입과 replace를 단언한다.
- 기존 SDD-338의 공개 경로 테스트는 dev 웹 플래그 비공개 및 두 홈의 카드 연결 제거 단언으로 바꿨다. 실제 홈 리다이렉트는 신규 테스트에서 확인한다. SDD-339의 명상 메뉴 표시 단언은 다섯 탭 순서 및 대화 보존으로 바꿨다. 별도로 렌더한 내부 카드와 명상 동작 테스트를 유지했다.
- 관련 Vitest 27파일 707건 통과. 기존 홈 레이아웃 테스트를 범위에 포함하면 28파일에서 715건 통과, 1건 실패다. 해당 실패(SDD-221 클래스 카드 4개 기대, 7개 렌더)는 기준 커밋에서도 동일하게 재현됐다.
- `tsc -b`, 로컬 Vite 번들, iOS 시뮬레이터 빌드 통과. 독립 검토에서 차단 결함이 발견되지 않았다.
- 전체 Vitest는 실행하지 않았다. 별도 실행한 SDD-234 측정 테스트는 합성 API에 `/auth/users/me`와 `/reports/counts` 응답이 없어 실패했다. 390px 회원·코치 홈 측정에서 기준 커밋과 수정본의 누락 엔드포인트와 측정 결과가 일치했다. 테스트가 갱신한 추적 파일은 기준 상태로 복원했다.
- 실기기 및 TestFlight dev 빌드 33은 미검증이다. TestFlight 반영에는 네이티브 앱 재빌드와 새 빌드 업로드가 필요하다.

## 캡처

- 390×844 홈·하단 탭 — [수정 전](captures/home-before.png), [수정 후](captures/home-after.png)
- 390×844 리포트 — [수정 전](captures/reports-before.png), [수정 후](captures/reports-after.png)
- iOS 시뮬레이터 리포트 — [수정 전](captures/ios-reports-before.png), [수정 후](captures/ios-reports-after.png)
- 측정값 — [브라우저 수정 전](captures/computed-before.json), [브라우저 수정 후](captures/computed-after.json), [iOS 픽셀](captures/ios-pixels.json)
