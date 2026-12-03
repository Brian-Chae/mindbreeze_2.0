// SDD-338 F5 — 명상 생성 진행 폴링(2초). ready/failed/stopped_safety 에서 멈추고, 화면을 떠나면 중지한다.
import { useEffect, useRef } from 'react';
import { getAiMedSession, type AiMedSession } from '../../../lib/api/ai-meditation';

export const POLL_INTERVAL_MS = 2000;

export function isTerminalStatus(status: AiMedSession['status']): boolean {
  return status === 'ready' || status === 'failed' || status === 'stopped_safety' || status === 'done';
}

export function useSessionPoll(sessionId: string | null, active: boolean, onUpdate: (s: AiMedSession) => void): void {
  const cb = useRef(onUpdate);
  cb.current = onUpdate;

  useEffect(() => {
    if (!sessionId || !active) return undefined;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const tick = async (): Promise<void> => {
      let next = POLL_INTERVAL_MS;
      try {
        const s = await getAiMedSession(sessionId);
        if (stopped) return;
        cb.current(s);
        if (isTerminalStatus(s.status)) return;
      } catch {
        next = POLL_INTERVAL_MS * 2; // 일시 오류는 간격을 늘려 재시도
      }
      if (!stopped) timer = setTimeout(() => { void tick(); }, next);
    };
    void tick();
    return () => { stopped = true; if (timer) clearTimeout(timer); };
  }, [sessionId, active]);
}
