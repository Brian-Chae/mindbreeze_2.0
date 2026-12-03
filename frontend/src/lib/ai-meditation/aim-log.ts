// SDD-339 T5 — dev 전용 구조화 로그. 회원·세션 ID, 발화, 서명 URL, 토큰, 예외 전문은 절대 넣지 않는다.
export type AimTransitionEvent = {
  event: 'transition';
  path: 'tool' | 'transcript' | 'text' | 'button';
  result: 'accepted' | 'blocked' | 'failed';
};
export type AimNarrationEvent = {
  event: 'narration';
  index: number;
  attempt: 0 | 1;
  reason: 'http' | 'media' | 'network' | 'gesture';
  result: 'error' | 'recovered' | 'paused';
};
export type AimLogEvent = AimTransitionEvent | AimNarrationEvent;

export function aimLog(payload: AimLogEvent): void {
  if (!import.meta.env.DEV) return;
  console.info('[aim]', payload);
}
