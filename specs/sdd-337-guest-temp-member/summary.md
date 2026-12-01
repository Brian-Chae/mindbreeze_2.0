# SDD-337 임시 회원 dev 검증 결과

2026-12-01. 기획서와 구현 전 verify.md를 기준으로 PR #343의 develop 머지 270b294d부터 독립 검증했다. 후속 수정은 PR #344에 포함했다.

## 회귀 검증

- V1·V9는 스위치를 끄고 이전 비회원 세션 입장과 클래스 guest-memberships 실제 성공, 회원 코드 입장과 재입장 중복 방지를 검증했다.
- V2~V4·V11은 연·월만 입력받고 저장 시 해당 월 1일로 정규화한다. 첫 HTTP 응답 유실 시 참가자가 중복될 수 있어 앱이 첫 요청 전에 무작위 기기 토큰을 저장하도록 수정했다.
- V5는 수신 주소의 OTP 증빙을 확인한다. 요청 접수·리포트 생성·코치 승인 대기·발송 완료를 앱에서 구분한다.
- V6·V7은 별도 검증된 이메일로 승격 시 동일 user ID 유지, 합치기 시 양쪽 계정 인증을 시험했다.
- V8은 최초 생성 후 30일을 기준으로 한다. 동의 증빙·공동 기록을 보존하도록 정리 경로를 수정했다. dev DB에서는 드라이런만 실행했다.
- V10은 기관 회원 필터·연구 내보내기 제외를 시험했다.
- V12는 외부 플래그를 true로 지정한 실제 build:prod에서 입구 미포함을 확인했다. 릴리스 CI의 check_migrations.py가 a337temp0001 단일 head, destructive=false, 경고 0건을 반환했다.

## dev 실측

실 회원과 분리한 합성 기관·코치·회원으로 공개 HTTPS API와 dev PostgreSQL을 대조했다. 스위치 on, 이메일 워커 active를 확인했다.

| 절차 | 관찰값 |
|---|---|
| 입장·동일 기기 재입장 | HTTP 201 → 200. user ID·participant ID·만료시각 동일, 참가자 행 1개 |
| 측정·종료 | 합성 capture_stream fixture에 대한 features/batch HTTP 200, accepted 1, DB feature 1행. start·end HTTP 200 |
| 리포트 | 지정 주소만 사용. 최초 빌드에서 202 generating, 이후 참가자 sent·개인 리포트 delivery_status=sent |
| 승격 | 지정 주소가 이미 dev 가입에 사용 중. 신규 승격은 로컬 API 통합시험으로 확인 |
| 합치기 | 별도 합성 임시 계정과 로그인한 합성 정식 계정. HTTP 200, merged_sessions=1 |
| 만료 | 31일 경과 합성 fixture 1개 일치. dry-run candidates=1, purged=0 |

## 시안 및 실기기 확인

- 화면 증거는 작업 PC의 ~/.hermes/share/guest-entry-dev/에 저장했다. 390px dev 웹 로그인에서 입장 버튼을 확인했다. 웹은 버튼을 누르면 앱 안내·QR·양대 스토어 버튼으로 이동한다.
- 실기기 시험은 iOS·Android에서 첫 입장 직후 네트워크 단절·재실행, 같은 사람 재입장과 공용 기기 사용자 전환, 밴드 없이 입장, LINK BAND 연결 후 잠금·해제 및 종료 업로드, 종료 화면의 메일·가입·나중에 순으로 확인한다.
- 운영 전에는 보관 기준과 공동 녹음·전사·동의 증빙·백업의 보존 범위, 만료 자동 실행 일정을 확정한다. 소셜 가입 승격과 기기 보관 자격의 보호 저장소 적용 여부도 확인이 필요하다.

## 플랫폼 빌드와 재검증 근거

- Android 1.0.2-dev, versionCode 60. dev applicationId·서명·16KB 정렬, 임시 입구 활성화와 APK 내 dev API를 확인했다. 공개 파일과 로컬 파일의 전체 바이트가 일치했다. [APK 다운로드](https://download.mindbreeze.looxidlabs.com/dev-test/mb-dev-sdd337-vc60.apk)
- SHA-256은 `670cce63efc324ea423126eddc5e4e6802e4fea719c0f7b67cc32c2688b0fcc0`이다.
- iOS MB Dev 1.0.2 (23). 내부 TestFlight 처리 결과 22와 23 모두 VALID, 최종 23 확인 시각은 09:46 KST다. 아카이브 서명·dev API·Firebase·로그인 URL scheme·번들 JS를 확인했다. Swift 테스트 280건 중 7건 건너뜀, 실패 0건.
- 최종 통합 소스 SDD-337·회원 입장 pytest 67건, 로그인·임시 회원 Vitest 37건 통과. 독립 PostgreSQL 연결 5개가 같은 기기로 동시에 입장했을 때 회원 1명과 참가자 1행만 생성됐다. 별도 PostgreSQL 기존 비회원 회귀 41건 통과.
- Android JVM 테스트 302건 중 실패 2건은 SDD-337 직전 코드에서도 재현됐다. CoreBridgeTest의 golden replay와 BatteryPolicyTest의 배터리 면제 권한 검사다. 전체 프런트 lint는 SDD-337 수정 범위 밖에서 오류 18건·경고 7건을 보고했다.
- iPhone 17e 시뮬레이터 390×844에서 로그인·코드 확인·간단 정보 화면을 확인했다. 22에서는 스크롤 후에도 하단 고정 카드가 Apple 버튼 하단 약 21px을 가렸다. dev 입구에만 스크롤 여백을 적용한 23에서는 Apple 버튼 하단 601px, 카드 상단 722px로 겹침이 0px이고 두 버튼 모두 터치 가능했다. 7장 PNG와 시안 대조 메모는 작업 PC 증거 폴더에 보관했다.
- 합치기에서 충돌하는 동일 키 기록은 HTTP 409로 전체 롤백한다. 승격·합치기 후 기관 소속을 보존하고 만료 시 정리 작업 전이라도 계정 접근과 리포트 링크를 차단한다.
