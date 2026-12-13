// 바텀시트 pull-to-dismiss 순수 판정 로직(DOM 무의존). 훅(use-pull-to-dismiss)과 단위 테스트가 공유한다.
export const PULL_DISMISS = {
  /** 드래그로 인정하기 전 허용 이동량(px) */
  slop: 8,
  /** 닫힘 거리: 시트 높이 대비 비율 */
  distanceRatio: 0.22,
  /** 플릭 닫힘 최소 속도(px/ms) */
  flickVelocity: 0.6,
  /** 플릭 닫힘 최소 이동(px) */
  flickMinDistance: 48,
  /** 직전 스크롤 이벤트로부터 이 시간(ms) 안이면 모멘텀으로 보고 제외 */
  momentumGuardMs: 120,
  /** 복귀·닫힘 트랜지션(ms) */
  transitionMs: 220,
  /** 모바일 폭(데스크톱 ≥768px 과 상보) */
  mobileQuery: '(max-width: 767px)',
} as const;

export type MoveDecision = 'pending' | 'pull' | 'abort';
export type ReleaseDecision = 'dismiss' | 'restore';

/** 터치 시작 시점 자격: 스크롤이 맨 위이고 모멘텀이 끝났어야 한다. */
export function canStartPull(input: { scrollTop: number; msSinceScroll: number }): boolean {
  return input.scrollTop <= 0 && input.msSinceScroll >= PULL_DISMISS.momentumGuardMs;
}

/** 첫 이동 방향 판정: 아래로 향하는 세로 제스처만 pull, 위·가로는 포기(일반 스크롤/가로 제스처에 양보). */
export function classifyMove(delta: { dx: number; dy: number }): MoveDecision {
  const { dx, dy } = delta;
  if (Math.abs(dx) <= PULL_DISMISS.slop && Math.abs(dy) <= PULL_DISMISS.slop) return 'pending';
  if (dy <= 0 || Math.abs(dx) > Math.abs(dy)) return 'abort';
  return dy > PULL_DISMISS.slop ? 'pull' : 'pending';
}

/** 손을 뗄 때: 거리 또는 플릭 속도를 넘으면 닫고, 아니면 복귀. */
export function resolveRelease(input: { dy: number; velocity: number; height: number }): ReleaseDecision {
  const { dy, velocity, height } = input;
  if (dy >= height * PULL_DISMISS.distanceRatio) return 'dismiss';
  if (velocity >= PULL_DISMISS.flickVelocity && dy >= PULL_DISMISS.flickMinDistance) return 'dismiss';
  return 'restore';
}
