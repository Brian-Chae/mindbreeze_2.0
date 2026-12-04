// SDD-339 F3 — 세션별 단일 전환 함수 훅. 버튼·도구 호출·동의 전사·글 응답이 모두 start() 를 부르며,
// 같은 세션에서는 한 번만 실행된다(잠금 → 전환 화면 → 음성 종료 → 발화 저장·안전 확인 → plan POST).
import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError } from '../../../lib/api/client';
import {
  aiMedErrorCode, getAiMedSession, planAiMed, type AiMedSession,
} from '../../../lib/api/ai-meditation';
import {
  planWithRecovery, TransitionController, type FailedHandling, type TransitionPath, type TransitionStatus,
} from '../../../lib/ai-meditation/transition';
import type { VoiceControl } from './use-live-voice';

export interface TransitionView {
  active: boolean;
  status: TransitionStatus;
  /** 전환 화면에 보일 회원의 마지막 말. */
  userLine: string;
}

export interface StartOptions {
  minutes?: 5 | 10;
  userLine?: string;
  /** 음성 대화였다면 닫기·저장 손잡이. */
  voice?: VoiceControl;
}

interface Args {
  sessionId: string | null;
  onEnter: () => void;
  onPlanned: (s: AiMedSession) => void;
  onCrisis: () => void;
  /** plan 실패 처리: true=화면에서 처리·세션 종료, 'reset'=처리했고 다시 전환 가능, false=수동 '명상 만들기' 버튼. */
  onFailed: (e: unknown) => FailedHandling;
}

const INACTIVE: TransitionView = { active: false, status: 'saving', userLine: '' };

export function useMeditationTransition(args: Args): {
  view: TransitionView;
  start: (path: TransitionPath, opts?: StartOptions) => void;
  retry: () => void;
} {
  const [view, setView] = useState<TransitionView>(INACTIVE);
  const argsRef = useRef(args);
  argsRef.current = args;
  const voiceRef = useRef<VoiceControl | undefined>(undefined);
  const controllerRef = useRef<{ id: string; ctl: TransitionController<AiMedSession> } | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  const controllerFor = useCallback((id: string): TransitionController<AiMedSession> => {
    if (controllerRef.current?.id === id) return controllerRef.current.ctl;
    const live = (fn: () => void): void => { if (mounted.current) fn(); };
    const ctl = new TransitionController<AiMedSession>({
      enter: () => live(() => { setView((v) => ({ ...v, active: true, status: 'saving' })); argsRef.current.onEnter(); }),
      teardown: () => { try { voiceRef.current?.stop(); } catch { /* 이미 닫힘 */ } },
      flush: async () => (voiceRef.current ? voiceRef.current.flush() : { stop: false, failed: false }),
      isTurnPending: (e) => aiMedErrorCode(e) === 'AI_MED_TURN_PENDING',
      plan: (minutes, lastTurnId) => planWithRecovery(
        () => planAiMed(id, minutes, lastTurnId),
        () => getAiMedSession(id),
        (e) => e instanceof ApiError,
      ),
      onStatus: (status) => live(() => setView((v) => ({ ...v, status }))),
      onPlanned: (s) => live(() => { setView(INACTIVE); argsRef.current.onPlanned(s); }),
      onCrisis: () => live(() => { setView(INACTIVE); argsRef.current.onCrisis(); }),
      onFailed: (e) => {
        if (!mounted.current) return true;
        const handled = argsRef.current.onFailed(e);
        if (handled) setView(INACTIVE);
        return handled;
      },
    });
    controllerRef.current = { id, ctl };
    return ctl;
  }, []);

  const start = useCallback((path: TransitionPath, opts: StartOptions = {}): void => {
    const id = argsRef.current.sessionId;
    if (!id) return;
    const ctl = controllerFor(id);
    if (ctl.isLocked) return; // 같은 세션의 중복 호출은 무시
    voiceRef.current = opts.voice;
    if (opts.userLine !== undefined) setView((v) => ({ ...v, userLine: opts.userLine ?? '' }));
    void ctl.run(path, opts.minutes);
  }, [controllerFor]);

  const retry = useCallback((): void => {
    const id = argsRef.current.sessionId;
    if (!id) return;
    void controllerFor(id).retry();
  }, [controllerFor]);

  return { view, start, retry };
}
