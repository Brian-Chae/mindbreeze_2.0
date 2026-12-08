# SDD-343 verify (구현 전 작성)

## BE
| ID | 시나리오 | 기대 |
|---|---|---|
| B1 | 내 세션 3건(ready·done·talking) 목록 | ready·done 만, 최신순. 항목 키 `id,started_at,minutes,title,line,tags`, `audio_url`·transcript 없음 |
| B2 | 남의 세션 | 목록에 없고, DELETE 는 404 |
| B3 | 구간 오디오 키가 없는 세션 | 목록에서 제외 |
| B4 | limit·cursor | 페이지 나눠 겹침 없이 전체, 마지막 `next_cursor` null |
| B5 | DELETE ready 세션 | 200, S3 prefix 삭제 호출, 행은 `deleted`·내용 비어 있음, 목록·GET·plan·messages 404, `/status` 의 free_used 불변 |
| B6 | DELETE talking/preparing | 409, 아무것도 안 지움 |
| B7 | S3 삭제 실패(모킹) | 502, DB 불변(내용 그대로) |
| B8 | 비 client 역할·기능 꺼짐 | 기존 가드와 동일 |
| B9 | 이미 deleted 에 DELETE | 404 |

## FE
| ID | 시나리오 | 기대 |
|---|---|---|
| F1 | 시작 화면 패널, 기록 있음 | "내 명상 기록" 최대 5개, 제목·길이·한 줄·태그·다시 듣기 버튼(44px 이상) |
| F2 | 기록 0건 | 첫 이용 안내, 고정 "명상 구성" 은 시작 단계에서 안 보임 |
| F3 | 목록 호출 실패 | 시작 화면은 정상, 패널엔 "기록을 불러오지 못했어요" + 다시 시도 |
| F4 | 다시 듣기 | createAiMedSession·planAiMed 미호출, getAiMedSession 후 준비 화면("다시 듣는 명상", 길이 변경 버튼 없음) |
| F5 | 재생 끝 | 소감 입력·finishAiMed 호출 없음, 다시 듣기/새 명상 시작/홈 |
| F6 | 삭제 | 확인 → deleteAiMed 호출 → 목록에서 사라짐, 실패 시 항목 유지+안내 |
| F7 | 재생 불가 항목 | 버튼 비활성+문구, 삭제 가능 |
| F8 | 금지어 | 화면 문구에 점수·등급·스트레스·우울·진단·치료·위험·보장·완치 없음 |
| F9 | 회귀 | 기존 AI 명상 vitest·BE 테스트 통과 |
| F10 | 실화면 | dev 에서 기록 생성→목록→다시 듣기→삭제 한 바퀴 |
