// SDD-338 F4 / SDD-339 — /app/ai : AI 대화형 맞춤 명상 단일 라우트. 내부 단계(상태기계)로 화면을 오간다.
import { useCallback, useEffect, useReducer, useRef, useState, type CSSProperties, type ReactElement } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuthStore } from '../../../stores/authStore';
import { useWakeLock } from '../../../hooks/useWakeLock';
import {
  agreeAiMed, aiMedErrorCode, createAiMedSession, finishAiMed, getAiMedSession, getAiMedStatus, planAiMed, postAiMedMessage,
  type AiMedSession, type AiMedStatusInfo,
} from '../../../lib/api/ai-meditation';
import {
  eventForApiError, flowReducer, freeCountLabel, initialFlow, SESSION_CLOSED_MESSAGE, TRANSITION_LINE, type Stage,
} from '../../../lib/ai-meditation/flow';
import { FEELING_MAX } from '../../../lib/ai-meditation/flow';
import { aimLog } from '../../../lib/ai-meditation/aim-log';
import { MicCapture } from '../../../lib/ai-meditation/mic-capture';
import { MIC_FAIL_NOTICE, micErrorKind, micErrorName } from '../../../lib/ai-meditation/mic-error';
import { PcmPlayer } from '../../../lib/ai-meditation/pcm-player';
import './ai-meditation.css';
import { ConsentSheet, CrisisScreen, DoneScreen, ErrorScreen, LimitScreen, StartScreen } from './screens-entry';
import { TextScreen, TransitionScreen, VoiceScreen, type ChatMessage } from './screens-talk';
import { NarrationFailureScreen, PlayerScreen, PrepScreen } from './screens-meditation';
import { AimLayout, type AimSideInfo } from './aim-layout';
import { HistoryDetailSheet, ReplayDoneScreen } from './history-ui';
import type { PlayerState } from '../../../lib/ai-meditation/player';
import { useAiMedHistory } from './use-ai-med-history';
import { useLiveVoice, type VoiceControl, type VoiceHandles } from './use-live-voice';
import { useMeditationPlayer } from './use-meditation-player';
import { useMeditationTransition } from './use-meditation-transition';
import { useSessionPoll } from './use-session-poll';

const BG: Record<Stage, string> = {
  start: 'background5', consent: 'background5', voice: 'background5', text: 'background5',
  transition: 'background8', preparing: 'background8', playing: 'background8', failed: 'background8',
  done: 'background1', crisis: 'background1', limit: 'background1', error: 'background1',
};

const GREETING = '안녕하세요, 저는 AI예요. 오늘 하루는 어땠어요? 편하게 이야기해 주세요.';
const FAILED_MESSAGE = '명상을 만들지 못했어요. 잠시 뒤에 다시 시도해 주세요.';
const VOICE_SAVE_FAILED = '방금 말을 저장하지 못했어요. 글로 한 번 더 보내 주시면 이어서 명상을 만들 수 있어요.';
const FINISH_SAVE_FAILED = '소감을 저장하지 못했어요. 다시 눌러 저장하거나, 저장하지 않고 홈으로 갈 수 있어요.';

interface VoiceStageProps {
  sessionId: string;
  handles: VoiceHandles;
  busy: boolean;
  onCrisis: () => void;
  onText: (control: VoiceControl) => void;
  onFinish: (hasTurns: boolean, control: VoiceControl) => void;
  onConsent: (path: 'tool' | 'transcript', userText: string, control: VoiceControl) => void;
  onClose: () => void;
}

/** 음성 대화 단계: 훅을 화면에 연결한다. */
function VoiceStage(props: VoiceStageProps) {
  const voice = useLiveVoice({
    sessionId: props.sessionId, handles: props.handles, onCrisis: props.onCrisis, onConsent: props.onConsent,
  });
  return (
    <VoiceScreen voice={voice} busy={props.busy} onText={() => props.onText({ stop: voice.stop, flush: voice.flush })} onClose={props.onClose}
      onFinish={() => props.onFinish(voice.turns > 0, { stop: voice.stop, flush: voice.flush })} />
  );
}

function releaseHandles(h: VoiceHandles | null): void {
  if (!h) return;
  try { h.mic.stop(); } catch { /* 무시 */ }
  try { h.player.close(); } catch { /* 무시 */ }
}

export default function AiMeditationPage() {
  const navigate = useNavigate();
  const userName = useAuthStore((s) => s.user?.name);
  const [flow, dispatch] = useReducer(flowReducer, initialFlow);
  const [status, setStatus] = useState<AiMedStatusInfo | null>(null);
  const [session, setSession] = useState<AiMedSession | null>(null);
  const [busy, setBusy] = useState(false);
  const [startNotice, setStartNotice] = useState<string | null>(null);
  /** 마이크를 열지 못한 사유 — 시작 화면에 남아 [다시 시도]·[글로 하기]를 준다. */
  const [micNotice, setMicNotice] = useState<string | null>(null);
  const [consentError, setConsentError] = useState<string | null>(null);
  const [voiceHandles, setVoiceHandles] = useState<VoiceHandles | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [sending, setSending] = useState(false);
  const [suggest, setSuggest] = useState(false);
  const [prepNotice, setPrepNotice] = useState<string | null>(null);
  /** SDD-343: 저장된 명상 다시 듣기 중 — 준비·마침 화면이 달라지고 finish 를 부르지 않는다. */
  const [replay, setReplay] = useState(false);
  /** 음성→글 전환 때 마지막 발화를 저장하지 못한 상태 — 다음 글 전송이 성공할 때까지 명상 생성을 막는다. */
  const voiceSaveFailedRef = useRef(false);
  const [finishError, setFinishError] = useState<string | null>(null);
  const finishFailedRef = useRef(false);
  const [pollEpoch, setPollEpoch] = useState(0);
  const genRef = useRef(0);
  const finishEarlyRef = useRef<() => void>(() => undefined);
  /** SDD-345: 마무리로 건너뛰어 끝낸 경우 실제로 들은 분. */
  const [listenedMinutes, setListenedMinutes] = useState<number | null>(null);
  const minutesLock = useRef(false);
  const holdStartRef = useRef<(hold: boolean) => void>(() => undefined);
  const pendingHandles = useRef<VoiceHandles | null>(null);
  const msgId = useRef(0);
  const mounted = useRef(true);
  const stageRef = useRef<Stage>(flow.stage);
  stageRef.current = flow.stage;

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; releaseHandles(pendingHandles.current); };
  }, []);

  const refreshStatus = useCallback(async (): Promise<void> => {
    try {
      const s = await getAiMedStatus();
      if (!mounted.current) return;
      setStatus(s);
    } catch (e) {
      if (!mounted.current) return;
      if (aiMedErrorCode(e) === 'AI_MEDITATION_DISABLED') dispatch(eventForApiError(e, 'voice'));
    }
  }, []);

  useEffect(() => { void refreshStatus(); }, [refreshStatus]);
  // 무료 횟수를 다 썼으면 시작 화면 대신 안내를 보인다.
  useEffect(() => {
    if (status && status.free_left <= 0 && stageRef.current === 'start') dispatch({ type: 'LIMIT' });
  }, [status]);
  // 마침 화면에서는 남은 무료 횟수를 다시 읽는다.
  useEffect(() => { if (flow.stage === 'done') void refreshStatus(); }, [flow.stage, refreshStatus]);

  const addMessage = useCallback((role: ChatMessage['role'], text: string) => {
    msgId.current += 1;
    const id = msgId.current;
    setMessages((prev) => [...prev, { id, role, text }]);
  }, []);

  const goHome = useCallback(() => { navigate('/app'); }, [navigate]);

  /** 글 대화 세션을 열고 글 화면으로 간다. notice 가 있으면 마이크 대체 안내. */
  const openTextSession = useCallback(async (micNotice?: string): Promise<void> => {
    setBusy(true);
    try {
      const s = await createAiMedSession('text');
      if (!mounted.current) return;
      setSession(s);
      setMessages([]);
      msgId.current = 0;
      addMessage('ai', s.opening_line?.trim() || GREETING);
      setSuggest(false);
      void refreshStatus();
      dispatch(micNotice
        ? { type: 'MIC_UNAVAILABLE', notice: micNotice }
        : { type: 'REQUEST_START', mode: 'text', consented: true });
    } catch (e) {
      if (mounted.current) dispatch(eventForApiError(e, 'text'));
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [addMessage, refreshStatus]);

  /** 세션을 만들지 않고 시작 화면에 남는다(무료 횟수는 회원이 고를 때만 쓴다). */
  const failMic = useCallback((error: unknown): void => {
    aimLog({ event: 'mic', stage: 'open', name: micErrorName(error) });
    if (!mounted.current) return;
    setMicNotice(MIC_FAIL_NOTICE[micErrorKind(error)]);
    dispatch({ type: 'CONSENT_CANCEL' }); // 동의 시트를 거쳤어도 시작 화면으로
  }, []);

  const proceedVoice = useCallback(async (handles: VoiceHandles): Promise<void> => {
    setBusy(true);
    try {
      // 마이크 권한은 세션을 만들기 전에 확인한다.
      try {
        await handles.mic.open();
      } catch (e) {
        releaseHandles(handles);
        pendingHandles.current = null;
        failMic(e);
        return;
      }
      // 권한 대기 중 화면을 벗어났으면 세션을 만들지 않는다.
      if (!mounted.current) { releaseHandles(handles); return; }
      let s: AiMedSession;
      try {
        s = await createAiMedSession('voice');
      } catch (e) {
        releaseHandles(handles);
        pendingHandles.current = null;
        if (mounted.current) dispatch(eventForApiError(e, 'voice'));
        return;
      }
      if (!mounted.current) { releaseHandles(handles); return; }
      pendingHandles.current = null;
      setSession(s);
      setVoiceHandles(handles);
      void refreshStatus();
      dispatch({ type: 'REQUEST_START', mode: 'voice', consented: true });
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [failMic, refreshStatus]);

  /** 재생기·마이크는 사용자 제스처 안에서 만들어 둬야 iOS 에서 막히지 않는다. */
  const makeHandles = (): VoiceHandles | null => {
    try { return { mic: new MicCapture(), player: new PcmPlayer() }; } catch (e) { failMic(e); return null; }
  };

  const handleVoice = (): void => {
    if (busy) return;
    setStartNotice(null);
    setMicNotice(null);
    releaseHandles(pendingHandles.current);
    const handles = makeHandles();
    if (!handles) return;
    pendingHandles.current = handles;
    if (!status?.consented) {
      dispatch({ type: 'REQUEST_START', mode: 'voice', consented: false });
      return;
    }
    void proceedVoice(handles);
  };

  const handleText = (): void => {
    if (busy) return;
    setStartNotice(null);
    setMicNotice(null);
    if (!status?.consented) {
      dispatch({ type: 'REQUEST_START', mode: 'text', consented: false });
      return;
    }
    void openTextSession();
  };

  const handleAgree = async (): Promise<void> => {
    const mode = flow.pendingMode ?? 'voice';
    pendingHandles.current?.player.resume();
    setBusy(true);
    setConsentError(null);
    try {
      await agreeAiMed();
      if (!mounted.current) return;
      setStatus((prev) => (prev ? { ...prev, consented: true } : prev));
    } catch {
      if (mounted.current) { setConsentError('동의를 저장하지 못했어요. 잠시 뒤에 다시 눌러 주세요.'); setBusy(false); }
      return;
    }
    if (mode === 'voice') {
      const h = pendingHandles.current ?? makeHandles();
      if (!h) { setBusy(false); return; }
      pendingHandles.current = h;
      await proceedVoice(h);
    } else {
      await openTextSession();
    }
  };

  const handleCancelConsent = (): void => {
    releaseHandles(pendingHandles.current);
    pendingHandles.current = null;
    setConsentError(null);
    dispatch({ type: 'CONSENT_CANCEL' });
  };

  const switchToText = useCallback(async (control?: VoiceControl): Promise<void> => {
    // 같은 세션에서 글 대화로 이어간다 — 서버는 음성 세션에서도 글 메시지를 받고,
    // 지금까지의 음성 전사를 맥락으로 쓴다(무료 횟수 추가 차감 없음).
    // 전환 전에 마이크를 닫고 진행 중·미저장 발화를 저장해 안전 검사 없이 빠지는 말이 없게 한다(L2-04).
    let saveFailed = false;
    if (control) {
      control.stop();
      try {
        const r = await control.flush();
        if (!mounted.current) return;
        if (r.stop) { dispatch({ type: 'CRISIS' }); return; }
        saveFailed = r.failed;
      } catch { saveFailed = true; }
    }
    voiceSaveFailedRef.current = saveFailed;
    setVoiceHandles(null);
    if (!session) { await openTextSession('글로 이어서 이야기해요.'); return; }
    setMessages([]);
    msgId.current = 0;
    addMessage('ai', '좋아요, 여기서부터는 글로 이어서 이야기해요.');
    if (saveFailed) addMessage('err', VOICE_SAVE_FAILED);
    dispatch({ type: 'SWITCH_TO_TEXT' });
  }, [session, openTextSession, addMessage]);

  /** 같은 세션에서 글 대화로 돌아와 안내 문구를 보인다(명상을 만들 이야기가 아직 부족할 때 등). */
  const backToText = useCallback((message: string): void => {
    setVoiceHandles(null);
    setMessages((prev) => (prev.length === 0 ? [{ id: (msgId.current += 1), role: 'ai', text: GREETING }] : prev));
    addMessage('err', message);
    dispatch({ type: 'SWITCH_TO_TEXT' });
  }, [addMessage]);

  /**
   * 닫힌 세션(AI_MED_SESSION_CLOSED): 실제 상태를 읽어 안전 중단일 때만 위기 화면, 나머지는 일반 안내.
   * (다른 탭에서 끝났거나 실패한 세션에 109 안내를 띄우지 않는다.)
   */
  const resolveClosed = useCallback(async (sessionId: string | null): Promise<void> => {
    let stoppedForSafety = false;
    if (sessionId) {
      try { stoppedForSafety = (await getAiMedSession(sessionId)).status === 'stopped_safety'; } catch { /* 확인 실패 → 일반 안내 */ }
    }
    if (!mounted.current) return;
    dispatch(stoppedForSafety ? { type: 'CRISIS' } : { type: 'ERROR', message: SESSION_CLOSED_MESSAGE });
  }, []);

  // 버튼·도구 호출·동의 전사·글 응답이 모두 이 하나의 전환 함수로 모인다(세션당 1회).
  const transition = useMeditationTransition({
    sessionId: session?.id ?? null,
    onEnter: () => dispatch({ type: 'TRANSITION_STARTED' }),
    onPlanned: (s) => {
      if (!mounted.current) return;
      setVoiceHandles(null);
      genRef.current = s.generation ?? 0;
      setSession(s);
      setPrepNotice(null);
      dispatch({ type: 'PLAN_STARTED' });
    },
    onCrisis: () => { if (mounted.current) dispatch({ type: 'CRISIS' }); },
    onFailed: (e) => {
      if (!mounted.current) return true;
      const code = aiMedErrorCode(e);
      // 이야기가 부족한 경우는 세션이 끝난 게 아니다 — 글 대화로 돌아가 다시 전환할 수 있게 잠금을 푼다.
      if (code === 'AI_MED_EMPTY_TALK') { backToText('이야기를 조금 더 나눠 주세요. 그러면 명상을 만들 수 있어요.'); return 'reset'; }
      if (code === 'AI_MED_CRISIS') { dispatch({ type: 'CRISIS' }); return true; }
      if (code === 'AI_MED_SESSION_CLOSED') { void resolveClosed(session?.id ?? null); return true; }
      if (code === 'AI_MED_FREE_LIMIT' || code === 'AI_MED_CONSENT_REQUIRED' || code === 'AI_MEDITATION_DISABLED') {
        dispatch(eventForApiError(e, session?.mode ?? 'text'));
        return true;
      }
      return false; // 일시 오류 — 전환 화면에서 '명상 만들기' 버튼으로 다시 시도
    },
  });

  /** 음성 대화 '명상 시작'/'끝내기'. 이야기가 없으면 만들지 않고 처음으로. */
  const finishVoice = useCallback((hasTurns: boolean, control: VoiceControl): void => {
    if (!hasTurns) {
      control.stop();
      setVoiceHandles(null);
      setSession(null);
      setStartNotice('이야기를 조금 나누면 명상을 만들어 드려요.');
      dispatch({ type: 'RESET' });
      void refreshStatus();
      return;
    }
    transition.start('button', { voice: control });
  }, [transition, refreshStatus]);

  const sendText = useCallback(async (text: string): Promise<void> => {
    if (!session) return;
    addMessage('me', text);
    setSending(true);
    try {
      const res = await postAiMedMessage(session.id, text);
      if (!mounted.current) return;
      if (res.crisis || res.stop) { dispatch({ type: 'CRISIS' }); return; }
      voiceSaveFailedRef.current = false;
      // 서버가 동의를 판정하면 같은 전환 함수로 넘긴다(고정 문구는 전환 화면이 보여 준다).
      if (res.action === 'start_meditation') { transition.start('text', { userLine: text }); return; }
      addMessage('ai', res.reply);
      if (res.suggest_meditation) setSuggest(true);
    } catch (e) {
      if (!mounted.current) return;
      const code = aiMedErrorCode(e);
      if (code === 'AI_MED_LLM_UNAVAILABLE' || code === null) {
        addMessage('err', '지금 답이 늦어지고 있어요. 방금 한 말을 한 번 더 보내 주세요.');
      } else if (code === 'AI_MED_SESSION_CLOSED') {
        void resolveClosed(session.id);
      } else {
        dispatch(eventForApiError(e, 'text'));
      }
    } finally {
      if (mounted.current) setSending(false);
    }
  }, [session, addMessage, transition, resolveClosed]);

  const changeMinutes = useCallback(async (minutes: number): Promise<void> => {
    if (!session || minutesLock.current) return;
    minutesLock.current = true;
    setBusy(true);
    holdStartRef.current(true); // 응답 전에 구세대 첫 구간으로 시작되지 않게 시작 버튼을 즉시 잠근다
    try {
      const s = await planAiMed(session.id, minutes);
      if (!mounted.current) return;
      // 새 세대: 이전 세대의 늦은 폴링 응답은 버리고 폴링을 다시 시작한다.
      genRef.current = s.generation ?? genRef.current;
      setSession(s);
      setPrepNotice(null);
      setPollEpoch((n) => n + 1);
    } catch (e) {
      if (mounted.current) {
        setPrepNotice(aiMedErrorCode(e) === 'AI_MED_REGEN_LIMIT'
          ? '이 대화에서는 더 새로 만들 수 없어요. 이대로 진행할게요.' : '길이를 바꾸지 못했어요. 이대로 진행할게요.');
        holdStartRef.current(false);
      }
    } finally {
      minutesLock.current = false;
      if (mounted.current) setBusy(false);
    }
  }, [session]);

  const onPolled = useCallback((s: AiMedSession) => {
    const gen = s.generation ?? 0;
    if (gen < genRef.current) return; // 이전 세대의 늦은 응답
    genRef.current = gen;
    setSession(s);
    // 듣는 중에 생성이 끊기면 오류 화면 대신 마무리로 이어 간다.
    if (s.status === 'failed' && stageRef.current === 'playing') finishEarlyRef.current();
    else if (s.status === 'failed') dispatch({ type: 'ERROR', message: FAILED_MESSAGE });
    else if (s.status === 'stopped_safety') dispatch({ type: 'CRISIS' });
  }, []);
  const polling = flow.stage === 'preparing' || flow.stage === 'playing';
  const { connectionLost } = useSessionPoll(session?.id ?? null, polling, onPolled, pollEpoch * 1000 + (session?.generation ?? 0));

  const onEnded = useCallback((last: PlayerState) => {
    const skipped = last.listened !== undefined && last.elapsed - last.listened >= 60;
    setListenedMinutes(skipped ? Math.max(1, Math.round((last.listened ?? 0) / 60)) : null);
    dispatch({ type: 'PLAY_ENDED' });
  }, []);
  const player = useMeditationPlayer(
    session, flow.stage === 'preparing' || flow.stage === 'playing' || flow.stage === 'failed', onEnded,
  );
  holdStartRef.current = player.holdStart;
  finishEarlyRef.current = player.finishEarly;
  useWakeLock(flow.stage === 'playing');
  // 낭독 구간 실패는 '낭독을 불러오지 못했어요' 화면으로, 복구되면 재생 화면으로 돌아간다.
  const playerPhase = player.state.phase;
  useEffect(() => {
    dispatch({ type: playerPhase === 'failed' ? 'NARRATION_FAILED' : 'NARRATION_RESUMED' });
  }, [playerPhase]);

  const finishAndHome = useCallback(async (feeling: string): Promise<void> => {
    if (session) {
      setBusy(true);
      try {
        await finishAiMed(session.id, feeling.slice(0, FEELING_MAX) || undefined);
      } catch {
        if (!mounted.current) return;
        setBusy(false);
        // 처음 실패하면 입력을 지키려고 머문다. 한 번 더 누르면 저장하지 않고 홈으로 간다.
        if (!finishFailedRef.current) { finishFailedRef.current = true; setFinishError(FINISH_SAVE_FAILED); return; }
      }
    }
    goHome();
  }, [session, goHome]);

  const restart = (): void => {
    releaseHandles(pendingHandles.current);
    pendingHandles.current = null;
    setVoiceHandles(null);
    setSession(null);
    setStartNotice(null);
    setFinishError(null);
    finishFailedRef.current = false;
    setReplay(false);
    dispatch({ type: 'RESET' });
    void refreshStatus();
  };

  const beginReplay = useCallback((s: AiMedSession): void => {
    genRef.current = s.generation ?? 0;
    setSession(s);
    setReplay(true);
    setPrepNotice(null);
    dispatch({ type: 'REPLAY' });
  }, []);
  const history = useAiMedHistory(flow.stage === 'start', beginReplay);

  const { stage } = flow;
  const rootStyle = { '--aim-bg': `url(/images/${BG[stage]}.webp)` } as CSSProperties;
  const name = userName?.trim() || '회원';
  // 첫 구간 Blob 을 받아 재생 가능함을 확인한 뒤에만 시작 버튼을 연다.
  // 긴 명상은 이어진 3분이 준비돼야 연다(서버 판정).
  const canStart = player.firstReady && (session?.progress?.playable ?? true);
  const prepNoticeText = prepNotice
    ?? (connectionLost ? '연결이 불안정해요. 잠시 뒤에 다시 확인할게요.'
      : player.firstFailed ? '낭독을 준비하지 못했어요. 잠시 뒤에 다시 시도할게요.' : null);
  const segCount = session ? Math.max(session.segments_total, session.segments.length) : 0;
  const playing = stage === 'playing' || stage === 'failed';
  const curIdx = player.state.index;
  const side: AimSideInfo = {
    tags: session?.summary?.tags ?? [],
    title: session?.plan?.title,
    minutes: session?.plan?.minutes,
    stepIndex: playing && segCount > 0 ? Math.min(5, Math.floor((curIdx * 6) / segCount)) : undefined,
    captions: playing && session
      ? { prev: session.segments[curIdx - 1]?.text, current: session.segments[curIdx]?.text, next: session.segments[curIdx + 1]?.text }
      : undefined,
    freeLeft: status?.free_left ?? null,
    history: history.view,
  };

  let body: ReactElement;
  switch (stage) {
    case 'start':
    case 'consent':
      body = (
        <>
          <StartScreen name={name} busy={busy || stage === 'consent'} notice={startNotice} micNotice={micNotice}
            freeLabel={status ? freeCountLabel(status.free_total, status.free_used) : '무료 체험'}
            onVoice={handleVoice} onText={handleText} onClose={goHome} />
          {stage === 'consent' && <ConsentSheet busy={busy} error={consentError} onAgree={() => { void handleAgree(); }} onCancel={handleCancelConsent} />}
        </>
      );
      break;
    case 'voice':
      body = session && voiceHandles ? (
        <VoiceStage key={session.id} sessionId={session.id} handles={voiceHandles} busy={busy}
          onCrisis={() => dispatch({ type: 'CRISIS' })} onText={(control) => { void switchToText(control); }}
          onConsent={(path, userText, control) => transition.start(path, { voice: control, userLine: userText })}
          onFinish={finishVoice} onClose={goHome} />
      ) : <StartScreen name={name} busy freeLabel="" notice={null} onVoice={() => undefined} onText={() => undefined} onClose={goHome} />;
      break;
    case 'text':
      body = (
        <TextScreen messages={messages} sending={sending} suggest={suggest} notice={flow.notice} busy={busy || transition.view.active}
          onSend={(t) => { void sendText(t); }} onPlan={(m) => {
            if (voiceSaveFailedRef.current) { addMessage('err', VOICE_SAVE_FAILED); return; }
            transition.start('button', { minutes: m });
          }} onClose={goHome} />
      );
      break;
    case 'transition':
      body = (
        <TransitionScreen userLine={transition.view.userLine} aiLine={TRANSITION_LINE} status={transition.view.status}
          onManualStart={transition.retry} onClose={goHome} />
      );
      break;
    case 'preparing':
      body = session ? (
        <PrepScreen session={session} canStart={canStart} busy={busy} notice={prepNoticeText} replay={replay}
          onStart={() => { player.begin(); dispatch({ type: 'PLAY' }); }}
          onChangeMinutes={(m) => { void changeMinutes(m); }} onClose={goHome} />
      ) : <ErrorScreen message={FAILED_MESSAGE} onRetry={restart} onHome={goHome} />;
      break;
    case 'playing':
      body = session ? (
        <PlayerScreen session={session} state={player.state} getLevel={player.getLevel}
          onToggle={player.toggle} onSkip={player.skip} onClose={goHome} bgm={player.bgm}
          onKeepWaiting={player.keepWaiting} onFinishEarly={player.finishEarly} />
      ) : <ErrorScreen message={FAILED_MESSAGE} onRetry={restart} onHome={goHome} />;
      break;
    case 'failed':
      body = session ? (
        <NarrationFailureScreen sentence={player.failure?.sentence ?? ''} retrying={player.state.recovering}
          onRetry={player.retry} onHome={goHome} />
      ) : <ErrorScreen message={FAILED_MESSAGE} onRetry={restart} onHome={goHome} />;
      break;
    case 'done':
      body = replay ? (
        <ReplayDoneScreen title={session?.plan?.title}
          onAgain={() => { if (session) history.view.onReplay(session.id); }}
          onNew={restart} onHome={goHome} />
      ) : (
        <>
          <DoneScreen session={session} listenedMinutes={listenedMinutes} freeLeft={status?.free_left ?? null} busy={busy} onHome={(f) => { void finishAndHome(f); }}
            saveError={finishError ?? undefined} onLeaveWithoutSave={finishError ? goHome : undefined} />
        </>
      );
      break;
    case 'crisis':
      body = <CrisisScreen onHome={goHome} />;
      break;
    case 'limit':
      body = <LimitScreen onHome={goHome} />;
      break;
    default:
      body = <ErrorScreen message={flow.errorMessage ?? FAILED_MESSAGE} onRetry={restart} onHome={goHome} />;
  }

  return (
    <div className="aim-root" style={rootStyle} data-testid="ai-meditation-page" data-stage={stage}>
      <AimLayout stage={stage} side={side}>{body}</AimLayout>
      {history.detail && stage === 'start' && (
        <HistoryDetailSheet item={history.detail} busy={history.detailBusy} error={history.detailError}
          unplayable={history.view.unplayable.has(history.detail.id)}
          onReplay={history.replayDetail} onDelete={history.deleteDetail} onClose={history.closeDetail} />
      )}
    </div>
  );
}
