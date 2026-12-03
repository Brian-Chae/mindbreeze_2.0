// SDD-338 — 기능 플래그. VITE_AI_MEDITATION_ENABLED === 'true' 일 때만 /app/ai 와 홈 카드를 노출한다(기본 꺼짐).
// 서버는 AI_MEDITATION_ENABLED 로 별도 차단한다(이중 방어).
export function isAiMeditationEnabled(): boolean {
  return import.meta.env.VITE_AI_MEDITATION_ENABLED === 'true';
}
