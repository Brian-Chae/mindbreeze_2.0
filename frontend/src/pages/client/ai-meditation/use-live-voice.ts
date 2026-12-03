// SDD-338 F2/F4 — 음성 대화 훅. LiveClient 를 세션에 붙이고 화면용 상태(자막·말하는 쪽·시간)를 만든다.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  aiMedErrorCode, getAiMedLiveToken, postAiMedUtterances, type AiMedLiveToken,
} from '../../../lib/api/ai-meditation';
import { LiveClient, type LiveFailReason, type LiveTurn } from '../../../lib/ai-meditation/live-client';
import type { MicCapture } from '../../../lib/ai-meditation/mic-capture';
import type { PcmPlayer } from '../../../lib/ai-meditation/pcm-player';
import { SUGGEST_AFTER_TURNS, VOICE_LIMIT_SECONDS } from '../../../lib/ai-meditation/flow';

export interface VoiceHandles { mic: MicCapture; player: PcmPlayer }
export type VoiceStatus = 'connecting' | 'live' | 'failed' | 'ended';

interface Args {
  sessionId: string;
  handles: VoiceHandles;
  onCrisis: () => void;
}

export interface LiveVoiceView {
  status: VoiceStatus;
  failReason: LiveFailReason | null;
  speaker: 'listen' | 'speak';
  muted: boolean;
  seconds: number;
  turns: number;
  /** 6분 초과 또는 4턴 이상 → 명상 권유 상태. */
  suggest: boolean;
  caption: { prev: string; live: string };
  getLevel: () => number;
  toggleMute: () => void;
  stop: () => void;
}

export function useLiveVoice({ sessionId, handles, onCrisis }: Args): LiveVoiceView {
  const [status, setStatus] = useState<VoiceStatus>('connecting');
  const [failReason, setFailReason] = useState<LiveFailReason | null>(null);
  const [speaker, setSpeaker] = useState<'listen' | 'speak'>('listen');
  const [muted, setMuted] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [turns, setTurns] = useState(0);
  const [overLimit, setOverLimit] = useState(false);
  const [turn, setTurn] = useState<LiveTurn>({ user: '', ai: '' });
  const [last, setLast] = useState<LiveTurn>({ user: '', ai: '' });
  const speakerRef = useRef<'listen' | 'speak'>('listen');
  const clientRef = useRef<LiveClient | null>(null);
  const crisisRef = useRef(onCrisis);
  crisisRef.current = onCrisis;

  useEffect(() => {
    let cancelled = false;
    let queue: Promise<void> = Promise.resolve();
    // StrictMode 의 mount→cleanup→mount 에서 마이크·재생기가 먼저 닫히지 않게 시작을 한 틱 미룬다.
    const startTimer = setTimeout(() => {
      const client = new LiveClient({
        player: handles.player,
        mic: handles.mic,
        getToken: async (): Promise<AiMedLiveToken> => {
          try {
            return await getAiMedLiveToken(sessionId);
          } catch (e) {
            if (aiMedErrorCode(e) === 'AI_MED_TOKEN_LIMIT') throw Object.assign(new Error('token_limit'), { liveReason: 'token_limit' as const });
            throw e;
          }
        },
        onReady: () => { if (!cancelled) setStatus('live'); },
        onSpeaker: (s) => { speakerRef.current = s; if (!cancelled) setSpeaker(s); },
        onTranscript: (t) => { if (!cancelled) setTurn(t); },
        onTurn: (t) => {
          if (cancelled) return;
          setLast((prev) => ({ user: t.user || prev.user, ai: t.ai || prev.ai }));
          setTurn({ user: '', ai: '' });
          if (t.user) setTurns((n) => n + 1);
          const items = [
            ...(t.user ? [{ role: 'user' as const, text: t.user }] : []),
            ...(t.ai ? [{ role: 'ai' as const, text: t.ai }] : []),
          ];
          // 발화 저장은 순서를 지킨다. 저장 실패는 대화를 막지 않는다.
          queue = queue.then(async () => {
            try {
              const res = await postAiMedUtterances(sessionId, items);
              if (res.stop && !cancelled) {
                client.close();
                setStatus('ended');
                crisisRef.current();
              }
            } catch { /* 저장 실패는 무시하고 대화를 이어 간다 */ }
          });
        },
        onFail: (reason) => {
          if (cancelled) return;
          setFailReason(reason);
          setStatus('failed');
        },
      });
      clientRef.current = client;
      void client.start();
    }, 0);
    return () => {
      cancelled = true;
      clearTimeout(startTimer);
      clientRef.current?.close();
      clientRef.current = null;
    };
  }, [sessionId, handles]);

  // 대화 시간(연결되어 있는 동안) — 6분을 넘기면 연결을 닫고 명상 권유 상태로 둔다.
  useEffect(() => {
    if (status !== 'live') return undefined;
    const id = setInterval(() => setSeconds((s) => s + 1), 1000);
    return () => clearInterval(id);
  }, [status]);

  useEffect(() => {
    if (status === 'live' && seconds >= VOICE_LIMIT_SECONDS) {
      clientRef.current?.close();
      setOverLimit(true);
      setStatus('ended');
    }
  }, [seconds, status]);

  const toggleMute = useCallback(() => {
    setMuted((m) => {
      handles.mic.setMuted(!m);
      return !m;
    });
  }, [handles]);

  const stop = useCallback(() => {
    clientRef.current?.close();
    clientRef.current = null;
    setStatus('ended');
  }, []);

  const getLevel = useCallback(
    () => (speakerRef.current === 'speak' ? handles.player.getLevel() : handles.mic.getLevel()),
    [handles],
  );

  const caption = speaker === 'speak'
    ? { prev: turn.user || last.user, live: turn.ai }
    : { prev: turn.ai || last.ai, live: turn.user };

  return {
    status, failReason, speaker, muted, seconds, turns,
    suggest: overLimit || turns >= SUGGEST_AFTER_TURNS,
    caption, getLevel, toggleMute, stop,
  };
}
