// SDD-338 F5 — 명상 생성 진행 폴링(2초). ready/failed/stopped_safety 에서 멈추고, 화면을 떠나면 중지한다.
import { useEffect, useRef, useState } from 'react';
import { getAiMedSession, type AiMedSession } from '../../../lib/api/ai-meditation';

export const POLL_INTERVAL_MS = 2000;
/** SDD-345: 긴 명상이 재생할 만큼 쌓인 뒤의 간격. */
export const POLL_BUFFERED_MS = 10_000;

export function isTerminalStatus(status: AiMedSession['status']): boolean {
  return status === 'ready' || status === 'failed' || status === 'stopped_safety' || status === 'done';
}

/** 연속 실패가 이 횟수에 이르면 연결 불안정으로 본다. */
export const POLL_FAIL_LIMIT = 3;

/**
 * restartKey(생성 세대)가 바뀌면 ready 로 멈췄던 폴링도 다시 시작한다(5↔10분 재생성).
 * 반환값 connectionLost: 연속 3회 실패(안내 문구용). 폴링은 계속 재시도한다.
 */
export function useSessionPoll(
  sessionId: string | null, active: boolean, onUpdate: (s: AiMedSession) => void, restartKey = 0,
): { connectionLost: boolean } {
  const cb = useRef(onUpdate);
  cb.current = onUpdate;
  const [connectionLost, setConnectionLost] = useState(false);

  useEffect(() => {
    if (!sessionId || !active) return undefined;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let fails = 0;
    const tick = async (): Promise<void> => {
      let next = POLL_INTERVAL_MS;
      try {
        const s = await getAiMedSession(sessionId);
        if (stopped) return;
        fails = 0;
        setConnectionLost(false);
        cb.current(s);
        if (isTerminalStatus(s.status)) return;
        if ((s.plan?.minutes ?? 0) >= 11 && s.progress?.playable) next = POLL_BUFFERED_MS;
      } catch {
        fails += 1;
        if (fails >= POLL_FAIL_LIMIT && !stopped) setConnectionLost(true);
        next = POLL_INTERVAL_MS * 2; // 일시 오류는 간격을 늘려 재시도
      }
      if (!stopped) timer = setTimeout(() => { void tick(); }, next);
    };
    void tick();
    return () => { stopped = true; if (timer) clearTimeout(timer); };
  }, [sessionId, active, restartKey]);

  return { connectionLost };
}
