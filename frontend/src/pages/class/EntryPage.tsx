// SDD-209 M1 — `/class/:sessionId/enter` 참가자 입장 흐름 오케스트레이터(입장 자격 기반, 로그인 불필요).
// FM05 입장 확인 → (M2~M5 준비 마법사) → (M6 시작 대기) → (M7 대기열) → 진행 화면 → (M8 종료) 를 하나의 상태 머신으로 돌린다.
import { currentEntryAuth } from '../../hooks/use-biosignal-expected-reporter';
import { reportNoBandFinal } from '../../lib/biosignal/no-band-final';
import { isNativeMeasurementAvailable } from '../../lib/native-measurement';
import { lazy, Suspense, useCallback, useEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { Key } from 'lucide-react';
import { FlowStateScreen } from '../../components/class/flow/shared/FlowStateScreen';
import { ApiError } from '../../lib/api/client';
import { EntryConfirmView } from '../../components/class/flow/member/EntryConfirmView';
import { BandStepContainer } from '../../components/class/flow/member/BandStepContainer';
import { DeviceStepContainer } from '../../components/class/flow/member/DeviceStepContainer';
import { MemberStateScreen } from '../../components/class/flow/member/MemberStateScreen';
import { IntegratedEntryConsent } from '../../components/class/flow/member/IntegratedEntryConsent';
import type { EntryConsentValues } from '../../lib/class/flow/integrated-entry-consent';
import { StartedSheet } from '../../components/class/flow/member/StartedSheet';
import { SurveyStepView } from '../../components/class/flow/member/SurveyStepView';
import { EndContainer } from '../../components/class/flow/member/EndContainer';
import { LiveBandGate } from '../../components/class/flow/member/LiveBandGate';
import { MemberClassContainer } from '../../components/class/player/member/MemberClassContainer';
import { WaitlistView } from '../../components/class/flow/member/WaitlistView';
import { WaitStartContainer } from '../../components/class/flow/member/WaitStartContainer';
import { resolveEntryBack } from '../../lib/class/entry-back';
import { useBackgroundSession } from '../../hooks/useBackgroundSession';
import { holdEnvironment, useNativeBandHold } from '../../lib/measurement-web/use-native-band-hold';
import { useBandSerialReport } from '../../hooks/use-band-serial-report';
import { useBandHold } from '../../lib/native-measurement/band-hold';
import { useWakeLock } from '../../hooks/useWakeLock';
import { MeasuringLeaveGuard } from '../../components/class/flow/member/MeasuringLeaveGuard';
import { useMinAppVersion } from '../../lib/update/use-min-app-version';
import { AppUpdateRequiredScreen } from '../../components/update/AppUpdateRequiredScreen';
import { useEntryPrep } from '../../hooks/useEntryPrep';
import { useWaitingRoomPresence } from '../../hooks/useWaitingRoomPresence';
import { isLiveProtocolV2Enabled } from '../../lib/session-live/live-flag';
import { useLiveV2 } from '../../lib/session-live/use-live-v2';
import { sessionStatusOf } from '../../lib/session-live/live-legacy-adapter';
import { useNow } from '../../hooks/useNow';
import { useEntryState } from '../../hooks/useEntryState';
import { useEntrySurvey } from '../../hooks/useEntrySurvey';
import { cancelWaitlist, clearEntry, enterInvitedSession, entryFromResult, loadEntry, saveEntry, setEegCollectionConsent, type StoredEntry } from '../../lib/api/class-flow';
import { EEG_COLLECTION_NOTICE_VERSION, RECORDING_NOTICE_VERSION, isRecordingConsentRequired } from '../../lib/class/flow/recording-consent';
import { durationMinutes, formatStartLabel, formatWhen, maskEmail, preOpenCountdown } from '../../lib/class/flow/member-format';
import { takeEntryHandoff } from '../../lib/class/flow/member-handoff';
import {
  buildSteps, deriveEnterStage, deriveFlowStateKind, entryReducer, initialEntryState, notYetScheduledAt, startedSheetApplies, type FlowStateKind,
} from '../../lib/class/flow/member-machine';
import { writeBandSkip } from '../../lib/class/flow/band-skip';
import { useEegReconfirm } from '../../hooks/useEegReconfirm';
import { EegReconfirmModal } from '../../components/class/flow/member/EegReconfirmModal';
import { remainingPrepLabels, type SurveyOutcome } from '../../lib/class/flow/member-prep';
import { buildMemberReadiness, type BandSnapshot } from '../../lib/class/flow/member-presence';
import type { FlowBandMode } from '../../lib/class/flow/types';
import { useAuthStore } from '../../stores/authStore';
import { GuestSignupPrompt } from '../../components/auth/GuestSignupPrompt';
// SDD-337: 임시 회원 종료 선택 — 운영 번들에서는 import 가 제거된다.
const TempEndContainer = import.meta.env.VITE_TEMP_MEMBER_ENTRY_ENABLED === 'true' ? lazy(() => import('../../components/temp-member/TempEndContainer').then((m) => ({ default: m.TempEndContainer }))) : null;

/** Android 첫 수업 입장 시 1회 — 제조사 절전 기능이 백그라운드 서비스를 멈출 수 있어 설정 안내를 한다(SDD-222 R4). */
function BatteryGuideDialog({ onClose }: { onClose: () => void }) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-5">
      <div role="dialog" aria-modal="true" aria-label="배터리 최적화 안내" className="w-full max-w-sm rounded-2xl bg-white p-5 text-neutral-900">
        <h2 className="text-lg font-semibold">화면이 꺼져도 수업이 끊기지 않게 해 주세요</h2>
        <p className="mt-2 text-sm leading-relaxed">
          일부 휴대폰은 절전 기능 때문에 화면이 꺼지면 앱을 멈출 수 있어요.
          설정 &gt; 앱 &gt; MIND BREEZE &gt; 배터리에서 &apos;제한 없음&apos;(또는 &apos;최적화하지 않음&apos;)으로 바꿔 주세요.
        </p>
        <div className="mt-4 flex gap-2">
          <button type="button" className="flex-1 rounded-xl bg-neutral-900 py-3 text-sm font-medium text-white" onClick={onClose}>확인</button>
          <button type="button" className="flex-1 rounded-xl bg-neutral-100 py-3 text-sm font-medium" onClick={onClose}>건너뛰기</button>
        </div>
      </div>
    </div>
  );
}

function bandModeOf(mode: string | undefined): FlowBandMode {
  return mode === 'none' ? 'none' : mode === 'required' ? 'req' : 'opt';
}

export default function EntryPage() {
  const { sessionId = '' } = useParams<{ sessionId: string }>();
  const navigate = useNavigate();
  const isAuthenticated = useAuthStore((st) => st.isAuthenticated);
  // SDD-335: 최소 앱 버전 미만(구앱)은 수업 입장 대신 스토어 업데이트 화면. 웹·확인 실패는 통과.
  const minVersion = useMinAppVersion();
  if (minVersion.blocked) {
    return <AppUpdateRequiredScreen installed={minVersion.installed} required={minVersion.required} storeUrl={minVersion.storeUrl}
      onHome={() => navigate(isAuthenticated ? '/app' : '/')} />;
  }
  // 회차를 바꾸면 자격·준비 초안·폴링·늦은 응답까지 이전 회차와 분리한다.
  return <SessionEntryPage key={sessionId} sessionId={sessionId} />;
}

function SessionEntryPage({ sessionId }: { sessionId: string }) {
  const navigate = useNavigate();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const user = useAuthStore((s) => s.user);

  const [entry, setEntry] = useState<StoredEntry | null>(() => {
    const stored = loadEntry(sessionId);
    return stored?.sessionId === sessionId && stored.credential ? stored : null;
  });
  const [tempEndCompleted, setTempEndCompleted] = useState(false);
  const [entryChecked, setEntryChecked] = useState(entry !== null);
  const [invitationError, setInvitationError] = useState<FlowStateKind | null>(null);
  const [invitationAttempt, setInvitationAttempt] = useState(0);
  // SDD-231: 열리기 전(409)일 때 서버가 알려 준 시작 예정 시각 — 남은 시간 표시용
  const [notYetAt, setNotYetAt] = useState<string | null>(null);
  // 열리기 전(notyet) 재시도 중에는 '확인 중' 문구로 바꾸지 않고 상태 카드를 유지한다(깜빡임 방지).
  const keepNotYetRef = useRef(false);
  keepNotYetRef.current = invitationError === 'notyet';
  // SDD-220 F1 — 서버가 녹음·녹화 동의 없음으로 거부하면 동의 화면을 먼저 보여 준다(동의 전에는 입장 자격이 없다)
  const [recordingGate, setRecordingGate] = useState(false);
  // 뇌파 수집 선택 현황 — undefined 면(구 응답) 사전 선택 화면을 띄우지 않고, true 면 이미 동의한 것이라 건너뛴다.
  const [eegChoiceOverride, setEegChoiceOverride] = useState<boolean | null | undefined>(undefined);
  const eegChoice = eegChoiceOverride !== undefined ? eegChoiceOverride : entry?.eegCollectionConsented;
  const [recordingChecked, setRecordingChecked] = useState(false);
  const recordingCheckedRef = useRef(false);
  recordingCheckedRef.current = recordingChecked;
  const [pendingConsentValues, setPendingConsentValues] = useState<EntryConsentValues | null>(null);
  const [pendingConsentTouched, setPendingConsentTouched] = useState<(keyof EntryConsentValues)[]>([]);
  const [integratedConsentSaved, setIntegratedConsentSaved] = useState(false);
  const skipNoticeOnce = useRef(false);
  const [machine, dispatch] = useReducer(entryReducer, undefined, initialEntryState);
  const [handoff] = useState(() => takeEntryHandoff(sessionId));
  const handoffName = handoff?.displayName ?? '';
  const prep = useEntryPrep({ sessionId, sessionType: entry?.classInfo?.sessionType, credential: entry?.credential ?? null, participantId: entry?.participantId ?? null });
  const patchPrep = prep.patch;
  const survey = useEntrySurvey({ sessionId, credential: entry?.credential ?? null, participantId: entry?.participantId ?? null });
  // 시작 후 시트에서 `준비 이어서 하기`를 누르면 이후 단계에서는 다시 띄우지 않는다
  const [startedDismissed, setStartedDismissed] = useState(false);
  /** 밴드 단계에서 본 마지막 상태 — 준비 현황(presence)으로 상담사 로비에 중계된다(서버 저장 없음) */
  const [bandSnapshot, setBandSnapshot] = useState<BandSnapshot | null>(null);
  // SDD-303: 입장 확인은 열린 회차면 한 번만 자동 통과한다(이전으로 돌아와도 다시 넘기지 않아 취소 수단 유지).
  const autoEnteredRef = useRef(false);
  // 동의 화면에서 이전으로 돌아온 뒤에는 자동 건너뜀을 끈다(루프 방지).
  const consentBackedRef = useRef(false);
  const bandHold = useBandHold();
  const [handoffSlow, setHandoffSlow] = useState(false);

  // 초대받은 로그인 회원의 편의 입장: 저장된 자격이 없으면 초대 행으로 같은 자격을 받는다(자격이 없으면 코드 입장 안내)
  useEffect(() => {
    if (entry || !sessionId || !isAuthenticated) {
      setEntryChecked(true);
      return undefined;
    }
    let cancelled = false;
    if (!keepNotYetRef.current) {
      setEntryChecked(false);
      setInvitationError(null);
    }
    // 이미 동의를 체크했다면(열리기 전 대기 후 재시도) 동의를 함께 보내 동의 화면을 다시 띄우지 않는다.
    void (recordingCheckedRef.current
      ? enterInvitedSession(sessionId, { recordingConsent: true, recordingNoticeVersion: RECORDING_NOTICE_VERSION })
      : enterInvitedSession(sessionId))
      .then((result) => {
        if (cancelled) return;
        const next = entryFromResult(result);
        if (next?.sessionId === sessionId) {
          saveEntry(next);
          setEntry(next);
        }
      })
      .catch((error: unknown) => {
        if (cancelled) return;
        if (isRecordingConsentRequired(error)) {
          setRecordingGate(true);
          return;
        }
        // 초대 자격이 없는 이메일 수신자는 코드로 확인한다. 통신 장애는 재시도할 수 있게 구분한다.
        if (error instanceof ApiError && (error.status === 401 || error.status === 403)) return;
        const kind = deriveFlowStateKind({ error, online: navigator.onLine });
        if (kind === 'notyet') setNotYetAt(notYetScheduledAt(error));
        setInvitationError(kind);
      })
      .finally(() => {
        if (!cancelled) setEntryChecked(true);
      });
    return () => {
      cancelled = true;
    };
  }, [entry, sessionId, isAuthenticated, invitationAttempt]);

  // 회차가 열리기 전(notyet)에는 30초마다 다시 시도해 열리면 이어서 입장한다.
  useEffect(() => {
    if (invitationError !== 'notyet') return undefined;
    const timer = window.setInterval(() => setInvitationAttempt((attempt) => attempt + 1), 30_000);
    return () => window.clearInterval(timer);
  }, [invitationError]);

  const terminalState = machine.phase === 'state' && (machine.stateKind === 'cancelled' || machine.stateKind === 'closed' || machine.stateKind === 'entry-expired');
  const polling = entry !== null && machine.phase !== 'end' && !terminalState;
  // SDD-246 T06: v2 on 이면 LiveClient/LiveState 하나가 입장·대기·시작·종료의 출처다. READY 에서는 entry-state 주기 폴링 0.
  const v2Flag = isLiveProtocolV2Enabled();
  const liveV2 = useLiveV2({
    sessionId, selfParticipantId: entry?.participantId ?? null, enabled: entry !== null && machine.phase !== 'end',
    entryCredential: entry?.credential ?? null, skipAuth: !isAuthenticated,
  });
  const v2Ready = liveV2.ready;
  const { state: serverState, error: pollError, refresh } = useEntryState({
    sessionId, credential: entry?.credential ?? null, enabled: polling && !(v2Flag && v2Ready),
  });

  // 서버 상태 → 머신
  useEffect(() => {
    if (!serverState) return;
    dispatch({ type: 'sync', stage: deriveEnterStage({ status: serverState.status, isWaitlisted: serverState.is_waitlisted }) });
  }, [serverState]);

  // v2: 회차 전이·대기열은 LiveState 에서 파생해 같은 머신에 넣는다(종료 화면용 시각은 전이 때 한 번만 REST 로 읽는다).
  const v2Status = v2Flag && v2Ready ? sessionStatusOf(liveV2.state) : null;
  const v2Waitlisted = Boolean(v2Flag && v2Ready && entry && (entry.participantId ? liveV2.state?.waiting[entry.participantId]?.data.waitlist_position : null) != null);
  useEffect(() => {
    if (!v2Status) return;
    dispatch({ type: 'sync', stage: deriveEnterStage({ status: v2Status, isWaitlisted: v2Waitlisted }) });
  }, [v2Status, v2Waitlisted]);
  useEffect(() => {
    if (v2Status === 'completed' || v2Status === 'in_progress') void refresh();
  }, [v2Status, refresh]);
  // SDD-277: 밴드 없이 참여한 입장은 회차가 끝나면 "만든 것 없음"(0/0/0/0)을 final 로 보고해 "집계 대기"에 머물지 않게 한다.
  // 측정 흔적이 있으면 reportNoBandFinal 이 보내지 않는다. 네이티브 앱의 회원 측정은 네이티브 보고 경로가 따로 있어 건드리지 않는다.
  useEffect(() => {
    if (machine.phase !== 'end' || !entry?.participantId) return;
    if (!entry.isGuest && isNativeMeasurementAvailable()) return;
    const accountId = entry.isGuest ? `entry:${entry.participantId}` : user ? `user:${user.id}` : null;
    if (!accountId) return;
    const scope = { accountId, sessionId, participantId: entry.participantId };
    void reportNoBandFinal({ scope, entryAuth: entry.isGuest ? currentEntryAuth(scope) : null }).catch(() => undefined);
  }, [machine.phase, entry, user, sessionId]);
  // 입장 확정(entry.enter) — READY 가 될 때 한 번. 서버는 멱등(command_id 별)이라 재접속에도 안전하다.
  const enteredRef = useRef(false);
  useEffect(() => {
    if (!v2Flag || !v2Ready || !liveV2.client || enteredRef.current) return;
    enteredRef.current = true;
    liveV2.client.sendCommand('entry.enter', {});
  }, [v2Flag, v2Ready, liveV2.client]);

  // 만료·종료 같은 확정 오류는 상태 화면으로, 일시적 끊김은 화면을 유지한 채 안내만 한다
  const failureKind = useMemo<FlowStateKind | null>(
    () => (pollError ? deriveFlowStateKind({ error: pollError, online: typeof navigator === 'undefined' ? true : navigator.onLine }) : null),
    [pollError],
  );
  const connectionLost = failureKind === 'offline';
  useEffect(() => {
    if (failureKind && failureKind !== 'offline' && failureKind !== 'error') {
      if (failureKind === 'entry-expired') clearEntry(sessionId);
      dispatch({ type: 'showState', kind: failureKind });
    }
  }, [failureKind, sessionId]);

  const info = entry?.classInfo;
  // SDD-231: 시작 전 남은 시간(10분 초과일 때만 문구) — 열리기 전 두 화면에서만 1초마다 갱신
  const showingNotYet = (!entry && invitationError === 'notyet') || (machine.phase === 'confirm' && machine.stage === 'unopened');
  const now = useNow(showingNotYet);
  const countdown = preOpenCountdown(entry ? (info?.scheduledAt ?? null) : notYetAt, now);
  const title = info?.title ?? '클래스';
  const homePath = isAuthenticated ? '/app' : '/';
  const listPath = isAuthenticated ? '/app/sessions' : '/';
  const displayName = handoffName || (isAuthenticated && user ? user.name : '참가자');

  // SDD-346: 뇌파 동의가 꺼진 채 밴드를 쓰려 하면 입장 당 한 번 다시 묻는다(대기 화면 → 진행 화면 순). 거절하면 같은 입장에서 재질문 없음.
  const [liveBandConnected, setLiveBandConnected] = useState(false);
  const reconfirm = useEegReconfirm({
    linkbandMode: info?.linkbandMode,
    eegChoice,
    bandPresent: (machine.phase === 'wait' || machine.phase === 'live')
      && (liveBandConnected || prep.draft.bandOutcome === 'connected' || bandSnapshot?.state === 'connected'),
    save: async () => {
      if (!entry) throw new Error('entry_missing');
      await setEegCollectionConsent(sessionId, entry.credential, { consented: true, noticeVersion: EEG_COLLECTION_NOTICE_VERSION });
      const confirmed = { ...entry, eegCollectionConsented: true };
      saveEntry(confirmed);
      setEntry(confirmed);
      setEegChoiceOverride(true);
    },
  });
  const reconfirmModal = (
    <EegReconfirmModal open={reconfirm.open} saving={reconfirm.saving} error={reconfirm.error} onAgree={reconfirm.agree} onDecline={reconfirm.decline} />
  );

  // 대기·진행 중에는 화면이 꺼지지 않게 한다(class-join-page 와 같은 기준)
  const classActive = machine.phase === 'wait' || machine.phase === 'live';
  useWakeLock(classActive);
  // SDD-335: 측정 중(진행 화면 + 뇌파 동의 + 밴드 수업) 뒤로가기·화면 이동은 확인 후에만. 확정 이탈(onLeave·종료)은 bypass.
  const leaveBypassRef = useRef(false);
  const measuringRef = useRef(false);
  measuringRef.current = machine.phase === 'live' && eegChoice === true && entry?.classInfo?.linkbandMode !== 'none';
  const shouldGuardLeave = useCallback(() => !leaveBypassRef.current && measuringRef.current, []);
  // SDD-222: 같은 구간에서 앱 백그라운드 유지(Android Foreground Service). 종료·이탈·언마운트 시 훅이 반드시 종료한다.
  const { batteryGuideOpen, dismissBatteryGuide } = useBackgroundSession(classActive);
  const batteryGuide = batteryGuideOpen ? <BatteryGuideDialog onClose={dismissBatteryGuide} /> : null;

  // 준비 중(마법사·시작 대기)인 동안 상담사 로비에 내 준비 현황을 알린다. 대기열·진행·종료·상태 화면에서는 보내지 않는다.
  const prepFinished = machine.phase === 'wait' || machine.phase === 'live' || (machine.phase === 'wizard' && machine.fromWait);
  const presenceReadiness = useMemo(
    () => buildMemberReadiness({
      place: info?.locationType ?? 'online',
      bandMode: info ? bandModeOf(info.linkbandMode) : 'none',
      survey: prep.draft.survey,
      bandOutcome: prep.draft.bandOutcome,
      mic: prep.draft.mic,
      band: bandSnapshot,
      optionalStepsSkippable: prepFinished,
    }),
    [info, prep.draft.survey, prep.draft.bandOutcome, prep.draft.mic, bandSnapshot, prepFinished],
  );
  // v2: 준비 현황은 waiting.set_ready 명령(단조 checkin_revision) — v1 presence 소켓 이벤트는 쓰지 않는다.
  // 상태 질문·기기 점검은 대기실의 선택 항목이라 하지 않으면 건너뜀으로 본다(SDD-303).
  const readyDone = prepFinished && presenceReadiness.surveyDone && presenceReadiness.bandDone && presenceReadiness.deviceDone;
  const lastReadyRef = useRef<boolean | null>(null);
  useEffect(() => {
    if (!v2Flag || !v2Ready || !liveV2.client) return;
    if (!(machine.phase === 'wizard' || machine.phase === 'wait' || (machine.phase === 'confirm' && machine.stage === 'unopened'))) return;
    if (lastReadyRef.current === readyDone) return;
    lastReadyRef.current = readyDone;
    liveV2.client.sendCommand('waiting.set_ready', { ready: readyDone, checkin_revision: String(Date.now()) });
  }, [v2Flag, v2Ready, liveV2.client, readyDone, machine.phase, machine.stage]);
  useWaitingRoomPresence({
    sessionId,
    participantId: entry?.participantId ?? null,
    nickname: displayName,
    readiness: presenceReadiness,
    // SDD-231: 열리기 전 대기(확인 화면·unopened)에서도 상담사 로비에 대기 중임을 알린다.
    enabled: !v2Flag && entry !== null && (machine.phase === 'wizard' || machine.phase === 'wait' || (machine.phase === 'confirm' && machine.stage === 'unopened')),
    skipAuth: !isAuthenticated,
    entryCredential: entry?.credential ?? null,
  });

  // SDD-293: 밴드 단계를 연결로 마친 로그인 회원은 대기실에서 곧바로 네이티브가 밴드를 보류로 인계받는다(시작 때 재연결 0회).
  // 단계 c 에 머무는 동안은 JS 가 접촉 상태를 보여 주므로 인계하지 않는다. 클래스 시작 없이 떠나면 훅이 해제한다.
  const holdEnv = holdEnvironment();
  const holdWant = {
    ...holdEnv, guest: !entry || entry.isGuest || !user?.id, bandOptIn: info ? bandModeOf(info.linkbandMode) !== 'none' : false,
    eegConsent: eegChoice === true,
    bandDone: prep.draft.bandOutcome === 'connected' && !(machine.phase === 'wizard' && machine.step === 'c') && (machine.phase === 'wizard' || machine.phase === 'wait' || machine.phase === 'live'),
  };
  useNativeBandHold({ want: holdWant, live: machine.phase === 'live' });
  // SDD-326: 연결한 밴드의 시리얼(+펌웨어)을 회차에 보고한다(인계 전 스냅샷 사용, 실패 무시, 밴드 없으면 무동작).
  useBandSerialReport({ sessionId, credential: entry?.credential ?? null, bandConnected: prep.draft.bandOutcome === 'connected' });
  // SDD-303: 대기실에서 네이티브 인계가 10초 넘게 확정되지 않으면 한 줄 안내와 다시 연결 진입점을 보인다(인계 확정 전 JS 연결은 그대로 유지).
  const handoffPending = machine.phase === 'wait' && holdWant.native && holdWant.v2 && !holdWant.guest && holdWant.bandOptIn && holdWant.eegConsent && holdWant.bandDone && !bandHold.held;
  useEffect(() => {
    if (!handoffPending) { setHandoffSlow(false); return undefined; }
    const timer = window.setTimeout(() => setHandoffSlow(true), 10_000);
    return () => window.clearTimeout(timer);
  }, [handoffPending]);
  // SDD-303: 열린 회차는 입장하기 탭 없이 동의 화면으로 바로 간다.
  useEffect(() => {
    if (autoEnteredRef.current || machine.phase !== 'confirm' || !entry) return;
    if (machine.stage === 'open' || machine.stage === 'started') {
      autoEnteredRef.current = true;
      dispatch({ type: 'enter' });
    }
  }, [machine.phase, machine.stage, entry]);

  const [cancelOpen, setCancelOpen] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [cancelError, setCancelError] = useState<string | null>(null);
  const confirmCancel = useCallback(async (): Promise<void> => {
    if (cancelling) return;
    setCancelling(true);
    setCancelError(null);
    try {
      await cancelWaitlist(sessionId, entry?.credential ?? null);
      clearEntry(sessionId);
      navigate('/join', { replace: true });
    } catch {
      setCancelError('대기를 취소하지 못했어요. 잠시 후 다시 시도해 주세요.');
    } finally {
      setCancelling(false);
    }
  }, [cancelling, sessionId, entry, navigate]);

  const acquireRecordingEntry = async (): Promise<StoredEntry> => {
    setRecordingChecked(true);
    recordingCheckedRef.current = true;
    const result = await enterInvitedSession(sessionId, { recordingConsent: true, recordingNoticeVersion: RECORDING_NOTICE_VERSION });
    const next = entryFromResult(result);
    if (!next || next.sessionId !== sessionId || !next.credential) throw new Error('입장 정보를 확인할 수 없어요.');
    return next;
  };
  const handleConsentEntryError = (error: unknown, values: EntryConsentValues, touched: (keyof EntryConsentValues)[]): void => {
    // 녹음 선검사는 초대 권한 검사보다 먼저 실행될 수 있다. 비초대 사용자는 기존 코드 입장 안내로 복구한다.
    if (error instanceof ApiError && (error.status === 401 || error.status === 403) && !isRecordingConsentRequired(error)) {
      setRecordingGate(false);
      setInvitationError(null);
      return;
    }
    const kind = deriveFlowStateKind({ error, online: navigator.onLine });
    if (kind === 'notyet' || kind === 'closed' || kind === 'cancelled') {
      setPendingConsentValues(values);
      setPendingConsentTouched(touched);
      setRecordingGate(false);
      if (kind === 'notyet') setNotYetAt(notYetScheduledAt(error));
      setInvitationError(kind);
    }
  };
  const acceptIntegratedConsent = (next: StoredEntry, values: EntryConsentValues): void => {
    const confirmed = { ...next, eegCollectionConsented: values.eeg };
    saveEntry(confirmed);
    setEntry(confirmed);
    setEegChoiceOverride(values.eeg);
    prep.patch({
      reportChoice: values.report ? 'included' : 'excluded', researchConsent: values.research, reportSaveFailed: false, researchSaveFailed: false,
      // c를 열지 않고 거절했던 경우에만 다시 연결을 준비할 수 있다. 실제 연결/스킵 결과는 건드리지 않는다.
      ...(prep.draft.bandOutcome === 'skipped' && eegChoice === false && values.eeg ? { bandOutcome: 'none' as const } : {}),
    });
    setIntegratedConsentSaved(true);
    setPendingConsentValues(null);
    setPendingConsentTouched([]);
  };
  // 녹음 gate에서 이미 통합 저장했으면 a의 중복 표시만 한 번 생략한다.
  useEffect(() => {
    if (!skipNoticeOnce.current || machine.phase !== 'wizard' || machine.step !== 'a' || !info) return;
    skipNoticeOnce.current = false;
    dispatch({ type: 'next', steps: buildSteps(info.locationType, bandModeOf(info.linkbandMode)) });
  }, [machine.phase, machine.step, info]);
  // 동의 거절은 연결 컴포넌트를 열지 않고 기존 onDone('skipped')와 같은 결과를 기록한다.
  useEffect(() => {
    if (!integratedConsentSaved || eegChoice !== false || machine.phase !== 'wizard' || machine.step !== 'c' || !info) return;
    writeBandSkip(sessionId, true);
    patchPrep({ bandOutcome: 'skipped' });
    dispatch({ type: 'next', steps: buildSteps(info.locationType, bandModeOf(info.linkbandMode)) });
  }, [integratedConsentSaved, eegChoice, machine.phase, machine.step, info, sessionId, patchPrep]);

  const retry = useCallback(() => {
    dispatch({ type: 'resume' });
    void refresh();
  }, [refresh]);

  if (!entry) {
    if (!entryChecked) return <p role="status">입장 정보를 확인하고 있어요.</p>;
    if (recordingGate) {
      return <IntegratedEntryConsent tempMember={Boolean(user?.is_temp_member)} entry={null} onTerminal={(kind) => { setRecordingGate(false); setInvitationError(kind); }} initialValues={pendingConsentValues} initialTouched={pendingConsentTouched} acquireEntry={acquireRecordingEntry} onEntryError={handleConsentEntryError}
        onSaved={(next, values) => { skipNoticeOnce.current = true; acceptIntegratedConsent(next, values); setRecordingGate(false); }}
        onBack={() => navigate(homePath)} onExit={() => navigate('/join')} />;
    }
    if (invitationError) {
      return <MemberStateScreen kind={invitationError} classTitle="클래스" whenLabel={formatWhen(notYetAt, now)} countdown={invitationError === 'notyet' ? countdown : null}
        onPrimary={() => invitationError === 'closed' || invitationError === 'cancelled'
          ? navigate(listPath) : setInvitationAttempt((attempt) => attempt + 1)}
        onSecondary={() => navigate(homePath)} />;
    }
    return <FlowStateScreen icon={<Key size={28} />} warn={false}
      heading="초대받은 클래스에 입장해 주세요"
      lead={<>초대 이메일의 참여 코드를 입력해 입장할 수 있어요.<br />회원으로 초대받았다면 로그인한 뒤 초대 링크를 다시 열어 주세요.</>}
      note="참여 코드가 없으면 진행자에게 문의해 주세요."
      primary={{ label: '코드 입력하기', onClick: () => navigate('/join', { replace: true }) }}
      secondary={isAuthenticated
        ? { label: '내 클래스 보기', onClick: () => navigate('/app/classes') }
        : { label: '로그인하기', onClick: () => navigate('/login?role=client') }} />;
  }

  const showKind: FlowStateKind | null = machine.phase === 'state' ? machine.stateKind : connectionLost && machine.phase !== 'live' ? 'offline' : null;
  if (showKind) {
    const onPrimary = (): void => {
      if (showKind === 'cancelled' || showKind === 'closed') navigate(listPath);
      else if (showKind === 'entry-expired') navigate('/join', { replace: true });
      else retry();
    };
    const onSecondary = (): void => {
      navigate(showKind === 'offline' || showKind === 'entry-expired' ? '/' : homePath);
    };
    return (
      <MemberStateScreen
        kind={showKind} classTitle={title} whenLabel={formatWhen(info?.scheduledAt ?? null)}
        onPrimary={onPrimary} onSecondary={onSecondary}
      />
    );
  }

  if (!info || !entry) return null;
  const place = info.locationType;
  const size = info.participantMode === 'group' ? 'group' : 'solo';
  const bandMode = bandModeOf(info.linkbandMode);
  const steps = buildSteps(place, bandMode);
  const stepsView = machine.fromWait ? { total: 1, current: 0 } : { total: steps.length, current: Math.max(0, steps.indexOf(machine.step)) };
  const exit = (): void => {
    navigate(homePath);
  };

  const backFromPrep = (): void => {
    const previous = steps[steps.indexOf(machine.step) - 1];
    if (!machine.fromSummary && integratedConsentSaved && eegChoice === false && previous === 'c') {
      dispatch({ type: 'goto', step: 'b' });
    } else dispatch({ type: 'back', steps });
  };

  if (machine.phase === 'live') {
    // 진행 화면은 입장 자격으로 상태·상담사 영상·밴드 업로드·손들기 소유를 증명한다(6자리 코드·참여자 토큰 경로 없음)
    return (
      <div className="min-h-screen bg-black">
        {batteryGuide}
        {reconfirmModal}
        <MeasuringLeaveGuard shouldGuard={shouldGuardLeave} />
        {/* SDD-347: 밴드 연결이 확인되기 전에는 수업 화면(측정 시작)으로 넘기지 않고 연결 화면을 먼저 보인다 */}
        <LiveBandGate
          sessionId={sessionId} participantId={entry.participantId} accountId={user?.id ?? null} linkbandMode={info.linkbandMode}
          eegConsent={eegChoice === true} place={place} onOutcome={(outcome) => patchPrep({ bandOutcome: outcome })} onExit={exit}
        >
        <MemberClassContainer
          title={info.title}
          startedAt={serverState?.started_at ?? info.startedAt}
          durationMin={info.durationMin}
          onLeave={() => { leaveBypassRef.current = true; navigate(homePath, { replace: true }); }}
          sessionId={sessionId}
          participantId={entry.participantId}
          entryCredential={entry.credential}
          hostName={info.hostName}
          locationType={info.locationType}
          participantMode={info.participantMode}
          maxParticipants={info.maxParticipants}
          linkbandMode={info.linkbandMode}
          liveV2={v2Flag ? liveV2 : null}
          eegConsent={eegChoice === true}
          onBandConnectedChange={setLiveBandConnected}
        />
        </LiveBandGate>
      </div>
    );
  }
  if (machine.phase === 'end') {
    const reportMode = !serverState?.report_included ? 'excluded' : entry.isGuest ? 'guest' : 'member';
    const minutes = durationMinutes(serverState?.started_at ?? info.startedAt, serverState?.ended_at ?? null);
    if (TempEndContainer && (user?.is_temp_member || tempEndCompleted) && !entry.isGuest) {
      return (
        <Suspense fallback={<p role="status">잠시만 기다려 주세요.</p>}>
          <TempEndContainer sessionId={sessionId} className={title} onCompleted={() => setTempEndCompleted(true)} onHome={() => {
            clearEntry(sessionId);
            // 가입·합치기를 마친 계정은 홈으로, 그대로 임시 계정이면 이 기기에서 로그아웃하고 로그인 화면으로(공용 기기 보호).
            if (useAuthStore.getState().user?.is_temp_member) { void useAuthStore.getState().logout().finally(() => navigate('/login', { replace: true })); } else navigate('/app', { replace: true });
          }} />
        </Suspense>
      );
    }
    return (
      <EndContainer
        sessionId={sessionId} credential={entry.credential} participantId={entry.participantId} place={place} title={title}
        duration={minutes === null ? null : `${minutes}분`}
        reportMode={reportMode}
        maskedEmail={entry.isGuest ? (handoff?.maskedEmail ?? null) : maskEmail(user?.email ?? '')}
        accountEmail={entry.isGuest ? null : (user?.email ?? null)}
        onHome={() => {
          clearEntry(sessionId);
          navigate(homePath, { replace: true });
        }}
      />
    );
  }
  if (machine.phase === 'waitlist') {
    return (
      <WaitlistView
        place={place} title={title} hostName={info.hostName} whenLabel={formatWhen(info.scheduledAt)}
        placeName={info.locationType === 'offline' ? (info.locationAddress?.split(',').pop()?.trim() ?? null) : null}
        cancelOpen={cancelOpen} cancelling={cancelling} cancelError={cancelError}
        onAskCancel={() => {
          setCancelError(null);
          setCancelOpen(true);
        }}
        onKeepWaiting={() => setCancelOpen(false)}
        onConfirmCancel={() => void confirmCancel()}
      />
    );
  }
  if (machine.phase === 'wait') {
    return (
      <>
        {batteryGuide}
        {reconfirmModal}
        {entry.isGuest && <GuestSignupPrompt />}
        <WaitStartContainer
          place={place} size={size} bandMode={bandMode} title={title} hostName={info.hostName} scheduledAt={info.scheduledAt}
          address={info.locationType === 'offline' ? info.locationAddress : null}
          onRecheck={() => dispatch({ type: 'openStep', step: 'a' })}
          onOpenSurvey={() => dispatch({ type: 'openStep', step: 'b' })}
          onOpenDevice={place === 'online' ? () => dispatch({ type: 'openStep', step: 'd' }) : undefined}
          onReconnectBand={bandMode !== 'none' && eegChoice !== false && (handoffSlow || prep.draft.bandOutcome !== 'connected') ? () => dispatch({ type: 'openStep', step: 'c' }) : undefined}
          handoffSlow={handoffSlow}
          onExit={exit}
        />
      </>
    );
  }
  if (machine.phase === 'wizard' && machine.step === 'a') {
    if (skipNoticeOnce.current) return <p role="status">다음 준비를 확인하고 있어요.</p>;
    return <IntegratedEntryConsent tempMember={Boolean(user?.is_temp_member)} entry={entry} onTerminal={(kind) => dispatch({ type: 'showState', kind })} initialValues={pendingConsentValues} initialTouched={pendingConsentTouched} steps={stepsView}
      autoSkip={!machine.fromWait && !consentBackedRef.current}
      eegLockedValue={prep.draft.bandOutcome === 'none' || eegChoice === false ? undefined : eegChoice === true}
      onSaved={(next, values) => { acceptIntegratedConsent(next, values); dispatch({ type: 'next', steps }); }}
      onBack={() => { consentBackedRef.current = true; dispatch({ type: 'back', steps }); }} onExit={exit} />;
  }
  const startedOpen = machine.stage === 'started' && !startedDismissed && machine.phase === 'wizard' && startedSheetApplies(machine.step);
  const startedSheet = (
    <StartedSheet
      open={startedOpen}
      remaining={remainingPrepLabels(steps, machine.step)}
      onEnterNow={() => dispatch({ type: 'enterNow' })}
      onContinue={() => setStartedDismissed(true)}
    />
  );
  if (machine.phase === 'wizard' && machine.step === 'b') {
    const done = (outcome: SurveyOutcome): void => {
      prep.patch({ survey: outcome });
      dispatch({ type: 'next', steps });
    };
    return (
      <SurveyStepView
        question={survey.question} draft={survey.draft} steps={stepsView} place={place} saving={survey.saving} errorText={survey.errorText}
        startedSheet={startedSheet} sheetOpen={startedOpen}
        onSelect={survey.select} onNote={survey.setNote}
        onNext={() => void survey.next(done)}
        onSkip={() => survey.skip(done)}
        onBack={() => {
          if (!survey.back()) dispatch({ type: 'back', steps });
        }}
        onExit={exit}
      />
    );
  }
  if (machine.phase === 'wizard' && machine.step === 'c' && bandMode !== 'none') {
    if (integratedConsentSaved && eegChoice === false) return <p role="status">밴드 없이 참여할 준비를 하고 있어요.</p>;
    return (
      <>
      <BandStepContainer
        bandMode={bandMode} place={place} steps={stepsView}
        startedRemaining={startedOpen ? remainingPrepLabels(steps, 'c') : null}
        autoAdvanceMs={1500}
        onBandChange={setBandSnapshot}
        onEegChoice={eegChoice === undefined || eegChoice === true ? undefined : async (agree) => {
          await setEegCollectionConsent(sessionId, entry.credential, { consented: agree, noticeVersion: EEG_COLLECTION_NOTICE_VERSION });
          setEegChoiceOverride(agree);
        }}
        onDone={(outcome) => {
          writeBandSkip(sessionId, outcome === 'skipped');
          prep.patch({ bandOutcome: outcome });
          dispatch({ type: 'next', steps });
        }}
        onStartedEnterNow={() => dispatch({ type: 'enterNow' })}
        onStartedContinue={() => setStartedDismissed(true)}
        onBack={() => dispatch({ type: 'back', steps })}
        onExit={exit}
      />
      </>
    );
  }
  if (machine.phase === 'wizard' && machine.step === 'd' && place === 'online') {
    return (
      <DeviceStepContainer
        solo={size === 'solo'} steps={stepsView}
        startedRemaining={startedOpen ? remainingPrepLabels(steps, 'd') : null}
        onDone={(result) => {
          prep.patch({ mic: result.mic, camOn: result.camOn });
          dispatch({ type: 'next', steps });
        }}
        onStartedEnterNow={() => dispatch({ type: 'enterNow' })}
        onStartedContinue={() => setStartedDismissed(true)}
        onBack={backFromPrep}
        onExit={exit}
      />
    );
  }
  return (
    <EntryConfirmView
      title={title}
      startLabel={formatStartLabel(info.scheduledAt)}
      hostName={info.hostName}
      address={info.locationType === 'offline' ? info.locationAddress : null}
      place={place}
      size={size}
      bandMode={bandMode}
      displayName={displayName}
      identitySource={entry.isGuest ? 'input' : 'account'}
      wait={machine.stage === 'unopened'}
      countdown={countdown}
      onEnter={() => dispatch({ type: 'enter' })}
      onBack={() => {
        // 코드 입장이 아닌 로그인 회원(알림·푸시·홈 카드)은 들어온 곳으로, 기록이 없으면 회원 홈으로 돌려보낸다.
        const idx = (window.history.state as { idx?: number } | null)?.idx;
        const target = resolveEntryBack({ historyIdx: idx, isAuthenticated, isGuest: entry.isGuest });
        if (target.kind === 'history') navigate(-1);
        else navigate(target.path, { replace: true });
      }}
    />
  );
}
