// SDD-339 F3 — 명상 전환 컨트롤러. 버튼·도구 호출·동의 전사·글 응답이 모두 같은 함수를 부르며,
// 세션당 한 번만 실행된다(중복 호출은 무시). 순서: 화면 전환 → 음성 종료 → 미저장 발화 저장·안전 확인 → plan.
import { aimLog, type AimTransitionEvent } from './aim-log';

export type TransitionPath = AimTransitionEvent['path'];
export type TransitionStatus = 'saving' | 'creating' | 'blocked';

/** 미저장 발화 저장 결과. failed=저장 실패(생성 금지), lastTurnId=마지막으로 저장이 확인된 턴 ID. */
export interface FlushResult { stop: boolean; failed?: boolean; lastTurnId?: string }

/** onFailed 반환: true=세션이 끝나 잠금 유지, 'reset'=잠금 해제(글 대화로 돌아가 다시 전환 가능), false=수동 '명상 만들기' 버튼. */
export type FailedHandling = boolean | 'reset';

export interface TransitionSteps<S> {
  /** 전환 화면을 연다(stage transition). */
  enter(path: TransitionPath): void;
  /** 마이크·소켓·음성 큐를 닫는다(동기). 이후 모델 음성은 나오지 않는다. */
  teardown(): void;
  /** 미저장 발화를 저장(실패분 재전송)하고 안전 결과를 돌려준다. */
  flush(): Promise<FlushResult>;
  plan(minutes?: 5 | 10, lastTurnId?: string): Promise<S>;
  onStatus(status: TransitionStatus): void;
  onPlanned(session: S): void;
  onCrisis(): void;
  /** plan 실패. 처리 방식은 FailedHandling 참조. */
  onFailed(error: unknown): FailedHandling;
  /** plan 이 '마지막 발화 저장 미확인'(AI_MED_TURN_PENDING)으로 거절됐는가 → 저장을 다시 확인하고 한 번만 재시도. */
  isTurnPending?(error: unknown): boolean;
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

  /** 수동 '명상 만들기'(저장·plan 실패 뒤). 음성은 이미 닫혀 있으므로 저장 확인부터 다시 한다. */
  async retry(): Promise<boolean> {
    if (this.running || this.finished) return false;
    this.running = true;
    await this.execute();
    return true;
  }

  private block(result: 'blocked' | 'failed'): void {
    this.running = false;
    aimLog({ event: 'transition', path: this.path, result });
    this.steps.onStatus('blocked');
  }

  /** 저장 확인. 위기(stop)면 위기 화면, 저장 실패면 blocked, 통과하면 마지막 턴 ID. */
  private async confirmSaved(): Promise<{ ok: true; lastTurnId?: string } | { ok: false }> {
    const s = this.steps;
    s.onStatus('saving');
    let res: FlushResult;
    try { res = await s.flush(); } catch { res = { stop: false, failed: true }; }
    if (res.stop) {
      this.finished = true;
      this.running = false;
      aimLog({ event: 'transition', path: this.path, result: 'blocked' });
      s.onCrisis();
      return { ok: false };
    }
    // 마지막 발화 저장이 확인되지 않으면 안전 검사를 거치지 않은 것이므로 생성하지 않는다(같은 턴을 다시 저장).
    if (res.failed) { this.block('blocked'); return { ok: false }; }
    return { ok: true, lastTurnId: res.lastTurnId };
  }

  private async execute(): Promise<void> {
    const s = this.steps;
    const saved = await this.confirmSaved();
    if (!saved.ok) return;
    let lastTurnId = saved.lastTurnId;
    s.onStatus('creating');
    let pendingRetried = false;
    for (;;) {
      try {
        const session = await s.plan(this.minutes, lastTurnId);
        this.finished = true;
        this.running = false;
        aimLog({ event: 'transition', path: this.path, result: 'accepted' });
        s.onPlanned(session);
        return;
      } catch (e) {
        if (s.isTurnPending?.(e) && !pendingRetried) {
          pendingRetried = true;
          const again = await this.confirmSaved();
          if (!again.ok) return;
          lastTurnId = again.lastTurnId;
          s.onStatus('creating');
          continue;
        }
        const handled = s.onFailed(e);
        if (handled === true) { this.finished = true; this.running = false; aimLog({ event: 'transition', path: this.path, result: 'failed' }); return; }
        if (handled === 'reset') { this.running = false; aimLog({ event: 'transition', path: this.path, result: 'failed' }); return; }
        this.block('failed');
        return;
      }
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
