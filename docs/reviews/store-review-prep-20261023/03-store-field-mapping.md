# 03. 스토어 제출 필드별 매핑표 (Apple / Google) — 2026-10-23

- 기준: develop @ c90ea4cb (메인 체크아웃, 읽기 전용). 제품 코드·콘솔 변경 없음.
- 태그: [확인](파일:줄) / [미확인] / [추정]. 분류: 차단 / 권고 / 확인완료 / 미확인.
- 이 문서는 **초안·점검표**다. 심사 통과 보장·법률 확정 아님. 콘솔 입력·제출은 하지 않았다.
- 원본 `specs/sdd-220-store-review-readiness/appstore-metadata.md` 는 수정하지 않고 확장했다.
- 외부 공식 문서(Apple App Privacy / Google Data safety 등)는 **오늘 직접 조회하지 못했다(검증 제한)**. 아래 정책 명칭·조항은 일반 지식 기준이므로 제출 전 콘솔의 실제 질문 문구로 재확인한다. 참고 URL(확인일 미조회): developer.apple.com/app-store/app-privacy-details/, developer.apple.com/app-store/review/guidelines/ (5.1.1(v), 4.8, 1.2, 2.5.4), developer.apple.com/documentation/bundleresources/privacy-manifest-files, support.google.com/googleplay/android-developer/answer/10787469 (Data safety), /answer/13327111 (계정 삭제), /answer/13392821 (포그라운드 서비스).

---

## 0. 요약 (결론 먼저)

| # | 분류 | 내용 |
|---|---|---|
| 1 | **차단** | 공개 방침에 "확인 필요" 문구 잔존 — `frontend/src/lib/privacy-policy.ts:31-34`(국가·보유기간 "확인 필요"), `:41`·`:44`·`:105`(법무 확정 필요). 스토어 개인정보 URL로 쓰기 전 확정·정리 필요 (B1 재확인: 유효) |
| 2 | **차단** | 긴급연락처 비어 있음 — `frontend/src/lib/legal-copy.ts:8` `TODO_VERIFIED_CRISIS_CONTACTS=[]`, `crisis-help-page.tsx` "게시할 예정" 문구. 번호는 이 문서에 쓰지 않음 (B3 유효) |
| 3 | **차단** | 심사용 운영 계정·샘플 없음 — `backend/scripts/seed_store_review.py:14-23` 격리 SQLite 전용, 운영 실행 경로 없음 (B5 유효). 운영에 전용 심사 계정 생성 필요 |
| 4 | **차단(권고 상한)** | `PrivacyInfo.xcprivacy` 의 목적이 전 항목 AppFunctionality 단일 — 선택 연구 활용(방침 제5조)은 Apple 목적 분류상 "Other Purposes"로 별도 신고 대상일 가능성 (아래 §1.2 M3) |
| 5 | 권고 | PrivacyInfo 에 PhoneNumber·PhysicalAddress·SensitiveInfo 선언 — 실제 수집 코드 근거 일부 미확인(§1.2 M1) |
| 6 | 권고 | iOS 에 Facebook SDK 링크(미사용 소셜 로그인 플러그인 의존) — `CapApp-SPM/Package.swift` + `Package.resolved` facebook-ios-sdk 18.1.1. 제거 또는 App Privacy 영향 확인 |
| 7 | 권고 | iOS `UIBackgroundModes` `audio` 사유 입증 필요(실제 백그라운드 오디오 재생 여부 미확인) |
| 8 | 미확인 | Play 앱콘텐츠 선언 10개 미제출 — **10/22 Aside 기록, 재확인 필요**. 오늘 콘솔 확인은 로그인 세션 없음으로 불가(§7) |
| 9 | 미확인 | 비회원 코드 입장 시 만 14세 미만 차단 근거 미확인(R10) — 방침 `privacy-policy.ts:123`은 비회원이 생년월일을 입력한다고만 기재. 서버 `signup_policy_service.py:24,60`은 가입 경로용 |
| 10 | 확인완료 | 앱 내 계정 삭제(설정), 공개 웹 삭제 요청 `/account-deletion`, Sign in with Apple, AI 비공개 이중 방어, 신고·차단 UI, ITSAppUsesNonExemptEncryption=false, 권한 문구 3종 |

---

## 1. Apple (App Store Connect)

### 1.1 앱 정보·메타

| 항목 | 권장 응답 | 근거 | 미확인 | 응답 선택 시 영향 |
|---|---|---|---|---|
| 번들 ID | `com.looxidlabs.mindbreeze2` | `frontend/ios/App/App.xcodeproj/project.pbxproj:335`, `frontend/capacitor.config.ts:4` [확인] | 콘솔 앱 레코드 번들 ID 일치 | 불일치 시 업로드 거부 |
| 팀 | 법인 팀 `XJDDLS7BEH` 로 변경됨(10/18 감사의 `KWY2GD549F` 와 다름) | pbxproj:324 [확인] | 법인 멤버십 갱신 증거 | 멤버십 만료 시 제출 불가 |
| 버전/빌드 | 1.0.0 / 2 | pbxproj:333, :326 [확인] | 업로드 시 빌드 번호 증가 | — |
| 기기 | iPhone+iPad (`TARGETED_DEVICE_FAMILY="1,2"`) | pbxproj:339 [확인] | 결정 D4 iPad 지원 | iPad 스크린샷(13") 필수, 가로·세로 레이아웃 심사 대상 |
| 최소 iOS | 15.0 | pbxproj:257, `CapApp-SPM/Package.swift` [확인] | — | — |
| 카테고리 | 1차 건강 및 피트니스(권장) / 2차 라이프스타일 | appstore-metadata.md 제안 [확인] | 대표님 결정 | 건강 및 피트니스 → 건강 데이터 신고·1.4.1·5.1.3 엄격 심사. 라이프스타일 → 건강 데이터 수집 대비 카테고리 불일치 지적 가능 |
| 앱 이름 | MIND BREEZE | Info.plist `CFBundleDisplayName` [확인] | 이름 중복 | 30자 이내 |
| 지원 URL | **미확정**. 후보: 공개 웹 `https://mindbreeze.looxidlabs.com/` 의 안내 페이지 또는 `mailto` 불가(URL 필수) | `legal-copy.ts:6` 도메인 [확인] | 운영 도메인 200 응답·지원 페이지 존재 | 없는 페이지 → 2.1 거절. mindbreeze.kr 은 1.0 도메인이라 혼용 금지(R11) |
| 마케팅 URL | 선택. 위 도메인 루트 | 동일 | 운영 응답 | 비워도 됨 |
| 개인정보 URL | `https://<운영도메인>/privacy` | `frontend/src/App.tsx:178` [확인] | 운영 200·로그인 불필요·B1 문구 정리 후 게시 | "확인 필요" 문구 노출 상태로 제출하면 신고(App Privacy)와 방침 불일치 지적 |
| 사용자 개인정보 선택 URL | 계정 삭제 안내 `/account-deletion` | App.tsx:182 [확인] | 운영 200 | 선택 항목 |
| 연락처(심사용) | 대표님 지정 담당자 이름·전화·이메일 | — | 입력은 심사 연락처란에만, 공개 문서 금지 | 연락 불가 시 심사 지연 |
| 저작권/판매자 | 룩시드랩스(방침 표기) | `privacy-policy.ts` 제1조 [확인] | 법인 정식 명칭 | — |

### 1.2 App Privacy(Nutrition) ↔ PrivacyInfo.xcprivacy ↔ 실제 수집

앱 파일 `frontend/ios/App/App/PrivacyInfo.xcprivacy`: `NSPrivacyTracking=false`(:5), Tracking 도메인 없음, Required-reason API는 UserDefaults `CA92.1` 하나(:13), 수집 유형 11개(:23~) 전부 `Linked=true`, `Tracking=false`, 목적 `AppFunctionality` 단일. 핀(`pbxproj:73,157`)으로 번들 등록됨 [확인].

| Apple 데이터 유형 | PrivacyInfo 선언 | 실제 수집(코드·방침 근거) | 권장 App Privacy 응답 | 불일치/미확인 |
|---|---|---|---|---|
| 이름 | 선언 | 가입 이름 `models/user.py:113`, 방침 제2조 `privacy-policy.ts:65` [확인] | 수집·연결·추적 아님·앱 기능 | 일치 |
| 이메일 | 선언 | `user.py:112` [확인] | 동일 | 일치 |
| 사용자 ID | 선언 | `users.id`, 소셜 계정 연결 [확인] | 동일 | 일치 |
| 기기 ID | 선언 | 푸시 토큰 `/devices` 등록 `lib/native/push.ts` [확인], 방침 `:49~` | 동일(FCM 토큰) | 일치. 광고 ID(IDFA) 미수집: Info.plist 에 `NSUserTrackingUsageDescription` 없음, GoogleService-Info `IS_ADS_ENABLED=false` [확인] |
| 건강(Health) | 선언 | LINK BAND 착용 시 EEG·PPG·ACC·집중/이완/스트레스 지표(방침 `:67`), 온보딩 고민 선택(우울·불안 등 `ClientOnboardingPage.tsx:19`) [확인] | 건강 수집·연결·앱 기능(+연구 시 기타 목적) | 목적 불일치 M3 |
| 오디오 데이터 | 선언 | 클래스 녹음(동의 시) 방침 `:66` [확인] | 수집·연결·앱 기능 | 일치 |
| 사진/비디오 | 선언 | 클래스 영상(카메라 켠 경우) 방침 `:66`; 프로필 이미지 `user.py:118` [확인] | 동일 | 일치 |
| 기타 사용자 콘텐츠 | 선언 | 채팅·메모·기록지 [확인] | 동일 | 일치 |
| 전화번호 | 선언 | `user.py:117` phone 컬럼 존재. UI 입력 경로는 이번에 미추적 | 수집 시 신고 | **M1 [미확인]**: 실제 입력 UI 없으면 선언 과다 |
| 실제 주소 | 선언 | 설정 > 개인정보 선택 입력 `PersonalInfoSection.tsx:16` (address_line1/2) [확인] | 선택 입력도 "수집"으로 신고 | 일치(선택 입력이지만 신고 필요) |
| 민감 정보 | 선언 | 무엇을 가리키는지 근거 없음 | 정의(인종·종교·성적 지향 등)에 해당 항목 수집 여부 확인 | **M1 [미확인]**: 건강은 별도 유형이므로 중복 선언일 수 있음 |
| 성별·생년월일 | **선언 없음** | 비회원 입력 성별·생년월일(`privacy-policy.ts:123`), 가입 생년월일 `user.py:133` [확인] | Apple 에 생년월일 전용 유형 없음 → "기타 데이터 유형" 또는 "연락처 정보" 계열 해석 확인 필요 | **M2 불일치 가능**: 매니페스트에 대응 유형 없음 |
| 연구 목적 활용(선택 동의) | 목적에 반영 안 됨 | 방침 제5조 `:95~` 비식별 EEG 연구 활용 [확인] | 목적에 "기타 목적" 추가 | **M3 불일치**: 매니페스트 목적이 AppFunctionality 단일 |
| 충돌/성능/진단 | 선언 없음 | Crashlytics·Analytics 미연동(IS_ANALYTICS_ENABLED=false) [확인] | 수집 안 함 | 일치 |
| 위치 | 선언 없음 | 위치 권한 없음 [확인] | 수집 안 함 | 일치 |
| 연락처·검색/탐색 기록 | 없음 | 해당 코드 확인 안 됨 [추정] | 수집 안 함 | 최종 SDK 네트워크 확인 후 확정 |
| 추적 | false | ATT 미사용 [확인] | "데이터를 추적에 사용: 아니오" | 서드파티 SDK 확인 전제 |

**서드파티 SDK(Podfile.lock 아님 — Swift Package Manager 사용)**
- 이 프로젝트에는 `Podfile`/`Podfile.lock` 이 **없다** [확인: `find` 결과 0건]. 기준 파일은 `frontend/ios/App/CapApp-SPM/Package.swift` 와 `App.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved`.
- 링크되는 Capacitor 플러그인 7종: bluetooth-le 8.2.0, keep-awake 8.0.1, app 8.1.2, keyboard 8.0.6, push-notifications 8.1.3, status-bar 8.0.4, social-login(capgo) 8.5.13 [확인: node_modules package.json].
- 앱 타깃 직접 의존: `FirebaseMessaging`(`pbxproj:12,409`), `AppDelegate.swift:4-5` FirebaseCore/Messaging [확인].
- Package.resolved: firebase-ios-sdk 12.19.2, GoogleAppMeasurement 12.19.2, google-ads-on-device-conversion 3.7.0, GoogleSignIn-iOS 9.2.0, **facebook-ios-sdk 18.1.1**, GoogleUtilities, GoogleDataTransport 등 [확인].

| SDK | privacy manifest 유무 | 비고 |
|---|---|---|
| Capacitor(iOS) | 있음 [확인: `node_modules/@capacitor/ios/Capacitor/Capacitor/PrivacyInfo.xcprivacy`, CapacitorCordova 동일] | — |
| 로컬 플러그인 7종(bluetooth-le, keep-awake, app, keyboard, push, status-bar, social-login) | **없음** [확인: find 0건] | Apple 지정 "흔한 SDK" 목록 대상은 아니나, 플러그인 코드가 쓰는 Required-reason API 는 앱 매니페스트가 책임. social-login 소스가 UserDefaults 사용(`AppleProvider/TwitterProvider/TelegramProvider/OAuth2Provider.swift`) → 앱 매니페스트의 `CA92.1` 로 커버됨 [확인]. 그 외 API(파일 타임스탬프 등)는 grep 결과 0건 |
| Firebase/Google/GTM/GoogleUtilities 등 | 업스트림이 매니페스트 제공 [추정] | **[미확인]** 실제 아카이브의 `.framework` 내 `PrivacyInfo.xcprivacy` 존재는 Xcode Archive → "Generate Privacy Report"로 확인 필요 |
| Facebook iOS SDK 18.1.1 | 업스트림 제공 [추정] | **권고**: 앱은 Facebook 로그인을 쓰지 않는데 social-login 플러그인이 의존해 링크됨(`Package.swift` FacebookCore/FacebookLogin). `FacebookAppID` 키는 Info.plist 에 없음 [확인]. 제거 불가 시 심사 메모에 "미사용" 명시, 네트워크 0건 검증 |
| GoogleAppMeasurement / ads-on-device-conversion | Package.resolved 에만 존재 | 앱 타깃은 FirebaseMessaging 만 링크하므로 실링크 여부 [미확인] (패키지 해석 ≠ 링크). `IS_ANALYTICS_ENABLED=false`, `IS_ADS_ENABLED=false` [확인] |

**불일치 표시**: M1(PhoneNumber·SensitiveInfo 근거 불명), M2(성별·생년월일 대응 없음), M3(연구 목적), M4(Facebook SDK 링크 vs "SDK 없음" 주장).

### 1.3 연령 등급 질문 (권장 응답, 실제 질문 문구는 콘솔에서 재확인 — 2025년 개편 설문 기준 추정)

| 질문 주제 | 권장 | 근거/이유 |
|---|---|---|
| 사용자 생성 콘텐츠·메시지(채팅) | 예 (신고·차단 있음) | `components/chat/report-dialog.tsx` [확인] |
| 건강/웰니스 주제 | 예 (명상·웰니스·참고 지표) | 앱 성격 |
| 정신건강/의료 정보 제공 | 보수적으로 "있음 — 의학 정보 아님" 쪽 확인 | 시판 문구에 진단·치료 표현 금지 유지. 실제 질문 의미 확인 후 선택 |
| 폭력·성적 콘텐츠·도박·약물·공포 | 없음 | 해당 기능 없음 [확인] |
| 인앱 구매·광고 | 없음 | 결제 코드 없음, `privacy-policy.ts:47` |
| 연령 제한 앱 내 통제 | 만 14세 가입 제한 | `lib/auth/age.ts:3`, 약관 `terms-page.tsx:5` [확인] |
| 결과 등급 | 위 응답으로 산출된 등급 수용. **가입 제한(14세)과 등급이 같다고 가정하지 않는다** | appstore-metadata.md 지침 |

### 1.4 암호화·권한·백그라운드

| 항목 | 권장 응답 | 근거 | 미확인 | 영향 |
|---|---|---|---|---|
| ITSAppUsesNonExemptEncryption | `false` | `Info.plist:70-71` [확인] | 앱이 HTTPS/TLS·표준 암호화만 사용하는지 최종 확인(자체 암호화 알고리즘 없음 [추정]) | true 로 바꾸면 수출 규정 서류 요구 |
| UIBackgroundModes `bluetooth-central` | 유지, 사유: 수업 중 화면 잠금/앱 전환에도 LINK BAND 연결·측정 유지(선택 기능) | `Info.plist:59-62`, SDD-222 [확인] | 실기기에서 잠금 중 유지 시연 영상 | 근거 약하면 2.5.4 거절 |
| UIBackgroundModes `audio` | 사유: 수업 음성(LiveKit)·명상 오디오가 잠금/전환 시 끊기지 않도록 playback 세션 유지 | `AppDelegate.swift:19-27`(.playback 카테고리) [확인] | **실제 백그라운드 오디오 재생 시나리오 시연 필요** (재생 없이 모드만 있으면 거절 위험) | 근거 부족 시 제거 권고 |
| NSBluetoothAlwaysUsageDescription | 현 문구 유지(한글). "허용하지 않아도 밴드 없이 이용 가능" 포함 | `Info.plist:64-65` [확인] | 영어 병기 없음(기본 개발 언어 ko) | 심사 단말 언어에 따라 한글 노출 |
| NSCameraUsageDescription | 현 문구 유지 | `:66-67` [확인] | — | — |
| NSMicrophoneUsageDescription | 현 문구 유지 | `:68-69` [확인] | — | — |
| 푸시 | `aps-environment=$(APS_ENVIRONMENT)`, 첫 알림 맥락에서 요청 | `App.entitlements` [확인] | 요청 시점(로그인 직후 자동 → 사전 안내 도입됨 `permission-guide.tsx`) 실기기 확인 | — |
| Sign in with Apple | 활성 | `App.entitlements` `applesignin` [확인], `LoginPage.tsx:232,290` | 서버 aud·키 운영 설정 | 4.8 충족 |
| Associated Domains | 없음 | entitlements [확인] | 초대 링크 앱 열기 불가 | 기능 한계 |

### 1.5 계정 삭제·UGC·기타 심사 요건

| 항목 | 권장 응답 | 근거 | 미확인 | 영향 |
|---|---|---|---|---|
| 앱 내 계정 삭제 경로 | 설정 > 계정 삭제(회원 `ClientSettingsPage.tsx:163`, 진행자 `SettingsPage.tsx:312`) → 재인증 후 `DELETE /me` | `components/settings/account-deletion.tsx:85`, `backend/app/api/v1/account.py:116` [확인] | 운영 실동작·Apple 토큰 철회(R2) | 5.1.1(v) 충족 근거 |
| 삭제 약속 vs 실행 | 방침은 "30일 후 영구 삭제" | `privacy-policy.ts:40`; 스위프 `account_deletion_sweep_enabled=False`(`backend/app/config.py:57`) [확인] | 운영 값 [미확인] | **차단(B2)**: 스위프 off 로 출시하면 방침과 실제 불일치 |
| 웹 삭제 요청 | `/account-deletion` (로그인 불필요) | `App.tsx:182`, `account-deletion-page.tsx` [확인] | 운영 200 | Play 필수 URL 로도 사용 |
| 신고·차단 | 채팅 신고 → 상호 차단 | `report-dialog.tsx:1,140` [확인] | 운영팀 대응 절차·알림 경로(R3) | 1.2 UGC |
| 결제 | 앱 내 판매·외부결제 없음. 기관 도입은 앱 밖 계약 | appstore-metadata.md, `legal-copy.ts` 결제어 금지 목록 [확인] | — | 3.1.x 설명용 |
| 소셜 로그인 | Google + Apple + 이메일 | `LoginPage.tsx` [확인] | — | 4.8 |

### 1.6 App Review Notes · 데모 계정

- 계정값 자체는 쓰지 않는다. **"전용 심사 계정 생성 필요"** — 진행자 1 + 회원 1, 운영 서버에 새로 생성, 합성 데이터만, 실고객 데이터 금지, 2FA·이메일 인증 없이 로그인 가능해야 함. 비밀번호는 App Store Connect 심사 정보란에만 입력(문서·로그 금지).
- 현 시드 `seed_store_review.py` 는 SQLite 격리 DB 전용(`:14-23`)이라 운영에 쓸 수 없음 [확인] → 운영 계정·샘플 준비는 별도 승인 필요(B5).
- 심사 메모 전문(한/영)은 §5 참조.

---

## 2. Google (Play Console)

### 2.1 앱 정보·콘텐츠

| 항목 | 권장 응답 | 근거 | 미확인 | 영향 |
|---|---|---|---|---|
| 패키지명 | prod `com.looxidlabs.mindbreeze2` (dev 는 `.dev`) | `android/app/build.gradle:17,42` [확인] | Play 앱 레코드 | — |
| google-services.json | prod 패키지 클라이언트 포함(레거시 `com.looxidlabs.mindbreeze` 포함 4개) | 파일 구조 [확인](키 값은 열람하지 않음) | prod 빌드가 prod Firebase 프로젝트 가리키는지(B6) | 푸시 오작동 |
| targetSdk | 36 / minSdk 24 | `variables.gradle` [확인] | — | — |
| 카테고리 | 건강 및 피트니스(권장) | appstore 제안 | 대표님 결정 | Health 선언 연동 |
| 지원 이메일 | `admin-mindbreeze@looxidlabs.com` | `legal-copy.ts:4` [확인] | 수신 확인 | Play 필수 |
| 웹사이트 | 선택 | — | 운영 도메인 | — |
| 개인정보처리방침 URL | `https://<운영도메인>/privacy` | `App.tsx:178` | 운영 200·B1 정리 | 필수 |
| 광고 포함 여부 | **아니오** | IS_ADS_ENABLED=false, 광고 SDK 없음, `privacy-policy.ts:47` [확인] | — | — |
| 광고 ID(AD_ID) 사용 | **아니오 선언**. 매니페스트에 `AD_ID` 권한 없음 [확인] | `AndroidManifest.xml` | 병합 매니페스트(`merged`)에서 AD_ID 가 추가되지 않는지 AAB 확인 [미확인] | 다르면 정책 위반 |
| 앱 서명 | Play App Signing(업로드 키 로컬 `keystore.properties`) | `build.gradle:3-9,29-36` [확인] | 키 보관·백업 | 분실 시 업데이트 불가 |
| 암호화 | 표준 TLS 만 사용 | — | — | Play 는 별도 수출 설문 없음(앱 내 Data safety "전송 중 암호화 예") |

### 2.2 Data safety (전 항목)

공통 응답: 전송 중 암호화 **예**(TLS, `privacy-data` 규칙) / 사용자가 데이터 삭제 요청 가능 **예**(앱 내 + 웹 URL `/account-deletion`) / 독립 보안 검토 **미확인→아니오** / "데이터 수집 안 함" 일괄 선택 금지.

| Google 범주 > 유형 | 수집 | 공유 | 필수/선택 | 목적 | 근거 | 미확인·주의 |
|---|---|---|---|---|---|---|
| 개인 정보 > 이름 | 예 | 아니오 | 필수 | 앱 기능·계정 관리 | `user.py:113` | — |
| 개인 정보 > 이메일 | 예 | 아니오 | 필수 | 앱 기능·계정 관리·커뮤니케이션 | `user.py:112` | Resend 는 서비스 제공업체(처리자) 예외 해석 — 법무 확인 |
| 개인 정보 > 사용자 ID | 예 | 아니오 | 필수 | 앱 기능 | — | — |
| 개인 정보 > 주소 | 예 | 아니오 | 선택 | 앱 기능 | `PersonalInfoSection.tsx:16` | 선택 입력 |
| 개인 정보 > 전화번호 | **미확인** | — | — | — | `user.py:117` 컬럼만 확인 | UI 입력 여부 확인 후 |
| 개인 정보 > 기타 정보(성별·생년월일) | 예 | 아니오 | 가입 생년월일 필수 / 성별 선택 | 계정 관리·연령 확인 | `user.py:133`, `privacy-policy.ts:123` | — |
| 건강 및 피트니스 > 건강 정보 | 예 | 아니오 | 선택(LINK BAND·고민 선택) | 앱 기능, 연구 선택 동의 시 "분석/기타" | 방침 `:67` | 연구 목적 포함 여부 결정 |
| 건강 및 피트니스 > 피트니스 정보 | 해당 낮음 | — | — | — | — | 명상 기록 해석 확인 |
| 메시지 > 앱 내 메시지 | 예 | 아니오 | 선택 | 앱 기능 | 채팅 | — |
| 사진 및 동영상 | 예(영상, 프로필 사진) | 아니오 | 선택 | 앱 기능 | 방침 `:66` | — |
| 오디오 > 음성/사운드 녹음 | 예 | 아니오 | 선택(회차별 동의) | 앱 기능 | `RecordingConsentCheck.tsx` | — |
| 앱 활동 > 앱 상호작용·기타 사용자 생성 콘텐츠 | 예(기록·리포트) | 아니오 | 필수 | 앱 기능 | — | 분석 목적 수집 여부 [미확인] |
| 앱 정보 및 성능 > 비정상 종료 로그·진단 | **아니오** (Crashlytics/Analytics 없음) | — | — | — | `GoogleService-Info IS_ANALYTICS_ENABLED=false` [확인] | FCM 자체 수집은 아래 |
| 기기 또는 기타 ID | 예(FCM 토큰) | 아니오(처리자 예외 검토) | 선택(알림) | 앱 기능 | `lib/native/push.ts` | FCM 이 Google 에 전달 → "공유"로 볼지 법무 확인 |
| 위치·연락처·결제·파일/문서·캘린더·웹 탐색 | 아니오 | — | — | — | 권한 없음 [확인] | — |
| 재무 정보 | 아니오 | — | — | — | 결제 코드 없음 [확인] | — |

**공유 판단**: AWS S3·Resend·FCM·LiveKit 은 "서비스 제공업체" 예외 해석 대상. 방침(`privacy-policy.ts:31-34`)에 수탁자 법인·국가가 "확인 필요"로 남아 있어 신고안 확정 불가 [미확인].

**불일치 후보(Android)**: 같은 사용자 데이터를 Apple 은 기타 목적(연구)으로, Google 은 목적 선택지가 달라 두 스토어의 목적 신고를 같은 기준으로 맞춰야 한다.

### 2.3 Health apps declaration · 앱 액세스 · 콘텐츠 등급 · 타깃 연령

| 항목 | 권장 응답 | 근거 | 미확인 | 영향 |
|---|---|---|---|---|
| Health apps declaration | 작성 대상으로 보고 "건강·웰니스(명상·스트레스 관리 참고)" 쪽으로 신고. 의료기기·진단·치료 앱 **아님** | `legal-copy.ts:2-3` 문구, EEG 지표 수집 | 콘솔 양식의 실제 선택지 | 잘못 "의료" 선택 시 추가 증빙 요구, "해당 없음" 시 건강 데이터 신고와 모순 |
| 앱 액세스(로그인 필요) | "일부/전체 기능이 제한됨 — 로그인 필요" 선택, 안내란에 심사 계정 정보 및 밴드 없는 경로 기재 | §1.6 | **전용 심사 계정 생성 필요**, 미생성 시 제출 불가 | 심사 거절의 주 원인 |
| 콘텐츠 등급(IARC) | 사용자 생성 콘텐츠·상호작용 **예**(채팅), 건강/웰니스 정보 예, 폭력·성·도박 없음 | 채팅 신고 있음 | 결과 등급 | 등급 결과가 14세 정책과 다를 수 있음 |
| 타깃 연령 | **16–17, 18+ 선택 권장.** 13–15 선택 시 13세가 포함되어 만 14세 가입 제한과 어긋남 | `age.ts:3`, `terms-page.tsx:5` [확인] | 대표님 결정(14–15세 이용 허용 여부) | 5세 이하~12세 포함 시 Families 정책 적용 → 금지 |
| 앱콘텐츠 선언 10개 | **10/22 Aside 기록, 재확인 필요**(미제출이라는 기록. 현재 사실로 단정 안 함) | 오늘 콘솔 접근 불가(§7) | 콘솔 > 앱 콘텐츠 | 미제출 시 출시 불가 |
| 정부 앱/뉴스/금융/VPN 등 | 해당 없음 | — | — | — |

### 2.4 권한 목록 (AndroidManifest.xml 줄 기준)

| 권한 | 줄 | 용도 | 비고 |
|---|---|---|---|
| BLUETOOTH, BLUETOOTH_ADMIN (maxSdk 30) | 49-50 | 구형 BLE | — |
| ACCESS_FINE_LOCATION (maxSdk 30) | 50 | Android 11 이하 BLE 스캔 필수 | Data safety 위치 "수집 안 함" 유지(위치 미저장) |
| BLUETOOTH_SCAN(neverForLocation) | 51 | LINK BAND 검색 | — |
| BLUETOOTH_CONNECT | 52 | 연결 | — |
| POST_NOTIFICATIONS | 53 | 알림 | — |
| INTERNET | 56 | — | — |
| FOREGROUND_SERVICE / _CONNECTED_DEVICE / _MICROPHONE | 59-61 | 수업 중 BLE·음성 유지 | §2.5 |
| WAKE_LOCK | 62 | 화면 켜짐 유지 | — |
| RECORD_AUDIO, CAMERA, MODIFY_AUDIO_SETTINGS | 68-70 | 화상 수업·동의 녹음/녹화 | `uses-feature` required=false |
| ACCESS_COARSE_LOCATION | 제거(`tools:node="remove"`) | — | — |

(줄 번호는 `grep -n` 결과 기준 근사. 변경 시 재확인.) 광고 ID·읽기 외부저장소·연락처 권한 없음 [확인].

### 2.5 포그라운드 서비스 유형 선언·설명 영상

- 서비스: `io.capawesome...AndroidForegroundService`, `foregroundServiceType="connectedDevice|microphone"` (`AndroidManifest.xml:33`) [확인].
- 시작 시점: 수업 중 `lib/native/background-session.ts:100-120`. 마이크 타입은 진행자 온라인 수업 음성 송출 시에만, 거부되면 connectedDevice 로 폴백 [확인].
- Play 선언 문구(초안): connectedDevice — "사용자가 선택한 LINK BAND(BLE 뇌파 밴드)와의 연결·데이터 수신을 수업 중 화면이 꺼져도 유지." microphone — "진행자가 온라인 수업에서 음성을 송출하는 동안 앱이 백그라운드로 가도 음성 유지."
- 설명 영상(유형별 1개, 각 30~60초): ① LINK BAND 연결 → 수업 시작 → 화면 잠금/앱 전환 → 알림에 서비스 표시 → 복귀 시 연결 유지 → 종료 시 서비스 알림 사라짐 ② 진행자 온라인 수업 마이크 켬 → 앱 전환 → 음성 유지 알림 → 종료. **영상은 아직 없음 [미확인]**.

### 2.6 계정 삭제 · 지원

| 항목 | 응답 | 근거 |
|---|---|---|
| 앱 내 삭제 경로 | 설정 > 계정 삭제 | §1.5 |
| 웹 삭제 URL | `https://<운영도메인>/account-deletion` | `App.tsx:182` [확인]. 운영 200 [미확인] |
| 삭제 범위 안내 | 30일 유예 후 영구 삭제, 타인·기관 공용 자료·법정 보관 예외 | `account-deletion-copy.ts` [확인]. 스위프 off 문제(B2) |
| 일부 데이터만 삭제 옵션 | 제공 안 함 | — |

---

## 3. 불일치·위험 일람 (신고안 ↔ 실제)

| ID | 분류 | 내용 | 근거 |
|---|---|---|---|
| X1 | 차단 | 방침 공개본에 "확인 필요" 잔존 | `privacy-policy.ts:31-34,41,44,105` |
| X2 | 차단 | 삭제 약속(30일) vs 스위프 기본 off | `config.py:57`, `env-manifest.tsv:13`(retention) |
| X3 | 차단 | 긴급연락처 비어 있음 | `legal-copy.ts:8` |
| X4 | 차단 | 심사 운영 계정·샘플 부재 | `seed_store_review.py:14-23` |
| X5 | 권고 | PrivacyInfo 목적 단일(연구 선택 활용 누락) | `PrivacyInfo.xcprivacy` 전 항목 |
| X6 | 권고 | PrivacyInfo 에 Phone·SensitiveInfo 선언, 성별·생년월일 대응 없음 | 위 §1.2 |
| X7 | 권고 | Facebook iOS SDK 링크(미사용) | `Package.swift`, `Package.resolved` |
| X8 | 권고 | AI 비공개 이중방어이나 운영 GEMINI_API_KEY 잔존, 녹음 원본은 수집 지속 | `env-manifest.tsv:30`, `ai_features.py` [확인], 방침 `:66` |
| X9 | 권고 | iOS `audio` 백그라운드 사유 입증 | `AppDelegate.swift:19-27` |
| X10 | 권고 | 비회원 만 14세 미만 차단 근거 미확인 | `privacy-policy.ts:123` |
| X11 | 미확인 | Apple 토큰 철회(R2) | `account.py:116` 부근 |
| X12 | 미확인 | prod 빌드가 dev API 혼입 가능성(B6) | `package.json build:prod`(`scripts/check-release-bundle.mjs`) — `.env.*` 값은 읽지 않음 |
| X13 | 미확인 | Play 앱콘텐츠 선언 10개 미제출 — 10/22 기록, 재확인 필요 | §7 |
| X14 | 권고 | 의료 표현 라벨(임상심리상담·최면, 우울증 선택지) | `ClientOnboardingPage.tsx:19`, 라벨 다수 |

---

## 4. 심사용 계정·BLE 없는 체험·장비·시연 계획

**계정**: 전용 심사 계정 생성 필요(진행자 1·회원 1, 합성 데이터, 실고객 데이터 금지, 심사 기간 동결·삭제 금지 담당자 지정). 탈퇴되면 복구하지 않고 새 이메일 계정으로 대체(appstore-metadata.md).

**BLE 없이 가능한 경로**: 로그인 → 체험 및 밴드 신호(`/playground`, `PlaygroundPage.tsx:127` 제목 "체험 및 밴드 신호", 로그인 필요 `App.tsx:313`) → 체험 모드(예시 데이터) 토글(`PlaygroundPage.tsx:39-43` `useMock`) → 움직이는 파형·스펙트럼·추정 참고 지표·명상 시뮬레이터 → 종료 시 저장 안 됨. "예시 데이터" 표기 `ConnectionPanel.tsx`, `useBand.ts`. 저장된 예시 리포트는 운영 계정에 합성 클래스·리포트가 있어야 열람 가능 → **운영 샘플 미준비 [미확인]**. 공개 샘플 `/reports/sample`(`App.tsx:261`) 이 로그인 없이 확인 가능.

**필요 장비**: iPhone 실기기 1(최소 iOS 15) + iPad 1, Android 실기기 1(Android 13+, 14+ 권장 — 포그라운드 서비스 시연), LINK BAND 2.0 1대 + 충전, 삼각대/화면녹화, 테스트용 Wi-Fi, 심사용 계정, 진행자 단말 1(회원 단말과 클래스 진행).

**시연 영상 계획 (총 약 6분, 스토어 제출 첨부용 비공개 링크)**

| 분 | 시나리오 | 확인 포인트 |
|---|---|---|
| 0:00–0:40 | 앱 실행 → 로그인(이메일) → Sign in with Apple 버튼 존재 표시 | 회원 홈 진입 |
| 0:40–1:30 | 설정 > 알림/권한 안내 → 카메라·마이크·블루투스 권한 팝업(허용/거부 후 동작) | 거부해도 앱 이용 가능 |
| 1:30–2:30 | 체험 및 밴드 신호 → 체험 모드(예시 데이터) → 파형·지표·"예시 데이터입니다" 띠 → 종료 | 저장 없음, 의료 표현 없음 |
| 2:30–3:30 | 회원 클래스 입장 → 녹음·녹화 필수 동의 화면 → 입장 → 채팅 신고·차단 | UGC 통제 |
| 3:30–4:30 | LINK BAND 실측 연결 → 변화 → 끊김 → 재연결 (선택 기능임을 자막) | BLE, 백그라운드(화면 잠금) |
| 4:30–5:15 | 저장된 예시 리포트 열람, "추정 참고 지표" 고지 | 점수 환원 없음(서사·변화량) |
| 5:15–6:00 | 설정 > 계정 삭제 → 재인증 화면까지 → **실행하지 않고** 취소, 웹 `/account-deletion` 안내 | 5.1.1(v) |
| Android 별도 | 포그라운드 서비스 영상 2개(§2.5) | Play 선언용 |

---

## 5. 스토어 텍스트 초안 (제출 전 검수 필요, 사용자 공개 페이지에는 반영하지 않음)

금지어 점검: 진단·치료·효능·의료기기·처방·질병 미사용. 긴급연락처 번호 미기재. AI 기능은 **현재 미제공** 기준.

### 5.1 앱 이름·부제·키워드
- 앱 이름: `MIND BREEZE` (30자 이내)
- 부제(Apple, 30자 이내): `기관과 함께하는 명상과 활동 기록`
- 프로모션 문구(170자 이내, 선택): `기관의 진행자와 함께 명상 클래스에 참여하고, 나의 활동 기록을 확인해 보세요. LINK BAND 연결은 선택 사항입니다.`
- 키워드(Apple, 쉼표 포함 100바이트 이내 — 한글 3바이트 환산 주의, 입력 시 길이 확인): `명상,호흡,마음챙김,이완,집중,클래스,기록,LINK BAND,뇌파`
- 카테고리: 건강 및 피트니스 / 보조 라이프스타일(결정 필요)

### 5.2 Google 짧은 설명 (80자 이내)
`기관과 함께하는 명상 클래스와 활동 기록. LINK BAND 연결은 선택입니다.`

### 5.3 긴 설명 (Apple 설명 / Google 전체 설명, 4000자 이내)

```
MIND BREEZE는 기관의 진행자와 회원이 함께하는 명상 클래스 서비스입니다.

■ 이런 점이 좋아요
• 명상 클래스에 온라인으로 참여하고, 진행자와 함께 호흡과 마음 챙김 시간을 가져요.
• 클래스가 끝나면 내 활동 기록과 리포트를 확인할 수 있어요.
• 클래스 안에서 진행자와 대화를 나누고, 불편한 내용은 신고·차단할 수 있어요.

■ LINK BAND는 선택이에요
• LINK BAND(뇌파 측정 밴드)를 연결하면 집중도·이완도·스트레스 등 참고 지표를 함께 볼 수 있어요.
• 밴드가 없어도 클래스 참여와 기록 확인은 그대로 이용할 수 있어요.
• 집중도·이완도·스트레스는 추정 참고 지표이며, 점수로 평가하지 않고 변화 흐름 중심으로 보여 드려요.
• 체험 모드에서는 실제 측정값과 구분된 예시 데이터를 살펴볼 수 있어요. 체험 모드의 데이터는 기록으로 저장되지 않아요.

■ 내 정보는 내가 선택해요
• 클래스의 녹음·녹화는 회차마다 안내하고 동의를 받은 뒤에 진행돼요.
• 뇌파 수집과 연구 활용은 각각 별도의 선택 동의이며, 동의하지 않아도 클래스에 참여할 수 있어요.
• 설정에서 언제든 계정을 삭제할 수 있어요.

■ 이용 안내
• 만 14세 이상 이용할 수 있어요.
• 앱은 기관이 운영하는 클래스에 참여하는 서비스이며, 앱 안에서 결제나 구매는 이루어지지 않아요.
• 문의: admin-mindbreeze@looxidlabs.com
```

(설명에 의료 면책 문구를 넣을 때는 앱 내 고정 문구 `WELLNESS_DISCLAIMER`(`legal-copy.ts:2`)를 그대로 쓰는 것이 저장소 규칙이나, 이 문구에는 금지어가 포함되므로 스토어 설명에는 넣지 않고 앱 화면에 둔다. 결정 필요.)

### 5.4 "새로운 기능" (1.0.0)
`MIND BREEZE 첫 출시입니다. 명상 클래스 참여, 활동 기록과 리포트, 선택 연결 LINK BAND 체험 모드를 만나 보세요.`

### 5.5 App Review Notes (영문)

```
MIND BREEZE is a free app for a multi-organization (B2B) meditation-class service. Organizations onboard outside the app via contracts; there is no in-app purchase, subscription, or external payment link. The app is not specific to any single organization.

Review accounts (dedicated, synthetic data only; credentials entered in the App Store Connect "Sign-in required" fields):
- Facilitator account: [to be created before submission]
- Member account: [to be created before submission]

LINK BAND (EEG headband) is OPTIONAL and not required for any core feature. To review without hardware:
1) Log in with the member account.
2) Open "Experience & band signal" (체험 및 밴드 신호) and turn on Experience mode. A persistent banner states the data is sample data and not real measurements; nothing is saved.
3) Open Records/Reports and view the saved sample report ("Sample data · Meditation record"). It is synthetic.

Permissions: Bluetooth (only when the user chooses to connect LINK BAND), Camera/Microphone (online class video/voice; the user may keep them off), Notifications (optional). Recording of a class is done only after per-session consent screens.

Background modes: bluetooth-central keeps the optional LINK BAND connection alive while the screen is locked during a class; audio keeps class voice/meditation audio playing when the app is backgrounded or the screen is locked. [Confirm audio scenario in video before submitting.]

Account deletion: Settings > Delete account (re-authentication required); also https://<production-domain>/account-deletion. Deletion is effective immediately for access, with permanent removal after a 30-day period.

User-generated content: chat has Report-and-block; reports mutually block the users. Operations contact: admin-mindbreeze@looxidlabs.com.

Sign in: email/password, Google, and Sign in with Apple. Minimum age is 14 (enforced at sign-up).

AI features are not offered in this version. Intensity indicators (focus/relaxation/stress) are estimated reference indicators and are not medical advice.
```

### 5.6 App Review Notes (한글 요약, 내부 보관용)
- 무료 앱, 다기관 B2B, 앱 내 결제 없음. 전용 심사 계정(진행자·회원) 생성 필요, 비밀번호는 콘솔에만 입력.
- 밴드 없는 경로: 로그인 → 체험 및 밴드 신호 → 체험 모드 → 예시 리포트.
- 권한·백그라운드·계정 삭제 위치·신고 차단·AI 미제공 명시.

---

## 6. 대표님 결정이 필요한 항목

1. 스토어 카테고리(건강 및 피트니스 vs 라이프스타일) — Health 선언·심사 강도 영향.
2. Play 타깃 연령 — 16–17·18+ 권장 vs 13–15 포함(14세 정책과 충돌).
3. iOS `audio` 백그라운드 모드 유지 여부(실제 재생 시나리오 입증 vs 제거).
4. 연구 선택 활용을 스토어 신고 목적에 포함할지(Apple 기타 목적 / Google 분석·기타).
5. Facebook SDK 제거(플러그인 설정 변경) 여부.
6. 운영 전용 심사 계정·샘플 자료 생성 승인과 동결 담당자.
7. 지원 URL·마케팅 URL 확정(운영 도메인 페이지 신설 여부).
8. 삭제 스위프 on 시점(방침 약속과 정합), 법정 보관·수탁자 국가 확정(법무).

## 7. 오늘 콘솔 읽기 전용 확인 결과

- Aside 브라우저(`aside-browser` 스킬)는 이 세션의 스킬 목록에 없어 대신 Paseo 브라우저 도구를 사용했다. 이미 열린 탭 없음(`browser_list_tabs` → 빈 목록).
- Play Console(`https://play.google.com/console/u/0/developers`) 새 탭 → **로그인된 세션 없음**, 공개 소개 페이지(Google Play for business)로 이동. 쿠키 배너·로그인 링크만 노출, **아무것도 입력·클릭하지 않고** 탭 닫음. 로그인/2FA 단계 진입 전 화면에서 중단.
- App Store Connect(`https://appstoreconnect.apple.com/apps`) 새 탭 → 브라우저 호스트 등록 시간 초과(`browser_timeout`). 화면 확인 불가. 재시도하지 않음.
- 결론: **Play 앱콘텐츠 선언 10개 미제출은 10/22 기록, 재확인 필요**(콘솔 로그인 후 사람이 확인). Apple 앱 레코드·App Privacy 현재 입력 상태도 [미확인].

## 8. 다른 워커·담당에 넘길 의존

- 방침·긴급연락처·수탁자 국가 확정(법무/운영) → X1·X3 해소 후 개인정보 URL 사용 가능.
- 운영 심사 계정·샘플 생성(DEPLOY/OPS, 승인 필요) → 앱 액세스·Review Notes 완성.
- 빌드 확인(APP 창구): Xcode "Generate Privacy Report", AAB 병합 매니페스트 AD_ID/권한 확인, prod 번들 API 주소.
