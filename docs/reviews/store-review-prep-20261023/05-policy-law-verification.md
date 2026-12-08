# 스토어 정책·한국 법령 검증 — 2026-10-23

- 조사 기준일: **2026-10-23**. 법률 확정 의견이나 스토어 심사 통과 보장이 아닌, 공식 자료를 조회한 조사 결과다.
- 범위: Apple·Google 공식 정책과 한국 법령·공식 지침. 제품 코드·설정 수정, 운영 설정 조회·변경, 콘솔 제출·계정 삭제 실행은 하지 않았다.
- 표기: `[확인]`은 해당 출처에서 확인한 사실, `[미확인]`은 근거 또는 실행 증거가 없는 사항, `[추정]`은 적용 가능성 판단이다. **확인완료는 정책·코드 확인 범위에만 사용하며 앱 준수 완료를 뜻하지 않는다.** `차단`은 제출 준비를 멈추고 근거를 확보할 항목, `권고`는 정합성 보완, `미확인`은 적용·운영 증거 대기다.

## 현재 코드와 기존 결정의 적용 경계

| 분류 | 확인한 근거 | 이번 문서의 적용 의미 |
|---|---|---|
| 확인완료 | [확인] `specs/sdd-220-store-review-readiness/spec.md:14-36` — 만 14세 기준, 첫 출시 AI 제외, 탈퇴 30일 정책은 기존 승인 결정 | 해당 결정을 다시 묻지 않는다. [미확인] 법적 근거·실제 운영·스토어 설문 일치 여부는 별도 증거가 필요하다. |
| 차단 | [확인] `frontend/src/lib/privacy-policy.ts:31-44` — 실제 처리 국가·계약 보유기간·이전 근거의 확인 필요 문구 존재 | [미확인] 실제 계약·처리 국가·수탁자 정보를 확보해야 공개 방침·신고를 확정할 수 있다. 코드 기본값을 운영 사실로 쓰지 않는다. |
| 차단 | [확인] `frontend/src/lib/privacy-policy.ts:39` — 30일 후 삭제 약속, `backend/app/config.py:57-58` — 삭제 스위프 기본값 false·30일 | [미확인] 운영 스위프 실행·백업/공유 원본 삭제 범위 및 예외 보관 근거. 기본값만으로 운영이 꺼졌다고 단정하지 않는다. |
| 확인완료 | [확인] `backend/app/api/v1/account.py:145`, `backend/app/services/account_deletion_service.py:131-140,266-267`, `backend/app/services/apple_auth_service.py:29,245-258` — Apple 토큰 철회 호출 구현 존재, 토큰 없으면 건너뜀 | [미확인] 운영에서 철회 성공·재시도 완료 여부. 기존 브리프의 ‘토큰 철회 미확인’을 구현 부재로 재해석하지 않는다. |
| 확인완료 | [확인] `frontend/ios/App/App/PrivacyInfo.xcprivacy:5-20` — 추적 false, UserDefaults 이유 CA92.1 및 수집 유형 선언 존재 | [미확인] 모든 SDK/API의 사용 목적 정합성과 최종 아카이브 포함 여부. 파일 존재가 완전성을 증명하지 않는다. |
| 미확인 | [확인] `frontend/ios/App/App/Info.plist:59-71` — bluetooth-central/audio 및 비면제 암호화 false 선언 | [미확인] 실제 백그라운드 기능 시연과 최종 암호화 구성 검토. 선언값만으로 심사 요건 충족·면제를 확정하지 않는다. |
| 확인완료 | [확인] `frontend/android/variables.gradle:3-4` — compile/target 36; `frontend/android/app/src/main/AndroidManifest.xml:33,59-61` — connectedDevice/microphone FGS 선언 | [미확인] 최종 AAB 메타데이터·Play Console FGS 신고·실기기 동작. |
| 확인완료 | [확인] `frontend/src/lib/privacy-policy.ts:165` — 개인정보 보호책임자 안내 존재 | [미확인] 실제 지정·조직 내 책임 및 연락 채널 운영 증거. 개인정보 보호책임자 부재로 보고하지 않는다. |

## Apple 공식 정책 검증

| 분류 | 항목·공식 URL | 확인일 | 조항·확인 결과 | 마인드브리즈 적용 의미 |
|---|---|---|---|---|
| 권고 | [UGC](https://developer.apple.com/app-store/review/guidelines/#user-generated-content) | 2026-10-23 | [확인] 1.2: 필터·신고 대응·차단·연락처 | [미확인] 채팅 신고 운영 증거 필요. |
| 권고 | [의료](https://developer.apple.com/app-store/review/guidelines/#physical-harm) | 2026-10-23 | [확인] 1.4.1: 정확성 근거·방법, 의료결정 전 의사 확인 | [미확인] EEG 효능 표현·검증 근거 대조 필요. |
| 차단 | [개인정보](https://developer.apple.com/app-store/review/guidelines/#privacy) | 2026-10-23 | [확인] 5.1.1(i)~(iv): 방침·철회·최소수집·권한 존중 | [확인] 공개 방침 미확정 문구 보완 필요. |
| 권고 | [계정 삭제](https://developer.apple.com/app-store/review/guidelines/#privacy) | 2026-10-23 | [확인] 5.1.1(v): 계정 생성 시 앱 내 삭제 | [미확인] 최종 빌드 삭제 경로 입증 필요. |
| 권고 | [데이터 사용](https://developer.apple.com/app-store/review/guidelines/#privacy) | 2026-10-23 | [확인] 5.1.2(i),(ii): 제3자 AI 공유 고지·명시 허락, 목적변경 동의 | [추정] AI 재활성화 전 재검토 대상. |
| 권고 | [건강·의료 데이터](https://developer.apple.com/app-store/review/guidelines/#privacy) | 2026-10-23 | [확인] 5.1.3(i),(ii): 건강정보 광고 이용 제한·iCloud 저장 금지 | [미확인] EEG·상담 데이터 경로 대조 필요. |
| 미확인 | [로그인 서비스](https://developer.apple.com/app-store/review/guidelines/#login-services) | 2026-10-23 | [확인] 4.8: 요건 충족 동등 대안, 예외 존재 | [미확인] Google·Apple 실제 로그인 대조. |
| 미확인 | [심사 정보](https://developer.apple.com/app-store/review/guidelines/#app-completeness) | 2026-10-23 | [확인] 2.1(a), Before You Submit: 완성본·유효 URL·데모·가동 서버 | [미확인] 계정·샘플·밴드 없는 검토 경로. |
| 미확인 | [Kids](https://developer.apple.com/app-store/review/guidelines/#kids-category) | 2026-10-23 | [확인] 1.3, 5.1.4: Kids 추가 제약·아동 보호 | [미확인] Kids 신청 여부. 가입 연령과 별개. |
| 미확인 | [백그라운드 심사](https://developer.apple.com/app-store/review/guidelines/#software-requirements) | 2026-10-23 | [확인] 2.5.4: 목적에 맞는 백그라운드 사용 | [미확인] BLE·audio 필요성·재현 증거. |
| 권고 | [계정 삭제 상세 요건](https://developer.apple.com/help/app-review/guideline-reference/5-1-1-account-deletion) | 2026-10-23 | [확인] 계정 삭제 FAQ: 앱에서 시작, 단순 비활성화 불충분, 관련 데이터 삭제·법정 보유 예외·소요기간·완료 안내. 웹 완료 방식은 직접 링크; 자동 생성 guest 계정도 포함 | [미확인] 30일 정책의 실제 완료 증거·보관 예외 필요. 의료서비스라는 이유만으로 고객센터 전용 삭제 예외를 적용하지 않는다. |
| 미확인 | [Sign in with Apple 삭제 연동](https://developer.apple.com/help/app-review/guideline-reference/5-1-1-account-deletion) | 2026-10-23 | [확인] FAQ: 토큰 철회 API 사용 안내; 한국 개발자의 신규 Services ID에는 서버 알림 endpoint 요구 | [확인] 철회 코드 존재. [미확인] 실제 외부 철회 성공·서버 알림 설정 확인 필요. |
| 미확인 | [Revoke tokens REST API](https://developer.apple.com/documentation/signinwithapplerestapi/revoke-tokens) | 2026-10-23 | [검증 제한] 직접 문서는 JavaScript 안내, Markdown 열기 오류. 공식 검색 인덱스에서 POST `https://appleid.apple.com/auth/revoke`, client_id/client_secret/token/token_type_hint 확인 | [미확인] 최종 기술 명세를 재열람하고 refresh/access token 철회·오류 재처리 증거 확보. 비밀값을 문서에 기록하지 않는다. |
| 권고 | [App Privacy 상세 질문](https://developer.apple.com/app-store/app-privacy-details/) | 2026-10-23 | [확인] 자사·SDK/제3자의 데이터 유형·목적·사용자 연결·추적 질문. 기본 기능 수집도 대상이며 선택 수집이라는 이유만으로 제외 불가 | [미확인] 이메일·ID·EEG·음성·채팅·진단 로그를 실제 전송·보유와 대조. 콘솔 응답 완료는 확인하지 않았다. |
| 권고 | [Privacy manifest·SDK 요건](https://developer.apple.com/support/third-party-SDK-requirements/) | 2026-10-23 | [확인] 지정 SDK의 manifest 및 바이너리 의존성 서명 요건. Capacitor·GoogleSignIn 목록 포함 | [미확인] 최종 아카이브·SDK별 manifest와 합산 privacy report 점검 필요. |
| 미확인 | [Required reason API](https://developer.apple.com/documentation/bundleresources/describing-use-of-required-reason-api) | 2026-10-23 | [검증 제한] 직접 본문 JavaScript 안내·Markdown 오류. 공식 검색 인덱스에서 NSPrivacyAccessedAPITypes와 실제 사용에 맞는 승인 사유 확인 | [확인] 현재 CA92.1 선언 존재. [미확인] 모든 API·SDK 용도 적합성. 관행적으로 이유 코드를 복사하지 않는다. |
| 권고 | [암호화 수출 문서 판단](https://developer.apple.com/help/app-store-connect/manage-app-information/determine-and-upload-app-encryption-documentation) | 2026-10-23 | [확인] App Store Connect 암호화 질문으로 문서 필요 여부 판단 | [미확인] 최종 SDK·통신·배포 국가 기준 검토. false 선언만으로 면제를 확정하지 않는다. |
| 미확인 | [ITSAppUsesNonExemptEncryption](https://developer.apple.com/documentation/bundleresources/information-property-list/itsappusesnonexemptencryption), [수출 규정](https://developer.apple.com/documentation/security/complying-with-encryption-export-regulations) | 2026-10-23 | [검증 제한] 기술 문서 직접 본문 JavaScript 제한. 공식 검색 인덱스는 연결 SDK 포함 비면제 암호화 YES, 무암호화/면제만 NO 설명 | [미확인] 선언의 적정성은 최종 배포물 검토 후 확정. |
| 권고 | [연령등급 개편](https://developer.apple.com/news/upcoming-requirements/?id=07242025a) | 2026-10-23 | [확인] 개편 설문 응답 마감 2026-01-31 | [미확인] 기존 등급값 재사용 없이 현재 콘솔 응답 확인. |
| 권고 | [2026년 9월 추가 연령 질문](https://developer.apple.com/news/?id=tlur8uvi) | 2026-10-23 | [확인] 2026-07-09 공지: 9월부터 신규·업데이트 시 social media capability 질문 필수. social feed 등의 UGC 재배포·증폭·상호작용 설명 | [미확인] 실제 기능으로 응답. 채팅만 있다는 이유로 YES를 단정하지 않는다. |
| 미확인 | [한국 지역 등급 변경](https://developer.apple.com/news/?id=oj3r9pvw) | 2026-10-23 | [확인] 2026-08-12 공지: 10월 Games·Entertainment 맥락의 일부 콘텐츠 All→12+ 변경 | [미확인] 앱 카테고리·콘텐츠 적용 여부. 건강 앱에 자동 적용한다고 쓰지 않는다. |
| 미확인 | [UIBackgroundModes](https://developer.apple.com/documentation/bundleresources/information-property-list/uibackgroundmodes), [설정 안내](https://developer.apple.com/documentation/xcode/configuring-background-execution-modes) | 2026-10-23 | [검증 제한] 직접 본문 JavaScript 제한. 공식 검색 인덱스에 bluetooth-central의 백그라운드 BLE, audio의 가청 콘텐츠 설명 | [미확인] 녹음·통화는 AVAudioSession 구성·실기기 증거 별도 필요. 선언만으로 정당화하지 않는다. |


## Google Play 공식 정책 검증

| 분류 | 항목·공식 URL | 확인일 | 조항·확인 결과 | 마인드브리즈 적용 의미 |
|---|---|---|---|---|
| 권고 | [Data safety](https://support.google.com/googleplay/android-developer/answer/10787469?hl=en) | 2026-10-23 | [확인] Overview / Which developers / Data collection: closed·open testing 및 production 대상, internal only 예외. SDK·라이브러리·통제 WebView의 기기 밖 전송 포함 | [미확인] EEG·녹음·계정·상담·로그 흐름과 대조. AI 제외를 수집 없음으로 바꾸지 않는다. |
| 권고 | [User Data](https://support.google.com/googleplay/android-developer/answer/10144311?hl=en) | 2026-10-23 | [확인] Personal and Sensitive User Data / Prominent Disclosure & Consent: 건강·마이크·인증 정보 보호, 안전 전송·목적 제한, 예상 밖 처리는 앱 내 명시 고지와 적극적 사전 동의 | [미확인] 실제 동의 화면·처리 흐름 점검. 방침 링크만으로 별도 고지·동의를 대체하지 않는다. |
| 권고 | [Health apps declaration](https://support.google.com/googleplay/android-developer/answer/14738291?hl=en) | 2026-10-23 | [확인] Which developers / What Health features: closed·open·production 앱 응답, 건강 기능 없어도 응답. 명상·스트레스·정신건강 기능 분류 존재 | [추정] 명상·상담 기능은 건강 신고 검토 대상. 웰니스 명칭으로 신고를 면제하지 않는다. |
| 권고 | [의료·건강 정책](https://support.google.com/googleplay/android-developer/answer/16679511?hl=en) | 2026-10-23 | [확인] Health and Medical Apps: 오해·유해 기능 금지, 규제 기기는 신고·요청 시 허가 근거. 그 외 건강·의료 앱은 비의료기기 및 질환 진단·치료·완치·예방 목적 아님, 의료인 조언 안내 | [미확인] 제품 분류 근거를 먼저 확보하고 설명·화면 고지를 맞춘다. LINK BAND 의존 기능을 설명한다. |
| 미확인 | [Health Connect](https://support.google.com/googleplay/android-developer/answer/16558241?hl=en) | 2026-10-23 | [확인] Health Connect by Android Permissions / Appropriate Access / Limited Use / Minimum Scope / Transparent Notice: 건강 목적·최소 권한·용도/삭제 고지·전송 제한, 광고·신용 판단·아동만 대상 사용 제한 | [미확인] Health Connect 실제 사용 여부. BLE 수신과 구별한다. 같은 페이지의 2027-01-27 예정 위치·연락처 개정은 현행으로 적용하지 않는다. |
| 권고 | [계정 삭제·웹 URL](https://support.google.com/googleplay/android-developer/answer/13327111?hl=en) | 2026-10-23 | [확인] Overview / FAQ: 앱 내 생성·외부 생성 유도 시 앱 내 경로와 외부 웹 요청 경로 필요. 재설치 없이 요청, 앱/개발자·삭제 기능 명확, 관련 데이터 삭제·정당한 보유 예외 고지 | [미확인] 공개 URL의 실접수·본인 확인·처리업체 삭제와 완료 안내. 이메일/폼 방식 존재만으로 완료 처리하지 않는다. |
| 미확인 | [App access](https://support.google.com/googleplay/android-developer/answer/15748846?hl=en) | 2026-10-23 | [확인] Requirements for providing sign in details for review: 전체 접근 계정·영어 지침, 상시 유효·재사용·지역 독립. OTP/2FA도 재사용 가능한 심사 접근 제공 | [미확인] 역할별 합성 샘플 계정·접근 지침을 실제 확인. 고객 계정을 사용하지 않는다. |
| 권고 | [IARC 콘텐츠 등급](https://support.google.com/googleplay/android-developer/answer/9898843?hl=en) | 2026-10-23 | [확인] Content Ratings / How content ratings are assigned: 신규·활성 앱 설문, 기능 변화 시 재신고 | [미확인] 상담 주제·UGC 실제 기능 기준 응답. 콘텐츠 등급은 아동 개인정보 요건의 대체물이 아니다. |
| 권고 | [Target audience and content](https://support.google.com/googleplay/android-developer/answer/9867159?hl=en) | 2026-10-23 | [확인] Fill out / About target age groups: 실제 설계에 적합한 연령 선택. 아동 대상 포함 시 Families·국가별 기준 적용 | [미확인] 비회원 코드 입장까지 만 14세 정책 실효성 확인. 콘솔에서 성인만 선택하는 것으로 해결하지 않는다. |
| 권고 | [포그라운드 서비스 선언](https://support.google.com/googleplay/android-developer/answer/13392821?hl=en), [Device and Network Abuse](https://support.google.com/googleplay/android-developer/answer/16559646?hl=en) | 2026-10-23 | [확인] Foreground service requirements for Android 14 / Declaring your foreground service information: target Android 14+는 manifest 유형·권한과 콘솔 선언, 기능·지연/중단 영향·사용자 실행 영상 필요 | [확인] connectedDevice·microphone 선언 존재. [미확인] 실제 BLE·녹음 시작/중지와 영상·콘솔 응답 일치. |
| 권고 | [UGC](https://support.google.com/googleplay/android-developer/answer/9876937?hl=en) | 2026-10-23 | [확인] Full Policy: 일부 사용자만 보는 콘텐츠 포함, 작성 전 정책 동의·금지행위·지속 관리. 특정 구성원 대상도 신고, 1:1 상호작용은 사용자 차단 필요 | [미확인] 신고 접수·처리 담당·응답 및 차단 운영 증거. 비공개 상담만으로 적용 제외하지 않는다. |
| 확인완료 | [대상 API 레벨](https://support.google.com/googleplay/android-developer/answer/11926878?hl=en), [Android 공식 안내](https://developer.android.com/google/play/requirements/target-sdk) | 2026-10-23 | [확인] Starting August 31, 2026 / App update requirements: 일반 Android 신규·업데이트 API 36+, 기존 앱 신규 사용자 노출 API 35+. 2026-11-01 연장 신청 안내 존재 | [확인] Gradle target 36. [미확인] 최종 AAB target·해당 앱 연장 승인. 연장 안내를 앱에 적용된 유예로 쓰지 않는다. |


## 한국 법령·공식 지침 검증

[확인] 개인정보 보호법은 2026-09-11 시행 법률 제21445호 기준으로 아래 조문을 조회했다. [검증 제한] 검색에 함께 노출된 2027-03-09 시행 예정본은 현행 근거로 사용하지 않았다. 아래 적용 의미는 초안 작성·추가 검증을 위한 판단이며 법률 확정 의견이 아니다.

| 분류 | 항목·공식 URL | 확인일 | 조항·확인 결과 | 마인드브리즈 적용 의미 |
|---|---|---|---|---|
| 권고 | [수집·이용](https://www.law.go.kr/LSW/lsSideInfoP.do?docCls=jo&joBrNo=00&joNo=0015&lsiSeq=283839&urlMode=lsScJoRltInfoR) | 2026-10-23 | [확인] 제15조: 동의·계약 이행 등 근거. 동의 시 목적·항목·기간·거부권/불이익 고지, 변경 시 고지·동의 | [미확인] 계정·상담·녹음·EEG별 법적 근거와 목적·기간 대조 필요. |
| 권고 | [제3자 제공](https://law.go.kr/lsLinkCommonInfo.do?chrClsCd=010202&lsJoLnkSeq=1020399013) | 2026-10-23 | [확인] 제17조: 제공 동의 시 수령자·목적·항목·기간·거부권 고지 | [미확인] 기관·상담사·외부 업체의 제공/위탁 관계를 실제 계약으로 구분. |
| 권고 | [동의 방법](https://www.law.go.kr/lsLawLinkInfo.do?chrClsCd=010202&lsJoLnkSeq=900078945) | 2026-10-23 | [확인] 제22조: 수집·제공·민감정보·홍보 동의 구분, 동의 없이 처리하는 근거·항목 별도 공개/고지 | [미확인] 약관 하나로 묶지 않고 출시 동의 화면과 법적 근거 대조. |
| 권고 | [시행령 동의 요건](https://www.law.go.kr/LSW/lsSideInfoP.do?docCls=jo&joBrNo=00&joNo=0017&lsiSeq=289537&urlMode=lsScJoRltInfoR) | 2026-10-23 | [확인] 시행령 제17조, 2026-09-11 대통령령 제36671호: 자유로운 결정·구체적이고 명확한 내용·쉬운 문구·명확한 의사표시, 민감정보·기간 등 중요 표시 | [미확인] 동의 화면 가독성·필수/선택 구분 및 거부 처리 검증 필요. |
| 권고 | [만 14세 미만 아동](https://www.law.go.kr/LSW/lsSideInfoP.do?docCls=jo&joBrNo=02&joNo=0022&lsiSeq=283839&urlMode=lsScJoRltInfoR) | 2026-10-23 | [확인] 제22조의2: 동의가 필요한 아동 처리에 법정대리인 동의·확인 및 쉬운 고지 | [미확인] 기존 만 14세 정책이 회원·비회원 코드 입장 전체에서 적용되는지 확인. 스토어 등급으로 대체 불가. |
| 권고 | [민감정보](https://www.law.go.kr/LSW/lsLinkCommonInfo.do?chrClsCd=010202&lsJoLnkSeq=1029334793) | 2026-10-23 | [확인] 제23조제1항: 건강 등 민감정보는 별도 동의 또는 법령 근거 필요 | [추정] 상담·건강 설문·EEG의 민감정보 범위 검토 대상. [미확인] 별도 동의·접근 통제 실제 증거. |
| 권고 | [위탁](https://www.law.go.kr/LSW/lsLinkCommonInfo.do?chrClsCd=010202&lsJoLnkSeq=1029335343) | 2026-10-23 | [확인] 제26조: 문서 위탁·업무/수탁자 공개·교육/감독·재위탁 동의 | [미확인] 저장·통신·메일 및 활성 기능의 실제 계약 대조. AI 비공개와 잔존 녹음 수집을 구별. |
| 차단 | [국외 이전](https://www.law.go.kr/LSW/lsLinkCommonInfo.do?chrClsCd=010202&lsJoLnkSeq=1029332507) | 2026-10-23 | [확인] 제28조의8: 국외 제공·조회·위탁·보관 포함, 별도 동의 등 법정 근거. 항목·국가·시기/방법·수령자·목적/기간·거부 절차 고지 | [미확인] 실제 리전·해외 접근·수령자·법적 근거 확보. 별도 동의가 유일한 근거라고 쓰지 않는다. |
| 권고 | [안전성 확보](https://www.law.go.kr/LSW/lsSideInfoP.do?docCls=jo&joBrNo=00&joNo=0029&lsiSeq=283839&urlMode=lsScJoRltInfoR) | 2026-10-23 | [확인] 제29조: 관리계획·접속기록 등 기술적·관리적·물리적 조치 | [미확인] 실제 구현·운영 증거가 있는 범위만 문서에 약속. |
| 차단 | [처리방침 필수 기재](https://www.law.go.kr/LSW/lsSideInfoP.do?docCls=jo&joBrNo=00&joNo=0030&lsiSeq=283839&urlMode=lsScJoRltInfoR) | 2026-10-23 | [확인] 제30조: 목적·기간·제공·파기·민감정보 공개·위탁·가명정보·권리·책임자/부서 연락처·자동수집 등 및 수립/변경 공개 | [미확인] 실제 적용 항목을 채우고 공개 방침의 ‘확인 필요’를 해소. 국가·기간·연락처 임의 생성 금지. |
| 미확인 | [개인정보 보호책임자](https://www.law.go.kr/LSW/lsLinkCommonInfo.do?lsJoLnkSeq=1033215381) | 2026-10-23 | [확인] 제31조: 책임자 지정, 일정 규모 예외 시 대표자가 책임자. 2026년 일정 기준 사업자의 이사회 의결·신고 규정 도입 | [확인] 코드상 책임자 안내 존재. [미확인] 룩시드 적용 규모·실제 지정·신고 요건은 시행령과 사업자 현황 추가 검토. |
| 권고 | [유출 대응](https://www.law.go.kr/LSW/lsSideInfoP.do?docCls=jo&joBrNo=00&joNo=0034&lsiSeq=283839&urlMode=lsScJoRltInfoR) | 2026-10-23 | [확인] 제34조: 통지·피해 최소화·기관 신고. 2026년 일정 유출 가능성 통지·법적 권리 고지 추가 | [미확인] 구체 기한·규모는 시행령 추가 확인. 대응 책임자·절차·증거 확보 필요. |
| 권고 | [열람권](https://www.law.go.kr/LSW/lsLinkCommonInfo.do?lsJoLnkSeq=1033214633) | 2026-10-23 | [확인] 제35조: 열람 요구 응답, 정당한 제한·거절 및 고지 | [미확인] 실제 접수·응답 절차와 시행령 기한. 임의 일수를 방침에 넣지 않는다. |
| 확인완료 | [제39조의3 현행 내용](https://law.go.kr/lsLinkCommonInfo.do?chrClsCd=010202&lsJoLnkSeq=1020398793) | 2026-10-23 | [확인] 현행 제39조의3은 ‘자료의 제출’로 손해배상 소송 관련 규정이며 2023년 전문 개정 | [확인] 구 온라인 개인정보 수집 특례를 현행 조문으로 인용하면 오류. 현행 조문 전체가 삭제됐다고 쓰는 것도 금지. |
| 미확인 | [개인정보 보호법 시행령 전체](https://www.law.go.kr/LSW/lsInfoP.do?lsiSeq=289537) | 2026-10-23 | [검증 제한] 2026-09-11 대통령령 제36671호 확인, 전체 조회는 메뉴만 반환. 제17조만 별도 본문 확인 | [미확인] 아동 확인 방식·민감정보 추가 범주·위탁/이전 보호조치·책임자 규모·유출/열람 기한은 추가 검증 필요. |
| 미확인 | [PIPC 처리방침 작성지침](https://pipc.go.kr/np/cop/bbs/selectBoardArticle.do?bbsId=BS217&mCode=I030010000&nttId=12018), [공식 목록](https://pipc.go.kr/np/cop/bbs/selectBoardList.do?bbsId=BS217&mCode=I030010000) | 2026-10-23 | [확인] 2026.4 개정본, 2026-04-23 게시. [검증 제한] 개별 재열람 Internal Error, 첨부 전문 미확인 | [미확인] 최신 첨부를 확보해 초안 작성 기준 대조. 2024/2025판을 최신이라고 표기하지 않는다. |
| 미확인 | [PIPC 보호책임자 업무 매뉴얼](https://pipc.go.kr/np/cop/bbs/selectBoardArticle.do?bbsId=BS217&mCode=I030010000&nttId=12501) | 2026-10-23 | [확인] 공식 목록의 2026.9판, 2026-09-15 게시. [검증 제한] 재열람 Internal Error, 첨부 미확인 | [미확인] 실제 지정·신고 대상 여부를 매뉴얼 확보 후 확인. |
| 미확인 | [정보통신망법](https://www.law.go.kr/LSW//lsInfoP.do?ancYnChk=0&chrClsCd=010202&efYd=20261002&lsiSeq=290001&urlMode=lsInfoP) | 2026-10-23 | [검증 제한] 2026-10-02 시행 연결은 확인했으나 본문은 메뉴만 반환, 접근권한 관련 조문 별도 조회 실패 | [미확인] 앱 권한·광고성 알림 의무 추가 확인. 과거 개인정보 규정을 재사용하거나 조문 번호를 추정하지 않는다. |
| 권고 | [위치정보법](https://www.law.go.kr/LSW/lsSideInfoP.do?docCls=jo&joBrNo=00&joNo=0015&lsiSeq=277359&urlMode=lsScJoRltInfoR) | 2026-10-23 | [확인] 2025-10-01 시행 제15조: 원칙적으로 동의 없는 개인위치정보 수집·이용·제공 금지 | [미확인] 실제 위치 수집·전송 여부. BLE 권한만으로 위치정보 처리 사업자라고 단정하지 않는다. |
| 미확인 | [의료기기법](https://www.law.go.kr/LSW//lsInfoP.do?ancYnChk=0&chrClsCd=010202&efYd=20261020&lsiSeq=291321&urlMode=lsInfoP) | 2026-10-23 | [확인] 2026-10-20 법률 제22105호. [검증 제한] 본문 메뉴만 반환, 정의 조문 접근 실패 | [미확인] 밴드·앱·EEG의 사용 목적·기능·광고 표현을 기준으로 추가 분류 검토. 의료기기 해당 여부 확정 금지. |
| 미확인 | [디지털의료제품법](https://www.law.go.kr/LSW//lsInfoP.do?ancYnChk=0&chrClsCd=010202&efYd=20261008&lsiSeq=285333&urlMode=lsInfoP) | 2026-10-23 | [검증 제한] 2026-10-08 시행 링크 확인, 본문 미추출·정의 접근 실패 | [미확인] 웰니스라는 명칭만으로 규제 제외를 확정하지 않는다. |
| 미확인 | [식약처 웰니스 제품 가이드라인](https://www.mfds.go.kr/law/board/boardDetail.do?brdId=data0010&menuKey=29&seq=15229), [첨부 PDF](https://mfds.go.kr/brd/m_210/down.do?brd_id=data0010&data_tp=A&file_seq=1&seq=15229) | 2026-10-23 | [확인] 지침서 0091-03, 2026-02-12 게시: 판단 기준 명확화·대상 확대·사례 추가. [검증 제한] 첨부는 Unsupported content-type(application/octet-stream), 전문 미확인 | [미확인] 진단·치료·우울증 관련 표현과 기능을 2026년 전문으로 검토. 2020판만으로 웰니스 확정 금지. |
| 권고 | [전자상거래법 계약 전 고지](https://www.law.go.kr/LSW/lsSideInfoP.do?docCls=jo&joBrNo=00&joNo=0013&lsiSeq=282793&urlMode=lsScJoRltInfoR) | 2026-10-23 | [확인] 2026-07-21 시행 제13조: 신원·상품·가격·공급·철회/환불·분쟁·약관 고지. 정기결제 증액 및 무료→유료 전환의 사전 동의·해지 정보 | [미확인] 실제 계약·결제 구조에 따른 적용 범위. 시행령 기간 숫자는 미확인. 무료 앱이라는 이유로 계약 고지를 모두 제외하지 않는다. |
| 권고 | [약관규제법](https://www.law.go.kr/LSW/lsSideInfoP.do?docCls=jo&joBrNo=00&joNo=0003&lsiSeq=260021&urlMode=lsScJoRltInfoR) | 2026-10-23 | [확인] 2024-08-07 시행 제3조: 쉬운 한글·중요 내용 표시·계약 시 명시·중요 내용 설명, 위반 시 계약 내용 주장 제한 | [미확인] 가입 약관·변경 이력·중요 내용 설명 절차 대조. 이 조문을 일률 7일/30일 변경 고지 기한의 근거로 쓰지 않는다. |
| 미확인 | [일반 약관 변경 기한](https://www.law.go.kr/법령/약관의규제에관한법률), [전자상거래법](https://www.law.go.kr/법령/전자상거래등에서의소비자보호에관한법률) | 2026-10-23 | [검증 제한] 모든 변경에 일률적으로 적용되는 7일/30일 기한을 확인하지 못함 | [미확인] 표준약관·서비스별 규정·기존 계약·불리한 변경의 별도 동의 필요성을 법무 검토. |


## 검증 불가·제한 항목 목록

| 분류 | 제한 항목 | 필요한 후속 근거 |
|---|---|---|
| 미확인 | [검증 제한] Apple 기술 문서: 토큰 철회 REST, required reason API, 암호화 키·수출 기술 문서, UIBackgroundModes/실행 모드의 직접 본문은 JavaScript 안내 또는 Markdown 오류 | 공식 검색 인덱스 보조 확인과 원문 직접 확인을 구별했다. 렌더링 가능한 공식 원문·최종 SDK 문서 추가 확보. |
| 미확인 | [검증 제한] 개인정보 보호법 시행령 제17조 외 세부 조문 | 유출 신고·열람 응답 기한, 아동 동의 확인, 민감정보 추가 범주, 책임자 규모 등 본문 확보. 기한을 기억으로 기입하지 않는다. |
| 미확인 | [검증 제한] PIPC 2026.4 처리방침 지침·2026.9 보호책임자 매뉴얼 첨부 | 게시 사실과 전문 검토를 구별. 첨부를 확보하기 전 ‘최신 지침 전부 반영’ 표시 금지. |
| 미확인 | [검증 제한] 정보통신망법 세부, 의료기기법·디지털의료제품법 정의, 식약처 2026 웰니스 PDF | 현행 본문과 제품의 실제 사용 목적·기능·표현을 함께 확보해 전문가 검토. |
| 미확인 | [검증 제한] 모든 약관 변경에 대한 일률 7일/30일 고지 | 실제 계약·표준약관·서비스별 규정 검토. 확인하지 않은 법정 기한을 새로 만들지 않는다. |
| 미확인 | [미확인] App Store Connect·Play Console 입력/제출, Kids·대상 연령, Health Connect 사용, 최종 아카이브/AAB | 이 조사는 비공개 콘솔이나 최종 배포물을 검증하지 않았다. 담당자의 화면·산출물 증거 필요. ‘10/22 신고 미제출’ 기록을 현재 상태로 단정하지 않는다. |
| 차단 | [미확인] 위탁 계약·국외 이전·실제 국가/보유기간, 삭제 스위프·공유 원본·백업, Apple 외부 철회 성공, 심사 계정·샘플 | 계약·운영 담당자의 검증 가능한 증거가 필요하다. 코드 존재·기본 설정을 운영 준수로 치환하지 않는다. |
| 미확인 | [미확인] 의료기기/디지털의료제품 법적 분류·허가, 암호화 면제, 실제 아동 접근 통제 | 정책 문서 조회만으로 서비스·제품 분류를 확정하지 않는다. 기존 만 14세·30일·AI 제외 결정은 유지하고 구현·운영 정합을 확인한다. |


## 다른 워커가 반드시 따를 요건 체크리스트

이 목록은 문서 초안·스토어 신고 준비용이다. [미확인] 체크되지 않은 항목은 실행·완료 증거가 없다는 뜻이며 실제 제출 승인이 아니다.

- [ ] **[차단·미확인]** 데이터별 실제 수집 항목·목적·법적 근거·필수/선택·보유/파기·접근자를 하나의 근거표로 맞춘다. AI 제외와 음성·영상·EEG 수집을 분리한다.
- [ ] **[차단·미확인]** 제공·위탁·국외 이전을 계약상 역할로 구분하고 실제 수령 법인·국가·리전·해외 접근·기간·근거를 확보한다. 미확정 국가·기간·연락처를 임의로 채우지 않는다.
- [ ] **[권고·미확인]** App Privacy와 Data safety를 실제 출시 빌드·SDK·전송/저장과 대조한다. manifest 존재와 개인정보 신고 완료를 구별한다.
- [ ] **[차단·미확인]** 앱 내 삭제 시작, 공개 웹 삭제 URL의 접수, 본인 확인, 30일 삭제 완료, 정당 보유 예외, 공유 원본·백업·수탁자 처리, Apple 철회 성공/재시도 증거를 각각 확보한다.
- [ ] **[권고·미확인]** 명상·상담의 Health apps declaration을 검토하고 Health Connect 사용 여부는 별도 확인한다. 의료·웰니스 문구는 최신 식약처 첨부와 실제 제품 분류 검토 후 확정한다.
- [ ] **[권고·미확인]** IARC·Apple 연령 설문·Google 대상 연령·국내 만 14세 정책을 구별한다. Apple 2026년 9월 추가 질문, 비회원 코드 입장, Kids 신청 여부까지 확인한다.
- [ ] **[권고·미확인]** 비공개 채팅을 포함해 신고 접수 담당·대응 기록·차단 동작을 입증한다. 심사 계정은 고객 자료 없는 합성 샘플과 역할별 접근 지침으로 준비하고 비밀번호를 문서에 쓰지 않는다.
- [ ] **[권고·미확인]** BLE·audio의 실제 백그라운드 필요성, Android connectedDevice/microphone 사용자 시작·중지 영상, 콘솔 FGS 선언과 최종 AAB API 36을 대조한다.
- [ ] **[권고·미확인]** 암호화 false와 CA92.1 선언은 최종 SDK·사용 목적·아카이브 검토를 거친다. 현재 값이 있다는 이유로 면제·준수 완료로 보고하지 않는다.
- [ ] **[권고·미확인]** 개인정보 보호책임자 실제 지정·2026년 규모별 의무, 유출·권리 행사 절차를 현행 본문으로 확인한다. 제39조의3을 구 온라인 수집 특례로 인용하지 않는다.
- [ ] **[권고·미확인]** 약관 고지·변경은 실제 계약 구조에 맞춰 검토하고 일률 7일/30일 기한을 법정 의무로 만들지 않는다. 최신 지침의 게시 확인과 전문 검토를 구별한다.
- [ ] **[차단·미확인]** 제출 담당자는 공개 방침·약관·신고·실제 운영의 불일치를 해소한 증거를 인계받는다. 법령 확인을 서비스 준수 완료로 표시하지 않으며 운영 변경·배포·제출은 별도 승인 범위에서만 수행한다.

