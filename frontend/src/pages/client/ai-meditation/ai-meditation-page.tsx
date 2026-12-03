// SDD-338 F4 — /app/ai : AI 대화형 맞춤 명상 단일 라우트. 내부 단계(상태기계)로 7화면을 오간다.
import { useCallback, useEffect, useReducer, useRef, useState, type CSSProperties, type ReactElement } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuthStore } from '../../../stores/authStore';
import {
  agreeAiMed, aiMedErrorCode, createAiMedSession, finishAiMed, getAiMedStatus, planAiMed, postAiMedMessage,
  type AiMedSession, type AiMedStatusInfo,
} from '../../../lib/api/ai-meditation';
import {
  eventForApiError, flowReducer, freeCountLabel, initialFlow, type Stage,
} from '../../../lib/ai-meditation/flow';
import { FEELING_MAX } from '../../../lib/ai-meditation/flow';
import { MicCapture } from '../../../lib/ai-meditation/mic-capture';
import { PcmPlayer } from '../../../lib/ai-meditation/pcm-player';
import './ai-meditation.css';
import { ConsentSheet, CrisisScreen, DoneScreen, ErrorScreen, LimitScreen, StartScreen } from './screens-entry';
import { TextScreen, VoiceScreen, type ChatMessage } from './screens-talk';
import { PlayerScreen, PrepScreen } from './screens-meditation';
import { useLiveVoice, type VoiceHandles } from './use-live-voice';
import { useMeditationPlayer } from './use-meditation-player';
import { useSessionPoll } from './use-session-poll';

const BG: Record<Stage, string> = {
  start: 'background5', consent: 'background5', voice: 'background5', text: 'background5',
  preparing: 'background8', playing: 'background8',
  done: 'background1', crisis: 'background1', limit: 'background1', error: 'background1',
};

const GREETING = '안녕하세요, 저는 AI예요. 오늘 하루는 어땠어요? 편하게 이야기해 주세요.';
const MIC_FALLBACK_NOTICE = '마이크를 쓸 수 없어서 글로 이야기해요.';
const FAILED_MESSAGE = '명상을 만들지 못했어요. 잠시 뒤에 다시 시도해 주세요.';

interface VoiceStageProps {
  sessionId: string;
  handles: VoiceHandles;
  busy: boolean;
  onCrisis: () => void;
  onText: () => void;
  onFinish: (hasTurns: boolean) => void;
  onClose: () => void;
}

/** 음성 대화 단계: 훅을 화면에 연결한다. */
function VoiceStage(props: VoiceStageProps) {
  const voice = useLiveVoice({ sessionId: props.sessionId, handles: props.handles, onCrisis: props.onCrisis });
  return (
    <VoiceScreen voice={voice} busy={props.busy} onText={props.onText} onClose={props.onClose}
      onFinish={() => { voice.stop(); props.onFinish(voice.turns > 0); }} />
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
  const [consentError, setConsentError] = useState<string | null>(null);
  const [voiceHandles, setVoiceHandles] = useState<VoiceHandles | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [sending, setSending] = useState(false);
  const [suggest, setSuggest] = useState(false);
  const [prepNotice, setPrepNotice] = useState<string | null>(null);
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
      addMessage('ai', GREETING);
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

  const proceedVoice = useCallback(async (handles: VoiceHandles): Promise<void> => {
    setBusy(true);
    try {
      // 마이크 권한은 세션을 만들기 전에 확인한다(거부되면 글 세션으로 간다 — 세션 방식은 중간에 못 바꾼다).
      try {
        await handles.mic.open();
      } catch {
        releaseHandles(handles);
        pendingHandles.current = null;
        await openTextSession(MIC_FALLBACK_NOTICE);
        return;
      }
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
  }, [openTextSession, refreshStatus]);

  /** 재생기·마이크는 사용자 제스처 안에서 만들어 둬야 iOS 에서 막히지 않는다. */
  const makeHandles = (): VoiceHandles | null => {
    try { return { mic: new MicCapture(), player: new PcmPlayer() }; } catch { return null; }
  };

  const handleVoice = (): void => {
    if (busy) return;
    setStartNotice(null);
    const handles = makeHandles();
    if (!handles) { void openTextSession(MIC_FALLBACK_NOTICE); return; }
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
      if (!h) { await openTextSession(MIC_FALLBACK_NOTICE); return; }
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

  const switchToText = useCallback(async (): Promise<void> => {
    // 같은 세션에서 글 대화로 이어간다 — 서버는 음성 세션에서도 글 메시지를 받고,
    // 지금까지의 음성 전사를 맥락으로 쓴다(무료 횟수 추가 차감 없음).
    setVoiceHandles(null);
    if (!session) { await openTextSession('글로 이어서 이야기해요.'); return; }
    setMessages([]);
    msgId.current = 0;
    addMessage('ai', '좋아요, 여기서부터는 글로 이어서 이야기해요.');
    dispatch({ type: 'SWITCH_TO_TEXT' });
  }, [session, openTextSession, addMessage]);

  const goPlan = useCallback(async (minutes?: 5 | 10, hasTurns = true): Promise<void> => {
    if (!session) return;
    if (!hasTurns) {
      // 아직 이야기가 없으면 명상을 만들지 않고 처음으로 돌아간다.
      setVoiceHandles(null);
      setSession(null);
      setStartNotice('이야기를 조금 나누면 명상을 만들어 드려요.');
      dispatch({ type: 'RESET' });
      void refreshStatus();
      return;
    }
    setBusy(true);
    try {
      const s = await planAiMed(session.id, minutes);
      if (!mounted.current) return;
      setVoiceHandles(null);
      setSession(s);
      setPrepNotice(null);
      dispatch({ type: 'PLAN_STARTED' });
    } catch (e) {
      if (!mounted.current) return;
      if (aiMedErrorCode(e) === 'AI_MED_EMPTY_TALK' && stageRef.current === 'text') {
        addMessage('err', '이야기를 조금 더 나눠 주세요. 그러면 명상을 만들 수 있어요.');
      } else {
        dispatch(eventForApiError(e, session.mode));
      }
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [session, addMessage, refreshStatus]);

  const sendText = useCallback(async (text: string): Promise<void> => {
    if (!session) return;
    addMessage('me', text);
    setSending(true);
    try {
      const res = await postAiMedMessage(session.id, text);
      if (!mounted.current) return;
      if (res.crisis || res.stop) { dispatch({ type: 'CRISIS' }); return; }
      addMessage('ai', res.reply);
      if (res.suggest_meditation) setSuggest(true);
    } catch (e) {
      if (!mounted.current) return;
      const code = aiMedErrorCode(e);
      if (code === 'AI_MED_LLM_UNAVAILABLE' || code === null) {
        addMessage('err', '지금 답이 늦어지고 있어요. 방금 한 말을 한 번 더 보내 주세요.');
      } else {
        dispatch(eventForApiError(e, 'text'));
      }
    } finally {
      if (mounted.current) setSending(false);
    }
  }, [session, addMessage]);

  const changeMinutes = useCallback(async (minutes: 5 | 10): Promise<void> => {
    if (!session) return;
    setBusy(true);
    try {
      const s = await planAiMed(session.id, minutes);
      if (mounted.current) { setSession(s); setPrepNotice(null); }
    } catch {
      if (mounted.current) setPrepNotice('길이를 바꾸지 못했어요. 이대로 진행할게요.');
    } finally {
      if (mounted.current) setBusy(false);
    }
  }, [session]);

  const onPolled = useCallback((s: AiMedSession) => {
    setSession(s);
    if (s.status === 'failed') dispatch({ type: 'ERROR', message: FAILED_MESSAGE });
    else if (s.status === 'stopped_safety') dispatch({ type: 'CRISIS' });
  }, []);
  useSessionPoll(session?.id ?? null, flow.stage === 'preparing' || flow.stage === 'playing', onPolled);

  const onEnded = useCallback(() => dispatch({ type: 'PLAY_ENDED' }), []);
  const player = useMeditationPlayer(session, flow.stage === 'preparing' || flow.stage === 'playing', onEnded);

  const finishAndHome = useCallback(async (feeling: string): Promise<void> => {
    if (session) {
      setBusy(true);
      try { await finishAiMed(session.id, feeling.slice(0, FEELING_MAX) || undefined); } catch { /* 저장 실패여도 홈으로 */ }
    }
    goHome();
  }, [session, goHome]);

  const restart = (): void => {
    releaseHandles(pendingHandles.current);
    pendingHandles.current = null;
    setVoiceHandles(null);
    setSession(null);
    setStartNotice(null);
    dispatch({ type: 'RESET' });
    void refreshStatus();
  };

  const { stage } = flow;
  const rootStyle = { '--aim-bg': `url(/images/${BG[stage]}.webp)` } as CSSProperties;
  const name = userName?.trim() || '회원';
  const canStart = Boolean(session?.segments[0]?.audio_url);

  let body: ReactElement;
  switch (stage) {
    case 'start':
    case 'consent':
      body = (
        <>
          <StartScreen name={name} busy={busy || stage === 'consent'} notice={startNotice}
            freeLabel={status ? freeCountLabel(status.free_total, status.free_used) : '무료 체험'}
            onVoice={handleVoice} onText={handleText} onClose={goHome} />
          {stage === 'consent' && <ConsentSheet busy={busy} error={consentError} onAgree={() => { void handleAgree(); }} onCancel={handleCancelConsent} />}
        </>
      );
      break;
    case 'voice':
      body = session && voiceHandles ? (
        <VoiceStage key={session.id} sessionId={session.id} handles={voiceHandles} busy={busy}
          onCrisis={() => dispatch({ type: 'CRISIS' })} onText={() => { void switchToText(); }}
          onFinish={(hasTurns) => { void goPlan(undefined, hasTurns); }} onClose={goHome} />
      ) : <StartScreen name={name} busy freeLabel="" notice={null} onVoice={() => undefined} onText={() => undefined} onClose={goHome} />;
      break;
    case 'text':
      body = (
        <TextScreen messages={messages} sending={sending} suggest={suggest} notice={flow.notice} busy={busy}
          onSend={(t) => { void sendText(t); }} onPlan={(m) => { void goPlan(m); }} onClose={goHome} />
      );
      break;
    case 'preparing':
      body = session ? (
        <PrepScreen session={session} canStart={canStart} busy={busy} notice={prepNotice}
          onStart={() => { player.begin(); dispatch({ type: 'PLAY' }); }}
          onChangeMinutes={(m) => { void changeMinutes(m); }} onClose={goHome} />
      ) : <ErrorScreen message={FAILED_MESSAGE} onRetry={restart} onHome={goHome} />;
      break;
    case 'playing':
      body = session ? (
        <PlayerScreen session={session} state={player.state} getLevel={player.getLevel}
          onToggle={player.toggle} onSkip={player.skip} onClose={goHome} />
      ) : <ErrorScreen message={FAILED_MESSAGE} onRetry={restart} onHome={goHome} />;
      break;
    case 'done':
      body = <DoneScreen session={session} freeLeft={status?.free_left ?? null} busy={busy} onHome={(f) => { void finishAndHome(f); }} />;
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
      <div className="aim-col">{body}</div>
    </div>
  );
}
