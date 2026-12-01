// SDD-337 — 임시 회원 종료 후 선택 컨테이너(시안 06~11). 이메일 리포트·승격(가입)·기존 계정 합치기 상태를 관리한다.
// 임시 계정의 메모리 access 토큰을 합치기에 쓰기 위해 처음 한 번 잡아 둔다(기존 계정으로 로그인하면 전역 토큰이 바뀐다).
import { useRef, useState } from 'react';
import { apiErrorCode, login as apiLogin, requestOtp, verifyOtp, type User } from '../../lib/api/auth';
import { ApiError, tokenStorage } from '../../lib/api/client';
import { hasRequiredConsents, toConsentPayload } from '../../lib/auth/consents';
import { useCooldown } from '../../hooks/useCooldown';
import { mergeTempMember, promoteTempMember, promoteTempSocial, sendTempReportEmail, type TempReportEmailResponse } from '../../lib/temp-member/api';
import { clearTempDevice } from '../../lib/temp-member/device';
import { EMAIL_PATTERN, PASSWORD_PATTERN, isEmailExists } from '../../lib/temp-member/logic';
import type { SocialCredential } from '../../stores/social-signup-store';
import { useAuthStore } from '../../stores/authStore';
import type { Consents } from '../auth/ConsentCheckList';
import {
  TempChoiceView, TempConfirmView, TempDoneView, TempEmailView, TempExistsView, TempLoginView, TempSentView, TempSignupView,
  type TempEndStage,
} from './TempEndView';

interface TempEndContainerProps {
  sessionId: string;
  className: string;
  /** 종료 선택을 마치고 홈으로 */
  onHome: () => void;
  onCompleted: () => void;
}

export function TempEndContainer({ sessionId, className, onHome, onCompleted }: TempEndContainerProps) {
  const adoptLogin = useAuthStore((s) => s.adoptLogin);
  const tempToken = useRef<string | null>(tokenStorage.getAccess());
  const [stage, setStage] = useState<TempEndStage>('choice');
  const [email, setEmail] = useState('');
  const [reportResult, setReportResult] = useState<TempReportEmailResponse | null>(null);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 가입(승격)
  const [otpSent, setOtpSent] = useState(false);
  const [otp, setOtp] = useState('');
  const [verifyToken, setVerifyToken] = useState<string | null>(null);
  const [password, setPassword] = useState('');
  const [passwordConfirm, setPasswordConfirm] = useState('');
  const [consents, setConsents] = useState<Consents>({ tos: false, privacy: false, sensitive: false });
  const [pendingSocial, setPendingSocial] = useState<SocialCredential | null>(null);
  const cooldown = useCooldown();
  // 기존 계정 합치기
  const [existingPassword, setExistingPassword] = useState('');
  const [existing, setExisting] = useState<{ token: string; user: User } | null>(null);

  const go = (next: TempEndStage): void => { setError(null); setStage(next); };
  const validEmail = EMAIL_PATTERN.test(email.trim());

  const sendReport = async (): Promise<void> => {
    if (!validEmail) { setError('이메일 형식을 확인해 주세요'); return; }
    setWorking(true); setError(null);
    try {
      if (!otpSent) {
        await requestOtp(email.trim());
        setOtpSent(true);
        setOtp('');
        return;
      }
      const verified = await verifyOtp(email.trim(), otp);
      const res = await sendTempReportEmail(sessionId, email.trim(), verified.email_verify_token);
      setOtpSent(false);
      setOtp('');
      setReportResult(res);
      setStage('sent');
    } catch {
      setError('리포트를 보내지 못했어요. 잠시 후 다시 시도해 주세요');
    } finally { setWorking(false); }
  };

  const requestCode = async (): Promise<void> => {
    if (!validEmail) { setError('올바른 이메일을 입력해 주세요'); return; }
    setWorking(true); setError(null);
    try {
      await requestOtp(email.trim());
      setOtpSent(true); setOtp(''); cooldown.start();
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) setStage('exists'); // 이미 가입된 이메일 → 기존 계정 합치기 안내
      else if (err instanceof ApiError && err.status === 429) { setError('잠시 후 다시 요청해 주세요 (60초 간격)'); cooldown.start(); }
      else setError('인증번호를 보내지 못했어요');
    } finally { setWorking(false); }
  };

  const verifyCode = async (): Promise<void> => {
    setWorking(true); setError(null);
    try {
      const res = await verifyOtp(email.trim(), otp);
      setVerifyToken(res.email_verify_token);
    } catch (err) {
      setError(err instanceof ApiError && err.status === 400 ? '인증번호가 올바르지 않아요' : '인증에 실패했어요');
    } finally { setWorking(false); }
  };

  const signupReady = verifyToken !== null && PASSWORD_PATTERN.test(password) && password === passwordConfirm && hasRequiredConsents(consents);

  const promote = async (): Promise<void> => {
    if (!verifyToken) return;
    if (!PASSWORD_PATTERN.test(password)) { setError('비밀번호는 영문, 숫자, 특수문자를 포함해 8자 이상이어야 해요'); return; }
    if (password !== passwordConfirm) { setError('비밀번호가 서로 달라요'); return; }
    setWorking(true); setError(null);
    try {
      const res = await promoteTempMember({ email: email.trim(), password, email_verify_token: verifyToken, consents: toConsentPayload(consents) });
      onCompleted();
      adoptLogin(res); // 같은 user id 로 정식 회원 전환 — 새 토큰으로 교체
      clearTempDevice();
      setStage('done');
    } catch (err) {
      if (isEmailExists(err)) setStage('exists');
      else if (err instanceof ApiError && apiErrorCode(err) === 'ACCOUNT_DELETION_PENDING') setError('탈퇴 처리 중인 이메일이에요');
      else setError('가입하지 못했어요. 잠시 후 다시 시도해 주세요');
    } finally { setWorking(false); }
  };

  const submitSocial = async (credential: SocialCredential, consentGiven = false): Promise<void> => {
    setWorking(true);
    setError(null);
    try {
      const result = await promoteTempSocial(credential, consentGiven ? toConsentPayload(consents) : undefined);
      onCompleted();
      adoptLogin(result);
      clearTempDevice();
      setPendingSocial(null);
      setStage('done');
    } catch (err) {
      if (err instanceof ApiError && err.status === 422 && apiErrorCode(err) === 'CONSENT_REQUIRED') {
        setPendingSocial(credential);
      } else {
        if (err instanceof ApiError && err.status === 401) setPendingSocial(null);
        setError(err instanceof ApiError ? err.message : '인증을 마치지 못했어요. 다시 시도해 주세요.');
      }
    } finally {
      setWorking(false);
    }
  };

  const loginExisting = async (): Promise<void> => {
    setWorking(true); setError(null);
    try {
      const res = await apiLogin(email.trim(), existingPassword, 'client', true);
      setExisting({ token: res.access_token, user: res.user });
      setStage('confirm');
    } catch {
      setError('이메일 또는 비밀번호를 확인해 주세요');
    } finally { setWorking(false); }
  };

  const merge = async (): Promise<void> => {
    if (!existing || !tempToken.current) { setError('임시 참여 정보를 확인할 수 없어요. 다시 시도해 주세요'); return; }
    setWorking(true); setError(null);
    try {
      await mergeTempMember(existing.token, tempToken.current, sessionId);
      onCompleted();
      adoptLogin({ access_token: existing.token, token_type: 'bearer', user: existing.user });
      clearTempDevice();
      setStage('done');
    } catch {
      setError('기록을 합치지 못했어요. 다시 시도해 주세요(이미 합쳐진 기록은 중복되지 않아요)');
    } finally { setWorking(false); }
  };

  const resetSignup = (): void => {
    setPendingSocial(null);
    setConsents({ tos: false, privacy: false, sensitive: false });
    setPassword('');
    setPasswordConfirm('');
    setOtpSent(false);
    setOtp('');
    setVerifyToken(null);
    cooldown.reset();
  };

  switch (stage) {
    case 'email':
      return <TempEmailView otpSent={otpSent} otp={otp} onOtp={setOtp} onReset={resetSignup} email={email} error={error} working={working} onChange={setEmail} onSubmit={() => void sendReport()} onBack={() => { resetSignup(); go('choice'); }} />;
    case 'sent':
      return <TempSentView email={email.trim()} status={reportResult!.status} message={reportResult!.message} onSignup={() => go('signup')} onDone={onHome} />;
    case 'signup':
      return <TempSignupView email={email} otpSent={otpSent} otp={otp} verified={verifyToken !== null} password={password} passwordConfirm={passwordConfirm}
        consents={consents} cooldown={cooldown.remaining} error={error} working={working} canSubmit={pendingSocial ? hasRequiredConsents(consents) : signupReady}
        socialProvider={pendingSocial?.provider} onSocial={submitSocial} onSocialError={setError}
        onEmail={setEmail} onRequestOtp={() => void requestCode()} onOtp={setOtp} onVerifyOtp={() => void verifyCode()} onChangeEmail={() => { resetSignup(); setError(null); }}
        onPassword={setPassword} onPasswordConfirm={setPasswordConfirm} onConsents={setConsents} onSubmit={() => void (pendingSocial ? submitSocial(pendingSocial, true) : promote())}
        onBack={() => { resetSignup(); go(pendingSocial ? 'signup' : 'choice'); }} />;
    case 'exists':
      return <TempExistsView email={email.trim()} onLogin={() => go('login')} onOther={() => { resetSignup(); go('signup'); }} />;
    case 'login':
      return <TempLoginView email={email.trim()} password={existingPassword} error={error} working={working} onPassword={setExistingPassword} onSubmit={() => void loginExisting()} onBack={() => go('exists')} />;
    case 'confirm':
      return <TempConfirmView accountName={existing?.user.name ?? ''} email={email.trim()} className={className} error={error} working={working} onMerge={() => void merge()} onLater={onHome} />;
    case 'done':
      return <TempDoneView title="기록을 보관했어요" body="이번 클래스 기록이 내 계정에 보관돼요. 내 리포트에서 확인할 수 있어요." onHome={onHome} />;
    default:
      return <TempChoiceView className={className} onEmail={() => go('email')} onSignup={() => go('signup')} onLater={onHome} />;
  }
}
