// SDD-338 F5 / SDD-339 F4 — 명상 재생기 훅. MeditationPlayer 를 React 상태에 연결한다.
// 낭독은 fetch→Blob→Object URL 로 재생한다(crossOrigin·MediaElementSource 분석기 경로 없음). 물결은 재생 중 가상 음량.
import { useCallback, useEffect, useRef, useState } from 'react';
import { getAiMedSession, type AiMedSession } from '../../../lib/api/ai-meditation';
import { MeditationPlayer, type PlayerAudio, type PlayerFailure, type PlayerState, type RefreshedSegments } from '../../../lib/ai-meditation/player';
import { SegmentLoader } from '../../../lib/ai-meditation/segment-loader';
import {
  BGM_TRACKS, BgmEngine, loadBgmVolume, pickBgmTrack, saveBgmTrack, saveBgmVolume, type BgmTrack,
} from '../../../lib/ai-meditation/bgm-engine';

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
  /** 길이 변경 요청 중(true)에는 구세대 첫 구간으로 시작되지 않도록 firstReady 를 즉시 false 로 둔다. 실패·완료 뒤 false 로 풀어 다시 확인. */
  holdStart: (hold: boolean) => void;
  /** 사용자 제스처 안에서 호출. */
  begin: () => void;
  toggle: () => void;
  skip: (delta: -1 | 1) => void;
  /** 실패한 구간을 새 URL 로 다시 불러온다. */
  retry: () => void;
  /** SDD-345: 오래 기다릴 때의 선택. finishEarly 는 생성 실패에도 쓴다. */
  keepWaiting: () => void;
  finishEarly: () => void;
  /** 낭독 음량 0~1(물결 source). */
  getLevel: () => number;
  /** 배경음 조절(음량 0~1·음원 선택). 기기에 기억한다. */
  bgm: BgmControls;
}

export interface BgmControls {
  volume: number;
  setVolume: (v: number) => void;
  track: BgmTrack;
  tracks: readonly BgmTrack[];
  setTrack: (id: string) => void;
}

function isComplete(s: AiMedSession): boolean {
  return s.status === 'ready' || s.status === 'done'
    || (s.segments_total > 0 && s.segments.length >= s.segments_total && s.segments_ready >= s.segments_total);
}

/** SDD-345: 재생기에 넘기는 세션 옵션(11분 이상은 긴 명상). */
function playerOptions(s: AiMedSession) {
  return {
    complete: isComplete(s), totalCount: s.segments_total,
    fallbackTotalSeconds: (s.plan?.minutes ?? 0) * 60, generation: s.generation ?? 0,
    long: (s.plan?.minutes ?? 0) >= 11, urlTtlSeconds: s.audio_url_ttl_s,
  };
}

export function useMeditationPlayer(session: AiMedSession | null, enabled: boolean, onEnded: (last: PlayerState) => void): MeditationPlayerView {
  const [state, setState] = useState<PlayerState>(IDLE);
  const [firstReadyRaw, setFirstReady] = useState(false);
  const [held, setHeld] = useState(false);
  const firstReady = firstReadyRaw && !held;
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
  // 폴링마다 서명 URL 이 바뀌어도 첫 구간을 다시 받지 않도록, 효과 의존성에는 '있다/없다'만 쓰고 URL 은 ref 로 읽는다.
  const hasFirstUrl = firstUrl !== null;
  const firstUrlRef = useRef(firstUrl);
  firstUrlRef.current = firstUrl;
  const generationRef = useRef(generation);
  const bgmRef = useRef<BgmEngine | null>(null);
  const [bgmVolume, setBgmVolumeState] = useState<number>(() => loadBgmVolume());
  const technique = session?.summary?.technique ?? null;
  const [bgmTrackId, setBgmTrackId] = useState<string | null>(null);
  const bgmTrack = bgmTrackId
    ? (BGM_TRACKS.find((t) => t.id === bgmTrackId) ?? pickBgmTrack(technique))
    : pickBgmTrack(technique);

  const getLoader = (): SegmentLoader => {
    if (!loaderRef.current) loaderRef.current = new SegmentLoader();
    return loaderRef.current;
  };

  // 폴링으로 구간이 늘어날 때마다 재생기에 반영한다.
  useEffect(() => {
    if (!session || !playerRef.current) return;
    playerRef.current.setSegments(session.segments, playerOptions(session));
  }, [session]);

  // 세대가 바뀌면(5↔10분) 이전 세대 Blob·요청을 모두 버리고 첫 구간을 다시 확인한다.
  useEffect(() => {
    if (generationRef.current === generation) return;
    generationRef.current = generation;
    loaderRef.current?.abortAll();
    setFirstReady(false);
    setFirstFailed(false);
    setHeld(false);
  }, [generation]);

  // 시작 전: 첫 구간을 받아 Blob + canplay 를 확인한다. 준비 화면에서 오래 기다려도 이 Blob 은 만료되지 않는다.
  useEffect(() => {
    const startUrl = firstUrlRef.current;
    if (!enabled || !sessionId || !startUrl || playerRef.current || held) return undefined;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const loader = getLoader();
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
    void attempt(startUrl, 1);
    return () => { cancelled = true; if (timer) clearTimeout(timer); };
  }, [enabled, sessionId, hasFirstUrl, generation, held]);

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
    // 배경음 엔진은 시작 버튼 제스처 안에서 만들어 잠금을 푼다(iOS). 음량·이음새는 엔진이 맡는다.
    bgmRef.current?.destroy();
    const bgm = new BgmEngine(bgmTrack.src, bgmVolume);
    bgm.unlock();
    bgmRef.current = bgm;
    const player = new MeditationPlayer({
      audio: audio as unknown as PlayerAudio,
      bgm,
      loader: getLoader(),
      refreshSegments,
      onChange: (s) => {
        phaseRef.current = s.phase;
        setState(s);
        if (s.phase === 'ended') endedRef.current(s);
      },
    });
    playerRef.current = player;
    player.setSegments(session.segments, playerOptions(session));
    player.start();
  }, [session, refreshSegments, bgmTrack.src, bgmVolume]);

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

  // 재생 단계를 벗어나거나(위기·오류·마침) 다른 세션이 되면 재생기를 정리한다 — 소리가 남지 않고 새 명상이 다시 시작될 수 있다.
  useEffect(() => {
    if (!enabled || !sessionId) return undefined;
    return () => {
      playerRef.current?.destroy();
      playerRef.current = null;
      bgmRef.current?.destroy();
      bgmRef.current = null;
      loaderRef.current?.abortAll();
      loaderRef.current = null;
      phaseRef.current = 'idle';
      setState(IDLE);
      setFirstReady(false);
      setFirstFailed(false);
      setHeld(false);
    };
  }, [enabled, sessionId]);

  const toggle = useCallback(() => {
    const p = playerRef.current;
    if (!p) return;
    if (p.getState().phase === 'paused') p.resume(); else p.pause();
  }, []);
  const skip = useCallback((delta: -1 | 1) => playerRef.current?.skip(delta), []);
  const retry = useCallback(() => playerRef.current?.retry(), []);
  const holdStart = useCallback((hold: boolean) => {
    setHeld(hold);
    if (hold) setFirstReady(false);
  }, []);

  const keepWaiting = useCallback(() => playerRef.current?.keepWaiting(), []);
  const finishEarly = useCallback(() => playerRef.current?.finishEarly(), []);

  const getLevel = useCallback((): number => {
    if (phaseRef.current !== 'playing') return 0;
    // 가상 음량: 음절 리듬(약 4Hz)의 부드러운 일렁임
    const t = performance.now() / 1000;
    return 0.38 + 0.2 * Math.sin(t * 4.1) * Math.sin(t * 0.9 + 1);
  }, []);

  const setBgmVolume = useCallback((v: number) => {
    const c = Math.min(1, Math.max(0, v));
    setBgmVolumeState(c);
    saveBgmVolume(c);
    bgmRef.current?.setVolume(c);
  }, []);
  const setBgmTrack = useCallback((id: string) => {
    const t = BGM_TRACKS.find((x) => x.id === id);
    if (!t) return;
    setBgmTrackId(id);
    saveBgmTrack(id);
    bgmRef.current?.setTrack(t.src);
  }, []);

  const bgm: BgmControls = { volume: bgmVolume, setVolume: setBgmVolume, track: bgmTrack, tracks: BGM_TRACKS, setTrack: setBgmTrack };

  return { state, firstReady, firstFailed, failure: state.failure, holdStart, begin, toggle, skip, retry, keepWaiting, finishEarly, getLevel, bgm };
}
