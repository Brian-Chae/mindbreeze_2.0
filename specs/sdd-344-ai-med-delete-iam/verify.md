# SDD-344 verify
- Q344-1 버전 목록 AccessDenied → 현재 객체는 지워지고 성공(개수 반환).
- Q344-2 현재 객체 삭제 실패(AccessDenied) → 예외(502 경로 유지). 버전 목록의 AccessDenied 외 오류 → 예외.
- Q344-3 기존 SDD-343 prefix 테스트(버전+현재 모두 삭제, 형제 prefix 보존) 통과.
- Q344-4 dev 실측: 기록 생성 → DELETE 200 → 조회 404 → 오디오 URL 접근 불가 → 목록에서 사라짐.
