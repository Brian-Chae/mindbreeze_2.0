// SDD-337 — 앱 전용 「코드로 바로 입장」(임시 회원). 코드 확인 → 간단 정보(또는 이어서 입장) → 서버가 임시 회원을 만들고 임시 JWT 를 준다.
// 이후는 일반 회원과 같은 경로다: 로그인 상태(JWT)로 전환하고 입장 자격을 저장한 뒤 기존 /class/:id/enter 흐름(동의·밴드·수업)으로 넘긴다.
import { useCallback, useEffect, useRef, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import { CodeEntryView, type CodeEntryStatus } from '../../components/class/flow/member/CodeEntryView';
import { AppGuideView } from '../../components/temp-member/AppGuideView';
import { TempInfoView } from '../../components/temp-member/TempInfoView';
import { TempResumeView } from '../../components/temp-member/TempResumeView';
import { entryFromResult, saveEntry, verifyEntryCode } from '../../lib/api/class-flow';
import { classifyCodeError, birthToIso, isCompleteCode, sanitizeCodeInput } from '../../lib/class/flow/member-entry';
import { setEntryHandoff } from '../../lib/class/flow/member-handoff';
import { EEG_COLLECTION_NOTICE_VERSION, RECORDING_NOTICE_VERSION } from '../../lib/class/flow/recording-consent';
import { isNativeApp } from '../../lib/native/platform';
import { tempEnter, type TempEnterPayload } from '../../lib/temp-member/api';
import { clearTempDevice, loadTempDevice, prepareTempDevice, saveTempDevice, type TempDeviceRecord } from '../../lib/temp-member/device';
import { TEMP_ENTER_MESSAGES, classifyTempEnterError, emptyTempInfo, validateTempInfo, type TempInfoDraft, type TempInfoErrors } from '../../lib/temp-member/logic';
import { useAuthStore } from '../../stores/authStore';

type Step = 'code' | 'info' | 'resume';

export default function TempEntryPage() {
  const navigate = useNavigate();
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const user = useAuthStore((s) => s.user);
  const adoptLogin = useAuthStore((s) => s.adoptLogin);

  const [step, setStep] = useState<Step>('code');
  const [digits, setDigits] = useState('');
  const [status, setStatus] = useState<CodeEntryStatus>('idle');
  const [device, setDevice] = useState<TempDeviceRecord | null>(() => loadTempDevice());
  const [draft, setDraft] = useState<TempInfoDraft>(emptyTempInfo);
  const [errors, setErrors] = useState<TempInfoErrors>({});
  const [recordingConsent, setRecordingConsent] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const enterInFlight = useRef(false);
  const aliveRef = useRef(true);
  const autoRef = useRef<string | null>(null);

  useEffect(() => {
    aliveRef.current = true;
    return () => { aliveRef.current = false; };
  }, []);

  const submitCode = useCallback(async () => {
    if (!isCompleteCode(digits) || status === 'verifying' || status === 'throttled') return;
    setStatus('verifying');
    try {
      await verifyEntryCode(digits);
      if (!aliveRef.current) return;
      setStatus('idle');
      setStep(device ? 'resume' : 'info');
    } catch (error) {
      if (!aliveRef.current) return;
      const failure = classifyCodeError(error);
      if (failure === 'invalid') setDigits('');
      setStatus(failure === 'invalid' ? 'error' : failure === 'throttled' ? 'throttled' : 'unavailable');
    }
  }, [digits, status, device]);

  // 4자리를 다 입력하면 자동 확인(같은 코드는 한 번만).
  useEffect(() => {
    if (step !== 'code') return;
    if (!isCompleteCode(digits)) { autoRef.current = null; return; }
    if (status !== 'idle' || autoRef.current === digits) return;
    autoRef.current = digits;
    void submitCode();
  }, [digits, status, step, submitCode]);

  const enter = useCallback(async (info: { name: string; gender: NonNullable<TempInfoDraft['gender']>; birthYm: string }, token: string | null): Promise<void> => {
    if (enterInFlight.current) return;
    enterInFlight.current = true;
    setSubmitting(true);
    setSubmitError(null);
    const payload: TempEnterPayload = {
      code: digits,
      name: info.name,
      gender: info.gender,
      birth_ym: info.birthYm,
      recording_consent: recordingConsent,
      recording_notice_version: RECORDING_NOTICE_VERSION,
      eeg_notice_version: EEG_COLLECTION_NOTICE_VERSION,
    };
    try {
      const deviceToken = token ?? prepareTempDevice(info).deviceToken;
      const res = await tempEnter({ ...payload, device_token: deviceToken });
      if (!aliveRef.current) return;
      const entry = entryFromResult(res.enter);
      if (!entry) { setSubmitError(TEMP_ENTER_MESSAGES.error); return; }
      saveTempDevice({ deviceToken: res.device_token, name: info.name, gender: info.gender, birthYm: info.birthYm });
      adoptLogin({ access_token: res.access_token, token_type: res.token_type, refresh_token: res.refresh_token, user: res.user });
      saveEntry(entry);
      setEntryHandoff({ sessionId: entry.sessionId, displayName: info.name, maskedEmail: null });
      navigate(`/class/${encodeURIComponent(entry.sessionId)}/enter`, { replace: true });
    } catch (error) {
      if (!aliveRef.current) return;
      const failure = classifyTempEnterError(error);
      if (failure === 'invalid_code') {
        // 그 사이 코드가 닫혔다 — 코드 입력으로 돌아간다.
        setStep('code'); setDigits(''); setStatus('error');
      } else {
        setSubmitError(TEMP_ENTER_MESSAGES[failure]);
      }
    } finally {
      enterInFlight.current = false;
      if (aliveRef.current) setSubmitting(false);
    }
  }, [digits, recordingConsent, adoptLogin, navigate]);

  const submitInfo = (): void => {
    const found = validateTempInfo(draft);
    setErrors(found);
    setSubmitError(null);
    if (Object.keys(found).length > 0) return;
    void enter({ name: draft.name.trim(), gender: draft.gender!, birthYm: birthToIso(draft.birth)! }, null);
  };

  // 이미 정식 회원으로 로그인한 앱은 임시 입구 대신 일반 코드 입장(회원 경로)으로 보낸다.
  if (isAuthenticated && user && !user.is_temp_member) return <Navigate to="/join" replace />;
  // 웹(비네이티브)은 앱 안내만 보인다.
  if (!isNativeApp()) return <AppGuideView onBack={() => navigate(-1)} />;

  if (step === 'resume' && device) {
    return (
      <TempResumeView
        name={device.name}
        submitError={submitError}
        submitting={submitting}
        recordingConsent={recordingConsent}
        onRecordingConsentChange={setRecordingConsent}
        onResume={() => void enter({ name: device.name, gender: device.gender, birthYm: device.birthYm }, device.deviceToken)}
        onOtherPerson={() => { clearTempDevice(); setDevice(null); setDraft(emptyTempInfo()); setSubmitError(null); setStep('info'); }}
        onBack={() => { setSubmitError(null); setStep('code'); }}
      />
    );
  }
  if (step === 'info') {
    return (
      <TempInfoView
        draft={draft}
        errors={errors}
        submitError={submitError}
        submitting={submitting}
        recordingConsent={recordingConsent}
        onRecordingConsentChange={setRecordingConsent}
        onChange={(patch) => { setDraft((prev) => ({ ...prev, ...patch })); setErrors({}); setSubmitError(null); }}
        onSubmit={submitInfo}
        onBack={() => { setSubmitError(null); setStep('code'); }}
      />
    );
  }
  return (
    <CodeEntryView
      digits={digits}
      status={status}
      memberName={null}
      onChange={(value) => { setDigits(sanitizeCodeInput(value)); setStatus((prev) => (prev === 'throttled' ? prev : 'idle')); }}
      onSubmit={() => void submitCode()}
      onBack={() => {
        const idx = (window.history.state as { idx?: number } | null)?.idx;
        if (typeof idx === 'number' && idx > 0) navigate(-1);
        else navigate('/login', { replace: true });
      }}
    />
  );
}
