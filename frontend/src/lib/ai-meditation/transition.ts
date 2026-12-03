// SDD-339 F3 — 명상 전환 컨트롤러. 버튼·도구 호출·동의 전사·글 응답이 모두 같은 함수를 부르며,
// 세션당 한 번만 실행된다(중복 호출은 무시). 순서: 화면 전환 → 음성 종료 → 미저장 발화 저장·안전 확인 → plan.
import { aimLog, type AimTransitionEvent } from './aim-log';

export type TransitionPath = AimTransitionEvent['path'];
export type TransitionStatus = 'saving' | 'creating' | 'blocked';

export interface TransitionSteps<S> {
  /** 전환 화면을 연다(stage transition). */
  enter(path: TransitionPath): void;
  /** 마이크·소켓·음성 큐를 닫는다(동기). 이후 모델 음성은 나오지 않는다. */
  teardown(): void;
  /** 미저장 발화를 저장하고 안전 결과를 돌려준다. */
  flush(): Promise<{ stop: boolean }>;
  plan(minutes?: 5 | 10): Promise<S>;
  onStatus(status: TransitionStatus): void;
  onPlanned(session: S): void;
  onCrisis(): void;
  /** plan 실패. 화면에서 직접 처리했으면 true(수동 버튼 없이 종료), 아니면 false(수동 '명상 만들기'). */
  onFailed(error: unknown): boolean;
}

export class TransitionController<S> {
  private running = false;
  private finished = false;
  private path: TransitionPath = 'button';
  private minutes: 5 | 10 | undefined;
  private readonly steps: TransitionSteps<S>;

  constructor(steps: TransitionSteps<S>) { this.steps = steps; }

  get isLocked(): boolean { return this.running || this.finished; }

  /** 전환을 시작한다. 이미 진행 중이거나 끝났으면 false(무시). */
  async run(path: TransitionPath, minutes?: 5 | 10): Promise<boolean> {
    if (this.isLocked) return false;
    this.running = true;
    this.path = path;
    this.minutes = minutes;
    this.steps.enter(path);
    this.steps.teardown();
    await this.execute();
    return true;
  }

  /** 수동 '명상 만들기'(plan 실패 뒤). 음성은 이미 닫혀 있으므로 저장 확인부터 다시 한다. */
  async retry(): Promise<boolean> {
    if (this.running || this.finished) return false;
    this.running = true;
    await this.execute();
    return true;
  }

  private async execute(): Promise<void> {
    const s = this.steps;
    s.onStatus('saving');
    // 저장 실패가 명상 생성을 막지는 않는다(서버가 가진 발화로 생성).
    const { stop } = await s.flush().catch(() => ({ stop: false }));
    if (stop) {
      this.finished = true;
      this.running = false;
      aimLog({ event: 'transition', path: this.path, result: 'blocked' });
      s.onCrisis();
      return;
    }
    s.onStatus('creating');
    try {
      const session = await s.plan(this.minutes);
      this.finished = true;
      this.running = false;
      aimLog({ event: 'transition', path: this.path, result: 'accepted' });
      s.onPlanned(session);
    } catch (e) {
      this.running = false;
      aimLog({ event: 'transition', path: this.path, result: 'failed' });
      const handled = s.onFailed(e);
      if (handled) this.finished = true; else s.onStatus('blocked');
    }
  }
}

/**
 * plan 요청 결과를 모를 때(네트워크 오류) 같은 세션을 GET 으로 확인한다.
 * 이미 talking 이 아니면 서버가 plan 을 받은 것이므로 그 상태를 쓰고, talking 이면 한 번만 다시 요청한다.
 */
export async function planWithRecovery<S extends { status: string }>(
  plan: () => Promise<S>,
  getSession: () => Promise<S>,
  isHttpError: (e: unknown) => boolean,
): Promise<S> {
  try {
    return await plan();
  } catch (e) {
    if (isHttpError(e)) throw e;
    const current = await getSession();
    if (current.status !== 'talking') return current;
    return plan();
  }
}
