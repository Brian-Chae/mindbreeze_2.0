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
export type AimMicEvent = {
  event: 'mic';
  stage: 'open' | 'start';
  /** 오류 이름만(예: NotAllowedError). 장치 라벨·ID·메시지는 넣지 않는다. */
  name: string;
};
export type AimLogEvent = AimTransitionEvent | AimNarrationEvent | AimMicEvent;

export function aimLog(payload: AimLogEvent): void {
  // dev 배포는 `vite build --mode dev` 라 DEV 가 false 다 — MODE 로도 판정한다(prod 빌드는 둘 다 아님).
  if (!(import.meta.env.DEV || import.meta.env.MODE === 'dev')) return;
  console.info('[aim]', payload);
}
