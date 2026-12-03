// SDD-338 F5 — 명상 재생기 훅. MeditationPlayer 를 React 상태에 연결한다.
import { useCallback, useEffect, useRef, useState } from 'react';
import type { AiMedSession } from '../../../lib/api/ai-meditation';
import { analyserLevel } from '../../../lib/ai-meditation/audio-level';
import { MeditationPlayer, type PlayerAudio, type PlayerState } from '../../../lib/ai-meditation/player';

const BGM_SRC = '/bgm/bgm-ambient.mp3';
// 낭독 음성은 S3 presigned URL(교차 출처)이라 CORS 가 없으면 MediaElementSource 가 소리를 막는다.
// 버킷 CORS 가 확인된 환경에서만 VITE_AI_MEDITATION_ANALYSER=true 로 실제 음량을 쓴다(기본은 부드러운 가상 음량).
const USE_ANALYSER = import.meta.env.VITE_AI_MEDITATION_ANALYSER === 'true';

const IDLE: PlayerState = { index: 0, phase: 'idle', elapsed: 0, total: 0 };

export interface MeditationPlayerView {
  state: PlayerState;
  /** 사용자 제스처 안에서 호출. */
  begin: () => void;
  toggle: () => void;
  skip: (delta: -1 | 1) => void;
  /** 낭독 음량 0~1(물결 source). */
  getLevel: () => number;
}

export function useMeditationPlayer(session: AiMedSession | null, enabled: boolean, onEnded: () => void): MeditationPlayerView {
  const [state, setState] = useState<PlayerState>(IDLE);
  const playerRef = useRef<MeditationPlayer | null>(null);
  const levelRef = useRef<(() => number) | null>(null);
  const phaseRef = useRef<PlayerState['phase']>('idle');
  const endedRef = useRef(onEnded);
  endedRef.current = onEnded;
  const ctxRef = useRef<AudioContext | null>(null);

  // 폴링으로 구간이 늘어날 때마다 재생기에 반영한다.
  useEffect(() => {
    if (!session || !playerRef.current) return;
    const complete = session.status === 'ready' || session.status === 'done'
      || (session.segments_total > 0 && session.segments.length >= session.segments_total && session.segments_ready >= session.segments_total);
    playerRef.current.setSegments(session.segments, {
      complete,
      totalCount: session.segments_total,
      fallbackTotalSeconds: (session.plan?.minutes ?? 0) * 60,
    });
  }, [session]);

  const begin = useCallback(() => {
    if (playerRef.current || !session) return;
    const audio = new Audio();
    audio.preload = 'auto';
    const bgm = new Audio(BGM_SRC);
    if (USE_ANALYSER) {
      try {
        audio.crossOrigin = 'anonymous';
        const Ctor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (Ctor) {
          const ctx = new Ctor();
          ctxRef.current = ctx;
          const src = ctx.createMediaElementSource(audio);
          const an = ctx.createAnalyser();
          an.fftSize = 1024;
          src.connect(an);
          an.connect(ctx.destination);
          levelRef.current = analyserLevel(an);
          void ctx.resume();
        }
      } catch { levelRef.current = null; }
    }
    const player = new MeditationPlayer({
      audio: audio as unknown as PlayerAudio,
      bgm: bgm as unknown as PlayerAudio,
      onChange: (s) => {
        phaseRef.current = s.phase;
        setState(s);
        if (s.phase === 'ended') endedRef.current();
      },
    });
    playerRef.current = player;
    const complete = session.status === 'ready' || session.status === 'done';
    player.setSegments(session.segments, {
      complete, totalCount: session.segments_total, fallbackTotalSeconds: (session.plan?.minutes ?? 0) * 60,
    });
    player.start();
  }, [session]);

  // 경과 시간 표시를 위해 재생 중 0.5초마다 상태를 새로 읽는다.
  useEffect(() => {
    if (!enabled) return undefined;
    const id = setInterval(() => {
      const p = playerRef.current;
      if (p && phaseRef.current !== 'ended') setState(p.getState());
    }, 500);
    return () => clearInterval(id);
  }, [enabled]);

  useEffect(() => () => {
    playerRef.current?.destroy();
    playerRef.current = null;
    void ctxRef.current?.close().catch(() => undefined);
    ctxRef.current = null;
  }, []);

  const toggle = useCallback(() => {
    const p = playerRef.current;
    if (!p) return;
    if (p.getState().phase === 'paused') p.resume(); else p.pause();
  }, []);
  const skip = useCallback((delta: -1 | 1) => playerRef.current?.skip(delta), []);

  const getLevel = useCallback((): number => {
    if (phaseRef.current !== 'playing') return 0;
    if (levelRef.current) return levelRef.current();
    // 가상 음량: 음절 리듬(약 4Hz)의 부드러운 일렁임
    const t = performance.now() / 1000;
    return 0.38 + 0.2 * Math.sin(t * 4.1) * Math.sin(t * 0.9 + 1) ;
  }, []);

  return { state, begin, toggle, skip, getLevel };
}
