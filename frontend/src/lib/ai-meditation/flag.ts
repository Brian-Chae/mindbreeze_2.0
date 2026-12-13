// SDD-338 — 보존된 명상 화면과 카드의 내부 플래그(기본 꺼짐). 회원 메뉴와 라우트는 이 플래그와 별도로 닫혀 있다.
// 서버는 AI_MEDITATION_ENABLED 로 별도 차단한다(이중 방어).
export function isAiMeditationEnabled(): boolean {
  return import.meta.env.VITE_AI_MEDITATION_ENABLED === 'true';
}
