// SDD-338 F2/F4 — 음성 대화 훅. LiveClient 를 세션에 붙이고 화면용 상태(자막·말하는 쪽·시간)를 만든다.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  aiMedErrorCode, getAiMedLiveToken, postAiMedUtterances, type AiMedLiveToken, type AiMedUtterance,
} from '../../../lib/api/ai-meditation';
import { LiveClient, type LiveFailReason, type LiveTurn } from '../../../lib/ai-meditation/live-client';
import type { MicCapture } from '../../../lib/ai-meditation/mic-capture';
import type { PcmPlayer } from '../../../lib/ai-meditation/pcm-player';
import { VOICE_LIMIT_SECONDS, nextOfferOpen, voiceSuggestVisible } from '../../../lib/ai-meditation/flow';

export interface VoiceHandles { mic: MicCapture; player: PcmPlayer }
/** 전환 컨트롤러가 음성 세션을 닫고 미저장 발화를 확인할 때 쓰는 손잡이. */
export interface VoiceControl { stop: () => void; flush: () => Promise<VoiceFlushResult> }
/** failed=저장하지 못한 발화가 남음(이 상태로는 안전 확인이 안 됐으므로 명상을 만들지 않는다), lastTurnId=마지막 저장 확인 턴. */
export interface VoiceFlushResult { stop: boolean; failed: boolean; lastTurnId?: string }
export type VoiceStatus = 'connecting' | 'live' | 'failed' | 'ended';

interface Args {
  sessionId: string;
  handles: VoiceHandles;
  onCrisis: () => void;
  /** 회원이 명상 제안에 동의했다(도구 호출/전사). 받는 쪽이 전환을 한 번만 실행한다. */
  onConsent?: (path: 'tool' | 'transcript', userText: string, control: VoiceControl) => void;
}

export interface LiveVoiceView {
  status: VoiceStatus;
  failReason: LiveFailReason | null;
  speaker: 'listen' | 'speak';
  muted: boolean;
  seconds: number;
  turns: number;
  /** AI 가 명상 제안을 말하고 재생을 마친 시점부터 [명상 시작]을 보인다(SDD-341). 회원이 다른 말을 하면 닫힌다. 6분 초과 때도 켜진다. */
  suggest: boolean;
  caption: { prev: string; live: string };
  getLevel: () => number;
  toggleMute: () => void;
  stop: () => void;
  /** stop 이후 저장 큐를 비우고(실패분 재전송) 안전 결과를 돌려준다. */
  flush: () => Promise<VoiceFlushResult>;
}

const toItems = (t: LiveTurn): AiMedUtterance[] => [
  ...(t.user ? [{ role: 'user' as const, text: t.user }] : []),
  ...(t.ai ? [{ role: 'ai' as const, text: t.ai }] : []),
];

/** 서버 게이트(last_turn_id)에 알릴 ID — 회원 발화가 있는 턴만. AI 말만 있는 턴은 회원 항목이 없어 서버가 찾지 못한다(L2-05). */
export const memberTurnId = (t: LiveTurn): string | undefined => (t.id && t.user ? t.id : undefined);

export function useLiveVoice({ sessionId, handles, onCrisis, onConsent }: Args): LiveVoiceView {
  const [status, setStatus] = useState<VoiceStatus>('connecting');
  const [failReason, setFailReason] = useState<LiveFailReason | null>(null);
  const [speaker, setSpeaker] = useState<'listen' | 'speak'>('listen');
  const [muted, setMuted] = useState(false);
  const [seconds, setSeconds] = useState(0);
  const [turns, setTurns] = useState(0);
  const [overLimit, setOverLimit] = useState(false);
  // SDD-341: 직전 완료 턴에서 AI 가 명상을 권했는가. 버튼은 AI 재생이 끝난 뒤에 보인다(멘트와 같은 순간).
  const [offerOpen, setOfferOpen] = useState(false);
  const [turn, setTurn] = useState<LiveTurn>({ user: '', ai: '' });
  const [last, setLast] = useState<LiveTurn>({ user: '', ai: '' });
  const speakerRef = useRef<'listen' | 'speak'>('listen');
  const clientRef = useRef<LiveClient | null>(null);
  const crisisRef = useRef(onCrisis);
  crisisRef.current = onCrisis;
  const consentRef = useRef(onConsent);
  consentRef.current = onConsent;
  // 발화 저장은 순서를 지킨다. 전환 중 컴포넌트가 사라져도 큐는 끝까지 간다.
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const safetyStopRef = useRef(false);
  const cancelledRef = useRef(false);

  /** 저장에 실패한 턴(같은 turn_id 로 다시 보내면 서버가 한 번만 저장한다). */
  const unsavedRef = useRef<LiveTurn[]>([]);
  const lastSavedIdRef = useRef<string | undefined>(undefined);

  /** 한 턴을 저장한다. 성공이면 true. 안전 중단(stop)이면 대화를 닫고 위기 화면으로 보낸다. */
  const saveTurn = useCallback(async (t: LiveTurn): Promise<boolean> => {
    const items = toItems(t);
    if (items.length === 0) return true;
    try {
      const res = await postAiMedUtterances(sessionId, items, t.id);
      const memberId = memberTurnId(t);
      if (memberId) lastSavedIdRef.current = memberId;
      if (res.stop) {
        safetyStopRef.current = true;
        if (!cancelledRef.current) {
          clientRef.current?.close();
          setStatus('ended');
          crisisRef.current();
        }
      }
      return true;
    } catch {
      return false;
    }
  }, [sessionId]);

  /** 한 턴(또는 미저장 조각)을 순서대로 저장한다. 실패한 턴은 보관했다가 flush 에서 다시 보낸다. */
  const enqueueSave = useCallback((t: LiveTurn): void => {
    if (toItems(t).length === 0) return;
    queueRef.current = queueRef.current.then(async () => {
      const ok = await saveTurn(t);
      if (!ok) unsavedRef.current = [...unsavedRef.current, t];
    });
  }, [saveTurn]);

  const stop = useCallback(() => {
    const client = clientRef.current;
    // 끝나지 않은 마지막 발화(예: 동의 "좋아")도 저장 큐에 올린 뒤 닫는다.
    const pending = client?.consumeTurn();
    if (pending) enqueueSave(pending);
    client?.close();
    clientRef.current = null;
    setStatus('ended');
  }, [enqueueSave]);

  const flush = useCallback(async (): Promise<VoiceFlushResult> => {
    await queueRef.current;
    // 앞서 실패한 발화를 순서대로 다시 저장한다. 하나라도 못 보내면 failed — 안전 확인 없이 명상을 만들지 않는다.
    const retry = unsavedRef.current;
    unsavedRef.current = [];
    for (let i = 0; i < retry.length; i += 1) {
      if (!(await saveTurn(retry[i]))) {
        unsavedRef.current = retry.slice(i);
        break;
      }
    }
    return { stop: safetyStopRef.current, failed: unsavedRef.current.length > 0, lastTurnId: lastSavedIdRef.current };
  }, [saveTurn]);
  const controlRef = useRef<VoiceControl>({ stop, flush });
  controlRef.current = { stop, flush };

  useEffect(() => {
    let cancelled = false;
    cancelledRef.current = false;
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
        onConsent: (path, userText) => {
          if (cancelled) return;
          consentRef.current?.(path, userText, controlRef.current);
        },
        onTurn: (t) => {
          if (cancelled) return;
          setLast((prev) => ({ user: t.user || prev.user, ai: t.ai || prev.ai }));
          setTurn({ user: '', ai: '' });
          if (t.user) setTurns((n) => n + 1);
          // 제안 턴이면 열고, 회원이 말했는데 제안이 아니면 닫는다(거절·다른 이야기). AI 말만 있는 제안 이후 턴은 유지.
          setOfferOpen((prev) => nextOfferOpen(prev, t));
          enqueueSave(t);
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
      cancelledRef.current = true;
      clearTimeout(startTimer);
      clientRef.current?.close();
      clientRef.current = null;
    };
  }, [sessionId, handles, enqueueSave]);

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

  const getLevel = useCallback(
    () => (speakerRef.current === 'speak' ? handles.player.getLevel() : handles.mic.getLevel()),
    [handles],
  );

  const caption = speaker === 'speak'
    ? { prev: turn.user || last.user, live: turn.ai }
    : { prev: turn.ai || last.ai, live: turn.user };

  return {
    status, failReason, speaker, muted, seconds, turns,
    suggest: voiceSuggestVisible({ offerOpen, speaker, status, overLimit }),
    caption, getLevel, toggleMute, stop, flush,
  };
}
