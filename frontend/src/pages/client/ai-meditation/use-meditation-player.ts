// SDD-338 F5 / SDD-339 F4 — 명상 재생기 훅. MeditationPlayer 를 React 상태에 연결한다.
// 낭독은 fetch→Blob→Object URL 로 재생한다(crossOrigin·MediaElementSource 분석기 경로 없음). 물결은 재생 중 가상 음량.
import { useCallback, useEffect, useRef, useState } from 'react';
import { getAiMedSession, type AiMedSession } from '../../../lib/api/ai-meditation';
import { MeditationPlayer, type PlayerAudio, type PlayerFailure, type PlayerState, type RefreshedSegments } from '../../../lib/ai-meditation/player';
import { SegmentLoader } from '../../../lib/ai-meditation/segment-loader';

const BGM_SRC = '/bgm/bgm-ambient.mp3';
const IDLE: PlayerState = { index: 0, phase: 'idle', elapsed: 0, total: 0, failure: null, recovering: false, needsGesture: false };
/** 첫 구간 준비 실패 시 새 URL 로 다시 시도하는 간격·횟수. */
const FIRST_RETRY_MS = 3000;
const FIRST_MAX_TRIES = 3;

export interface MeditationPlayerView {
  state: PlayerState;
  /** 첫 구간 Blob 을 받아 디코딩 가능함을 확인했다(명상 시작 버튼을 열어도 된다). */
  firstReady: boolean;
  /** 첫 구간 준비가 반복 실패(안내 문구용). */
  firstFailed: boolean;
  failure: PlayerFailure | null;
  /** 사용자 제스처 안에서 호출. */
  begin: () => void;
  toggle: () => void;
  skip: (delta: -1 | 1) => void;
  /** 실패한 구간을 새 URL 로 다시 불러온다. */
  retry: () => void;
  /** 낭독 음량 0~1(물결 source). */
  getLevel: () => number;
}

function isComplete(s: AiMedSession): boolean {
  return s.status === 'ready' || s.status === 'done'
    || (s.segments_total > 0 && s.segments.length >= s.segments_total && s.segments_ready >= s.segments_total);
}

export function useMeditationPlayer(session: AiMedSession | null, enabled: boolean, onEnded: () => void): MeditationPlayerView {
  const [state, setState] = useState<PlayerState>(IDLE);
  const [firstReady, setFirstReady] = useState(false);
  const [firstFailed, setFirstFailed] = useState(false);
  const playerRef = useRef<MeditationPlayer | null>(null);
  const loaderRef = useRef<SegmentLoader | null>(null);
  const phaseRef = useRef<PlayerState['phase']>('idle');
  const endedRef = useRef(onEnded);
  endedRef.current = onEnded;
  const sessionRef = useRef(session);
  sessionRef.current = session;
  const generation = session?.generation ?? 0;
  const sessionId = session?.id ?? null;
  const firstUrl = session?.segments[0]?.audio_url ?? null;
  const generationRef = useRef(generation);

  const getLoader = (): SegmentLoader => {
    if (!loaderRef.current) loaderRef.current = new SegmentLoader();
    return loaderRef.current;
  };

  // 폴링으로 구간이 늘어날 때마다 재생기에 반영한다.
  useEffect(() => {
    if (!session || !playerRef.current) return;
    playerRef.current.setSegments(session.segments, {
      complete: isComplete(session),
      totalCount: session.segments_total,
      fallbackTotalSeconds: (session.plan?.minutes ?? 0) * 60,
      generation: session.generation ?? 0,
    });
  }, [session]);

  // 세대가 바뀌면(5↔10분) 이전 세대 Blob·요청을 모두 버리고 첫 구간을 다시 확인한다.
  useEffect(() => {
    if (generationRef.current === generation) return;
    generationRef.current = generation;
    loaderRef.current?.abortAll();
    setFirstReady(false);
    setFirstFailed(false);
  }, [generation]);

  // 시작 전: 첫 구간을 받아 Blob + canplay 를 확인한다. 준비 화면에서 오래 기다려도 이 Blob 은 만료되지 않는다.
  useEffect(() => {
    if (!enabled || !sessionId || !firstUrl || playerRef.current) return undefined;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const loader = getLoader();
    setFirstReady(false); // URL·세대가 바뀌었을 수 있으니 다시 확인(같은 URL 이면 캐시로 곧바로 true)
    const attempt = async (url: string, tries: number): Promise<void> => {
      try {
        await loader.load(0, url, { probe: true });
        if (cancelled) return;
        setFirstFailed(false);
        setFirstReady(true);
      } catch (e) {
        if (cancelled || (e as { name?: string } | null)?.name === 'AbortError') return;
        if (tries >= FIRST_MAX_TRIES) { setFirstFailed(true); return; }
        // 새 URL 로 다시 시도한다(만료·캐시 문제 대비).
        timer = setTimeout(() => {
          void (async () => {
            let next = url;
            try { next = (await getAiMedSession(sessionId)).segments[0]?.audio_url ?? url; } catch { /* 같은 URL 로 재시도 */ }
            if (!cancelled) await attempt(next, tries + 1);
          })();
        }, FIRST_RETRY_MS);
      }
    };
    void attempt(firstUrl, 1);
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [enabled, sessionId, firstUrl, generation]);

  const refreshSegments = useCallback(async (): Promise<RefreshedSegments | null> => {
    const id = sessionRef.current?.id;
    if (!id) return null;
    const s = await getAiMedSession(id);
    return { segments: s.segments, complete: isComplete(s), totalCount: s.segments_total, generation: s.generation ?? 0 };
  }, []);

  const begin = useCallback(() => {
    if (playerRef.current || !session) return;
    const audio = new Audio();
    audio.preload = 'auto';
    const bgm = new Audio(BGM_SRC);
    const player = new MeditationPlayer({
      audio: audio as unknown as PlayerAudio,
      bgm: bgm as unknown as PlayerAudio,
      loader: getLoader(),
      refreshSegments,
      onChange: (s) => {
        phaseRef.current = s.phase;
        setState(s);
        if (s.phase === 'ended') endedRef.current();
      },
    });
    playerRef.current = player;
    player.setSegments(session.segments, {
      complete: isComplete(session), totalCount: session.segments_total,
      fallbackTotalSeconds: (session.plan?.minutes ?? 0) * 60, generation: session.generation ?? 0,
    });
    player.start();
  }, [session, refreshSegments]);

  // 경과 시간 표시를 위해 재생 중 0.5초마다 상태를 새로 읽는다.
  useEffect(() => {
    if (!enabled) return undefined;
    const id = setInterval(() => {
      const p = playerRef.current;
      if (p && phaseRef.current !== 'ended') setState(p.getState());
    }, 500);
    return () => clearInterval(id);
  }, [enabled]);

  // 화면이 가려지면 낭독·BGM·쉼을 멈추고 위치를 보존한다. 다시 보일 때는 눌러서 이어 듣는다.
  useEffect(() => {
    const onVisibility = (): void => {
      if (document.visibilityState === 'hidden') playerRef.current?.pause();
    };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);

  // 페이지를 떠나면 요청을 끊고 Blob URL·오디오를 정리한다.
  useEffect(() => () => {
    playerRef.current?.destroy();
    playerRef.current = null;
    loaderRef.current?.abortAll();
    loaderRef.current = null;
  }, []);

  const toggle = useCallback(() => {
    const p = playerRef.current;
    if (!p) return;
    if (p.getState().phase === 'paused') p.resume(); else p.pause();
  }, []);
  const skip = useCallback((delta: -1 | 1) => playerRef.current?.skip(delta), []);
  const retry = useCallback(() => playerRef.current?.retry(), []);

  const getLevel = useCallback((): number => {
    if (phaseRef.current !== 'playing') return 0;
    // 가상 음량: 음절 리듬(약 4Hz)의 부드러운 일렁임
    const t = performance.now() / 1000;
    return 0.38 + 0.2 * Math.sin(t * 4.1) * Math.sin(t * 0.9 + 1);
  }, []);

  return { state, firstReady, firstFailed, failure: state.failure, begin, toggle, skip, retry, getLevel };
}
